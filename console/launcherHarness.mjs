// public/launcher.js run as the page loads it, on a tiny DOM, for the launcher's tests (launcherAntigravity.test.mjs,
// launcherDraft.test.mjs). `storage` is the browser tab's sessionStorage, shared between loads as a tab's is across
// page loads; `login` is the page's woodshed-login meta; `refuse` makes the console refuse every start; `search` is the address's query;
// `confirm` answers window.confirm; `projects` are the console's. An element counts its `focused` and `scrolledTo`.

import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./public/launcher.js', import.meta.url), 'utf8');

function element(tag) {
  const el = {
    tag, attrs: {}, listeners: {}, children: [], className: '', value: '', hidden: false, disabled: false, checked: false,
    style: {}, dataset: {}, options: [], focused: 0, scrolledTo: 0,
    classList: {
      add(c) { this.remove(c); el.className = `${el.className} ${c}`.trim(); },
      remove(c) { el.className = el.className.split(' ').filter((x) => x && x !== c).join(' '); },
      toggle(c, on = !this.contains(c)) { if (on) this.add(c); else this.remove(c); return on; },
      contains: (c) => el.className.split(' ').includes(c),
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; }, scrollIntoView() { this.scrolledTo += 1; }, getBoundingClientRect: () => ({ top: 0, bottom: 0 }), clientHeight: 700, contains: () => false, insertBefore() {}, after() {}, before() {},
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
    append(...c) { this.children.push(...c); if (tag === 'select') this.options = this.children.filter((o) => o && o.tag === 'option'); },
    replaceChildren(...c) { this.children = []; this.append(...c); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }, querySelectorAll(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; if (cls && c.className.split(' ').includes(cls)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }, closest: () => null, focus() { this.focused += 1; }, remove() {}, click() {},
    get selectedOptions() { return this.options.filter((o) => o.value === this.value); },
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
    set textContent(v) { this.children = [String(v)]; },
  };
  return el;
}

export function load(catalog = {}, { storage = new Map(), login = 'local', refuse = null, search = '', confirm = () => true, projects = [{ name: 'main', repo: 'example-org/example-repo' }] } = {}) {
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
    h, getJson: async (path) => (path === '/api/my/projects' ? { projects, default: 'main' } : path === '/api/my/antigravity-models' ? catalog : { pulls: [] }), postJson: async (path, body) => { posted.push(body); if (refuse) throw new Error(refuse); return { id: 'aaaa1111' }; },
    navigate() {}, signingOut: () => false, isAdmin: () => false, ago: () => '', setupDone: () => true, stepsAfterSetup: () => [], anyAgentSignIn: () => true,
    shell: null, dictation: { available: false },
  };
  const A = require('../shared/agents.cjs');
  const sessionStorage = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const window = { sessionStorage, Woodshed: W, WoodshedAgents: A, WoodshedNewSession: require('./public/newSession.cjs'), WoodshedKeys: { caps: () => [], byId: { start: {} }, isMac: () => false }, navigator: {}, location: { search }, confirm, addEventListener() {}, removeEventListener() {} };
  const document = { createElement: element, addEventListener() {}, querySelector: (sel) => (sel === 'meta[name="woodshed-login"]' && login !== null ? { content: login } : null), getElementById: () => null };
  const context = vm.createContext(new Proxy({ window, document, console, setTimeout, clearTimeout, URLSearchParams, localStorage: { getItem: () => null, setItem() {} } }, {
    get: (t, k) => (k in t ? t[k] : globalThis[k]),
  }));
  vm.runInContext(source, context);
  return { W, posted, storage };
}

export const all = (el, out = []) => { if (typeof el === 'string') return out; out.push(el); el.children.forEach((c) => all(c, out)); return out; };
export const byId = (root, id) => all(root).find((e) => e.attrs.id === id);

