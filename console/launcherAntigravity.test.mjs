// New session's Model for Antigravity CLI (public/launcher.js), run as the page loads it on a tiny DOM: a menu of its
// models, not a typed box, and what Start sends for the default and for an explicit pick.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./public/launcher.js', import.meta.url), 'utf8');

function element(tag) {
  const el = {
    tag, attrs: {}, listeners: {}, children: [], className: '', value: '', hidden: false, disabled: false, checked: false,
    style: {}, dataset: {}, options: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; }, scrollIntoView() {}, contains: () => false, insertBefore() {}, after() {}, before() {},
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
    append(...c) { this.children.push(...c); if (tag === 'select') this.options = this.children.filter((o) => o && o.tag === 'option'); },
    replaceChildren(...c) { this.children = []; this.append(...c); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }, querySelectorAll(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; if (cls && c.className.split(' ').includes(cls)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }, closest: () => null, focus() {}, remove() {}, click() {},
    get selectedOptions() { return this.options.filter((o) => o.value === this.value); },
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
    set textContent(v) { this.children = [String(v)]; },
  };
  return el;
}

function load() {
  const h = (tag, attrs, ...children) => {
    const el = element(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') { el.value = String(v); el.attrs.value = String(v); } else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c);
    if (tag === 'select') el.value = el.options[0]?.value ?? '';
    return el;
  };
  const posted = [];
  const W = {
    h, getJson: async (path) => (path === '/api/my/projects' ? { projects: [{ name: 'main', repo: 'example-org/example-repo' }], default: 'main' } : {}), postJson: async (path, body) => { posted.push(body); return { id: 'aaaa1111' }; },
    navigate() {}, isAdmin: () => false, ago: () => '', setupDone: () => true, stepsAfterSetup: () => [], anyAgentSignIn: () => true,
    shell: null, dictation: { available: false },
  };
  const A = require('../shared/agents.cjs');
  const window = { Woodshed: W, WoodshedAgents: A, WoodshedKeys: { caps: () => [], byId: { start: {} }, isMac: () => false }, navigator: {}, location: {}, addEventListener() {}, removeEventListener() {} };
  const document = { createElement: element, addEventListener() {}, querySelector: () => null, getElementById: () => null };
  const context = vm.createContext(new Proxy({ window, document, console, setTimeout, clearTimeout, URLSearchParams, localStorage: { getItem: () => null, setItem() {} } }, {
    get: (t, k) => (k in t ? t[k] : globalThis[k]),
  }));
  vm.runInContext(source, context);
  return { W, posted };
}

const all = (el, out = []) => { if (typeof el === 'string') return out; out.push(el); el.children.forEach((c) => all(c, out)); return out; };
const byId = (root, id) => all(root).find((e) => e.attrs.id === id);

async function pickAntigravity() {
  const { W, posted } = load();
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true, antigravity: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const radio = byId(launcher.el, 'l-agent-antigravity');
  radio.checked = true;
  for (const fn of radio.listeners.change ?? []) fn({ target: radio });
  return { launcher, posted };
}

test('Antigravity CLI gets a Model menu of its models, with the default first, and no typed box', async () => {
  const { launcher } = await pickAntigravity();
  const model = byId(launcher.el, 'l-model');
  const text = byId(launcher.el, 'l-model-text');
  assert.equal(model.hidden, false);
  assert.equal(text.hidden, true);
  assert.deepEqual(model.options.map((o) => o.value), ['', 'gemini-3.1-pro-low', 'gemini-3.1-pro-high', 'gemini-3-flash']);
});

test('Start sends the default as no model and an explicit pick as its name', async () => {
  const { launcher, posted } = await pickAntigravity();
  const form = all(launcher.el).find((e) => e.tag === 'form');
  const prompt = byId(launcher.el, 'l-prompt');
  const model = byId(launcher.el, 'l-model');
  prompt.value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[0].agent, posted[0].model], ['antigravity', '']);
  prompt.value = 'again';
  model.value = 'gemini-3.1-pro-high';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[1].agent, posted[1].model], ['antigravity', 'gemini-3.1-pro-high']);
});
