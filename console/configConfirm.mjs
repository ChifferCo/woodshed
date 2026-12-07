// A change to a person's settings that the command line asks for waits for that person's own yes, in a browser where
// they are signed in to the console. The command line's token may be an agent's (an MCP client acting as them, or an
// agent running `woodshed` on their computer), and a client may approve its own tool calls, so the token can ask for a
// change and never make one: the page's Confirm, under the browser's sign-in, makes it.
//
//   the token's write (POST /api/my/terminal, … : cliConfig.mjs, CONFIG_ROUTES)   ->  202 {pending: {id, path, …}}
//   GET  /api/cli/config/pending/<id>     (the token)    ->  its state: waiting, confirmed, denied, refused or expired
//   GET  /api/my/config-confirm           (the page)     ->  the person's changes still waiting, for the dialog
//   POST /api/my/config-confirm/<id>/confirm|deny  (the page)  ->  makes it, through the page's own route and checks,
//                                                                  or drops it
//
// Each change is the route and body the command line sent, kept as they were and run as they were once confirmed,
// with what the console read of it then (cliConfig.mjs, describeConfigWrite): the dialog shows the console's own
// reading, never the agent's words. A change is the person's alone, lasts 10 minutes, and is answered once. Asked
// again the same before it is answered, it is the same change, so an agent that asks again waits on the same yes.
// Kept in memory, as device codes are (cliSignIn.mjs): one outlives no restart, and the command line asks again.

import crypto from 'node:crypto';

export const CONFIG_CONFIRM_PATH = '/api/my/config-confirm';
// What a command line sends with a config write to say it waits for the yes (cli/config.mjs). One that does not, a
// woodshed from before, would take the 202 for the change made and say so: it is answered 409 with the link instead.
export const CONFIRMS_HEADER = 'x-woodshed-confirms';
export const CONFIG_CONFIRM_RE = /^\/api\/my\/config-confirm\/([0-9a-f]{32})\/(confirm|deny)$/;
export const CONFIG_PENDING_PATH = '/api/cli/config/pending';
export const CONFIG_PENDING_RE = /^\/api\/cli\/config\/pending\/([0-9a-f]{32})$/;

const LASTS_MS = 10 * 60_000;
// An answer stays readable this long after it was given, for the command line still waiting on it.
const ANSWER_KEPT_MS = 10 * 60_000;
// What one person may have waiting at once: more is an agent asking in a loop.
const MAX_WAITING = 20;

/**
 * @param {{now?: () => number}} [deps]
 */
export function createConfigConfirm({ now = Date.now } = {}) {
  /** @type {Map<string, object>} */
  const changes = new Map();

  function sweep() {
    const at = now();
    for (const [id, c] of changes) {
      if (c.state === 'waiting' && at >= c.expiresAt) {
        c.state = 'expired';
        c.answeredAt = c.expiresAt;
        console.log('configConfirm: expired', { login: c.login, id, path: c.path });
      }
      // Only an answer ages out: one being answered (Confirm running the route) has none yet, and is kept.
      if (c.answeredAt !== null && at - c.answeredAt >= ANSWER_KEPT_MS) changes.delete(id);
    }
  }

  const sameAsk = (c, login, path, body) => c.state === 'waiting' && c.login === login && c.path === path && c.bodyText === JSON.stringify(body);

  /**
   * A change the token asked for, waiting for its person, or the one already waiting for the same.
   * @param {{login: string, by: string, path: string, body: object, rows: {what: string, now: string, after: string}[], keep?: string[]}} ask
   *   `by` is the sign-in that asked (its name on My settings); `rows` what the console reads the change as; `keep` the
   *   config keys the body sends as they were, not to change, which Confirm sends as they are then (the git identity's
   *   other half: two halves asked apart must not undo each other)
   * @returns {{change: object|null, error: string|null}}
   */
  function ask({ login, by, path, body, rows, keep = [], scope = 'my', scopeLabel = null, scopeNote = null }) {
    sweep();
    const same = [...changes.values()].find((c) => sameAsk(c, login, path, body));
    if (same) return { change: view(same), error: null };
    const waiting = [...changes.values()].filter((c) => c.login === login && c.state === 'waiting').length;
    if (waiting >= MAX_WAITING) return { change: null, error: `you have ${MAX_WAITING} changes waiting for your yes already: answer them on the console first` };
    const id = crypto.randomBytes(16).toString('hex');
    const at = now();
    changes.set(id, { id, login, by, path, body, bodyText: JSON.stringify(body), rows, askedAt: at, expiresAt: at + LASTS_MS, state: 'waiting', answeredAt: null, error: null, status: null, keep, scope, scopeLabel, scopeNote });
    console.log('configConfirm: asked', { login, id, by, path });
    return { change: view(changes.get(id)), error: null };
  }

  /** @returns {object|null}  one of `login`'s changes, by id, as the command line reads it; null for none of theirs */
  function get(login, id) {
    sweep();
    const c = changes.get(id);
    return c && c.login === login ? view(c) : null;
  }

  /** @returns {object[]}  `login`'s changes still waiting, oldest first */
  function waiting(login) {
    sweep();
    return [...changes.values()].filter((c) => c.login === login && c.state === 'waiting').sort((a, b) => a.askedAt - b.askedAt).map(view);
  }

  /**
   * Takes a waiting change for its answer: no second answer can take it meanwhile.
   * @returns {{path: string, body: object}|null}  null when it is not `login`'s, or no longer waiting
   */
  function take(login, id) {
    sweep();
    const c = changes.get(id);
    if (!c || c.login !== login || c.state !== 'waiting') return null;
    c.state = 'answering';
    return { path: c.path, body: JSON.parse(c.bodyText), keep: c.keep };
  }

  /** The answer to a change taken: confirmed (made), refused (the route's own check said no, with its status) or denied. */
  function settle(login, id, state, error = null, status = null, config = null, changed = null) {
    const c = changes.get(id);
    if (!c || c.login !== login || c.state !== 'answering') return;
    c.state = state;
    c.error = error;
    c.status = status;
    c.config = config;
    c.changed = changed;
    c.answeredAt = now();
    // The route's status, never its error: a route's refusal may quote what was sent (default-repo's does), and what a
    // command line sent can be anything, a credential pasted in the wrong place included. The command line gets it back.
    console.log(`configConfirm: ${state}`, { login, id, by: c.by, path: c.path, ...(status ? { status } : {}) });
  }

  function view(c) {
    return {
      // Whose settings: the person's own (my), or Console settings, everyone's (console).
      id: c.id, by: c.by, scope: c.scope, ...(c.scopeLabel ? { scopeLabel: c.scopeLabel } : {}), ...(c.scopeNote ? { scopeNote: c.scopeNote } : {}), rows: c.rows, askedAt: new Date(c.askedAt).toISOString(), expiresAt: new Date(c.expiresAt).toISOString(),
      // Answering is waiting still, for whoever reads it: the answer is a moment away.
      state: c.state === 'answering' ? 'waiting' : c.state, ...(c.error ? { error: c.error, status: c.status } : {}),
      // Whether this Confirm changed anything (null where it could not be told): another may have saved the same first.
      ...(c.state === 'confirmed' ? { changed: c.changed ?? null } : {}),
    };
  }

  /** @returns {object|null}  the config as a confirmed change of `login`'s left it, for its command line to report */
  function configAfter(login, id) {
    const c = changes.get(id);
    return c && c.login === login ? c.config ?? null : null;
  }

  return { ask, get, waiting, take, settle, configAfter };
}
