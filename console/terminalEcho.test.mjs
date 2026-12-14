import { test } from 'node:test';
import assert from 'node:assert/strict';

import ECHO from './public/terminalEcho.cjs';

// A one-row prompt in a stand-in screen, as the terminal page reads xterm's: `echo` is the session drawing what it
// read, `move` its cursor going somewhere, `wait` time passing.
function prompt({ col = 2, cols = 80 } = {}) {
  let t = 0;
  const cells = new Map();
  const screen = { cursor: { row: 10, col }, cols, visible: true, eligible: true, cell: (row, c) => cells.get(`${row},${c}`) ?? '' };
  const echo = ECHO.create({ now: () => t });
  return {
    echo,
    screen,
    type(text) {
      for (const ch of text) echo.key(ch, screen);
    },
    wait(ms) {
      t += ms;
    },
    draw(text) {
      for (const ch of text) {
        cells.set(`${screen.cursor.row},${screen.cursor.col}`, ch);
        screen.cursor = { ...screen.cursor, col: screen.cursor.col + 1 };
      }
      echo.check(screen);
    },
    erase() {
      screen.cursor = { ...screen.cursor, col: screen.cursor.col - 1 };
      cells.set(`${screen.cursor.row},${screen.cursor.col}`, ' ');
      echo.check(screen);
    },
    shown: () => echo.drawn().cells.map((c) => c.ch).join(''),
  };
}

// Echoes that took `ms` each, so the median says how slow they are.
function warmed(ms, opts) {
  const p = prompt(opts);
  for (const ch of 'abcd') {
    p.type(ch);
    p.wait(ms);
    p.draw(ch);
  }
  return p;
}

test('nothing is drawn until echoes are known to be slow, and nothing at all while they are fast', () => {
  const p = prompt();
  p.type('a');
  assert.equal(p.shown(), '', 'no echo measured yet: the terminal as it was');
  p.wait(30);
  p.draw('a');
  const fast = warmed(30);
  fast.type('hello');
  assert.deepEqual(fast.echo.drawn(), { cells: [], cursor: null });
  assert.equal(fast.echo.state().slow, false);
  assert.equal(fast.echo.state().median, 30);
});

test('a slow session\'s keys are drawn at the cursor at once, with a cursor after them, until the echo takes their place', () => {
  const p = warmed(250);
  assert.equal(p.echo.state().slow, true);
  p.type('hi');
  assert.deepEqual(p.echo.drawn(), {
    cells: [{ row: 10, col: 6, ch: 'h' }, { row: 10, col: 7, ch: 'i' }],
    cursor: { row: 10, col: 8 },
  });
  p.wait(250);
  p.draw('h');
  assert.equal(p.shown(), 'i', 'the echoed key is the session\'s own now');
  p.draw('i');
  assert.deepEqual(p.echo.drawn(), { cells: [], cursor: null });
  assert.equal(p.echo.state().pending, 0);
});

test('a cell that already held the key (a placeholder) is not its echo until the cursor passed it', () => {
  const p = warmed(250);
  p.screen.cell = (row, col) => (col === 6 ? 'T' : '');
  p.type('T');
  p.wait(300);
  p.echo.check(p.screen);
  assert.equal(p.shown(), 'T', 'still waiting for its echo');
});

test('Backspace over a predicted key takes it off at once, and the key typed after it is judged by its own echo', () => {
  const p = warmed(250);
  p.type('ab');
  p.wait(100);
  p.echo.key('\x7f', p.screen);
  assert.equal(p.shown(), 'a');
  p.type('c');
  assert.deepEqual(p.echo.drawn().cells.map((c) => c.col), [6, 7]);
  // The session reads them as typed: a, b, the erase, c. Its b sits where c was drawn for a moment.
  p.wait(150);
  p.draw('ab');
  assert.equal(p.shown(), 'c', 'not wrong before c could have been echoed');
  p.wait(100);
  p.erase();
  p.draw('c');
  assert.equal(p.echo.state().trusted, true);
  assert.equal(p.echo.state().pending, 0);
});

test('Backspace with nothing predicted goes to the session alone, and the keys after it wait for the cursor', () => {
  const p = warmed(250);
  p.echo.key('\x7f', p.screen);
  p.type('x');
  assert.equal(p.shown(), '', 'the cursor has not moved back yet');
});

test('an echo that disagrees drops every prediction, and none is drawn until an echo matches again', () => {
  const p = warmed(250);
  p.type('abc');
  p.wait(250);
  p.draw('A');
  assert.equal(p.shown(), '', 'the screen is whatever the session drew');
  assert.equal(p.echo.state().trusted, false);
  assert.equal(p.echo.state().pending, 0);
  p.draw('BC');
  p.type('d');
  assert.equal(p.shown(), '', 'a key after a wrong one is not drawn');
  p.wait(250);
  p.draw('d');
  assert.equal(p.echo.state().trusted, true, 'its echo matched');
  p.type('e');
  assert.equal(p.shown(), 'e');
});

test('a key the session never echoes (a y/n) is taken off after a few echoes\' time, and predicting stops', () => {
  const p = warmed(250);
  p.type('y');
  assert.equal(p.shown(), 'y');
  assert.equal(p.echo.nextCheck(), 1000 + 250 + 1, 'the page checks again once it could have been echoed');
  p.wait(999);
  p.echo.check(p.screen);
  assert.equal(p.shown(), 'y');
  p.wait(1);
  p.echo.check(p.screen);
  assert.equal(p.shown(), '');
  assert.equal(p.echo.state().trusted, false);
  p.type('n');
  assert.equal(p.shown(), '');
});

test('after Enter, an arrow or a paste, keys are drawn once that key had its echo\'s time, or one of theirs was confirmed', () => {
  const p = warmed(250);
  p.echo.key('\r', p.screen);
  p.type('x');
  assert.equal(p.shown(), '', 'the cursor may be anywhere once the session read Enter');
  p.wait(250);
  p.screen.cursor = { row: 12, col: 2 };
  p.echo.check(p.screen);
  assert.equal(p.echo.state().pending, 0, 'x was where the cursor had been: it goes');
  assert.equal(p.echo.state().trusted, true, 'a key never drawn says nothing of predicting');
  p.type('w');
  assert.equal(p.shown(), '', 'Enter had less than an echo and a half yet');
  p.wait(250);
  p.draw('w');
  p.wait(150);
  p.type('y');
  assert.deepEqual(p.echo.drawn().cells, [{ row: 12, col: 3, ch: 'y' }], 'at the cursor the session put');

  const s = warmed(250);
  s.echo.key('\r', s.screen);
  s.wait(400);
  s.screen.cursor = { row: 12, col: 2 };
  s.type('v');
  assert.deepEqual(s.echo.drawn().cells, [{ row: 12, col: 2, ch: 'v' }], 'Enter had an echo and a half: drawn at once');

  const q = warmed(250);
  // → at the end of the line, which moves nothing.
  q.echo.key('\x1b[C', q.screen);
  q.type('k');
  assert.equal(q.shown(), '');
  q.wait(250);
  q.draw('k');
  q.type('l');
  assert.deepEqual(q.echo.drawn().cells, [{ row: 10, col: 7, ch: 'l' }], 'k confirmed: the epoch after the arrow is drawn');

  const r = warmed(250);
  r.echo.key('pasted text', r.screen);
  r.type('z');
  assert.equal(r.shown(), '', 'a paste is no key to draw');
});

test('focus reports are no keys of the person\'s, and keep the run of keys going', () => {
  const p = warmed(250);
  p.type('a');
  p.echo.key('\x1b[I', p.screen);
  p.echo.key('\x1b[O', p.screen);
  p.type('b');
  assert.equal(p.shown(), 'ab');
});

test('nothing is predicted where it makes no sense: off the main screen, with the cursor hidden, a wide glyph, the row\'s end', () => {
  const p = warmed(250);
  p.screen.eligible = false;
  p.type('a');
  p.screen.eligible = true;
  p.screen.visible = false;
  p.type('b');
  p.screen.visible = true;
  p.wait(500);
  p.type('漢');
  p.type('😀');
  assert.equal(p.echo.state().pending, 0);

  const edge = warmed(250, { col: 74, cols: 80 });
  edge.type('xyz');
  assert.deepEqual(edge.echo.drawn().cells.map((c) => c.col), [78], 'where the session wraps is its own');
});

test('a screen half drawn, with the cursor hidden, is not judged', () => {
  const p = warmed(250);
  p.type('a');
  p.wait(250);
  p.screen.visible = false;
  p.screen.cursor = { row: 20, col: 0 };
  p.echo.check(p.screen);
  assert.equal(p.shown(), 'a');
  p.screen.visible = true;
  p.screen.cursor = { row: 10, col: 6 };
  p.draw('a');
  assert.equal(p.echo.state().trusted, true);
});

test('a resize or a new connection drops what was predicted', () => {
  const p = warmed(250);
  p.type('ab');
  p.echo.reset();
  assert.equal(p.shown(), '');
  p.type('c');
  assert.equal(p.shown(), '', 'the cursor is the new screen\'s to say');
});

test('drawn from a median over about 60 ms, and no longer below 45, so a median near the line does not flicker', () => {
  assert.equal(warmed(60).echo.state().slow, false);
  assert.equal(warmed(61).echo.state().slow, true);
  const p = warmed(70);
  for (const ms of [50, 50, 50, 50, 50, 50]) {
    p.type('q');
    p.wait(ms);
    p.draw('q');
  }
  assert.equal(p.echo.state().slow, true, 'a median of 50 keeps it on');
  for (let i = 0; i < 15; i++) {
    p.type('q');
    p.wait(20);
    p.draw('q');
  }
  assert.equal(p.echo.state().slow, false);
});

test('a key the session never echoed goes after its wait even while the cursor stays hidden, and no check is due before then', () => {
  const p = warmed(250);
  p.type('y');
  p.wait(300);
  p.screen.visible = false;
  p.echo.check(p.screen);
  assert.equal(p.shown(), 'y', 'a redraw: not judged');
  assert.ok(p.echo.nextCheck() > 1300, 'the next check is in the future, so no timer spins');
  p.wait(700);
  p.echo.check(p.screen);
  assert.equal(p.shown(), '', 'its wait is over: the spinner is not drawn over');
  assert.equal(p.echo.state().pending, 0);
  assert.equal(p.echo.state().trusted, false);
  assert.equal(p.echo.nextCheck(), null);
});

test('keys typed right after Enter are never drawn on the old line, though a blank cell there reads as their space', () => {
  const p = warmed(250);
  p.screen.cell = (row, col) => (row === 10 && col < 6 ? 'x' : ' ');
  p.echo.key('\r', p.screen);
  p.wait(150);
  p.type('echo t');
  // The session read Enter: its new prompt is two rows down, and it echoed the first keys there, before an echo's time.
  p.wait(100);
  p.screen.cursor = { row: 12, col: 4 };
  p.echo.check(p.screen);
  assert.deepEqual(p.echo.drawn().cells, [], 'the space at the old line\'s end confirmed nothing');
});
