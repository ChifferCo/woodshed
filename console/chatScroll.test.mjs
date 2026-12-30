// The Chat tab's scroll following and incremental thread updates (public/chat.js), run in a small DOM that models
// scroller geometry, ResizeObserver, scroll events and font loading.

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

const asChild = (c) => (c && typeof c === 'object' ? c : { textContent: String(c) });

function makeDom(chatOpts = {}, domOpts = {}) {
  const observers = [];
  const docListeners = new Map();
  const fontListeners = new Map();
  let resolveFonts;
  const fontsReady = new Promise((r) => { resolveFonts = r; });
  const rafQueue = [];

  function element(tag) {
    const listeners = new Map();
    const el = {
      tag, attrs: {}, children: [], className: '', value: '', hidden: false, style: {}, innerHTML: '',
      open: false, parentElement: null, isConnected: false,
      _scrollTop: 0, scrollHeight: 0, clientHeight: 0,
      get scrollTop() { return this._scrollTop; },
      set scrollTop(v) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        this._scrollTop = Math.max(0, Math.min(v, max));
      },
      get firstChild() { return this.children[0] ?? null; },
      get lastChild() { return this.children[this.children.length - 1] ?? null; },
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      hasChildNodes() { return this.children.length > 0; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
      dispatch(type) { for (const fn of listeners.get(type) ?? []) fn({ target: this }); },
      append(...c) {
        for (const raw of c) {
          const child = asChild(raw);
          if (typeof child === 'object') {
            child.parentElement = this;
            child.isConnected = true;
          }
          this.children.push(child);
        }
      },
      replaceChildren(...c) {
        for (const old of this.children) if (typeof old === 'object') { old.parentElement = null; old.isConnected = false; }
        this.children = [];
        this.append(...c);
      },
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
        this.isConnected = false;
      },
      contains(node) {
        for (let n = node; n; n = n.parentElement) if (n === this) return true;
        return false;
      },
      querySelectorAll() { return []; },
      // With domOpts.trackFocus, focus() moves the document's activeElement, for what takes the focus.
      focus() { if (domOpts.trackFocus) document.activeElement = this; },
      get textContent() { return textOf(this); },
      set textContent(v) { this.children = [String(v)]; },
    };
    return el;
  }

  const textOf = (el) => (typeof el === 'string' ? el : Array.isArray(el.children) ? el.children.map(textOf).join('') : String(el.textContent ?? ''));
  const find = (el, cls) => {
    if (!el || typeof el !== 'object' || !Array.isArray(el.children)) return null;
    if (String(el.className).split(' ').includes(cls)) return el;
    for (const c of el.children) {
      const got = find(c, cls);
      if (got) return got;
    }
    return null;
  };

  class ResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(target) { this.targets.push(target); }
  }

  let nextAnswer = { agent: 'claude', writtenAt: 1000, partial: false, entries: [] };
  let promptAnswer = { prompt: null };
  // A read back (`before=`): what setEarlier answers it with, given the URL; every read's URL, in order.
  let earlierAnswer = null;
  const reads = [];
  const posted = [];
  const toasts = [];
  const timeouts = [];
  const intervals = [];

  const h = (tag, attrs, ...children) => {
    const el = element(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'hidden') el.hidden = true;
      else if (k === 'open') el.open = true;
      else if (k.startsWith('on')) el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  };

  const W = {
    h,
    agentOf: () => 'claude',
    agentTitle: () => 'Claude',
    shell: { toast(words) { toasts.push(words); } },
    fitField() {},
    getJson: async (url) => {
      reads.push(url);
      if (url.includes('before=') && earlierAnswer) return earlierAnswer(url);
      return url.includes('/prompt') ? promptAnswer : nextAnswer;
    },
    postJson: async (url, body) => { posted.push({ url, body }); return domOpts.postAnswer ?? { ok: true }; },
  };

  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = { Woodshed: W, WoodshedChatThread: thread, WoodshedChatState: chatState, WoodshedMentions: mentions, matchMedia: () => domOpts.media ?? ({ matches: domOpts.narrow ?? true }), sessionStorage: storage };
  const document = {
    hidden: false,
    activeElement: null,
    addEventListener(type, fn) { (docListeners.get(type) ?? docListeners.set(type, []).get(type)).push(fn); },
    fonts: {
      ready: fontsReady,
      addEventListener(type, fn) { (fontListeners.get(type) ?? fontListeners.set(type, []).get(type)).push(fn); },
    },
  };

  // XMLHttpRequest, as the composer's uploads use it: each request is kept for the test to move (progress) and answer.
  const xhrs = [];
  class XMLHttpRequest {
    constructor() { this.headers = {}; this.upload = {}; this.status = 0; this.responseText = ''; xhrs.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; }
    progress(loaded, total) { this.upload.onprogress?.({ lengthComputable: true, loaded, total }); }
    respond(status, body) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
  }

  const context = {
    window, document, XMLHttpRequest, URLSearchParams, navigator: domOpts.navigator ?? {}, console, crypto, location: { origin: 'http://localhost:7690' }, ResizeObserver, AbortSignal, AbortController, DOMException,
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    setTimeout: (fn) => { timeouts.push(fn); return timeouts.length; },
    clearTimeout() {},
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval() {},
  };
  // A clock the test moves (domOpts.clock: {ms}), for what the page says by the reader's day.
  if (domOpts.clock) {
    const clock = domOpts.clock;
    context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock.ms])); }
      static now() { return clock.ms; }
    };
  }
  vm.runInNewContext(source, context);
  const chat = W.createChat({ openTerminal() {}, openDiff() {}, ...chatOpts });
  const scroller = find(chat.el, 'chat-scroll');
  const threadEl = find(chat.el, 'chat-thread');

  const flush = async () => {
    const fns = timeouts.splice(0);
    for (const fn of fns) fn();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };
  const triggerResize = () => { for (const o of observers) o.cb(); };
  const flushRaf = () => { for (const fn of rafQueue.splice(0)) fn(); };

  const findAll = (el, cls, out = []) => {
    if (!el || typeof el !== 'object' || !Array.isArray(el.children)) return out;
    if (String(el.className).split(' ').includes(cls)) out.push(el);
    for (const c of el.children) findAll(c, cls, out);
    return out;
  };

  return {
    chat, scroller, threadEl, posted, toasts, find, findAll, xhrs, document,
    fireDoc(type, e = {}) { for (const fn of docListeners.get(type) ?? []) fn(e); },
    setTranscript(a) { nextAnswer = a; },
    setEarlier(fn) { earlierAnswer = fn; },
    reads,
    setPrompt(p) { promptAnswer = p; },
    flush, triggerResize, flushRaf, resolveFonts, tick() { for (const fn of intervals) fn(); },
    fireFontsDone() { for (const fn of fontListeners.get('loadingdone') ?? []) fn(); },
  };
}

test('stays pinned to the bottom when the mobile viewport shrinks and new messages arrive', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 625;
  scroller.scrollHeight = 2000;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'First question', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'First answer', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 's1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1375);

  // Mobile keyboard opens: clientHeight shrinks by 344px (past STICK_PX).
  scroller.clientHeight = 281;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1719);

  // Agent streams more output while keyboard is open.
  scroller.scrollHeight = 2400;
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'user', text: 'First question', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'First answer', at: '2026-01-01T00:00:05Z' },
      { role: 'assistant', text: 'Second answer', at: '2026-01-01T00:00:10Z' },
    ],
  });
  await env.flush();
  assert.equal(scroller.scrollTop, 2119);

  // Mobile keyboard closes: clientHeight returns to 625px, still at bottom.
  scroller.clientHeight = 625;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1775);
});

test('keeps following even if a poll arrives before ResizeObserver runs after a viewport shrink', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 625;
  scroller.scrollHeight = 2000;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [{ role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' }],
  });
  chat.show({ id: 's2', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1375);

  // Browser chrome expands by 150px (> STICK_PX), no ResizeObserver fired yet.
  scroller.clientHeight = 475;
  scroller.scrollHeight = 2200;
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Hello', at: '2026-01-01T00:00:05Z' },
    ],
  });
  await env.flush();
  assert.equal(scroller.scrollTop, 1725);
});

test('stops following when the reader scrolls up past STICK_PX, and resumes at the bottom', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 2000;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 's3', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1400);

  // Reader scrolls up to read earlier messages.
  scroller.scrollTop = 400;
  scroller.dispatch('scroll');

  // Viewport shrinks and new output arrives: stays at 400.
  scroller.clientHeight = 300;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 400);

  scroller.scrollHeight = 2400;
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
      { role: 'assistant', text: 'More', at: '2026-01-01T00:00:10Z' },
    ],
  });
  await env.flush();
  assert.equal(scroller.scrollTop, 400);

  // Reader scrolls back within STICK_PX of the bottom, but not to it: still reading, so a resize leaves them there.
  scroller.scrollTop = 2050;
  scroller.dispatch('scroll');
  scroller.clientHeight = 250;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 2050);

  // Reader reaches the bottom: following resumes.
  scroller.scrollTop = 2150;
  scroller.dispatch('scroll');
  scroller.clientHeight = 200;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 2200);
});

test('a reader who scrolls back down near the foot, but not to it, keeps their place through a resize and a poll', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 2000;
  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 's10', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1400);

  // Up to the start of the last answer, then reading down it: 90px from the foot and moving down, still reading.
  scroller.scrollTop = 1300;
  scroller.dispatch('scroll');
  scroller.scrollTop = 1310;
  scroller.dispatch('scroll');
  // The pane resizes (the bar redrawn, the keyboard, the browser's bars), and the thread is read again.
  scroller.clientHeight = 590;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1310);
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries });
  await env.flush();
  assert.equal(scroller.scrollTop, 1310);

  // Down to the foot itself: following again.
  scroller.scrollTop = 1410;
  scroller.dispatch('scroll');
  scroller.clientHeight = 580;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1420);
});

test('a reader who moves up a little from the foot stays there through polls and the browser bar showing', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 2000;
  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 's9', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1400);

  // A finger drags up 70px, a few pixels at a time: still within STICK_PX of the foot.
  for (let top = 1390; top >= 1330; top -= 10) {
    scroller.scrollTop = top;
    scroller.dispatch('scroll');
  }
  // The browser's bar shows as the page scrolls up, and the thread is read again: the reader keeps their place.
  scroller.clientHeight = 550;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1330);
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries });
  await env.flush();
  assert.equal(scroller.scrollTop, 1330);

  // Back down to the foot: following again.
  scroller.scrollTop = 1450;
  scroller.dispatch('scroll');
  scroller.scrollHeight = 2200;
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:10Z' }] });
  await env.flush();
  assert.equal(scroller.scrollTop, 1650);
});

test('preserves unchanged leading message nodes across transcript updates', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1500;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Question 1', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Answer 1', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 's4', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  // The day's line, then the two messages.
  const firstNode = threadEl.children[1];
  const secondNode = threadEl.children[2];

  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'user', text: 'Question 1', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Answer 1', at: '2026-01-01T00:00:05Z' },
      { role: 'tool', tool: 'Bash', text: 'npm test', at: '2026-01-01T00:00:08Z' },
    ],
  });
  await env.flush();
  assert.equal(threadEl.children.length, 4);
  assert.equal(threadEl.children[1], firstNode);
  assert.equal(threadEl.children[2], secondNode);
});

test('the page\'s marks are drawn among the messages in time order, and again once they changed', async () => {
  let marks = [];
  const mark = (iso, text) => ({ at: Date.parse(iso), key: text, build: () => ({ className: 'mark', textContent: text, children: [] }) });
  const env = makeDom({ marks: () => marks });
  const { chat, threadEl, posted } = env;
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Question 1', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Answer 1', at: '2026-01-01T00:00:10Z' },
    ],
  });
  marks = [mark('2026-01-01T00:00:20Z', 'after'), mark('2026-01-01T00:00:05Z', 'between')];
  chat.show({ id: 's9', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const shown = () => threadEl.children.map((c) => (c.className === 'mark' ? c.textContent : c.className === 'chat-note chat-day' ? 'day' : c.className));
  assert.deepEqual(shown(), ['day', 'chat-user', 'between', 'chat-reply', 'after']);
  marks = [...marks, mark('2026-01-01T00:00:30Z', 'newest')];
  chat.redraw();
  assert.deepEqual(shown(), ['day', 'chat-user', 'between', 'chat-reply', 'after', 'newest']);
  assert.deepEqual(posted, [], 'a mark is never sent');
});

test('marks between two messages go to marksRun as one run, and opening one of its folds stops following', async () => {
  const runs = [];
  let opened = null;
  const mark = (iso, text) => ({ at: Date.parse(iso), key: text });
  const marks = [mark('2026-01-01T00:00:02Z', 'a'), mark('2026-01-01T00:00:03Z', 'b'), mark('2026-01-01T00:00:20Z', 'c'), mark('2026-01-01T00:00:21Z', 'd')];
  const env = makeDom({
    marks: () => marks,
    marksRun: (run, { toggled }) => {
      runs.push(run.map((m) => m.key).join(''));
      return [{ sig: `run:${run.map((m) => m.key).join('')}`, build: () => { opened = toggled; return { className: 'run', textContent: run.map((m) => m.key).join(''), children: [] }; } }];
    },
  });
  const { chat, scroller, threadEl } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1500;
  const entries = [
    { role: 'user', text: 'Question 1', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Answer 1', at: '2026-01-01T00:00:10Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 's8', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.deepEqual(threadEl.children.map((c) => (c.className === 'run' ? c.textContent : c.className)), ['chat-note chat-day', 'chat-user', 'ab', 'chat-reply', 'cd']);
  assert.ok(runs.includes('ab') && runs.includes('cd'), 'each run between two messages is handed over whole');
  assert.equal(scroller.scrollTop, 900);
  // The person opens a fold in the last run, which grows the thread by 400px.
  opened(true);
  scroller.scrollHeight = 1900;
  env.flushRaf();
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:30Z' }] });
  scroller.scrollHeight = 2000;
  await env.flush();
  assert.equal(scroller.scrollTop, 900, 'the next poll does not jump past the fold just opened');
});

test('re-pins to the bottom when web fonts finish loading', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1500;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [{ role: 'assistant', text: 'Long reply', at: '2026-01-01T00:00:05Z' }],
  });
  chat.show({ id: 's5', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 900);

  // Font swap makes paragraphs wrap onto more lines.
  scroller.scrollHeight = 1850;
  env.fireFontsDone();
  assert.equal(scroller.scrollTop, 1250);
});

test('opening a long work log stops following so the next poll does not jump past it', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1500;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'tool', tool: 'Bash', text: 'echo 1', at: '2026-01-01T00:00:01Z' },
      { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 's6', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 900);

  // Reader clicks the folded work log summary to open it, growing scrollHeight by 400px.
  const details = env.find(threadEl, 'chat-work');
  const summary = details.children[0];
  summary.onclick();
  details.open = true;
  scroller.scrollHeight = 1900;
  env.flushRaf();

  // Next poll arrives: stays at 900 rather than jumping down past the open log.
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'tool', tool: 'Bash', text: 'echo 1', at: '2026-01-01T00:00:01Z' },
      { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:05Z' },
      { role: 'assistant', text: 'More', at: '2026-01-01T00:00:09Z' },
    ],
  });
  scroller.scrollHeight = 2000;
  await env.flush();
  assert.equal(scroller.scrollTop, 900);
});

test('a poll landing after opening a long work log and before the animation frame does not jump past it', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1500;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'tool', tool: 'Bash', text: 'echo 1', at: '2026-01-01T00:00:01Z' },
      { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 's7', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 900);

  // Reader clicks the folded work log summary; details expands immediately, but requestAnimationFrame has not run yet.
  const details = env.find(threadEl, 'chat-work');
  details.children[0].onclick();
  details.open = true;
  scroller.scrollHeight = 1900;

  // A changed transcript poll redraws before the animation frame fires: stays at 900.
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'tool', tool: 'Bash', text: 'echo 1', at: '2026-01-01T00:00:01Z' },
      { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:05Z' },
      { role: 'assistant', text: 'More', at: '2026-01-01T00:00:09Z' },
    ],
  });
  scroller.scrollHeight = 2000;
  await env.flush();
  assert.equal(scroller.scrollTop, 900);

  // When the queued frame runs afterward, following stays off and scroll stays at 900.
  env.flushRaf();
  assert.equal(scroller.scrollTop, 900);
});

test('session page resets to the top when iOS scrolls visualViewport while the keyboard is open, and only then', async () => {
  const vvListeners = new Map();
  const scrollCalls = [];
  const visualViewport = {
    scale: 1, height: 844,
    addEventListener(type, fn) { (vvListeners.get(type) ?? vvListeners.set(type, []).get(type)).push(fn); },
    dispatch(type) { for (const fn of vvListeners.get(type) ?? []) fn(); },
  };

  class FakeNode {
    constructor(tag) {
      this.tag = tag;
      this.style = { setProperty() {} };
      this.hidden = false;
      this.children = [];
      this.dataset = {};
      this._cls = new Set();
      const cls = this._cls;
      this.classList = {
        add(...c) { c.forEach((x) => cls.add(x)); },
        remove(...c) { c.forEach((x) => cls.delete(x)); },
        toggle(c, f) { if (f === undefined ? !cls.has(c) : f) cls.add(c); else cls.delete(c); },
        contains(c) { return cls.has(c); },
      };
    }
    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls.clear(); for (const c of String(v).split(/\s+/)) if (c) this._cls.add(c); }
    get firstChild() { return this.children[0] ?? null; }
    setAttribute() {}
    addEventListener() {}
    append(...c) { this.children.push(...c); }
    prepend(...c) { this.children.unshift(...c); }
    remove() {}
    replaceChildren(...c) { this.children = [...c]; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }

  const el = (tag) => new FakeNode(tag);
  const app = el('div');
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = {
    WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'),
    WoodshedAgents: require('../shared/agents.cjs'),
    WoodshedSetup: require('./public/setupSteps.cjs'),
    WoodshedTiles: require('./public/tiles.cjs'),
    WoodshedKeys: require('./public/keys.cjs'),
    WoodshedSessionTabs: require('./public/sessionTabs.cjs'),
    WoodshedOpenPulls: require('./public/openPulls.cjs'),
    WoodshedProjectColors: require('./public/projectColors.cjs'),
    WoodshedKeptMachine: require('./public/keptMachine.cjs'),
    WoodshedHome: require('./public/home.cjs'),
    WoodshedMentions: mentions,
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    location: { pathname: '/s/c1a0de00', search: '', href: 'http://localhost:7690/s/c1a0de00', origin: 'http://localhost:7690' },
    history: { state: null, replaceState() {}, pushState() {} },
    innerHeight: 844, innerWidth: 390,
    visualViewport,
    scrollTo(x, y) { scrollCalls.push([x, y]); },
    localStorage: storage, sessionStorage: storage,
    addEventListener() {}, requestAnimationFrame: () => 0,
  };
  const document = {
    hidden: false, body: el('body'), documentElement: el('html'), activeElement: null,
    createElement: (tag) => el(tag),
    createElementNS: (_ns, tag) => el(tag),
    createTextNode: (t) => String(t),
    getElementById: (id) => (id === 'app' ? app : null),
    querySelector: () => null, addEventListener() {},
  };
  const ctx = vm.createContext({
    window, document, navigator: {}, console, URL, URLSearchParams, Node: FakeNode, AbortController, AbortSignal, DOMException,
    fetch: () => new Promise(() => {}), matchMedia: window.matchMedia,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    structuredClone, localStorage: storage, sessionStorage: storage,
  });

  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(new URL('./public/terminalCache.js', import.meta.url), 'utf8'), ctx);
  const session = { id: 'c1a0de00', status: 'running', state: 'working', title: 'Demo', kind: 'task', owner: 'local', repo: 'acme/api' };
  Object.assign(window.Woodshed, {
    shell: { register() {}, setNav() {}, setSessions() {}, registerShortcuts() {}, bindFrame() {}, toast() {} },
    createChat: () => ({ el: el('div'), show() {}, focus() {} }),
    createMessageBox: () => ({ el: el('div'), show() {} }),
    createLauncher: () => ({ el: el('div'), update() {}, stopDictating() {} }),
    createTileHost: () => ({ el: el('div'), shows: () => false, clear() {} }),
    createHome: () => ({ el: el('div'), note() {}, update() {}, show() {}, orchestratorMark: () => null }),
    createNotificationBell: () => ({ el: el('div'), update() {} }),
    fetchSessions: async () => ({ login: 'local', repo: 'acme/api', sessions: [session], projects: [] }),
    getJson: async () => ({ login: 'local', projects: [], pulls: [] }),
  });

  vm.runInContext(fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8'), ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const shell = app.children[0];
  assert.equal(shell.classList.contains('shell'), true);
  assert.equal(shell.classList.contains('is-launcher'), false);

  // With no field focused, a visual viewport shorter than the window is the browser's bars, not a keyboard: reading
  // and scrolling leave the page where it is.
  visualViewport.height = 700;
  visualViewport.dispatch('resize');
  visualViewport.dispatch('scroll');
  assert.equal(shell.style.height, '');
  assert.deepEqual(scrollCalls, []);

  // Keyboard opens via visualViewport resize, for the field that took the focus.
  document.activeElement = { tagName: 'TEXTAREA', readOnly: false };
  visualViewport.height = 500;
  visualViewport.dispatch('resize');
  assert.equal(shell.style.height, '500px');
  assert.deepEqual(scrollCalls, [[0, 0]]);

  // iOS pans visualViewport after resize while the keyboard is already open: session pane resets to top.
  scrollCalls.length = 0;
  visualViewport.dispatch('scroll');
  assert.equal(shell.style.height, '500px');
  assert.deepEqual(scrollCalls, [[0, 0]]);

  // On the scrollable launcher page, visualViewport scroll does not yank back to top.
  scrollCalls.length = 0;
  shell.classList.add('is-launcher');
  visualViewport.dispatch('scroll');
  assert.deepEqual(scrollCalls, []);
});

test('reselecting a preset after typing or focusing a custom answer updates the highlighted row and submits the preset', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, posted, find, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 800;

  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [{
      role: 'tool', tool: 'AskUserQuestion', at: '2026-01-01T00:00:05Z',
      questions: [{ question: 'Which approach?', options: ['Option A', 'Option B'] }],
    }],
  });
  chat.show({ id: 's8', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();

  const optionRows = () => findAll(threadEl, 'chat-opt');
  const ownField = () => find(threadEl, 'chat-opt-own-field');
  const sendBtn = () => find(threadEl, 'chat-ask-send');

  // 1. Select preset Option A.
  optionRows()[0].onclick();
  assert.equal(optionRows()[0].attrs['aria-pressed'], 'true');
  assert.equal(optionRows()[2].attrs['aria-pressed'], 'false');

  // 2. Type a custom answer in place (updates checkmarks via sync without calling drawThread).
  const input = ownField();
  input.value = 'Custom reply';
  input.oninput({ target: input });
  assert.equal(optionRows()[0].attrs['aria-pressed'], 'false');
  assert.equal(optionRows()[2].attrs['aria-pressed'], 'true');

  // 3. Reselect Option A: the card must redraw so Option A is highlighted and custom is not.
  optionRows()[0].onclick();
  assert.equal(optionRows()[0].attrs['aria-pressed'], 'true');
  assert.equal(optionRows()[2].attrs['aria-pressed'], 'false');

  // 4. Focus the custom answer input (which still holds text) so onfocus selects it in place, then reselect Option A again.
  ownField().onfocus();
  assert.equal(optionRows()[0].attrs['aria-pressed'], 'false');
  assert.equal(optionRows()[2].attrs['aria-pressed'], 'true');
  optionRows()[0].onclick();
  assert.equal(optionRows()[0].attrs['aria-pressed'], 'true');
  assert.equal(optionRows()[2].attrs['aria-pressed'], 'false');

  // 5. Submit and verify the payload matches the highlighted preset Option A.
  sendBtn().onclick();
  await env.flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, '/api/sessions/s8/answer');
  assert.deepEqual(posted[0].body, {
    kind: 'question',
    questions: [{ question: 'Which approach?', options: ['Option A', 'Option B'], pick: 0 }],
  });
});

test('a question is drawn as markdown, and each option shows its description under its label', async () => {
  const env = makeDom();
  const { chat, threadEl, find, findAll } = env;
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [{
      role: 'tool', tool: 'AskUserQuestion', at: '2026-01-01T00:00:05Z',
      questions: [{
        question: 'Plan for `web/`. Do you approve it?\n\n**Approach**\n- Add the **badge**\n- Move hooks\n\n3. Third step\n4. Fourth step\n\nThen:\n\n0. Setup\n1. Run',
        options: ['Approve', 'Revise'], descriptions: ['Start on it', ''],
      }],
    }],
  });
  chat.show({ id: 's9', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();

  const text = find(threadEl, 'chat-ask-text');
  assert.ok(text, 'the question has its own markdown block');
  const tags = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    tags.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(text);
  const of = (tag) => tags.filter((n) => n.tag === tag);
  assert.equal(of('ul').length, 1);
  assert.deepEqual(of('ul')[0].children.map((li) => li.textContent), ['Add the badge', 'Move hooks']);
  assert.deepEqual(of('strong').map((n) => n.textContent), ['Approach', 'badge']);
  assert.deepEqual(of('code').map((n) => n.textContent), ['web/']);
  assert.equal(of('ol')[0].attrs.start, '3');
  assert.equal(of('ol')[1].attrs.start, '0');
  assert.equal(text.textContent.includes('**'), false);

  const rows = findAll(threadEl, 'chat-opt').filter((r) => !String(r.className).split(' ').includes('chat-opt-own'));
  assert.equal(find(rows[0], 'chat-opt-desc').textContent, 'Start on it');
  assert.equal(find(rows[0], 'chat-opt-label').textContent, 'ApproveStart on it');
  assert.equal(find(rows[1], 'chat-opt-desc'), null);
});

test('a reader up the thread gets Jump to latest, which says so once something comes in, and takes them back down', async () => {
  const env = makeDom();
  const { chat, scroller, find } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 2000;
  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 'j1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  const jump = find(chat.el, 'chat-jump');
  assert.equal(jump.hidden, true, 'at the foot, no button');

  // Just over the foot (within STICK_PX): the reader sees the foot already.
  scroller.scrollTop = 1350;
  scroller.dispatch('scroll');
  assert.equal(jump.hidden, true);

  scroller.scrollTop = 400;
  scroller.dispatch('scroll');
  assert.equal(jump.hidden, false);
  assert.match(jump.textContent, /Jump to latest/);

  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:09Z' }] });
  scroller.scrollHeight = 2300;
  await env.flush();
  assert.equal(scroller.scrollTop, 400, 'the reader keeps their place');
  assert.match(jump.textContent, /New messages below/);
  assert.equal(jump.children[0].hidden, false, 'the dot shows');

  jump.onclick();
  assert.equal(scroller.scrollTop, 1700);
  assert.equal(jump.hidden, true);
  // Following again: the next poll keeps the reader at the foot, with no button.
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:09Z' }, { role: 'assistant', text: 'Last', at: '2026-01-01T00:00:12Z' }] });
  scroller.scrollHeight = 2500;
  await env.flush();
  assert.equal(scroller.scrollTop, 1900);
  assert.equal(jump.hidden, true);
});

test('a reply still being written is not said to a screen reader as it grows, and once when the record holds it', async () => {
  const env = makeDom();
  const { chat, threadEl, findAll } = env;
  const told = findAll(chat.el, 'sr-only').at(-1);
  const asked = { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' };
  const read = async (writtenAt, ...entries) => {
    env.setTranscript({ agent: 'claude', writtenAt, partial: false, entries: [asked, ...entries] });
    await env.flush();
    await env.flush();
  };
  chat.show({ id: 't1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await read(1000);
  told.textContent = 'cleared by the test';
  const reply = { role: 'assistant', at: '2026-01-01T00:00:09Z' };
  await read(2000, { ...reply, text: 'One', unfiled: true });
  await read(3000, { ...reply, text: 'One two', unfiled: true });
  assert.match(threadEl.textContent, /One two/);
  assert.equal(told.textContent, 'cleared by the test');
  await read(4000, { ...reply, text: 'One two', id: '10' });
  assert.equal(told.textContent, 'claude replied');
});

test('the thread is not read out as it redraws: one status region says a new reply and what the agent does, once each', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  assert.equal(threadEl.attrs['aria-live'], 'off');
  const told = findAll(chat.el, 'sr-only').at(-1);
  assert.equal(told.attrs.role, 'status');

  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Already there', at: '2026-01-01T00:00:05Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  // Shown at rest: the state it is shown in, and the reply already there, are not said.
  chat.show({ id: 't1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, '');
  // The agent starts a turn: said.
  chat.show({ id: 't1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'claude is working');

  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'assistant', text: 'A new one', at: '2026-01-01T00:00:09Z' }] });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'claude replied');

  // Read again with nothing new: nothing said again.
  told.textContent = 'cleared by the test';
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: false, entries: [...entries, { role: 'assistant', text: 'A new one', at: '2026-01-01T00:00:09Z' }] });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'cleared by the test');

  // The agent needs the person: said with what it asks of them.
  env.setPrompt({ prompt: null });
  chat.show({ id: 't1', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.match(told.textContent, /^Needs you: claude is asking something it shows in its terminal/);
});

test('a work log\'s call opens to its whole text on a click, and stays open through a redraw', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  const long = 'grep -rn "BACKOFF_MS" console/ providers/aws/lambda/ --include=*.mjs | sort | head -40';
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Find the backoff', at: '2026-01-01T00:00:00Z' },
      { role: 'tool', tool: 'Bash', text: long, at: '2026-01-01T00:00:01Z' },
    ],
  });
  // The turn runs: its log is the live one.
  chat.show({ id: 'w1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();

  const row = findAll(threadEl, 'chat-tool')[0];
  const button = row.children[0];
  // The tool's name is the button, described by the call's text; the row takes the click.
  assert.equal(button.tag, 'button');
  assert.equal(button.textContent, 'Bash');
  assert.equal(button.attrs['aria-expanded'], 'false');
  const text = row.children[1];
  assert.equal(button.attrs['aria-describedby'], text.attrs.id);
  assert.match(text.textContent, /BACKOFF_MS/);
  row.onclick();
  assert.equal(row.className, 'chat-tool is-open');
  assert.equal(button.attrs['aria-expanded'], 'true');

  // The turn ends, and the log is drawn again as a past one: the call is still open.
  chat.show({ id: 'w1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const again = findAll(threadEl, 'chat-tool')[0];
  assert.notEqual(again, row);
  assert.equal(again.className, 'chat-tool is-open');
  assert.equal(again.children[0].attrs['aria-expanded'], 'true');

  // A click closes it again.
  again.onclick();
  assert.equal(again.className, 'chat-tool');
  assert.equal(again.children[0].attrs['aria-expanded'], 'false');
});

test('coming back to a conversation drawn from the page\'s copy, a read that adds no reply says nothing', async () => {
  const env = makeDom();
  const { chat, scroller, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  const told = findAll(chat.el, 'sr-only').at(-1);
  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Hello', at: '2026-01-01T00:00:05Z' },
  ];
  const s1 = { id: 'k1', status: 'running', state: 'done', kind: 'task', owner: 'local' };
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show(s1);
  await env.flush();
  await env.flush();

  // Another conversation, then back: s1 is drawn from the copy kept, and its first read answers unchanged.
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Other', at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'k2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  env.setTranscript({ unchanged: true });
  chat.show(s1);
  await env.flush();
  await env.flush();
  told.textContent = 'nothing yet';

  // The next read adds a tool call and no reply: nothing is said.
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'tool', tool: 'Bash', text: 'ls', at: '2026-01-01T00:00:09Z' }] });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'nothing yet');
});

test('a conversation switched to is shown quietly, whatever the last one was doing: only what changes after is said', async () => {
  const env = makeDom();
  const { chat, scroller, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  const told = findAll(chat.el, 'sr-only').at(-1);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'q1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();

  // From one at rest to one that works: nothing said for it.
  chat.show({ id: 'q2', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, '');

  // From one that works to another that works, and back to the first: nothing either.
  chat.show({ id: 'q3', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, '');

  // Its turn ends and the next begins: said, as on any page.
  chat.show({ id: 'q3', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  chat.show({ id: 'q3', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'claude is working');
});

test('switching to another conversation clears what the last one said, and what it was about to say', async () => {
  const env = makeDom();
  const { chat, scroller, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  const told = findAll(chat.el, 'sr-only').at(-1);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'c1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  chat.show({ id: 'c1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, 'claude is working');

  // Said, then another conversation: the region is empty there.
  chat.show({ id: 'c2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  assert.equal(told.textContent, '');

  // About to say something (its words are put in a moment later), then a switch: it is never said.
  chat.show({ id: 'c2', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  chat.show({ id: 'c3', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, '');
});

test('a Chat no longer shown keeps nothing in its status region', async () => {
  const env = makeDom();
  const { chat, scroller, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  const told = findAll(chat.el, 'sr-only').at(-1);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'h1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  chat.show({ id: 'h1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  chat.show(null);
  await env.flush();
  await env.flush();
  assert.equal(told.textContent, '');
});

test('opening a long call at the foot shows Jump to latest at once, with no scroll or redraw after', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, findAll, find } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Run it', at: '2026-01-01T00:00:00Z' },
      { role: 'tool', tool: 'Bash', text: 'a very long command', at: '2026-01-01T00:00:01Z' },
    ],
  });
  chat.show({ id: 'jt', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 600);
  const jump = find(chat.el, 'chat-jump');
  assert.equal(jump.hidden, true);

  // The call opens onto 400px more, which pushes the foot away from a reader who stays where they are.
  findAll(threadEl, 'chat-tool')[0].onclick();
  scroller.scrollHeight = 1600;
  env.flushRaf();
  assert.equal(jump.hidden, false);
  assert.match(jump.textContent, /Jump to latest/);
});

test('closing a call that brings the foot back within reach takes Jump to latest away at once', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, findAll, find } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 1200;
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Run it', at: '2026-01-01T00:00:00Z' },
      { role: 'tool', tool: 'Bash', text: 'a very long command', at: '2026-01-01T00:00:01Z' },
      { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:05Z' },
    ],
  });
  chat.show({ id: 'jc', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const jump = find(chat.el, 'chat-jump');

  // 60px up from the foot: reading, not following, and the foot within reach.
  scroller.scrollTop = 540;
  scroller.dispatch('scroll');
  assert.equal(jump.hidden, true);

  const row = findAll(threadEl, 'chat-tool')[0];
  row.onclick();
  scroller.scrollHeight = 1400;
  env.flushRaf();
  assert.equal(jump.hidden, false, 'the open call pushed the foot 260px away');

  row.onclick();
  scroller.scrollHeight = 1200;
  env.flushRaf();
  assert.equal(jump.hidden, true, 'closed, the foot is 60px away again');
});

// ---- Batch 2: reading the thread (times and dividers, short tags, the composer's footer, the Working line, Copy, Wrap).

const local = (y, mo, d, hh, mm) => new Date(y, mo, d, hh, mm).toISOString();

test('a line goes before the first item and where the thread moves on a day or pauses past half an hour, and a redraw keeps it', async () => {
  const env = makeDom();
  const { chat, threadEl, findAll } = env;
  const entries = [
    { role: 'user', text: 'Monday question', at: local(2026, 0, 5, 9, 0) },
    { role: 'assistant', text: 'Monday answer', at: local(2026, 0, 5, 9, 10) },
    { role: 'user', text: 'After lunch', at: local(2026, 0, 5, 13, 0) },
    { role: 'assistant', text: 'Sure', at: local(2026, 0, 5, 13, 20) },
    { role: 'user', text: 'Next day', at: local(2026, 0, 6, 8, 0) },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 'd1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const days = () => findAll(threadEl, 'chat-day');
  assert.equal(days().length, 3, 'the first, after the four-hour pause, and on the next day');
  const kinds = threadEl.children.map((c) => c.className);
  assert.deepEqual(kinds, ['chat-note chat-day', 'chat-user', 'chat-reply', 'chat-note chat-day', 'chat-user', 'chat-reply', 'chat-note chat-day', 'chat-user']);
  assert.equal(days()[0].textContent, thread.dayLabel(Date.parse(entries[0].at)));
  const before = [...threadEl.children];
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'assistant', text: 'Morning', at: local(2026, 0, 6, 8, 1) }] });
  await env.flush();
  assert.equal(threadEl.children.length, before.length + 1);
  before.forEach((node, i) => assert.equal(threadEl.children[i], node, `node ${i} kept`));
});

test('each reply and bubble has its time and a Copy of its raw Markdown, said in a toast', async () => {
  const copied = [];
  const env = makeDom({}, { navigator: { clipboard: { writeText: async (t) => { copied.push(t); } } } });
  const { chat, threadEl, find, findAll } = env;
  const at = local(2026, 0, 5, 9, 7);
  env.setTranscript({
    agent: 'claude', writtenAt: 1000, partial: false,
    entries: [
      { role: 'user', text: 'Show **me**', at },
      { role: 'assistant', text: 'Here it is:\n\n- **one**\n- `two`', at },
    ],
  });
  chat.show({ id: 'c1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const feet = findAll(threadEl, 'chat-item-foot');
  assert.equal(feet.length, 2);
  for (const foot of feet) {
    const time = find(foot, 'chat-time');
    assert.equal(time.tag, 'time');
    assert.equal(time.textContent, thread.clockTime(Date.parse(at)));
    assert.equal(time.attrs.datetime, new Date(at).toISOString());
  }
  const copyReply = find(find(threadEl, 'chat-reply'), 'chat-copy-item');
  assert.equal(copyReply.attrs['aria-label'], "Copy claude's reply");
  await copyReply.onclick();
  await find(find(threadEl, 'chat-user'), 'chat-copy-item').onclick();
  assert.deepEqual(copied, ['Here it is:\n\n- **one**\n- `two`', 'Show **me**']);
  assert.deepEqual(env.toasts, ['Copied', 'Copied']);
});

test('Copy with no clipboard says the browser refused', async () => {
  const env = makeDom();
  const { chat, threadEl, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'assistant', text: 'Hi', at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'c2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  await find(threadEl, 'chat-copy-item').onclick();
  assert.deepEqual(env.toasts, ['Not copied: the browser refused']);
});

test('a held message shows a short tag, and Why? opens the whole sentence, which stays open as the bubble is drawn again', async () => {
  const env = makeDom({}, { postAnswer: { ok: true, held: true } });
  const { chat, threadEl, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: new Date().toISOString() }, { role: 'tool', tool: 'Bash', text: 'npm test', at: new Date().toISOString() }] });
  chat.show({ id: 'h1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  const field = find(chat.el, 'chat-field');
  field.value = 'And then this';
  find(chat.el, 'chat-send').onclick();
  await env.flush();
  const pendingNode = () => threadEl.children.find((c) => c.className === 'chat-user is-pending');
  const tag = find(pendingNode(), 'chat-sent');
  assert.match(tag.textContent, /^Held · goes in after this turn · Why\?$/);
  const why = find(pendingNode(), 'chat-why');
  const text = find(pendingNode(), 'chat-why-text');
  assert.equal(text.hidden, true);
  assert.equal(why.attrs['aria-expanded'], 'false');
  assert.equal(why.attrs['aria-controls'], text.attrs.id);
  why.onclick();
  assert.equal(text.hidden, false);
  assert.equal(why.attrs['aria-expanded'], 'true');
  assert.equal(text.textContent, thread.pendingLabel('held', 'claude'));
  // The console says it now waits in claude's box: the bubble is drawn anew, its Why? still open.
  const wasNode = pendingNode();
  chat.show({ id: 'h1', status: 'running', state: 'working', kind: 'task', owner: 'local', leftInBox: { id: env.posted.at(-1).body.id } });
  await env.flush();
  assert.notEqual(pendingNode(), wasNode, 'drawn anew');
  assert.match(find(pendingNode(), 'chat-sent').textContent, /^In claude's box · Why\?$/);
  const again = find(pendingNode(), 'chat-why-text');
  assert.equal(again.hidden, false, 'still open');
  assert.equal(again.textContent, thread.pendingLabel('in-box', 'claude'));
});

test('pendingTag: a short tag for each state, with the sentence behind it', () => {
  assert.deepEqual(thread.pendingTag('sending', 'claude'), { tag: 'Sending…', why: null });
  assert.deepEqual(thread.pendingTag('held', 'claude'), { tag: 'Held · goes in after this turn', why: thread.pendingLabel('held', 'claude') });
  assert.equal(thread.pendingTag('in-box', 'codex').tag, "In codex's box");
  for (const s of ['unconfirmed', 'unknown', 'maybe']) assert.equal(thread.pendingTag(s, 'claude').tag, 'Not confirmed');
  assert.equal(thread.pendingTag('refused', 'claude').tag, 'Not sent');
  assert.equal(thread.pendingTag('sent', 'claude').why, null);
});

test('the composer names the agent only where its box does not, and shows the Enter hint only while it has the focus', async () => {
  const env = makeDom({}, { narrow: false });
  const { chat, find } = env;
  chat.show({ id: 'k1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(find(chat.el, 'chat-agent').hidden, true, '`Message claude` says it');
  const hint = find(chat.el, 'chat-hint');
  const field = find(chat.el, 'chat-field');
  assert.equal(hint.textContent, '');
  field.dispatch('focus');
  assert.equal(hint.textContent, 'Enter to send · Shift+Enter for a new line');
  field.dispatch('blur');
  assert.equal(hint.textContent, '');
  // While the agent works the hint says when a message goes, focus or not.
  chat.show({ id: 'k1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  assert.equal(hint.textContent, 'Sent when claude ends this turn');

  const home = makeDom({ placeholder: () => 'Ask about your sessions, answer for you, start one…' }, { narrow: false });
  home.chat.show({ id: 'k2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await home.flush();
  const pill = home.find(home.chat.el, 'chat-agent');
  assert.equal(pill.hidden, false, 'Home\'s box does not name its agent');
  assert.equal(pill.textContent, 'claude');
});

test('the Working line says the turn\'s newest tool call, and the screen reader hears Working once', async () => {
  const env = makeDom();
  const { chat, find } = env;
  const now = Date.now();
  const at = (s) => new Date(now - 60_000 + s * 1000).toISOString();
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'assistant', text: 'Hi', at: at(0) }] });
  chat.show({ id: 'w1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'assistant', text: 'Hi', at: at(0) },
      { role: 'user', text: 'Test it', at: at(1) },
      { role: 'tool', tool: 'Read', text: 'console/chat.js', at: at(2) },
      { role: 'tool', tool: 'Bash', text: 'node --test console/chat*.test.mjs\necho done', at: at(3) },
    ],
  });
  chat.show({ id: 'w1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  const status = find(chat.el, 'chat-status');
  assert.equal(find(status, 'chat-doing').textContent, '· running node --test console/chat*.test.mjs …');
  const told = chat.el.children.at(-1);
  assert.equal(told.textContent, 'claude is working');
  told.textContent = 'said';
  env.setTranscript({
    agent: 'claude', writtenAt: 3000, partial: false,
    entries: [
      { role: 'assistant', text: 'Hi', at: at(0) },
      { role: 'user', text: 'Test it', at: at(1) },
      { role: 'tool', tool: 'Read', text: 'console/chat.js', at: at(2) },
      { role: 'tool', tool: 'Bash', text: 'node --test console/chat*.test.mjs\necho done', at: at(3) },
      { role: 'tool', tool: 'Edit', text: 'console/style.css', at: at(4) },
    ],
  });
  await env.flush();
  assert.equal(find(status, 'chat-doing').textContent, '· editing console/style.css');
  assert.equal(told.textContent, 'said', 'a new tool call is not said');
  // Writing its reply: no tool call to name.
  env.setTranscript({
    agent: 'claude', writtenAt: 4000, partial: false,
    entries: [
      { role: 'user', text: 'Test it', at: at(1) },
      { role: 'tool', tool: 'Edit', text: 'console/style.css', at: at(4) },
      { role: 'assistant', text: 'Writing…', at: at(5) },
    ],
  });
  await env.flush();
  assert.equal(find(status, 'chat-doing'), null);
});

test('Wrap turns a code block\'s long lines to wrap, and it stays wrapped as the block is drawn anew', async () => {
  const env = makeDom();
  const { chat, threadEl, find } = env;
  const answer = { agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'assistant', text: 'Look:\n\n```js\nconst wrapMe = 1;\n```', at: '2026-01-01T00:00:00Z' }] };
  env.setTranscript(answer);
  chat.show({ id: 'r1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const code = () => find(threadEl, 'chat-code');
  const wrap = find(code(), 'chat-wrap');
  assert.equal(wrap.textContent, 'Wrap');
  assert.equal(wrap.attrs['aria-pressed'], 'false');
  wrap.onclick();
  assert.equal(code().className, 'chat-code is-wrapped');
  assert.equal(wrap.attrs['aria-pressed'], 'true');
  // Another conversation, then back: drawn anew from the kept copy, still wrapped.
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [] });
  chat.show({ id: 'r2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  env.setTranscript(answer);
  chat.show({ id: 'r1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.notEqual(find(code(), 'chat-wrap'), wrap, 'a new block');
  assert.equal(code().className, 'chat-code is-wrapped');
  find(code(), 'chat-wrap').onclick();
  assert.equal(code().className, 'chat-code');
});

test('Wrap on two blocks of the same code wraps each from its own button', async () => {
  const env = makeDom();
  const { chat, threadEl, findAll } = env;
  const block = '```js\nconst same = 1;\n```';
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'assistant', text: `${block}\n\n${block}`, at: '2026-01-01T00:00:00Z' }] });
  chat.show({ id: 'r3', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const [a, b] = findAll(threadEl, 'chat-code');
  env.find(a, 'chat-wrap').onclick();
  env.find(b, 'chat-wrap').onclick();
  assert.equal(a.className, 'chat-code is-wrapped');
  assert.equal(b.className, 'chat-code is-wrapped');
  assert.equal(env.find(b, 'chat-wrap').attrs['aria-pressed'], 'true');
});

test('the box taking or losing the focus changes the hint alone, so a file chip\'s × is not drawn away under its click', async () => {
  const env = makeDom({}, { narrow: false });
  const { chat, find } = env;
  chat.show({ id: 'k3', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const chips = find(chat.el, 'chat-chips');
  const field = find(chat.el, 'chat-field');
  const before = chips.children;
  field.dispatch('focus');
  field.dispatch('blur');
  assert.equal(chips.children, before, 'the chips were not drawn again');
  assert.equal(find(chat.el, 'chat-hint').textContent, '');
});

test('a thread left open past midnight says Yesterday for what was Today, with no new read', async () => {
  const clock = { ms: new Date(2026, 0, 5, 23, 50).getTime() };
  const env = makeDom({}, { clock });
  const { chat, threadEl, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'assistant', text: 'Late', at: new Date(2026, 0, 5, 23, 40).toISOString() }] });
  chat.show({ id: 'n1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const time = thread.clockTime(new Date(2026, 0, 5, 23, 40).getTime());
  assert.equal(find(threadEl, 'chat-day').textContent, `Today · ${time}`);
  env.tick();
  assert.equal(find(threadEl, 'chat-day').textContent, `Today · ${time}`, 'the same day: nothing drawn again');
  clock.ms = new Date(2026, 0, 6, 0, 1).getTime();
  env.tick();
  assert.equal(find(threadEl, 'chat-day').textContent, `Yesterday · ${time}`);
});

// ---- Answering and files: number keys on a question, ↑ to bring a message back, Esc twice to stop, upload progress and
// Retry, and the drop target.

const askEntries = (multiSelect = false) => [
  { role: 'user', text: 'Pick a backoff', at: '2026-01-01T00:00:00Z' },
  { role: 'tool', tool: 'AskUserQuestion', at: '2026-01-01T00:00:05Z', questions: [{ question: 'Which backoff?', options: ['5 s', '2 s', 'Jitter'], ...(multiSelect && { multiSelect: true }) }] },
];
const key = (k, target, extra = {}) => ({ key: k, target, preventDefault() { this.prevented = true; }, ...extra });

test('a digit picks that option of the open question in place, as a click does, and says so', async () => {
  const env = makeDom({}, { narrow: false });
  const { chat, threadEl, find, findAll } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: askEntries() });
  chat.show({ id: 'q1', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();
  const card = find(threadEl, 'chat-ask');
  assert.equal(card.className, 'chat-ask is-open');
  assert.equal(card.attrs.tabindex, '-1');
  assert.equal(find(card, 'chat-ask-keys').textContent, '1–4 to pick');
  const rows = findAll(card, 'chat-opt');
  const e = key('2', card);
  card.onkeydown(e);
  assert.equal(e.prevented, true);
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['false', 'true', 'false', 'false']);
  assert.equal(find(threadEl, 'chat-ask'), card, 'set in place: the card is not drawn again, so the focus stays');
  await env.flush();
  assert.equal(chat.el.children.at(-1).textContent, 'Picked 2');
  // From a button in the card, too; Ctrl with a digit, and 9, pick nothing.
  card.onkeydown(key('3', rows[0]));
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['false', 'false', 'true', 'false']);
  card.onkeydown(key('1', card, { ctrlKey: true }));
  card.onkeydown(key('9', card));
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['false', 'false', 'true', 'false']);
});

test('a digit toggles a multi-select option, the own row\'s number focuses its field, and digits typed there stay text', async () => {
  const env = makeDom({}, { narrow: false, trackFocus: true });
  const { chat, threadEl, find, findAll, document } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: askEntries(true) });
  chat.show({ id: 'q2', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();
  const card = find(threadEl, 'chat-ask');
  const rows = findAll(card, 'chat-opt');
  card.onkeydown(key('1', card));
  card.onkeydown(key('3', card));
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['true', 'false', 'true', 'false']);
  card.onkeydown(key('1', card));
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['false', 'false', 'true', 'false']);
  await env.flush();
  assert.equal(chat.el.children.at(-1).textContent, 'Took off 1');
  const own = find(card, 'chat-opt-own-field');
  card.onkeydown(key('4', card));
  assert.equal(document.activeElement, own);
  const typed = key('2', own);
  card.onkeydown(typed);
  assert.equal(typed.prevented, undefined, 'a digit in the own answer\'s field is text');
  assert.deepEqual(rows.map((r) => r.attrs['aria-pressed']), ['false', 'false', 'true', 'false']);
});

test('the keys hint is not drawn on a phone', async () => {
  const env = makeDom();
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: askEntries() });
  env.chat.show({ id: 'q3', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(env.find(env.threadEl, 'chat-ask-keys'), null);
});

test('a question that opens while the conversation is shown takes the focus, unless the box is being written in', async () => {
  const work = [{ role: 'user', text: 'Pick a backoff', at: '2026-01-01T00:00:00Z' }, { role: 'tool', tool: 'Read', text: 'a.mjs', at: '2026-01-01T00:00:02Z' }];
  const env = makeDom({}, { narrow: false, trackFocus: true });
  const { chat, threadEl, find, document } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: work });
  chat.show({ id: 'q4', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  document.activeElement = null;
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: askEntries() });
  chat.show({ id: 'q4', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();
  await env.flush();
  assert.equal(document.activeElement, find(threadEl, 'chat-ask'));

  // Held back by typing, then the person puts the caret in the card's own field before the next read: it stays there.
  const early = makeDom({}, { narrow: false, trackFocus: true });
  early.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: work });
  early.chat.show({ id: 'q7', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await early.flush();
  const box = early.find(early.chat.el, 'chat-field');
  box.value = 'x';
  box.oninput();
  box.value = '';
  early.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: askEntries() });
  early.chat.show({ id: 'q7', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await early.flush();
  await early.flush();
  const card = early.find(early.threadEl, 'chat-ask');
  assert.notEqual(early.document.activeElement, card, 'typed in a moment ago: not yet');
  const own = early.find(card, 'chat-opt-own-field');
  own.focus();
  early.chat.show({ id: 'q7', status: 'running', state: 'needs-you', kind: 'task', owner: 'local', at: 1 });
  await new Promise((r) => setTimeout(r, 2100));
  early.tick();
  await early.flush();
  await early.flush();
  assert.equal(early.document.activeElement, own, 'the caret stays in the own answer\'s field');

  // One open when the conversation is first shown is not new.
  const shown = makeDom({}, { narrow: false, trackFocus: true });
  shown.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: askEntries() });
  shown.chat.show({ id: 'q5', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await shown.flush();
  await shown.flush();
  assert.notEqual(shown.document.activeElement, shown.find(shown.threadEl, 'chat-ask'));

  // Text in the box: the focus stays where the person writes.
  const writing = makeDom({}, { narrow: false, trackFocus: true });
  writing.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: work });
  writing.chat.show({ id: 'q6', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await writing.flush();
  const field = writing.find(writing.chat.el, 'chat-field');
  writing.document.activeElement = field;
  field.value = 'half a thought';
  writing.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: askEntries() });
  writing.chat.show({ id: 'q6', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await writing.flush();
  await writing.flush();
  assert.equal(writing.document.activeElement, field);
});

test('↑ in an empty box brings back the last message, the waiting one first, and sends nothing; not on a phone', async () => {
  const entries = [
    { role: 'user', text: 'First message', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
    { role: 'user', text: 'Make it back off for longer', at: '2026-01-01T00:00:10Z' },
    { role: 'assistant', text: 'Done', at: '2026-01-01T00:00:15Z' },
  ];
  const env = makeDom({}, { narrow: false });
  const { chat, find, posted } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 'u1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const field = find(chat.el, 'chat-field');
  field.value = '';
  field.selectionStart = 0;
  const e = key('ArrowUp', field);
  field.onkeydown(e);
  assert.equal(field.value, 'Make it back off for longer');
  assert.equal(e.prevented, true);
  assert.equal(posted.length, 0, 'nothing is sent');
  // A box with text, or the caret past its start, keeps ↑ for moving the caret.
  field.selectionStart = 5;
  const moved = key('ArrowUp', field);
  field.onkeydown(moved);
  assert.equal(moved.prevented, undefined);

  // A message sent from here that the record does not hold yet comes back first.
  field.value = 'Then open the pull request';
  field.onkeydown(key('Enter', field));
  await env.flush();
  assert.equal(field.value, '');
  field.selectionStart = 0;
  field.onkeydown(key('ArrowUp', field));
  assert.equal(field.value, 'Then open the pull request');
  assert.equal(posted.filter((p) => p.url.endsWith('/send')).length, 1);

  const phone = makeDom();
  phone.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  phone.chat.show({ id: 'u2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await phone.flush();
  const box = phone.find(phone.chat.el, 'chat-field');
  box.selectionStart = 0;
  box.onkeydown(key('ArrowUp', box));
  assert.equal(box.value, '');
});

test('Esc stops the turn only with a second press within 2 s, says so first, and does nothing while the agent is not working', async () => {
  const clock = { ms: Date.parse('2026-01-01T00:01:00Z') };
  const env = makeDom({}, { narrow: false, clock });
  const { chat, find, posted } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  chat.show({ id: 'e1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  const field = find(chat.el, 'chat-field');
  const hint = find(chat.el, 'chat-hint');
  assert.equal(find(chat.el, 'chat-stop').attrs.title, 'Stop the agent\'s turn (Esc twice here, or Esc in its terminal)');
  const interrupts = () => posted.filter((p) => p.url.endsWith('/interrupt')).length;
  field.onkeydown(key('Escape', field));
  assert.equal(hint.textContent, 'Press Esc again to stop claude');
  assert.equal(interrupts(), 0, 'one Esc stops nothing');
  field.onkeydown(key('Escape', field, { repeat: true }));
  assert.equal(interrupts(), 0, 'a held Esc\'s repeats are not a second press');
  await env.flush();
  assert.equal(chat.el.children.at(-1).textContent, 'Press Esc again to stop claude');
  // Past the 2 s: the hint goes back, and the next Esc is a first one again.
  clock.ms += 2100;
  await env.flush();
  assert.equal(hint.textContent, 'Sent when claude ends this turn');
  field.onkeydown(key('Escape', field));
  assert.equal(interrupts(), 0);
  clock.ms += 500;
  field.onkeydown(key('Escape', field));
  await env.flush();
  assert.equal(interrupts(), 1);

  const idle = makeDom({}, { narrow: false });
  idle.chat.show({ id: 'e2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await idle.flush();
  const box = idle.find(idle.chat.el, 'chat-field');
  const esc = key('Escape', box);
  box.onkeydown(esc);
  box.onkeydown(key('Escape', box));
  assert.equal(esc.prevented, undefined);
  assert.equal(idle.posted.length, 0);
  assert.equal(idle.find(idle.chat.el, 'chat-hint').textContent, '');
});

test('an upload shows its percent and bar, a failed one stays with Retry, and Send leaves it out and says so', async () => {
  const env = makeDom({}, { narrow: false });
  const { chat, find, findAll, posted, toasts, xhrs } = env;
  chat.show({ id: 'f1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const composer = find(chat.el, 'chat-composer');
  const field = find(chat.el, 'chat-field');
  const file = { name: 'build.log', size: 1000, type: 'text/plain' };
  composer.ondrop({ dataTransfer: { types: ['Files'], files: [file] }, preventDefault() {} });
  assert.equal(xhrs.length, 1);
  assert.equal(xhrs[0].method, 'POST');
  assert.equal(xhrs[0].url, '/api/sessions/f1/upload?name=build.log&pane=none');
  assert.deepEqual(xhrs[0].headers, { 'x-woodshed': '1', 'content-type': 'application/octet-stream' });
  assert.equal(xhrs[0].body, file);
  const chip = () => find(chat.el, 'chat-chip');
  assert.equal(find(chip(), 'chat-chip-name').textContent, 'build.log');
  assert.equal(find(chip(), 'chat-chip-state').textContent, '0%');
  xhrs[0].progress(420, 1000);
  assert.equal(find(chip(), 'chat-chip-name').textContent, 'build.log', 'only the name is cut short');
  assert.equal(find(chip(), 'chat-chip-state').textContent, '42%');
  assert.equal(find(chip(), 'chat-chip-bar').style.width, '42%');
  // Send waits for it.
  field.value = 'Here it is';
  field.onkeydown(key('Enter', field));
  assert.equal(posted.length, 0);
  assert.match(toasts.at(-1), /still uploading/);

  xhrs[0].respond(507, { error: 'the session\'s disk is full' });
  await env.flush();
  await env.flush();
  assert.equal(chip().className, 'chat-chip is-failed');
  assert.equal(chip().attrs.title, 'Not added: the session\'s disk is full');
  assert.equal(find(chip(), 'chat-chip-state').textContent, '· not added');
  assert.equal(find(chip(), 'chat-chip-bar'), null);
  assert.equal(chat.el.children.at(-1).textContent, 'build.log not added: the session\'s disk is full. Retry is on its chip');

  // Retry sends the same file again, once for a double-click, and it goes up this time.
  const retry = find(chip(), 'chat-chip-retry');
  retry.onclick();
  retry.onclick();
  assert.equal(xhrs.length, 2);
  assert.equal(xhrs[1].body, file);
  assert.equal(chip().className, 'chat-chip is-busy');
  xhrs[1].respond(200, { path: '/tmp/uploads/build.log' });
  await env.flush();
  assert.equal(chip().className, 'chat-chip');
  assert.equal(find(chip(), 'chat-chip-retry'), null);
  assert.equal(find(chip(), 'chat-chip-state'), null);

  // A second file fails: Send goes with the one that went up, leaves the failed one out, and says so.
  composer.ondrop({ dataTransfer: { types: ['Files'], files: [{ name: 'shot.png', size: 10, type: 'image/png' }] }, preventDefault() {} });
  xhrs[2].respond(500, {});
  await env.flush();
  assert.equal(findAll(chat.el, 'chat-chip').length, 2);
  field.onkeydown(key('Enter', field));
  await env.flush();
  const sent = posted.find((p) => p.url.endsWith('/send'));
  assert.equal(sent.body.text, 'Here it is\n/tmp/uploads/build.log');
  assert.equal(toasts.at(-1), 'Left out of the message: shot.png, which did not upload');
  // It stays in the box with Retry, for the next message; the one that went up has gone with this one.
  assert.deepEqual(findAll(chat.el, 'chat-chip').map((c) => find(c, 'chat-chip-name').textContent), ['shot.png']);
  assert.ok(find(chip(), 'chat-chip-retry'));
});

test('a drag with files over the composer shows the drop target, gone on leaving it, on drop and on dragend; a text drag shows nothing', async () => {
  const env = makeDom({}, { narrow: false });
  const { chat, find } = env;
  chat.show({ id: 'd1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const composer = find(chat.el, 'chat-composer');
  const label = find(chat.el, 'chat-drop');
  const field = find(chat.el, 'chat-field');
  const files = { types: ['Files'], files: [] };
  const drag = (type, dataTransfer, extra = {}) => {
    const e = { dataTransfer, preventDefault() { this.prevented = true; }, ...extra };
    composer[`on${type}`](e);
    return e;
  };
  assert.equal(label.hidden, true);
  assert.equal(label.textContent, 'Drop to attach');
  const text = drag('dragenter', { types: ['text/plain', 'text/uri-list'] });
  drag('dragover', { types: ['text/plain', 'text/uri-list'] });
  assert.equal(label.hidden, true, 'text or a link: nothing');
  assert.equal(text.prevented, undefined);
  assert.equal(drag('dragenter', files).prevented, true);
  assert.equal(label.hidden, false);
  drag('dragleave', files, { relatedTarget: field });
  assert.equal(label.hidden, false, 'onto a child of the composer: still over it');
  drag('dragleave', files, { relatedTarget: null });
  assert.equal(label.hidden, true);
  drag('dragover', files);
  env.fireDoc('dragend');
  assert.equal(label.hidden, true);
  drag('dragover', files);
  drag('drop', files);
  assert.equal(label.hidden, true);
  // Safari's dragleave has no relatedTarget: into a child (its enter first, then the composer's leave) it stays; out of
  // the child and the composer, it goes.
  drag('dragenter', files);
  drag('dragenter', files, { target: field });
  drag('dragleave', files, { relatedTarget: null });
  assert.equal(label.hidden, false, 'still over a child of the composer');
  drag('dragleave', files, { relatedTarget: null });
  assert.equal(label.hidden, true);
});

test('on a phone a line under the composer says a message waits for the turn, only while the agent works; the desktop keeps its hint', async () => {
  const env = makeDom();
  const { chat, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  chat.show({ id: 'q1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  const queued = find(chat.el, 'chat-queued');
  assert.equal(queued.hidden, true, 'no room taken while the agent is not working');
  assert.equal(queued.textContent, '');
  chat.show({ id: 'q1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(queued.hidden, false);
  assert.equal(queued.textContent, 'Waits for claude\'s turn to end');
  assert.equal(find(chat.el, 'chat-hint').textContent, '', 'the hint line stays empty on a phone');
  // Under the composer, in the foot.
  const foot = find(chat.el, 'chat-foot-col');
  assert.equal(foot.children.at(-1), queued);
  assert.equal(foot.children.at(-2), find(chat.el, 'chat-composer'));
  chat.show({ id: 'q1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(queued.hidden, true, 'gone with the turn');

  const desk = makeDom({}, { narrow: false });
  desk.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  desk.chat.show({ id: 'q2', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await desk.flush();
  assert.equal(desk.find(desk.chat.el, 'chat-queued').hidden, true);
  assert.equal(desk.find(desk.chat.el, 'chat-hint').textContent, 'Sent when claude ends this turn');
});

const approvalPrompt = (k, detail = ['npm run migrate']) => ({ prompt: { kind: 'approval', agent: 'claude', key: k.repeat(64), complete: true, what: 'Bash command', title: 'Do you want to proceed?', detail, approve: 'Yes', deny: 'No' } });

test('on a phone an approval\'s details fold away for that prompt alone, keeping Needs you, Approve and Deny', async () => {
  const env = makeDom({}, { trackFocus: true });
  const { chat, find, posted } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  env.setPrompt(approvalPrompt('a'));
  const needs = { id: 'f1', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' };
  chat.show(needs);
  await env.flush();
  await env.flush();
  const status = find(chat.el, 'chat-status');
  assert.equal(status.className, 'chat-status is-needs');
  let fold = find(status, 'chat-fold');
  let pre = find(status, 'chat-approval');
  assert.equal(fold.textContent, 'Hide details');
  assert.equal(fold.attrs['aria-expanded'], 'true');
  assert.equal(fold.attrs['aria-controls'], pre.attrs.id);
  assert.equal(pre.hidden, false);

  fold.onclick();
  fold = find(status, 'chat-fold');
  pre = find(status, 'chat-approval');
  assert.equal(fold.textContent, 'Show details');
  assert.equal(fold.attrs['aria-expanded'], 'false');
  assert.equal(pre.hidden, true, 'what it asks is folded away');
  assert.match(find(status, 'chat-needs-text').textContent, /^Needs you · claude asks: Bash command/);
  assert.deepEqual(find(status, 'chat-needs-actions').children.map((b) => b.textContent), ['TUI tab', 'Deny', 'Approve']);

  // Drawn again (a poll, the clock): it stays folded, and the focus that was on the fold stays on it.
  env.document.activeElement = fold;
  chat.show(needs);
  await env.flush();
  await env.flush();
  assert.equal(find(status, 'chat-approval').hidden, true);
  assert.equal(env.document.activeElement, find(status, 'chat-fold'));

  // Another prompt, by its key: open again.
  env.setPrompt(approvalPrompt('c'));
  chat.show({ ...needs, state: 'working' });
  await env.flush();
  chat.show(needs);
  await env.flush();
  await env.flush();
  assert.equal(find(status, 'chat-approval').hidden, false, 'a new prompt opens unfolded');
  find(status, 'chat-fold').onclick();
  assert.equal(find(status, 'chat-approval').hidden, true);

  // Answered from the folded sheet: Deny still sends this prompt's key, and the focus goes to the box.
  env.document.activeElement = find(status, 'chat-needs-actions').children[1];
  await find(status, 'chat-needs-actions').children[1].onclick();
  await env.flush();
  const answer = posted.find((p) => p.url.endsWith('/answer'));
  assert.deepEqual({ ...answer.body }, { kind: 'approval', decision: 'deny', key: 'c'.repeat(64) });
  assert.equal(env.document.activeElement, find(chat.el, 'chat-field'));
  assert.equal(chat.el.children.at(-1).textContent, 'Denied');

  // The same prompt asked again (the same key): it opens unfolded, since the fold went with its answer.
  chat.show({ ...needs, state: 'working' });
  await env.flush();
  chat.show(needs);
  await env.flush();
  await env.flush();
  assert.equal(find(status, 'chat-fold').textContent, 'Hide details');
  assert.equal(find(status, 'chat-approval').hidden, false);
});

test('on a desktop, or with nothing to show, an approval has no fold', async () => {
  const desk = makeDom({}, { narrow: false });
  desk.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  desk.setPrompt(approvalPrompt('a'));
  desk.chat.show({ id: 'f2', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await desk.flush();
  await desk.flush();
  assert.equal(desk.find(desk.chat.el, 'chat-fold'), null);
  assert.equal(desk.find(desk.chat.el, 'chat-approval').hidden, false);

  const bare = makeDom();
  bare.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  bare.setPrompt({ prompt: { ...approvalPrompt('b').prompt, what: null, detail: [] } });
  bare.chat.show({ id: 'f3', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await bare.flush();
  await bare.flush();
  assert.equal(bare.find(bare.chat.el, 'chat-approval'), null);
  assert.equal(bare.find(bare.chat.el, 'chat-fold'), null, 'nothing to fold');
});

test('a fold stays through a state that flickers off needs-you and back on the same prompt', async () => {
  const env = makeDom();
  const { chat, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  env.setPrompt(approvalPrompt('a'));
  const needs = { id: 'f4', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' };
  chat.show(needs);
  await env.flush();
  await env.flush();
  const status = find(chat.el, 'chat-status');
  find(status, 'chat-fold').onclick();
  assert.equal(find(status, 'chat-approval').hidden, true);
  // One poll says working (a hook's word), the next needs-you again, the pane still showing the same prompt.
  chat.show({ ...needs, state: 'working' });
  await env.flush();
  chat.show(needs);
  await env.flush();
  await env.flush();
  assert.equal(find(status, 'chat-fold').textContent, 'Show details');
  assert.equal(find(status, 'chat-approval').hidden, true, 'still folded');
});

test('widening past a phone takes the fold and the queued line away at once, and narrowing brings them back', async () => {
  const listeners = [];
  const media = { matches: true, addEventListener(type, fn) { if (type === 'change') listeners.push(fn); } };
  const env = makeDom({}, { media });
  const { chat, find } = env;
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: [{ role: 'user', text: 'Go', at: '2026-01-01T00:00:50Z' }] });
  env.setPrompt(approvalPrompt('a'));
  const needs = { id: 'f5', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' };
  chat.show(needs);
  await env.flush();
  await env.flush();
  const status = find(chat.el, 'chat-status');
  find(status, 'chat-fold').onclick();
  assert.equal(find(status, 'chat-approval').hidden, true);
  media.matches = false;
  for (const fn of listeners) fn({ matches: false });
  assert.equal(find(status, 'chat-fold'), null, 'no fold on a desktop');
  assert.equal(find(status, 'chat-approval').hidden, false, 'the command shown');
  media.matches = true;
  for (const fn of listeners) fn({ matches: true });
  assert.equal(find(status, 'chat-fold').textContent, 'Show details', 'the phone\'s fold, as it was left');

  chat.show({ ...needs, state: 'working' });
  await env.flush();
  const queued = find(chat.el, 'chat-queued');
  assert.equal(queued.hidden, false);
  media.matches = false;
  for (const fn of listeners) fn({ matches: false });
  assert.equal(queued.hidden, true);
  assert.equal(find(chat.el, 'chat-hint').textContent, 'Sent when claude ends this turn');
});

test('an opened log, an opened call and a question\'s picks stay on their items when old entries drop off the front of the read', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, find, findAll } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 3000;
  const t = (s) => `2026-12-28T09:12:${String(s).padStart(2, '0')}.000Z`;
  const ask = (s, questions, answered) => ({ role: 'tool', tool: 'AskUserQuestion', at: t(s), questions, ...(answered && { answered: true }) });
  const entries = [
    { role: 'user', text: 'One', at: t(0) },
    { role: 'tool', tool: 'Bash', text: 'ls', at: t(1) },
    { role: 'tool', tool: 'Read', text: 'a.js', at: t(2) },
    { role: 'assistant', text: 'Done one.', at: t(3) },
    { role: 'user', text: 'Two', at: t(4) },
    { role: 'tool', tool: 'Bash', text: 'npm test', at: t(5) },
    { role: 'tool', tool: 'Read', text: 'b.js', at: t(6) },
    { role: 'assistant', text: 'Done two.', at: t(7) },
    { role: 'user', text: 'Three', at: t(8) },
    { role: 'tool', tool: 'Bash', text: 'git status', at: t(9) },
    { role: 'tool', tool: 'Edit', text: 'c.js', at: t(10) },
    { role: 'assistant', text: 'Done three.', at: t(11) },
    ask(12, [{ question: 'Earlier?', options: ['Yes', 'No'] }], true),
    { role: 'user', text: 'Four', at: t(13) },
    { role: 'tool', tool: 'Grep', text: 'TODO', at: t(14) },
    ask(15, [{ question: 'Tabs or spaces?', options: ['Tabs', 'Spaces'] }, { question: 'Which file?', options: ['a.js', 'b.js'] }]),
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 'k1', status: 'running', state: 'needs-you', kind: 'task', owner: 'local' });
  await env.flush();

  const logs = () => findAll(threadEl, 'chat-work');
  const logOf = (text) => logs().find((l) => l.textContent.includes(text));
  const openLogs = () => logs().filter((l) => l.open).map((l) => findAll(l, 'chat-tool-text').map((x) => x.textContent).join(','));
  const openCalls = () => findAll(threadEl, 'chat-tool').filter((r) => r.className.includes('is-open')).map((r) => find(r, 'chat-tool-text').textContent);
  const card = () => findAll(threadEl, 'chat-ask').find((c) => c.className.includes('is-open'));
  const pressed = () => findAll(card(), 'chat-opt').map((r) => r.attrs['aria-pressed']);
  const ownFields = () => findAll(card(), 'chat-opt-own-field');

  // The person opens the second log, opens the first call of the third, picks Spaces and types a file of their own.
  const second = logOf('b.js');
  second.children[0].onclick();
  assert.equal(openLogs().length, 0, 'the click is kept for the next draw');
  findAll(logOf('c.js'), 'chat-tool')[1].onclick();
  findAll(card(), 'chat-opt')[1].onclick();
  const own = ownFields()[1];
  own.value = 'd.js';
  own.oninput({ target: own });

  // The record moved on past the read's limit: the next read starts four entries later, and says it is partial.
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: true, entries: entries.slice(4) });
  await env.flush();
  assert.match(find(threadEl, 'chat-note').textContent, /Older messages are left out/);
  assert.deepEqual(openLogs(), ['npm test,b.js'], 'the log opened is still the one open, and no other');
  assert.deepEqual(openCalls(), ['c.js'], 'the call opened is still the one open');
  assert.equal(findAll(threadEl, 'chat-ask').length, 2);
  assert.deepEqual(pressed(), ['false', 'true', 'false', 'false', 'false', 'true'], 'Spaces, and the own answer of the second question');
  assert.deepEqual(ownFields().map((f) => f.value), ['', 'd.js']);

  // And again, one more off the front, with the log closed: it stays closed.
  logOf('b.js').children[0].onclick();
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: true, entries: entries.slice(5) });
  await env.flush();
  assert.deepEqual(openLogs(), []);
  assert.deepEqual(openCalls(), ['c.js']);
  assert.deepEqual(ownFields().map((f) => f.value), ['', 'd.js']);
});

// ---- Load earlier messages: a long record's newest 300 entries, and the ones before them read back on a click.

// A record of n entries, each with its id (a line's byte position, as session/sessionTranscript.mjs gives them), the
// person's and the agent's in turn, a second apart.
function longRecord(n) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', text: `${i % 2 ? 'Reply' : 'Message'} ${i}`, id: String(i * 100),
    at: new Date(Date.UTC(2026, 11, 28, 9, 0, i)).toISOString(),
  }));
}
// What statusd answers a read back from `before`: up to 300 entries of `all` before it.
const backFrom = (all) => (url) => {
  const before = new URL(url, 'http://x').searchParams.get('before');
  const at = all.findIndex((e) => e.id === before);
  const from = Math.max(0, at - 300);
  return { agent: 'claude', entries: all.slice(from, at), partial: from > 0, writtenAt: 1000, earlier: true };
};
const earlierButton = (env) => env.findAll(env.threadEl, 'btn-plain').find((b) => /earlier/i.test(b.textContent)) ?? null;
// Each item drawn 100px tall, so the thread's height follows what it holds.
function tallThread(env) {
  Object.defineProperty(env.scroller, 'scrollHeight', { configurable: true, get: () => env.threadEl.children.length * 100 });
}
const userTexts = (env) => env.findAll(env.threadEl, 'chat-bubble').map((b) => b.textContent);

test('Load earlier messages shows while the newest read left older ones out, and reads them back before the thread\'s first, keeping the reader\'s place', async () => {
  const env = makeDom();
  const { chat, scroller, threadEl, find, findAll } = env;
  scroller.clientHeight = 600;
  tallThread(env);
  const all = longRecord(800);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: all.slice(-300) });
  env.setEarlier(backFrom(all));
  chat.show({ id: 'e1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.match(find(threadEl, 'chat-note').textContent, /^Older messages are left out/);
  const button = earlierButton(env);
  assert.ok(button, 'the button shows');
  assert.equal(button.textContent, 'Load earlier messages');
  assert.equal(userTexts(env)[0], 'Message 500');

  // The reader goes to the top, where the button is, and clicks it.
  scroller.scrollTop = 0;
  scroller.dispatch('scroll');
  const placeBefore = scroller.scrollHeight - scroller.scrollTop;
  // Where the first message shown is on screen: its top, from the scroller's.
  const onScreen = (text) => threadEl.children.findIndex((c) => c.className === 'chat-user' && find(c, 'chat-bubble').textContent === text) * 100 - scroller.scrollTop;
  const was = onScreen('Message 500');
  button.onclick();
  assert.equal(earlierButton(env).textContent, 'Loading earlier messages…');
  await env.flush();
  assert.ok(env.reads.some((u) => u.endsWith('/transcript?before=50000&limit=300')), env.reads.join(' '));
  assert.equal(userTexts(env)[0], 'Message 200', 'the 300 before it, put before it');
  assert.equal(userTexts(env).length, 300);
  assert.equal(scroller.scrollHeight - scroller.scrollTop, placeBefore, 'what was on screen stays as far from the foot');
  assert.ok(scroller.scrollTop > 0, 'the reader is not at the top of what was loaded');
  assert.equal(onScreen('Message 500'), was, 'the message that was first shown has not moved on screen');
  // Said once its moment comes (speak), and a poll meanwhile keeps all of it.
  await env.flush();
  const told = findAll(chat.el, 'sr-only').at(-1);
  assert.equal(told.textContent, 'Loaded 300 earlier messages');
  assert.equal(userTexts(env)[0], 'Message 200');
  assert.ok(earlierButton(env), 'still more before them');

  // Again: the last 200, and the button goes at the record's start, the note with it.
  scroller.scrollTop = 0;
  scroller.dispatch('scroll');
  const placeAgain = scroller.scrollHeight - scroller.scrollTop;
  earlierButton(env).onclick();
  await env.flush();
  assert.ok(env.reads.some((u) => u.includes('before=20000&')));
  assert.equal(userTexts(env)[0], 'Message 0');
  assert.equal(userTexts(env).length, 400);
  assert.equal(scroller.scrollHeight - scroller.scrollTop, placeAgain);
  await env.flush();
  assert.equal(told.textContent, 'Loaded 200 earlier messages');
  assert.equal(earlierButton(env), null);
  assert.equal(findAll(threadEl, 'chat-note').some((n) => /Older messages/.test(n.textContent)), false);
});

test('a poll while earlier messages are loaded keeps them, joined by id, and a switch to another conversation drops them', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  tallThread(env);
  let all = longRecord(700);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: all.slice(-300) });
  env.setEarlier((url) => backFrom(all)(url));
  chat.show({ id: 'p1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  earlierButton(env).onclick();
  await env.flush();
  assert.equal(userTexts(env)[0], 'Message 100');

  // The agent writes 20 more: the newest read moves on by 20, its first 20 dropping off its front.
  all = longRecord(720);
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: true, entries: all.slice(-300) });
  chat.show({ id: 'p1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  const texts = userTexts(env);
  assert.equal(texts[0], 'Message 100', 'what was loaded stays');
  assert.equal(texts.at(-1), 'Message 718', 'the new ones come after');
  assert.equal(texts.length, 310, 'and none between them is lost');
  assert.ok(earlierButton(env), 'more before still');

  // Another conversation, and back: the kept copy is the newest read alone.
  env.setTranscript({ agent: 'claude', writtenAt: 5, partial: false, entries: [{ role: 'user', text: 'Other', at: null, id: '0' }] });
  chat.show({ id: 'p2', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.deepEqual(userTexts(env), ['Other']);
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: true, entries: all.slice(-300) });
  chat.show({ id: 'p1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(userTexts(env)[0], 'Message 420', 'what was loaded was dropped');
  assert.equal(userTexts(env).length, 150);

  // A record that starts again (a new conversation in the same session) drops it too: its read holds it whole.
  earlierButton(env).onclick();
  await env.flush();
  assert.equal(userTexts(env)[0], 'Message 120');
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: false, entries: [{ role: 'user', text: 'Fresh start', at: null, id: '0' }] });
  chat.show({ id: 'p1', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.deepEqual(userTexts(env), ['Fresh start']);
});

test('an old image, a stopped session and a short conversation show no Load earlier messages', async () => {
  // An image from before ids: its entries have none, and its statusd would ignore `before`.
  const old = makeDom();
  old.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: longRecord(300).map(({ id, ...e }) => e) });
  old.chat.show({ id: 'o1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await old.flush();
  assert.match(old.find(old.threadEl, 'chat-note').textContent, /^Older messages are left out: this shows the newest of a long conversation\.$/);
  assert.equal(earlierButton(old), null);

  // One with ids whose statusd answers a read back with the newest entries, without `earlier`: the button goes.
  const mixed = makeDom();
  mixed.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: longRecord(600).slice(-300) });
  mixed.setEarlier(() => ({ agent: 'claude', writtenAt: 1000, partial: true, entries: longRecord(600).slice(-300) }));
  mixed.chat.show({ id: 'm1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await mixed.flush();
  earlierButton(mixed).onclick();
  await mixed.flush();
  assert.equal(earlierButton(mixed), null);
  assert.equal(mixed.findAll(mixed.threadEl, 'chat-bubble').length, 150, 'nothing joined');
  assert.match(mixed.find(mixed.threadEl, 'chat-note').textContent, /^Older messages are left out/);

  // A stopped session's kept copy: the note says nothing earlier was kept.
  const stopped = makeDom();
  stopped.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, saved: true, savedAt: '2026-12-28T10:00:00.000Z', entries: longRecord(600).slice(-300) });
  stopped.chat.show({ id: 's1', status: 'stopped', state: 'done', kind: 'task', owner: 'local', conversationSavedAt: '2026-12-28T10:00:00.000Z' });
  await stopped.flush();
  assert.equal(stopped.find(stopped.threadEl, 'chat-note').textContent,
    'Older messages are left out: this shows the newest of a long conversation. Earlier messages were not kept.');
  assert.equal(earlierButton(stopped), null);

  // A short conversation: no note, no button.
  const short = makeDom();
  short.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries: longRecord(6) });
  short.chat.show({ id: 'h1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await short.flush();
  assert.equal(short.findAll(short.threadEl, 'chat-note').some((n) => /Older/.test(n.textContent)), false);
  assert.equal(earlierButton(short), null);
});

test('a read back that fails says why and keeps the button to try again', async () => {
  const env = makeDom();
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: longRecord(400).slice(-300) });
  env.setEarlier(() => { throw new Error('the session did not answer: try again in a moment'); });
  env.chat.show({ id: 'f1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  earlierButton(env).onclick();
  await env.flush();
  assert.equal(env.find(env.threadEl, 'chat-earlier-error').textContent, 'Not loaded: the session did not answer: try again in a moment.');
  assert.equal(earlierButton(env).textContent, 'Load earlier messages');
  env.setEarlier(backFrom(longRecord(400)));
  earlierButton(env).onclick();
  await env.flush();
  assert.equal(env.find(env.threadEl, 'chat-earlier-error'), null);
  assert.equal(env.findAll(env.threadEl, 'chat-bubble')[0].textContent, 'Message 0');
});

test('loading earlier messages marks nothing new below, and a read back that finds nothing yet says so and takes the button away', async () => {
  const env = makeDom();
  const { chat, scroller, find } = env;
  scroller.clientHeight = 600;
  tallThread(env);
  const all = longRecord(700);
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: true, entries: all.slice(-300) });
  env.setEarlier(backFrom(all));
  chat.show({ id: 'u1', status: 'running', state: 'done', kind: 'task', owner: 'local' });
  await env.flush();
  scroller.scrollTop = 0;
  scroller.dispatch('scroll');
  const jumpWords = () => find(chat.el, 'chat-jump')?.textContent ?? '';
  earlierButton(env).onclick();
  assert.doesNotMatch(jumpWords(), /New messages below/, 'the button turning to Loading is not new below');
  await env.flush();
  assert.doesNotMatch(jumpWords(), /New messages below/, 'nor what was put above');

  // A stretch of the record that holds no entry, as far as one read goes back, with more before it.
  env.setEarlier(() => ({ agent: 'claude', entries: [], partial: true, writtenAt: 1000, earlier: true }));
  earlierButton(env).onclick();
  await env.flush();
  await env.flush();
  assert.equal(earlierButton(env), null);
  assert.match(find(env.threadEl, 'chat-note').textContent, /^Older messages are left out/);
  assert.equal(env.findAll(chat.el, 'sr-only').at(-1).textContent, 'No earlier messages could be read');
});
