// Waking a person's orchestrator (orchestrator.mjs) when something needs them while it is not running: with `when:
// 'needed'`, or `when: 'hours'` and `outside: 'wake'` outside the hours. What counts is what its rules
// (session/orchestrator.md) tell it to speak about, read from what the console already knows:
//
//   one of their private sessions starts to ask them something (a question or an approval on its screen, or a
//     question it asked the session that started it)
//   one failed, or stopped by itself in the middle of its work (its container ended, or a limit paused it while it
//     worked); one its person stopped, or one done with its turn and paused when idle, is not
//   one of their pull requests (prChips.mjs, as Home reads them) turns ready to merge (approved, its checks passed), or
//     to a failing check or changes requested
//
// Each is a change, seen against the last look: what was already so when the console first looked (at its start, or
// when the orchestrator was turned on) is not news. The orchestrator itself never counts. A session that has seen
// production data counts all the same: the note names it by its title and id alone, and says nothing it did.
//
// Changes are gathered for a short while (WAKE_BATCH_MS) and told in one note, so a burst wakes it once. One no longer
// so by then (a question answered meanwhile) is left out. Nothing is sent to a running orchestrator: it follows its
// person's sessions by itself while it runs. This file is pure but for the gatherer's own memory: createOrchestrators
// carries a wake out.

import logins from './public/logins.cjs';
import { prUrlsOf } from './sessions.mjs';

const { loginKey } = logins;

// How long changes are gathered before the orchestrator is woken with them, from the first.
export const WAKE_BATCH_MS = 30_000;
// The fleet's word for a start that ran out of time (fleet.mjs), which the page shows as failed.
const START_TIMEOUT_REASON = 'did not start in time';
const TITLE_CHARS = 80;
// The order a note tells them in: what asks for a decision first.
const ORDER = ['asks', 'asked', 'failed', 'unfinished', 'fail', 'changes', 'ready'];

/**
 * Whether the person's setting lets the console wake their orchestrator now.
 * @param {object} settings  userSettings.orchestrator's
 * @param {{inHours: boolean}|null} hours  hoursAt's for now, or null when the setting reads no hours
 */
export function wakeAllowed(settings, hours) {
  if (!settings?.on) return false;
  if (settings.when === 'needed') return true;
  // In the hours the schedule keeps it running: one stopped then was stopped by its person, or failed, and is left.
  return settings.when === 'hours' && settings.outside === 'wake' && !hours?.inHours;
}

/**
 * What of one session needs its person now, as a word, or '' for nothing; undefined while it is between two states
 * (stopping), when the last look stands.
 * @returns {'asks'|'asked'|'failed'|'unfinished'|''|undefined}
 */
export function sessionAttention(session) {
  if (!session) return '';
  if (session.status === 'stopping') return undefined;
  if (session.status === 'failed' || session.stopReason === START_TIMEOUT_REASON) return 'failed';
  if (session.status === 'running') {
    if (session.state === 'needs-you') return 'asks';
    if (session.state === 'done' && session.askedAt) return 'asked';
    return '';
  }
  // Paused on its question: it still asks, as it did while it ran, so it is no new news.
  if (session.status === 'stopped' && session.state === 'needs-you') return 'asks';
  // Stopped by itself mid-work: its person did not stop it, and its turn was not over.
  if (session.status === 'stopped' && !session.stoppedBy && ['working', 'starting'].includes(session.state)) return 'unfinished';
  return '';
}

/**
 * Where a pull request stands for its person, as Home reads it (home.cjs, prStanding): a failing check or changes
 * asked for, ready to merge, or nothing; null when it was not read yet, so a first read is not taken for a change.
 * @param {ReturnType<import('./prChips.mjs').describePr>|null} pr
 * @returns {'fail'|'changes'|'ready'|''|null}
 */
export function prAttention(pr) {
  if (!pr) return null;
  if (!['open', 'queued'].includes(pr.state)) return '';
  if (pr.checks?.fail) return 'fail';
  if (pr.review === 'changes') return 'changes';
  if (pr.state === 'open' && pr.review === 'approved' && !pr.checks?.pending) return 'ready';
  return '';
}

/** A title fit for one line of the note: no line breaks, no double quotes to end it early, and short. */
function oneLine(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').replace(/"/g, '\'').trim() || 'A session';
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1).trimEnd()}…` : line;
}

function said(event) {
  const who = `"${oneLine(event.title)}" (${event.id})`;
  const pr = `PR #${event.number}`;
  return {
    asks: `${who} asks you something`,
    asked: `${who} asked a question`,
    failed: `${who} failed`,
    unfinished: `${who} stopped with its work unfinished`,
    fail: `${who}: ${pr} checks failed`,
    changes: `${who}: ${pr} has changes requested`,
    ready: `${who}: ${pr} is ready to merge`,
  }[event.what];
}

/**
 * The note typed into the orchestrator: one line, in the shape its rules expect (session/orchestrator.md).
 * @param {{what: string, id: string, title: string, number?: number}[]} events
 * @param {{started?: boolean}} [opts]  started: it never ran, and starts with this
 */
export function wakeNote(events, { started = false } = {}) {
  const sorted = [...events].sort((a, b) => ORDER.indexOf(a.what) - ORDER.indexOf(b.what));
  return `[Woodshed] ${started ? 'Before you started' : 'While you were stopped'}: ${sorted.map(said).join(' · ')}.`;
}

/**
 * The gatherer: what of each person's sessions and pull requests needs them, looked at again and again, and the changes
 * gathered for a wake.
 * @param {{fleet: {sessions: () => object[], find: (id: string) => object|null}, prView?: (url: string) => object|null,
 *   now?: () => number, batchMs?: number}} deps
 */
export function createWakeGatherer({ fleet, prView = () => null, now = Date.now, batchMs = WAKE_BATCH_MS }) {
  // By login key, then by what is looked at (`s:<id>`, `pr:<url>`): what it was at the last look.
  const seen = new Map();
  // By login key: the changes gathered, by what they are about, and when the first came.
  const pending = new Map();

  const owned = (login) => fleet.sessions().filter((s) => s.owner && !s.orchestrator && loginKey(s.owner) === loginKey(login));

  // Every thing of the person's to look at, with what it is now.
  function looks(login) {
    const out = [];
    for (const s of owned(login)) {
      out.push({ key: `s:${s.id}`, what: sessionAttention(s), id: s.id, title: s.title });
      for (const url of prUrlsOf(s)) {
        const pr = prView(url);
        out.push({ key: `pr:${url}`, what: prAttention(pr), id: s.id, title: s.title, number: pr?.number, url });
      }
    }
    return out;
  }

  /**
   * One look at a person's things: what changed to something that needs them is gathered when `wakes` (their setting
   * allows a wake and the orchestrator is not running); otherwise it is only remembered.
   * @returns {number}  how many were gathered by this look
   */
  function look(login, { wakes }) {
    const key = loginKey(login);
    // The person's first look is the baseline: what is so then is no news. After it, a session seen for the first time
    // is new since (one that failed before the next look counts), while a pull request's first read still is no news.
    const baseline = !seen.has(key);
    if (baseline) seen.set(key, new Map());
    const last = seen.get(key);
    let gathered = 0;
    for (const item of looks(login)) {
      // Not read yet, or between two states: the last look stands.
      if (item.what === undefined || item.what === null) continue;
      const before = last.get(item.key) ?? (!baseline && item.key.startsWith('s:') ? '' : undefined);
      last.set(item.key, item.what);
      if (before === undefined || !item.what || item.what === before || !wakes) continue;
      if (!pending.has(key)) pending.set(key, { since: now(), events: new Map() });
      pending.get(key).events.set(item.key, item);
      gathered += 1;
    }
    return gathered;
  }

  /**
   * The person's changes once they have been gathered long enough, still so now, and taken off the list.
   * @returns {object[]|null}  null while they are still being gathered, or there are none
   */
  function due(login) {
    const key = loginKey(login);
    const batch = pending.get(key);
    if (!batch || now() - batch.since < batchMs) return null;
    pending.delete(key);
    const current = new Map(looks(login).map((item) => [item.key, item.what]));
    const still = [...batch.events.entries()].filter(([k, event]) => current.get(k) === event.what).map(([, event]) => event);
    return still.length ? still : null;
  }

  /** Changes gathered for a wake that will not happen (the setting changed, or it runs again): dropped. */
  function drop(login) {
    return pending.delete(loginKey(login));
  }

  /** Someone whose orchestrator is off: nothing of theirs is remembered, so turning it on starts with a fresh look. */
  function forget(login) {
    seen.delete(loginKey(login));
    pending.delete(loginKey(login));
  }

  return { look, due, drop, forget, waiting: (login) => pending.has(loginKey(login)) };
}
