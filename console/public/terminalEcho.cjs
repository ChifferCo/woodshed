// Local echo for the TUI tab, as mosh does it: a printable key, and Backspace over one of those, is drawn at the cursor
// at once, underlined, while it goes to the session as before; the session's own echo then takes its place. It is only
// drawn while echoes are slow (a console far from the person): nearer, the terminal is exactly as it was.
//
// A key is predicted at the cursor, or right after the key predicted before it. It is confirmed once the session's
// cursor is past that cell and the cell holds that character, and the time it took is one sample of how slow echoes
// are. It is wrong once the cursor is past the cell with something else in it (after an echo's time, since a key
// typed after a Backspace lands on a cell that showed the erased key a moment ago), or once no echo came in
// MAX_WAIT_MS or a few echoes' time. A wrong prediction drops every prediction, so the screen is whatever the session
// drew, and nothing more is drawn until an echo matches again: a key the session did not echo (a menu's choice, a y/n)
// does that. Any other key (Enter, an arrow, a paste) starts a new epoch: the keys after it are predicted but not drawn
// until one of them is confirmed, or that key has had time to be read, since the cursor may be anywhere once the
// session has read it.
//
// Only what is drawn is decided here; the terminal page (terminalPage.js) says where the cursor is, what a cell holds,
// and whether predicting makes sense at all (the TUI tab, the main screen, a cursor shown). One file for terminalPage.js
// (a script that sets `WoodshedTerminalEcho`) and its test.
(function (root, factory) {
  const echo = factory();
  if (typeof module === 'object' && module.exports) module.exports = echo;
  else root.WoodshedTerminalEcho = echo;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  // Drawn from a median echo over ON_MS, and no longer below OFF_MS, so a median near the line does not flicker.
  const ON_MS = 60;
  const OFF_MS = 45;
  // The echoes the median is of, and the fewest that decide anything.
  const SAMPLES = 15;
  const MIN_SAMPLES = 3;
  // How long a prediction waits for its echo: a few echoes' time, and never under MAX_WAIT_MS.
  const MAX_WAIT_MS = 1000;
  const WAIT_ECHOES = 3;
  // A key after Enter, an arrow or a paste is drawn once that key has had this many echoes' time.
  const SETTLE_ECHOES = 1.5;
  // One cell wide: ASCII and the Latin letters. Anything else (a wide glyph, an emoji) is the session's to draw.
  const PRINTABLE_RE = /^[\x20-\x7e -ʯ]$/;
  const ERASE = new Set(['\x7f', '\b']);
  // Focus in and out, which xterm and the terminal page send by themselves: no key of the person's.
  const NOT_KEYS = new Set(['\x1b[I', '\x1b[O']);

  /**
   * @typedef {{row: number, col: number}} Cell  a row of xterm's buffer (scrollback included) and a column
   * @typedef {{cursor: Cell, cols: number, cell: (row: number, col: number) => string, visible: boolean}} Screen
   *   `visible`: the cursor is shown (a program hides it while it redraws, or while it shows a menu)
   */

  /**
   * @param {{now?: () => number}} [opts]
   */
  function create({ now = () => Date.now() } = {}) {
    let samples = [];
    let slow = false;
    // Whether the last prediction drawn was right: once one was wrong, none is drawn until an echo matches again.
    let trusted = true;
    let epoch = 0;
    // The newest epoch one of whose keys was confirmed: keys of a later one are not drawn yet.
    let confirmedEpoch = 0;
    /** @type {{row: number, col: number, ch: string, at: number, epoch: number}[]} */
    let pending = [];

    const median = () => {
      if (samples.length < MIN_SAMPLES) return null;
      const sorted = [...samples].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const waitMs = () => Math.max(MAX_WAIT_MS, WAIT_ECHOES * (median() ?? 0));
    const judgeMs = () => median() ?? 0;
    const drawable = (p) => trusted && p.epoch <= confirmedEpoch;

    function sample(ms) {
      samples.push(ms);
      if (samples.length > SAMPLES) samples = samples.slice(-SAMPLES);
      const m = median();
      if (m === null) return;
      if (!slow && m > ON_MS) slow = true;
      else if (slow && m < OFF_MS) slow = false;
    }

    let epochAt = 0;
    function newEpoch() {
      epoch += 1;
      epochAt = now();
    }

    /**
     * A key typed in the terminal, as xterm's onData gives it, sent to the session as it was.
     * @param {string} data
     * @param {Screen & {eligible: boolean}} screen  `eligible`: predicting makes sense here at all
     */
    function key(data, screen) {
      if (NOT_KEYS.has(data)) return;
      const last = pending.at(-1);
      if (ERASE.has(data) && last && last.epoch === epoch) {
        pending.pop();
        return;
      }
      if (!PRINTABLE_RE.test(data) || !screen.eligible || !screen.visible) {
        newEpoch();
        return;
      }
      const chained = last && last.epoch === epoch;
      // The key that started this epoch has had its echo's time, and a half more, with nothing of it left waiting: the
      // cursor is where the session put it, so this key can be drawn.
      const m = median();
      if (!chained && trusted && m !== null && now() - epochAt >= SETTLE_ECHOES * m && !pending.length) confirmedEpoch = epoch;
      const at = chained ? { row: last.row, col: last.col + 1 } : screen.cursor;
      // The row's end: where the session wraps is its own (claude's box, a shell's prompt).
      if (at.col >= screen.cols - 1) {
        newEpoch();
        return;
      }
      pending.push({ row: at.row, col: at.col, ch: data, at: now(), epoch });
    }

    /**
     * What the session drew so far, read after each of its writes and when nextCheck says.
     * @param {Screen} screen
     */
    function check(screen) {
      if (!pending.length) return;
      const t = now();
      // Hidden: the program is redrawing, or shows no caret. Nothing is judged on a screen half drawn, but a key with no
      // echo in all its wait goes all the same: a program that keeps its cursor hidden (a spinner) would leave it drawn.
      if (!screen.visible) {
        if (!pending.some((p) => t - p.at >= waitMs())) return;
        if (pending.some((p) => t - p.at >= waitMs() && drawable(p))) trusted = false;
        pending = [];
        return;
      }
      const { cursor } = screen;
      let wrong = false;
      const left = [];
      for (const p of pending) {
        const past = cursor.row > p.row || (cursor.row === p.row && cursor.col > p.col);
        // A key not drawn yet, after Enter or an arrow, is echoed only with the cursor on its row: on a row the session
        // left, a blank cell reads as a space, and would let the keys after it be drawn on the old line.
        const matches = past && screen.cell(p.row, p.col) === p.ch && (cursor.row === p.row || drawable(p));
        if (matches) {
          sample(t - p.at);
          trusted = true;
          confirmedEpoch = Math.max(confirmedEpoch, p.epoch);
          continue;
        }
        if ((past && t - p.at >= judgeMs()) || t - p.at >= waitMs()) {
          // Only a prediction that was drawn says predicting is wrong here; one not drawn yet only goes.
          if (drawable(p)) wrong = true;
          else continue;
          break;
        }
        left.push(p);
      }
      if (wrong) {
        trusted = false;
        pending = [];
        return;
      }
      pending = left;
    }

    /**
     * @returns {number|null}  when check should run again with no write from the session (a prediction can be judged
     *   wrong then), or null for never
     */
    function nextCheck() {
      if (!pending.length) return null;
      const t = now();
      return Math.min(...pending.map((p) => {
        const judged = p.at + judgeMs() + 1;
        return judged > t ? judged : p.at + waitMs() + 1;
      }));
    }

    /**
     * What to draw over the terminal: each predicted key, underlined, and a cursor after the last.
     * @returns {{cells: {row: number, col: number, ch: string}[], cursor: Cell|null}}
     */
    function drawn() {
      if (!slow) return { cells: [], cursor: null };
      const cells = pending.filter(drawable).map(({ row, col, ch }) => ({ row, col, ch }));
      const last = cells.at(-1);
      return { cells, cursor: last ? { row: last.row, col: last.col + 1 } : null };
    }

    /** Everything predicted goes, as when the terminal is resized or opened again. */
    function reset() {
      pending = [];
      newEpoch();
    }

    return {
      key, check, drawn, reset, nextCheck,
      /** @returns {{slow: boolean, median: number|null, trusted: boolean, pending: number}} */
      state: () => ({ slow, median: median(), trusted, pending: pending.length }),
    };
  }

  return { create, ON_MS, OFF_MS };
});
