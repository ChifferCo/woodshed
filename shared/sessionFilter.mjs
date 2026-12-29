// Which sessions a list asks for: `woodshed session list`'s filters (cli/sessions.mjs), sent to the console as GET
// /api/sessions's query (console/server.mjs, sessionsBody), which answers with those alone. The command line applies the
// same match to the answer of a console from before the query (one that does not echo `filter`), so a filter means the
// same thing whichever console answers. The console's page sends none, and gets the whole list as before.
//
//   mine=1                  only the sessions on the rail's Mine: your own private ones, questions you asked in Slack,
//                           shared ones you started or have, and the reviews and QA runs you started
//   kind=review,qa          only these kinds: private, shared, review, qa, ask
//   state=active,failed     only these states (STATES below); `active` is what `session list` shows without --all
//   repo=owner/name         only the sessions on that repo, or on the project of that name
//   since=<ISO time>        only those that changed at or after it (`changedAt`; the answer's `asOf` is the next one)
//   limit=N                 at most N, newest first; the answer's `matched` says how many there were in all
//
// A filtered answer's sessions each carry `family`: the session that started it and those it started, from the whole
// list the reader sees, since the filter may leave either out (familyIn). Never one the reader cannot see.
//
// A session's `changedAt` is stamped by the console (console/fleet.mjs, update) when anything a reader of the list is
// told moves: `CHANGE_FIELDS`. A session's change time is the latest of that stamp and the times its record keeps
// (created, started, stopped...), so a record from before the stamp still has one.

import { stateOf } from './sessionWord.mjs';

export const KINDS = ['private', 'shared', 'review', 'qa', 'ask'];

/**
 * The states a list may ask for, each the list's own word for the session (sessionWord.mjs, stateOf), so a filter asks
 * for what the list says:
 *   active     not ended for good: what the list shows without --all, so also a session stopped by a person or a failed
 *              one, whose record is kept to resume, and one on its way out (stopping), which is in no other state.
 *              For running, waiting and paused alone: running,waiting,paused
 *   waiting    in line or starting
 *   running    running, whatever its agent is doing
 *   needs-you  asking its person something: running (needs you, asked a question, or out of memory or not answering), or
 *              paused by itself while it asked (pausedAsking), which is in `paused` too
 *   paused     paused by itself, at its idle time or lifetime: the list's `paused`
 *   stopped    stopped by a person, or for another reason, and kept to resume: the list's `stopped`
 *   finished   kept after its pull request merged or closed, or it was posted to Slack: the list's `merged`, `closed`,
 *              `finished`
 *   failed     failed to start, or failed (kept or not)
 *   ended      ended for good: nothing of it is kept to resume
 */
export const STATES = ['active', 'waiting', 'running', 'needs-you', 'paused', 'stopped', 'finished', 'failed', 'ended'];

export const LIMIT_MAX = 500;

// The record's fields whose change is a change to a reader of the list: its status, its agent's state, its name, who
// has it, what it waits on (a question it asked, a job its shells run), its branch, its pull requests and verdict, its
// app, when it pauses (extended), the session that started it (Put under, or taken out of its group), and how it ended. A pull request's checks and review, which the console reads from
// GitHub apart from the session's record (prChips.mjs), are not the session changing: --since does not follow them.
export const CHANGE_FIELDS = [
  'status', 'state', 'title', 'assignee', 'branch', 'prUrl', 'prUrls', 'app', 'error', 'stopReason', 'stoppedBy', 'prClosedAt',
  'slackPostedAt', 'cleanedAt', 'askedAt', 'asks', 'question', 'jobs', 'shells', 'extendedUntil', 'kept', 'taintedAt', 'memory',
  'review', 'qa', 'startedFrom', 'startedApart',
];

// The part of a field that counts as its change, for one that also holds a live reading. The memory notice
// (console/memoryNotice.mjs) carries the bytes in use, which move at every status read: what changes is its kind, or
// when it began (`at`), which a further process killed moves too. The count kept with no notice to show is no change.
const TOLD = {
  memory: (m) => (m?.kind ? [m.kind, m.at] : null),
};

const LIVE = new Set(['queued', 'starting', 'running', 'stopping']);
const ID_RE = /^[0-9a-f]{8}$/;
const REPO_RE = /^[A-Za-z0-9][\w.-]{0,99}(\/[\w.-]{1,100})?$/;

const sameLogin = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * What a session is, as the console's page tells them apart: a review or QA run it started on a pull request
 * (console/public/common.js, isPullCheck; the console's own sessions.mjs reads its `review` or `qa`), a question from
 * Slack, a private session, or a shared one.
 * @returns {'review'|'qa'|'ask'|'private'|'shared'}
 */
export function kindOf(s) {
  if (s.trigger === 'review' || (s.review && typeof s.review === 'object')) return 'review';
  if (s.trigger === 'qa' || (s.qa && typeof s.qa === 'object')) return 'qa';
  if (s.kind === 'ask') return 'ask';
  return s.owner ? 'private' : 'shared';
}

/** @returns {boolean}  on the rail's Mine: your own private session, a question you asked in Slack, or a shared one
 *  you started or have */
export function inMine(s, login) {
  if (s.owner) return sameLogin(s.owner, login);
  // Its asker as the console opens it to them: `openTo`, or for one made before it was kept, the plan's askerLogin.
  if (s.kind === 'ask') return sameLogin(s.openTo === undefined ? s.askerLogin : s.openTo, login);
  return sameLogin(s.assignee, login) || sameLogin(s.startedBy, login);
}

/** @returns {boolean}  a session that ended for good: nothing of it is kept to resume */
export function endedForGood(s) {
  if (LIVE.has(s.status)) return false;
  if (s.owner) return false;
  return !s.kept || s.kind === 'ask';
}

/**
 * What a session that paused by itself still asks its person: the console keeps the state it paused in. The page's Needs
 * you is the same rule (console/public/common.js, mineZone). It ends as the pause does: a Resume starts it with no
 * state, and one its person stopped, or that finished or failed, is not `paused` any more. What it asked is agent text,
 * for the caller to withhold of a session that has seen production data (cli/sessions.mjs, waitingOf).
 * @returns {'question'|'prompt'|null}  `question`: its last message left one with them; `prompt`: a choice or an approval was
 *   open on its screen
 */
export function pausedAsking(s) {
  if (stateOf(s).word !== 'paused' || endedForGood(s)) return null;
  if (s.state === 'needs-you') return 'prompt';
  return s.state === 'done' && s.asks ? 'question' : null;
}

/** @returns {Set<string>}  the states of STATES a session is in, from the list's own key and word for it */
function statesOf(s) {
  const out = new Set();
  const { key, word } = stateOf(s);
  if (key === 'failed') out.add('failed');
  if (endedForGood(s)) return out.add('ended');
  out.add('active');
  if (s.status === 'queued' || s.status === 'starting') out.add('waiting');
  else if (s.status === 'running') {
    out.add('running');
    if (key === 'needs-you') out.add('needs-you');
  } else if (key === 'merged' || key === 'finished') out.add('finished');
  else if (key !== 'failed' && !LIVE.has(s.status)) out.add(word === 'paused' ? 'paused' : 'stopped');
  if (pausedAsking(s)) out.add('needs-you');
  return out;
}

/** @returns {string|null}  when the session last changed as a reader of the list sees it, as an ISO time */
export function changedAtOf(s) {
  const times = [s.changedAt, s.createdAt, s.queuedAt, s.startedAt, s.resumedAt, s.stoppingAt, s.stoppedAt, s.prClosedAt, s.cleanedAt]
    .map((t) => (typeof t === 'string' ? Date.parse(t) : NaN))
    .filter(Number.isFinite);
  // The latest of them all: a change made without the console's update (so not stamped) still counts by its own time.
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

/**
 * Whether an update to a session changes what a reader of the list is told, so it is stamped `changedAt`.
 * @param {object} session  the record before the update
 * @param {object} fields  what the update sets
 */
export function changesListed(session, fields) {
  const same = (a, b) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const told = (key, value) => (TOLD[key] ? TOLD[key](value) : value);
  return CHANGE_FIELDS.some((key) => Object.hasOwn(fields, key) && !same(told(key, session[key]), told(key, fields[key])));
}

const list = (value) => String(value).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);

/**
 * A list's filter from its words, the command line's options or the console's query alike.
 * @param {{mine?: any, kind?: string, state?: string, repo?: string, since?: string, limit?: string|number}} words
 * @returns {{filter: object|null, error: string|null}}  filter null when nothing narrows the list
 */
export function parseFilter(words) {
  const filter = {};
  const truthy = (v) => v === true || v === '1' || v === 'true';
  if (words.mine !== undefined && words.mine !== null && words.mine !== false) {
    if (!truthy(words.mine)) return { filter: null, error: 'mine takes 1' };
    filter.mine = true;
  }
  if (words.kind !== undefined && words.kind !== null) {
    const kinds = list(words.kind);
    const unknown = kinds.find((k) => !KINDS.includes(k));
    if (unknown || !kinds.length) return { filter: null, error: `kind takes ${KINDS.join(', ')}, separated by commas${unknown ? `: not ${unknown.slice(0, 40)}` : ''}` };
    filter.kinds = [...new Set(kinds)];
  }
  if (words.state !== undefined && words.state !== null) {
    const states = list(words.state);
    const unknown = states.find((k) => !STATES.includes(k));
    if (unknown || !states.length) return { filter: null, error: `state takes ${STATES.join(', ')}, separated by commas${unknown ? `: not ${unknown.slice(0, 40)}` : ''}` };
    filter.states = [...new Set(states)];
  }
  if (words.repo !== undefined && words.repo !== null) {
    const repo = String(words.repo).trim();
    if (!REPO_RE.test(repo)) return { filter: null, error: 'repo takes owner/name, or a project\'s name' };
    filter.repo = repo;
  }
  if (words.since !== undefined && words.since !== null) {
    const at = Date.parse(String(words.since));
    if (!/^\d{4}-\d{2}-\d{2}T/.test(String(words.since)) || !Number.isFinite(at)) return { filter: null, error: 'since takes a time, such as 2026-12-28T09:00:00Z' };
    filter.since = new Date(at).toISOString();
  }
  if (words.limit !== undefined && words.limit !== null) {
    const n = Number(words.limit);
    if (!/^[0-9]{1,3}$/.test(String(words.limit)) || n < 1 || n > LIMIT_MAX) return { filter: null, error: `limit takes a number from 1 to ${LIMIT_MAX}` };
    filter.limit = n;
  }
  return { filter: Object.keys(filter).length ? filter : null, error: null };
}

/** The filter as a query string for GET /api/sessions, '' for none. */
export function filterQuery(filter) {
  if (!filter) return '';
  const q = new URLSearchParams();
  if (filter.mine) q.set('mine', '1');
  if (filter.kinds) q.set('kind', filter.kinds.join(','));
  if (filter.states) q.set('state', filter.states.join(','));
  if (filter.repo) q.set('repo', filter.repo);
  if (filter.since) q.set('since', filter.since);
  if (filter.limit) q.set('limit', String(filter.limit));
  return `?${q}`;
}

/**
 * @param {object} s  a session as the console lists it; `project` is its project's name
 * @returns {boolean}  whether it is one the filter asks for (all but the limit, which `applyFilter` takes)
 */
export function matches(s, filter, login) {
  if (!filter) return true;
  if (!s || !ID_RE.test(s.id ?? '')) return false;
  if (filter.mine && !inMine(s, login)) return false;
  if (filter.kinds && !filter.kinds.includes(kindOf(s))) return false;
  if (filter.states) {
    const has = statesOf(s);
    if (!filter.states.some((st) => has.has(st))) return false;
  }
  if (filter.repo) {
    const want = filter.repo.toLowerCase();
    if (String(s.repo ?? '').toLowerCase() !== want && String(s.project ?? '').toLowerCase() !== want) return false;
  }
  if (filter.since) {
    const at = changedAtOf(s);
    if (!at || at < filter.since) return false;
  }
  return true;
}

/**
 * Which session started this one, and which it started (`startedFrom`, console/fleet.mjs), among `visible`: the whole
 * list the reader sees, never only what a filter kept, so a filtered list still names a parent or a child it left out.
 * Never one the reader cannot see. Children oldest first.
 * @returns {{parent: string|null, children: string[]}}
 */
export function familyIn(s, visible) {
  const parent = typeof s.startedFrom === 'string' && s.startedFrom !== s.id && visible.some((v) => v.id === s.startedFrom) ? s.startedFrom : null;
  const children = visible
    .filter((c) => c.startedFrom === s.id && c.id !== s.id)
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    .map((c) => c.id);
  return { parent, children };
}

/**
 * The sessions a filter asks for, in the list's own order (newest first), at most its limit. With a filter, each carries
 * its `family` (familyIn), worked out from the whole of `sessions` before they were narrowed.
 * @returns {{sessions: object[], matched: number}}  `matched`: how many matched before the limit
 */
export function applyFilter(sessions, filter, login) {
  if (!filter) return { sessions, matched: sessions.length };
  const all = sessions.filter((s) => matches(s, filter, login));
  const kept = filter.limit ? all.slice(0, filter.limit) : all;
  return { sessions: kept.map((s) => ({ ...s, family: familyIn(s, sessions) })), matched: all.length };
}
