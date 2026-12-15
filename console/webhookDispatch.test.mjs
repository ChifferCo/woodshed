import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createWebhookDispatch, messageToTrigger } from './webhookDispatch.mjs';
import { eventDetail } from './webhookEvents.mjs';

// What a whole message does, from the queue to the fleet, is in providers/aws/webhookQueue.test.mjs.
const label = { source: 'github', type: 'label', number: 7, kind: 'issue', title: 'x', label: 'woodshed', login: 'joel', receivedAt: 't', deliveryId: 'd' };
const comment = { source: 'github', type: 'comment', number: 9, login: 'joel', commentId: 55, body: '/woodshed keep going', deliveryId: 'd' };

test('messageToTrigger maps labels and /woodshed comments to the triggers the poll makes', () => {
  assert.deepEqual(messageToTrigger(label, { label: 'woodshed' }), { trigger: 'label', number: 7, title: 'x', kind: 'issue', login: 'joel', at: 't' });
  assert.deepEqual(messageToTrigger(comment, { label: 'woodshed' }), { trigger: 'comment', number: 9, login: 'joel', text: 'keep going', commentId: 55 });
});

test('messageToTrigger drops other labels on an issue, non-commands and anything malformed', () => {
  assert.equal(messageToTrigger({ ...label, label: 'bug' }, { label: 'woodshed' }), null);
  assert.equal(messageToTrigger({ ...comment, body: '/woodshedding' }, { label: 'woodshed' }), null);
  assert.equal(messageToTrigger({ ...label, number: '7' }, { label: 'woodshed' }), null);
  assert.equal(messageToTrigger({ ...label, source: 'slack' }, { label: 'woodshed' }), null);
  assert.equal(messageToTrigger(null, { label: 'woodshed' }), null);
});

test('another label on a pull request goes to the fleet\'s QA check, which alone knows the project\'s QA label', async () => {
  const qaLabel = { ...label, kind: 'pr', label: 'qa' };
  assert.deepEqual(messageToTrigger(qaLabel, { label: 'woodshed' }), { trigger: 'qa', number: 7, label: 'qa', login: 'joel' });
  assert.equal(messageToTrigger({ ...qaLabel, label: 'woodshed' }, { label: 'woodshed' }).trigger, 'label');
  const seen = [];
  const recorded = [];
  const fleet = {
    async handleQaLabel(trigger) { seen.push(trigger); return trigger.label === 'qa' ? { outcome: 'started', sessionId: 's1' } : { unrecorded: true }; },
    async handleWebhookTrigger() { throw new Error('not a coding session'); },
    webhooksAlive() {},
  };
  const { dispatch } = createWebhookDispatch({ label: 'woodshed', fleet, events: { record: (body, result) => recorded.push(result.outcome) } });
  assert.equal(await dispatch({ text: JSON.stringify(qaLabel) }), true);
  assert.equal(await dispatch({ text: JSON.stringify({ ...qaLabel, label: 'bug' }) }), true);
  assert.deepEqual(seen.map((s) => s.label), ['qa', 'bug']);
  assert.deepEqual(recorded, ['started'], 'a label that is nobody\'s stays out of the events log');
});

test('a submitted review asks the fleet whether QA waits on it, and a failure there still refreshes the pull request', async () => {
  const asked = [];
  const refreshed = [];
  const fleet = {
    async qaAfterReview({ number }) { asked.push(number); if (number === 8) throw new Error('GitHub is down'); return { outcome: 'started' }; },
    webhooksAlive() {},
  };
  const pulls = { handle: async (b) => { refreshed.push(b.number); } };
  const { dispatch } = createWebhookDispatch({ label: 'woodshed', fleet, pulls });
  const pr = (number, what) => JSON.stringify({ source: 'github', type: 'pr', number, numbers: [number], what });
  await dispatch({ text: pr(7, 'review submitted') });
  await dispatch({ text: pr(8, 'review submitted') });
  await dispatch({ text: pr(9, 'pull request synchronize') });
  assert.deepEqual(asked, [7, 8], 'only a submitted review');
  assert.deepEqual(refreshed, [7, 8, 9]);
});

test('an opened or newly ready pull request asks the fleet to add the QA label; other events do not', async () => {
  const asked = [];
  const fleet = { async qaAutoLabel({ number }) { asked.push(number); if (number === 8) throw new Error('GitHub is down'); return { outcome: 'labelled' }; }, webhooksAlive() {} };
  const refreshed = [];
  const { dispatch } = createWebhookDispatch({ label: 'woodshed', fleet, pulls: { handle: async (b) => { refreshed.push(b.number); } } });
  const pr = (number, what) => JSON.stringify({ source: 'github', type: 'pr', number, numbers: [number], what });
  await dispatch({ text: pr(7, 'pull request opened') });
  await dispatch({ text: pr(8, 'pull request ready_for_review') });
  await dispatch({ text: pr(9, 'pull request synchronize') });
  assert.deepEqual(asked, [7, 8]);
  assert.deepEqual(refreshed, [7, 8, 9], 'a failure still refreshes the pull request');
});

test('a GitHub message reaches the fleet naming the project of its repo, and one from a repo that is no project is dropped', async () => {
  const config = {
    projects: [
      { name: 'app', repo: 'acme/app', default: true },
      { name: 'tools', repo: 'acme/tools', default: false },
    ],
  };
  const triggers = [];
  const needs = [];
  const prs = [];
  const fleet = {
    handleWebhookTrigger: async (t) => { triggers.push([t.number, t.project ?? null]); return { outcome: 'routed' }; },
    handleNeedsHuman: async (b) => { needs.push([b.number, b.project ?? null]); return { outcome: 'told' }; },
    webhooksAlive() {},
  };
  const appIdentity = { available: true, login: async () => 'woodshed-app[bot]' };
  const pulls = { handle: async (b) => { prs.push([b.number, b.project ?? null]); } };
  const { dispatch } = createWebhookDispatch({ label: 'woodshed', config, fleet, pulls, appIdentity });
  const send = (message) => dispatch({ text: JSON.stringify(message) });

  assert.equal(await send({ ...label, number: 12, repo: 'Other/Repo' }), true, 'a repo that is not a project: dropped, not retried');
  assert.deepEqual([triggers, needs, prs], [[], [], []]);

  await send({ ...comment, number: 12, repo: 'acme/tools' });
  await send({ ...label, number: 14, repo: 'acme/tools' });
  await send({ source: 'github', type: 'needsHuman', number: 12, login: 'woodshed-app[bot]', repo: 'acme/tools' });
  await send({ source: 'github', type: 'pr', number: 12, numbers: [12], repo: 'acme/tools' });
  assert.deepEqual(triggers, [[12, 'tools'], [14, 'tools']], 'another project\'s: handed on naming it, so it never acts on the default repo\'s #12');
  assert.deepEqual(needs, [[12, 'tools']]);
  assert.deepEqual(prs, [[12, 'tools']]);

  await send({ ...comment, number: 9, repo: 'ACME/app' });
  await send({ ...comment, number: 10 });
  await send({ source: 'github', type: 'needsHuman', number: 11, login: 'woodshed-app[bot]', repo: 'acme/app' });
  await send({ source: 'github', type: 'pr', number: 13, numbers: [13], repo: 'acme/app' });
  assert.deepEqual(triggers.slice(2), [[9, null], [10, null]], 'the default repo\'s, in any case, and one from a Lambda that named no repo, as before');
  assert.deepEqual(needs.slice(1), [[11, null]]);
  assert.deepEqual(prs.slice(1), [[13, null]]);
});

test('messageToTrigger keeps the project of another project\'s message', () => {
  assert.equal(messageToTrigger({ ...label, project: 'tools' }, { label: 'woodshed' }).project, 'tools');
  assert.equal(messageToTrigger({ ...comment, project: 'tools' }, { label: 'woodshed' }).project, 'tools');
});

test('a todo mention and the todo shortcut go to todoSlack, any other mention to asks', async () => {
  const seen = [];
  const recorded = [];
  const fleet = { webhooksAlive() {} };
  const asks = { async handleMention(b) { seen.push(['ask', b.eventId]); return { outcome: 'started', sessionId: 's1' }; } };
  const todoSlack = {
    isCommand: (text) => /^<@B1> todo\b/.test(text),
    async fromMention(b) { seen.push(['todo mention', b.eventId]); return { outcome: 'todo', reason: 'added todo 0000000a' }; },
    async fromShortcut(b) { seen.push(['todo shortcut', b.eventId]); return { outcome: 'todo', reason: 'added todo 0000000b' }; },
  };
  const dispatch = createWebhookDispatch({ label: 'woodshed', fleet, asks, todoSlack, events: { record: (b, r) => recorded.push(r.outcome) } });
  const slack = { source: 'slack', channel: 'C1', user: 'U1', ts: '1.2' };
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E1', text: '<@B1> todo rotate the key' }) });
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E2', text: '<@B1> how do retries work?' }) });
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'shortcut', eventId: 'shortcut:1', text: 'x' }) });
  assert.deepEqual(seen, [['todo mention', 'E1'], ['ask', 'E2'], ['todo shortcut', 'shortcut:1']]);
  assert.deepEqual(recorded, ['todo', 'started', 'todo']);

  const without = createWebhookDispatch({ label: 'woodshed', fleet, asks, events: { record: (b, r) => recorded.push(r.reason) } });
  assert.equal(await without.dispatch({ text: JSON.stringify({ ...slack, type: 'shortcut', eventId: 'shortcut:2' }) }), true);
  assert.equal(recorded.at(-1), 'Slack todos are off on this console');
});

test('a todo\'s words never reach the events log, switched off or not; a question\'s still do', async () => {
  const details = [];
  const todoSlack = { isCommand: (text) => /todo/.test(text), async fromMention() { return { outcome: 'todo' }; }, async fromShortcut() { return { outcome: 'todo' }; } };
  const asks = { async handleMention() { return { outcome: 'started' }; } };
  let off = false;
  const webhookSwitch = { off: () => off, dropped() {} };
  const dispatch = createWebhookDispatch({ label: 'woodshed', fleet: { webhooksAlive() {} }, asks, todoSlack, webhookSwitch, events: { record: (b) => details.push(eventDetail(b)) } });
  const slack = { source: 'slack', channel: 'C1', user: 'U1', ts: '1.2' };
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E1', text: '<@B1> todo the secret plan' }) });
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E2', text: '<@B1> how do retries work?' }) });
  off = true;
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E3', text: '<@B1> todo the other secret' }) });
  assert.deepEqual(details, ['', 'how do retries work?', '']);
});

test('a todo dropped while Slack is switched off says todos, a question questions', async () => {
  const reasons = [];
  const todoSlack = { isCommand: (text) => /todo/.test(text), async fromMention() { return { outcome: 'todo' }; }, async fromShortcut() { return { outcome: 'todo' }; } };
  const dispatch = createWebhookDispatch({ label: 'woodshed', fleet: { webhooksAlive() {} }, asks: { async handleMention() { return { outcome: 'started' }; } }, todoSlack,
    webhookSwitch: { off: () => true, dropped() {} }, events: { record: (b, r) => reasons.push(r.reason) } });
  const slack = { source: 'slack', channel: 'C1', user: 'U1', ts: '1.2' };
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'shortcut', eventId: 'shortcut:1' }) });
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E1', text: '<@B1> todo x' }) });
  await dispatch.dispatch({ text: JSON.stringify({ ...slack, type: 'mention', eventId: 'E2', text: '<@B1> how?' }) });
  assert.deepEqual(reasons, ['Slack todos are switched off on Console settings', 'Slack todos are switched off on Console settings', 'Slack questions are switched off on Console settings']);
});
