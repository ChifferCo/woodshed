// The least a repo's sessions may be locked down to, set by an admin on the repo's settings page (Console settings →
// Repos → Settings). Kept in state.json under `repoLockdown`, by project name, never in the project file: that is in
// the checkout, which an agent in a session can edit. A repo never set is open. A person starting a session may pick a
// stricter level than this, never a looser one (fleet.mjs, chosenLockdown).

import { LEVELS, rank } from './lockdown.mjs';

/**
 * @param {{store: {state: object, save: () => void}, offered?: () => string[]}} deps
 *   `offered` is the levels this console can apply (a launcher's), so an admin cannot require one nothing can give
 * @returns {{minimumOf: (project: string|null) => string, set: (args: {project: string, minimum: string, by: string}) => number,
 *            forget: (project: string) => void, view: (project: string) => {minimum: string, levels: string[]}}}
 */
export function createRepoLockdown({ store, offered = () => ['open'] }) {
  const saved = (project) => (project ? store.state.repoLockdown?.[project] : null);

  function minimumOf(project) {
    const level = saved(project);
    return LEVELS.includes(level) ? level : 'open';
  }

  const refused = (message) => Object.assign(new Error(message), { shown: true, status: 400 });

  /** @returns {number}  how many changed (0 or 1) */
  function set({ project, minimum, by }) {
    if (typeof project !== 'string' || !project) throw refused('name the repo');
    if (!LEVELS.includes(minimum)) throw refused(`the level must be one of ${LEVELS.join(', ')}`);
    // Never a level this console cannot apply: sessions on the repo would all refuse to start.
    if (minimum !== 'open' && !offered().includes(minimum)) throw refused(`this console cannot lock a session down to ${minimum}`);
    const before = minimumOf(project);
    if (before === minimum) return 0;
    const all = { ...store.state.repoLockdown };
    if (minimum === 'open') delete all[project];
    else all[project] = minimum;
    store.state.repoLockdown = all;
    store.save();
    console.log('repoLockdown: minimum changed', { project, from: before, to: minimum, by, looser: rank(minimum) < rank(before) });
    return 1;
  }

  /** A removed repo's: one added again later starts open. */
  function forget(project) {
    if (!store.state.repoLockdown?.[project]) return;
    const { [project]: _gone, ...rest } = store.state.repoLockdown;
    store.state.repoLockdown = rest;
    store.save();
  }

  function view(project) {
    return { minimum: minimumOf(project), levels: ['open', ...offered().filter((l) => l !== 'open')] };
  }

  return { minimumOf, set, forget, view };
}
