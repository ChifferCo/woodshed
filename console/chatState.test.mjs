// What Chat does apart from its page (public/chatState.cjs), which every client of the console follows. The page's own
// drawing of it is tested in chatStatus, chatReads and chatScroll.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import S from './public/chatState.cjs';

const NOW = Date.parse('2026-05-04T12:00:00Z');
const at = (min) => new Date(NOW + min * 60_000).toISOString();
const says = (role, text, min, more) => ({ id: `${role}${min}`, role, text, at: at(min), ...more });
const record = (entries, more) => ({ entries, writtenAt: NOW, partial: false, ...more });
const running = (state, more) => ({ id: 'c1a0de00', status: 'running', state, ...more });
const ask = (more) => ({ id: 'q1', role: 'tool', tool: 'AskUserQuestion', at: at(-1), questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }], ...more });
const line = (o) => S.statusLine({ session: running('done'), record: record([]), current: true, prompt: undefined, answered: null, pending: [], settledAt: NOW, ...o });

test('both files run where there is no page: no document, window or timer', () => {
  const root = vm.createContext({});
  for (const file of ['logins.cjs', '../../shared/agents.cjs', 'sessionStatus.cjs', 'chatThread.cjs', 'chatState.cjs']) {
    vm.runInContext(fs.readFileSync(new URL(`./public/${file}`, import.meta.url), 'utf8'), root);
  }
  assert.equal(vm.runInContext("WoodshedSessionStatus.displayStatus({ status: 'running', state: 'needs-you' }).word", root), 'needs you');
  assert.equal(vm.runInContext("WoodshedChatState.statusLine({ session: { status: 'running', state: 'working' }, record: null, pending: [], settledAt: 0 }).kind", root), 'working');
});

test('an open question is a turn waiting on its person, whatever the state says, until it is answered', () => {
  const open = record([says('user', 'go', -2), ask()]);
  assert.equal(S.isAsking(open), true);
  assert.equal(S.isWorking({ session: running('working'), record: open, settledAt: 0 }), false);
  assert.equal(S.isAsking(record([ask({ answered: true })])), false);
});

test('the record says a turn runs only if it was written after the console last said the agent was done', () => {
  const mid = record([says('user', 'go', 0)]);
  const at0 = Date.now();
  const fresh = { ...mid, writtenAt: at0 };
  assert.equal(S.isWorking({ session: running('done'), record: fresh, settledAt: at0 - 1 }), true);
  assert.equal(S.isWorking({ session: running('done'), record: fresh, settledAt: at0 }), false);
  assert.equal(S.settledAfter({ was: null, session: running('done') }, NOW), NOW - S.STATE_LAG_MS);
  assert.equal(S.settledAfter({ was: running('working'), session: running('done'), settledAt: 5 }, NOW), NOW);
  assert.equal(S.settledAfter({ was: running('done'), session: running('done'), settledAt: 5 }, NOW), 5);
});

test('the line over the composer, by what is known', () => {
  const needs = running('needs-you');
  const approval = { kind: 'approval', tool: 'Bash', lines: ['rm -r build'], key: 'k1' };
  assert.equal(line({ session: { id: 'x', status: 'stopped' } }).kind, 'ended');
  assert.equal(line({ session: needs }).kind, 'reading');
  assert.equal(line({ session: needs, prompt: null }).kind, 'terminal');
  assert.deepEqual([line({ session: needs, prompt: approval }).kind, line({ session: needs, prompt: approval }).whole], ['approval', true]);
  assert.equal(line({ session: needs, prompt: { ...approval, complete: false } }).whole, false);
  assert.equal(line({ session: needs, prompt: null, answered: 'approve' }).kind, 'answered');
  assert.equal(line({ session: needs, record: record([ask()]) }).kind, 'question');
  assert.equal(line({ session: running('working') }).kind, 'working');
  assert.equal(line({ session: running('not-running') }).kind, 'exited');
  assert.equal(line({ session: running('done', { boxText: true }) }).kind, 'box');
  assert.equal(line({}).kind, 'idle');
});

// A question answered while the console's state is still from before the answer: `polls` are the sessions read after it.
const C = (n) => `2026-05-04T12:00:0${n}.000Z`;
const needs = (n, more) => running('needs-you', { checkedAt: C(n), ...more });
const answeredRecord = record([ask({ answered: true })]);
const justAnswered = (session = needs(1)) => {
  const open = S.askedAfter({ session, record: record([ask()]) }, NOW - 2000);
  return S.askedAfter({ session, record: answeredRecord, asked: open }, NOW);
};
const after = (asked, session, now = NOW) => S.askedAfter({ session, record: answeredRecord, asked }, now);

test('a question just answered reads as Working until the console read the agent anew, twice', () => {
  const asked = justAnswered();
  const says = (session, a, now = NOW, more) => S.statusLine({ session, record: answeredRecord, current: true, prompt: null, answered: null, pending: [], settledAt: NOW, asked: a, ...more }, now).kind;
  assert.equal(says(needs(1), asked), 'working');
  assert.equal(says(needs(1), asked, NOW, { prompt: undefined }), 'working', 'nor Reading what it asks, before the pane was read');
  assert.equal(S.isWorking({ session: needs(1), record: answeredRecord, settledAt: NOW, asked }, NOW), true, 'Stop and the pace of the reads go with the line');
  // The same read again, or a list that came late: no newer look at the agent.
  assert.equal(after(asked, needs(1)), asked);
  assert.equal(after(asked, needs(0)), asked);
  // The first newer read may have been asked for before the answer; the second was not, and is believed.
  const once = after(asked, needs(2));
  assert.equal(says(needs(2), once), 'working');
  assert.equal(says(needs(2), after(once, needs(2))), 'working', 'the same read counts once');
  assert.equal(after(once, needs(3)), null);
  assert.equal(says(needs(3), null), 'terminal');
  assert.equal(says(needs(1), undefined), 'terminal', 'a client that passes nothing new is told what it was');
});

test('a console that reads the agent no more is believed after STATE_LAG_MS', () => {
  const asked = justAnswered(running('needs-you'));
  const kind = (now) => S.statusLine({ session: running('needs-you'), record: answeredRecord, current: true, prompt: null, answered: null, pending: [], settledAt: NOW, asked }, now).kind;
  assert.equal(kind(NOW + S.STATE_LAG_MS - 1), 'working');
  assert.equal(kind(NOW + S.STATE_LAG_MS), 'terminal');
  assert.equal(after(asked, running('needs-you'), NOW + S.STATE_LAG_MS), null);
});

test('an answer hides no other prompt: an approval, the next question, or another session\'s', () => {
  const asked = justAnswered();
  const at0 = (o) => S.statusLine({ session: needs(1), record: answeredRecord, current: true, prompt: null, answered: null, pending: [], settledAt: NOW, asked, ...o }, NOW).kind;
  const approval = { kind: 'approval', tool: 'Bash', lines: [], key: 'k1' };
  assert.equal(at0({ prompt: approval }), 'approval');
  assert.equal(S.isWorking({ session: needs(1), record: answeredRecord, settledAt: NOW, asked, prompt: approval }, NOW), false);
  assert.equal(at0({ answered: 'approve' }), 'answered');
  assert.equal(at0({ session: needs(1, { id: 'dddd4444' }) }), 'terminal');
  assert.equal(S.askedAfter({ session: needs(1, { id: 'dddd4444' }), record: answeredRecord, asked }, NOW), null);
  const next = record([ask({ answered: true }), ask({ id: 'q2' })]);
  assert.equal(at0({ record: next }), 'question');
  // Answered in turn, its own wait begins.
  const second = S.askedAfter({ session: needs(2), record: next, asked }, NOW + 1000);
  assert.deepEqual([second.key, second.answeredAt], ['id:q2', null]);
  const both = record([ask({ answered: true }), ask({ id: 'q2', answered: true })]);
  assert.equal(S.askedAfter({ session: needs(2), record: both, asked: second }, NOW + 2000).answeredAt, NOW + 2000);
});

test('a console that moved on from the question is believed at once, and its next Needs you is a prompt of its own', () => {
  const working = (n) => running('working', { checkedAt: C(n) });
  assert.equal(after(justAnswered(), working(2)), null, 'read as working after the answer was seen');
  const open = S.askedAfter({ session: needs(1), record: record([ask()]) }, NOW - 2000);
  assert.equal(after(S.askedAfter({ session: working(2), asked: open }, NOW), working(2)), null, 'and before it was');
  // Answered before the console ever said Needs you: a read asked for before the answer can still bring it.
  const early = S.askedAfter({ session: working(1), record: record([ask()]) }, NOW - 2000);
  const asked = after(early, working(1));
  assert.equal(S.isWorking({ session: needs(2), record: answeredRecord, settledAt: NOW, asked: after(asked, needs(2)) }, NOW), true);
});

test('a question last seen open long ago, on another tab or a hidden page, starts no wait', () => {
  const open = S.askedAfter({ session: needs(1), record: record([ask()]) }, NOW - S.STATE_LAG_MS);
  assert.equal(after(S.askedAfter({ session: needs(3), asked: open }, NOW - 1), needs(3)), null);
});

test('only an answer seen to arrive is waited on: not one already there, a question turned down, or a session that ended', () => {
  assert.equal(S.askedAfter({ session: needs(1), record: answeredRecord }, NOW), null);
  const open = S.askedAfter({ session: needs(1), record: record([ask()]) }, NOW);
  assert.equal(S.askedAfter({ session: needs(1), record: record([ask({ error: true })]), asked: open }, NOW), null);
  assert.equal(S.askedAfter({ session: needs(1), asked: open }, NOW), open, 'kept while only the session is read');
  assert.equal(S.askedAfter({ session: { id: 'c1a0de00', status: 'stopped' }, record: answeredRecord, asked: open }, NOW), null);
});

test('after Stop, the agent is not said to have exited while the console still says it works', () => {
  const stopped = record([says('user', 'go', -1), says('user', '[Request interrupted by user]', 0)]);
  assert.equal(line({ session: running('working'), record: stopped }).kind, 'idle');
  assert.equal(line({ session: running('working', { boxText: true }), record: stopped }).kind, 'box');
});

test('a plan is never approved unseen: not from an old copy, nor one the thread does not show whole', () => {
  const plan = { kind: 'approval', plan: true, lines: [], key: 'k2' };
  const shown = record([{ id: 'p', role: 'tool', tool: 'ExitPlanMode', plan: 'Do it', at: at(-1) }]);
  const session = running('needs-you');
  assert.equal(line({ session, prompt: plan, record: shown, current: false }).kind, 'reading');
  assert.equal(line({ session, prompt: plan, record: shown, current: false, unread: true }).whole, false);
  assert.equal(line({ session, prompt: plan, record: record([]) }).whole, false);
  assert.equal(line({ session, prompt: plan, record: shown }).whole, true);
});

test('what became of a message: only one the console refused, and that never reached the box, goes back to be sent again', () => {
  const state = (answer) => S.sendOutcome({ answer }, NOW).change;
  assert.deepEqual(state({ ok: true }), { state: 'sent' });
  assert.deepEqual(state({ ok: true, held: true }), { state: 'held' });
  assert.deepEqual(state({ ok: true, unknown: true }), { state: 'unknown', deliveredAt: NOW });
  assert.deepEqual(state({}), { state: 'unconfirmed' });
  const lost = S.sendOutcome({ err: Object.assign(new Error('timed out'), { name: 'TimeoutError' }) });
  assert.deepEqual([lost.change, lost.putBack], [{ state: 'unconfirmed' }, false]);
  const refusal = (more) => Object.assign(new Error('not running'), { status: 409, answered: true, refused: true, ...more });
  const refused = S.sendOutcome({ err: refusal() });
  assert.deepEqual([refused.change, refused.putBack, refused.toast], [null, true, 'Not sent: not running']);
  assert.equal(S.sendOutcome({ err: refusal({ typed: true }) }).putBack, false);
});

test('a prompt just answered is not asked again while it is still on the screen; another one is', () => {
  const first = { key: 'a' };
  const answered = { prompt: JSON.stringify(first) };
  assert.deepEqual(S.promptAfterRead(first, answered), { prompt: null, answered });
  assert.deepEqual(S.promptAfterRead({ key: 'b' }, answered), { prompt: { key: 'b' }, answered: null });
});

test('the thread as rows: a day line, each item, what the turn changed, then what waits', () => {
  const rows = S.threadRows({
    session: running('working'), settledAt: 0, pending: [{ id: 'm1', text: 'and this', state: 'held' }],
    record: record([says('user', 'go', -3), says('assistant', 'on it', -2), { id: 't1', role: 'tool', tool: 'Bash', text: 'ls', at: at(-1) }], { partial: true }),
  }, NOW);
  assert.deepEqual(rows.map((r) => r.kind), ['earlier', 'day', 'user', 'assistant', 'work', 'pending']);
  assert.equal(rows.find((r) => r.kind === 'work').live, true);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, 'each key is its own');
});

test('an empty thread says why; a question takes answers only while its session runs and nothing came after it', () => {
  const why = (session, more) => S.threadRows({ session, record: record([], more), pending: [], settledAt: 0 })[0].why;
  assert.equal(why({ id: 'x', status: 'stopped' }), 'ended');
  assert.equal(why(running('working'), { writtenAt: null }), 'no-record');
  assert.equal(why(running('done')), 'none');
  const open = (session, entries) => S.threadRows({ session, record: record(entries), pending: [], settledAt: 0 }).find((r) => r.kind === 'ask').open;
  assert.equal(open(running('needs-you'), [ask()]), true);
  assert.equal(open(running('needs-you'), [ask(), says('user', 'never mind', 0)]), false);
  assert.equal(open({ id: 'x', status: 'stopped' }, [ask()]), false);
});

test('Load earlier messages: joined in front, or no more to load', () => {
  const shown = record([says('user', 'b', -1)], { partial: true });
  const before = shown.entries[0].id;
  const got = S.afterEarlier(shown, before, { earlier: true, entries: [says('user', 'a', -5)], partial: false });
  assert.deepEqual([got.record.entries.length, got.record.partial, got.said], [2, false, 'Loaded 1 earlier message']);
  assert.equal(S.afterEarlier(shown, before, { entries: [] }).record.noEarlier, true);
  assert.equal(S.afterEarlier(shown, before, { earlier: true, entries: [], partial: true }).said, 'No earlier messages could be read');
  assert.equal(S.afterEarlier(shown, 'another', { earlier: true, entries: [says('user', 'a', -5)] }).record, shown);
});
