// The Chat tab's scroll following and incremental thread updates (public/chat.js), run in a small DOM that models
// scroller geometry, ResizeObserver, scroll events and font loading.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import thread from './public/chatThread.cjs';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./public/chat.js', import.meta.url), 'utf8');

const asChild = (c) => (c && typeof c === 'object' ? c : { textContent: String(c) });

function makeDom() {
  const observers = [];
  const clock = { now: 1_000_000 };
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
      addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
      dispatch(type, extra) { for (const fn of listeners.get(type) ?? []) fn({ target: this, ...extra }); },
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
      focus() {},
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
  const posted = [];
  const timeouts = [];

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
    shell: { toast() {} },
    fitField() {},
    getJson: async (url) => (url.includes('/prompt') ? promptAnswer : nextAnswer),
    postJson: async (url, body) => { posted.push({ url, body }); return { ok: true }; },
  };

  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = { Woodshed: W, WoodshedChatThread: thread, matchMedia: () => ({ matches: true }), sessionStorage: storage };
  const document = {
    hidden: false,
    activeElement: null,
    addEventListener(type, fn) { (docListeners.get(type) ?? docListeners.set(type, []).get(type)).push(fn); },
    fonts: {
      ready: fontsReady,
      addEventListener(type, fn) { (fontListeners.get(type) ?? fontListeners.set(type, []).get(type)).push(fn); },
    },
  };

  const context = {
    window, document, navigator: {}, console, ResizeObserver, AbortSignal,
    Date: { now: () => clock.now },
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    setTimeout: (fn) => { timeouts.push(fn); return timeouts.length; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
  };
  vm.runInNewContext(source, context);
  const chat = W.createChat({ openTerminal() {}, openDiff() {} });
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
    chat, scroller, threadEl, posted, find, findAll, clock,
    setTranscript(a) { nextAnswer = a; },
    setPrompt(p) { promptAnswer = p; },
    flush, triggerResize, flushRaf, resolveFonts,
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

test('a flick down to the foot whose bounce iOS ends short of a grown thread keeps following', async () => {
  const env = makeDom();
  const { chat, scroller } = env;
  scroller.clientHeight = 600;
  scroller.scrollHeight = 2000;
  const entries = [
    { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
    { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
  ];
  env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
  chat.show({ id: 's11', status: 'running', state: 'working', kind: 'task', owner: 'local' });
  await env.flush();
  assert.equal(scroller.scrollTop, 1400);

  // The reader reads up the thread with a finger, which stops following.
  const finger = (y) => ({ touches: [{ clientY: y }] });
  scroller.dispatch('touchstart', finger(300));
  scroller.dispatch('touchmove', finger(500));
  scroller.scrollTop = 1000;
  scroller.dispatch('scroll');
  scroller.dispatch('touchend', { touches: [] });
  assert.equal(scroller.scrollTop, 1000);

  // Then flicks down: the finger moves up the screen and lets go, and the momentum reaches the foot.
  scroller.dispatch('touchstart', finger(500));
  scroller.dispatch('touchmove', finger(300));
  scroller.scrollTop = 1200;
  scroller.dispatch('scroll');
  scroller.dispatch('touchend', { touches: [] });
  scroller.scrollTop = 1400;
  scroller.dispatch('scroll');

  // The agent adds a line during the bounce: the page pins to the new foot, which iOS ignores, ending the bounce at
  // the old foot, 100px short of the new one.
  scroller.scrollHeight = 2100;
  env.setTranscript({ agent: 'claude', writtenAt: 2000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:10Z' }] });
  await env.flush();
  assert.equal(scroller.scrollTop, 1500);
  scroller._scrollTop = 1400;
  scroller.dispatch('scroll');
  // Still following: back at the foot at once, and through the next line.
  assert.equal(scroller.scrollTop, 1500);
  scroller.scrollHeight = 2200;
  env.setTranscript({ agent: 'claude', writtenAt: 3000, partial: false, entries: [...entries, { role: 'assistant', text: 'More', at: '2026-01-01T00:00:10Z' }, { role: 'assistant', text: 'Again', at: '2026-01-01T00:00:15Z' }] });
  await env.flush();
  assert.equal(scroller.scrollTop, 1600);

  // A finger dragging up from there is the reader's, and stops following again.
  scroller.dispatch('touchstart', finger(300));
  scroller.dispatch('touchmove', finger(320));
  scroller.scrollTop = 1580;
  scroller.dispatch('scroll');
  scroller.dispatch('touchend', { touches: [] });
  scroller.scrollHeight = 2300;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 1580);
});

test('an upward move long after a move to the foot, or after a press or focus in the thread, is the reader\'s', async () => {
  for (const after of ['time', 'pointerdown', 'focusin']) {
    const env = makeDom();
    const { chat, scroller } = env;
    scroller.clientHeight = 600;
    scroller.scrollHeight = 2000;
    const entries = [
      { role: 'user', text: 'Hi', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Reply', at: '2026-01-01T00:00:05Z' },
    ];
    env.setTranscript({ agent: 'claude', writtenAt: 1000, partial: false, entries });
    chat.show({ id: `s12${after}`, status: 'running', state: 'working', kind: 'task', owner: 'local' });
    await env.flush();
    assert.equal(scroller.scrollTop, 1400);

    // Wheeled down to the foot.
    scroller.dispatch('wheel', { deltaY: 100 });
    scroller.dispatch('scroll');
    // Then find in page, a selection or Tab moves the thread up, with no wheel, finger or key.
    if (after === 'time') env.clock.now += 3500;
    else scroller.dispatch(after);
    scroller.scrollTop = 1100;
    scroller.dispatch('scroll');
    assert.equal(scroller.scrollTop, 1100, after);
    scroller.scrollHeight = 2100;
    env.triggerResize();
    assert.equal(scroller.scrollTop, 1100, after);
  }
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
  const firstNode = threadEl.children[0];
  const secondNode = threadEl.children[1];

  env.setTranscript({
    agent: 'claude', writtenAt: 2000, partial: false,
    entries: [
      { role: 'user', text: 'Question 1', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Answer 1', at: '2026-01-01T00:00:05Z' },
      { role: 'tool', tool: 'Bash', text: 'npm test', at: '2026-01-01T00:00:08Z' },
    ],
  });
  await env.flush();
  assert.equal(threadEl.children.length, 3);
  assert.equal(threadEl.children[0], firstNode);
  assert.equal(threadEl.children[1], secondNode);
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
  const details = threadEl.children[0];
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
  const details = threadEl.children[0];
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
    WoodshedLogins: require('./public/logins.cjs'),
    WoodshedAgents: require('../shared/agents.cjs'),
    WoodshedSetup: require('./public/setupSteps.cjs'),
    WoodshedTiles: require('./public/tiles.cjs'),
    WoodshedKeys: require('./public/keys.cjs'),
    WoodshedSessionTabs: require('./public/sessionTabs.cjs'),
    WoodshedOpenPulls: require('./public/openPulls.cjs'),
    WoodshedProjectColors: require('./public/projectColors.cjs'),
    WoodshedKeptMachine: require('./public/keptMachine.cjs'),
    WoodshedHome: require('./public/home.cjs'),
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
    window, document, navigator: {}, console, URL, URLSearchParams, Node: FakeNode,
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
