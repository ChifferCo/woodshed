// What a session's pull request waits for before the console posts it (prAnnouncer.mjs), read against the repo's
// project file's `pullRequests` (docs/reference.md, "The project file"): its review's verdict, its suites' jobs, and whether a
// suite's workflow runs at all for the files it touched. Pure functions over what GitHub answered.

import { matchesReviewHeading } from './reviewSessions.mjs';

const PASSING = new Set(['success', 'neutral', 'skipped']);

/**
 * The review posts its verdict as a review by its `author`, whose body starts with its configured heading or a Woodshed reviewer heading.
 * @param {object[]} reviews  a pull request's, oldest first
 * @param {{author: string, heading: string, runner?: string}|null} review  the project file's `pullRequests.review`
 * @returns {object|null}  the latest such review: its `state` is the verdict, such as `APPROVED` or `CHANGES_REQUESTED`
 */
export function reviewVerdict(reviews, review) {
  if (!review) return null;
  return (reviews ?? []).filter((r) => r.user?.login === review.author && matchesReviewHeading(String(r.body ?? ''), review)).at(-1) ?? null;
}

/**
 * The review's own PR comment is folded under a `<summary>` of its heading's words: `## Code Review` is folded under
 * `<summary>Code Review</summary>`.
 * @returns {string}
 */
export function reviewSummaryOf(review) {
  return `<summary>${review.heading.replace(/^#+\s*/, '').trim()}</summary>`;
}

/** @returns {object[]}  the suite's jobs among a commit's check runs: those whose name starts with its `jobs` */
export function suiteJobs(checkRuns, suite) {
  return (checkRuns ?? []).filter((r) => String(r.name ?? '').startsWith(suite.jobs));
}

/**
 * The workflow itself passes with every job skipped, so only jobs that ran and passed count as green.
 * @param {object[]} checkRuns  a commit's latest run of each check
 * @param {{jobs: string}} suite  one of the project file's `pullRequests.suites`
 * @returns {'none'|'running'|'green'|'failed'|'skipped'}  `none` before any job shows, which may yet happen
 */
export function suiteOutcome(checkRuns, suite) {
  const jobs = suiteJobs(checkRuns, suite);
  // A skipped matrix is never expanded: its one check run keeps the name's whole expression, the name quoted in it.
  const skippedMatrix = (checkRuns ?? []).some((r) => String(r.name ?? '').includes(`'${suite.jobs}`)
    && r.status === 'completed' && r.conclusion === 'skipped');
  if (!jobs.length) return skippedMatrix ? 'skipped' : 'none';
  if (jobs.some((r) => r.status !== 'completed')) return 'running';
  if (jobs.every((r) => r.conclusion === 'success')) return 'green';
  if (jobs.some((r) => !PASSING.has(r.conclusion))) return 'failed';
  return 'skipped';
}

/**
 * With no gates in the project file, a pull request is posted once none of its checks is running or failed.
 * @returns {boolean}
 */
export function checksPass(checkRuns) {
  return (checkRuns ?? []).every((r) => r.status === 'completed' && PASSING.has(r.conclusion));
}

const NAMES_LISTED = 4;
const listOf = (names) => names.slice(0, NAMES_LISTED).join(', ') + (names.length > NAMES_LISTED ? ` and ${names.length - NAMES_LISTED} more` : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What still keeps a pull request from merging, once it is in Slack: CI finished and passed on its head commit, the
 * latest review is an approval of that commit with no reviewer's changes still asked for, and no review thread is left
 * unresolved (an outdated one counts, as GitHub's own conversation rule counts it). A draft or a conflict keeps it too.
 * Pure: over what GitHub answered.
 * @param {{pull: object, runs: object[], reviews: object[], threads: {isResolved: boolean}[], ignore?: string[]}} args
 *   `reviews` oldest first; `ignore` check names that are no CI result, such as the review's merge risk check, whose
 *   conclusion is its tier
 * @returns {{kind: 'draft'|'conflict'|'failing'|'running'|'changes'|'review'|'threads', text: string, act: boolean, key?: string}[]}
 *   none when it can merge; `act` for what the session can act on (a fix, an answer), not only wait for; `key` what
 *   tells two of a kind apart when the text does not (the unresolved threads' ids)
 */
export function mergeBlockers({ pull, runs, reviews, threads, ignore = [] }) {
  const sha = String(pull.head?.sha ?? '');
  const short = sha.slice(0, 7);
  const blockers = [];
  if (pull.draft) blockers.push({ kind: 'draft', text: 'it is a draft', act: false });
  if (pull.mergeable_state === 'dirty') blockers.push({ kind: 'conflict', text: 'it has conflicts with its base branch', act: true });
  const checks = (runs ?? []).filter((r) => !ignore.includes(r.name));
  const failing = checks.filter((r) => r.status === 'completed' && !PASSING.has(r.conclusion)).map((r) => String(r.name));
  const running = checks.filter((r) => r.status !== 'completed').map((r) => String(r.name));
  if (failing.length) blockers.push({ kind: 'failing', text: `${plural(failing.length, 'check')} failed on ${short}: ${listOf(failing)}`, act: true });
  if (running.length) blockers.push({ kind: 'running', text: `${plural(running.length, 'check')} still running on ${short}: ${listOf(running)}`, act: false });
  // Each reviewer's own latest verdict: a request for changes stands until its reviewer approves or it is dismissed.
  const verdicts = (reviews ?? []).filter((r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED');
  const byReviewer = new Map();
  for (const r of verdicts) byReviewer.set(r.user?.login ?? '', r);
  const asking = [...byReviewer.values()].filter((r) => r.state === 'CHANGES_REQUESTED');
  const latest = verdicts.at(-1) ?? null;
  if (asking.length) {
    blockers.push({ kind: 'changes', text: `changes asked for by ${listOf(asking.map((r) => `${r.user?.login ?? 'a reviewer'}${r.html_url ? ` (${r.html_url})` : ''}`))}`, act: true });
  } else if (!latest) {
    blockers.push({ kind: 'review', text: `no review has approved ${short}`, act: false });
  } else if (latest.commit_id && latest.commit_id !== sha) {
    blockers.push({ kind: 'review', text: `the latest approval is of ${String(latest.commit_id).slice(0, 7)}, not of the head commit ${short}`, act: false });
  }
  const open = (threads ?? []).filter((t) => !t.isResolved);
  if (open.length) {
    blockers.push({ kind: 'threads', text: `${plural(open.length, 'review thread')} unresolved`, act: true, key: `threads:${open.map((t) => t.id).sort().join(',')}` });
  }
  return blockers;
}

// A GitHub Actions path filter as a regular expression: `**` crosses folders, `*` and `?` do not.
export function filterPattern(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      out += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

// The last pattern a file matches decides, and a `!` pattern takes it back, as GitHub applies them.
function matchesFilter(patterns, file) {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) {
      if (filterPattern(p.slice(1)).test(file)) hit = false;
    } else if (filterPattern(p).test(file)) hit = true;
  }
  return hit;
}

/**
 * @param {string[]|null} files  a pull request's file paths; null when there were more than were read
 * @param {{pathsIgnore: string[]|null, paths: string[]|null}} filters  the workflow's `on.pull_request` ones
 * @returns {boolean}  true when the workflow never runs for these files
 */
export function suiteNeverRuns(files, { pathsIgnore, paths }) {
  if (!files?.length) return false;
  if (pathsIgnore?.length && files.every((f) => matchesFilter(pathsIgnore, f))) return true;
  return Boolean(paths?.length) && !files.some((f) => matchesFilter(paths, f));
}

/**
 * What a commit's subject carries to run the review and every suite again, such as `[review][e2e]`.
 * @returns {string}  empty when none of them names a tag
 */
export function rerunTags(gates) {
  return [gates?.review?.rerun, ...(gates?.suites ?? []).map((s) => s.rerun)].filter(Boolean).join('');
}
