// Home (public/home.cjs), over the real common.js as the page loads it: the person's sessions sorted into Needs you,
// Ready to merge, Needs a fix and In progress, the first three the Inbox's cards, the rail entry's word, and the marks
// for what moved between two lists. All of it from the list alone, with no model call.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Home = require('./public/home.cjs');

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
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
  assert.deepEqual(summary.sections.map((x) => x.key), ['needs', 'ready', 'fix', 'progress'], 'the Inbox\'s order: a question, what is one click from done, what needs a fix');
  assert.equal(summary.inbox, 4, 'the Inbox holds the first three: In progress is the rail\'s');
  const where = Object.fromEntries(sessions.map((s) => [s.id, sectionOf(summary, s.id)]));
  assert.deepEqual(where, {
    asks: 'needs', failing: 'fix', changes: 'fix', ready: 'ready', draft: 'progress', working: 'progress',
    idle: null, merged: null, theirs: null, review: null,
  }, 'a question first even with an approved pull request; idle, merged, someone else\'s and a review run are left out');
  const row = (id) => summary.sections.flatMap((x) => x.rows).find((r) => r.s.id === id);
  assert.equal(row('asks').text, 'Keep it queued, or fail the sync?', 'what it waits on: its last message, on one line');
  assert.equal(row('asks').question, 'Keep it queued, or fail the sync?', 'the question its card quotes');
  assert.equal(row('asks').state, 'Needs you · asked you a question');
  assert.equal(row('failing').text, '2 of 46 checks failing');
  assert.equal(row('changes').text, 'Changes requested');
  assert.equal(row('ready').text, 'Approved · 46 checks passed');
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
  assert.equal(sectionOf(unread, 'a'), 'progress', 'one GitHub has not answered for yet is never called ready');
  assert.equal(unread.sections[0].rows[0].text, '', 'and says nothing of it until GitHub answers: its chip says it is not read yet');
});

test('a session paused on its question is in Needs you, after the live ones, and says to resume it', () => {
  const paused = mine('paused', { status: 'stopped', state: 'needs-you', stopReason: 'idle for 1 h', stoppedAt: '2026-12-01T10:00:00Z' });
  const summary = Home.summarize([paused, mine('live', { state: 'needs-you' })], opts);
  assert.deepEqual(summary.sections[0].rows.map((r) => r.s.id), ['live', 'paused']);
  const [live, row] = summary.sections[0].rows;
  assert.deepEqual([row.state, row.question, row.text], ['Paused · asked you a question', null, 'Open its chat to resume it and answer.']);
  assert.deepEqual([live.state, live.question, live.text], ['Needs you · asks you something on its screen', null, 'It shows a choice or an approval on its screen: answer it in its chat.']);
  const said = Home.summarize([{ ...paused, lastMessage: { role: 'claude', text: 'Fail it, or keep it queued?' } }], opts).sections[0].rows[0];
  assert.deepEqual([said.state, said.question], ['Paused · asked you a question', 'Fail it, or keep it queued?'], 'a paused one quotes its question too');
});

test('a card says whom its session asked: its person, the session that started it, or another', () => {
  const stateOf = (fields) => Home.summarize([mine('a', { state: 'done', lastMessage: { role: 'claude', text: 'Shall I merge?' }, ...fields })], opts).sections[0].rows[0].state;
  const askedAt = '2026-12-09T10:00:00Z';
  assert.equal(stateOf({ asks: true }), 'Needs you · asked you a question', 'no session started it');
  assert.equal(stateOf({ asks: true, startedFrom: 'p' }), 'Needs you · asked you a question', 'one did, but its last message asks its person');
  assert.equal(stateOf({ askedAt, askedOf: 'p', startedFrom: 'p' }), 'Asked the session that started it a question');
  assert.equal(stateOf({ askedAt, askedOf: 'orchestrator' }), 'Asked another session a question', 'the orchestrator, with no session that started it');
  assert.equal(stateOf({ askedAt, askedOf: 'b', startedFrom: 'p' }), 'Asked another session a question');
});

test('a card quotes a few lines of a long question, the rest in its chat', () => {
  const long = 'Should it retry? '.repeat(60).trim();
  const row = Home.summarize([mine('a', { state: 'needs-you', lastMessage: { role: 'claude', text: long } })], opts).sections[0].rows[0];
  assert.ok(row.question.length <= 360 && row.question.endsWith('…'), row.question.length);
  assert.ok(long.startsWith(row.question.slice(0, -1)));
});

test('a card\'s age is of what it is about, and Needs a fix says whether its session is on it', () => {
  const at = '2026-12-14T10:00:00Z';
  assert.equal(Home.ageOf(mine('a', { lastMessage: { text: 'x', at } }), 'needs'), at);
  assert.equal(Home.ageOf(mine('a', { askedAt: at }), 'needs'), at, 'a question asked of the session that started it');
  assert.equal(Home.ageOf(mine('a', { stoppedAt: at }), 'needs'), null, 'a question\'s age is when it was asked, never a stop');
  assert.equal(Home.ageOf(mine('a', { stoppedAt: at }), 'fix'), at);
  assert.equal(Home.onIt(mine('a'), W), 'The session is on it: working');
  assert.equal(Home.onIt(mine('a', { state: 'done' }), W), 'The session is not on it yet: done');
});

test('Home\'s address says which session its panel shows, and nothing else does', () => {
  assert.equal(Home.inboxAddress('', '5747ed01'), '/home?session=5747ed01');
  assert.equal(Home.inboxAddress('?view=list', '5747ed01'), '/home?view=list&session=5747ed01', 'the Inbox as a page keeps its view');
  assert.equal(Home.inboxAddress('?session=5747ed01', null), '/home');
  assert.equal(Home.openInAddress('?session=5747ed01'), '5747ed01');
  assert.equal(Home.openInAddress('?session=../../x'), null, 'only a session id');
  assert.equal(Home.openInAddress(''), null);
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

test('Marks: a line for each change to a status, a push and a pull request, and none for what did not move', () => {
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

test('Marks: a failing check and changes asked for are said once, when they start', () => {
  const passing = [mine('a', { state: 'done', prs: [pr(1, { checks: { pass: 40, fail: 0, pending: 6, total: 46 } })] })];
  const failing = [mine('a', { state: 'done', prs: [pr(1, { review: 'changes', checks: { pass: 45, fail: 1, pending: 0, total: 46 } })] })];
  assert.deepEqual(Home.changes(passing, failing, opts).map((l) => [l.text, l.tone]), [
    ['changes requested on PR #1', 'bad'],
    ['PR #1: 1 of 46 checks failing', 'bad'],
  ]);
  assert.deepEqual(Home.changes(failing, failing, opts), []);
});

test('Marks: what needs the person, a push, a stop, a failure and every pull request line stand alone; the churn is routine', () => {
  const before = [
    mine('a', { head: 'aaa' }),
    mine('b', { state: 'done', prs: [pr(2, { checks: { pass: 40, fail: 0, pending: 6, total: 46 } })] }),
    mine('c', { state: 'done' }),
    mine('d'),
    mine('e', { status: 'starting', state: null }),
    mine('g', { prs: [] }),
  ];
  const after = [
    mine('a', { state: 'needs-you', head: 'bbb' }),
    mine('b', { state: 'done', prs: [pr(2, { review: 'approved', checks: { pass: 45, fail: 1, pending: 0, total: 46 } })] }),
    mine('c'),
    mine('d', { state: 'done' }),
    mine('e'),
    mine('g', { prs: [pr(9, {})] }),
    mine('new'),
    mine('h', { status: 'stopped', state: null }),
  ];
  before.push(mine('h'));
  const lines = Home.changes(before, after, opts).map((l) => `${l.id}: ${l.text} ${l.routine ? 'routine' : 'alone'} ${l.state}${l.pr ? ` ${l.pr.url.split('/').at(-1)} "${l.short}"` : ''}`);
  assert.deepEqual(lines, [
    'a: asks you something alone needs-you',
    'a: pushed to its branch alone needs-you',
    'b: PR #2 approved alone done 2 "approved"',
    'b: PR #2: 1 of 46 checks failing alone done 2 "1 of 46 checks failing"',
    'c: working again routine working',
    'd: done with its turn routine done',
    'e: started working routine working',
    'g: opened PR #9 alone working 9 "opened"',
    'new: started routine working',
    'h: stopped alone stopped',
  ]);
});

test('Marks: a stretch of routine lines folds into one, each other line stands alone, and a lone routine line stays a line', () => {
  const r = (id, n) => ({ id, title: `Session ${id}`, routine: true, n });
  const k = (id, n) => ({ id, title: `Session ${id}`, routine: false, n });
  const shape = (parts) => parts.map((p) => (p.fold ? `fold ${p.fold.map((l) => l.n).join(',')}` : `line ${p.line.n}`));
  assert.deepEqual(shape(Home.foldActivity([r('a', 1), r('b', 2), r('a', 3), k('c', 4), r('d', 5), k('a', 6), r('b', 7), r('e', 8)])),
    ['fold 1,2,3', 'line 4', 'line 5', 'line 6', 'fold 7,8']);
  assert.deepEqual(shape(Home.foldActivity([r('a', 1)])), ['line 1'], 'a run of one event is a plain line');
  assert.deepEqual(shape(Home.foldActivity([k('a', 1), k('b', 2)])), ['line 1', 'line 2'], 'nothing that matters is ever folded');
  assert.deepEqual(Home.foldActivity([]), []);
});

test('Marks: a fold names its sessions once each, in the order they first moved, and how many more and updates', () => {
  const r = (id) => ({ id, title: `Session ${id}`, routine: true });
  assert.deepEqual(Home.foldWords([r('a'), r('b'), r('a')]), {
    shown: [{ id: 'a', title: 'Session a' }, { id: 'b', title: 'Session b' }], more: 0, updates: 3,
  });
  const many = Home.foldWords([r('a'), r('b'), r('c'), r('d'), r('e'), r('a')]);
  assert.deepEqual(many.shown.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(many.more, 2);
  assert.equal(many.updates, 6);
});

test('someone else\'s session moving is not marked on the person\'s Home', () => {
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
// `answer(path, init)`: what the console answers each call, as {status, body}; unanswered calls wait for good. Each call
// is kept in `calls`. Chat is a stand-in that keeps what it was shown (`chats`). The rest goes to createHome.
function pane({ answer = () => null, ...homeOpts } = {}) {
  const calls = [];
  const chats = [];
  const toasts = [];
  function element(tag) {
    const node = {
      tag, attrs: {}, children: [], className: '', hidden: false, parent: null, listeners: {}, value: '', disabled: false, scrollHeight: 20,
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      // Its box as the layout gives it: none here, unless a test lays it out (`rect`).
      rect: null,
      getBoundingClientRect() { const r = node.rect ?? { left: 0, width: 0 }; return { ...r, right: r.left + r.width }; },
      classList: {
        toggle(name, on) { const set = new Set(node.className.split(' ').filter(Boolean)); if (on) set.add(name); else set.delete(name); node.className = [...set].join(' '); },
        add(...names) { for (const name of names) this.toggle(name, true); },
        remove(...names) { for (const name of names) this.toggle(name, false); },
        contains(name) { return node.className.split(' ').includes(name); },
      },
      setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(k, f) { this.listeners[k] = f; },
      removeEventListener(k, f) { if (this.listeners[k] === f) delete this.listeners[k]; },
      // Focus as a browser keeps it: on one element, lost when that element is moved (into a row not on the page yet).
      focus() { doc.activeElement = this; },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
      contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; },
      closest(sel) { const attr = /^\[([\w-]+)\]$/.exec(sel)?.[1]; for (let n = this; n; n = n.parent) if (n.attrs?.[attr] !== undefined) return { dataset: { session: n.attrs[attr] } }; return null; },
      querySelector(sel) {
        const [, attr, value] = /^\[([\w-]+)="([^"]+)"\]$/.exec(sel) ?? [];
        if (attr) {
          const every = (n) => (typeof n === 'object' ? [n, ...n.children.flatMap(every)] : []);
          return every(this).find((n) => n.attrs[attr] === value) ?? null;
        }
        const [, id, cls] = /^\[data-session="([^"]+)"\] \[class="([^"]*)"\]$/.exec(sel) ?? [];
        const all = (n) => (typeof n === 'object' ? [n, ...n.children.flatMap(all)] : []);
        const row = all(this).find((n) => n.attrs['data-session'] === id);
        return row ? all(row).find((n) => n !== row && n.className === cls) ?? null : null;
      },
      append(...c) {
        for (const x of c) {
          if (typeof x === 'object') {
            if (x.contains(doc.activeElement)) doc.activeElement = null;
            x.parent?.children && (x.parent.children = x.parent.children.filter((k) => k !== x));
            x.parent = this;
          }
          this.children.push(x);
        }
      },
      prepend(x) { x.parent = this; this.children.unshift(x); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
      replaceChildren(...c) { this.children = []; this.append(...c); },
      get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(t) { this.children = [String(t)]; },
    };
    return node;
  }
  const window = {
    WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'),
    WoodshedHome: Home, WoodshedChatThread: require('./public/chatThread.cjs'), WoodshedChatState: require('./public/chatState.cjs'), matchMedia: () => ({ matches: false }),
    // The page's address: Home's ?session says which session its panel shows. `navigate` (below) moves it.
    location: new URL('http://console.test/home'),
    // The tab's drafts, which Home's Answer boxes share with each session's Chat (and its page's box).
    sessionStorage: (() => {
      const kept = new Map();
      return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
    })(),
  };
  class Node { static [Symbol.hasInstance](x) { return typeof x === 'object' && x !== null && 'tag' in x; } }
  const fetch = (path, init = {}) => {
    calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    const reply = answer(path, init);
    if (!reply) return new Promise(() => {});
    return Promise.resolve({ status: reply.status ?? 200, ok: (reply.status ?? 200) < 300, json: async () => reply.body ?? {} });
  };
  const doc = { activeElement: null, addEventListener() {}, querySelector() {}, createElement: element, createTextNode: (t) => t };
  const context = vm.createContext({
    window, console, Node, URL, URLSearchParams, AbortSignal, fetch, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
    document: doc,
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  window.Woodshed.shell = { toast: (text) => toasts.push(text) };
  window.Woodshed.createChat = (opts) => {
    const chat = { opts, shown: [], el: element('div'), show(s) { chat.shown.push(s); } };
    chats.push(chat);
    return chat;
  };
  vm.runInContext(fs.readFileSync(new URL('./public/home.js', import.meta.url), 'utf8'), context);
  const find = (node, cls) => (typeof node === 'object' && node.className.split(' ').includes(cls) ? node
    : typeof node === 'object' ? node.children.map((c) => find(c, cls)).find(Boolean) : null);
  const refreshed = [];
  const navigated = [];
  // A move within the page, as session.js's: the address changes, and Home is drawn again for it.
  const navigate = (href) => {
    navigated.push(href);
    window.location = new URL(href, 'http://console.test/');
    if (kept) home.update({ data: kept });
  };
  const home = window.Woodshed.createHome({ refresh: () => refreshed.push(true), navigate, ...homeOpts });
  let kept = null;
  const update = home.update;
  home.update = (args) => { kept = args.data; update(args); };
  const all = (n) => (typeof n === 'object' ? [n, ...n.children.flatMap(all)] : []);
  // Home's address, as a link or a reload gives it.
  const goTo = (href) => { window.location = new URL(href, 'http://console.test/'); if (kept) home.update({ data: kept }); };
  return { home, find, all, goTo, calls, chats, toasts, refreshed, navigated, doc, window, W: window.Woodshed };
}

// A click on a node as the browser gives it: plain unless `mods` says (`metaKey`, `ctrlKey`, `shiftKey`, `button`).
// Whether its listener kept the browser's own (a link's, to follow its href) is `followed`.
function clickOn(node, mods = {}) {
  let prevented = false;
  node.listeners.click({ metaKey: false, ctrlKey: false, shiftKey: false, button: 0, ...mods, preventDefault() { prevented = true; } });
  return { followed: !prevented };
}

// The promises a click starts settle in a few turns of the microtask queue.
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('what moved is a mark in the orchestrator\'s chat, in time order, drawn by the page and never sent to it', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, chats, calls, find } = pane({ answer: orchestratorAnswer({ state: 'running', sessionId: o.id }) });
  const data = (sessions) => ({ login: 'allen', sessions: [o, ...sessions] });
  const a = [mine('a')];
  const b = [mine('a', { state: 'needs-you' })];
  home.update({ data: data(a) });
  home.show(true);
  await settle();
  const redrawn = [];
  chats[0].redraw = () => redrawn.push(true);
  chats[0].el.hidden = false;
  home.note(a, b, { login: 'allen' });
  home.note([mine('a', { state: 'needs-you', head: 'h1' })], [mine('a', { state: 'needs-you', head: 'h2' })], { login: 'allen' });
  const marks = chats[0].opts.marks();
  assert.equal(marks.length, 2);
  const text = marks.map((m) => m.build().textContent);
  assert.match(text[0], /^\d\d:\d\dSession aasks you something$/, 'its time, its name, what happened');
  assert.match(text[1], /pushed to its branch/);
  assert.ok(marks[0].at <= marks[1].at && marks[0].key !== marks[1].key, 'each with its time and a key of its own');
  assert.equal(redrawn.length, 2, 'the chat draws each new one');
  assert.ok(!calls.some((c) => c.method === 'POST'), 'nothing is sent anywhere: the orchestrator is not woken for a move');
  assert.equal(find(home.el, 'home-marks').hidden, true, 'in the chat, not a list of their own');
});

test('with no conversation to put them in, the marks are a quiet list under the note', async () => {
  const { home, find } = pane({ answer: orchestratorAnswer({ state: 'off', sessionId: null }, false) });
  home.update({ data: { login: 'allen', sessions: [mine('a')] } });
  home.show(true);
  await settle();
  home.note([mine('a')], [mine('a', { state: 'needs-you' })], { login: 'allen' });
  const list = find(home.el, 'home-marks');
  assert.equal(list.hidden, false);
  assert.match(list.textContent, /Session aasks you something/);
});

test('a run of marks between two messages is one block: the churn folded under its sessions\' names, what matters on its own line', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, chats, find, all, navigated } = pane({ answer: orchestratorAnswer({ state: 'running', sessionId: o.id }) });
  const at = (sessions) => ({ login: 'allen', sessions: [o, ...sessions] });
  const one = [mine('a', { state: 'done' }), mine('b', { state: 'done' }), mine('c', { state: 'done' })];
  home.update({ data: at(one) });
  home.show(true);
  await settle();
  chats[0].redraw = () => {};
  chats[0].el.hidden = false;
  const two = [mine('a'), mine('b'), mine('c', { state: 'done' })];
  const three = [mine('a', { state: 'needs-you' }), mine('b'), mine('c', { state: 'done', prs: [pr(5, {})] })];
  home.note(one, two, { login: 'allen' });
  home.note(two, three, { login: 'allen' });
  const marks = chats[0].opts.marks();
  assert.equal(marks.length, 4);
  const toggles = [];
  const specs = chats[0].opts.marksRun(marks, { toggled: (opening) => toggles.push(opening) });
  assert.equal(specs.length, 1, 'the run is drawn as one');
  assert.match(specs[0].sig, /^act:/);
  const block = specs[0].build();
  const kids = find(block, 'home-act-grid').children;
  assert.deepEqual(kids.map((k) => k.className), ['home-act-fold', 'home-act-row is-key', 'home-act-row is-key']);
  const head = find(kids[0], 'home-act-head');
  assert.match(head.textContent, /Session a, Session b · 2 updates$/, 'the fold names its sessions');
  assert.equal(find(head, 'home-act-count').textContent, ' · 2 updates', 'the count apart from the names, which alone shorten');
  const folded = all(kids[0]).filter((n) => n.className === 'home-act-row');
  assert.equal(folded.length, 2, 'and holds each of its lines');
  assert.ok(folded.every((n) => n.hidden), 'folded until opened');
  const caret = find(kids[0], 'home-act-caret');
  assert.equal(caret.attrs['aria-expanded'], 'false');
  head.listeners.click({ target: head });
  assert.ok(folded.every((n) => !n.hidden), 'a press on its line opens it in place');
  assert.equal(caret.attrs['aria-expanded'], 'true');
  assert.deepEqual(toggles, [true], 'the chat is told a fold opened, so it stops following its foot');
  assert.ok(find(specs[0].build(), 'home-act-grid').children[0].children.slice(1).every((n) => !n.hidden), 'and it stays open when the run is drawn again');
  assert.match(kids[1].textContent, /Session aasks you something$/);
  assert.equal(find(kids[1], 'home-act-dot').className, 'home-act-dot is-needs-you', 'with the session\'s state dot');
  assert.match(kids[2].textContent, /Session c#5✓opened$/, 'a pull request line carries its chip, and says the rest beside it');
  // A name opens its session in the panel, as a row does, while it is on the list.
  const name = find(kids[1], 'home-act-who');
  assert.equal(name.attrs.href, '/s/a');
  assert.deepEqual(clickOn(name), { followed: false });
  assert.equal(navigated.at(-1), '/home?session=a');
  assert.deepEqual(clickOn(name, { metaKey: true }), { followed: true }, 'a new tab is the browser\'s');
});

test('an open fold stays open when its first line is dropped, as the oldest are past the most the page keeps', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, chats, find, all } = pane({ answer: orchestratorAnswer({ state: 'running', sessionId: o.id }) });
  const done = [mine('a', { state: 'done' }), mine('b', { state: 'done' }), mine('c', { state: 'done' })];
  home.update({ data: { login: 'allen', sessions: [o, ...done] } });
  home.show(true);
  await settle();
  chats[0].redraw = () => {};
  chats[0].el.hidden = false;
  home.note(done, [mine('a'), mine('b'), mine('c')], { login: 'allen' });
  const marks = chats[0].opts.marks();
  assert.equal(marks.length, 3);
  const rowsOf = (block) => all(find(block, 'home-act-fold')).filter((n) => n.className === 'home-act-row');
  const first = chats[0].opts.marksRun(marks)[0].build();
  find(first, 'home-act-head').listeners.click({ target: {} });
  assert.ok(rowsOf(first).every((n) => !n.hidden), 'opened');
  // The page keeps its newest lines only: the fold's first one goes.
  const trimmed = chats[0].opts.marksRun(marks.slice(1))[0].build();
  assert.equal(rowsOf(trimmed).length, 2);
  assert.ok(rowsOf(trimmed).every((n) => !n.hidden), 'still open on the lines left');
  // Past the most the page keeps, the oldest lines go (and the open fold's keys of them with them, which only memory
  // shows): a fold of lines that came after starts folded.
  const before = [mine('a'), mine('b'), mine('c')];
  let was = before;
  for (let i = 0; i < 200; i += 1) {
    const now = was.map((s, j) => (j === i % 3 ? { ...s, state: s.state === 'done' ? 'working' : 'done' } : s));
    home.note(was, now, { login: 'allen' });
    was = now;
  }
  const kept = chats[0].opts.marks();
  assert.equal(kept.length, 200);
  assert.ok(!kept.some((m) => marks.some((old) => old.key === m.key)), 'the first lines are gone');
  const later = chats[0].opts.marksRun(kept.slice(-3))[0].build();
  assert.ok(rowsOf(later).every((n) => n.hidden), 'a fold of later lines is not open');
});

test('the panel is the Inbox: Needs you, Ready to merge and Needs a fix as cards, in that order, each group with its count', () => {
  const { home, find, all } = pane();
  home.show(true);
  const sessions = [
    mine('w'),
    mine('ok', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    mine('f', { state: 'done', prs: [pr(7, { review: 'changes' })] }),
    mine('q', { state: 'needs-you', lastMessage: { role: 'claude', text: 'Keep it queued?' } }),
    mine('idle', { state: 'done' }),
  ];
  home.update({ data: { login: 'allen', sessions } });
  assert.equal(find(home.el, 'home-inbox-title').textContent, 'Inbox3', 'its head: Inbox and its count');
  assert.equal(find(home.el, 'home-inbox-count').className, 'home-inbox-count is-wait');
  assert.ok(!all(home.el).some((n) => n.attrs?.role === 'tab' || n.attrs?.['data-tab']), 'no tabs');
  const groups = all(find(home.el, 'home-summary')).filter((n) => n.className.startsWith('home-group is-'));
  assert.deepEqual(groups.map((n) => [n.className, find(n, 'home-group-head').textContent]),
    [['home-group is-needs', 'Needs you1'], ['home-group is-ready', 'Ready to merge1'], ['home-group is-fix', 'Needs a fix1']]);
  assert.deepEqual(groups.map((n) => find(n, 'home-group-dot').className), ['home-group-dot is-needs', 'home-group-dot is-ready', 'home-group-dot is-fix']);
  const cards = all(find(home.el, 'home-summary')).filter((n) => n.tag === 'li' && n.className.startsWith('home-item')).map((n) => n.attrs['data-session']);
  assert.deepEqual(cards, ['q', 'ok', 'f'], 'what is at work or idle has no card');
  assert.ok(!all(home.el).some((n) => /Everything else/.test(typeof n === 'object' ? n.children.filter((c) => typeof c === 'string').join('') : '')), 'no line sending the person to the rail');
  assert.equal(find(home.el, 'home-panel-count').textContent, '3', 'the way to the panel carries the same count');
});

test('an empty Inbox is one line', () => {
  const { home, find } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('w'), mine('idle', { state: 'done' })] } });
  assert.equal(find(home.el, 'home-inbox-empty').textContent, 'Nothing needs you.');
  assert.equal(find(home.el, 'home-summary').children[0], find(home.el, 'home-inbox-empty'), 'first, over the list of sessions');
  assert.equal(find(home.el, 'home-inbox-count').hidden, true, 'no count');
  assert.ok(!find(home.el, 'home-inbox-foot'));
});

test('each card says what to act on: the question quoted, what the review and checks say, what failed and whether its session is on it', () => {
  const { home, find, all } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [
    mine('q', { state: 'needs-you', lastMessage: { role: 'claude', text: 'Keep it queued,\n or fail the sync?', at: new Date(Date.now() - 12 * 60_000).toISOString() } }),
    mine('ok', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    mine('f', { prs: [pr(7, { checks: { pass: 44, fail: 2, pending: 0, total: 46 } })] }),
  ] } });
  const card = (id) => all(home.el).find((n) => n.tag === 'li' && n.attrs['data-session'] === id);
  const q = card('q');
  assert.equal(find(q, 'home-item-state').textContent, 'Needs you · asked you a question');
  const quote = find(q, 'home-quote');
  assert.deepEqual([quote.tag, quote.textContent], ['blockquote', 'Keep it queued, or fail the sync?']);
  assert.equal(find(q, 'home-item-age').textContent, '12 min ago');
  assert.ok(!find(q, 'prchip'), 'a question has no chip to show');
  const ok = card('ok');
  assert.ok(find(ok, 'prchip'), 'its pull request\'s chip');
  assert.equal(find(ok, 'home-item-meta').textContent, 'Approved · 46 checks passed', 'only what the console has read');
  const link = find(ok, 'home-item-link');
  assert.deepEqual([link.textContent, link.attrs.href, link.attrs.target], ['View on GitHub ↗', url(8), '_blank']);
  const f = card('f');
  assert.deepEqual(all(f).filter((n) => n.className?.startsWith('home-item-meta')).map((n) => [n.className, n.textContent]),
    [['home-item-meta is-bad', '2 of 46 checks failing'], ['home-item-meta', 'The session is on it: working']]);
});

test('with only the orchestrator asking, the Needs you tab says where its question is', () => {
  const { home, find } = pane();
  home.show(true);
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'needs-you', title: 'Orchestrator' });
  home.update({ data: { login: 'allen', sessions: [o, mine('w')] } });
  assert.equal(find(home.el, 'home-inbox-empty').textContent, 'Your orchestrator asks you something: its question is the latest message in its chat.');
});

test('a card\'s title puts the session\'s own Chat in the panel under its head, the address saying which; ‹ goes back', () => {
  const { home, find, all, chats, navigated, window } = pane({ menu: (button, s) => opened.push([button.attrs['data-menu-for'], s.id]) });
  const opened = [];
  home.show(true);
  const q = mine('q', { state: 'needs-you', prs: [pr(4)] });
  home.update({ data: { login: 'allen', sessions: [q, mine('w')] } });
  const title = find(home.el, 'home-item-title');
  assert.deepEqual([title.tag, title.attrs.href, title.textContent], ['a', '/s/q', 'Session q'], 'its title, a link to its page');
  clickOn(title);
  assert.deepEqual(navigated, ['/home?session=q'], 'the address says which session is open');
  assert.equal(window.location.search, '?session=q');
  assert.equal(find(home.el, 'home-summary').hidden, true, 'the Inbox gives way');
  assert.equal(find(home.el, 'home-sess').hidden, false);
  assert.equal(chats.length, 1, 'a Chat made for the panel (no orchestrator here)');
  assert.equal(chats[0].shown.at(-1).id, 'q', 'showing that session, as its Chat tab does');
  assert.equal(chats[0].el.className.includes('home-sess-chat'), true);
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session q');
  assert.equal(find(home.el, 'home-sess-word').textContent, 'Needs you');
  assert.deepEqual(all(find(home.el, 'home-sess-tabs')).filter((n) => n.tag === 'a').map((a) => [a.textContent, a.attrs.href]),
    [['TUI', '/s/q?tab=tui'], ['Terminal', '/s/q?tab=terminal'], ['Review', '/s/q?tab=review']]);
  find(home.el, 'home-sess-menu').listeners.click({ preventDefault() {}, stopPropagation() {}, currentTarget: find(home.el, 'home-sess-menu') });
  assert.deepEqual(opened, [['home:q', 'q']], 'its ⋯ is the rail card\'s menu');
  assert.equal(find(home.el, 'home-panel-expand').attrs.href, '/s/q', '⤢ opens its page');
  chats[0].opts.openTerminal();
  assert.equal(navigated.at(-1), '/s/q?tab=tui', 'its Chat\'s way to the TUI goes to its page');
  window.location = new URL('http://console.test/home?session=q');
  // Picked again with a new list: the same Chat, the session's new state.
  home.update({ data: { login: 'allen', sessions: [{ ...q, state: 'working' }, mine('w')] } });
  assert.equal(chats[0].shown.at(-1).state, 'working');
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(navigated.at(-1), '/home', '‹ takes the session out of the address');
  assert.equal(find(home.el, 'home-summary').hidden, false);
  assert.equal(chats[0].shown.at(-1), null, 'the Chat stops reading once it is not shown');
  assert.equal(find(home.el, 'home-panel-expand').attrs.href, '/home?view=list', '⤢ opens the Inbox as a page');
});

test('a session the address names opens in the panel, one in the Inbox or not: a reload, a shared link', () => {
  const { home, find, chats, goTo } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' }), mine('w')] } });
  goTo('/home?session=w');
  assert.equal(find(home.el, 'home-sess').hidden, false);
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session w', 'one at work, which the Inbox does not hold');
  assert.equal(chats.at(-1).shown.at(-1).id, 'w');
  goTo('/home?session=00000000');
  assert.equal(find(home.el, 'home-sess').hidden, true, 'one not on the list: the Inbox');
  goTo('/home');
  assert.equal(find(home.el, 'home-summary').hidden, false);
});

test('a session picked while the panel is hidden shows it; back to the Inbox it is hidden again, as the person left it', () => {
  const store = new Map([['woodshed-home-panel-hidden:allen', '1']]);
  const { home, find, window, goTo } = pane();
  window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('w')] } });
  assert.ok(home.el.className.includes('is-panel-hidden'));
  goTo('/home?session=w');
  assert.ok(!home.el.className.includes('is-panel-hidden'));
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session w');
  find(home.el, 'home-sess-back').listeners.click();
  assert.ok(home.el.className.includes('is-panel-hidden'));
  assert.equal(store.get('woodshed-home-panel-hidden:allen'), '1', 'what the person picked is kept');
  // ▸| with a session open hides the panel, the session out of the address with it.
  store.delete('woodshed-home-panel-hidden:allen');
  find(home.el, 'home-panel-show').listeners.click();
  goTo('/home?session=w');
  assert.ok(!home.el.className.includes('is-panel-hidden'));
  find(home.el, 'home-panel-hide').listeners.click();
  assert.equal(window.location.search, '', 'no session open');
  assert.ok(home.el.className.includes('is-panel-hidden'));
  // An address naming no session on the list (a stale link) leaves a hidden panel hidden.
  goTo('/home?session=00000000');
  assert.ok(home.el.className.includes('is-panel-hidden'));
});

test('on a phone a session the address names opens the sheet, and ‹ on its bar closes both', () => {
  const { home, find, window, goTo, navigated } = pane();
  window.matchMedia = () => ({ matches: true });
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('w')] } });
  goTo('/home?session=w');
  assert.ok(home.el.className.includes('is-sheet'));
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session w');
  find(home.el, 'home-panel-close').listeners.click();
  assert.equal(navigated.at(-1), '/home');
  assert.ok(!home.el.className.includes('is-sheet'));
});

test('a session whose conversation cannot show opens its head, which says so, and an open one that stops says so', () => {
  const { home, find, chats } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('s', { status: 'starting', state: null, prs: [pr(3, { review: 'changes' })] })] } });
  clickOn(find(home.el, 'home-item-title'));
  assert.equal(find(home.el, 'home-sess').hidden, false, 'its head, in the panel');
  assert.equal(find(home.el, 'home-sess-title').attrs.href, '/s/s', 'its name a link to its page');
  assert.match(find(find(home.el, 'home-sess'), 'home-talk-note').textContent, /shows here once it runs/);
  find(home.el, 'home-sess-back').listeners.click();
  home.update({ data: { login: 'allen', sessions: [mine('s', { state: 'needs-you' })] } });
  clickOn(find(home.el, 'home-item-title'));
  home.update({ data: { login: 'allen', sessions: [mine('s', { status: 'stopped', state: 'needs-you' })] } });
  assert.equal(chats[0].shown.at(-1), null);
  assert.equal(find(find(home.el, 'home-sess'), 'home-talk-note').hidden, false);
  home.update({ data: { login: 'allen', sessions: [] } });
  assert.equal(find(home.el, 'home-sess').hidden, true, 'gone from the list: back to it');
});

test('▸| hides the panel, remembered in the browser for the person, and Needs you on the head shows it again', () => {
  const store = new Map();
  const { home, find, window } = pane();
  window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  assert.ok(!home.el.className.includes('is-panel-hidden'));
  find(home.el, 'home-panel-hide').listeners.click();
  assert.ok(home.el.className.includes('is-panel-hidden'));
  assert.deepEqual([...store], [['woodshed-home-panel-hidden:allen', '1']]);
  // Another page of the same browser keeps it.
  const again = pane();
  again.window.localStorage = window.localStorage;
  again.home.show(true);
  again.home.update({ data: { login: 'allen', sessions: [] } });
  assert.ok(again.home.el.className.includes('is-panel-hidden'));
  find(home.el, 'home-panel-show').listeners.click();
  assert.ok(!home.el.className.includes('is-panel-hidden'));
  assert.equal(store.size, 0);
});

test('on a phone the panel is a sheet, opened from the chat\'s head and closed with ‹', () => {
  const { home, find, window } = pane();
  window.matchMedia = () => ({ matches: true });
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  assert.ok(!home.el.className.includes('is-sheet'));
  assert.equal(find(home.el, 'home-count').textContent, '1 needs you', 'the head says what needs you with the sheet closed');
  find(home.el, 'home-panel-show').listeners.click();
  assert.ok(home.el.className.includes('is-sheet'));
  find(home.el, 'home-panel-close').listeners.click();
  assert.ok(!home.el.className.includes('is-sheet'));
});

test('the list\'s own page shows the panel alone, its ‹ back to Home', () => {
  const { home, find, window, navigated } = pane();
  window.location = { search: '?view=list' };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  assert.ok(home.el.className.includes('is-list-page'));
  assert.equal(find(home.el, 'home-main').hidden, true, 'no chat');
  find(home.el, 'home-panel-close').listeners.click();
  assert.deepEqual(navigated, ['/home']);
});

test('the list\'s own page hides the orchestrator\'s Chat, so it reads nothing, and Home shows it again', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, chats, window } = pane({ answer: orchestratorAnswer({ state: 'running', sessionId: o.id }) });
  window.location = { search: '?view=list' };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [o, mine('q', { state: 'needs-you' })] } });
  await settle();
  home.update({ data: { login: 'allen', sessions: [o, mine('q', { state: 'needs-you' })] } });
  const orchChat = chats.find((c) => c.shown.some((s) => s?.id === o.id));
  assert.ok(!orchChat || orchChat.shown.at(-1) === null, 'never shown its conversation, or hidden: a hidden Chat (chat.js show(null)) reads nothing');
  // Back to Home's two columns: its conversation, read again.
  window.location = { search: '' };
  home.update({ data: { login: 'allen', sessions: [o, mine('q', { state: 'needs-you', title: 'moved' })] } });
  await settle();
  const back = chats.find((c) => c.shown.some((s) => s?.id === o.id));
  assert.equal(back?.shown.at(-1)?.id, o.id);
});

test('the summary is drawn again only when what it shows changed', () => {
  const { home, find } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'needs-you' })] } });
  const card = find(home.el, 'home-items');
  assert.ok(card);
  // A list with only a reading the summary does not show (the machine's usage) leaves it as it was.
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'needs-you', usage: { cpu: 3 } })] } });
  assert.equal(find(home.el, 'home-items'), card, 'the same element: the keyboard keeps its place');
  home.update({ data: { login: 'allen', sessions: [mine('a'), mine('b', { state: 'needs-you' })] } });
  assert.notEqual(find(home.el, 'home-items'), card, 'a session that moved group is drawn');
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

test('the person\'s orchestrator is no row of Home\'s and no mark of what moved: its conversation says it', () => {
  const orchestrator = mine('o', { orchestrator: true, state: 'needs-you', title: 'Orchestrator' });
  const summary = Home.summarize([orchestrator, mine('a')], opts);
  assert.equal(sectionOf(summary, 'o'), null);
  assert.equal(summary.total, 1);
  assert.deepEqual(Home.changes([{ ...orchestrator, state: 'working' }], [orchestrator], opts), []);
});

test('an Answer box only where a message reaches the session, and saying when its screen asks first', () => {
  assert.deepEqual(Home.canAnswer(mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z' }), W), { screen: false }, 'a question it asked: at its prompt');
  assert.deepEqual(Home.canAnswer(mine('a', { state: 'needs-you' }), W), { screen: true }, 'a choice or approval on its screen');
  assert.equal(Home.canAnswer(mine('a', { status: 'stopped', state: 'needs-you', stopReason: 'idle for 1 h' }), W), null, 'paused on it: Resume first');
  assert.equal(Home.canAnswer(mine('a'), W), null, 'at work: nothing to answer');
});

test('Tell it to fix says what failed and where to read why, in fixed words', () => {
  const failing = { url: url(7), pr: { state: 'open', review: 'pending', checks: { pass: 44, fail: 2, pending: 0, total: 46 } } };
  assert.equal(Home.fixMessage(failing, 'PR #7'),
    `PR #7 needs a fix: 2 of 46 checks failing. Read the failed checks (gh pr checks ${url(7)}, then the failed runs' logs), fix it on this branch, and push.`);
  const changes = { url: url(8), pr: { state: 'open', review: 'changes', checks: { pass: 46, fail: 0, pending: 0, total: 46 } } };
  assert.equal(Home.fixMessage(changes, 'PR #8'),
    `PR #8 needs a fix: changes were requested on it. Read the review (gh pr view ${url(8)} --comments), fix it on this branch, and push.`);
  const both = { url: url(9), pr: { ...changes.pr, checks: failing.pr.checks } };
  assert.match(Home.fixMessage(both, 'PR #9'), /^PR #9 needs a fix: changes were requested on it, and 2 of 46 checks failing\. Read the review .* and the failed checks /);
  assert.equal(Home.fixMessage({ url: url(10), pr: { state: 'open', review: 'approved', checks: { pass: 46, fail: 0, pending: 0, total: 46 } } }, 'PR #10'), null);
});

test('the orchestrator\'s word on Home\'s head is My settings\' Right now', () => {
  const words = (now) => Home.orchestratorWords(now).text;
  assert.equal(words({ state: 'running', until: '18:00' }), 'Running · until 18:00, your working hours');
  assert.equal(words({ state: 'running' }), 'Running');
  assert.equal(words({ state: 'running', finishing: true }), 'Running · finishing its turn');
  assert.equal(words({ state: 'outside', next: 0 }), 'Outside your hours');
  assert.equal(words({ state: 'paused' }), 'Paused');
  assert.equal(words({ state: 'starting' }), 'Starting');
  assert.equal(words({ state: 'failed', why: 'x' }), 'Did not start');
  assert.equal(words({ state: 'refused', why: 'x' }), 'Not started');
  assert.equal(words({ state: 'off' }), 'Off');
  assert.equal(words(null), 'Off');
});

const orchestratorAnswer = (now, on = true) => (path) => (path === '/api/my/orchestrator' ? { body: { settings: { on }, now } } : { body: { ok: true } });

test('Home holds the orchestrator\'s own Chat while it runs, its box saying what it is for', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, find, chats } = pane({ answer: orchestratorAnswer({ state: 'running', until: '18:00', sessionId: o.id }) });
  home.update({ data: { login: 'allen', sessions: [o, mine('a')] } });
  home.show(true);
  await settle();
  assert.equal(find(home.el, 'home-orch').textContent, 'Your orchestrator · Running · until 18:00, your working hours · TUI · Terminal');
  assert.equal(find(home.el, 'home-orch-word').attrs.href, '/settings#my-orchestrator', 'the words open its group on My settings');
  assert.equal(chats.length, 1, 'one Chat, made once');
  assert.equal(chats[0].shown.at(-1).id, o.id, 'showing the orchestrator session');
  assert.equal(chats[0].opts.placeholder('claude'), 'Ask about your sessions, answer for you, start one…');
  assert.equal(chats[0].opts.focusOnShow, false, 'Home keeps the focus where it is');
  assert.equal(find(home.el, 'home-talk-note').hidden, true);
  home.show(false);
  assert.equal(chats[0].shown.at(-1), null, 'hidden with Home, so it stops reading');
});

test('with the orchestrator off, Home says where to turn it on and holds no conversation', async () => {
  const { home, find, chats } = pane({ answer: orchestratorAnswer({ state: 'off', sessionId: null }, false) });
  home.update({ data: { login: 'allen', sessions: [mine('a')] } });
  home.show(true);
  await settle();
  assert.equal(find(home.el, 'home-orch').textContent, 'Your orchestrator · Off');
  assert.equal(find(home.el, 'home-talk-note').textContent, 'Turn on the orchestrator in My settings to talk to your sessions from here.');
  assert.equal(chats.length, 0);
});

test('a console with no orchestrator shows neither its word nor its place', async () => {
  const { home, find } = pane({ answer: (path) => (path === '/api/my/orchestrator' ? { status: 404, body: { error: 'no' } } : null) });
  home.update({ data: { login: 'allen', sessions: [mine('a')] } });
  home.show(true);
  await settle();
  assert.equal(find(home.el, 'home-orch').hidden, true);
  assert.equal(find(home.el, 'home-talk').hidden, true);
});

test('a stopped orchestrator has Resume on the head, which resumes it in place', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, status: 'stopped', state: null, stoppedBy: 'allen', stopReason: 'stopped from the console', title: 'Orchestrator' });
  const { home, find, calls, refreshed } = pane({ answer: orchestratorAnswer({ state: 'paused', sessionId: o.id }) });
  home.update({ data: { login: 'allen', sessions: [o] } });
  home.show(true);
  await settle();
  assert.match(find(home.el, 'home-orch').textContent, /Paused/);
  find(home.el, 'home-orch-resume').listeners.click();
  await settle();
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === `/api/my/sessions/${o.id}/resume`));
  assert.ok(refreshed.length, 'the list is read again');
});

test('an Answer box sends to the row\'s own session, as its message box does', async () => {
  const asks = mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z', lastMessage: { role: 'claude', text: 'Fail it, or keep it queued?' } });
  const { home, find, calls, toasts } = pane({ answer: (path) => (path === '/api/sessions/a/send' ? { body: { ok: true } } : null) });
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [asks] } });
  const field = find(home.el, 'home-answer-field');
  assert.equal(field.attrs['aria-label'], 'Answer Session a');
  assert.equal(find(home.el, 'home-answer-note').hidden, true, 'at its prompt: nothing to say about its screen');
  field.value = '  Keep it queued.  ';
  find(home.el, 'home-answer-send').listeners.click();
  await settle();
  const sent = calls.find((c) => c.path === '/api/sessions/a/send');
  assert.deepEqual(sent?.body, { text: 'Keep it queued.' });
  assert.equal(field.value, '', 'out of the box once sent');
  assert.deepEqual(toasts, ['Sent to Session a']);
  // A session whose screen asks first says so under its box, and one paused on its question has none.
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'needs-you' }), mine('b', { status: 'stopped', state: 'needs-you', stopReason: 'idle for 1 h' })] } });
  assert.equal(find(home.el, 'home-answer-note').hidden, false);
  assert.equal(find(home.el, 'home-answer-note').parent.parent.attrs['data-session'], 'a');
});

test('an Answer box takes up what was typed in the session\'s Chat in the panel since it was made', () => {
  const asks = mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z' });
  const { home, find, window, doc } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [asks] } });
  const field = find(home.el, 'home-answer-field');
  field.value = 'Keep it';
  field.listeners.input();
  assert.equal(window.sessionStorage.getItem('woodshed-draft:a'), 'Keep it', 'the session\'s draft');
  // Open chat: its Chat (chat.js) reads the same draft as it shows, and keeps each change to it there.
  clickOn(find(home.el, 'home-item-title'));
  doc.activeElement = null;
  window.sessionStorage.setItem('woodshed-draft:a', 'Keep it queued, and retry at six.');
  // ‹ back to the list: the box shows the draft as it is now, not as it was when the box was made.
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(find(home.el, 'home-answer-field'), field, 'the same box');
  assert.equal(field.value, 'Keep it queued, and retry at six.');
  // Sent from the Chat: the box is empty too.
  clickOn(find(home.el, 'home-item-title'));
  window.sessionStorage.removeItem('woodshed-draft:a');
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(field.value, '');
  // Never under the person's own typing: a box with the focus keeps what is in it when the list is drawn again.
  field.focus();
  field.value = 'Fail it';
  window.sessionStorage.setItem('woodshed-draft:a', 'something older');
  home.update({ data: { login: 'allen', sessions: [asks, mine('b', { state: 'needs-you' })] } });
  assert.equal(find(home.el, 'home-answer-field'), field);
  assert.equal(field.value, 'Fail it');
});

test('with storage blocked, an unsent answer stays in its box when the list is drawn again', () => {
  const asks = mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z' });
  const { home, find, window } = pane();
  const blocked = () => { throw new Error('SecurityError: the operation is insecure'); };
  window.sessionStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [asks] } });
  const field = find(home.el, 'home-answer-field');
  field.value = 'Keep it queued';
  field.listeners.input();
  // Out of the box, then its Chat opened and closed in the panel: the list is drawn again.
  clickOn(find(home.el, 'home-item-title'));
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(find(home.el, 'home-answer-field'), field);
  assert.equal(field.value, 'Keep it queued');
});

test('an Answer the console refuses comes back to the box', async () => {
  const { home, find } = pane({ answer: (path) => (path === '/api/sessions/a/send' ? { status: 409, body: { error: 'try again in a few seconds' } } : null) });
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z' })] } });
  const field = find(home.el, 'home-answer-field');
  field.value = 'Keep it queued.';
  find(home.el, 'home-answer-send').listeners.click();
  await settle();
  assert.equal(field.value, 'Keep it queued.');
});

test('Tell it to fix sends its fixed words, then says fixing… until the row leaves Needs a fix', async () => {
  const failing = pr(7, { checks: { pass: 44, fail: 2, pending: 0, total: 46 } });
  const { home, find, calls } = pane({ answer: (path) => (path === '/api/sessions/f/send' ? { body: { ok: true } } : null) });
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('f', { state: 'done', prs: [failing] })] } });
  find(home.el, 'home-fix').listeners.click();
  await settle();
  const sent = calls.find((c) => c.path === '/api/sessions/f/send');
  assert.match(sent.body.text, /^PR #7 needs a fix: 2 of 46 checks failing\./);
  assert.equal(find(home.el, 'home-fixing')?.textContent, 'fixing…');
  assert.ok(!find(home.el, 'home-fix'));
  // Still failing a moment later: still fixing.
  home.update({ data: { login: 'allen', sessions: [mine('f', { state: 'working', prs: [failing] })] } });
  assert.equal(find(home.el, 'home-fixing')?.textContent, 'fixing…');
  // Its checks pass: the row is in progress, and failing again later it can be told again.
  home.update({ data: { login: 'allen', sessions: [mine('f', { state: 'working', prs: [pr(7)] })] } });
  home.update({ data: { login: 'allen', sessions: [mine('f', { state: 'done', prs: [failing] })] } });
  assert.ok(find(home.el, 'home-fix'), 'told again once it fails again');
  // A stopped session has nothing to take a message: Open only.
  home.update({ data: { login: 'allen', sessions: [mine('f', { status: 'stopped', state: null, stopReason: 'idle for 1 h', prs: [failing] })] } });
  assert.ok(!find(home.el, 'home-fix'));
});

test('the orchestrator has no rail card, and its own address opens Home unless it asks for a tab', () => {
  const o = mine('o', { orchestrator: true });
  assert.equal(Home.onRail(o), false);
  assert.equal(Home.onRail(mine('a')), true);
  assert.equal(Home.opensHome(o, { W, login: 'allen', tab: null }), true);
  assert.equal(Home.opensHome(o, { W, login: 'allen', tab: 'tui' }), false, 'its TUI, from Home\'s head');
  assert.equal(Home.opensHome({ ...o, owner: 'mia' }, { W, login: 'allen', tab: null }), false, 'someone else\'s is theirs to open');
  assert.equal(Home.opensHome(mine('a'), { W, login: 'allen', tab: null }), false);
  // session.js asks these: the rail's listing, Mine's and Everyone's alike, and the route before it draws a session.
  const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
  assert.match(source, /function railListing\(\) \{\n[^}]*data\.sessions\.filter\(window\.WoodshedHome\.onRail\)/);
  assert.match(source, /window\.WoodshedHome\.opensHome\(named, [^\n]*\n\s*window\.history\.replaceState\(null, '', '\/home'\);/);
});

test('the rail\'s Home entry marks the orchestrator: working, running, a ring while paused or outside hours, nothing off', () => {
  const mark = (state, s) => Home.orchestratorMark(state && { state }, s);
  assert.deepEqual(mark('running', mine('o', { state: 'working' })), { word: 'working', tone: 'work' });
  assert.deepEqual(mark('running', mine('o', { state: 'done' })), { word: 'running', tone: 'done' });
  assert.deepEqual(mark('starting', null), { word: 'starting', tone: 'work' });
  assert.deepEqual(mark('outside', null), { word: 'outside hours', tone: 'ring' });
  assert.deepEqual(mark('paused', null), { word: 'paused', tone: 'ring' });
  assert.deepEqual(mark('failed', null), { word: 'not started', tone: 'ring' });
  assert.equal(mark('off', null), null);
  assert.equal(mark(null, null), null);
});

test('the orchestrator asking the person counts in Home\'s word, with no row', () => {
  const asking = mine('o', { orchestrator: true, state: 'needs-you' });
  const summary = Home.summarize([asking, mine('a', { state: 'needs-you' })], opts);
  assert.equal(summary.orchestratorAsks, true);
  assert.equal(summary.counts.needs, 1, 'one row: the other session');
  assert.deepEqual(Home.badge(summary), { text: '2 need you', tone: 'wait' });
  assert.equal(Home.summarize([{ ...asking, status: 'stopped', stopReason: 'idle for 1 h' }], opts).orchestratorAsks, false, 'one stopped asks nothing now');
  assert.equal(Home.summarize([{ ...asking, owner: 'mia', startedBy: 'mia' }], opts).orchestratorAsks, false, 'someone else\'s');
});

test('Home\'s head links the orchestrator\'s own TUI and Terminal while it runs: its Chat is Home\'s', async () => {
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'done', title: 'Orchestrator' });
  const { home, find } = pane({ answer: orchestratorAnswer({ state: 'running', sessionId: o.id }) });
  home.update({ data: { login: 'allen', sessions: [o] } });
  home.show(true);
  await settle();
  const links = find(home.el, 'home-orch-tabs').children.filter((c) => typeof c === 'object' && c.tag === 'a');
  assert.deepEqual(links.map((a) => [a.textContent, a.attrs.href]), [['TUI', `/s/${o.id}?tab=tui`], ['Terminal', `/s/${o.id}?tab=terminal`]]);
  assert.deepEqual(home.orchestratorMark(), { word: 'running', tone: 'done' }, 'the rail\'s mark, from the same read');
});

test('someone typing an answer keeps the box and the caret when the summary is drawn again around it', () => {
  const asks = (fields) => mine('a', { state: 'done', askedAt: '2026-12-09T10:00:00Z', ...fields });
  const { home, find, doc } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [asks(), mine('b')] } });
  const field = find(home.el, 'home-answer-field');
  field.value = 'Keep it queued';
  field.focus();
  field.setSelectionRange(4, 4);
  // Another row's state changes: the summary is drawn again, and the box moves into its row's new element.
  home.update({ data: { login: 'allen', sessions: [asks(), mine('b', { state: 'needs-you' })] } });
  assert.equal(find(home.el, 'home-answer-field'), field, 'the same box');
  assert.equal(doc.activeElement, field, 'still where the person types');
  assert.deepEqual([field.selectionStart, field.selectionEnd], [4, 4], 'the caret where it was');
});

test('Resume is in a stopped session\'s Chat, never on its row: the head has it with no conversation, Chat\'s foot under a kept one', () => {
  const { home, find, chats, W: PW } = pane({
    resume: (s, { small }) => {
      assert.equal(typeof small, 'boolean');
      if (!PW.canResumePrivate(s)) return null;
      return PW.h('button', { class: 'resume-it' }, 'Resume');
    },
  });
  home.show(true);
  const fixing = (fields) => ({ login: 'allen', sessions: [mine('a', { state: 'done', prs: [pr(1, { review: 'changes' })], ...fields })] });
  home.update({ data: fixing() });
  assert.ok(!find(home.el, 'resume-it'), 'a running session has no Resume');
  home.update({ data: fixing({ status: 'stopped', stoppedAt: '2026-12-01T10:00:00Z' }) });
  assert.ok(!find(find(home.el, 'home-summary'), 'resume-it'), 'no Resume on the card');
  assert.ok(!find(home.el, 'home-fix'), 'nor Tell it to fix, which is for a running one');
  clickOn(find(home.el, 'home-item-title'));
  const head = find(home.el, 'home-sess-head');
  assert.ok(find(head, 'resume-it'), 'its head has Resume, as it kept no conversation');
  assert.equal(find(head, 'home-sess-word').textContent, 'Stopped');
  // One that kept its conversation shows it, and Chat's foot (panelEnded) has Resume: the head has none.
  home.update({ data: fixing({ status: 'stopped', stoppedAt: '2026-12-01T10:00:00Z', conversationSavedAt: '2026-12-01T10:00:00Z' }) });
  assert.ok(!find(find(home.el, 'home-sess-head'), 'resume-it'));
  assert.equal(chats.at(-1).shown.at(-1).id, 'a');
  const foot = chats.at(-1).opts.ended(chats.at(-1).shown.at(-1));
  assert.ok(foot.some((part) => find(part, 'resume-it')), 'its Chat\'s foot has Resume');
});

test('a card holds its controls: Open chat on each, Answer on Needs you, View on GitHub on Ready to merge, Tell it to fix on Needs a fix', () => {
  const { home, find, all } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [
    mine('q', { state: 'needs-you' }),
    mine('f', { state: 'done', prs: [pr(1, { review: 'changes' })] }),
    mine('r', { state: 'done', prs: [pr(2, { review: 'approved' })] }),
    mine('w'),
  ] } });
  const controls = (card) => all(card).filter((n) => n.tag === 'button' || n.tag === 'a').map((b) => b.textContent);
  const cardOf = (id) => all(home.el).find((n) => n.tag === 'li' && n.attrs['data-session'] === id);
  assert.deepEqual(controls(cardOf('q')), ['Session q', 'Send', 'Open chat']);
  assert.ok(find(cardOf('q'), 'home-answer-field'));
  assert.deepEqual(controls(cardOf('f')), ['PR #1✗', 'Session f', 'Open chat', 'Tell it to fix']);
  assert.deepEqual(controls(cardOf('r')), ['PR #2✓', 'Session r', 'Open chat', 'View on GitHub ↗']);
  assert.equal(cardOf('w').className.split(' ')[0], 'home-row', 'one at work has no card, only its row in the list');
  const cards = all(home.el).filter((n) => n.className?.startsWith?.('home-item '));
  assert.ok(!cards.some((card) => all(card).some((n) => n.className?.includes?.('home-row-open'))), 'a card is not one button: it holds controls');
  // Open chat, and its title pressed as a keyboard does (a link's Enter is its plain click): the panel shows its Chat.
  find(cardOf('r'), 'home-open').listeners.click();
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session r');
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(clickOn(find(cardOf('f'), 'home-item-title')).followed, false, 'the link is not followed');
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session f');
});

test('a card\'s title clicked with cmd, ctrl or shift, or the middle button, is the link\'s own: the session\'s page, the panel as it was', () => {
  const { home, find, all, chats, navigated } = pane();
  home.show(true);
  const q = mine('q', { state: 'needs-you', prs: [pr(4)] });
  home.update({ data: { login: 'allen', sessions: [q, mine('w')] } });
  const open = find(home.el, 'home-item-title');
  // A middle click is an `auxclick`, not a `click`: the browser follows the link with no listener asked.
  for (const mods of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
    assert.equal(clickOn(open, mods).followed, true, `${JSON.stringify(mods)}: the browser follows /s/q, in a new tab or window`);
  }
  assert.equal(open.attrs.href, '/s/q');
  assert.equal(find(home.el, 'home-sess').hidden, true, 'the panel keeps the Inbox');
  assert.equal(chats.length, 0, 'no Chat made');
  assert.deepEqual(navigated, [], 'nor does Home navigate this tab');
  // A shared card's other names are links to their own pages, too: two sessions on one approved pull request are one card.
  const shared = pr(5, { review: 'approved' });
  home.update({ data: { login: 'allen', sessions: [mine('r', { state: 'done', prs: [shared] }), mine('p', { state: 'done', prs: [shared] })] } });
  const card = all(home.el).find((n) => n.tag === 'li' && n.attrs['data-session'] === 'r');
  assert.ok(find(card, 'home-row-and'), 'one card, its names joined');
  const names = all(card).filter((n) => n.className === 'home-item-title');
  assert.deepEqual(names.map((n) => [n.tag, n.attrs.href]), [['a', '/s/r'], ['a', '/s/p']]);
  assert.equal(clickOn(names[1], { metaKey: true }).followed, true);
  assert.equal(clickOn(names[1]).followed, false);
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session p', 'a plain click opens that one\'s Chat');
});

// Home's sections nest as the rail does (home.cjs treeOf): a parent of allen's, live, with pieces of its work in several
// sections, two of which share a pull request.
function family() {
  const kid = (id, fields) => mine(id, { startedFrom: 'p', ...fields });
  return [
    mine('p', { title: 'Plan the billing page' }),
    kid('asks', { state: 'needs-you' }),
    kid('fails', { state: 'done', prs: [pr(7, { checks: { pass: 44, fail: 2, pending: 0, total: 46 } })] }),
    kid('ready1', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    kid('ready2', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    kid('works'),
    mine('alone', { state: 'done', prs: [pr(9, { review: 'approved' })] }),
  ];
}
const shape = (nodes) => nodes.map((n) => ({ [n.row ? 'row' : 'head']: n.row ? [n.row.s.id, ...n.row.also.map((o) => o.id)] : n.head.id, ...(n.group && { group: n.group }), ...(n.kids.length && { kids: shape(n.kids) }) }));

test('each section nests its rows under the session they were started from, with a head line for a parent not in it', () => {
  const summary = Home.summarize(family(), opts);
  const tree = Object.fromEntries(summary.sections.map((x) => [x.key, shape(x.tree)]));
  assert.deepEqual(tree.needs, [{ head: 'p', group: { shown: 1, total: 5 }, kids: [{ row: ['asks'] }] }]);
  assert.deepEqual(tree.fix, [{ head: 'p', group: { shown: 1, total: 5 }, kids: [{ row: ['fails'] }] }]);
  assert.deepEqual(tree.ready, [{ head: 'p', group: { shown: 2, total: 5 }, kids: [{ row: ['ready1', 'ready2'] }] }, { row: ['alone'] }],
    'the two on #8 are one row, counted as both');
  assert.deepEqual(tree.progress, [{ row: ['p'], group: { shown: 1, total: 5 }, kids: [{ row: ['works'] }] }], 'the parent\'s own row heads its group');
  // The counts, the rail's word and the moves are of sessions, as before.
  assert.deepEqual(summary.counts, { needs: 1, fix: 1, ready: 3, progress: 2 });
  assert.equal(summary.sections.find((x) => x.key === 'ready').rows.length, 3);
});

test('sessions that share a pull request are one row under the one that started the other, never in Needs you', () => {
  const both = [
    mine('k', { startedFrom: 'p', state: 'done', prs: [pr(8, { review: 'approved' })] }),
    mine('p', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
  ];
  const ready = Home.summarize(both, opts).sections.find((x) => x.key === 'ready');
  assert.deepEqual(shape(ready.tree), [{ row: ['p', 'k'] }], 'the parent leads the row, though the child came first');
  const asking = [mine('a', { state: 'needs-you', prs: [pr(8)] }), mine('b', { state: 'needs-you', prs: [pr(8)] })];
  assert.deepEqual(shape(Home.summarize(asking, opts).sections[0].tree), [{ row: ['a'] }, { row: ['b'] }], 'each asks its own question');
});

test('a parent that is not live, or someone else\'s, nests nothing, as on the rail', () => {
  const stopped = [mine('p', { status: 'stopped', state: null, stoppedAt: '2026-12-01T10:00:00Z' }), mine('k', { startedFrom: 'p' })];
  assert.deepEqual(shape(Home.summarize(stopped, opts).sections.find((x) => x.key === 'progress').tree), [{ row: ['k'] }]);
  const apart = [mine('p'), mine('k', { startedFrom: 'p', startedApart: true })];
  assert.deepEqual(shape(Home.summarize(apart, opts).sections[0].tree), [{ row: ['p'] }, { row: ['k'] }]);
});

test('the Inbox draws a section\'s rows as cards, flat, and both names on a shared pull request\'s card', () => {
  const { home, find, all } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: family() } });
  const ready = find(home.el, 'is-ready');
  assert.deepEqual(all(ready).filter((n) => n.tag === 'li').map((n) => n.attrs['data-session']), ['ready1', 'alone'], 'a card a pull request, unnested');
  const titles = all(all(ready).find((n) => n.tag === 'li')).filter((n) => n.className === 'home-item-title').map((n) => n.textContent);
  assert.deepEqual(titles, ['Session ready1', 'Session ready2']);
  assert.equal(find(find(ready, 'home-group-head'), 'count').textContent, '3', 'the count is of sessions');
  assert.ok(!find(home.el, 'is-progress'), 'In progress is the rail\'s');
});

test('a session on two pull requests joins both their rows, so each pull request is drawn once', () => {
  const draft = (n) => pr(n, { state: 'draft' });
  const sessions = [mine('a', { prs: [draft(1)] }), mine('b', { prs: [draft(2)] }), mine('c', { prs: [draft(1), draft(2)] })];
  const tree = Home.summarize(sessions, opts).sections.find((x) => x.key === 'progress').tree;
  assert.deepEqual(shape(tree), [{ row: ['a', 'b', 'c'] }]);
  assert.deepEqual(tree[0].row.prs.map((p) => p.url).sort(), [url(1), url(2)]);
});

test('a shared row\'s count is of its own sessions\' pieces, never of one merely on the same pull request', () => {
  // c was started from q on #2; p and q are unrelated, both on #1. The p · q row heads c, which is q's alone.
  const sessions = [
    mine('c', { startedFrom: 'q', prs: [pr(2, { state: 'draft' })] }),
    mine('p', { prs: [pr(1, { state: 'draft' })] }),
    mine('q', { prs: [pr(1, { state: 'draft' })] }),
  ];
  const tree = Home.summarize(sessions, opts).sections.find((x) => x.key === 'progress').tree;
  assert.deepEqual(shape(tree), [{ row: ['p', 'q'], group: { shown: 1, total: 1 }, kids: [{ row: ['c'] }] }], 'one of q\'s, not 1 of 0');
  // A head over a row shared with a session that is not its own piece counts its piece alone.
  const mixed = [
    mine('h'),
    mine('k', { startedFrom: 'h', state: 'done', prs: [pr(3, { review: 'approved' })] }),
    mine('x', { state: 'done', prs: [pr(3, { review: 'approved' })] }),
  ];
  const ready = Home.summarize(mixed, opts).sections.find((x) => x.key === 'ready').tree;
  assert.deepEqual(shape(ready), [{ head: 'h', group: { shown: 1, total: 1 }, kids: [{ row: ['k', 'x'] }] }]);
});

test('three generations on one pull request are one row, led by the eldest, and drawn', () => {
  const draft = () => [pr(5, { state: 'draft' })];
  // Listed child first: the middle one must not lead, or the row would sit under itself and never be drawn.
  const sessions = [mine('c', { startedFrom: 'm', prs: draft() }), mine('m', { startedFrom: 'g', prs: draft() }), mine('g', { prs: draft() })];
  const tree = Home.summarize(sessions, opts).sections.find((x) => x.key === 'progress').tree;
  assert.deepEqual(shape(tree), [{ row: ['g', 'c', 'm'] }]);
});

test('the panel\'s width keeps both sides usable: the panel 300px at least, the chat 320px', () => {
  assert.deepEqual(Home.panelLimits(1200), { min: 300, max: 880 });
  assert.equal(Home.clampPanel(100, 1200), 300);
  assert.equal(Home.clampPanel(2000, 1200), 880);
  assert.equal(Home.clampPanel(640.4, 1200), 640);
  // A pane with no room for both mins: the most is the least, and the container query shares it half and half.
  assert.deepEqual(Home.panelLimits(560), { min: 300, max: 300 });
});

test('the divider\'s keys: ← widens the panel and → narrows it by 5% of the pane, Home and End to its limits', () => {
  const at = { width: 520, pageWidth: 1200 };
  assert.equal(Home.panelKey('ArrowLeft', at), 580);
  assert.equal(Home.panelKey('ArrowRight', at), 460);
  assert.equal(Home.panelKey('Home', at), 300);
  assert.equal(Home.panelKey('End', at), 880);
  assert.equal(Home.panelKey('ArrowLeft', { width: 860, pageWidth: 1200 }), 880, 'never past the chat\'s least');
  assert.equal(Home.panelKey('ArrowRight', { width: 320, pageWidth: 1200 }), 300, 'never under the panel\'s least');
  assert.equal(Home.panelKey('ArrowUp', at), null);
  assert.equal(Home.panelKey('Enter', at), null);
});

test('the stored widths: one per kind, whole px no less than the panel\'s least, anything else dropped', () => {
  assert.deepEqual(Home.readPanelWidths(null), {});
  assert.deepEqual(Home.readPanelWidths('not json'), {});
  assert.deepEqual(Home.readPanelWidths('[600]'), {});
  assert.deepEqual(Home.readPanelWidths('{"inbox":640.6,"session":"800","other":700}'), { inbox: 641 });
  assert.deepEqual(Home.readPanelWidths('{"inbox":120,"session":760}'), { session: 760 });
  assert.equal(Home.keepPanelWidth(null, 'session', 760), '{"session":760}');
  assert.equal(Home.keepPanelWidth('{"session":760}', 'inbox', 600), '{"session":760,"inbox":600}');
  assert.equal(Home.keepPanelWidth('{"session":760,"inbox":600}', 'session', null), '{"inbox":600}');
  assert.equal(Home.keepPanelWidth('{"inbox":600}', 'inbox', null), null, 'nothing left: the key goes');
});

// Home laid out in a 1200px pane: the panel as wide as its dragged width, else the default.
function laidOut(store = new Map()) {
  const p = pane();
  p.window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const panel = p.find(p.home.el, 'home-panel');
  p.home.el.rect = { left: 0, width: 1200 };
  panel.getBoundingClientRect = () => {
    const w = Number.parseFloat(panel.style['--home-panel-w']) || 520;
    return { left: 1200 - w, width: w, right: 1200 };
  };
  const split = p.find(p.home.el, 'home-split');
  return { ...p, store, panel, split, width: () => panel.style['--home-panel-w'] ?? null };
}
const key = (split, k) => {
  let prevented = false;
  split.listeners.keydown({ key: k, preventDefault() { prevented = true; }, stopPropagation() {} });
  return prevented;
};

test('the divider is a focusable separator whose value is the panel\'s width, between its limits', () => {
  const { home, split } = laidOut();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [] } });
  assert.equal(split.attrs.role, 'separator');
  assert.equal(split.attrs.tabindex, '0');
  assert.equal(split.attrs['aria-orientation'], 'vertical');
  assert.ok(split.className.includes('tile-split'), 'the tiles\' own divider');
  assert.deepEqual([split.attrs['aria-valuemin'], split.attrs['aria-valuemax'], split.attrs['aria-valuenow']], ['300', '880', '520']);
});

test('a drag moves the panel\'s edge with the pointer, held to its limits, and is kept for the person at its end', () => {
  const { home, split, width, store } = laidOut();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [] } });
  // Taken 2px right of the panel's edge: the edge follows the pointer from there, with no jump.
  split.listeners.pointerdown({ button: 0, clientX: 682, pointerId: 1, preventDefault() {} });
  assert.ok(home.el.className.includes('is-resizing'));
  split.listeners.pointermove({ clientX: 402 });
  assert.equal(width(), '800px');
  assert.equal(split.attrs['aria-valuenow'], '800');
  assert.equal(store.size, 0, 'nothing kept mid-drag');
  split.listeners.pointermove({ clientX: 0 });
  assert.equal(width(), '880px', 'the chat keeps its 320px');
  split.listeners.pointermove({ clientX: 1190 });
  assert.equal(width(), '300px', 'the panel keeps its 300px');
  split.listeners.pointermove({ clientX: 502 });
  split.listeners.pointerup({});
  assert.ok(!home.el.className.includes('is-resizing'));
  assert.equal(split.listeners.pointermove, undefined, 'the drag is over');
  assert.deepEqual([...store], [['woodshed-home-panel-width:allen', '{"inbox":700}']]);
  // A capture the browser takes back (the window losing focus) ends the drag as a release does.
  split.listeners.pointerdown({ button: 0, clientX: 500, pointerId: 2, preventDefault() {} });
  split.listeners.pointermove({ clientX: 480 });
  split.listeners.lostpointercapture({});
  assert.ok(!home.el.className.includes('is-resizing'));
  assert.equal(split.listeners.pointermove, undefined);
  assert.deepEqual([...store], [['woodshed-home-panel-width:allen', '{"inbox":720}']]);
  // A right or middle button is not a drag.
  split.listeners.pointerdown({ button: 2, clientX: 500, preventDefault() { throw new Error('taken'); } });
});

test('the keyboard moves the divider: arrows step, Home and End go to the limits, other keys are left alone', () => {
  const { home, split, width, store } = laidOut();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [] } });
  assert.equal(key(split, 'ArrowLeft'), true);
  assert.equal(width(), '580px');
  assert.equal(split.attrs['aria-valuenow'], '580');
  key(split, 'ArrowRight');
  key(split, 'ArrowRight');
  assert.equal(width(), '460px');
  key(split, 'End');
  assert.equal(width(), '880px');
  key(split, 'Home');
  assert.equal(width(), '300px');
  assert.equal(key(split, 'Tab'), false, 'Tab still moves the focus on');
  assert.equal(width(), '300px');
  assert.deepEqual([...store], [['woodshed-home-panel-width:allen', '{"inbox":300}']]);
});

test('the Inbox and a session\'s chat keep a width each, restored on a reload; a double-click puts back the default', () => {
  const store = new Map();
  const { home, split, width, goTo } = laidOut(store);
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  key(split, 'ArrowLeft');
  assert.equal(width(), '580px');
  goTo('/home?session=q');
  assert.equal(width(), null, 'a session\'s chat has its own width, the default until dragged');
  key(split, 'End');
  assert.equal(width(), '880px');
  assert.deepEqual(JSON.parse(store.get('woodshed-home-panel-width:allen')), { inbox: 580, session: 880 });

  // A reload, or another page of the browser: each as it was left.
  const again = laidOut(store);
  again.home.show(true);
  again.home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  assert.equal(again.width(), '580px');
  again.goTo('/home?session=q');
  assert.equal(again.width(), '880px');
  // Someone else on the same browser has their own.
  const other = laidOut(store);
  other.home.show(true);
  other.home.update({ data: { login: 'betty', sessions: [] } });
  assert.equal(other.width(), null);

  again.split.listeners.dblclick();
  assert.equal(again.width(), null, 'the session\'s chat back to the default');
  assert.equal(again.split.attrs['aria-valuenow'], '520');
  assert.deepEqual(JSON.parse(store.get('woodshed-home-panel-width:allen')), { inbox: 580 }, 'the Inbox\'s kept');
});

test('a drag that the panel changes under (a pick on the rail) ends there, and keeps the width it began on', () => {
  const { home, split, width, store, goTo } = laidOut();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  split.listeners.pointerdown({ button: 0, clientX: 680, pointerId: 1, preventDefault() {} });
  split.listeners.pointermove({ clientX: 580 });
  assert.equal(width(), '620px');
  goTo('/home?session=q');
  assert.equal(width(), null, 'the session\'s chat at its own width');
  split.listeners.pointermove?.({ clientX: 300 });
  assert.equal(width(), null, 'the drag does not carry on into the session\'s width');
  assert.ok(!home.el.className.includes('is-resizing'));
  assert.deepEqual(JSON.parse(store.get('woodshed-home-panel-width:allen')), { inbox: 620 });
});

test('hiding the panel keeps its width: shown again, it is as wide as it was dragged', () => {
  const { home, split, width, find } = laidOut();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('q', { state: 'needs-you' })] } });
  key(split, 'ArrowLeft');
  find(home.el, 'home-panel-hide').listeners.click();
  assert.ok(home.el.className.includes('is-panel-hidden'));
  find(home.el, 'home-panel-show').listeners.click();
  assert.ok(!home.el.className.includes('is-panel-hidden'));
  assert.equal(width(), '580px');
});

test('with storage blocked, a dragged width lasts as long as the page', () => {
  const { home, split, width, window } = laidOut();
  window.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [] } });
  key(split, 'ArrowLeft');
  assert.equal(width(), '580px');
});

// ---- The list under the Inbox's cards: every session of the person's, in the rail's Mine zones (home.cjs, listOf).

const stopped = (id, fields = {}) => mine(id, { status: 'stopped', state: null, stoppedAt: '2026-12-01T10:00:00Z', ...fields });
const zonesOf = (list) => list.zones.map((z) => [z.key, z.sessions.map((s) => s.id)]);

test('the list holds every session of the person\'s in the rail\'s Mine zones, Stopped and Reviews and QA folded', () => {
  const o = mine('0c0c0c0c', { orchestrator: true, title: 'Orchestrator' });
  const review = (id, createdAt, fields = {}) => ({ ...stopped(id, { createdAt }), owner: null, startedBy: 'allen', trigger: 'review', number: 7, ...fields });
  const list = Home.listOf([
    o,
    mine('q', { state: 'needs-you' }),
    mine('w'),
    mine('ready', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    stopped('old', { stoppedAt: '2026-11-01T10:00:00Z' }),
    stopped('new', { stoppedAt: '2026-12-10T10:00:00Z' }),
    { ...mine('theirs'), owner: 'mia', startedBy: 'mia' },
    review('r1', '2026-12-01T10:00:00Z'),
    review('r2', '2026-12-02T10:00:00Z'),
  ], opts);
  assert.deepEqual(zonesOf(list), [['running', ['w']], ['idle', ['ready']], ['stopped', ['old', 'new']], ['checks', ['r2']]],
    'the orchestrator and someone else\'s are in none, nor one that asks: it is a card of the Inbox; an earlier review run of the same pull request is left out, as on the rail');
  assert.deepEqual(list.zones.map((z) => [z.key, z.title, z.folded]), [
    ['running', 'Running', false], ['idle', 'Idle', false], ['stopped', 'Stopped', true], ['checks', 'Reviews and QA', true]]);
  assert.equal(list.total, 5);
  assert.equal(list.tagged, false, 'all private: no row needs to say so');
});

test('the list follows the rail\'s project filter, orders idle ones live first, and says when it mixes private and shared', () => {
  const sessions = [
    mine('a', { project: 'acme/api', state: 'done' }),
    stopped('p', { project: 'acme/api', stopReason: 'idle for 1 h' }),
    mine('b', { project: 'acme/web', state: 'done' }),
    { ...mine('s', { project: 'acme/api' }), owner: null, assignee: 'allen' },
  ];
  assert.deepEqual(zonesOf(Home.listOf(sessions, { ...opts, project: 'acme/api' })), [['running', ['s']], ['idle', ['a', 'p']]]);
  assert.deepEqual(zonesOf(Home.listOf(sessions, { ...opts, project: null })), [['running', ['s']], ['idle', ['a', 'b', 'p']]], 'live first');
  assert.equal(Home.listOf(sessions, opts).tagged, true);
  assert.deepEqual(Home.listOf(sessions, { ...opts, project: 'acme/none' }).zones, []);
  const one = Home.listOf([{ ...mine('x'), owner: 'mia' }], { W, login: 'allen', onePerson: true });
  assert.deepEqual(zonesOf(one), [['running', ['x']]], 'a console one person uses: every session is theirs');
});

test('the list\'s folds: each zone its default until the person toggles it, anything else in storage dropped', () => {
  assert.deepEqual(Home.readListFolds(null), {});
  assert.deepEqual(Home.readListFolds('{nope'), {});
  assert.deepEqual(Home.readListFolds('[true]'), {});
  assert.deepEqual(Home.readListFolds('{"stopped":false,"bogus":true,"idle":"yes"}'), { stopped: false });
  assert.equal(Home.listFolded({}, 'stopped'), true);
  assert.equal(Home.listFolded({}, 'running'), false);
  assert.equal(Home.listFolded({ stopped: false }, 'stopped'), false);
  const opened = Home.toggleListFold(null, 'stopped');
  assert.equal(opened, '{"stopped":false}');
  assert.equal(Home.toggleListFold(opened, 'stopped'), null, 'back to its default: nothing left to keep');
  assert.equal(Home.toggleListFold(null, 'running'), '{"running":true}');
  assert.equal(Home.toggleListFold(null, 'bogus'), null);
});

test('the panel lists every session under the cards: a row each, its dot, tag, word and chip, Stopped folded with its count', () => {
  const { home, find, all } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [
    mine('q', { state: 'needs-you' }),
    mine('w', { prs: [pr(4, { state: 'draft' })] }),
    { ...mine('s'), owner: null, assignee: 'allen', title: 'Shared one' },
    stopped('x'),
    stopped('y'),
  ] } });
  const list = find(home.el, 'home-list');
  assert.equal(find(list, 'home-list-title').textContent, 'Your sessions');
  const heads = all(list).filter((n) => n.className === 'home-zone-head');
  assert.deepEqual(heads.map((n) => [n.textContent, n.attrs['aria-expanded']]),
    [['Running▾2', 'true'], ['Stopped▸2', 'false']], 'no Needs you: its session is the card above');
  const rows = all(list).filter((n) => n.tag === 'li');
  assert.deepEqual(rows.map((n) => n.attrs['data-session']), ['w', 's'], 'Stopped folded: its rows are not drawn');
  const w = rows[0];
  assert.equal(find(w, 'home-row-word').textContent, 'Working');
  assert.ok(find(w, 'prchip'), 'its pull request\'s chip');
  assert.equal(find(w, 'otag')?.textContent, 'Private', 'the list mixes private and shared: each says which');
  assert.equal(find(rows[1], 'otag').textContent, 'Assigned');
  assert.deepEqual(all(w).filter((n) => n.tag === 'a' && !n.className.includes('prchip')).map((n) => [n.className, n.attrs.href]),
    [['home-row-title home-row-open', '/s/w']], 'one button: its name\'s link, stretched over the row');
});

test('a row\'s plain click opens its session in the panel, ‹ goes back to the list; a modified click is the link\'s own', () => {
  const { home, find, all, navigated, chats } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('w'), mine('v')] } });
  const row = (id) => all(find(home.el, 'home-list')).find((n) => n.tag === 'li' && n.attrs['data-session'] === id);
  for (const mods of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
    assert.equal(clickOn(find(row('v'), 'home-row-open'), mods).followed, true, `${JSON.stringify(mods)}: its page in a new tab`);
  }
  assert.deepEqual(navigated, []);
  assert.equal(clickOn(find(row('v'), 'home-row-open')).followed, false);
  assert.deepEqual(navigated, ['/home?session=v']);
  assert.equal(find(home.el, 'home-sess').hidden, false);
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session v');
  assert.equal(chats.at(-1).shown.at(-1).id, 'v', 'its own Chat');
  assert.equal(find(home.el, 'home-summary').hidden, true);
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(navigated.at(-1), '/home');
  assert.equal(find(home.el, 'home-summary').hidden, false, 'back to the Inbox and its list');
  assert.ok(row('w'));
});

test('a zone\'s head folds and opens it, kept in the browser for the person, the keyboard staying on it', () => {
  const p = pane();
  const store = new Map();
  p.window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const { home, find, all, doc } = p;
  home.show(true);
  const data = { login: 'allen', sessions: [mine('w'), stopped('x'), stopped('y')] };
  home.update({ data });
  const head = (key) => all(home.el).find((n) => n.attrs?.['data-fold'] === key);
  head('stopped').listeners.click();
  assert.equal(head('stopped').attrs['aria-expanded'], 'true');
  assert.deepEqual(all(find(home.el, 'home-list')).filter((n) => n.tag === 'li').map((n) => n.attrs['data-session']), ['w', 'x', 'y']);
  assert.equal(store.get('woodshed-home-list-folds:allen'), '{"stopped":false}');
  assert.equal(doc.activeElement, head('stopped'), 'the head drawn again keeps the focus');
  head('running').listeners.click();
  assert.ok(!all(find(home.el, 'home-list')).some((n) => n.attrs?.['data-session'] === 'w'), 'Running folded');
  // Another page load reads them back.
  const again = pane();
  again.window.localStorage = p.window.localStorage;
  again.home.show(true);
  again.home.update({ data });
  assert.deepEqual(all(again.find(again.home.el, 'home-list')).filter((n) => n.tag === 'li').map((n) => n.attrs['data-session']), ['x', 'y']);
});

test('the list follows the list\'s changes and the rail\'s project filter, and says the project it is on', () => {
  const { home, find, all } = pane();
  home.show(true);
  const ids = () => all(find(home.el, 'home-list')).filter((n) => n.tag === 'li').map((n) => [n.attrs['data-session'], find(n, 'home-row-word').textContent]);
  home.update({ data: { login: 'allen', sessions: [mine('a', { project: 'acme/api' }), mine('b', { project: 'acme/web' })] } });
  assert.deepEqual(ids(), [['a', 'Working'], ['b', 'Working']]);
  home.update({ data: { login: 'allen', sessions: [mine('a', { project: 'acme/api', state: 'done' }), mine('b', { project: 'acme/web' })] } });
  assert.deepEqual(ids(), [['b', 'Working'], ['a', 'Done']], 'a session done with its turn moves to Idle');
  home.update({ data: { login: 'allen', sessions: [mine('a', { project: 'acme/api', state: 'done' }), mine('b', { project: 'acme/web' })] }, project: 'acme/web' });
  assert.deepEqual(ids(), [['b', 'Working']]);
  assert.equal(find(home.el, 'home-list-title').textContent, 'Your sessions · on acme/web');
  home.update({ data: { login: 'allen', sessions: [mine('b', { project: 'acme/web', state: 'done' })] } });
  assert.deepEqual(ids(), [['b', 'Done']], 'a list with no project given keeps the filter');
  home.update({ data: { login: 'allen', sessions: [mine('a', { project: 'acme/api' })] }, project: 'acme/web' });
  assert.equal(find(home.el, 'home-list').children.at(-1).textContent, 'No sessions on acme/web.');
});

test('someone whose only sessions are review or QA runs gets the list, not the first-visit screen', () => {
  const { home, find, all } = pane();
  home.show(true);
  const review = { ...stopped('r1'), owner: null, startedBy: 'allen', trigger: 'review', number: 7 };
  home.update({ data: { login: 'allen', sessions: [review] } });
  assert.ok(!find(home.el, 'home-first'), 'not a first visit: they have sessions');
  assert.equal(find(home.el, 'home-inbox-empty').textContent, 'Nothing needs you.');
  const head = all(find(home.el, 'home-list')).find((n) => n.attrs?.['data-fold'] === 'checks');
  assert.equal(head.textContent, 'Reviews and QA▸1');
  head.listeners.click();
  assert.deepEqual(all(find(home.el, 'home-list')).filter((n) => n.tag === 'li').map((n) => n.attrs['data-session']), ['r1']);
  // With nothing at all, it is a first visit still.
  home.update({ data: { login: 'allen', sessions: [] } });
  assert.ok(find(home.el, 'home-first'));
});

test('summarize takes the rail\'s project filter: only that project\'s sessions, and none of it for the changes', () => {
  const sessions = [
    mine('a', { project: 'acme/api', state: 'needs-you' }),
    mine('b', { project: 'acme/web', state: 'done', prs: [pr(8, { review: 'approved' })] }),
  ];
  const api = Home.summarize(sessions, { ...opts, project: 'acme/api' });
  assert.deepEqual(api.sections.map((x) => [x.key, x.rows.map((r) => r.s.id)]), [['needs', ['a']]]);
  assert.equal(api.inbox, 1);
  assert.deepEqual(Home.summarize(sessions, opts).sections.map((x) => x.key), ['needs', 'ready'], 'no project: all of them');
});

test('the Inbox\'s cards and count follow the rail\'s project filter; Home\'s word stays on all of them', () => {
  const { home, find, all } = pane();
  home.show(true);
  const sessions = [
    mine('a', { project: 'acme/api', state: 'needs-you' }),
    mine('b', { project: 'acme/web', state: 'done', prs: [pr(8, { review: 'approved' })] }),
    mine('c', { project: 'acme/web' }),
  ];
  const cards = () => all(find(home.el, 'home-summary')).filter((n) => n.tag === 'li' && n.className.startsWith('home-item')).map((n) => n.attrs['data-session']);
  home.update({ data: { login: 'allen', sessions } });
  assert.deepEqual(cards(), ['a', 'b']);
  home.update({ data: { login: 'allen', sessions }, project: 'acme/web' });
  assert.deepEqual(cards(), ['b'], 'only the project picked');
  assert.equal(find(home.el, 'home-inbox-title').textContent, 'Inbox1', 'the Inbox\'s count is of its cards');
  assert.equal(find(home.el, 'home-panel-count').textContent, '1');
  assert.equal(find(home.el, 'home-count').textContent, '1 needs you', 'Home\'s own word is of every session, as the rail\'s entry');
  home.update({ data: { login: 'allen', sessions: [sessions[0], sessions[2]] }, project: 'acme/web' });
  assert.equal(find(home.el, 'home-inbox-empty').textContent, 'Nothing needs you on acme/web.');
  assert.ok(!find(home.el, 'home-first'), 'not a first visit: there are sessions on another project');
  home.update({ data: { login: 'allen', sessions: [{ ...stopped('r'), owner: null, startedBy: 'allen', trigger: 'review', number: 7, project: 'acme/api' }] }, project: 'acme/web' });
  assert.ok(!find(home.el, 'home-first'), 'nor with only a review run, on another project');
});
