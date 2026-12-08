// Home (public/home.cjs), over the real common.js as the page loads it: the person's sessions sorted into Needs you,
// Needs a fix, Ready to merge and In progress, the rail entry's word, and the Live column's lines for what moved
// between two lists. All of it from the list alone, with no model call.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Home = require('./public/home.cjs');

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

const W = common();
const opts = { W, login: 'allen' };
const url = (n) => `https://github.com/acme/app/pull/${n}`;
const pr = (n, fields) => ({ url: url(n), pr: { number: n, title: `PR ${n}`, state: 'open', review: 'pending', checks: { pass: 46, fail: 0, pending: 0, total: 46 }, queuePosition: null, ...fields } });
// One of allen's private sessions, running and at work, with the pull requests given.
const mine = (id, fields = {}) => ({ id, title: `Session ${id}`, owner: 'allen', startedBy: 'allen', repo: 'acme/app', status: 'running', state: 'working', prs: [], ...fields });
const sectionOf = (summary, id) => summary.sections.find((x) => x.rows.some((r) => r.s.id === id))?.key ?? null;

test('each session sits once, in the most urgent group that holds it', () => {
  const sessions = [
    mine('asks', { state: 'needs-you', lastMessage: { role: 'claude', text: 'Keep it queued,\n or fail the sync?' }, prs: [pr(1, { review: 'approved' })] }),
    mine('failing', { state: 'done', prs: [pr(2, { checks: { pass: 44, fail: 2, pending: 0, total: 46 } })] }),
    mine('changes', { state: 'done', prs: [pr(3, { review: 'changes' })] }),
    mine('ready', { state: 'done', prs: [pr(4, { review: 'approved' })] }),
    mine('draft', { prs: [pr(5, { state: 'draft', checks: { pass: 31, fail: 0, pending: 15, total: 46 } })] }),
    mine('working'),
    mine('idle', { state: 'done' }),
    mine('merged', { status: 'stopped', state: null, stoppedAt: '2026-12-01T10:00:00Z', prs: [pr(6, { state: 'merged' })] }),
    { ...mine('theirs', { state: 'needs-you' }), owner: 'mia', startedBy: 'mia' },
    { ...mine('review'), owner: null, trigger: 'review' },
  ];
  const summary = Home.summarize(sessions, opts);
  assert.deepEqual(summary.sections.map((x) => x.key), ['needs', 'fix', 'ready', 'progress']);
  const where = Object.fromEntries(sessions.map((s) => [s.id, sectionOf(summary, s.id)]));
  assert.deepEqual(where, {
    asks: 'needs', failing: 'fix', changes: 'fix', ready: 'ready', draft: 'progress', working: 'progress',
    idle: null, merged: null, theirs: null, review: null,
  }, 'a question first even with an approved pull request; idle, merged, someone else\'s and a review run are left out');
  const row = (id) => summary.sections.flatMap((x) => x.rows).find((r) => r.s.id === id);
  assert.equal(row('asks').text, 'Keep it queued, or fail the sync?', 'what it waits on: its last message, on one line');
  assert.equal(row('failing').text, '2 of 46 checks failing');
  assert.equal(row('changes').text, 'Changes requested');
  assert.equal(row('ready').text, 'Approved, 46 checks passed');
  assert.equal(row('draft').text, 'Draft, 31 of 46 checks passed, 15 running');
  assert.equal(row('working').text, 'Working, no pull request yet');
  assert.equal(summary.total, 8, 'every session of allen\'s but the review run counts towards a first visit');
  assert.deepEqual(Home.badge(summary), { text: '1 needs you', tone: 'wait' });
});

test('approved is not ready while a check still runs or Woodshed\'s review is at work on it', () => {
  const pending = Home.summarize([mine('a', { state: 'done', prs: [pr(1, { review: 'approved', checks: { pass: 40, fail: 0, pending: 6, total: 46 } })] })], opts);
  assert.equal(sectionOf(pending, 'a'), 'progress');
  const reviewing = Home.summarize([mine('a', { state: 'done', prs: [{ ...pr(1, { review: 'approved' }), runs: ['review'] }] })], opts);
  assert.equal(sectionOf(reviewing, 'a'), 'progress');
  assert.match(reviewing.sections[0].rows[0].text, /Woodshed review running/);
  const unread = Home.summarize([mine('a', { prs: [{ url: url(1), pr: null }] })], opts);
  assert.equal(unread.sections[0].rows[0].text, 'State not read from GitHub yet', 'one GitHub has not answered for yet is never called ready');
});

test('a session paused on its question is in Needs you, after the live ones, and says to resume it', () => {
  const paused = mine('paused', { status: 'stopped', state: 'needs-you', stopReason: 'idle for 1 h', stoppedAt: '2026-12-01T10:00:00Z' });
  const summary = Home.summarize([paused, mine('live', { state: 'needs-you' })], opts);
  assert.deepEqual(summary.sections[0].rows.map((r) => r.s.id), ['live', 'paused']);
  assert.equal(summary.sections[0].rows[1].text, 'Paused on its question. Resume it to answer.');
});

test('the rail\'s word: what needs you, then what is yours to merge or fix, then all clear, and nothing on a first visit', () => {
  assert.deepEqual(Home.badge(Home.summarize([mine('a', { state: 'needs-you' }), mine('b', { state: 'needs-you' })], opts)), { text: '2 need you', tone: 'wait' });
  assert.deepEqual(Home.badge(Home.summarize([mine('a', { state: 'done', prs: [pr(1, { review: 'approved' })] })], opts)), { text: '1 to merge', tone: 'done' });
  assert.deepEqual(Home.badge(Home.summarize([mine('a', { state: 'done', prs: [pr(1, { review: 'changes' })] })], opts)), { text: '1 to fix', tone: 'bad' });
  assert.deepEqual(Home.badge(Home.summarize([mine('a')], opts)), { text: 'all clear', tone: 'done' });
  const first = Home.summarize([{ ...mine('a'), owner: 'mia', startedBy: 'mia' }], opts);
  assert.equal(first.total, 0);
  assert.equal(Home.badge(first), null);
});

test('a console one person uses: every session is theirs', () => {
  const shared = { ...mine('a', { state: 'needs-you' }), owner: null, startedBy: 'octocat' };
  assert.equal(Home.summarize([shared], opts).counts.needs, 0);
  assert.equal(Home.summarize([shared], { ...opts, onePerson: true }).counts.needs, 1);
});

test('Live: a line for each change to a status, a push and a pull request, and none for what did not move', () => {
  const before = [
    mine('a', { head: 'aaa' }),
    mine('b', { state: 'done', prs: [pr(2, { checks: { pass: 44, fail: 2, pending: 0, total: 46 } })] }),
    mine('c', { prs: [pr(3, { state: 'draft' })] }),
    mine('d', { state: 'done', prs: [pr(4, { review: 'approved', checks: { pass: 40, fail: 0, pending: 6, total: 46 } })] }),
    mine('e', { status: 'starting', state: null }),
    mine('quiet', { usage: { cpu: 1 } }),
  ];
  const after = [
    mine('a', { state: 'needs-you', head: 'bbb' }),
    mine('b', { state: 'done', prs: [pr(2, { review: 'approved' })] }),
    mine('c', { prs: [pr(3, {})] }),
    mine('d', { state: 'done', prs: [pr(4, { state: 'merged', review: null, checks: null })] }),
    mine('e'),
    mine('quiet', { usage: { cpu: 2 } }),
    mine('new', { prs: [pr(7, { state: 'draft' })] }),
    mine('f', { prs: [pr(8, { state: 'draft' })] }),
  ];
  // f was on the list before, with no pull request: its draft is a new one.
  before.push(mine('f'));
  const lines = Home.changes(before, after, opts).map((l) => `${l.id}: ${l.text}${l.tone ? ` (${l.tone})` : ''}`);
  assert.deepEqual(lines, [
    'a: asks you something (wait)',
    'a: pushed to its branch',
    'b: PR #2 approved (done)',
    'b: PR #2: 46 checks passed (done)',
    'c: marked PR #3 ready for review',
    'd: PR #4 merged (done)',
    'e: started working',
    'new: started',
    'f: opened draft PR #8',
  ]);
  assert.deepEqual(Home.changes(null, after, opts), [], 'the first list is no change');
  assert.deepEqual(Home.changes(after, after, opts), [], 'the same list twice says nothing');
});

test('Live: a failing check and changes asked for are said once, when they start', () => {
  const passing = [mine('a', { state: 'done', prs: [pr(1, { checks: { pass: 40, fail: 0, pending: 6, total: 46 } })] })];
  const failing = [mine('a', { state: 'done', prs: [pr(1, { review: 'changes', checks: { pass: 45, fail: 1, pending: 0, total: 46 } })] })];
  assert.deepEqual(Home.changes(passing, failing, opts).map((l) => [l.text, l.tone]), [
    ['changes requested on PR #1', 'bad'],
    ['PR #1: 1 of 46 checks failing', 'bad'],
  ]);
  assert.deepEqual(Home.changes(failing, failing, opts), []);
});

test('someone else\'s session moving is not on the person\'s Live column', () => {
  const theirs = (state) => [{ ...mine('x', { state }), owner: 'mia', startedBy: 'mia' }];
  assert.deepEqual(Home.changes(theirs('working'), theirs('needs-you'), opts), []);
});

test('a row that changed group is told apart from one that only came onto Home', () => {
  const first = Home.summarize([mine('a', { state: 'done', prs: [pr(1, { review: 'changes' })] })], opts);
  const { now } = Home.moves(null, first);
  const later = Home.summarize([mine('a', { state: 'done', prs: [pr(1, { review: 'approved' })] }), mine('b')], opts);
  assert.deepEqual(Home.moves(now, later).moved, [{ id: 'a', from: 'fix', to: 'ready' }]);
  assert.deepEqual(Home.moves(null, later).moved, [], 'nothing moved before there was a summary to move from');
});
