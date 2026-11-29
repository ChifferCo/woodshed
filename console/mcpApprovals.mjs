// Calls an MCP server's tool rules say to ask a person about (mcpToolRules.mjs, `ask`): the relay holds the call here until
// someone approves or denies it from the console, it times out (a refusal), the agent gives up, or the session's lockdown
// starts. An approval is for that one call. Nothing is kept past the console's life: a call that was waiting when it
// stopped is gone with its HTTP request, and its record says so (fleet.mjs, settleToolCall).

import crypto from 'node:crypto';

export const DEFAULT_ASK_MINUTES = 10;
const MAX_PENDING_PER_SESSION = 5;
const ARGS_PREVIEW_CHARS = 600;

/** @returns {string}  a call's arguments as an approver reads them, cut short */
export function previewArgs(args) {
  let text;
  try {
    text = JSON.stringify(args ?? {}, null, 1);
  } catch {
    text = '(arguments the console could not show)';
  }
  return text.length > ARGS_PREVIEW_CHARS ? `${text.slice(0, ARGS_PREVIEW_CHARS)}…` : text;
}

/**
 * Who may decide a call of a session: an admin, its owner, and for a shared session whoever it is assigned to or started it.
 * @returns {boolean}
 */
export function mayDecide(session, login, isAdmin) {
  const same = (a, b) => Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase();
  if (!login) return false;
  if (isAdmin) return true;
  if (session.owner) return same(session.owner, login);
  return same(session.assignee, login) || same(session.startedBy, login);
}

/** @param {{now?: () => number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout}} deps */
export function createToolApprovals({ setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const waiting = new Map();

  /** @returns {number} */
  const pendingOf = (sessionId) => [...waiting.values()].filter((w) => w.sessionId === sessionId).length;

  /**
   * Holds a call.
   * @returns {{id: string, decision: Promise<{outcome: 'approved'|'denied'|'timed-out'|'cut'|'abandoned', by: string|null}>}|null}
   *   null when the session has too many waiting already
   */
  function request({ sessionId, minutes = DEFAULT_ASK_MINUTES }) {
    if (pendingOf(sessionId) >= MAX_PENDING_PER_SESSION) return null;
    const id = crypto.randomBytes(6).toString('hex');
    let settle;
    const decision = new Promise((resolve) => { settle = resolve; });
    const timer = setTimer(() => finish(id, 'timed-out', null), minutes * 60_000);
    timer.unref?.();
    waiting.set(id, { sessionId, timer, settle });
    return { id, decision };
  }

  function finish(id, outcome, by) {
    const w = waiting.get(id);
    if (!w) return false;
    waiting.delete(id);
    clearTimer(w.timer);
    w.settle({ outcome, by });
    return true;
  }

  /** @returns {boolean}  whether a call was waiting under that id for that session */
  function decide({ sessionId, id, approve, by }) {
    if (waiting.get(id)?.sessionId !== sessionId) return false;
    return finish(id, approve ? 'approved' : 'denied', by);
  }

  /** The agent hung up, or the session's lockdown started: its waiting calls end. */
  function drop(id, outcome) {
    return finish(id, outcome, null);
  }

  function cut(sessionId) {
    let n = 0;
    for (const [id, w] of [...waiting]) if (w.sessionId === sessionId && finish(id, 'cut', null)) n += 1;
    return n;
  }

  return { request, decide, drop, cut, pendingOf, has: (id) => waiting.has(id) };
}
