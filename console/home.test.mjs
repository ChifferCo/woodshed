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

// home.js, the pane, on a tiny DOM over the real common.js and home.cjs: what it keeps drawn between lists.
function pane(opts) {
  function element(tag) {
    const node = {
      tag, attrs: {}, children: [], className: '', hidden: false, parent: null,
      classList: { toggle(name, on) { const set = new Set(node.className.split(' ').filter(Boolean)); if (on) set.add(name); else set.delete(name); node.className = [...set].join(' '); } },
      setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; }, addEventListener() {},
      append(...c) { for (const x of c) { if (typeof x === 'object') x.parent = this; this.children.push(x); } },
      prepend(x) { x.parent = this; this.children.unshift(x); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
      replaceChildren(...c) { this.children = []; this.append(...c); },
      get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(t) { this.children = [String(t)]; },
    };
    return node;
  }
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'), WoodshedHome: Home };
  class Node { static [Symbol.hasInstance](x) { return typeof x === 'object' && x !== null && 'tag' in x; } }
  const context = vm.createContext({
    window, console, Node, URL, URLSearchParams, fetch: () => new Promise(() => {}), setInterval: () => 0, clearInterval() {},
    document: { addEventListener() {}, querySelector() {}, createElement: element, createTextNode: (t) => t },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  vm.runInContext(fs.readFileSync(new URL('./public/home.js', import.meta.url), 'utf8'), context);
  const find = (node, cls) => (typeof node === 'object' && node.className.split(' ').includes(cls) ? node
    : typeof node === 'object' ? node.children.map((c) => find(c, cls)).find(Boolean) : null);
  return { home: window.Woodshed.createHome(opts), find, W: window.Woodshed };
}

test('Live puts a new line in above the ones it drew, and keeps their elements', () => {
  const { home, find } = pane();
  const data = (sessions) => ({ login: 'allen', sessions });
  const a = [mine('a')];
  const b = [mine('a', { state: 'needs-you' })];
  home.show(true);
  home.update({ data: data(a) });
  home.note(a, b, { login: 'allen' });
  const lines = find(home.el, 'home-lines');
  const first = lines.children[0];
  assert.match(first.textContent, /asks you something/);
  assert.match(first.className, /is-fresh/);
  home.note([mine('a', { state: 'needs-you', head: 'h1' })], [mine('a', { state: 'needs-you', head: 'h2' })], { login: 'allen' });
  assert.equal(lines.children.length, 2);
  assert.match(lines.children[0].textContent, /pushed to its branch/, 'the newest on top');
  assert.equal(lines.children[1], first, 'the line drawn before is the same element, not drawn again');
});

test('the summary is drawn again only when what it shows changed', () => {
  const { home, find } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'needs-you' })] } });
  const card = find(home.el, 'home-card');
  assert.ok(card);
  // A list with only a reading the summary does not show (the machine's usage) leaves it as it was.
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'needs-you', usage: { cpu: 3 } })] } });
  assert.equal(find(home.el, 'home-card'), card, 'the same element: the keyboard keeps its place');
  home.update({ data: { login: 'allen', sessions: [mine('a'), mine('b', { state: 'needs-you' })] } });
  assert.notEqual(find(home.el, 'home-card'), card, 'a session that moved group is drawn');
});

test('a row is not marked moved for what changed since the list kept from the last visit, only after', () => {
  const { home, find } = pane();
  home.show(true);
  const fixing = { login: 'allen', sessions: [mine('a', { state: 'done', prs: [pr(1, { review: 'changes' })] })] };
  const ready = { login: 'allen', sessions: [mine('a', { state: 'done', prs: [pr(1, { review: 'approved' })] })] };
  home.update({ data: fixing, kept: true });
  home.update({ data: ready });
  assert.ok(!find(home.el, 'home-moved'), 'the reload\'s first list against the kept one: no mark');
  home.update({ data: { ...fixing } });
  home.update({ data: { ...ready } });
  assert.match(find(home.el, 'home-moved')?.textContent ?? '', /moved from Needs a fix/, 'a move after that is marked');
});

test('a row whose session can start again shows the Resume it is handed, beside Open, and again once it stops', () => {
  const asked = [];
  const { home, find, W: PW } = pane({
    resume: (s, { small }) => {
      assert.equal(typeof small, 'boolean');
      asked.push(s.id);
      if (!PW.canResumePrivate(s)) return null;
      return PW.h('button', { class: 'resume-it' }, 'Resume');
    },
  });
  home.show(true);
  const fixing = (fields) => ({ login: 'allen', sessions: [mine('a', { state: 'done', prs: [pr(1, { review: 'changes' })], ...fields })] });
  home.update({ data: fixing() });
  assert.ok(find(home.el, 'home-open'), 'Open is there');
  assert.ok(!find(home.el, 'resume-it'), 'a running session has no Resume');
  home.update({ data: fixing({ status: 'stopped', stoppedAt: '2026-12-01T10:00:00Z' }) });
  const actions = find(home.el, 'home-actions');
  assert.deepEqual(actions.children.map((c) => c.textContent), ['Resume', 'Open'], 'drawn again once it stopped, Resume before Open');
  // A compact In progress row gets it too.
  home.update({ data: { login: 'allen', sessions: [mine('d', { status: 'stopped', stoppedAt: '2026-12-01T10:00:00Z', prs: [pr(2, { state: 'draft' })] })] } });
  assert.ok(find(find(home.el, 'is-compact'), 'resume-it'));
  assert.ok(asked.includes('d'));
});
