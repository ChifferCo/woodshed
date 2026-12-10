import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// public/terminalPage.js as a browser runs it, with xterm, the add-ons and the websocket stood in for: what it sends
// ttyd, for the parts a person sees only with a second device on the session (the browser proved them on the dev
// console's live terminal).
const SOURCE = fs.readFileSync(path.join(import.meta.dirname, 'public/terminalPage.js'), 'utf8');
// What the page loads before it (server.mjs, TERMINAL_PAGE_SCRIPTS): its local echo.
const ECHO_SOURCES = ['public/terminalScroll.cjs', 'public/terminalEcho.cjs'].map((f) => fs.readFileSync(path.join(import.meta.dirname, f), 'utf8'));
const FOCUS_IN = '0\x1b[I';

function load({ withEcho = false, sendFocusMode = true, hash = '#term/0a1b2c3d', box = { width: 900, height: 600 }, proposed = { cols: 120, rows: 40 }, platform = 'MacIntel', applicationCursorKeysMode = false } = {}) {
  const fits = [];
  const frame = { proposed };
  const listeners = { window: {}, document: {} };
  const on = (where) => (type, fn) => { (listeners[where][type] ??= []).push(fn); };
  const sockets = [];
  const timers = new Set();
  let now = 1_000_000;
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url, protocols) {
      Object.assign(this, { url, protocols, readyState: FakeSocket.CONNECTING, sent: [], handlers: {} });
      sockets.push(this);
    }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    send(data) { this.sent.push(Buffer.from(data).toString('latin1')); }
    open() {
      this.readyState = FakeSocket.OPEN;
      this.handlers.open?.();
    }
  }
  const noop = () => ({ dispose() {} });
  // xterm's own: the page's custom key handler, and what it types as the person would (input, then onData).
  const xterm = { keyHandler: null, onData: null, onWriteParsed: null };
  class FakeTerminal {
    constructor(options) {
      Object.assign(this, { options, cols: 120, rows: 40, modes: { sendFocusMode, applicationCursorKeysMode }, unicode: {} });
      this.parser = { registerCsiHandler: () => ({ dispose() {} }) };
      this.buffer = { active: { type: 'normal', baseY: 0, cursorY: 3, cursorX: 2, viewportY: 0, getLine: () => null } };
    }
    attachCustomKeyEventHandler(fn) { xterm.keyHandler = fn; }
    input(data) { xterm.onData?.(data); }
    onData(fn) { xterm.onData = fn; return { dispose() {} }; }
    loadAddon() {}
    open() {}
    focus() {}
    reset() {}
    write() {}
    getSelection() { return ''; }
  }
  for (const event of ['onTitleChange', 'onBinary', 'onResize', 'onSelectionChange', 'onKey', 'onScroll']) FakeTerminal.prototype[event] = noop;
  FakeTerminal.prototype.onWriteParsed = (fn) => { xterm.onWriteParsed = fn; return { dispose() {} }; };
  const addon = (name) => ({ [name]: class { fit() {} onContextLoss() {} dispose() {} } });
  // xterm's fit: what it would size the terminal to in the frame as it is, and each time it did.
  const fitAddon = { FitAddon: class { proposeDimensions() { return frame.proposed; } fit() { fits.push(frame.proposed); } } };
  const container = { get clientWidth() { return box.width; }, get clientHeight() { return box.height; } };
  const element = (id) => (id === 'terminal-container' ? container : { textContent: '', hidden: true });
  const window = {
    location: { hash, host: 'console.example', protocol: 'https:' },
    navigator: { platform, userAgent: '' },
    addEventListener: on('window'),
    Terminal: FakeTerminal,
    FitAddon: fitAddon,
    WebLinksAddon: addon('WebLinksAddon'),
    Unicode11Addon: addon('Unicode11Addon'),
    WebglAddon: addon('WebglAddon'),
    CanvasAddon: addon('CanvasAddon'),
  };
  const document = { hidden: false, title: '', addEventListener: on('document'), getElementById: element, execCommand() {} };
  const context = vm.createContext({
    window, document, WebSocket: FakeSocket, TextEncoder, TextDecoder, URLSearchParams, Uint8Array, console,
    // Unref'd: the local echo's check waits on a clock that only moves when a test says so.
    setTimeout: (fn, ms) => {
      const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms).unref();
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => { timers.delete(timer); clearTimeout(timer); },
    Date: { now: () => now },
  });
  if (withEcho) {
    // A browser's globalThis is its window, where these set themselves.
    for (const source of ECHO_SOURCES) vm.runInContext(source, context);
    Object.assign(window, { WoodshedTerminalScroll: context.WoodshedTerminalScroll, WoodshedTerminalEcho: context.WoodshedTerminalEcho });
  }
  vm.runInContext(SOURCE, context);
  const fire = (where, type) => { for (const fn of listeners[where][type] ?? []) fn({ type }); };
  return {
    fits,
    box,
    frame,
    socket: () => sockets.at(-1),
    sockets,
    fire,
    later: (ms) => { now += ms; },
    focusIns: () => sockets.at(-1).sent.filter((m) => m === FOCUS_IN).length,
    // A key pressed in the terminal: what xterm's handler said (false: xterm does nothing with it) and whether the
    // browser was told to do nothing either.
    key(init) {
      const e = { type: 'keydown', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...init, prevented: false };
      e.preventDefault = () => { e.prevented = true; };
      return { xterm: xterm.keyHandler(e), prevented: e.prevented };
    },
    typed: () => sockets.at(-1).sent.filter((m) => m.startsWith('0')).map((m) => m.slice(1)),
    window,
    document,
    timers,
    parsed: () => xterm.onWriteParsed?.(),
  };
}

test('a wheel, a click or tap, or the page coming back tells tmux this device is in use, at most every 2 s', () => {
  const page = load();
  assert.equal(page.socket().url, 'wss://console.example/term/0a1b2c3d/ws');
  page.socket().open();
  assert.deepEqual(page.socket().sent, ['{"columns":120,"rows":40}'], 'the size first, as ttyd wants');

  page.fire('window', 'wheel');
  assert.equal(page.focusIns(), 1);
  page.fire('window', 'wheel');
  page.fire('window', 'pointerdown');
  assert.equal(page.focusIns(), 1, 'a scroll is many events, and one says it');

  page.later(2000);
  page.fire('window', 'pointerdown');
  assert.equal(page.focusIns(), 2);
  page.later(2000);
  page.fire('window', 'touchstart');
  page.later(2000);
  page.fire('window', 'focus');
  page.later(2000);
  page.fire('document', 'visibilitychange');
  assert.equal(page.focusIns(), 5, 'a tap, the window to the front, and the tab shown again each count');
});

test('nothing is sent while tmux has not asked for focus events, or before the socket is open', () => {
  const unasked = load({ sendFocusMode: false });
  unasked.socket().open();
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'focus']) unasked.fire('window', type);
  unasked.fire('document', 'visibilitychange');
  assert.deepEqual(unasked.socket().sent, ['{"columns":120,"rows":40}'], 'those bytes would be typing in the pane');

  const opening = load();
  opening.fire('window', 'wheel');
  assert.deepEqual(opening.socket().sent, [], 'not open yet');
  opening.socket().open();
  opening.fire('window', 'wheel');
  assert.equal(opening.focusIns(), 1, 'the wheel before it opened did not use up the 2 s');
});

test('an agent beside the session\'s own goes on the websocket\'s query, and an address naming no terminal opens none', () => {
  const agent = load({ hash: '#term/0a1b2c3d?arg=agent-2' });
  assert.equal(agent.socket().url, 'wss://console.example/term/0a1b2c3d/ws?arg=agent-2');
  assert.equal(load({ hash: '#term/0a1b2c3d?arg=../../x' }).sockets.length, 0);
  assert.equal(load({ hash: '#shell/0a1b2c3d' }).socket().url, 'wss://console.example/shell/0a1b2c3d/ws');
});

test('a frame with no box to measure is never fitted to xterm\'s 2-column minimum: the last size stays', () => {
  const page = load();
  assert.deepEqual(page.fits, [{ cols: 120, rows: 40 }], 'fitted as it opens');
  // Squeezed to nothing for a moment, as a layout change can: xterm would propose its 2x1 minimum.
  page.frame.proposed = { cols: 2, rows: 1 };
  page.fire('window', 'resize');
  page.frame.proposed = { cols: 19, rows: 30 };
  page.fire('window', 'resize');
  page.frame.proposed = undefined;
  page.fire('window', 'resize');
  assert.equal(page.fits.length, 1, 'tmux would have drawn every device\'s screen that narrow');
  page.frame.proposed = { cols: 48, rows: 30 };
  page.fire('window', 'resize');
  assert.deepEqual(page.fits.at(-1), { cols: 48, rows: 30 }, 'a phone\'s narrow pane still fits');
});

test('a terminal not displayed never says its device is in use', () => {
  const page = load();
  page.socket().open();
  page.box.width = 0;
  page.box.height = 0;
  for (const type of ['wheel', 'pointerdown', 'focus']) page.fire('window', type);
  page.fire('document', 'visibilitychange');
  assert.equal(page.focusIns(), 0, 'the phone on its list, or another tab, would take the window');
  page.box.width = 900;
  page.box.height = 600;
  page.fire('window', 'focus');
  assert.equal(page.focusIns(), 1);
});

test('on a Mac, ⌘← and ⌘→ go to the start and end of the line, as Home and End', () => {
  const page = load();
  page.socket().open();
  assert.deepEqual(page.key({ key: 'ArrowLeft', metaKey: true }), { xterm: false, prevented: true });
  page.key({ key: 'ArrowRight', metaKey: true });
  assert.deepEqual(page.typed(), ['\x1b[H', '\x1b[F'], 'the bytes xterm sends for Home and End');
  // Its keypress and keyup are kept from xterm too, and send nothing more.
  assert.deepEqual(page.key({ type: 'keyup', key: 'ArrowLeft', metaKey: true }), { xterm: false, prevented: false });
  assert.equal(page.typed().length, 2);

  const app = load({ applicationCursorKeysMode: true });
  app.socket().open();
  app.key({ key: 'ArrowLeft', metaKey: true });
  app.key({ key: 'ArrowRight', metaKey: true });
  assert.deepEqual(app.typed(), ['\x1bOH', '\x1bOF'], 'as xterm sends them while a program asked for application cursor keys');

  const shell = load({ hash: '#shell/0a1b2c3d' });
  shell.socket().open();
  shell.key({ key: 'ArrowLeft', metaKey: true });
  assert.deepEqual(shell.typed(), ['\x1b[H'], 'the plain shell\'s line editor reads them too');
});

test('⌘ with an arrow is xterm\'s as before off a Mac, and with another modifier anywhere', () => {
  const other = load({ platform: 'Win32' });
  other.socket().open();
  assert.equal(other.key({ key: 'ArrowLeft', metaKey: true }).xterm, true, 'the Windows key is no editing key');
  const mac = load();
  mac.socket().open();
  for (const held of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }]) {
    assert.equal(mac.key({ key: 'ArrowLeft', metaKey: true, ...held }).xterm, true, JSON.stringify(held));
  }
  assert.equal(mac.key({ key: 'ArrowLeft' }).xterm, true, 'an arrow alone');
  assert.equal(mac.key({ key: 'ArrowUp', metaKey: true }).xterm, true);
  assert.deepEqual(mac.typed(), []);
});

test('Shift+Enter is a new line in the agent\'s message, not a send, and Enter in the plain shell', () => {
  for (const platform of ['MacIntel', 'Win32']) {
    const page = load({ platform });
    page.socket().open();
    assert.deepEqual(page.key({ key: 'Enter', shiftKey: true }), { xterm: false, prevented: true });
    assert.deepEqual(page.typed(), ['\n'], `LF, which claude and codex take as a new line (${platform})`);
    assert.equal(page.key({ key: 'Enter' }).xterm, true, 'Enter alone still sends');
    assert.equal(page.key({ key: 'Enter', shiftKey: true, isComposing: true }).xterm, true, 'an input method\'s Enter is its own');
  }
  const agent = load({ hash: '#term/0a1b2c3d?arg=agent-2' });
  agent.socket().open();
  agent.key({ key: 'Enter', shiftKey: true });
  assert.deepEqual(agent.typed(), ['\n'], 'an agent beside the session\'s own too');

  const shell = load({ hash: '#shell/0a1b2c3d' });
  shell.socket().open();
  assert.equal(shell.key({ key: 'Enter', shiftKey: true }).xterm, true, 'LF would run the command there, as Enter does');
  assert.deepEqual(shell.typed(), []);
});

test('on the TUI tab a key is predicted only after it went to the session, and the Terminal tab predicts nothing', () => {
  const page = load({ withEcho: true });
  page.socket().open();
  page.document.title = 'claude (main screen) | ttyd';
  const echo = page.window.termEcho;
  assert.ok(echo, 'the agent\'s terminal has its local echo');
  page.key({ key: 'Enter', shiftKey: true });
  page.window.term.input('a');
  assert.deepEqual(page.typed(), ['\n', 'a'], 'every key goes to the session as it did');
  assert.equal(echo.state().pending, 1, 'and a printable one is predicted, at the cursor');
  assert.equal(JSON.stringify(echo.drawn()), '{"cells":[],"cursor":null}', 'drawn only once echoes are known to be slow');

  const shell = load({ withEcho: true, hash: '#shell/0a1b2c3d' });
  shell.socket().open();
  assert.equal(shell.window.termEcho, null, 'a shell echoes what it likes');
  shell.window.term.input('a');
  assert.deepEqual(shell.typed(), ['a']);
});

test('a space the session drew by moving its cursor over a blank cell is its echo', () => {
  const page = load({ withEcho: true });
  page.socket().open();
  page.document.title = 'claude (main screen) | ttyd';
  const buf = page.window.term.buffer.active;
  // The session's `a` at column 2, then a cell nothing was written to, as xterm reads it.
  buf.getLine = () => ({ getCell: (col) => ({ getChars: () => (col === 2 ? 'a' : '') }) });
  page.window.term.input('a');
  buf.cursorX = 3;
  page.parsed();
  assert.equal(page.window.termEcho.state().pending, 0, 'a confirmed: what comes next is drawn');
  page.window.term.input(' ');
  assert.equal(page.window.termEcho.state().pending, 1);
  buf.cursorX = 4;
  page.parsed();
  assert.equal(page.window.termEcho.state().pending, 0);
  assert.equal(page.window.termEcho.state().trusted, true, 'confirmed, not wrong');
});

test('one timer waits on a predicted key\'s echo however much the session writes meanwhile', () => {
  const page = load({ withEcho: true });
  page.socket().open();
  page.document.title = 'claude (main screen) | ttyd';
  page.window.term.input('a');
  assert.equal(page.timers.size, 1);
  for (let i = 0; i < 10; i++) page.parsed();
  assert.equal(page.timers.size, 1, 'each write\'s check replaces the timer, never adds one');
});
