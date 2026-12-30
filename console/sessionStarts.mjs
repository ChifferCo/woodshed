// A session starting other sessions of its person's: Claude in a My Woodshed session, asked to hand a piece of work to
// a session of its own (`woodshed-session new`, session/startSessions.mjs), starts it here, and follows it.
//
//   POST /sessions        Authorization: Bearer <WOODSHED_START_TOKEN>  {"prompt", "name"?, "branch"?, "project"?,
//                         "agent"?, "model"?, "effort"?, "separate"?}  ->  201 {"session": <summary>}: a private session of
//                         the same person, as New session starts one, with `startedFrom` naming this session. A piece of
//                         this session's work nests under it on the rail and is in its list; `separate: true` is work
//                         of its own (`startedApart`), at the top level and in no list but `?all=1`
//   GET  /sessions[?all=1]  ->  {"sessions": [<summary>], "startedFrom": <summary>|null, "orchestrator": <summary>|null}:
//                         the sessions this one started (all=1: every private session of the person's it reaches),
//                         newest first, and its starter. A session with no starter (its person started it themselves)
//                         gets its person's orchestrator instead, while they have it on: `woodshed-session reply` goes
//                         to whichever is given. One that is on but has never run is named too, with `id: null` and
//                         `notStarted: true`: there is no session yet to read or wait on, only to send to, below
//   POST /orchestrator/messages  {"text", "question"?}: a message to the person's orchestrator, while they have it on.
//                         One that has run is sent it as `/sessions/<id>/messages` would. One that never ran has it held
//                         on the sending session (fleet.holdForOrchestrator), typed in once one runs; a question also
//                         starts one, through the orchestrator's watch and by its When it runs setting (orchestrator.mjs)
//   POST /inbox           {"text", "question"?}: a message for the agent outside Woodshed that started this session or
//                         wrote to it with --inbox, kept until that agent's own sign-in reads it (sessionInbox.mjs);
//                         404 with none. GET /sessions says `inbox: true` when there is one
//   GET  /sessions/<id>   ->  {"session": <summary>}: one of them; 404 for any other
//
// And between a session and the others it reaches: every private session of the same person's (a coding session of
// theirs, never a question from Slack, a review or a QA run), and nobody else's, nor a shared one:
//
//   POST /sessions/<id>/messages   {"text"}  ->  {"sent": true} or {"held": true}: typed in at its prompt as the Chat
//                         tab's message is (fleet.send), headed with who sent it; held while it works, waits in line or
//                         is paused, and typed once it is at its prompt again
//   GET  /sessions/<id>/wait?for=reply|settled  ->  {"session", "deliveredAt", "waiting"?, "noReply"?, "reply"?,
//                         "waitingOnYou"?}: a message the other sends this one while it waits answers it (`reply`:
//                         {text, at}), and is not typed in; a wait on a session that waits on this one answers at once
//                         (`waitingOnYou`). Otherwise it answers once it
//                         is done or needs the person (for=reply: once it worked after what was sent went in, a held
//                         message counting from when it was typed), or stopped, or ran out of memory or stopped answering
//                         since the wait began (`memory`, memoryNotice.mjs); {"waiting": true} after WAIT_MS, to ask
//                         again
//   GET  /sessions/<id>/transcript?limit=<n>&since=<ms>  ->  {"entries": [{role, text, at}]}: what was asked and said,
//                         from its statusd (session/sessionTranscript.mjs), tools left out; 403 once it has seen
//                         production data, which no other session reads. With `memory` when it is out of memory, near
//                         it or not answering, as each summary has it
//   POST /sessions/<id>/stop        stop it, as Stop on the page does
//   POST /sessions/<id>/resume      Resume, with the page's checks (server.mjs's resumeMine)
//   POST /sessions/<id>/rename      {"name"}  as the page's rename; POST /rename names the calling session itself
//
// And the person's open page (pageLayout.mjs), which the calling session arranges for them:
//
//   POST /sessions/show   {"id", "where"?: "beside"|"below"|"replace", "tab"?: "chat"|"tui"|"terminal"|"review"}
//                         ->  {"shown": n, "pages": n}: any session the person can open (the check /s/<id> makes, not
//                         only those reached above), opened beside, below or in place of this session's tile on each of
//                         their pages that shows it; 409 {"off": true} when they turned Let my sessions arrange my page
//                         off on My settings
//
// And the agents beside the calling session's own, in its own container (session/agents.mjs), through the page's own
// route for + Another agent (server.mjs agentAction), with its checks: a helper on the same work, in the same checkout.
//
//   GET  /agents                    ->  {"agents": [...]}: statusd's, each with its id (agent-2 ...) and state
//   POST /agents                    {"prompt", "agent"?, "model"?, "effort"?}  starts one, in the calling session's own
//                                   permission mode (never looser), as + Another agent does
//   POST /agents/<agent-N>/send     {"text"}  typed in at its prompt, held while it works
//   GET  /agents/<agent-N>/transcript?limit=<n>   its conversation, as statusd reads it
//   POST /agents/<agent-N>/stop
//
// And the person's todos (todos/store.mjs), for `woodshed-session todo`: the session acts as its person, and what it adds says
// it came from this session (`source: {kind: 'session', sessionId}`, or `orchestrator` from the person's orchestrator).
//
//   GET  /todos                     ->  {"todos": [...]}: the person's own, open first, as the Todos drawer lists them
//   POST /todos                     {"title", "notes"?, "links"?: [url], "owner"?: login, "project"?}  ->  201
//                                   {"todo"}: the person's own, or with a login another member's; on this session's
//                                   project unless it names another
//   GET  /todos/<id>                ->  {"todo"}: one of the person's own; 404 for any other, as one that does not exist
//   POST /todos/<id>                {"title"?, "notes"?, "project"?, "steps"?}  ->  {"todo"}: as the drawer edits one
//   POST /todos/<id>/steps          {"add": text} | {"index", "text", "done": true|false} | {"index", "text", "remove": true}:
//                                   one step, on the todo as it is now (todos changeStep); 409 when the step at index is no
//                                   longer that text
//   POST /todos/<id>/links          {"url"}     /links/remove {"url"}
//   POST /todos/<id>/hand-over      {"to": login, "note"?}: to another member on People whose Todos are on
//   POST /todos/<id>/done           {"done"?: true|false, "when"?: "now"|"merged"}  ->  {"todo", "whenMerged"?}: done
//                                   now (or opened again with done: false), or with "merged" tied to this session
//                                   (todos linkSession), so the console ticks it once a pull request of this session's
//                                   merges (todos/watch.mjs)
//   POST /todos/<id>/remove         ->  {"removed": id}
//   POST /todos/<id>/start          {"prompt"?, "name"?, "project"?, "agent"?, "model"?, "effort"?, "separate"?}  ->
//                                   201 {"session", "todo"}: a session started as POST /sessions starts one (nested
//                                   under this one, no looser mode), with the todo's prompt (todos/api.mjs, todoPrompt),
//                                   and linked to the todo as Start session on the drawer links it
//
// What a session does to a todo is what its person may do on the Todos drawer, as them: the store's own checks answer.
// All only while the person's Todos switch on My settings is on (viewPrefs.mjs, `todosOn`): off, they answer 404 as
// the Todos routes do, and a todo for another member waits on that member's own switch (409)
//
// A session that has seen production data calls none of these: its token is refused with 403 from the moment it is
// tainted (its words could carry that data to a session with no lockdown, its person's orchestrator above all), and
// `message` refuses it again, should a tainted session ever hold a token that works.
//
// The token is its own, not SESSION_TOKEN, which the app's environment holds (statusd starts the app): it is made
// for each run of a private session at its launch (fleet.mjs), kept here only as its hash, and does nothing once the
// session stops. The session's entrypoint writes it to a file of its own and takes it out of the environment before
// anything starts, so neither statusd nor the app it starts has it. It works on these routes alone, on the session API,
// which no browser reaches: a session's app never has a way to it but reading that file, which it can, as the same
// user in the same container. What the token can do is bounded so: start sessions of its own person's, each checked as
// New session checks its start.
//
// A started session is the person's own, as any of theirs: counted in their limit (waiting in line past it, as one
// from New session does), billed as any, with its own branch and nothing of the starting session's but `startedFrom`.
// Stopping one does nothing to the other. There is no cap of its own: the person's limit is the only one.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import agents from '../shared/agents.cjs';
import { ACTIVE_STATUSES, MESSAGE_FILE_MARK, isAsk, isQa, isReview, prUrlsOf, sessionLink } from './sessions.mjs';
import { shownMemory } from './memoryNotice.mjs';
import { ORCHESTRATOR_TITLE, UNSTARTED_ORCHESTRATOR } from './orchestrator.mjs';
import { projectFor } from './projects.mjs';
import { todoPrompt } from './todos/api.mjs';
import loginsLib from './public/logins.cjs';

export const START_TOKEN_PREFIX = 'wst_';
const MAX_BODY_BYTES = 64 * 1024;
// A first prompt is the whole brief for a session that knows nothing else: room for a long one, not for a dump.
export const MAX_PROMPT_CHARS = 20_000;
const SESSION_PATH_RE = /^\/sessions\/([0-9a-f]{8})(?:\/(messages|wait|transcript|stop|resume|rename))?$/;
const SHOW_PATH = '/sessions/show';
const ORCHESTRATOR_MESSAGES_PATH = '/orchestrator/messages';
const INBOX_PATH = '/inbox';
// Messages one session holds for an orchestrator that has not run: a session that sends more is asking its person.
export const MAX_HELD_FOR_ORCHESTRATOR = 5;
// What a session is told of its person's orchestrator while it is on but has never run.
const UNSTARTED_SUMMARY = Object.freeze({ id: null, title: ORCHESTRATOR_TITLE, status: 'not started', notStarted: true });
const AGENTS_PATH_RE = /^\/agents(?:\/(agent-[2-9])\/(transcript|send|stop))?$/;
const TODOS_PATH = '/todos';
const TODO_PATH_RE = /^\/todos\/([0-9a-f]{8})(?:\/(links|links\/remove|hand-over|done|remove|start|steps))?$/;
// What the Todos routes say when a switch is off (todos/api.mjs), word for word: one for the asker, one for another.
export const TODOS_OFF = 'Todos are off for you: turn them on in My settings';
export const todosOffFor = (login) => `@${login} has Todos off: they turn them on in My settings`;
// statusd types no more in one go (session/statusd.mjs, MAX_SEND_CHARS), less the line that says who sent it.
export const MAX_MESSAGE_CHARS = 7500;
// A wait is answered at least this often, so no proxy in between drops it; the command asks again.
export const WAIT_MS = 4 * 60_000;
// A wait for a reply that never sees the session working, with nothing held for it: what was sent was not taken up.
const NO_REPLY_MS = 90_000;
const WAIT_POLL_MS = 2000;
const SETTLED = new Set(['done', 'needs-you', 'idle']);
// A message from another session is typed whole at most this long: the person watching the TUI sees it go into the
// agent's box as if typed there. A longer one is typed as its start and the path of a file that holds all of it
// (typedMessage), so the box never fills with a wall of text.
export const TYPED_WHOLE_CHARS = 600;
export const TYPED_WHOLE_LINES = 8;
const PREVIEW_CHARS = 300;
const PREVIEW_LINES = 4;

/**
 * A handle typed for a todo's owner, as the People list spells it (GitHub's handles ignore case), or null for one not on
 * it. With no People list (one person's console, or a host's whose list is its own) the handle is taken as typed, as
 * the Todos routes take it (server.mjs, `personLogin`).
 * @param {{view?: () => {members: {login: string}[]}}|null} members
 * @returns {(typed: string) => string|null}
 */
export function peopleSpelling(members) {
  return (typed) => {
    const people = members?.view?.().members.map((m) => m.login) ?? [];
    return people.length ? loginsLib.findLogin(people, typed) : typed;
  };
}

/** @returns {string}  a new start token, handed to the session once and never kept */
export function newStartToken() {
  return `${START_TOKEN_PREFIX}${randomBytes(32).toString('hex')}`;
}

/** @returns {string}  what the console keeps of a start token */
export function startTokenHash(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * @returns {boolean}  whether a session of this kind gets a start token: a person's own, never one that has seen
 *   production data (its prompt could carry that data into a session that has not), nor a question, review or QA run
 */
export function mayStartSessions(session) {
  return Boolean(session.owner) && !session.taintedAt && !isAsk(session) && !isQa(session) && !isReview(session);
}

/**
 * @returns {object|null}  the active session that was handed the start token `given`, tainted since or not: a host routes
 *   the call to its installation by it, which then refuses a tainted one in words of its own. Never a session of a kind
 *   that gets no token (a shared one, a question, a review or QA run), whatever it holds
 */
export function startTokenHolder(given, sessions) {
  if (typeof given !== 'string' || !given.startsWith(START_TOKEN_PREFIX)) return null;
  const hash = Buffer.from(startTokenHash(given));
  return sessions.find((s) => ACTIVE_STATUSES.has(s.status) && typeof s.startTokenHash === 'string'
    && s.startTokenHash.length === hash.length && timingSafeEqual(Buffer.from(s.startTokenHash), hash)
    && mayStartSessions({ ...s, taintedAt: null })) ?? null;
}

/** @returns {object|null}  the active session whose start token `given` is, and that may use it */
export function sessionForStartToken(given, sessions) {
  const holder = startTokenHolder(given, sessions);
  return holder && mayStartSessions(holder) ? holder : null;
}

/**
 * What is typed into session `to` for a message from session `from`: a line that says who sent it and how to answer, its
 * page's link, then the message. One longer than TYPED_WHOLE_CHARS or TYPED_WHOLE_LINES is typed as its start and the
 * path of a file in `to`'s uploads that holds all of it, which the console saves there as it types it (fleet.mjs,
 * `whole`, in place of MESSAGE_FILE_MARK), and types whole only where the session cannot save it. The Chat tab reads
 * the same shape back (chatThread.cjs, sessionMessage), to draw it as the other session's, not the person's.
 * @returns {{text: string, whole?: string, fileName?: string}}
 */
export function typedMessage({ from, to, said, publicUrl, linkQuery = null }) {
  const named = `session ${from.id} "${text(from.title, 80) ?? ''}"`;
  const head = to.startedFrom === from.id
    ? `[Message from ${named}, which started this session. Answer it with: woodshed-session reply "<answer>"]`
    : `[Message from ${named}, ${from.startedFrom === to.id ? 'which this session started' : 'another session of your person\'s'}. Answer it with: woodshed-session send ${from.id} "<answer>"]`;
  // A line of its own, so the link stands clear of brackets and commas in a terminal that makes it clickable.
  const top = publicUrl ? `${head}\nIts page: ${sessionLink(publicUrl, from.id, linkQuery)}` : head;
  const whole = `${top}\n\n${said}`;
  const lines = said.split('\n');
  if (said.length <= TYPED_WHOLE_CHARS && lines.length <= TYPED_WHOLE_LINES) return { text: whole };
  let start = lines.slice(0, PREVIEW_LINES).join('\n');
  if (start.length > PREVIEW_CHARS) {
    const cut = start.slice(0, PREVIEW_CHARS);
    start = cut.slice(0, Math.max(cut.lastIndexOf(' '), PREVIEW_CHARS / 2)).trimEnd();
  }
  return {
    text: `${top}\n\n${start.trimEnd()} …\n\n(The whole message, ${said.length} characters, is in ${MESSAGE_FILE_MARK}: read all of it before you answer.)`,
    whole,
    fileName: `message-from-${from.id}.md`,
  };
}

/** @returns {boolean}  whether the path is one of these routes */
export function isStartsPath(pathname) {
  return pathname === '/sessions' || pathname === SHOW_PATH || pathname === TODOS_PATH || TODO_PATH_RE.test(pathname) || pathname === ORCHESTRATOR_MESSAGES_PATH || pathname === INBOX_PATH || pathname === '/rename' || SESSION_PATH_RE.test(pathname) || AGENTS_PATH_RE.test(pathname);
}

const text = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);

/**
 * What another session sees of one: enough to tell how it is doing and where to open it. Of a session that has seen
 * production data, nothing its agent wrote: its last message could carry that data to a session with no lockdown, as its
 * conversation could (the transcript route refuses it). `error` and `stopReason` are the console's own words.
 */
export function startedSummary(s, { publicUrl, linkQuery = null }) {
  const tainted = Boolean(s.taintedAt);
  return {
    id: s.id, title: text(s.title, 200), status: s.status, state: s.state ?? null, project: s.project ?? null, branch: s.branch ?? null,
    agent: agents.agentOfSession(s), prUrl: s.prUrl ?? null, lastMessage: tainted ? null : text(s.lastMessage?.text, 500),
    // What its finished turn waits on: the question its last message leaves with its person, and the jobs its shells still run. Its
    // agent wrote both, so none of a tainted session's.
    asks: s.state === 'done' && s.asks === true,
    shells: s.state === 'done' && Number.isInteger(s.shells) ? s.shells : 0,
    question: tainted || s.state !== 'done' ? null : text(s.question, 200),
    jobs: tainted || s.state !== 'done' || !Array.isArray(s.jobs) ? [] : s.jobs.slice(0, 3),
    ...(tainted ? { tainted: true } : {}),
    ...(s.startedApart ? { separate: true } : {}),
    createdAt: s.createdAt ?? null, startedAt: s.startedAt ?? null, stoppedAt: s.stoppedAt ?? null, stopReason: text(s.stopReason, 200),
    error: text(s.error, 300), url: sessionLink(publicUrl, s.id, linkQuery),
    // Out of memory, near it, or not answering (memoryNotice.mjs), in the console's own words: null when none of them.
    memory: shownMemory(s),
  };
}

function reply(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) return { tooLarge: true };
  }
  try {
    const body = JSON.parse(raw || '{}');
    return body && typeof body === 'object' && !Array.isArray(body) ? { body } : { bad: true };
  } catch {
    return { bad: true };
  }
}

/**
 * @param {{fleet: {sessions: () => object[], find: (id: string) => object|null},
 *          config: {publicUrl: string, linkQuery?: object|null},
 *          startMine: (login: string, body: object) => Promise<{status: number, body: object}>,
 *          orchestratorOf?: (login: string) => object|null,
 *          allowed?: (login: string) => Promise<boolean>|boolean, canWrite?: (login: string) => Promise<boolean>|boolean}} deps
 *   `startMine` is New session's own start, with its checks (server.mjs); `allowed` whether the person may still use
 *   the console, and `canWrite` whether GitHub still lets them write to the console's repo, as a command line token's
 *   person must (cliSignIn.mjs, createWriteAccess). New session's project check asks nothing of the default project,
 *   whose writers the page's sign-in rechecks every hour: a session's start must ask it here. `show` is the page's
 *   arrangement (server.mjs showOnPage): (login, caller, body) => {status, body}. `orchestratorOf` is the person's
 *   orchestrator session while they have it on (orchestrator.mjs sessionOf), or null; `orchestratorOn` whether they have it
 *   on, run or not. `todos` is the console's todos (todos/store.mjs), or null where it keeps none, and
 *   `todosOn` a person's Todos switch (viewPrefs.mjs). `memberLogin` is a
 *   handle as the People list spells it, or null for one not on it: a todo for another person goes to that spelling,
 *   which the store compares exactly, and never to someone not on the list (none: taken as typed). `prView` is the
 *   pull request chips' last read of one (prChips.mjs); `inbox` is sessionInbox.mjs's: a session tied to a todo with when: merged leaves out its
 *   pull requests merged already
 */
export function createSessionStarts({
  fleet, config, startMine, resumeMine = null, statusd = null, agentAction = null, show = null, allowed = () => true, canWrite = () => true,
  orchestratorOf = () => null, orchestratorOn = () => false, todos = null, memberLogin = null, todosOn = () => true, prView = () => null, inbox = null,
  waitMs = WAIT_MS, pollMs = WAIT_POLL_MS, noReplyMs = NO_REPLY_MS, now = Date.now,
}) {
  const summary = (s) => startedSummary(s, { publicUrl: config.publicUrl, linkQuery: config.linkQuery ?? null });

  // The waits open now, one for each session waiting and the session it waits on (waitKey): a session may wait on two
  // at once (two send --wait in the background), and a reply from either answers its own.
  const waits = new Map();
  const waitKey = (waiter, target) => `${waiter}>${target}`;

  function startedBy(session) {
    return fleet.sessions().filter((s) => s.startedFrom === session.id && s.owner === session.owner && !s.startedApart).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function handle(req, res) {
    const pathname = new URL(req.url, 'http://console').pathname;
    // A browser's call: nothing but a session's own program calls these, and a page could only ride on a cookie.
    if (req.headers.origin) {
      req.resume();
      console.warn('sessionStarts: refused, a browser\'s call', { pathname });
      return reply(res, 403, { error: 'not from a browser' });
    }
    const given = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const session = sessionForStartToken(given, fleet.sessions());
    const holder = session ? null : startTokenHolder(given, fleet.sessions());
    if (holder?.taintedAt) {
      req.resume();
      console.warn('sessionStarts: refused, the session has seen production data', { from: holder.id, pathname });
      return reply(res, 403, { error: 'this session has seen production data: it sends nothing to, and starts nothing in, another session. Ask your person here' });
    }
    if (!session) {
      req.resume();
      console.warn('sessionStarts: refused, no running session has that start token', { pathname });
      return reply(res, 401, { error: 'this session cannot start sessions: its start token is not one the console knows, or the session stopped' });
    }
    const agentPath = AGENTS_PATH_RE.exec(pathname);
    if (agentPath) return ownAgents(req, res, session, agentPath);
    if (pathname === TODOS_PATH) return personsTodos(req, res, session);
    const todoPath = TODO_PATH_RE.exec(pathname);
    if (todoPath) return personsTodo(req, res, session, todoPath[1], todoPath[2] ?? null);
    if (pathname === '/rename') {
      if (req.method !== 'POST') return notFound(req, res);
      const read = await readJson(req);
      if (read.tooLarge || read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
      return rename(res, session, session, read.body);
    }
    if (pathname === SHOW_PATH) {
      if (req.method !== 'POST') return notFound(req, res);
      if (!show) {
        req.resume();
        return reply(res, 404, { error: 'this console cannot arrange a page from a session' });
      }
      if (!(await allowed(session.owner)) || !(await canWrite(session.owner))) {
        req.resume();
        console.log('sessionStarts: refused', { from: session.id, action: 'show', why: 'no longer allowed' });
        return reply(res, 403, { error: `@${session.owner} can no longer use this console, or no longer writes to its repo` });
      }
      const read = await readJson(req);
      if (read.tooLarge) return reply(res, 413, { error: 'too large' });
      if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
      const answer = await show(session.owner, session, read.body);
      return reply(res, answer.status, answer.body);
    }
    if (pathname === '/sessions') {
      if (req.method === 'GET') {
        req.resume();
        const starter = session.startedFrom ? reached(session, session.startedFrom) : null;
        const orchestrator = starter ? null : orchestratorFor(session);
        const unstarted = !starter && !orchestrator && orchestratorUnstarted(session);
        const all = new URL(req.url, 'http://console').searchParams.get('all') === '1';
        return reply(res, 200, {
          sessions: (all ? allOf(session) : startedBy(session)).map(summary), startedFrom: starter ? summary(starter) : null,
          orchestrator: orchestrator ? summary(orchestrator) : unstarted ? UNSTARTED_SUMMARY : null,
          ...(inbox?.has(session) ? { inbox: true } : {}),
        });
      }
      if (req.method !== 'POST') return notFound(req, res);
      const read = await readJson(req);
      if (read.tooLarge) return reply(res, 413, { error: 'too large' });
      if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
      return start(res, session, read.body);
    }
    if (pathname === INBOX_PATH) {
      if (req.method !== 'POST') return notFound(req, res);
      if (!(await allowed(session.owner)) || !(await canWrite(session.owner))) {
        req.resume();
        console.log('sessionStarts: refused', { from: session.id, action: 'inbox', why: 'no longer allowed' });
        return reply(res, 403, { error: `@${session.owner} can no longer use this console, or no longer writes to its repo` });
      }
      const read = await readJson(req);
      if (read.tooLarge) return reply(res, 413, { error: 'too large' });
      if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
      return leaveInInbox(res, session, read.body);
    }
    if (pathname === ORCHESTRATOR_MESSAGES_PATH) {
      if (req.method !== 'POST') return notFound(req, res);
      if (!(await allowed(session.owner)) || !(await canWrite(session.owner))) {
        req.resume();
        console.log('sessionStarts: refused', { from: session.id, action: 'orchestrator message', why: 'no longer allowed' });
        return reply(res, 403, { error: `@${session.owner} can no longer use this console, or no longer writes to its repo` });
      }
      const read = await readJson(req);
      if (read.tooLarge) return reply(res, 413, { error: 'too large' });
      if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
      // Read again here: one may have started since this session's GET /sessions.
      const orchestrator = orchestratorFor(session);
      if (orchestrator) return message(res, session, orchestrator, read.body);
      if (!orchestratorUnstarted(session)) return reply(res, 404, { error: 'your person has no orchestrator on: ask your person here, and end your turn' });
      return holdForOrchestrator(res, session, read.body);
    }
    const [, id, action = null] = SESSION_PATH_RE.exec(pathname);
    const other = reached(session, id);
    if (!other) {
      req.resume();
      return reply(res, 404, { error: `no session ${id} of your person's that another session may reach` });
    }
    const wants = action === null || action === 'wait' || action === 'transcript' ? 'GET' : 'POST';
    if (req.method !== wants) return notFound(req, res);
    if (wants === 'GET') req.resume();
    const query = new URL(req.url, 'http://console').searchParams;
    if (action === null) return reply(res, 200, { session: summary(other) });
    if (action === 'wait') return wait(res, session, other, query.get('for') === 'reply' ? 'reply' : 'settled');
    if (action === 'transcript') return transcript(res, session, other, query);
    if (!(await allowed(session.owner)) || !(await canWrite(session.owner))) {
      req.resume();
      console.log('sessionStarts: refused', { from: session.id, to: other.id, action, why: 'no longer allowed' });
      return reply(res, 403, { error: `@${session.owner} can no longer use this console, or no longer writes to its repo` });
    }
    if (action === 'stop') {
      req.resume();
      if (!ACTIVE_STATUSES.has(other.status)) return reply(res, 200, { session: summary(other) });
      await fleet.stop(other, `stopped by session ${session.id}`, { by: session.owner });
      console.log('sessionStarts: session stopped', { from: session.id, id: other.id });
      return reply(res, 200, { session: summary(fleet.find(other.id) ?? other) });
    }
    if (action === 'resume') {
      req.resume();
      if (!resumeMine) return reply(res, 404, { error: 'this console cannot resume a session from another' });
      if (ACTIVE_STATUSES.has(other.status)) return reply(res, 200, { session: summary(other) });
      const answer = await resumeMine(session.owner, other.id);
      console.log('sessionStarts: resume', { from: session.id, id: other.id, status: answer.status });
      return reply(res, answer.status, answer.status === 201 ? { session: summary(fleet.find(other.id) ?? other) } : answer.body);
    }
    const read = await readJson(req);
    if (read.tooLarge) return reply(res, 413, { error: 'too large' });
    if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
    if (action === 'rename') return rename(res, session, other, read.body);
    return message(res, session, other, read.body);
  }

  // A todo as the session's person may see it, in every answer: the sessions linked to it that are theirs alone, as
  // the drawer shows those they may open (todos/api.mjs withSessions), and never the pull requests that ticked it, the
  // console's own record. A todo handed over keeps its earlier owner's sessions, which may be private to them.
  function todoShown(todo, login) {
    const { tickedPrs, ...shown } = todo;
    return { ...shown, sessions: todo.sessions.filter((id) => loginsLib.sameLogin(fleet.find(id)?.owner ?? null, login)) };
  }

  // The person's todos, as the session's person: listed, and added to with the session (or orchestrator) as the source.
  // Both ask whether the person may still use the console and still writes to its repo: a former member's session that
  // runs on reads none. Both answer only while the person's Todos switch is on, as the Todos routes do. A session whose lockdown started, or that was tainted, while its call was on its way
  // (the access checks, a body sent slowly) adds nothing: it is asked again right before the add, as the fleet sees it.
  async function personsTodos(req, res, session) {
    if (!todos) {
      req.resume();
      return reply(res, 404, { error: 'this console keeps no todos' });
    }
    const login = session.owner;
    if (req.method !== 'GET' && req.method !== 'POST') return notFound(req, res);
    if (!(await allowed(login)) || !(await canWrite(login))) {
      req.resume();
      console.log('sessionStarts: refused', { from: session.id, action: req.method === 'GET' ? 'todo list' : 'todo', why: 'no longer allowed' });
      return reply(res, 403, { error: `@${login} can no longer use this console, or no longer writes to its repo` });
    }
    if (!(await todosOn(login))) {
      req.resume();
      return reply(res, 404, { error: TODOS_OFF, off: true });
    }
    if (req.method === 'GET') {
      req.resume();
      return reply(res, 200, { todos: todos.list(login).map((t) => todoShown(t, login)) });
    }
    const read = await readJson(req);
    if (read.tooLarge) return reply(res, 413, { error: 'too large' });
    if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
    if (lockedNow(session)) {
      console.warn('sessionStarts: refused, the session has seen production data', { from: session.id, action: 'todo', locking: true });
      return reply(res, 403, { error: 'this session has seen production data: it adds no todo. Ask your person here' });
    }
    const body = read.body;
    // Another person's: as People spells them, so they see it, only someone on People, and only while their own Todos
    // switch is on. Never the team's: a todo is always a person's.
    let owner = login;
    if (body.owner !== undefined && body.owner !== null) {
      if (typeof body.owner !== 'string' || !body.owner.trim()) return reply(res, 400, { error: 'owner is a GitHub handle' });
      const typed = body.owner.trim().replace(/^@/, '').slice(0, 39);
      const member = typed.toLowerCase() === login.toLowerCase() ? login : memberLogin ? await memberLogin(typed) : typed;
      if (!member) {
        console.log('sessionStarts: todo refused', { from: session.id, why: 'not on People' });
        return reply(res, 400, { error: `@${typed} is not on this console's People list` });
      }
      if (member !== login && !(await todosOn(member))) {
        console.log('sessionStarts: todo refused', { from: session.id, why: 'their Todos are off' });
        return reply(res, 409, { error: todosOffFor(member) });
      }
      owner = member;
    }
    try {
      const todo = todos.add({
        by: login, owner, title: body.title, notes: body.notes, links: body.links,
        // A session on the default project may carry no project of its own: it is that project's.
        project: typeof body.project === 'string' && body.project ? body.project : session.project ?? (projectFor(config, session).name || null),
        source: { kind: session.orchestrator ? 'orchestrator' : 'session', sessionId: session.id },
      });
      console.log('sessionStarts: todo added', { from: session.id, id: todo.id, owner: todo.owner, orchestrator: Boolean(session.orchestrator) });
      return reply(res, 201, { todo: todoShown(todo, login) });
    } catch (err) {
      if (!err?.shown) throw err;
      console.log('sessionStarts: todo refused', { from: session.id, why: err.message });
      return reply(res, err.status ?? 400, { error: err.message });
    }
  }

  // A todo of the person's own, as the session's person: anything the Todos drawer does to one (todos/api.mjs), and
  // done once a pull request of this session's merges. The same checks as an add: the person still on People and
  // writing to the repo, their Todos on, and no session that has seen production data, asked again right before the
  // change. A todo of anyone else answers 404, as one that does not exist.
  async function personsTodo(req, res, session, id, action) {
    const wants = action === null && req.method === 'GET' ? 'GET' : 'POST';
    if (req.method !== wants) return notFound(req, res);
    if (!todos) {
      req.resume();
      return reply(res, 404, { error: 'this console keeps no todos' });
    }
    const login = session.owner;
    const what = `todo ${action ?? (wants === 'GET' ? 'get' : 'edit')}`;
    if (!(await allowed(login)) || !(await canWrite(login))) {
      req.resume();
      console.log('sessionStarts: refused', { from: session.id, action: what, why: 'no longer allowed' });
      return reply(res, 403, { error: `@${login} can no longer use this console, or no longer writes to its repo` });
    }
    if (!(await todosOn(login))) {
      req.resume();
      return reply(res, 404, { error: TODOS_OFF, off: true });
    }
    const refuse = (err) => {
      if (!err?.shown) throw err;
      console.log('sessionStarts: todo change refused', { from: session.id, id, action: what, why: err.message });
      return reply(res, err.status ?? 400, { error: err.message });
    };
    if (wants === 'GET') {
      req.resume();
      try {
        return reply(res, 200, { todo: todoShown(todos.get(id, login), login) });
      } catch (err) {
        return refuse(err);
      }
    }
    const read = await readJson(req);
    if (read.tooLarge) return reply(res, 413, { error: 'too large' });
    if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
    const body = read.body;
    if (lockedNow(session)) {
      console.warn('sessionStarts: refused, the session has seen production data', { from: session.id, action: what, locking: true });
      return reply(res, 403, { error: 'this session has seen production data: it changes no todo. Ask your person here' });
    }
    try {
      let todo;
      switch (action) {
        case null: todo = todos.update(id, login, body); break;
        case 'steps': todo = todos.changeStep(id, login, body); break;
        case 'links': todo = todos.addLink(id, login, body.url); break;
        case 'links/remove': todo = todos.removeLink(id, login, body.url); break;
        case 'hand-over': {
          todos.get(id, login);
          if (typeof body.to !== 'string' || !body.to.trim()) return reply(res, 400, { error: 'to is a GitHub handle' });
          const typed = body.to.trim().replace(/^@/, '').slice(0, 39);
          const member = memberLogin ? await memberLogin(typed) : typed;
          if (!member) return reply(res, 400, { error: `@${typed} is not on this console's People list` });
          if (!(await todosOn(member))) return reply(res, 409, { error: todosOffFor(member) });
          if (lockedNow(session)) return reply(res, 403, { error: 'this session has seen production data: it changes no todo. Ask your person here' });
          todo = todos.handOver(id, login, member, { note: body.note ?? '' });
          break;
        }
        case 'done': {
          const done = body.done ?? true;
          if (typeof done !== 'boolean') return reply(res, 400, { error: 'done is true or false' });
          const when = body.when ?? 'now';
          if (when !== 'now' && when !== 'merged') return reply(res, 400, { error: 'when is now or merged' });
          if (when === 'merged') {
            if (!done) return reply(res, 400, { error: 'when: merged is for done: true' });
            const current = todos.get(id, login);
            if (current.doneAt) return reply(res, 200, { todo: todoShown(current, login) });
            // Its pull requests merged already never tick it: only one merged from now on, the todo's own.
            const now = fleet.find(session.id) ?? session;
            const skipPrs = prUrlsOf(now).filter((url) => prView(url)?.state === 'merged');
            todo = todos.linkSession(id, login, session.id, { skipPrs, what: 'tied a session to it, done when its pull request merges' });
            console.log('sessionStarts: todo tied to the session, done when its pull request merges', { from: session.id, id });
            return reply(res, 200, { todo: todoShown(todo, login), whenMerged: true });
          }
          // The history says a session did it, never which: a later owner reads it, and the session is this person's alone.
          todo = todos.setDone(id, login, done, done ? { why: 'a session marked it done' } : {});
          break;
        }
        case 'remove': {
          const removed = todos.remove(id, login);
          console.log('sessionStarts: todo changed', { from: session.id, id, action: what });
          return reply(res, 200, removed);
        }
        case 'start': {
          const current = todos.get(id, login);
          const answer = await startFrom(session, {
            ...body,
            prompt: todoPrompt(current, typeof body.prompt === 'string' ? body.prompt : ''),
            name: typeof body.name === 'string' && body.name.trim() ? body.name : current.title.slice(0, 80),
            project: typeof body.project === 'string' && body.project ? body.project : current.project ?? undefined,
          });
          if (answer.status !== 201) return reply(res, answer.status, answer.body);
          let linked;
          try {
            linked = todos.linkSession(id, login, answer.body.session.id);
          } catch (err) {
            // Handed over or removed while the session launched: it runs all the same, and its id is not lost.
            if (!err?.shown) throw err;
            console.log('sessionStarts: session started, the todo not linked', { from: session.id, id, session: answer.body.session.id, why: err.message });
            return reply(res, 201, { ...answer.body, todo: null, notLinked: `started, but not linked to the todo: ${err.message}` });
          }
          console.log('todos: session started from a todo', { login, todo: id, session: answer.body.session.id, from: session.id });
          return reply(res, 201, { ...answer.body, todo: todoShown(linked, login) });
        }
        default: return notFound(req, res);
      }
      console.log('sessionStarts: todo changed', { from: session.id, id, action: what });
      return reply(res, 200, { todo: todoShown(todo, login) });
    } catch (err) {
      return refuse(err);
    }
  }

  /** @returns {boolean}  tainted, or its lockdown under way (fleet.isLocked), as the fleet sees the session now */
  function lockedNow(session) {
    const now = fleet.find(session.id) ?? session;
    return Boolean(now.taintedAt) || Boolean(fleet.isLocked?.(now));
  }

  // The calling session's own agents, through the page's route (agentAction), which answers with statusd's reply.
  async function ownAgents(req, res, session, [, agentId = null, action = null]) {
    if (!agentAction) {
      req.resume();
      return reply(res, 404, { error: 'this console cannot start agents from a session' });
    }
    const route = [undefined, session.id, agentId ?? undefined, action ?? undefined];
    const login = session.owner;
    if (req.method === 'GET' && (!agentId || action === 'transcript')) {
      req.resume();
      return agentAction(req, res, route, login);
    }
    if (req.method !== 'POST' || action === 'transcript') return notFound(req, res);
    if (!(await allowed(login)) || !(await canWrite(login))) {
      req.resume();
      console.log('sessionStarts: refused', { from: session.id, action: `agents ${action ?? 'start'}`, why: 'no longer allowed' });
      return reply(res, 403, { error: `@${login} can no longer use this console, or no longer writes to its repo` });
    }
    const read = await readJson(req);
    if (read.tooLarge) return reply(res, 413, { error: 'too large' });
    if (read.bad) return reply(res, 400, { error: 'the body must be a JSON object' });
    const body = read.body;
    if (!agentId) {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) return reply(res, 400, { error: 'give the agent its first prompt: what to do, and what to answer with' });
      // A helper is claude or codex, as + Another agent offers. As loose as the calling session, never looser, by the
      // rule a session it starts gets (shared/agents.cjs, modeForStartedSession).
      const agent = body.agent === 'codex' ? 'codex' : 'claude';
      const permissionMode = agents.modeForStartedSession(agents.agentOfSession(session), session.options?.permissionMode || 'auto', agent);
      console.log('sessionStarts: agent asked for', { from: session.id, agent, permissionMode });
      return agentAction(req, res, route, login, { body: {
        agent, model: typeof body.model === 'string' ? body.model : '', effort: typeof body.effort === 'string' ? body.effort : '',
        permissionMode, prompt: `[From this session's own agent]\n\n${prompt}`,
      } });
    }
    if (action === 'stop') return agentAction(req, res, route, login, { body: {} });
    const said = typeof body.text === 'string' ? body.text.trim() : '';
    if (!said) return reply(res, 400, { error: 'nothing to send' });
    if (said.length > MAX_MESSAGE_CHARS) return reply(res, 400, { error: `too long: at most ${MAX_MESSAGE_CHARS} characters in one message` });
    return agentAction(req, res, route, login, { body: { text: `[Message from this session's own agent]\n\n${said}` } });
  }

  function rename(res, from, session, body) {
    try {
      fleet.rename(session, typeof body.name === 'string' ? body.name : '');
    } catch (err) {
      if (!err?.shown) throw err;
      return reply(res, 400, { error: err.message });
    }
    console.log('sessionStarts: session renamed', { from: from.id, id: session.id });
    return reply(res, 200, { session: summary(session) });
  }

  function notFound(req, res) {
    req.resume();
    return reply(res, 404, { error: 'not found' });
  }

  /**
   * @returns {object|null}  the session `id`, when it is another private session of the same person's: never anyone
   *   else's, a shared one, a question from Slack, a review or a QA run
   */
  function reached(from, id) {
    const other = fleet.find(id);
    if (!other || !other.owner || other.owner !== from.owner || other.id === from.id) return null;
    return isAsk(other) || isQa(other) || isReview(other) ? null : other;
  }

  /**
   * @returns {object|null}  the person's orchestrator, for a session of theirs to reply to: while they have it on, and
   *   only one `reached` reaches (their own private session), never the orchestrator itself, nor any session's but theirs
   */
  function orchestratorFor(from) {
    if (from.orchestrator || from.taintedAt) return null;
    const orchestrator = orchestratorOf(from.owner);
    if (!orchestrator?.orchestrator) return null;
    return reached(from, orchestrator.id);
  }

  /** @returns {boolean}  whether the person has their orchestrator on with none on the list: it has never run */
  function orchestratorUnstarted(from) {
    if (from.orchestrator || from.taintedAt) return false;
    return Boolean(orchestratorOn(from.owner)) && !orchestratorOf(from.owner);
  }

  // To an orchestrator that has never run: kept on the sender, and typed in, in the order sent, once one runs
  // (orchestrator.mjs, deliverHeld). A question is noted as asked of it, which the orchestrator's watch takes to start
  // one, as its When it runs setting allows; until then the rail shows the sender as asking.
  function holdForOrchestrator(res, from, body) {
    const said = typeof body.text === 'string' ? body.text.trim() : '';
    if (!said) return reply(res, 400, { error: 'nothing to send' });
    if (said.length > MAX_MESSAGE_CHARS) return reply(res, 400, { error: `too long: at most ${MAX_MESSAGE_CHARS} characters in one message` });
    if ((from.forOrchestrator?.length ?? 0) >= MAX_HELD_FOR_ORCHESTRATOR) {
      console.log('sessionStarts: refused', { from: from.id, action: 'orchestrator message', why: 'too many held' });
      return reply(res, 429, { error: `${MAX_HELD_FOR_ORCHESTRATOR} messages already wait for your person's orchestrator, which has not run yet: ask your person here, and end your turn` });
    }
    const asks = body.question === true;
    const typed = typedMessage({ from, to: { id: UNSTARTED_ORCHESTRATOR }, said, publicUrl: config.publicUrl, linkQuery: config.linkQuery ?? null });
    const at = new Date(now()).toISOString();
    fleet.holdForOrchestrator(from, { at, said, text: typed.text, whole: typed.whole ?? null, fileName: typed.fileName ?? null, question: asks });
    if (asks) fleet.noteQuestion?.(from, { to: UNSTARTED_ORCHESTRATOR });
    console.log('sessionStarts: message', { from: from.id, to: UNSTARTED_ORCHESTRATOR, chars: said.length, outcome: 'held for an orchestrator that has not run', question: asks });
    return reply(res, 200, { sentAt: at, held: true, notStarted: true, session: UNSTARTED_SUMMARY });
  }

  /** @returns {object[]}  every private session of the person's but this one, newest first */
  function allOf(session) {
    return fleet.sessions().filter((s) => s.owner === session.owner && reached(session, s.id))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // For the agent outside Woodshed this session answers to: which one is the console's record, never the body's to say.
  function leaveInInbox(res, from, body) {
    const said = typeof body.text === 'string' ? body.text.trim() : '';
    if (!said) return reply(res, 400, { error: 'nothing to send' });
    if (said.length > MAX_MESSAGE_CHARS) return reply(res, 400, { error: `too long: at most ${MAX_MESSAGE_CHARS} characters in one message` });
    if (!inbox) return reply(res, 404, { error: 'this console keeps no inbox for an agent outside' });
    const asks = body.question === true;
    try {
      const { at } = inbox.post(from.id, { text: said, question: asks });
      if (asks) fleet.noteQuestion?.(from, { to: 'inbox' });
      return reply(res, 200, { sentAt: at, inbox: true });
    } catch (err) {
      if (!err?.shown) throw err;
      console.log('sessionStarts: refused', { from: from.id, action: 'inbox', status: err.status });
      return reply(res, err.status, { error: err.message });
    }
  }

  async function message(res, from, to, body) {
    // Never reached: a tainted session's token is refused above. Kept so no later route to here forgets it.
    if (from.taintedAt) {
      console.warn('sessionStarts: refused, the session has seen production data', { from: from.id, to: to.id });
      return reply(res, 403, { error: 'this session has seen production data: it sends nothing to another session' });
    }
    const said = typeof body.text === 'string' ? body.text.trim() : '';
    if (!said) return reply(res, 400, { error: 'nothing to send' });
    if (said.length > MAX_MESSAGE_CHARS) return reply(res, 400, { error: `too long: at most ${MAX_MESSAGE_CHARS} characters in one message` });
    // Who it is from, and how to answer, on a line of its own: the session reading it, and the person in its Chat tab,
    // tell it from what the person typed. A long one is typed short, naming a file that holds all of it.
    const typed = typedMessage({ from, to, said, publicUrl: config.publicUrl, linkQuery: config.linkQuery ?? null });
    // `to` is waiting on `from` (send --wait, wait): this is its answer, handed to that wait, not typed in behind it.
    // Typed in, it would be held until that wait's turn ends, and that wait would never end.
    // A message to a session that asked a question answers it (fleet.send, or below for one handed to its wait); one sent
    // as a question (`question: true`, woodshed-session reply --question) leaves its sender waiting for an answer, which
    // the rail says.
    const asks = body.question === true;
    const waiting = waits.get(waitKey(to.id, from.id));
    const at = new Date(now()).toISOString();
    if (waiting && waiting.answer({ text: said, at, typed })) {
      fleet.noteMessage?.({ from, to, text: said, question: asks });
      fleet.clearQuestion?.(to);
      if (asks) fleet.noteQuestion?.(from, { to: to.id });
      console.log('sessionStarts: message', { from: from.id, to: to.id, chars: said.length, outcome: 'answered a wait', question: asks });
      return reply(res, 200, { sentAt: at, sent: true, answeredWait: true, session: summary(to) });
    }
    const outcome = await fleet.send(to, typed.text, typed);
    // Noted as sent, held ones too (`queued`: typed in once the other is at its prompt), for Details' history of what was
    // sent. Left in its box unsent (409 below): not sent yet, and a send again would list it twice.
    if (outcome !== 'in-box') fleet.noteMessage?.({ from, to, text: said, question: asks, unconfirmed: outcome === 'unknown' });
    if (asks && outcome !== 'in-box') fleet.noteQuestion?.(from, { to: to.id });
    console.log('sessionStarts: message', { from: from.id, to: to.id, chars: said.length, outcome, question: asks });
    if (outcome === 'in-box') return reply(res, 409, { error: 'it went into the session\'s box but was not sent: a prompt came up as it was typed, which the person answers in its TUI tab' });
    return reply(res, 200, { sentAt: new Date(now()).toISOString(), ...(outcome === 'queued' ? { held: true } : { sent: true }), ...(outcome === 'unknown' ? { unknown: true } : {}), session: summary(to) });
  }

  // The console's own reads of its statusd (fleet.readStatus, every few seconds) keep `state`: this watches it. For a
  // reply, only work after what was sent went in counts: a message held while the session worked goes in once that turn
  // is over, and the turn it was held behind is not its answer. `deliveredAt` says from when, for the caller's read.
  async function wait(res, waiter, session, mode) {
    const id = session.id;
    // Each the other's: answered now, or both would wait for a reply neither can give.
    if (waits.has(waitKey(id, waiter.id))) {
      console.log('sessionStarts: wait answered at once, the other session waits on this one', { from: waiter.id, id });
      return reply(res, 200, { session: summary(session), waitingOnYou: true });
    }
    // One open wait for each pair: a reply from the session it waits on answers it (message, above). A second wait of the
    // same session on the same one takes its place.
    let replied = null;
    let wake = null;
    let closed = false;
    // A reply is taken only while the waiting command is still there to print it: once it went, the message is typed in
    // as any other (message, above), not lost to a wait nobody reads.
    const entry = {
      target: id,
      answer: (r) => {
        if (closed || res.destroyed || res.writableEnded) return false;
        replied = r;
        wake?.();
        return true;
      },
    };
    waits.set(waitKey(waiter.id, id), entry);
    // The request's own 'close' comes once its body is read; the response's, before it is sent, means the caller went.
    res.on('close', () => {
      if (res.writableFinished) return;
      closed = true;
      wake?.();
    });
    let handed = false;
    try {
      return await waitLoop(res, session, mode, () => replied, () => closed, (resolve) => { wake = resolve; }, () => { handed = true; });
    } finally {
      if (waits.get(waitKey(waiter.id, id)) === entry) waits.delete(waitKey(waiter.id, id));
      // Taken in the same tick its command went: typed in at the session's prompt, as any message, not dropped.
      if (replied && !handed) {
        const outcome = await fleet.send(waiter, replied.typed.text, replied.typed);
        console.log('sessionStarts: message', { from: id, to: waiter.id, chars: replied.text.length, outcome, why: 'its wait went' });
      }
    }
  }

  async function waitLoop(res, session, mode, repliedOf, closedOf, onWake, onHanded) {
    const id = session.id;
    const started = now();
    // statusd's last message is `you` or `claude` (shared/sessionState.mjs), whichever agent it is.
    const lastAt = (s) => (s.lastMessage?.role === 'claude' && s.lastMessage.at ? Date.parse(s.lastMessage.at) : 0);
    let deliveredAt = session.pendingMessages?.length ? null : started;
    let worked = false;
    for (;;) {
      const s = fleet.find(id);
      if (!s) return reply(res, 404, { error: `no session ${id}` });
      // The waiting command went (Ctrl-C, its timeout): nothing to answer.
      if (closedOf()) return res.end();
      if (repliedOf()) {
        onHanded();
        const { text: said, at } = repliedOf();
        return reply(res, 200, { session: summary(s), reply: { text: said, at } });
      }
      const at = deliveredAt === null ? null : new Date(deliveredAt).toISOString();
      if (!ACTIVE_STATUSES.has(s.status)) return reply(res, 200, { session: summary(s), deliveredAt: at });
      // Out of memory or not answering, raised since the wait began: it may never settle, and its person has to hear of it.
      const trouble = shownMemory(s);
      // By when the console raised it: one dated to when its trouble began (not answering) may be older than the wait.
      if (trouble?.word && Date.parse(trouble.notedAt ?? trouble.at) >= started) return reply(res, 200, { session: summary(s), deliveredAt: at, memory: trouble });
      if (s.pendingMessages?.length) {
        deliveredAt = null;
        worked = false;
      } else if (deliveredAt === null) deliveredAt = now();
      if (deliveredAt !== null && (s.state === 'working' || lastAt(s) > deliveredAt)) worked = true;
      const settled = s.status === 'running' && SETTLED.has(s.state) && deliveredAt !== null;
      const since = deliveredAt === null ? null : new Date(deliveredAt).toISOString();
      if (settled && (mode === 'settled' || worked)) return reply(res, 200, { session: summary(s), deliveredAt: since });
      // Sent and gone in, but never seen at work since: it is not coming.
      if (settled && now() - deliveredAt >= noReplyMs) return reply(res, 200, { session: summary(s), deliveredAt: since, noReply: true });
      if (now() - started >= waitMs) return reply(res, 200, { session: summary(s), deliveredAt: since, waiting: true });
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, pollMs);
        onWake(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  async function transcript(res, from, other, query) {
    // What a session that has seen production data said can carry that data: no other session reads it.
    if (other.taintedAt) return reply(res, 403, { error: `session ${other.id} has seen production data: its conversation is read on the console only` });
    const trouble = shownMemory(other);
    if (other.status !== 'running' || !other.endpoint || !statusd) {
      return reply(res, 409, { error: `session ${other.id} is not running${trouble ? `: ${trouble.said.replace(/\.$/, '')}` : ''}. Resume it to read its conversation`, ...(trouble ? { memory: trouble } : {}) });
    }
    const limit = Math.min(Number.parseInt(query.get('limit') ?? '', 10) || 20, 300);
    const since = Date.parse(query.get('since') ?? '');
    let answer;
    try {
      answer = await statusd(other, 'GET', `/transcript?limit=${limit}`);
    } catch (err) {
      console.warn('sessionStarts: transcript not read', { from: from.id, id: other.id, message: String(err?.message ?? err).split('\n')[0] });
      return reply(res, 502, { error: `session ${other.id} did not answer${trouble?.word ? `: ${trouble.said} ${trouble.next}` : ': try again'}`, ...(trouble ? { memory: trouble } : {}) });
    }
    const entries = (answer?.entries ?? [])
      .filter((e) => (e.role === 'user' || e.role === 'assistant') && typeof e.text === 'string' && e.text.trim())
      .filter((e) => Number.isNaN(since) || (e.at && Date.parse(e.at) > since))
      .map((e) => ({ role: e.role, text: e.text, at: e.at ?? null }));
    return reply(res, 200, { entries, ...(trouble ? { memory: trouble } : {}) });
  }

  async function start(res, from, body) {
    const answer = await startFrom(from, body);
    return reply(res, answer.status, answer.body);
  }

  /** @returns {Promise<{status: number, body: object}>}  201 {session}, or the refusal */
  async function startFrom(from, body) {
    const login = from.owner;
    const refuse = (code, why, error) => {
      console.log('sessionStarts: start refused', { from: from.id, owner: login, why });
      return { status: code, body: { error } };
    };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) return refuse(400, 'no prompt', 'give the new session its first prompt: what to do, the context it needs, and what done looks like');
    if (prompt.length > MAX_PROMPT_CHARS) return refuse(400, 'prompt too long', `the prompt is over ${MAX_PROMPT_CHARS} characters`);
    if (!(await allowed(login))) return refuse(403, 'not a member', `@${login} can no longer use this console`);
    if (!(await canWrite(login))) return refuse(403, 'write access gone', `@${login} no longer has write access to the repo on GitHub`);
    // Asked again after the checks above, which wait on others: a session whose lockdown began meanwhile hands no prompt
    // to a session with none.
    if (lockedNow(from)) return refuse(403, 'seen production data', 'this session has seen production data: it starts no session. Ask your person here');
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    if (branch && from.branch && branch === from.branch) return refuse(400, 'same branch', `${branch} is this session's own branch: give the new session one of its own, or none`);
    // Any agent New session offers (shared/agents.cjs), with New session's own checks in startMine: Grok Build and
    // OpenCode only on the person's own sign-in saved for it.
    if (body.agent !== undefined && body.agent !== '' && !agents.isAgent(body.agent)) {
      return refuse(400, 'no such agent', `the agent is one of ${agents.AGENT_IDS.join(', ')}`);
    }
    const agent = body.agent || 'claude';
    // As loose as the starting session, never looser: a mode it was not given, it cannot give. The new session's agent
    // gets the loosest of its own modes that does no more unasked (shared/agents.cjs, modeForStartedSession): Codex's
    // own policy runs commands unasked, so a Codex session started from one that asks before commands is read-only.
    const fromMode = from.options?.permissionMode || 'auto';
    const permissionMode = agents.modeForStartedSession(agents.agentOfSession(from), fromMode, agent);
    if (permissionMode !== fromMode) console.log('sessionStarts: mode tightened for the agent', { from: from.id, fromAgent: agents.agentOfSession(from), fromMode, agent, permissionMode });
    const answer = await startMine(login, {
      prompt, name: typeof body.name === 'string' ? body.name : '', workOn: branch, agent,
      model: typeof body.model === 'string' ? body.model : '', effort: typeof body.effort === 'string' ? body.effort : '', permissionMode,
      project: typeof body.project === 'string' && body.project ? body.project : from.project, startedFrom: from.id,
      ...(body.separate === true ? { startedApart: true } : {}),
    });
    if (answer.status !== 201) {
      console.log('sessionStarts: start refused', { from: from.id, owner: login, why: 'start checks', status: answer.status });
      return { status: answer.status, body: answer.body };
    }
    const started = fleet.find(answer.body.id);
    console.log('sessionStarts: session started', { from: from.id, owner: login, id: answer.body.id, project: started?.project ?? null, status: started?.status ?? null });
    return { status: 201, body: { session: summary(started ?? answer.body) } };
  }

  return {
    isPath: isStartsPath,
    handle,
    /** @returns {boolean}  whether the token is the start token of one of this console's running sessions, a tainted one's too */
    owns: (token) => Boolean(startTokenHolder(token, fleet.sessions())),
    /** @returns {number}  how many waits are open, for the tests */
    openWaits: () => waits.size,
  };
}
