// Each person's todos, and the team's: follow-ups that come out of conversations (Slack, a GitHub issue, a Notion page,
// a session) and would otherwise fall through the cracks. A todo is a line, an owner and any number of links
// (todoLinks.mjs); sessions started from it are linked back, so the todo shows them and a session's card names the
// todo. Kept in the console's state, so it needs no secret store: nothing on a todo is a secret, and its links are
// URLs, never what they point at.
//
// A todo with an owner is that person's alone. One with none is the team's: every member sees it, and anyone may take
// it. Hand over moves one to another person or to the team. Everything that changes a todo goes through here and is
// told to subscribers (`subscribe`), so the pieces that act on a change (a Slack reply in the thread it came from, a
// GitHub issue closed when its session's pull request merges) never edit todos themselves.

import { randomBytes } from 'node:crypto';

import { parseLink } from './todoLinks.mjs';
import logins from './public/logins.cjs';

// A todo's owner as the person, whatever case each side spells the handle in: GitHub's handles ignore case, and
// People keeps its own spelling (logins.cjs). null, the team, is only ever the team.
const sameOwner = (a, b) => (a === null || b === null ? a === b : logins.sameLogin(a, b));

export const MAX_TITLE = 300;
export const MAX_NOTES = 4000;
export const MAX_LINKS = 20;
export const MAX_STEPS = 50;
export const MAX_STEP = 500;
export const MAX_SESSIONS = 20;
// Open ones, for each owner and for the team; done ones do not count.
export const MAX_OPEN = 500;
const MAX_HISTORY = 50;
// A todo done this long ago leaves the list.
export const DONE_KEPT_MS = 30 * 86_400_000;

const ID_RE = /^[0-9a-f]{8}$/;
const SESSION_ID_RE = /^[0-9a-f]{8}$/;
const LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;
// Where a todo came from: the console's own pages, the command line, a session or the orchestrator, Slack or GitHub.
export const SOURCES = ['console', 'cli', 'session', 'orchestrator', 'slack', 'github'];

function shown(message, status = 400) {
  return Object.assign(new Error(message), { shown: true, status });
}

function text(value, max, what, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw shown(`give the todo's ${what}`);
    return '';
  }
  if (typeof value !== 'string') throw shown(`the ${what} is text`);
  const trimmed = value.replace(/\s+$/u, '').replace(/^\s+/u, '');
  if (required && !trimmed) throw shown(`give the todo's ${what}`);
  if (trimmed.length > max) throw shown(`the ${what} is at most ${max} characters`);
  return trimmed;
}

function checkLogin(login, what = 'person') {
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) throw shown(`the ${what} is a GitHub login`);
  return login;
}

/**
 * @param {{state: object, save: () => void}} store
 * @param {{now?: () => number, newId?: () => string}} [options]
 */
export function createTodos(store, { now = Date.now, newId = () => randomBytes(4).toString('hex') } = {}) {
  const subscribers = new Set();

  function all() {
    store.state.todos ??= {};
    return store.state.todos;
  }

  function prune() {
    const cutoff = now() - DONE_KEPT_MS;
    let dropped = 0;
    for (const [id, todo] of Object.entries(all())) {
      if (todo.doneAt && todo.doneAt < cutoff) {
        delete all()[id];
        dropped += 1;
      }
    }
    if (dropped) console.log('todos: done todos taken off the list', { dropped });
    return dropped;
  }

  function canSee(todo, login) {
    return todo.owner === null || sameOwner(todo.owner, login ?? null);
  }

  // system: the console itself acts (a session's pull request merged), not a person, so any todo is in reach.
  function find(id, login, { system = false } = {}) {
    if (!ID_RE.test(String(id ?? ''))) throw shown('no such todo', 404);
    const todo = all()[id];
    // A todo the person may not see answers as one that does not exist.
    if (!todo || (!system && !canSee(todo, login))) throw shown('no such todo', 404);
    return todo;
  }

  function openCount(owner) {
    return Object.values(all()).filter((t) => sameOwner(t.owner, owner) && !t.doneAt).length;
  }

  function note(todo, by, what) {
    todo.history = [...(todo.history ?? []), { at: now(), by: by ?? null, what }].slice(-MAX_HISTORY);
    todo.updatedAt = now();
  }

  function tell(kind, todo, by, extra = {}) {
    const event = { kind, todo: copy(todo), by: by ?? null, at: now(), ...extra };
    for (const fn of subscribers) {
      try {
        fn(event);
      } catch (err) {
        console.error('todos: a subscriber failed', { kind, message: err.message });
      }
    }
  }

  function copy(todo) {
    return structuredClone(todo);
  }

  function linksOf(urls) {
    if (urls === undefined || urls === null) return [];
    if (!Array.isArray(urls)) throw shown('links is a list of URLs');
    if (urls.length > MAX_LINKS) throw shown(`a todo has at most ${MAX_LINKS} links`);
    const seen = new Set();
    const links = [];
    for (const url of urls) {
      const link = parseLink(url);
      if (seen.has(link.url)) continue;
      seen.add(link.url);
      links.push(link);
    }
    return links;
  }

  function stepsOf(steps) {
    if (!Array.isArray(steps)) throw shown('steps is a list');
    if (steps.length > MAX_STEPS) throw shown(`a todo has at most ${MAX_STEPS} steps`);
    return steps.map((s) => {
      const step = typeof s === 'string' ? { text: s, done: false } : s;
      return { text: text(step?.text, MAX_STEP, 'step', { required: true }), done: step?.done === true };
    });
  }

  function sourceOf(source) {
    if (source === undefined || source === null) return { kind: 'console' };
    if (!SOURCES.includes(source?.kind)) throw shown(`source.kind is one of ${SOURCES.join(', ')}`);
    const kept = { kind: source.kind };
    // Where in it, for the todo to say: a session's id, a Slack thread's or an issue's URL. Never a message's text.
    if (typeof source.sessionId === 'string' && SESSION_ID_RE.test(source.sessionId)) kept.sessionId = source.sessionId;
    if (typeof source.url === 'string') kept.url = parseLink(source.url).url;
    return kept;
  }

  /**
   * The todos a person sees, open first then done, newest first within each.
   * @param {string|null} login
   * @param {{scope?: 'mine'|'team'|'all'}} [options]
   */
  function list(login, { scope = 'all' } = {}) {
    prune();
    const mine = (t) => sameOwner(t.owner, login ?? null);
    const team = (t) => t.owner === null;
    const pick = scope === 'mine' ? mine : scope === 'team' ? team : (t) => mine(t) || team(t);
    return Object.values(all())
      .filter(pick)
      .sort((a, b) => (Boolean(a.doneAt) - Boolean(b.doneAt)) || (b.createdAt - a.createdAt))
      .map(copy);
  }

  /** @returns {object}  one todo the person can see; 404 for any other */
  function get(id, login) {
    return copy(find(id, login));
  }

  /**
   * @param {{by: string|null, owner?: string|null, title: string, notes?: string, project?: string|null,
   *          links?: string[], steps?: (string|{text: string, done?: boolean})[], source?: {kind: string, sessionId?: string, url?: string}}} input
   *   owner: left out, the person adding it; null, the team's
   */
  function add(input) {
    const by = input?.by ?? null;
    if (by !== null) checkLogin(by);
    const owner = input.owner === undefined ? by : input.owner;
    if (owner !== null) checkLogin(owner, 'owner');
    if (openCount(owner) >= MAX_OPEN) throw shown(`${owner ? `@${owner} has` : 'the team has'} ${MAX_OPEN} open todos already: finish some first`, 409);
    const project = input.project === undefined || input.project === null ? null : text(input.project, 100, 'project');
    let id = newId();
    while (all()[id]) id = newId();
    const todo = {
      id,
      owner,
      title: text(input.title, MAX_TITLE, 'title', { required: true }),
      notes: text(input.notes, MAX_NOTES, 'notes'),
      project: project || null,
      links: linksOf(input.links),
      steps: input.steps === undefined ? [] : stepsOf(input.steps),
      sessions: [],
      source: sourceOf(input.source),
      createdBy: by,
      createdAt: now(),
      updatedAt: now(),
      doneAt: null,
      doneBy: null,
      history: [],
    };
    note(todo, by, sameOwner(owner, by) ? 'added it' : owner ? `added it for @${owner}` : 'added it for the team');
    all()[id] = todo;
    store.save();
    console.log('todos: added', { id, by, owner, source: todo.source.kind, links: todo.links.map((l) => l.kind) });
    tell('added', todo, by);
    return copy(todo);
  }

  /**
   * @param {string} id
   * @param {string|null} by
   * @param {{title?: string, notes?: string, project?: string|null, steps?: object[]}} patch
   */
  function update(id, by, patch) {
    const todo = find(id, by);
    // Every field is checked before any is kept: a refused patch leaves the todo as it was.
    const next = {};
    if (patch?.title !== undefined) next.title = text(patch.title, MAX_TITLE, 'title', { required: true });
    if (patch?.notes !== undefined) next.notes = text(patch.notes, MAX_NOTES, 'notes');
    if (patch?.project !== undefined) next.project = patch.project === null ? null : text(patch.project, 100, 'project') || null;
    if (patch?.steps !== undefined) next.steps = stepsOf(patch.steps);
    const changed = Object.keys(next);
    if (!changed.length) throw shown('give title, notes, project or steps');
    const before = todo.steps.filter((s) => s.done).length;
    Object.assign(todo, next);
    const after = todo.steps.filter((s) => s.done).length;
    if (next.steps && after !== before) note(todo, by, `${after} of ${todo.steps.length} steps done`);
    todo.updatedAt = now();
    store.save();
    console.log('todos: changed', { id, by, changed });
    tell('changed', todo, by, { changed });
    return copy(todo);
  }

  function addLink(id, by, url) {
    const todo = find(id, by);
    const link = parseLink(url);
    if (todo.links.some((l) => l.url === link.url)) return copy(todo);
    if (todo.links.length >= MAX_LINKS) throw shown(`a todo has at most ${MAX_LINKS} links`);
    todo.links.push(link);
    note(todo, by, `linked ${link.label}`);
    store.save();
    console.log('todos: link added', { id, by, kind: link.kind });
    tell('linked', todo, by, { link });
    return copy(todo);
  }

  function removeLink(id, by, url) {
    const todo = find(id, by);
    const before = todo.links.length;
    todo.links = todo.links.filter((l) => l.url !== url);
    if (todo.links.length === before) throw shown('the todo has no such link', 404);
    note(todo, by, 'removed a link');
    store.save();
    tell('changed', todo, by, { changed: ['links'] });
    return copy(todo);
  }

  /**
   * Hand a todo to another person, or to the team (to: null). Its owner may, and anyone may hand over a team todo.
   * @param {{note?: string}} [options]  a line for the new owner, told to subscribers and kept in no history
   */
  function handOver(id, by, to, { note: message = '' } = {}) {
    const todo = find(id, by);
    if (to !== null) checkLogin(to, 'person to hand it to');
    // Checked before anything moves: a refusal after the owner changed would leave it handed over all the same.
    const line = text(message, 500, 'note');
    if (sameOwner(todo.owner, to)) throw shown(to ? `@${to} has it already` : 'it is the team\'s already', 409);
    if (openCount(to) >= MAX_OPEN && !todo.doneAt) throw shown(`${to ? `@${to} has` : 'the team has'} ${MAX_OPEN} open todos already`, 409);
    const from = todo.owner;
    todo.owner = to;
    note(todo, by, to ? `handed it to @${to}` : 'handed it to the team');
    store.save();
    console.log('todos: handed over', { id, by, from, to });
    tell('handedOver', todo, by, { from, to, note: line });
    return copy(todo);
  }

  /** A team todo becomes the person's. */
  function take(id, by) {
    checkLogin(by);
    const todo = find(id, by);
    if (todo.owner !== null) throw shown(sameOwner(todo.owner, by) ? 'you have it already' : 'only a team todo can be taken', 409);
    if (openCount(by) >= MAX_OPEN && !todo.doneAt) throw shown(`you have ${MAX_OPEN} open todos already`, 409);
    todo.owner = by;
    note(todo, by, 'took it');
    store.save();
    console.log('todos: taken', { id, by });
    tell('handedOver', todo, by, { from: null, to: by, note: '' });
    return copy(todo);
  }

  /**
   * @param {boolean} done
   * @param {{why?: string, system?: boolean, pr?: string}} [options]  why it was done when not by a person's hand, such
   *   as `its session's pull request merged`; system: the console does it (by is then null), whoever owns the todo;
   *   prs: the merged pull requests of its sessions when it was done, which never do it again (todoWatch.mjs), so a
   *   reopen sticks
   */
  function setDone(id, by, done, { why = null, system = false, prs = [] } = {}) {
    if (typeof done !== 'boolean') throw shown('done is true or false');
    const todo = find(id, by, { system });
    if (Boolean(todo.doneAt) === done) return copy(todo);
    if (!done && openCount(todo.owner) >= MAX_OPEN) throw shown(`${MAX_OPEN} open todos already`, 409);
    todo.doneAt = done ? now() : null;
    todo.doneBy = done ? by : null;
    // The merge that ticked it ticks it no more: opened again, it stays open until another pull request of its
    // sessions merges, one still at work when it was opened again included.
    if (done && prs.length) todo.tickedPrs = [...new Set([...(todo.tickedPrs ?? []), ...prs])].slice(-MAX_SESSIONS * 4);
    note(todo, by, done ? (why ? `done: ${why}` : 'marked it done') : 'opened it again');
    store.save();
    console.log(done ? 'todos: done' : 'todos: opened again', { id, by, why });
    tell(done ? 'done' : 'reopened', todo, by, { why });
    return copy(todo);
  }

  /** A session started from the todo: the todo lists it, and `forSession` finds the todo from it. */
  function linkSession(id, by, sessionId, { system = false } = {}) {
    if (!SESSION_ID_RE.test(String(sessionId ?? ''))) throw shown('a session id is 8 hex characters');
    const todo = find(id, by, { system });
    if (todo.sessions.includes(sessionId)) return copy(todo);
    todo.sessions = [...todo.sessions, sessionId].slice(-MAX_SESSIONS);
    // The id stays out of the history, which everyone who sees the todo reads: the session may be its starter's alone.
    note(todo, by, 'started a session');
    store.save();
    console.log('todos: session linked', { id, by, session: sessionId });
    tell('sessionLinked', todo, by, { sessionId });
    return copy(todo);
  }

  /** @returns {object|null}  the todo a session was started from, whoever may see it: for the console's own use */
  function forSession(sessionId) {
    const todo = Object.values(all()).find((t) => t.sessions.includes(sessionId));
    return todo ? copy(todo) : null;
  }

  /** @returns {object[]}  every open todo with a session linked, whoever owns it: for the console's own watch (todoWatch.mjs) */
  function openWithSessions() {
    return Object.values(all()).filter((t) => !t.doneAt && t.sessions.length).map(copy);
  }

  /** @returns {Map<string, {id: string, title: string}>}  each linked session's todo, for the rail's cards */
  function bySession() {
    const map = new Map();
    for (const todo of Object.values(all())) for (const s of todo.sessions) map.set(s, { id: todo.id, title: todo.title, owner: todo.owner });
    return map;
  }

  function remove(id, by) {
    const todo = find(id, by);
    delete all()[id];
    store.save();
    console.log('todos: removed', { id, by });
    tell('removed', todo, by);
    return { removed: id };
  }

  /** @param {(event: {kind: string, todo: object, by: string|null, at: number}) => void} fn  @returns {() => void} */
  function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  return { list, get, add, update, addLink, removeLink, handOver, take, setDone, linkSession, forSession, bySession, openWithSessions, remove, subscribe, prune };
}
