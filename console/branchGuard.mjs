// Whether a repo's default branch is protected against what a session could do to it with a GitHub token: push to it, and
// merge a pull request into it. Woodshed cannot enforce that for a session whose GitHub traffic does not pass through the
// console (the egress proxy's push rule, egressProxy.mjs, is for a session locked down), and nothing inside a container
// can: a session's token can write contents and pull requests. So the one thing that stops it is GitHub's own protection
// of the branch, which this reads for the repo's settings page, to warn admins when it would not.

const DEFAULT_TTL_MS = 5 * 60_000;

/**
 * @param {{branch: string, protected: boolean, rules: {type: string, parameters?: object}[]|null,
 *          protection: {required_pull_request_reviews?: {required_approving_review_count?: number}, restrictions?: object|null}|null}} read
 *   from github.mjs `branchGuard()`: the branch's `protected` flag, the rulesets that apply to it (null when GitHub did not
 *   say), and its classic protection (null when GitHub did not say: it needs the App's Administration: read)
 * @returns {{status: 'protected'|'weak'|'none'|'unverified', branch: string, message: string}}
 */
export function judgeBranchGuard(read) {
  const { branch } = read;
  const rules = read.rules ?? [];
  const classic = read.protection;
  // Rulesets GitHub would not list may cover the branch whatever its flag says: that is not "nothing protects it".
  if (!read.protected && read.rules && !read.rules.length && !classic) {
    return { status: 'none', branch, message: `Nothing protects ${branch}: a session's token can push to it and merge a pull request into it. Protect it on GitHub (Settings, Rules), requiring a pull request with an approving review.` };
  }
  const pullRule = rules.find((rule) => rule.type === 'pull_request');
  const reviews = classic?.required_pull_request_reviews ?? null;
  const approvals = Math.max(pullRule?.parameters?.required_approving_review_count ?? 0, reviews?.required_approving_review_count ?? 0);
  const blocksPush = Boolean(pullRule || reviews || classic?.restrictions);
  if ((!rules.length && !classic) || (!read.protected && !read.rules && !classic)) {
    return { status: 'unverified', branch, message: `The console could not read how ${branch} is protected, or whether it is (classic protection needs the GitHub App's Administration: read). Check it requires a pull request with an approving review.` };
  }
  const missing = [];
  if (!blocksPush) missing.push('push to it directly (no pull request is required)');
  if (approvals < 1) missing.push('merge a pull request into it (no approving review is required)');
  if (!missing.length) return { status: 'protected', branch, message: `${branch} requires a pull request and ${approvals === 1 ? 'an approving review' : `${approvals} approving reviews`}, so a session cannot push to it or merge into it on its own. Anyone allowed to bypass the rule still can.` };
  return { status: 'weak', branch, message: `${branch} is protected, but a session's token can still ${missing.join(' and ')}. Require a pull request with an approving review on GitHub.` };
}

/**
 * @param {{read: (project: string) => Promise<object>, known?: (project: string) => boolean, now?: () => number, ttlMs?: number}} deps  `read` as judgeBranchGuard takes
 * @returns {{of: (project: string) => Promise<{status: string, branch: string|null, message: string}>}}  never throws: what could not be read is `unverified`
 */
export function createBranchGuard({ read, known = () => true, now = Date.now, ttlMs = DEFAULT_TTL_MS }) {
  const held = new Map();
  return {
    async of(project) {
      // A name that is no repo of the console's is the page's 404 to give, not a failed read to log.
      if (!known(project)) return null;
      const kept = held.get(project);
      if (kept && now() - kept.at < ttlMs) return kept.value;
      let value;
      try {
        value = judgeBranchGuard(await read(project));
      } catch (err) {
        console.warn('branchGuard: not read', { project, message: String(err?.message ?? err).split('\n')[0] });
        return { status: 'unverified', branch: null, message: 'The console could not read the default branch\'s protection from GitHub.' };
      }
      if (held.size >= 200) held.clear();
      held.set(project, { at: now(), value });
      return value;
    },
  };
}
