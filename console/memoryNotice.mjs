// Whether a session ran out of memory, or is close to it, in words a person and an agent can act on.
//
// A session's memory is its container's cgroup: past its limit the kernel kills a process in it, most often the
// biggest, which is the agent, a dev server or a test run. Nothing on screen said so: the TUI and Chat stopped
// answering, and the person was left to guess. The session's statusd reads the cgroup's count of those kills
// (session/usage.mjs, `oomKills`), and the launcher says when the whole container was killed for it (a launcher's
// `outOfMemory`, providers/README.md). The console keeps one notice on the session, `memory`, made here, and every place
// that reports a session shows it: the rail, the session's tabs, its notification, `woodshed session get`,
// `woodshed-session get|list|wait|read`, and the session API that tools are built on.
//
// The notice carries its own words (`said`, `next`), so each of those says the same thing without a copy of these rules.

// Over this share of its limit, a session is near it: the kernel reclaims cache first, so past it a build or a test run
// can tip it over. The meter turns red at the same share (public/common.js, machineReadings).
export const NEAR_SHARE = 0.9;
// A kill stays on the session this long after the last one: long enough for its person to see it on the rail and act,
// short enough that a session that went on fine does not say it forever.
export const KILLED_SHOWN_MS = 15 * 60_000;
// A running session whose statusd has not answered for this long is not answering: its container is up, but it is
// starved or the process that answers is gone.
export const UNANSWERED_AFTER_MS = 60_000;

export const KINDS = ['killed', 'near', 'container', 'unanswered'];
// The status word each notice puts on the session (public/common.js displayStatus, cli/sessions.mjs stateOf).
export const WORDS = { killed: 'out of memory', container: 'out of memory', near: null, unanswered: 'not answering' };

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** @returns {string}  `7.5 GB`, `512 MB` */
export function sizeText(bytes) {
  if (!Number.isFinite(bytes)) return '?';
  if (bytes >= GB) return `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1).replace(/\.0$/, '')} GB`;
  return `${Math.round(bytes / MB)} MB`;
}

/** The provider's words for raising a session's memory (console/providerWords.mjs, `memoryRaise`), as a sentence. */
function raiseSentence(raise) {
  return raise ? ` ${raise.replace(/\s*$/, '').replace(/([^.])$/, '$1.')}` : '';
}

/**
 * @param {{kind: string, kills?: number|null, usedBytes?: number|null, limitBytes?: number|null}} m
 * @param {{raise?: string|null, agent?: string}} [words]  `raise`: how this installation's admin gives sessions more memory
 * @returns {{said: string, next: string}}
 */
export function memoryWords(m, { raise = null, agent = 'the agent' } = {}) {
  const limit = m.limitBytes ? ` (its limit is ${sizeText(m.limitBytes)})` : '';
  const more = raiseSentence(raise);
  if (m.kind === 'killed') {
    const count = m.kills > 1 ? `${m.kills} processes in this session were` : 'a process in this session was';
    return {
      said: `Out of memory: ${count} killed for using more memory than the session has${limit}. It may have been ${agent}, a dev server or a test run: a tab that stopped loading is why.`,
      next: `Ask ${agent} to run less at once (one dev server, a smaller test run), or stop the session and resume it to start again with its memory free.${more}`,
    };
  }
  if (m.kind === 'container') {
    return {
      said: `Out of memory: the session's container was killed for using more memory than it has${limit}.`,
      next: `Resume it to start again. It was killed before its stop could save anything, so work it had not pushed may be lost. Run less at once in it this time.${more}`,
    };
  }
  if (m.kind === 'near') {
    return {
      said: `Nearly out of memory: ${sizeText(m.usedBytes)} of ${sizeText(m.limitBytes)} in use.`,
      next: `Past its limit a process is killed. Stop what is not needed (a second dev server, a watcher), or ask ${agent} to.${more}`,
    };
  }
  const nearly = m.usedBytes && m.limitBytes && m.usedBytes / m.limitBytes >= NEAR_SHARE;
  return {
    said: `Not answering: the session's status has not answered for over a minute${nearly ? `, and when it last did, its memory was nearly full (${sizeText(m.usedBytes)} of ${sizeText(m.limitBytes)})` : ''}.`,
    next: `It may be out of memory${m.kills ? ', as it was earlier' : ''}. Stop it and resume it if it does not come back in a few minutes.${nearly || m.kills ? more : ''}`,
  };
}

function withWords(m, words) {
  return { ...m, ...memoryWords(m, words) };
}

// When the console raised the notice, which `at` is not for one dated to when its trouble began (`unanswered`, a
// minute before): a wait that began in between still ends on it (sessionStarts.mjs). Kept while it is the same notice.
function noted(prev, kind, at, nowIso) {
  return prev?.kind === kind && prev.at === at && prev.notedAt ? prev.notedAt : nowIso;
}

/**
 * The session's notice after a status read.
 * @param {object} session  as the console keeps it: its `memory`, `startedAt`
 * @param {{memoryBytes?: number|null, memoryLimitBytes?: number|null, oomKills?: number|null}|null} usage  statusd's, checked
 * @param {string} nowIso
 * @param {{raise?: string|null, agent?: string}} [words]
 * @returns {{memory: object|null, newKills: number}}  `newKills`: kills seen for the first time in this read
 */
export function memoryAfterStatus(session, usage, nowIso, words = {}) {
  // A notice from an earlier run (the container before a Resume) says nothing of this one, whose cgroup counts from 0.
  const run = session.startedAt ?? null;
  const prev = session.memory && session.memory.run === run ? session.memory : null;
  const used = usage?.memoryBytes ?? null;
  const limit = usage?.memoryLimitBytes ?? null;
  const kills = Number.isInteger(usage?.oomKills) ? usage.oomKills : null;
  const seen = prev?.kills ?? 0;
  const base = { usedBytes: used, limitBytes: limit, run };
  if (kills !== null && kills > seen) {
    return { memory: withWords({ kind: 'killed', at: nowIso, notedAt: nowIso, kills, ...base }, words), newKills: kills - seen };
  }
  // The kills of this run stay counted, so the next one is told from them, after the notice itself has gone.
  const carried = kills ?? prev?.kills ?? 0;
  if (prev?.kind === 'killed' && Date.parse(nowIso) - Date.parse(prev.at) < KILLED_SHOWN_MS) {
    return { memory: withWords({ ...prev, ...base, kills: carried }, words), newKills: 0 };
  }
  if (used !== null && limit && used / limit >= NEAR_SHARE) {
    const at = prev?.kind === 'near' ? prev.at : nowIso;
    return { memory: withWords({ kind: 'near', at, notedAt: noted(prev, 'near', at, nowIso), kills: carried, ...base }, words), newKills: 0 };
  }
  // Nothing to say, but the count is kept for the next read.
  return { memory: carried ? { kind: null, kills: carried, run } : null, newKills: 0 };
}

/**
 * The notice when its statusd stopped answering, while its container still runs.
 * @param {object} session
 * @param {string} sinceIso  when it first failed to answer
 * @returns {object}
 */
export function memoryUnanswered(session, sinceIso, words = {}, nowIso = new Date().toISOString()) {
  const run = session.startedAt ?? null;
  const prev = session.memory && session.memory.run === run ? session.memory : null;
  return withWords({
    kind: 'unanswered', at: sinceIso, notedAt: noted(prev, 'unanswered', sinceIso, nowIso), kills: prev?.kills ?? 0, run,
    usedBytes: session.usage?.memoryBytes ?? null, limitBytes: session.usage?.memoryLimitBytes ?? null,
  }, words);
}

/**
 * The notice when the launcher says the container was killed for memory.
 * @returns {object}
 */
export function memoryContainerKilled(session, nowIso, words = {}) {
  const prev = session.memory && session.memory.run === (session.startedAt ?? null) ? session.memory : null;
  return withWords({
    kind: 'container', at: nowIso, notedAt: nowIso, kills: prev?.kills ?? 0, run: session.startedAt ?? null,
    usedBytes: session.usage?.memoryBytes ?? null, limitBytes: session.usage?.memoryLimitBytes ?? session.memory?.limitBytes ?? null,
  }, words);
}

/**
 * What a page, the command line and other sessions are given: the notice when there is one to show, else null. The count
 * the console keeps between notices is its own.
 *   `at` is when it began; `notedAt` when the console raised it
 * @returns {{kind: string, word: string|null, at: string, notedAt: string, kills: number, usedBytes: number|null, limitBytes: number|null, said: string, next: string}|null}
 */
export function shownMemory(session) {
  const m = session?.memory;
  if (!m || !KINDS.includes(m.kind)) return null;
  // A stopped session keeps only the kill of its container: what its processes did while it ran is over.
  const live = ['starting', 'running', 'stopping'].includes(session.status);
  if (!live && m.kind !== 'container') return null;
  if (live && m.kind === 'container') return null;
  return {
    kind: m.kind, word: WORDS[m.kind], at: m.at ?? null, notedAt: m.notedAt ?? m.at ?? null, kills: m.kills ?? 0,
    usedBytes: m.usedBytes ?? null, limitBytes: m.limitBytes ?? null, said: m.said ?? '', next: m.next ?? '',
  };
}

// A stop for it: the session's stopReason, which the page and the command line read as its word too.
export const OUT_OF_MEMORY_REASON = 'out of memory';
