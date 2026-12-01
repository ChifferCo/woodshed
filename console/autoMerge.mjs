// Whether the console may merge a pull request by itself, from the signals the decision brief already reads. A pure
// function, so the rules are tested without a `gh` in sight; the merge itself (console/prAnnouncer.mjs) acts only on a
// yes.
//
// The console reaches this only once the review has approved the head and every suite is green (console/prAnnouncer.mjs,
// gatesPassed). This adds the auto-merge owner's rules on top: the feature is off unless turned on, no other check may be
// failing, the trusted merge-risk tier must be one the rules allow, no file may be one that always needs a person, no
// test may be deleted, skipped or weakened, every changed file must be within the allowed paths when any are set, and QA
// must have passed when QA is configured. Anything it cannot confirm is a no.

import { filterPattern } from './pullGates.mjs';

// The QA check's title when its planner found nothing to test (shared/qa/qa.mjs, verdictOf).
const NOTHING_TO_TEST = 'Not covered: nothing to test';
// Files a pull request could use to vouch for itself (its CI, its review's rules, its agents' instructions), held for a
// person whatever the tier, when the project file names no `holdPaths`.
export const DEFAULT_HOLD_PATHS = ['.github/', '.woodshed/', '.claude/', '**/CLAUDE.md', '**/AGENTS.md', '**/SKILL.md'];
const PASSING = new Set(['success', 'neutral', 'skipped']);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const SKIPPED_TEST = /^\+.*\b(it|test|describe)\.(skip|only|fixme)\b|^\+.*\bx(it|describe)\(/m;
// An assertion line: Jest's, Vitest's or Playwright's `expect(`, or node:assert's `assert(` and `assert.equal(`.
const ASSERTION = String.raw`\b(?:expect|assert(?:\.\w+)*)\(`;
const REMOVED_ASSERTION = new RegExp(`^-.*${ASSERTION}`, 'gm');
const ADDED_ASSERTION = new RegExp(`^\\+.*${ASSERTION}`, 'gm');
const count = (patch, re) => (patch.match(re) ?? []).length;

/**
 * Does a changed file fall under one of the path rules? A rule ending in `/` is a directory (everything under it); a
 * rule ending in a lone `*` matches any suffix from there; one with `*` elsewhere is a glob, as a workflow's `paths`
 * (`**\/*.md`); anything else is an exact path.
 */
function underPaths(file, paths) {
  return paths.some((rule) => {
    if (rule.endsWith('/')) return file === rule.slice(0, -1) || file.startsWith(rule);
    if (rule.endsWith('*') && rule.indexOf('*') === rule.length - 1) return file.startsWith(rule.slice(0, -1));
    if (rule.includes('*') || rule.includes('?')) return filterPattern(rule).test(file);
    return file === rule;
  });
}

/**
 * The checks on the head that are neither QA's nor the merge risk's (the decision reads those itself), split into the
 * ones that failed and the ones still running.
 * @param {object[]} runs  the head commit's check runs
 * @param {string[]} quoted  the check names the decision reads apart
 * @returns {{failing: number, running: number}}
 */
export function otherChecks(runs, quoted) {
  const others = (runs ?? []).filter((r) => !quoted.includes(r.name));
  return {
    failing: others.filter((r) => r.status === 'completed' && !PASSING.has(r.conclusion)).length,
    running: others.filter((r) => r.status !== 'completed').length,
  };
}

/** Why the files weaken the tests, or null: a deleted test file, a new skip or focus, or fewer assertions than before. */
function weakensTests(files) {
  if (files.some((f) => f.status === 'removed' && TEST_FILE.test(f.filename))) return 'it deletes a test file';
  const patches = files.map((f) => f.patch ?? '').join('\n');
  if (SKIPPED_TEST.test(patches)) return 'it adds a skipped or focused test';
  if (count(patches, REMOVED_ASSERTION) > count(patches, ADDED_ASSERTION)) return 'it removes more assertions than it adds';
  return null;
}

/**
 * @param {{autoMerge: {enabled: boolean, tiers: string[], paths: string[], holdPaths?: string[], qaSkipPaths?: string[]|null}|null|undefined,
 *   tier: 'Low'|'Medium'|'High'|null, qaConfigured: boolean, qaConclusion: string|null|undefined, qaTitle?: string|null,
 *   files: {filename: string, previousFilename?: string|null, status?: string, patch?: string|null}[]|null,
 *   failing: number, running: number}} signals
 *   `tier` is the trusted merge-risk tier (decisionBrief's `tier`); `qaConclusion` and `qaTitle` the trusted QA check's;
 *   `files` the pull request's changed files, or null when there were too many to read; `failing` and `running` the
 *   other checks on the head (otherChecks)
 * @returns {{merge: boolean, reason: string, retry: boolean}}  `reason` is a fixed, log-safe phrase; `retry` says only
 *   checks still running held it, so it is worth deciding again once they finish
 */
export function autoMergeDecision({ autoMerge, tier, qaConfigured, qaConclusion, qaTitle = null, files, failing, running }) {
  const hold = (reason, retry = false) => ({ merge: false, reason, retry });
  if (!autoMerge?.enabled) return hold('auto-merge is off');
  if (failing !== 0) return hold('a check is failing');
  if (!tier) return hold('no trusted merge-risk tier');
  if (!autoMerge.tiers.includes(tier)) return hold(`${tier} merge risk is not in the auto-merge tiers`);
  if (files === null) return hold('too many files to check');
  const names = files.flatMap((f) => (f.previousFilename ? [f.previousFilename, f.filename] : [f.filename]));
  if (names.some((f) => underPaths(f, autoMerge.holdPaths ?? DEFAULT_HOLD_PATHS))) return hold('a changed file always needs a person');
  const weakened = weakensTests(files);
  if (weakened) return hold(weakened);
  if (autoMerge.paths.length && names.some((f) => !underPaths(f, autoMerge.paths))) {
    return hold('a changed file is outside the allowed paths');
  }
  // QA's planner skipping a change it has nothing to test in is enough only where the skip paths confine the change.
  const skipPaths = autoMerge.qaSkipPaths ?? autoMerge.paths;
  const nothingToTest = qaConclusion === 'neutral' && qaTitle === NOTHING_TO_TEST && skipPaths.length > 0
    && names.every((f) => underPaths(f, skipPaths));
  if (qaConfigured && qaConclusion !== 'success' && !nothingToTest) return hold('QA has not passed');
  if (running !== 0) return hold('a check is still running', true);
  return { merge: true, reason: `${tier} merge risk, within the auto-merge rules`, retry: false };
}
