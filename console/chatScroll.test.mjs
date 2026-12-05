// The Chat tab's scroll following and incremental thread updates (public/chat.js), run in a small DOM that models
// scroller geometry, ResizeObserver, scroll events and font loading.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import thread from './public/chatThread.cjs';

const source = fs.readFileSync(new URL('./public/chat.js', import.meta.url), 'utf8');

const asChild = (c) => (c && typeof c === 'object' ? c : String(c));

function makeDom() {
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
      get lastChild() { return this.children[this.children.length - 1] ?? null; },
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(k, v) { this.attrs[k] = v; },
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
      focus() {},
      get textContent() { return textOf(this); },
      set textContent(v) { this.children = [String(v)]; },
    };
    return el;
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

  class ResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(target) { this.targets.push(target); }
  }

  let nextAnswer = { agent: 'claude', writtenAt: 1000, partial: false, entries: [] };
  let promptAnswer = { prompt: null };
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
    postJson: async () => ({ ok: true }),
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
    window, document, navigator: {}, console, ResizeObserver,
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

  return {
    chat, scroller, threadEl,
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

test('stops following when the reader scrolls up past STICK_PX, and resumes near the bottom', async () => {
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

  // Reader scrolls back within STICK_PX of the bottom: following resumes.
  scroller.scrollTop = 2050;
  scroller.dispatch('scroll');
  scroller.clientHeight = 250;
  env.triggerResize();
  assert.equal(scroller.scrollTop, 2150);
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
