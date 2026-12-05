// What the pull request announcer (prAnnouncer.mjs) tells a session, and writes on GitHub when a pull request gives
// up, in the console's words: only numbers, names and links GitHub gave, and the gates' names and re-run tags from the
// repo's project file (`pullRequests`).

import path from 'node:path';

import { rerunTags, suiteJobs } from './pullGates.mjs';

const JOBS_NAMED = 4;

// The console's own `Needs a human:` comment for a pull request that gave up. Its assignee already gets a message for
// it (gaveUp), so the fleet does not message them again when the comment comes back as a webhook.
export const GAVE_UP_TEXT = 'this pull request did not pass its review and checks in time';

// A branch name may hold what a shell reads otherwise (`;`, `$`, a quote): it is quoted in a command the session runs.
const shellQuote = (text) => (/^[A-Za-z0-9._\/-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`);

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function pushWith(tags) {
  return tags ? `push a commit whose subject has ${tags}` : 'push a commit';
}

const NEEDS_HUMAN = 'post a PR comment that opens with `Needs a human:` and tags the person on the PR body\'s `Started by @…` line, then stop.';
// A My Woodshed session's owner is at its terminal, and its pull request goes to no Slack.
const ASK_OWNER = 'say so here, with what you found, and ask what to do, then wait for the answer.';
const stuck = (watch) => (watch ? ASK_OWNER : NEEDS_HUMAN);

/**
 * @param {{number: number, sha: string, review: object, gates: object, graceMinutes: number}} args
 * @returns {string}  the note an approval hands the session, before the post waits for it to read the review's notes
 */
export function approvalNotesFor({ number, sha, review, gates, graceMinutes }) {
  const tags = rerunTags(gates);
  const waitsFor = gates.suites.length ? 'the new review and suite' : 'the new review';
  return `The review verdict on PR #${number} at ${sha.slice(0, 7)} is APPROVE: ${review.html_url}. The pull request is posted to Slack in ${graceMinutes} minutes at the earliest, `
    + `${gates.qa ? `once ${gates.qa.check} has finished on it, ` : ''}and this session stops once it can merge after that: its CI passed, the latest review approves its head commit, and no review thread is unresolved. Before that, read the review's notes with \`gh pr view ${number} --comments\` and \`gh api repos/{owner}/{repo}/pulls/${number}/comments\`. `
    + `Fix what is real with a commit${tags ? ` whose subject has ${tags}` : ''} (the post then waits for ${waitsFor}), `
    + 'and answer what you decline in a PR comment with the reason. If there is nothing to act on, do nothing.';
}

/**
 * @param {{number: number, sha: string, review: object|null, suites: {name: string, notRun?: boolean}[], gates: object}} args
 *   `suites` each suite's outcome on the commit, all green; `notRun` for one whose path filters leave this change out
 * @returns {string}  what a My Woodshed session hears once its pull request passed its review and suites on a commit
 */
export function passedNotesFor({ number, sha, review, suites = [], gates }) {
  const short = sha.slice(0, 7);
  const names = (list) => list.map((s) => s.name).join(', ');
  const ran = suites.filter((s) => !s.notRun);
  const notRun = suites.filter((s) => s.notRun);
  const passed = [
    gates.review && review ? `the review verdict is APPROVE (${review.html_url})` : null,
    ran.length ? `${names(ran)} passed` : null,
    notRun.length ? `${names(notRun)} does not run for the files this PR changes` : null,
  ].filter(Boolean).join(', and ');
  const notes = gates.review
    ? `Read the review's notes with \`gh pr view ${number} --comments\` and \`gh api repos/{owner}/{repo}/pulls/${number}/comments\`. `
      + `Fix what is real with a commit${rerunTags(gates) ? ` whose subject has ${rerunTags(gates)}` : ''}, which is watched again to its own verdict, `
      + 'and say here what you decline and why: its owner reads this terminal. If there is nothing to act on, '
    : 'If there is nothing left to do, ';
  const gatesSaid = gates.review ? 'its review and suites' : 'its suites';
  return `PR #${number} at ${short} passed ${gatesSaid}: ${passed}. ${notes}run \`gh pr checks ${number}\`: wait for any other check still pending `
    + 'and handle a failed one as the rules say for CI. Once none is pending, say in one line what passed, name each check that still fails '
    + 'and why it is not your change\'s, and stop.';
}

function suiteFailed({ number, short, suite, runs, watch }) {
  const failed = suiteJobs(runs, suite).filter((r) => r.conclusion !== 'success').slice(0, JOBS_NAMED);
  return `The ${suite.name} failed on PR #${number} at ${short}: ${failed.map((r) => `${r.name} ${r.html_url}`).join(', ')}. `
    + `Find out why. Fix it if the change caused it, then ${pushWith(suite.rerun)}. `
    + `If CI caused it or you cannot fix it, ${stuck(watch)}`;
}

function suiteSkipped({ number, short, suite, watch }) {
  const { name, rerun } = suite;
  const emptyCommit = `git commit --allow-empty -m "${rerun ? `${rerun} ` : ''}Run the ${name}"`;
  const giveUp = watch
    ? `if that is refused, or the job is cancelled again, do not keep pushing: ${ASK_OWNER} `
    : 'if that is refused, or the job is cancelled again, do not keep pushing: post a PR comment that opens with `Needs a human:`, '
      + 'names the job and links its run, and tags the person on the PR body\'s `Started by @…` line (and comment on the issue too if the PR closes one), '
      + 'so it does not get lost, then stop. ';
  return `The ${name} was skipped on PR #${number} at ${short}, so the PR ${watch ? 'has not passed it' : 'cannot be posted to Slack'}. It does not run on a pull request `
    + `that is a draft${rerun ? `, or for a last commit whose subject does not have ${rerun}` : ''}. Before you push anything, run `
    + `\`gh run list --workflow=${path.basename(suite.workflow)} --branch <branch>\` and \`gh run view <id> --json jobs\`: if ${rerun ? 'the tag and ' : ''}the draft state `
    + `${rerun ? 'are' : 'is'} fine and a job such as the install job was cancelled or timed out, that is CI, not your commit. Try \`gh run rerun --failed <id>\` once; `
    + `${giveUp}Otherwise push one commit such as \`${emptyCommit}\`, and no more than one.`;
}

/**
 * @param {{number: number, sha: string, review: object|null, broken: {suite: object, outcome: string}[], runs: object[],
 *          gates: object, watch?: boolean}} args  `review` is a verdict asking for changes, to hand over; `broken` the suites that
 *   failed or were skipped, to hand over; `watch` for a My Woodshed session, which asks its owner rather than GitHub
 * @returns {string}  what the session hears
 */
export function feedbackFor({ number, sha, review, broken, runs, gates, watch = false }) {
  const short = sha.slice(0, 7);
  const parts = [
    review
      ? `The review verdict on PR #${number} at ${short} asks for changes: ${review.html_url}. Read it with \`gh pr view ${number} --comments\`, `
        + `fix the blocking findings, and ${pushWith(rerunTags(gates))}. If you cannot, ${stuck(watch)}`
      : null,
    ...broken.map(({ suite, outcome }) => (outcome === 'failed' ? suiteFailed({ number, short, suite, runs, watch }) : suiteSkipped({ number, short, suite, watch }))),
  ];
  return parts.filter(Boolean).join('\n\n');
}

/**
 * @param {{starter: string|null, pull: object, review: object|null, suites: {name: string, outcome: string}[], gates: object|null,
 *          blockers?: {text: string}[]}} args  `blockers` what held the post of one approved and green by its gates
 * @returns {string}  the `Needs a human:` comment for a pull request that gave up
 */
export function gaveUpComment({ starter, pull, review, suites, gates, conflict = false, postedBefore = false, blockers = [] }) {
  const conflicts = conflict ? ` It conflicts with ${pull.base?.ref ? `\`${pull.base.ref}\`` : 'its base branch'}.` : '';
  const state = [
    gates
      ? [`Review verdict: ${gates.review ? review?.state ?? 'none' : 'not configured'}.`, ...suites.map((s) => `${capital(s.name)}: ${s.outcome}.`)].join(' ')
      : `It is ${pull.draft ? 'still a draft' : 'out of draft, and its checks have not all passed'}.`,
    blockers.length ? `Still pending: ${blockers.map((b) => b.text).join('; ')}.` : null,
  ].filter(Boolean).join(' ');
  return `Needs a human: ${starter ? `@${starter} ` : ''}${GAVE_UP_TEXT}, ${postedBefore ? 'so its Slack post was not updated' : 'so it was not posted to Slack'}. ${state}${conflicts} `
    + `Look at the runs on ${pull.head.sha.slice(0, 7)} (a cancelled job can be re-run from the Actions page), then push a fix or ask for another run.`;
}

/**
 * @param {{number: number, sha: string, repo: string, blockers: {text: string, kind: string, act: boolean}[], gates: object|null, posted?: boolean}} args
 *   `blockers` what keeps the pull request from merging (pullGates.mjs, mergeBlockers), some of them the session's to act
 *   on; `posted` false for what holds its post
 * @returns {string}  what a shared session hears while its pull request is held from its post, or posted and cannot merge yet
 */
export function mergeBlockedNotesFor({ number, sha, repo, blockers, gates, posted = true }) {
  const [owner, name] = String(repo ?? '').split('/');
  const threadsQuery = `query { repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { reviewThreads(first: 100) { pageInfo { hasNextPage endCursor } nodes { id isResolved comments(first: 10) { nodes { path line body author { login } } } } } } } }`;
  const kinds = new Set(blockers.map((b) => b.kind));
  const todo = [
    kinds.has('failing') ? `find out why each failed check failed (\`gh pr checks ${number}\`), and fix it if the change caused it` : null,
    kinds.has('conflict') ? 'merge the base branch in and resolve the conflicts' : null,
    kinds.has('changes') ? `read the reviews asking for changes (\`gh pr view ${number} --comments\`) and fix the blocking findings` : null,
    kinds.has('threads') ? `read each unresolved review thread (\`gh api graphql -f query='${threadsQuery}'\`; while \`hasNextPage\` is true, read on with \`after: "<endCursor>"\` next to \`first: 100\`): fix what is real, reply in the thread with what you did or why you decline it, and resolve the ones that are settled with \`gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -f id=<thread id>\`` : null,
  ].filter(Boolean);
  const tags = gates ? rerunTags(gates) : '';
  const where = posted
    ? `PR #${number} is in Slack, but cannot merge yet at ${sha.slice(0, 7)}: ${blockers.map((b) => b.text).join('; ')}. This session stays until it can, and hears again when that changes. `
    : `PR #${number} passed its review and suites at ${sha.slice(0, 7)}, but is not posted to Slack yet: ${blockers.map((b) => b.text).join('; ')}. It is posted once none is left, and this session hears again when that changes. `;
  return where
    + `${capital(todo.join('; then '))}. ${tags ? `Put ${tags} in the subject of any commit you push, so the review and suites run on it again. ` : ''}`
    + `If what is left needs a person's decision, ${NEEDS_HUMAN}`;
}

/**
 * @param {{starter: string|null, sha: string|null, hours: number, blockers: {text: string}[], unread?: boolean}} args
 *   `unread` when GitHub did not answer as the wait ran out: `sha` and `blockers` are then what was last read, if any
 * @returns {string}  the note left on a posted pull request when the console stopped waiting for it to be able to merge
 */
export function mergeWaitEndedComment({ starter, sha, hours, blockers, unread = false }) {
  const waited = hours >= 48 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} hour${hours === 1 ? '' : 's'}`;
  const list = blockers.map((b) => `- ${capital(b.text)}`).join('\n');
  const pending = unread
    ? `GitHub could not be read when the wait ran out, so whether it can merge now is not known. ${
      sha && blockers.length ? `Still pending when it was last read, at ${sha.slice(0, 7)}:\n\n${list}\n\n` : 'Nothing was read of it after its post.\n\n'}`
    : `Still pending at ${sha.slice(0, 7)}:\n\n${list}\n\n`;
  return `${starter ? `@${starter} ` : ''}This pull request still could not merge ${waited} after it was posted to Slack, so its session was stopped. `
    + `${pending}A \`/woodshed\` comment resumes the session to work on it.`;
}

/**
 * @param {{number: number, sha: string, base: string|null, gates: object|null, watch?: boolean}} args  `base` is the
 *   branch the pull request goes into; `watch` for a My Woodshed session, which asks its owner rather than GitHub
 * @returns {string}  what a session hears when its pull request conflicts with its base branch, after that moved on
 */
export function conflictFor({ number, sha, base, gates, watch = false }) {
  const branch = base || 'main';
  const tags = rerunTags(gates);
  return `PR #${number} at ${sha.slice(0, 7)} now conflicts with ${branch}: GitHub cannot merge it, and its checks do not run until the conflicts are resolved. `
    + `Run \`git fetch origin ${shellQuote(branch)}\` and \`git merge ${shellQuote(`origin/${branch}`)}\` (no rebase, no force-push), resolve each conflict keeping what both sides meant, `
    + `run the tests the change touches, commit the merge${tags ? ` with a subject that has ${tags}` : ''} and push. `
    + `If a conflict needs a decision you cannot make, ${stuck(watch)}`;
}
