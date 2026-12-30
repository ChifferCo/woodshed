// Chat's reads of the thread (public/chat.js), run as the page loads it on a tiny DOM: a read that never answers (a
// connection gone dead under it: a laptop waking, a phone changing networks, a console far from the person) is given
// up, said over the composer, and read again, rather than holding every later read behind it for good.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import thread from './public/chatThread.cjs';
import chatState from './public/chatState.cjs';
import mentions from './public/mentions.cjs';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./public/chat.js', import.meta.url), 'utf8');

const asChild = (c) => (c && typeof c === 'object' ? c : String(c));
function element(tag) {
  return {
    tag, attrs: {}, children: [], className: '', value: '', hidden: false, style: {}, scrollTop: 0, scrollHeight: 0, innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {},
    append(...c) { this.children.push(...c.map(asChild)); },
    replaceChildren(...c) { this.children = c.map(asChild); },
    hasChildNodes() { return this.children.length > 0; },
    focus() {},
    contains(node) { return node === this || this.children.some((c) => typeof c === 'object' && c.contains(node)); },
    get textContent() { return textOf(this); },
    set textContent(v) { this.children = [String(v)]; },
  };
}
const textOf = (el) => (typeof el === 'string' ? el : el.children.map(textOf).join(''));
const find = (el, cls) => {
  if (typeof el === 'string') return null;
  if (String(el.className).split(' ').includes(cls)) return el;
  for (const c of el.children) {
    const got = find(c, cls);
    if (got) return got;
  }
  return null;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

const entry = (role, text) => ({ role, text, at: '2026-12-10T12:00:00.000Z' });

function load({ hangPrompt = false, promptAnswer = { prompt: null }, promptLater = false, clock = null } = {}) {
  const h = (tag, attrs, ...children) => {
    const el = element(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'hidden') el.hidden = true;
      else if (!k.startsWith('on')) el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  };
  // Each read of the thread, answered by the test: answer(body), or left hanging until its signal gives up on it.
  const reads = [];
  const prompts = [];
  const promptReads = [];
  const getJson = (path, { signal } = {}) => new Promise((resolve, reject) => {
    if (!path.includes('/transcript')) {
      prompts.push(path);
      // promptLater: each read of what the pane asks waits for the test to answer it (promptReads), or to give it up.
      if (promptLater) {
        promptReads.push({ path, answer: resolve, aborted: false });
        const mine = promptReads.at(-1);
        return signal?.addEventListener('abort', () => { mine.aborted = true; reject(signal.reason); });
      }
      // hangPrompt: the first read of what the pane asks answers, and every one after it hangs.
      if (!hangPrompt || prompts.length === 1) return resolve(promptAnswer);
      return signal?.addEventListener('abort', () => reject(signal.reason));
    }
    const read = { path, answer: resolve };
    reads.push(read);
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
  const W = { h, getJson, agentOf: () => 'claude', agentTitle: () => 'Claude', shell: { toast() {} }, fitField() {} };
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = { Woodshed: W, WoodshedChatThread: thread, WoodshedChatState: chatState, WoodshedMentions: mentions, matchMedia: () => ({ matches: false }), sessionStorage: storage };
  // Timers fire when the test says: the read's own timeout among them.
  const timers = new Map();
  let next = 0;
  const listeners = {};
  const document = { hidden: false, addEventListener(type, fn) { (listeners[type] ??= []).push(fn); } };
  const context = {
    window, document, navigator: {}, console, AbortController, AbortSignal, DOMException,
    // clock: the page's Date.now, moved by the test.
    ...(clock && { Date: class extends Date { static now() { return clock.ms; } } }),
    setTimeout: (fn, ms) => { timers.set(++next, { fn, ms }); return next; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 0, clearInterval() {},
  };
  vm.runInNewContext(source, context);
  const chat = W.createChat({ openTerminal() {}, openDiff() {} });
  // Fires every timer of that length now waiting (a read's schedule is 0, 1500 or 5000; its timeout 30000).
  const fire = async (ms) => {
    for (const [id, t] of [...timers]) {
      if (t.ms !== ms) continue;
      timers.delete(id);
      t.fn();
    }
    await settle();
  };
  return { chat, reads, prompts, promptReads, fire, document, listeners };
}

const session = { id: 'c1a0de00', status: 'running', state: 'working', kind: 'task', owner: 'local' };

test('a read that never answers is given up after 30 s, the thread says it is not up to date, and the next read goes at once', async () => {
  const { chat, reads, fire } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Make it faster')], partial: false, writtenAt: 1 });
  await settle();
  assert.match(textOf(chat.el), /Make it faster/);
  // The next read leaves on a connection that went dead: it never answers.
  await fire(1500);
  assert.equal(reads.length, 2);
  assert.equal(find(chat.el, 'chat-stale').children.length, 0, 'nothing said while the read is young');
  await fire(30_000);
  assert.match(textOf(find(chat.el, 'chat-stale')), /^Not up to date · not read since .*: no answer in 30 s/);
  // Read again at once, and this one answers: the reply shows, and the line goes.
  await fire(0);
  assert.equal(reads.length, 3, 'a read after the one given up');
  reads[2].answer({ agent: 'claude', entries: [entry('user', 'Make it faster'), entry('assistant', 'Done: it is faster.')], partial: false, writtenAt: 2 });
  await settle();
  assert.match(textOf(chat.el), /Done: it is faster\./);
  assert.equal(find(chat.el, 'chat-stale').children.length, 0);
});

test('coming back into view gives up the read begun before, and reads again at once', async () => {
  const { chat, reads, fire, listeners } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Make it faster')], partial: false, writtenAt: 1 });
  await settle();
  await fire(1500);
  assert.equal(reads.length, 2);
  for (const fn of listeners.visibilitychange) fn();
  await settle();
  await fire(0);
  assert.equal(reads.length, 3, 'read again as the page came back, not left behind the hung one');
  assert.equal(find(chat.el, 'chat-stale').children.length, 0, 'a read the page gave up on itself is no failure to report');
});

test('coming back into view gives up a read of what the pane asks too, which the thread\'s next read waits on', async () => {
  const { chat, reads, prompts, fire, listeners } = load({ hangPrompt: true });
  chat.show({ ...session, state: 'needs-you' });
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Make it faster')], partial: false, writtenAt: 1 });
  await settle();
  // The thread's read has answered, and waits on the read of the pane it asked for as it ended, which hangs.
  assert.equal(prompts.length, 2);
  assert.equal(reads.length, 1);
  for (const fn of listeners.visibilitychange) fn();
  await settle();
  await fire(0);
  assert.equal(reads.length, 2, 'the thread read again as the page came back, not 30 s later');
});

test('a read that fails says so over the composer, with the console\'s reason, until one answers', async () => {
  const { chat, reads, fire } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Make it faster')], partial: false, writtenAt: 1 });
  await settle();
  await fire(1500);
  // getJson's own rejection for a 502: the console's sentence.
  reads[1].answer(Promise.reject(new Error('the session did not answer: try again in a moment')));
  await settle();
  assert.match(textOf(find(chat.el, 'chat-stale')), /Not up to date · not read since .*: the session did not answer: try again in a moment\. Trying again/);
});

test('an agent at work with no record of its conversation says the conversation continues in the TUI tab', async () => {
  const { chat, reads, fire } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [], partial: false, writtenAt: null });
  await settle();
  assert.match(textOf(chat.el), /claude is at work, and Chat cannot read its conversation yet/);
  assert.match(textOf(chat.el), /This conversation continues in the TUI tab/);
});

// common.js's getJson, which the reads go through: a body cut off by the read's own abort, after the headers came, is
// the abort, never an empty answer that would replace the thread with a record holding no entries.
test('getJson passes on an abort that cut the body off, and still reads a body that is not JSON as {}', async () => {
  const window = {
    WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'),
    location: { pathname: '/s/c1a0de00', search: '' }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  const node = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, append() {}, addEventListener() {} });
  const document = { addEventListener() {}, querySelector: () => null, getElementById: () => null, createElement: node, head: node(), documentElement: node(), body: node() };
  const controller = new AbortController();
  let bodyRead;
  const fetch = async () => ({ ok: true, status: 200, json: () => new Promise((resolve, reject) => { bodyRead = { resolve, reject }; }) });
  const ctx = vm.createContext({ window, document, navigator: {}, console, URL, URLSearchParams, AbortController, AbortSignal, DOMException, fetch, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {} });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), ctx);
  const { getJson } = window.Woodshed;

  const cut = getJson('/api/sessions/c1a0de00/transcript', { signal: controller.signal });
  await settle();
  controller.abort(new DOMException('timed out', 'TimeoutError'));
  bodyRead.reject(new DOMException('aborted', 'AbortError'));
  await assert.rejects(cut, (err) => err.name === 'TimeoutError');

  const notJson = getJson('/api/sessions/c1a0de00/transcript', { signal: new AbortController().signal });
  await settle();
  bodyRead.reject(new SyntaxError('Unexpected token <'));
  assert.equal(JSON.stringify(await notJson), '{}');
});

// claude's plan approval, as GET /prompt gives it (session/statusd.mjs, promptReply).
const PLAN_PROMPT = { prompt: { kind: 'approval', agent: 'claude', plan: true, key: 'k'.repeat(64), complete: true, what: null, title: 'Go ahead with the plan above?', detail: [], approve: 'Yes, manually approve edits', deny: 'Keep planning' } };
const planEntry = (extra) => ({ role: 'tool', tool: 'ExitPlanMode', text: '', plan: '# Plan\n\n1. Do it', at: '2026-12-10T12:00:00.000Z', ...extra });

test('a plan shown whole is approved from Chat; one cut short is answered in the TUI tab', async () => {
  for (const [extra, offered] of [[{}, true], [{ planCut: true }, false]]) {
    const { chat, reads, fire } = load({ promptAnswer: PLAN_PROMPT });
    chat.show({ ...session, state: 'needs-you' });
    await fire(0);
    reads[0].answer({ agent: 'claude', entries: [entry('user', 'Plan it'), planEntry(extra)], partial: false, writtenAt: 1 });
    await settle();
    const text = textOf(chat.el);
    assert.equal(/Approve plan/.test(text), offered, extra.planCut ? 'a cut plan is never approved from what Chat shows' : 'a whole plan is');
    if (!offered) {
      assert.match(text, /Answer in the TUI tab/);
      assert.match(text, /the TUI tab has the whole plan/);
    }
  }
});

test('a plan approval before the thread is read says it is being read, not that it is too long', async () => {
  const { chat, reads, fire } = load({ promptAnswer: PLAN_PROMPT });
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  assert.equal(reads.length, 0, 'the thread not read yet');
  const before = textOf(chat.el);
  assert.match(before, /Needs you · Reading what claude asks…/);
  assert.doesNotMatch(before, /Too long to show/);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Plan it'), planEntry({})], partial: false, writtenAt: 1 });
  await settle();
  assert.match(textOf(chat.el), /Approve plan/);
});

test('a plan approval over a conversation kept from an earlier look waits for the read, not saying it is too long', async () => {
  const { chat, reads, fire } = load({ promptAnswer: PLAN_PROMPT });
  // Read once while it worked, before the plan, then another session shown and this one again: the kept copy is drawn.
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Plan it')], partial: false, writtenAt: 1 });
  await settle();
  chat.show({ ...session, id: 'dddd4444' });
  await settle();
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  const before = textOf(chat.el);
  assert.match(before, /Needs you · Reading what claude asks…/);
  assert.doesNotMatch(before, /Too long to show/);
  await fire(0);
  const last = reads.findLast((r) => r.path.includes('c1a0de00'));
  last.answer({ agent: 'claude', entries: [entry('user', 'Plan it'), planEntry({})], partial: false, writtenAt: 2 });
  await settle();
  assert.match(textOf(chat.el), /Approve plan/);
});

test('a plan approval over a kept copy whose read failed is answered in the TUI tab, never from the stale plan', async () => {
  const { chat, reads, fire } = load({ promptAnswer: PLAN_PROMPT });
  chat.show({ ...session, state: 'needs-you' });
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Plan it'), planEntry({})], partial: false, writtenAt: 1 });
  await settle();
  assert.match(textOf(chat.el), /Approve plan/);
  // Away and back: the kept copy holds an open plan, and its read fails.
  chat.show({ ...session, id: 'dddd4444' });
  await settle();
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  await fire(0);
  reads.findLast((r) => r.path.includes('c1a0de00')).answer(Promise.reject(new Error('the session did not answer: try again in a moment')));
  await settle();
  const text = textOf(chat.el);
  assert.doesNotMatch(text, /Approve plan/);
  assert.match(text, /Answer in the TUI tab/);
});

// An approval needs no plan: claude's permission dialog, as GET /prompt gives it.
const BASH_PROMPT = { prompt: { kind: 'approval', agent: 'claude', key: 'b'.repeat(64), complete: true, what: 'Bash command', title: 'Do you want to proceed?', detail: ['npm run migrate'], approve: 'Yes', deny: 'No' } };

// claude's question, open or answered, as the record holds it (GET /transcript).
const askEntry = (extra) => ({ id: 'q1', role: 'tool', tool: 'AskUserQuestion', text: '', questions: [{ question: 'Which backoff?', options: ['5 s', '10 s'] }], at: '2026-12-10T12:00:00.000Z', ...extra });

test('a question answered reads as Working while the console still says Needs you, and what still asks then shows', async () => {
  const needs = (second, more) => ({ ...session, state: 'needs-you', checkedAt: `2026-12-10T12:00:0${second}.000Z`, ...more });
  const answered = async (promptAnswer) => {
    const { chat, reads, fire } = load({ promptAnswer });
    chat.show(needs(1));
    await fire(0);
    reads[0].answer({ agent: 'claude', entries: [entry('user', 'Go'), askEntry()], partial: false, writtenAt: 1 });
    await settle();
    const line = () => textOf(find(chat.el, 'chat-status'));
    assert.match(line(), /claude asks above/);
    await fire(5000);
    reads[1].answer({ agent: 'claude', entries: [entry('user', 'Go'), askEntry({ answered: true })], partial: false, writtenAt: 2 });
    await settle();
    return { chat, line };
  };
  const { chat, line } = await answered({ prompt: null });
  assert.match(line(), /^Working/);
  chat.show(needs(2));
  assert.match(line(), /^Working/, 'a read that may have been asked for before the answer');
  chat.show(needs(3));
  // The page draws it at its next tick, a second at most, which the test's timers leave out.
  chat.redraw();
  assert.match(line(), /Needs you · claude is asking something it shows in its terminal/, 'still there on a fresh read');
  // An approval right after the answer has its buttons at once.
  const asks = await answered(BASH_PROMPT);
  assert.match(asks.line(), /Needs you · claude asks: Bash command.*Approve/);
  assert.equal(find(asks.chat.el, 'chat-stop').hidden, true, 'no Stop beside Approve');
});

test('switching to a session that waits on an approval reads its prompt once, and never gives up its own read', async () => {
  const { chat, reads, promptReads, fire } = load({ promptLater: true });
  chat.show({ ...session, id: 'dddd4444', state: 'working' });
  await fire(0);
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  const mine = promptReads.filter((r) => r.path.includes('c1a0de00'));
  assert.equal(mine.length, 1, 'its prompt read at once, as it is shown');
  assert.equal(mine[0].aborted, false, 'not given up by its own switch');
  // The pane answers before the thread does: the approval's buttons come with it.
  mine[0].answer(BASH_PROMPT);
  await settle();
  assert.match(textOf(chat.el), /Needs you · claude asks: Bash command: Do you want to proceed\?/);
  assert.match(textOf(chat.el), /Approve/);
  assert.equal(reads.filter((r) => r.path.includes('c1a0de00')).length, 0, 'the thread not read yet');
});

test('switching away gives up the last session\'s prompt read, and the next one still starts at once', async () => {
  const { chat, promptReads } = load({ promptLater: true });
  chat.show({ ...session, id: 'dddd4444', state: 'needs-you' });
  await settle();
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  const old = promptReads.find((r) => r.path.includes('dddd4444'));
  assert.equal(old.aborted, true);
  assert.equal(promptReads.filter((r) => r.path.includes('c1a0de00') && !r.aborted).length, 1);
});

test('a first look whose read hangs says so after 15 s, with the TUI tab, not a spinner alone', async () => {
  const clock = { ms: Date.now() };
  const { chat, reads, fire } = load({ clock });
  chat.show(session);
  await fire(0);
  assert.equal(reads.length, 1);
  assert.equal(find(chat.el, 'chat-stale').children.length, 0, 'nothing said while the read is young');
  clock.ms += 16_000;
  // What the page draws on its next tick, or the console's next look at the session.
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  assert.match(textOf(find(chat.el, 'chat-stale')), /^Not up to date · not read yet: the session is slow to answer/);
  assert.match(textOf(find(chat.el, 'chat-stale')), /TUI tab/);
});

test('a plan approval over a kept copy that its read finds unchanged offers Approve plan at once', async () => {
  const { chat, reads, fire } = load({ promptAnswer: PLAN_PROMPT });
  chat.show({ ...session, state: 'needs-you' });
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Plan it'), planEntry({})], partial: false, writtenAt: 1 });
  await settle();
  chat.show({ ...session, id: 'dddd4444' });
  await settle();
  chat.show({ ...session, state: 'needs-you' });
  await settle();
  assert.match(textOf(chat.el), /Reading what claude asks…/);
  await fire(0);
  reads.findLast((r) => r.path.includes('c1a0de00')).answer({ agent: 'claude', unchanged: true, writtenAt: 1 });
  await settle();
  assert.match(textOf(chat.el), /Approve plan/, 'not left on Reading until a reload');
});

test('a first read that fails says why once, over the composer, and the thread goes on reading', async () => {
  const { chat, reads, fire } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer(Promise.reject(new Error('the session did not answer: try again in a moment')));
  await settle();
  const all = textOf(chat.el);
  assert.equal(all.split('the session did not answer').length - 1, 1, 'said once');
  assert.match(textOf(find(chat.el, 'chat-stale')), /^Not up to date · not read yet: the session did not answer/);
  assert.match(textOf(find(chat.el, 'chat-thread')), /Reading the conversation…/);
});

test('a Chat hidden with show(null) makes no reads at all, however long, and reads at once when shown again', async () => {
  const { chat, reads, fire } = load();
  chat.show(session);
  await fire(0);
  reads[0].answer({ agent: 'claude', entries: [entry('user', 'Make it faster')], partial: false, writtenAt: 1 });
  await settle();
  chat.show(null);
  for (const ms of [0, 1500, 5000, 15000]) await fire(ms);
  assert.equal(reads.length, 1, 'nothing read while it is hidden');
  chat.show(session);
  await fire(0);
  assert.equal(reads.length, 2, 'read at once when it is back');
});
