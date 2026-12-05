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

function load(catalog = {}) {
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
    h, getJson: async (path) => (path === '/api/my/projects' ? { projects: [{ name: 'main', repo: 'example-org/example-repo' }], default: 'main' } : path === '/api/my/antigravity-models' ? catalog : {}), postJson: async (path, body) => { posted.push(body); return { id: 'aaaa1111' }; },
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

async function pickAntigravity(catalog) {
  const { W, posted } = load(catalog);
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true, antigravity: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const radio = byId(launcher.el, 'l-agent-antigravity');
  radio.checked = true;
  for (const fn of radio.listeners.change ?? []) fn({ target: radio });
  return { launcher, posted };
}

const LIVE = { source: 'team', note: null, models: [{ slug: 'gemini-9-pro', name: 'Gemini 9 Pro', description: '' }, { slug: 'gemini-3-flash', name: 'Gemini 3 Flash', description: '' }] };
const settle = () => new Promise((r) => setTimeout(r, 0));

test('with the team key\'s live list, Antigravity CLI gets a Model menu with the default first', async () => {
  const { launcher } = await pickAntigravity(LIVE);
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, false);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, true);
  assert.deepEqual(byId(launcher.el, 'l-model').options.map((o) => o.value), ['', 'gemini-9-pro', 'gemini-3-flash']);
});

test('with no live list, the model is typed, since a built-in list goes stale', async () => {
  const { launcher } = await pickAntigravity({ source: 'built-in', models: [] });
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, true);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
});

test('Start sends the default as no model and an explicit pick as its name', async () => {
  const { launcher, posted } = await pickAntigravity(LIVE);
  await settle();
  const form = all(launcher.el).find((e) => e.tag === 'form');
  const prompt = byId(launcher.el, 'l-prompt');
  const model = byId(launcher.el, 'l-model');
  prompt.value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[0].agent, posted[0].model], ['antigravity', '']);
  prompt.value = 'again';
  model.value = 'gemini-9-pro';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[1].agent, posted[1].model], ['antigravity', 'gemini-9-pro']);
});

test('a model typed with no live list is what Start sends', async () => {
  const { launcher, posted } = await pickAntigravity({ source: 'built-in', models: [] });
  await settle();
  const form = all(launcher.el).find((e) => e.tag === 'form');
  byId(launcher.el, 'l-model-text').value = 'gemini-9-pro';
  byId(launcher.el, 'l-prompt').value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[0].agent, posted[0].model], ['antigravity', 'gemini-9-pro']);
});

test('a name typed before the live list came, and not on it, stays typed', async () => {
  const { W, posted } = load(LIVE);
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true, antigravity: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const radio = byId(launcher.el, 'l-agent-antigravity');
  radio.checked = true;
  for (const fn of radio.listeners.change ?? []) fn({ target: radio });
  byId(launcher.el, 'l-model-text').value = 'gemini-10-ultra'; // typed while the list is still on its way
  await settle();
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
  const form = all(launcher.el).find((e) => e.tag === 'form');
  byId(launcher.el, 'l-prompt').value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.equal(posted[0].model, 'gemini-10-ultra');
});

test('a live list the console could only keep from before (it has a note) still lets a model be typed', async () => {
  const { launcher } = await pickAntigravity({ ...LIVE, note: 'the list read earlier, since then Google answered 503' });
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, true);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
});
