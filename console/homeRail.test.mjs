// The rail on Home (public/session.js): a card's click goes to its session's page, on Home as on every other page, and
// the rail's open outline is the page you are on. Home's panel opens a session only from its Inbox (home.js), at
// /home?session=<id>, which the rail leaves alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ORIGIN = 'http://localhost:7690';

// session.js run on a made-up DOM, just enough of one to draw the rail and take clicks.
async function boot(path) {
  class FakeNode {
    constructor(tag) {
      this.tag = tag;
      this.style = { setProperty() {} };
      this.hidden = false;
      this.children = [];
      this.parent = null;
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this._cls = new Set();
      const cls = this._cls;
      this.classList = {
        add(...c) { c.forEach((x) => cls.add(x)); },
        remove(...c) { c.forEach((x) => cls.delete(x)); },
        toggle(c, f) { if (f === undefined ? !cls.has(c) : f) cls.add(c); else cls.delete(c); return cls.has(c); },
        contains(c) { return cls.has(c); },
      };
    }
    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls.clear(); for (const c of String(v).split(/\s+/)) if (c) this._cls.add(c); }
    get firstChild() { return this.children[0] ?? null; }
    get href() { return this.attrs.href === undefined ? undefined : new URL(this.attrs.href, ORIGIN).href; }
    get target() { return this.attrs.target ?? ''; }
    setAttribute(k, v) {
      this.attrs[k] = v;
      if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    removeEventListener() {}
    append(...c) { for (const n of c) { if (n instanceof FakeNode) n.parent = this; this.children.push(n); } }
    prepend(...c) { for (const n of c) { if (n instanceof FakeNode) n.parent = this; this.children.unshift(n); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); }
    replaceChildren(...c) { this.children = []; this.append(...c); }
    // The selectors the clicks ask for: a tag with a class, an attribute or both (`a.rname`, `.rcard[data-session]`,
    // `a[href]`, `a, button`).
    matches(selector) {
      return selector.split(',').some((one) => {
        const m = /^\s*(\w+)?((?:\.[\w-]+)*)(?:\[([\w-]+)\])?\s*$/.exec(one);
        if (!m) return false;
        const [, tag, classes, attr] = m;
        return (!tag || tag === this.tag) && classes.split('.').filter(Boolean).every((c) => this._cls.has(c)) && (!attr || attr in this.attrs);
      });
    }
    closest(selector) {
      for (let n = this; n; n = n.parent) if (n.matches(selector)) return n;
      return null;
    }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    contains(n) { for (; n; n = n.parent) if (n === this) return true; return false; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    focus() {}
    scrollIntoView() {}
  }
  const el = (tag) => new FakeNode(tag);
  const app = el('div');
  const docListeners = {};
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const pushed = [];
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
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: new URL(path, ORIGIN),
    history: {
      state: null,
      replaceState() {},
      pushState(_s, _t, url) { pushed.push(url); window.location = new URL(url, ORIGIN); },
    },
    innerHeight: 900, innerWidth: 1440,
    scrollTo() {},
    localStorage: storage, sessionStorage: storage,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, requestAnimationFrame: () => 0,
    open() { throw new Error('a rail click opened a new tab'); },
  };
  const document = {
    hidden: false, body: el('body'), documentElement: el('html'), activeElement: null,
    createElement: (tag) => el(tag),
    createElementNS: (_ns, tag) => el(tag),
    createTextNode: (t) => String(t),
    getElementById: (id) => (id === 'app' ? app : null),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener(type, fn) { (docListeners[type] ??= []).push(fn); },
    removeEventListener() {},
  };
  const ctx = vm.createContext({
    window, document, navigator: {}, console, URL, URLSearchParams, Node: FakeNode, Event, AbortController, AbortSignal, DOMException,
    fetch: () => new Promise(() => {}), matchMedia: window.matchMedia,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    structuredClone, localStorage: storage, sessionStorage: storage,
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(new URL('./public/terminalCache.js', import.meta.url), 'utf8'), ctx);
  const sessions = ['c1a0de0a', 'c1a0de0b'].map((id) => ({
    id, status: 'running', state: 'working', title: `Session ${id}`, kind: 'task', owner: 'local', private: true, repo: 'acme/api',
  }));
  Object.assign(window.Woodshed, {
    shell: { register() {}, setNav() {}, setSessions() {}, registerShortcuts() {}, bindFrame() {}, toast() {} },
    createChat: () => ({ el: el('div'), show() {}, focus() {} }),
    createMessageBox: () => ({ el: el('div'), show() {} }),
    createLauncher: () => ({ el: el('div'), update() {}, stopDictating() {} }),
    createTileHost: () => ({ el: el('div'), shows: () => false, clear() {}, endDrag() {} }),
    createHome: () => ({ el: el('div'), note() {}, update() {}, show() {}, orchestratorMark: () => null }),
    createNotificationBell: () => ({ el: el('div'), update() {} }),
    fetchSessions: async () => ({ login: 'local', repo: 'acme/api', sessions, projects: [] }),
    getJson: async () => ({ login: 'local', projects: [], pulls: [] }),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8'), ctx);
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));

  const all = (n = app, out = []) => {
    if (n instanceof FakeNode) { out.push(n); n.children.forEach((c) => all(c, out)); }
    return out;
  };
  const card = (id) => all().find((n) => n._cls.has('rcard') && n.attrs['data-session'] === id);
  // A plain click as the browser sends it: to the node's own listeners first, then up to the document's.
  const click = (node, mods = {}) => {
    const e = {
      button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods,
      target: node, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {},
    };
    for (let n = node; n; n = n.parent) for (const fn of n.listeners.click ?? []) fn(e);
    for (const fn of docListeners.click ?? []) fn(e);
    return e;
  };
  return { window, pushed, card, all, click };
}

test('on Home a rail card\'s click goes to its session\'s page, its body and its name alike', async () => {
  const body = await boot('/home');
  assert.ok(body.card('c1a0de0a'), 'the rail drew the session');
  body.click(body.card('c1a0de0a'));
  assert.deepEqual(body.pushed, ['/s/c1a0de0a'], 'the card itself: its page, not /home?session=');
  assert.equal(body.window.location.pathname, '/s/c1a0de0a');

  const name = await boot('/home?session=c1a0de0b');
  const link = name.card('c1a0de0a').children.flatMap((c) => c.children ?? []).find((n) => n._cls?.has('rname'));
  assert.equal(link.attrs.href, '/s/c1a0de0a');
  const e = name.click(link);
  assert.equal(e.defaultPrevented, true, 'the console moves, not the browser');
  assert.deepEqual(name.pushed, ['/s/c1a0de0a'], 'its name: its page, though the panel shows another');
});

test('on Home the rail outlines no session, whatever Home\'s panel shows; on a session\'s page, that one', async () => {
  const home = await boot('/home?session=c1a0de0a');
  assert.equal(home.card('c1a0de0a').attrs['aria-current'], undefined, 'the panel\'s session is not the page');
  assert.equal(home.card('c1a0de0b').attrs['aria-current'], undefined);
  const page = await boot('/s/c1a0de0a');
  assert.equal(page.card('c1a0de0a').attrs['aria-current'], 'true');
  assert.equal(page.card('c1a0de0b').attrs['aria-current'], undefined);
});
