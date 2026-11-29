// A session's network lockdown, which is not the same thing as its taint.
//
//   lockdown  what the session's network reaches: only what its level lets through, enforced outside its container
//             (a launcher's lockDown, the egress proxy). `session.lockedAt` and `session.lockLevel` say it is on.
//   taint     that the session has seen production data (`session.taintedAt`). It brings the rules of production data
//             (its own databases and Claude home, its removal, nothing copied out of it), and it forces the sealed level.
//
// Today only a taint locks a session, so the two always come together; every place that reads `taintedAt` for the
// network asks isLockedDown here instead, and the places about the data keep asking taintedAt. Levels only tighten.

// Open: as an ordinary session. Limited: GitHub, the models, package registries and the domains an admin lists
// (not yet offered). Sealed: only the console, the session's own databases and its organization's private GitHub repos.
export const LEVELS = Object.freeze(['open', 'limited', 'sealed']);

/** @returns {number}  how tight a level is: open 0, limited 1, sealed 2; an unknown one counts as sealed */
export function rank(level) {
  const at = LEVELS.indexOf(level);
  return at < 0 ? LEVELS.length - 1 : at;
}

/** @returns {string}  the tighter of two levels */
export function tighter(a, b) {
  return rank(b) > rank(a) ? b : a;
}

/** @returns {boolean}  whether a session has seen production data */
export function isTainted(session) {
  return Boolean(session?.taintedAt);
}

/**
 * The level a session's network is held to. A taint is always sealed, whatever else is recorded: a session tainted
 * before lockdowns were recorded has only `taintedAt`.
 * @param {{taintedAt?: string|null, lockedAt?: string|null, lockLevel?: string|null}|null|undefined} session
 * @returns {'open'|'limited'|'sealed'}
 */
export function levelOf(session) {
  if (isTainted(session)) return 'sealed';
  if (!session?.lockedAt) return 'open';
  return LEVELS.includes(session.lockLevel) ? session.lockLevel : 'sealed';
}

/** @returns {boolean}  whether a session's network is locked down (its lockdown done; one under way is fleet.isLocked's) */
export function isLockedDown(session) {
  return levelOf(session) !== 'open';
}
