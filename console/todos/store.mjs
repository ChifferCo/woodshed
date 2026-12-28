// Each person's own todos: follow-ups that come out of conversations (Slack, a GitHub issue, a Notion page, a session)
// and would otherwise fall through the cracks. A todo is a line, an owner and any number of links
// (links.mjs); sessions started from it are linked back, so the todo shows them and a session's card names the
// todo. Kept in the console's state, so it needs no secret store: nothing on a todo is a secret, and its links are
// URLs, never what they point at.
//
// A todo is its owner's alone: nobody else sees it. Hand over moves one to another person, whose own it then is.
// There are no team todos. Everything that changes a todo goes through here and is
// told to subscribers (`subscribe`), so the pieces that act on a change (a Slack reply in the thread it came from, a
// GitHub issue closed when its session's pull request merges) never edit todos themselves.

import { randomBytes } from 'node:crypto';

import { parseLink } from './links.mjs';
import logins from '../public/logins.cjs';

// A todo's owner as the person, whatever case each side spells the handle in: GitHub's handles ignore case, and
// People keeps its own spelling (logins.cjs).
const sameOwner = (a, b) => logins.sameLogin(a, b);

export const MAX_TITLE = 300;
export const MAX_NOTES = 4000;
export const MAX_LINKS = 20;
export const MAX_STEPS = 50;
export const MAX_STEP = 500;
export const MAX_SESSIONS = 20;
// Open ones, for each owner; done ones do not count.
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
  const trimmed = value.trim();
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
    return sameOwner(todo.owner, login);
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
   * The person's todos, open first then done, newest first within each.
   * @param {string|null} login
   */
  function list(login) {
    prune();
    return Object.values(all())
      .filter((t) => sameOwner(t.owner, login))
      .sort((a, b) => (Boolean(a.doneAt) - Boolean(b.doneAt)) || (b.createdAt - a.createdAt))
      .map(copy);
  }

  /** @returns {object}  one todo the person can see; 404 for any other */
  function get(id, login) {
    return copy(find(id, login));
  }

  /**
   * @param {{by: string, owner?: string, title: string, notes?: string, project?: string|null,
   *          links?: string[], steps?: (string|{text: string, done?: boolean})[], source?: {kind: string, sessionId?: string, url?: string}}} input
   *   owner: left out, the person adding it; another person's login adds it for them
   */
  function add(input) {
    const by = checkLogin(input?.by ?? null, 'person adding it');
    const owner = checkLogin(input.owner === undefined || input.owner === null ? by : input.owner, 'owner');
    if (openCount(owner) >= MAX_OPEN) throw shown(`@${owner} has ${MAX_OPEN} open todos already: finish some first`, 409);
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
    note(todo, by, sameOwner(owner, by) ? 'added it' : `added it for @${owner}`);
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

  /**
   * One step changed on the todo as it is now, so a change made elsewhere meanwhile (the drawer's) is kept: a whole new
   * list (update's steps) would put back what the caller read before it. A step is named by its number and its text,
   * and a step that is no longer the one the caller read is refused, never another changed in its place.
   * @param {{add: string}|{index: number, text: string, done?: boolean, remove?: true}} change  index counts from 0
   */
  function changeStep(id, by, change) {
    const todo = find(id, by);
    if (change?.add !== undefined) {
      const step = text(change.add, MAX_STEP, 'step', { required: true });
      if (todo.steps.length >= MAX_STEPS) throw shown(`a todo has at most ${MAX_STEPS} steps`);
      todo.steps = [...todo.steps, { text: step, done: false }];
    } else {
      const { index } = change ?? {};
      if (!Number.isInteger(index) || index < 0) throw shown('index is a step\'s place, from 0');
      if (typeof change.text !== 'string') throw shown('text is the step\'s text, as read');
      const step = todo.steps[index];
      if (!step || step.text !== change.text) throw shown('that step changed since it was read: read the todo again', 409);
      if (change.remove === true) todo.steps = todo.steps.filter((_, i) => i !== index);
      else if (typeof change.done === 'boolean') todo.steps = todo.steps.map((st, i) => (i === index ? { ...st, done: change.done } : st));
      else throw shown('give add, done or remove');
    }
    if (change.done !== undefined) note(todo, by, `${todo.steps.filter((st) => st.done).length} of ${todo.steps.length} steps done`);
    todo.updatedAt = now();
    store.save();
    console.log('todos: changed', { id, by, changed: ['steps'] });
    tell('changed', todo, by, { changed: ['steps'] });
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
   * Hand a todo to another person, whose own it then is. Only its owner may.
   * @param {{note?: string}} [options]  a line for the new owner, told to subscribers and kept in no history
   */
  function handOver(id, by, to, { note: message = '' } = {}) {
    const todo = find(id, by);
    checkLogin(to, 'person to hand it to');
    // Checked before anything moves: a refusal after the owner changed would leave it handed over all the same.
    const line = text(message, 500, 'note');
    if (sameOwner(todo.owner, to)) throw shown(`@${to} has it already`, 409);
    if (openCount(to) >= MAX_OPEN && !todo.doneAt) throw shown(`@${to} has ${MAX_OPEN} open todos already`, 409);
    const from = todo.owner;
    todo.owner = to;
    note(todo, by, `handed it to @${to}`);
    store.save();
    console.log('todos: handed over', { id, by, from, to });
    tell('handedOver', todo, by, { from, to, note: line });
    return copy(todo);
  }

  /**
   * @param {boolean} done
   * @param {{why?: string, system?: boolean, prs?: string[]}} [options]  why it was done when not by a person's hand, such
   *   as `its session's pull request merged`; system: the console does it (by is then null), whoever owns the todo;
   *   prs: the merged pull requests of its sessions when it was done, which never do it again (watch.mjs), so a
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

  /**
   * A session started from the todo: the todo lists it, and `forSession` finds the todo from it.
   * @param {{system?: boolean, skipPrs?: string[], what?: string}} [options]  skipPrs: pull requests of the session merged
   *   already, which never tick the todo (watch.mjs), as a merge that ticked it once does not; what: its history line
   */
  function linkSession(id, by, sessionId, { system = false, skipPrs = [], what = 'started a session' } = {}) {
    if (!SESSION_ID_RE.test(String(sessionId ?? ''))) throw shown('a session id is 8 hex characters');
    const todo = find(id, by, { system });
    if (todo.sessions.includes(sessionId)) return copy(todo);
    todo.sessions = [...todo.sessions, sessionId].slice(-MAX_SESSIONS);
    if (skipPrs.length) todo.tickedPrs = [...new Set([...(todo.tickedPrs ?? []), ...skipPrs])].slice(-MAX_SESSIONS * 4);
    // The id stays out of the history, which a later owner reads too: the session may be its starter's alone.
    note(todo, by, what);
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

  /** @returns {object[]}  every open todo with a session linked, whoever owns it: for the console's own watch (watch.mjs) */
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

  return { list, get, add, update, changeStep, addLink, removeLink, handOver, setDone, linkSession, forSession, bySession, openWithSessions, remove, subscribe, prune };
}
