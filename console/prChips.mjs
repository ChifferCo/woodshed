// What each session's pull request looks like now, for the chip on its card and pane bar: open, draft, in the merge
// queue, merged or closed, its checks and its review. After the shed's prStatus.mjs, which reads the same fields per branch with `gh pr
// list`; here one GraphQL call asks for every session's pull request that is due, by number, with the console's App
// token. A failure keeps what was last read. While pull request webhooks arrive, a webhook marks the pull request it
// is about as due, and the rest are read only every `fallbackMs`, for a lost delivery.

import { prUrlsOf } from './sessions.mjs';

const REFRESH_MS = 60_000;
// A settled pull request changes rarely; it is asked again every 15 minutes.
const SETTLED_MS = 15 * 60_000;
const MAX_PER_CALL = 50;

/**
 * The shed's reduction (prStatus.mjs reduceChecks): a check run's verdict is its conclusion once complete, else its
 * status; a status context's is its state.
 * @param {object[]} contexts  statusCheckRollup.contexts.nodes
 * @returns {{pass: number, fail: number, pending: number, total: number}}
 */
export function reduceChecks(contexts) {
  let pass = 0;
  let fail = 0;
  let pending = 0;
  for (const check of contexts ?? []) {
    const verdict = check?.status === 'COMPLETED' ? check?.conclusion : (check?.state || check?.status);
    if (verdict === 'SUCCESS' || verdict === 'NEUTRAL' || verdict === 'SKIPPED') pass++;
    else if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'].includes(verdict)) fail++;
    else pending++;
  }
  return { pass, fail, pending, total: pass + fail + pending };
}

/**
 * @param {object} raw  a pullRequest node from the query
 * @returns {{number: number, title: string, state: 'open'|'draft'|'queued'|'merged'|'closed', review: 'approved'|'changes'|'pending'|null,
 *            checks: {pass: number, fail: number, pending: number, total: number}|null, queuePosition: number|null}}
 */
export function describePr(raw) {
  let state = 'open';
  if (raw.state === 'MERGED') state = 'merged';
  else if (raw.state === 'CLOSED') state = 'closed';
  else if (raw.isDraft) state = 'draft';
  else if (raw.mergeQueueEntry) state = 'queued';
  const settled = state === 'merged' || state === 'closed';
  const review = settled ? null
    : { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'pending' }[raw.reviewDecision] ?? null;
  const checks = settled ? null : reduceChecks(raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes);
  const queuePosition = state === 'queued' && Number.isInteger(raw.mergeQueueEntry.position) ? raw.mergeQueueEntry.position : null;
  return { number: raw.number, title: String(raw.title ?? '').slice(0, 300), state, review, checks: checks?.total ? checks : null, queuePosition };
}

/** @returns {number|null}  the number of a pull request on `repo` */
export function prNumberOf(prUrl, repo) {
  // GitHub's names are any case: a session's URL from `gh pr create` and the project's repo may differ in it.
  const match = new RegExp(`^https://github\\.com/${repo.replace('/', '\\/')}/pull/(\\d+)$`, 'i').exec(String(prUrl ?? ''));
  return match ? Number(match[1]) : null;
}

/**
 * @param {{github: {pullStatuses: (numbers: number[]) => Promise<object[]>}|null, repo: string, now?: () => number,
 *          webhooksFlowing?: () => boolean, fallbackMs?: number, polled?: boolean}} deps
 *   `webhooksFlowing` says pull request webhooks are arriving; `fallbackMs` is how often an open pull request is read then;
 *   `polled` is false where nothing calls `refresh` (a console with no GitHub App), so nothing is ever `reading`
 */
export function createPrChips({ github, repo, now = Date.now, webhooksFlowing = () => false, fallbackMs = REFRESH_MS, polled = true }) {
  const known = new Map();
  // Whether the last read failed: while GitHub fails, a chip not read yet shows as it is rather than not at all.
  let failing = false;
  // When each number GitHub had no pull request for was asked: it is asked again only as often as a settled one.
  const missing = new Map();

  function due(number) {
    const entry = known.get(number);
    if (!entry) return now() - (missing.get(number) ?? -Infinity) >= SETTLED_MS;
    if (entry.stale) return true;
    const settled = entry.pr.state === 'merged' || entry.pr.state === 'closed';
    const openMs = webhooksFlowing() ? Math.max(fallbackMs, REFRESH_MS) : REFRESH_MS;
    return now() - entry.at >= (settled ? SETTLED_MS : openMs);
  }

  /**
   * A webhook said these pull requests changed: each one this has read is due at the next refresh.
   * @returns {number[]}  the numbers it had read
   */
  function stale(numbers) {
    const marked = numbers.filter((n) => known.has(n));
    for (const n of marked) known.get(n).stale = true;
    return marked;
  }

  /**
   * Reads the pull requests of the sessions listed that are due, in calls of 50. A cleaned-up session's pull request is
   * read until it merges and never after (a closed one is read at the slow settled pace, since it can reopen): its chip keeps showing the last read, so one left at an open read (changes
   * requested, a failing check) would otherwise stay that way for good once the pull request merged.
   */
  async function refresh(sessions) {
    if (!github?.pullStatuses) return;
    const wanted = new Set();
    for (const s of sessions) {
      for (const url of prUrlsOf(s)) {
        const number = prNumberOf(url, repo);
        if (!number) continue;
        const entry = known.get(number);
        // A webhook marked it (reopened, say): it is read again.
        if (s.cleanedAt && !entry?.stale && entry?.pr.state === 'merged') continue;
        wanted.add(number);
      }
    }
    const numbers = [...wanted].filter(due);
    for (let i = 0; i < numbers.length; i += MAX_PER_CALL) {
      const batch = numbers.slice(i, i + MAX_PER_CALL);
      const from = now();
      let found;
      try {
        found = await github.pullStatuses(batch);
      } catch (err) {
        failing = true;
        throw err;
      }
      failing = false;
      for (const raw of found) known.set(raw.number, { at: now(), pr: describePr(raw) });
      for (const number of batch) {
        // One GitHub no longer has is not asked again every refresh: it waits like a missing one.
        if (known.get(number)?.stale) known.get(number).stale = false;
        if (known.get(number)?.at >= from) missing.delete(number);
        else missing.set(number, now());
      }
      console.log('prChips: read', { asked: batch.length, found: found.length, ms: now() - from });
    }
  }

  /** @returns {ReturnType<typeof describePr>|null} */
  function view(prUrl) {
    const number = prNumberOf(prUrl, repo);
    return number ? known.get(number)?.pr ?? null : null;
  }

  /**
   * Whether this reader will read the pull request and has not yet: the page holds its chip back until then, so a
   * merged one never shows as open for a moment. One GitHub had no pull request for, another repo's, or a reader with
   * no GitHub is never read, and shows as it is.
   */
  function reading(prUrl) {
    const number = prNumberOf(prUrl, repo);
    return Boolean(polled && !failing && github?.pullStatuses && number && !known.has(number) && !missing.has(number));
  }

  return { refresh, view, stale, reading };
}

/**
 * The chips of every project: one reader per project's repo, each with its own GitHub client. A session's pull request
 * URL names its repo, so each reader reads only its own project's sessions, and a webhook marks only the reader of the
 * project it is about.
 * `projects` may be a function, read on every use, so a repo an admin adds or removes while the console runs is followed.
 * @param {{projects: {name: string, repo: string, default?: boolean}[]|(() => {name: string, repo: string, default?: boolean}[]), githubFor: (project: object) => object|null,
 *          now?: () => number, webhooksFlowing?: () => boolean, fallbackMs?: number, polled?: boolean}} deps
 */
export function createProjectPrChips({ projects, githubFor, ...rest }) {
  const current = typeof projects === 'function' ? projects : () => projects;
  const kept = new Map();
  // One reader per project now listed; a removed repo's goes, and one added again starts afresh.
  function readersNow() {
    const list = current();
    const keys = new Set(list.map((p) => `${p.name}\n${p.repo}`));
    for (const key of kept.keys()) if (!keys.has(key)) kept.delete(key);
    return list.map((project) => {
      const key = `${project.name}\n${project.repo}`;
      if (!kept.has(key)) kept.set(key, { project, chips: createPrChips({ github: githubFor(project), repo: project.repo, ...rest }) });
      return kept.get(key);
    });
  }
  const defaultName = () => { const list = current(); return list.find((p) => p.default)?.name ?? list[0]?.name; };
  return {
    // One project's GitHub failing leaves its chips as they were, and the others are still read.
    async refresh(sessions) {
      for (const { project, chips } of readersNow()) {
        try {
          await chips.refresh(sessions);
        } catch (err) {
          console.warn('prChips: a project\'s pull requests not read', { project: project.name, message: String(err?.message ?? err).split('\n')[0] });
        }
      }
    },
    view(prUrl) {
      for (const { chips } of readersNow()) {
        const pr = chips.view(prUrl);
        if (pr) return pr;
      }
      return null;
    },
    reading(prUrl) {
      return readersNow().some(({ chips }) => chips.reading(prUrl));
    },
    /** @param {string|null} [project]  another project's name; none for the default project's */
    stale(numbers, project = null) {
      const name = project ?? defaultName();
      return readersNow().find((r) => r.project.name === name)?.chips.stale(numbers) ?? [];
    },
  };
}
