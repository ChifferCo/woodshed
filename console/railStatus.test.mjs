// The rail's status word, read from public/common.js the way a page loads it: a script that sets window.Woodshed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = (name) => fs.readFileSync(new URL(`./public/${name}`, import.meta.url), 'utf8');

function loadCommon() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console,
    document: { addEventListener() {}, createElement: () => ({}) },
    matchMedia: () => ({}),
    fetch: () => new Promise(() => {}),
  });
  vm.runInContext(read('common.js'), context);
  return window.Woodshed;
}

const W = loadCommon();
const PR = 'https://github.com/o/r/pull/9';
const running = (extra) => ({ status: 'running', state: 'done', ...extra });

test('a finished turn with a shell still running on a pull request reads waiting on a job, and needs nobody yet', () => {
  const s = running({ shells: 2, prUrl: PR });
  const { key, word } = W.displayStatus(s);
  assert.deepEqual({ key, word }, { key: 'job', word: 'waiting on a job' });
  assert.equal(W.needsYou(s), false);
  assert.equal(W.group(s), 'working');
});

test('done stays done with no shell, and is in review once it is in Slack for review', () => {
  assert.equal(W.displayStatus(running({ shells: 0, prUrl: PR })).key, 'done');
  assert.equal(W.needsYou(running({ shells: 0 })), true);
  assert.equal(W.displayStatus(running({ shells: 1, prUrl: PR, slackWaiting: true })).key, 'review');
});

test('a job with no pull request is waiting on a job too: the hook counts only shells that end, never a dev server', () => {
  // A test run on a branch with no pull request yet (session/hookState.mjs, runningShells).
  assert.deepEqual([W.displayStatus(running({ shells: 1 })).key, W.displayStatus(running({ shells: 1 })).word], ['job', 'waiting on a job']);
  assert.equal(W.needsYou(running({ shells: 1 })), false);
});

test('a turn that ends on a question asked a question, and needs its person, a job or not', () => {
  const s = running({ asks: true, question: 'Shall I start sessions to fix the flaky tests?', shells: 1 });
  assert.deepEqual([W.displayStatus(s).key, W.displayStatus(s).word], ['needs-you', 'asked a question']);
  assert.equal(W.needsYou(s), true);
  assert.equal(W.displayStatus({ status: 'running', state: 'working', asks: true }).key, 'working', 'only a finished turn asks');
});

test('a turn that needs a person is not hidden by a shell', () => {
  assert.equal(W.displayStatus({ status: 'running', state: 'needs-you', shells: 1, prUrl: PR }).key, 'needs-you');
});

test('the app buttons\' title names the project\'s own ports, and the servers alone when statusd gave none', () => {
  const servers = { frontend: true, backend: false };
  assert.equal(W.serversTitle({ appServers: { ...servers, frontendPort: 5173, backendPort: 8080 } }), ' Backend :8080 down, frontend :5173 up.');
  assert.equal(W.serversTitle({ appServers: { ...servers, frontendPort: null, backendPort: null } }), ' Backend down, frontend up.');
  assert.equal(W.serversTitle({ appServers: null }), '');
});

test('a merged or closed pull request shows only while no newer one came after it', () => {
  const states = { 1: 'merged', 2: 'open', 3: 'closed', 4: 'draft', 5: 'merged' };
  const shown = (numbers) => [...W.shownPrs({ prs: numbers.map((n) => ({ url: `${n}`, pr: states[n] ? { state: states[n] } : null })) }).map((p) => p.url)];
  assert.deepEqual(shown([]), []);
  assert.deepEqual(shown([1]), ['1'], 'the only one stays, merged');
  assert.deepEqual(shown([1, 2]), ['2'], 'a newer one hides the merged one');
  assert.deepEqual(shown([2, 1]), ['2', '1'], 'an older open one stays beside the newest');
  assert.deepEqual(shown([1, 3, 5]), ['5'], 'all settled: only the newest');
  assert.deepEqual(shown([2, 3, 4]), ['2', '4']);
  assert.deepEqual(shown([9, 1, 2]), ['9', '2'], 'one not read yet counts as open');
  assert.deepEqual([...W.shownPrs({ prUrl: PR, pr: { state: 'merged' } }).map((p) => p.url)], [PR], 'a console from before the list');
  assert.equal(W.shownPrs({ prUrl: null }).length, 0);
});

test('a pull request the console has not read yet waits for it, unless Woodshed is at work on it', () => {
  const merged = { state: 'merged' };
  const shown = (prs) => [...W.shownPrs({ prs }).map((p) => p.url)];
  assert.deepEqual(shown([{ url: '1', pr: null, reading: true }, { url: '2', pr: null, reading: true }]), [], 'just after a start, nothing yet');
  assert.equal(W.hasPrs({ prs: [{ url: '1', pr: null, reading: true }] }), false, 'the card shows its branch meanwhile');
  assert.deepEqual(shown([{ url: '1', pr: merged }, { url: '2', pr: { state: 'open' } }]), ['2'], 'once read, the merged one never showed');
  assert.deepEqual(shown([{ url: '1', pr: null, reading: false }]), ['1'], 'one the console never reads shows as it is');
  assert.deepEqual(shown([{ url: '1', pr: null, reading: true, runs: ['review'] }]), ['1'], 'a review at work on it shows');
});

// common.js with a stand-in document whose elements keep their attributes and text, for what builds chips.
function loadCommonWithElements() {
  class Node {}
  class El extends Node {
    constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.text = ''; }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener() {}
    append(child) { this.text += child.text ?? ''; }
  }
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, Node,
    document: { addEventListener() {}, createElement: (tag) => new El(tag), createTextNode: (text) => ({ text }) },
    matchMedia: () => ({}),
    fetch: () => new Promise(() => {}),
  });
  vm.runInContext(read('common.js'), context);
  return window.Woodshed;
}

test('past the cap, the older pull requests fold into one +N chip, the newest shown', () => {
  const prs = [1, 2, 3, 4].map((n) => ({ url: `https://github.com/o/r/pull/${n}`, pr: null }));
  const W2 = loadCommonWithElements();
  const chips = W2.prChips({ prs }, { max: 2 });
  assert.deepEqual([...chips.map((c) => c.text)], ['+2', 'PR #3', 'PR #4']);
  assert.match(chips[0].attrs.title, /2 more pull requests:\n#1\n#2/);
  assert.deepEqual([...W2.prChips({ prs: prs.slice(0, 2) }, { max: 2 }).map((c) => c.text)], ['PR #1', 'PR #2'], 'at the cap, nothing folds');
});

test('a pull request Woodshed is reviewing or testing says so on its chip, never a tick', () => {
  const W2 = loadCommonWithElements();
  const green = { title: 'Fix', state: 'open', review: null, checks: { pass: 4, fail: 0, pending: 0, total: 4 } };
  const chip = (pr, runs) => W2.prChip({ prUrl: 'https://github.com/o/r/pull/9', pr, runs });
  assert.equal(chip(green, []).text, 'PR #9✓');
  const reviewing = chip(green, ['review']);
  assert.equal(reviewing.text, 'PR #9review', 'the ring has no glyph');
  assert.match(reviewing.attrs.title, /all 4 checks passing · Woodshed review running/);
  assert.match(chip(green, ['review', 'qa']).attrs.title, /Woodshed review and QA running/);
  assert.equal(chip(green, ['review', 'qa']).text, 'PR #9review, QA');
  assert.equal(chip({ ...green, checks: { pass: 3, fail: 1, pending: 0, total: 4 } }, ['qa']).text, 'PR #9QA✗', 'a failing check keeps its mark');
  const unread = chip(null, ['qa']);
  assert.equal(unread.text, 'PR #9QA');
  assert.equal(unread.attrs.title, '#9 · state not read from GitHub yet\nWoodshed QA running');
  assert.equal(chip(null, undefined).text, 'PR #9', 'a console from before runs');
});

test('only a pull request the console read as open is green: a draft, or one not read yet, is grey', () => {
  const W2 = loadCommonWithElements();
  const chip = (pr) => W2.prChip({ prUrl: 'https://github.com/o/r/pull/9', pr, runs: [] });
  const base = { title: 'Fix', review: null, checks: null };
  assert.equal(chip({ ...base, state: 'open' }).className, 'prchip is-open');
  assert.equal(chip({ ...base, state: 'draft' }).className, 'prchip is-draft');
  const unread = chip(null);
  assert.equal(unread.className, 'prchip', 'no state class: it may be a draft');
  assert.match(unread.attrs.title, /state not read from GitHub yet/);
  // The look: the base chip (no state, a draft, +N) is the neutral grey, and green is is-open's alone, in each theme.
  const css = read('style.css');
  const rule = (selector) => {
    const found = css.split('\n').find((line) => line.trim().startsWith(`${selector} {`));
    assert.ok(found, `${selector} has a rule`);
    return found;
  };
  const GREEN = /#1a7f4b|#57c785|--bar-green/;
  assert.doesNotMatch(rule('.prchip'), GREEN);
  assert.match(rule('.prchip.is-open'), GREEN);
  assert.doesNotMatch(rule('.pane-bar .prchip'), GREEN);
  assert.match(rule('.pane-bar .prchip.is-open'), GREEN);
  assert.doesNotMatch(rule(':root[data-theme="dark"] .prchip'), GREEN);
  assert.match(rule(':root[data-theme="dark"] .prchip.is-open'), GREEN);
  assert.doesNotMatch(rule(':root:not([data-theme="light"]) .prchip'), GREEN);
  assert.match(rule(':root:not([data-theme="light"]) .prchip.is-open'), GREEN);
});

test('Start app offers a pick only with more than one app, and each line says what picking it does', () => {
  const apps = [{ name: 'web', label: 'Web' }, { name: 'admin', label: 'Admin' }];
  assert.equal(W.appChoices({ apps: null }), null, 'a session from an image before several apps');
  assert.equal(W.appChoices({ apps: [apps[0]] }), null, 'one app: one Start app');
  assert.equal(W.appChoices({ apps }).length, 2);
  const running = { status: 'running', app: 'running', appName: 'admin', apps };
  assert.equal(W.runningAppLabel(running), 'Admin');
  assert.deepEqual(W.appChoiceItems(running, () => {}).map((i) => [i.label, i.note]),
    [['Web', 'Stops Admin first, then starts this one'], ['Admin', 'Running now: starts it again']]);
  assert.deepEqual(W.appChoiceItems({ ...running, app: 'stopped' }, () => {}).map((i) => i.note), ['Start it in this session', 'Start it in this session']);
});

test('a Codex session is named codex where a Claude session says claude', () => {
  const codex = { options: { agent: 'codex' } };
  assert.equal(W.agentOf(codex), 'codex');
  assert.equal(W.agentOf({ options: null }), 'claude');
  assert.equal(W.agentTitle(codex), 'Codex');
  assert.equal(W.displayStatus(running({ ...codex, state: 'idle' })).word, 'codex exited');
  assert.equal(W.displayStatus(running({ state: 'idle' })).word, 'claude exited');
  assert.equal(W.setupAppToast('typed', codex), 'Asked codex to set up the app');
  assert.match(W.setupAppToast('unknown', codex), /^No answer from the session: codex may have been asked/);
  assert.match(W.setupAppToast('in-box', codex), /went into codex's box but was not sent/);
  const opening = (s) => W.startProgress({ status: 'starting', startedAt: '2026-11-12T10:00:00Z', startSteps: {}, ...s }).steps.find((step) => step.key === 'claude').label;
  assert.equal(opening(codex), 'Opening codex');
  assert.equal(opening({}), 'Opening claude');
});

// Mine's zones (W.mineZone): Needs you only for a session asking its person something, Running for one at work, Idle
// for one done with its turn, live or paused by the console at a limit.
test('on Mine, Needs you holds only what asks, Running what works, and Idle what is done or paused at a limit', () => {
  const stopped = (extra) => ({ owner: 'ann', status: 'stopped', stoppedAt: '2026-12-04T10:00:00Z', ...extra });
  const cases = [
    [running({ owner: 'ann', state: 'needs-you' }), 'needs'],
    [running({ owner: 'ann', askedAt: '2026-12-04T10:00:00Z' }), 'needs'],
    [running({ owner: 'ann', state: 'working' }), 'running'],
    [running({ owner: 'ann', state: 'starting' }), 'running'],
    [{ owner: 'ann', status: 'queued' }, 'running'],
    [running({ owner: 'ann', shells: 1, prUrl: PR }), 'running'],
    [running({ owner: 'ann' }), 'idle'],
    [running({ owner: 'ann', state: null }), 'idle'],
    [running({ slackWaiting: true }), 'idle'],
    // Paused at the idle limit after its turn: it asks nothing, so it is idle, not Needs you.
    [stopped({ state: 'done', stopReason: 'idle for 1 h' }), 'idle'],
    [stopped({ state: 'done', stopReason: 'ran for 8 h' }), 'idle'],
    // Paused on a question it asked: that still waits on its person.
    [stopped({ state: 'needs-you', stopReason: 'idle for 1 h' }), 'needs'],
    [stopped({ state: 'done', asks: true, stopReason: 'idle for 1 h' }), 'needs'],
    [stopped({ state: 'done', asks: true, stopReason: 'idle for 1 h', stoppedBy: 'ann' }), 'stopped'],
    [stopped({ state: null, asks: true, stopReason: 'idle for 1 h' }), 'idle'],
    [stopped({ state: 'done', stopReason: 'idle for 1 h', stoppedBy: 'ann' }), 'stopped'],
    [stopped({ status: 'failed', stopReason: 'did not start in time' }), 'stopped'],
    [{ status: 'stopped', kept: true, slackPostedAt: '2026-12-04T10:00:00Z', assignee: 'ann' }, 'finished'],
    // A kept shared session: idle once paused at a limit, Stopped when it failed or stopped for another reason.
    [{ status: 'stopped', kept: true, assignee: 'ann', state: 'done', stopReason: 'idle for 1 h' }, 'idle'],
    [{ status: 'stopped', kept: true, assignee: 'ann', state: 'needs-you', stopReason: 'idle for 1 h' }, 'needs'],
    [{ status: 'failed', kept: true, assignee: 'ann', state: 'done', stopReason: 'idle for 1 h' }, 'stopped'],
    [{ status: 'failed', kept: true, assignee: 'ann', state: 'needs-you' }, 'stopped'],
    [{ status: 'stopped', kept: true, assignee: 'ann', state: 'done', stopReason: 'the console restarted' }, 'stopped'],
  ];
  for (const [s, zone] of cases) assert.equal(W.mineZone(s), zone, JSON.stringify(s));
});

test('a paused piece of a group\'s work asks its person only when it paused on a question', () => {
  const paused = { owner: 'ann', status: 'stopped', stopReason: 'idle for 1 h', state: 'done' };
  assert.equal(W.needsYou(paused), true);
  assert.equal(W.asksPerson(paused), false);
  assert.equal(W.asksPerson({ ...paused, state: 'needs-you' }), true);
});
