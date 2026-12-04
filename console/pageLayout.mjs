// A session, or the person's own command line, opening a tile on the person's open page: `woodshed-session show <id>`
// (session/startSessions.mjs, through sessionStarts.mjs's POST /sessions/show on the start token) and `woodshed session
// show <id>` (cli/sessions.mjs, POST /api/cli/show on the command line's token). Both act as the person: the session's
// owner, or the token's person.
//
//   {"id", "where"?: "beside"|"below"|"replace", "tab"?: "chat"|"tui"|"terminal"|"review"}
//     ->  200 {"shown": <pages that opened it>, "pages": <pages it went to>}
//     ->  409 {"off": true, "error"}  the person turned Let my sessions arrange my page off on My settings
//
// It goes as a `layout` event, `{request, caller, open, where, tab}`, on that person's own /api/sessions/live streams
// alone (liveSessions.mjs, sendTo): no other person's page, and no connection of its own. A page that shows the caller
// in a tile opens `open` beside, below or in place of it; with no caller (the command line) the page's focused tile is
// the one. Each page that got it answers POST /api/layout/ack {"request", "shown"} with its cookie, and the verb waits
// for those answers, ACK_MS at most, to say how many pages opened it.
//
// The named session is one the person can open, by the check /s/<id> makes (server.mjs findFor): nothing else is pushed.
// What a page is told of it is its id, which the person's own list already holds.

import { randomBytes } from 'node:crypto';

export const WHERE = ['beside', 'below', 'replace'];
export const TABS = ['chat', 'tui', 'terminal', 'review'];
// How long the verb waits for the pages it went to: a page that is open answers in a moment.
export const ACK_MS = 3000;
const ID_RE = /^[0-9a-f]{8}$/;
const REQUEST_RE = /^[0-9a-f]{16}$/;

/**
 * @returns {{id: string, where: string, tab: string|null}|{error: string}}  what was asked, or why it is not a show
 */
export function readShow(body) {
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!ID_RE.test(id)) return { error: 'give the session to show: its id, eight letters and digits, as the list shows it' };
  const where = body.where ?? 'beside';
  if (!WHERE.includes(where)) return { error: `where is one of ${WHERE.join(', ')}` };
  const tab = body.tab ?? null;
  if (tab !== null && !TABS.includes(tab)) return { error: `tab is one of ${TABS.join(', ')}` };
  return { id, where, tab };
}

/**
 * @param {{send: (login: string, event: string, data: object) => Promise<number>,
 *          find: (id: string, login: string) => object|null, arrangeOn: (login: string) => boolean,
 *          ackMs?: number, later?: typeof setTimeout, cancel?: typeof clearTimeout}} deps
 *   `send` is liveSessions.sendTo; `find` the session when `login` may open it (server.mjs findFor); `arrangeOn` the
 *   person's Let my sessions arrange my page (viewPrefs.mjs)
 */
export function createPageLayout({ send, find, arrangeOn, ackMs = ACK_MS, later = setTimeout, cancel = clearTimeout }) {
  // The shows waiting on their pages' answers, by request id.
  const pending = new Map();

  /**
   * @param {{login: string, caller: object|null, body: object, by: string}} args  `caller` the calling session (none from
   *   the command line); `by` what asked, for the log
   * @returns {Promise<{status: number, body: object}>}
   */
  async function show({ login, caller = null, body, by }) {
    const asked = readShow(body);
    if (asked.error) return { status: 400, body: { error: asked.error } };
    if (!login) return { status: 409, body: { error: 'there is no person here whose page to arrange: the console has no sign-in' } };
    if (!arrangeOn(login)) {
      console.log('pageLayout: not shown, the person turned it off', { login, by, open: asked.id });
      return { status: 409, body: { off: true, error: `@${login} turned off Let my sessions arrange my page on My settings: nothing was opened` } };
    }
    const open = find(asked.id, login);
    if (!open) return { status: 404, body: { error: `no session ${asked.id} that @${login} can open` } };
    if (caller && open.id === caller.id) return { status: 400, body: { error: `${open.id} is this session: name another to show beside it` } };
    const request = randomBytes(8).toString('hex');
    const wait = { login, shown: 0, answered: 0, pages: Infinity, done: null };
    const answered = new Promise((resolve) => { wait.done = resolve; });
    pending.set(request, wait);
    let timer = null;
    try {
      wait.pages = await send(login, 'layout', { request, caller: caller?.id ?? null, open: open.id, where: asked.where, tab: asked.tab });
      if (wait.answered < wait.pages) {
        timer = later(() => wait.done(), ackMs);
        await answered;
      }
    } finally {
      cancel(timer);
      pending.delete(request);
    }
    console.log('pageLayout: show', { login, by, caller: caller?.id ?? null, open: open.id, where: asked.where, tab: asked.tab, pages: wait.pages, shown: wait.shown });
    return { status: 200, body: { shown: wait.shown, pages: wait.pages } };
  }

  /**
   * A page's answer to a `layout` event it got: whether it opened the tile. Only the person it went to answers for it.
   * @returns {{status: number, body: object}}
   */
  function ack(login, body) {
    const request = typeof body?.request === 'string' ? body.request : '';
    const wait = REQUEST_RE.test(request) ? pending.get(request) : null;
    // Gone (its wait is over) or another person's: nothing to count, and nothing said of which.
    if (!wait || wait.login !== login) return { status: 200, body: { counted: false } };
    wait.answered += 1;
    if (body.shown === true) wait.shown += 1;
    if (wait.answered >= wait.pages) wait.done();
    return { status: 200, body: { counted: true } };
  }

  return { show, ack, waiting: () => pending.size };
}
