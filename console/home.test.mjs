// Home (public/home.cjs), over the real common.js as the page loads it: the person's sessions sorted into Needs you,
// Needs a fix, Ready to merge and In progress, the rail entry's word, and the marks for what moved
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
  assert.equal(sectionOf(unread, 'a'), 'progress', 'one GitHub has not answered for yet is never called ready');
  assert.equal(unread.sections[0].rows[0].text, '', 'and says nothing of it until GitHub answers: its chip says it is not read yet');
});

test('a session paused on its question is in Needs you, after the live ones, and says to resume it', () => {
  const paused = mine('paused', { status: 'stopped', state: 'needs-you', stopReason: 'idle for 1 h', stoppedAt: '2026-12-01T10:00:00Z' });
  const summary = Home.summarize([paused, mine('live', { state: 'needs-you' })], opts);
  assert.deepEqual(summary.sections[0].rows.map((r) => r.s.id), ['live', 'paused']);
  assert.equal(summary.sections[0].rows[1].text, 'Paused on its question. Open its chat to resume it and answer.');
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
      tag, attrs: {}, children: [], className: '', hidden: false, parent: null, listeners: {}, value: '', disabled: false, style: {}, scrollHeight: 20,
      classList: {
        toggle(name, on) { const set = new Set(node.className.split(' ').filter(Boolean)); if (on) set.add(name); else set.delete(name); node.className = [...set].join(' '); },
        add(...names) { for (const name of names) this.toggle(name, true); },
      },
      setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(k, f) { this.listeners[k] = f; },
      // Focus as a browser keeps it: on one element, lost when that element is moved (into a row not on the page yet).
      focus() { doc.activeElement = this; },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
      contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; },
      closest(sel) { const attr = /^\[([\w-]+)\]$/.exec(sel)?.[1]; for (let n = this; n; n = n.parent) if (n.attrs?.[attr] !== undefined) return { dataset: { session: n.attrs[attr] } }; return null; },
      querySelector(sel) {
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
    WoodshedLogins: require('./public/logins.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'),
    WoodshedHome: Home, WoodshedChatThread: require('./public/chatThread.cjs'), matchMedia: () => ({ matches: false }),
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
  const home = window.Woodshed.createHome({ refresh: () => refreshed.push(true), navigate: (href) => navigated.push(href), ...homeOpts });
  // The panel's tab of that key, picked as a click does.
  const all = (n) => (typeof n === 'object' ? [n, ...n.children.flatMap(all)] : []);
  const pick = (key) => all(home.el).find((n) => n.attrs['data-tab'] === key).listeners.click();
  return { home, find, all, pick, calls, chats, toasts, refreshed, navigated, doc, window, W: window.Woodshed };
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
  assert.match(text[0], /^\d\d:\d\d · Session a asks you something$/);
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
  assert.match(list.textContent, /Session a asks you something/);
});

test('the panel\'s tabs: Needs you holds Needs you, Needs a fix and Ready to merge, in that order, with their count', () => {
  const { home, find, all, pick } = pane();
  home.show(true);
  const sessions = [
    mine('w'),
    mine('ok', { state: 'done', prs: [pr(8, { review: 'approved' })] }),
    mine('f', { state: 'done', prs: [pr(7, { review: 'changes' })] }),
    mine('q', { state: 'needs-you' }),
    mine('idle', { state: 'done' }),
  ];
  home.update({ data: { login: 'allen', sessions } });
  const tab = (key) => all(home.el).find((n) => n.attrs['data-tab'] === key);
  assert.equal(tab('needs').attrs['aria-selected'], 'true', 'Needs you is the tab Home opens on');
  assert.deepEqual(['needs', 'progress', 'all'].map((k) => tab(k).textContent), ['Needs you3', 'In progress1', 'All sessions5']);
  // ` sessions` is a part of its own, which a narrow panel leaves out (style.css, homepanel): `All` and its count stay.
  assert.deepEqual(tab('all').children.map((c) => (typeof c === 'object' ? [c.className, c.textContent] : c)), ['All', ['home-tab-more', ' sessions'], ['home-tab-count', '5']]);
  assert.deepEqual(all(find(home.el, 'home-summary')).filter((n) => n.className.startsWith('home-group is-')).map((n) => n.className), ['home-group is-needs', 'home-group is-fix', 'home-group is-ready']);
  assert.equal(find(home.el, 'home-panel-count').textContent, '3', 'the way to the panel carries the same count');
  pick('progress');
  assert.equal(tab('progress').attrs['aria-selected'], 'true');
  assert.deepEqual(all(find(home.el, 'home-summary')).filter((n) => n.attrs['data-session']).map((n) => n.attrs['data-session']), ['w']);
  pick('all');
  const ids = all(find(home.el, 'home-summary')).filter((n) => n.attrs['data-session']).map((n) => n.attrs['data-session']);
  assert.deepEqual(ids, ['w', 'ok', 'f', 'q', 'idle'], 'every session of the person\'s, the idle one too');
  assert.ok(!find(home.el, 'home-group-head'), 'one group, which the tab names');
});

test('with only the orchestrator asking, the Needs you tab says where its question is', () => {
  const { home, find } = pane();
  home.show(true);
  const o = mine('0c0c0c0c', { orchestrator: true, state: 'needs-you', title: 'Orchestrator' });
  home.update({ data: { login: 'allen', sessions: [o, mine('w')] } });
  assert.equal(find(home.el, 'home-summary').textContent, 'Your orchestrator asks you something: its question is the latest message in its chat.');
});

test('a row puts the session\'s own Chat in the panel under its head; ‹ goes back, and a tab goes back too', () => {
  const { home, find, all, pick, chats, navigated } = pane({ menu: (button, s) => opened.push([button.attrs['data-menu-for'], s.id]) });
  const opened = [];
  home.show(true);
  const q = mine('q', { state: 'needs-you', prs: [pr(4)] });
  home.update({ data: { login: 'allen', sessions: [q, mine('w')] } });
  const open = find(home.el, 'home-row-open');
  assert.deepEqual([open.tag, open.attrs.href, open.textContent], ['a', '/s/q', 'Session q'], 'the row\'s one link is its name, to its page');
  clickOn(open);
  assert.equal(find(home.el, 'home-summary').hidden, true, 'the list gives way');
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
  assert.deepEqual(navigated, ['/s/q?tab=tui'], 'its Chat\'s way to the TUI goes to its page');
  // Picked again with a new list: the same Chat, the session's new state.
  home.update({ data: { login: 'allen', sessions: [{ ...q, state: 'working' }, mine('w')] } });
  assert.equal(chats[0].shown.at(-1).state, 'working');
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(find(home.el, 'home-summary').hidden, false);
  assert.equal(chats[0].shown.at(-1), null, 'the Chat stops reading once it is not shown');
  assert.equal(find(home.el, 'home-panel-expand').attrs.href, '/home?view=list', '⤢ opens the list as a page');
  // At work now, it is under In progress; a tab picked over its Chat shows that tab's list.
  pick('progress');
  clickOn(find(home.el, 'home-row-open'));
  assert.equal(find(home.el, 'home-sess').hidden, false);
  pick('needs');
  assert.equal(find(home.el, 'home-sess').hidden, true);
  assert.match(find(home.el, 'home-summary').textContent, /Nothing needs you/);
});

test('a session whose conversation cannot show opens its head, which says so, and an open one that stops says so', () => {
  const { home, find, chats } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [mine('s', { status: 'starting', state: null, prs: [pr(3, { review: 'changes' })] })] } });
  clickOn(find(home.el, 'home-row-open'));
  assert.equal(find(home.el, 'home-sess').hidden, false, 'its head, in the panel');
  assert.equal(find(home.el, 'home-sess-title').attrs.href, '/s/s', 'its name a link to its page');
  assert.match(find(find(home.el, 'home-sess'), 'home-talk-note').textContent, /shows here once it runs/);
  find(home.el, 'home-sess-back').listeners.click();
  home.update({ data: { login: 'allen', sessions: [mine('s', { state: 'needs-you' })] } });
  clickOn(find(home.el, 'home-row-open'));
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
  clickOn(find(home.el, 'home-row-open'));
  doc.activeElement = null;
  window.sessionStorage.setItem('woodshed-draft:a', 'Keep it queued, and retry at six.');
  // ‹ back to the list: the box shows the draft as it is now, not as it was when the box was made.
  find(home.el, 'home-sess-back').listeners.click();
  assert.equal(find(home.el, 'home-answer-field'), field, 'the same box');
  assert.equal(field.value, 'Keep it queued, and retry at six.');
  // Sent from the Chat: the box is empty too.
  clickOn(find(home.el, 'home-row-open'));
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
  clickOn(find(home.el, 'home-row-open'));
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
  assert.ok(!find(find(home.el, 'home-summary'), 'resume-it'), 'no Resume on the row');
  assert.ok(!find(home.el, 'home-actions'), 'nor anything else: Tell it to fix is for a running one');
  clickOn(find(home.el, 'home-row-open'));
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

test('In progress and All sessions fold their ended sessions into Stopped; live, queued and paused ones stay, and what needs you never folds', () => {
  const ago = { stoppedAt: '2026-12-01T10:00:00Z' };
  const sessions = [
    mine('live'),
    mine('queued', { status: 'queued', state: null }),
    mine('idle', { state: 'done' }),
    mine('paused', { status: 'stopped', stopReason: 'idle for 2 h', ...ago }),
    mine('stopped', { status: 'stopped', stoppedBy: 'allen', ...ago }),
    mine('failed', { status: 'failed', ...ago }),
    mine('draft', { status: 'stopped', stoppedBy: 'allen', prs: [pr(3, { state: 'draft' })], ...ago }),
    mine('ready', { status: 'stopped', stoppedBy: 'allen', prs: [pr(4, { review: 'approved' })], ...ago }),
  ];
  const summary = Home.summarize(sessions, opts);
  const ids = (nodes) => nodes.map((n) => n.row.s.id);
  assert.deepEqual(ids(summary.all.tree), ['live', 'queued', 'idle', 'paused', 'ready']);
  assert.deepEqual(ids(summary.all.stopped), ['stopped', 'failed', 'draft']);
  assert.equal(summary.all.rows.length, 8, 'All sessions still counts every session');
  const progress = summary.sections.find((x) => x.key === 'progress');
  assert.deepEqual(ids(progress.tree), ['live', 'queued']);
  assert.deepEqual(ids(progress.stopped), ['draft']);
  assert.equal(summary.counts.progress, 3, 'In progress still counts its stopped ones');
  assert.deepEqual(summary.sections.find((x) => x.key === 'ready').stopped, [], 'what is the person\'s to act on never folds');
  // A shared session someone stopped folds; one the console paused stays, as a private one does.
  const shared = (id, fields) => ({ id, title: id, startedBy: 'allen', assignee: 'allen', repo: 'acme/app', status: 'stopped', kept: true, prs: [], ...ago, ...fields });
  const both = Home.summarize([shared('sp'), shared('ss', { stoppedBy: 'allen' })], opts);
  assert.deepEqual([ids(both.all.tree), ids(both.all.stopped)], [['sp'], ['ss']]);
});

test('the Stopped group is closed at first, `Stopped · 3 ▸`, and opening it is remembered in the browser for the person', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const { home, find, all, pick, doc, window } = pane();
  window.localStorage = storage;
  const ago = { stoppedAt: '2026-12-01T10:00:00Z', stoppedBy: 'allen' };
  const data = { login: 'allen', sessions: [mine('live'), mine('s1', { status: 'stopped', ...ago }), mine('s2', { status: 'failed', ...ago }), mine('s3', { status: 'stopped', ...ago })] };
  home.show(true);
  home.update({ data });
  pick('all');
  assert.equal(find(home.el, 'home-tab-count') && all(home.el).find((n) => n.attrs['data-tab'] === 'all').textContent, 'All sessions4', 'the tab counts every session');
  const fold = find(home.el, 'home-fold');
  const head = find(fold, 'home-fold-head');
  assert.deepEqual([head.tag, head.textContent, head.attrs['aria-expanded']], ['button', 'Stopped · 3▸', 'false']);
  assert.ok(!find(fold, 'home-rows'), 'closed: no rows');
  assert.deepEqual(all(find(home.el, 'is-all')).filter((n) => n.attrs['data-session']).map((n) => n.attrs['data-session']), ['live'], 'the live one alone above it');
  head.listeners.click();
  const open = find(find(home.el, 'home-fold'), 'home-fold-head');
  assert.equal(open.attrs['aria-expanded'], 'true');
  assert.equal(doc.activeElement, open, 'the keyboard stays on its head');
  const rows = all(find(home.el, 'home-fold')).filter((n) => n.attrs['data-session']);
  assert.deepEqual(rows.map((n) => n.attrs['data-session']), ['s1', 's2', 's3']);
  assert.ok(rows.every((n) => n.className.split(' ').includes('is-stopped')), 'quiet, as the rail\'s stopped card');
  assert.deepEqual(rows.map((n) => find(n, 'home-row-text').textContent), ['Stopped', 'Failed', 'Stopped'], 'each with its status word');
  assert.deepEqual([...store], [['woodshed-home-stopped-open:allen', '1']]);
  // Another page of the same browser opens it, for that person alone.
  const again = pane();
  again.window.localStorage = storage;
  again.home.show(true);
  again.home.update({ data });
  again.pick('all');
  assert.equal(again.find(again.home.el, 'home-fold-head').attrs['aria-expanded'], 'true');
  const other = pane();
  other.window.localStorage = storage;
  other.home.show(true);
  other.home.update({ data: { ...data, login: 'bea', onePerson: true } });
  other.pick('all');
  assert.equal(other.find(other.home.el, 'home-fold-head').attrs['aria-expanded'], 'false', 'someone else\'s is their own');
  // Folding it again forgets it.
  find(home.el, 'home-fold-head').listeners.click();
  assert.equal(store.size, 0);
  // In progress folds the same way, under its own group.
  pick('progress');
  home.update({ data: { login: 'allen', sessions: [mine('w'), mine('d', { status: 'stopped', prs: [pr(5, { state: 'draft' })], ...ago })] } });
  assert.equal(find(find(home.el, 'home-fold'), 'home-fold-head').textContent, 'Stopped · 1▸');
  assert.equal(find(find(home.el, 'is-progress'), 'count').textContent, '2', 'the group counts its stopped one too');
});

test('a row is one button, its name over the whole row; Needs you keeps Answer and Needs a fix Tell it to fix, and nothing says Open', () => {
  const { home, find, all, pick } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: [
    mine('q', { state: 'needs-you' }),
    mine('f', { state: 'done', prs: [pr(1, { review: 'changes' })] }),
    mine('r', { state: 'done', prs: [pr(2, { review: 'approved' })] }),
    mine('w'),
  ] } });
  const buttons = (row) => all(row).filter((n) => n.tag === 'button' || n.className.split(' ').includes('home-row-open'));
  const rowOf = (id) => all(home.el).find((n) => n.tag === 'li' && n.attrs['data-session'] === id);
  assert.deepEqual(buttons(rowOf('q')).map((b) => b.textContent), ['Session q', 'Send'], 'Needs you: the row, and its Answer\'s Send');
  assert.ok(find(rowOf('q'), 'home-answer-field'));
  assert.deepEqual(buttons(rowOf('f')).map((b) => b.textContent), ['Session f', 'Tell it to fix']);
  assert.deepEqual(buttons(rowOf('r')).map((b) => b.textContent), ['Session r']);
  for (const id of ['q', 'f', 'r']) {
    const open = find(rowOf(id), 'home-row-open');
    assert.deepEqual([open.tag, open.attrs.href], ['a', `/s/${id}`], 'a real link: Tab reaches it and Enter follows it, as a click');
  }
  pick('progress');
  assert.deepEqual(buttons(rowOf('w')).map((b) => b.textContent), ['Session w']);
  pick('all');
  assert.ok(!all(home.el).some((n) => typeof n === 'object' && /^Open( chat)?$/.test(n.textContent)), 'no Open or Open chat anywhere');
  // Pressed as a keyboard does (a link's Enter is its plain click): the panel shows its Chat, not the page.
  assert.equal(clickOn(find(rowOf('w'), 'home-row-open')).followed, false, 'the link is not followed');
  assert.equal(find(home.el, 'home-sess').hidden, false);
  assert.equal(find(home.el, 'home-sess-title').textContent, 'Session w');
});

test('a row clicked with cmd, ctrl or shift, or the middle button, is the link\'s own: the session\'s page, the panel as it was', () => {
  const { home, find, all, chats, navigated } = pane();
  home.show(true);
  const q = mine('q', { state: 'needs-you', prs: [pr(4)] });
  home.update({ data: { login: 'allen', sessions: [q, mine('w')] } });
  const open = find(home.el, 'home-row-open');
  // A middle click is an `auxclick`, not a `click`: the browser follows the link with no listener asked.
  for (const mods of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
    assert.equal(clickOn(open, mods).followed, true, `${JSON.stringify(mods)}: the browser follows /s/q, in a new tab or window`);
  }
  assert.equal(open.attrs.href, '/s/q');
  assert.equal(find(home.el, 'home-sess').hidden, true, 'the panel keeps its list');
  assert.equal(chats.length, 0, 'no Chat made');
  assert.deepEqual(navigated, [], 'nor does Home navigate this tab');
  // A shared row's other names are links to their own pages, too: two sessions on one approved pull request are one row.
  const shared = pr(5, { review: 'approved' });
  home.update({ data: { login: 'allen', sessions: [mine('r', { state: 'done', prs: [shared] }), mine('p', { state: 'done', prs: [shared] })] } });
  const row = all(home.el).find((n) => n.tag === 'li' && n.attrs['data-session'] === 'r');
  assert.ok(find(row, 'home-row-and'), 'one row, its names joined');
  const names = all(row).filter((n) => n.className.split(' ').includes('home-row-title'));
  assert.deepEqual(names.map((n) => [n.tag, n.attrs.href, n.className.includes('home-row-open')]), [['a', '/s/r', true], ['a', '/s/p', false]]);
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

test('the page draws a section\'s tree: a head line with its count, rows indented under it, and both names on a shared row', () => {
  const { home, find, pick } = pane();
  home.show(true);
  home.update({ data: { login: 'allen', sessions: family() } });
  const ready = find(home.el, 'is-ready');
  const head = find(ready, 'is-head');
  assert.equal(head.attrs['data-session'], 'p');
  assert.equal(find(head, 'home-group-count').textContent, '2 of 5 sessions');
  const sub = find(ready, 'home-sub');
  assert.equal(sub.attrs['aria-label'], 'Started from Plan the billing page');
  const titles = [];
  const walk = (n) => { if (typeof n !== 'object') return; if (n.className.split(' ').includes('home-row-title')) titles.push(n.textContent); n.children.forEach(walk); };
  walk(sub);
  assert.deepEqual(titles, ['Session ready1', 'Session ready2']);
  // The parent's own row carries the count when it is in the section, under the In progress tab.
  pick('progress');
  const progress = find(home.el, 'is-progress');
  assert.equal(find(progress, 'home-group-count').textContent, '1 of 5 sessions');
  assert.ok(!find(progress, 'is-head'));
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
