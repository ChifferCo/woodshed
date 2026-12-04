// Posts the decision brief of a pull request a session opened to Slack once it has earned it, by the gates in the
// repo's project file (`pullRequests`, docs/reference.md, "The project file"): the review's latest verdict is APPROVE and every
// suite's jobs passed on its head commit, and then the QA check on that commit finished, or the wait for it ran out
// (decisionBrief.mjs builds the brief). A repo with no gates has a pull request posted once it is out of draft and its
// checks pass. Until then it waits in state.json, past the session's end, since a review and a suite often outlast the
// session. A verdict asking for changes, or a suite that failed or was skipped, is handed to the session to act on,
// once for each. An approval is handed over too, once, and the post waits a short grace period so the session can
// read the review's notes first. The brief goes in the thread of the post, and is kept as one PR comment, updated in
// place, which the brief links to. A pull request goes to its project's own channel when the project has one, and
// otherwise to the console's; where it went is kept with the post (`slackPost` on the session, by the fleet).
//
// Once posted, the pull request keeps waiting (`mergeSince` on its item), and its session with it, until it can merge:
// CI finished and passed on its head commit, the latest review approves that commit, and no review thread is unresolved
// (pullGates.mjs, mergeBlockers). It is read again on each new commit and review (a webhook marks it due) and on the
// fallback poll, and the session hears what it can act on (a failed check, changes asked for, threads left open), once for
// each head commit and set of blockers. Once it can merge, or it closes, the session stops; after the Console settings
// page's merge wait it gives up, with a note on the pull request saying what is still pending, and the session stops.
//
// A My Woodshed session's pull request is watched instead (`watch` on its item): never posted, with or without Slack,
// it hands the session the same feedback, and once the gates pass on a head commit, the approval's notes, once for each
// commit. It keeps watching while the session runs, so a fix pushed after an approval is watched to its own verdict, and
// stops when the pull request closes, the session ends, or the wait runs out, with nothing written on GitHub.
//
// A pull request that conflicts with its base branch (GitHub's `mergeable_state` is `dirty`, as after another pull
// request merged) runs no checks and cannot merge, so its session is told to merge the base branch in, once for each
// head commit. A posted one is still followed for that (`slackPosted`) while its session can be resumed: a conflict
// puts it back to wait, resumes its session with the conflict, and once it is approved and green again it goes back in
// the thread of its post rather than in a new one.

import { DEFAULT_RETENTION } from './consoleSettings.mjs';
import { autoMergeDecision, otherChecks } from './autoMerge.mjs';
import { briefCommentIn, buildBrief, mergeRiskRunIds, qaCheckFrom } from './decisionBrief.mjs';
import { approvalNotesFor, conflictFor, feedbackFor, gaveUpComment, mergeBlockedNotesFor, mergeWaitEndedComment, passedNotesFor } from './prMessages.mjs';
import { checksPass, mergeBlockers, reviewVerdict, suiteNeverRuns, suiteOutcome } from './pullGates.mjs';
import { pullRequestFilters } from '../shared/workflowFile.mjs';

/** Why an item saved before items kept their repo is let go: which repo its number is on cannot be told any more. */
export const UNBOUND_PULL = 'tracked before items kept their repo';

const CHECK_EVERY_MS = 60_000;
const APPROVAL_GRACE_MS = 5 * 60_000;
// A merge waiting on checks still running is read this often, and for this long at most: each read is several GitHub
// calls on the token every other feature shares, and a check running for hours is stuck rather than slow.
const AUTO_MERGE_EVERY_MS = 5 * 60_000;
const AUTO_MERGE_WAIT_MS = 3 * 60 * 60_000;
// With no gates, how long a pull request with no checks at all waits for some to show before it is posted: GitHub
// Actions shows a run within seconds, so this is mostly how long a repo with no CI waits.
const NO_CHECKS_WAIT_MS = 2 * 60_000;
// A posted pull request is read this often for a conflict with its base branch: a push to the base branch gives no
// webhook of the pull request's own, so only a read finds it.
const POSTED_EVERY_MS = 5 * 60_000;

function firstLine(err) {
  return String(err?.stderr?.trim() || err?.message || err).split('\n')[0].slice(0, 300);
}

// A My Woodshed session's pull request is its owner's when they opened it, or, since a session that pushes as the App
// opens it as the App, when the console's App opened it from the branch the console made for this session
// (`woodshed/<owner>-<id>`, or `woodshed/<issue>-<id>` for one started on an issue; never an existing branch it was
// started on, which another session may share), in the repo itself and not a fork, after the session started. Nothing a teammate writes in a body counts. An app's pull request while the App's
// login is not read yet throws, so it is decided on a later tick.
function ownersPull(pull, session, app) {
  const login = String(session.owner ?? '').toLowerCase();
  if (!login) return false;
  const author = String(pull.user?.login ?? '').toLowerCase();
  if (author === login) return true;
  if (pull.user?.type === 'Bot' && !app?.login) throw new Error('the App login is not read yet');
  const fromTheApp = author === String(app?.login ?? '').toLowerCase();
  const sameRepo = Boolean(pull.base?.repo?.full_name) && pull.head?.repo?.full_name === pull.base.repo.full_name;
  // The very branch the console made for it at its start (fleet.mjs, createSession: `madeBranch`, which nothing the
  // session reports changes), matched exactly, as Git's refs are case-sensitive.
  return fromTheApp && sameRepo && Boolean(session.madeBranch) && pull.head?.ref === session.madeBranch
    && Date.parse(pull.created_at) >= Date.parse(session.createdAt);
}

// Run a GitHub read for the auto-merge and swallow a failure to undefined: a read that did not come back never merges.
async function safely(what, fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`auto-merge: ${what} failed`, { message: firstLine(err) });
    return undefined;
  }
}

// GitHub cannot merge it as it stands. `unknown` (or null) is GitHub not having worked it out yet: read again later.
const conflicts = (pull) => pull?.mergeable_state === 'dirty';

// No review and no suite: nothing to wait for but the pull request itself.
const hasNoGates = (gates) => !gates || (!gates.review && !gates.suites.length);

/**
 * @param {{store: {state: object, save: () => void}, github: object, slack: {available: boolean, postPr: Function}|null,
 *          ownApp?: () => {slug: string, login: string}|null,
 *          runsOnName?: () => string|null,
 *          githubOf?: ((project: string) => object)|null, defaultProjectName?: () => string|null, gates?: (project: string|null) => Promise<object|null>, now?: () => number, giveUpMs?: () => number, qaWaitMs?: () => number,
 *          mergeWaitMs?: () => number,
 *          events?: {dropped?: (item: object, why: string) => Promise<void>|void, posted?: (item: object) => Promise<void>|void,
 *                    feedback?: (item: object, text: string, opts: {stillWanted: () => Promise<boolean>, sha: string, untilMs: () => number}) => Promise<boolean|'later'>|boolean|'later',
 *                    listening?: (item: object) => 'yes'|'elsewhere'|'ended',
 *                    resumable?: (item: object) => boolean,
 *                    sameRepo?: (item: object) => boolean,
 *                    mention?: (item: object) => Promise<string|null>|string|null}}} deps
 *   `gates` is the project file's `pullRequests` from the default branch (projectFile.mjs) of the pull request's project
 *   (null for the default project's), null for a repo with none; `githubOf` is another project's GitHub client, for a
 *   pull request a session on that project opened (an item with `project`),
 *   and throws when the file could not be read, which leaves each pull request waiting for its next check;
 *   `giveUpMs` is how long a pull request may wait, and `qaWaitMs` how long an approved, green one waits for its QA
 *   check, and `mergeWaitMs` how long a posted one may wait to be able to merge, each read at each check (the Console
 *   settings page's numbers); `events` tells the fleet a pull request is in Slack (`posted`, its item still waiting to
 *   be able to merge, with `mergeSince`) and that one stopped waiting (`dropped`: `why` is `ready to merge`, `merged`,
 *   `closed` or `not ready to merge in time` for a posted one, whose item has `mergeSince`), hands it what the session should hear, and asks it
 *   whose Slack member ID to mention in the post's thread; `listening` says whether a watched pull request's session
 *   can still be told about it (`yes`), is on another pull request or none for now (`elsewhere`), or ended (`ended`), and `feedback` answers true when it was, and `later` when a watched one's session
 *   could not be typed into just now; `resumable` whether a posted pull request's session can still be told of a
 *   conflict (it runs, or is kept to resume); `sameRepo` whether an item's repo, kept when it was tracked, is still
 *   its project's (a default project replaced since is another repo, whose pull request of that number is not this one).
 *   While pull request webhooks arrive (`webhooksFlowing`), a
 *   webhook marks its pull request due (`stale`) and the rest are read only every `fallbackMs`, except one waiting out
 *   a deadline of its own, which is still read every minute
 */
export function createPrAnnouncer({
  store, github, githubOf = null, defaultProjectName = () => null, slack, gates: gatesOf = async () => null, now = Date.now, giveUpMs = () => DEFAULT_RETENTION.slackGiveUpMs,
  qaWaitMs = () => DEFAULT_RETENTION.qaWaitMs, mergeWaitMs = () => DEFAULT_RETENTION.mergeWaitMs, events = {}, webhooksFlowing = () => false, fallbackMs = CHECK_EVERY_MS, ownApp = () => null, runsOnName = () => null,
  sessionKnown = () => true,
}) {
  const { state } = store;
  // When each waiting pull request was last read, by number. Not kept: after a restart each is read at once.
  const checkedAt = new Map();
  // When each session's app pull request was last found waiting for the App's login, by session id.
  const appWaits = new Map();
  const pending = () => (state.slackPending ??= []);
  // Posted pull requests, followed for a conflict with their base branch while their session can be resumed.
  const followed = () => (state.slackPosted ??= []);
  const postedCheckedAt = new Map();
  // Watches that ran out, by session id, each the item keys of its own: one is not started again for the same session
  // until it is resumed (renew), so a session back on an old pull request does not start its wait over. A session's
  // entries go when it leaves the list (`sessionKnown`), never because of another's.
  const expired = () => {
    if (!state.watchesExpired || Array.isArray(state.watchesExpired)) state.watchesExpired = {};
    return state.watchesExpired;
  };
  const hasExpired = (sessionId, key) => (expired()[sessionId] ?? []).includes(key);
  // A pull request is its repo's: another project's #12 is not the default project's #12. Items of the default
  // project carry no `project`, as they did before projects.
  const keyOf = (number, project = null) => (project ? `${project}#${number}` : number);
  // Each watch is its session's own, so two My Woodshed sessions on one pull request are each told, and neither takes
  // the place of a shared session's post.
  const itemKey = (item) => (item.watch ? `${keyOf(item.number, item.project)}@${item.sessionId}` : keyOf(item.number, item.project));
  // The client a check started with, for each item being checked: a project removed during its reads must not move the
  // rest of them to another repo.
  const pinned = new Map();
  const gh = (item) => pinned.get(item) ?? (item.project && githubOf ? githubOf(item.project) : github);
  const projectOf = (item) => item.project ?? defaultProjectName();
  const watched = (item) => item.watch === true;
  const hasChannel = (name) => (slack?.channelFor ? Boolean(slack.channelFor(name).channel) : Boolean(slack?.available));

  /**
   * Whether a project's pull requests have a channel to go to: its own, or the console's. One with neither is not
   * tracked, as every pull request was not before projects had channels, so it is tracked once one is set.
   * @param {{name: string}|null} [project]  null for the default project
   */
  function postsFor(project = null) {
    return Boolean(slack?.available) && hasChannel(project?.name ?? defaultProjectName());
  }

  async function drop(item, why) {
    state.slackPending = pending().filter((p) => p !== item);
    checkedAt.delete(itemKey(item));
    store.save();
    console.log('slack: pull request no longer waiting', { number: item.number, why });
    await events.dropped?.(item, why);
  }

  /**
   * A resumed My Woodshed session: each watch of its pull request still waiting (one whose stop was not read yet)
   * starts a new run, its wait over and with nothing told, so the new run hears where the pull request stands rather
   * than running out on the old run's clock. A check reading GitHub meanwhile acts on nothing it read.
   * @param {string} sessionId
   */
  function renew(sessionId) {
    const ran = Boolean(expired()[sessionId]);
    delete expired()[sessionId];
    const items = pending().filter((p) => watched(p) && p.sessionId === sessionId);
    for (const item of items) {
      Object.assign(item, { since: new Date(now()).toISOString(), run: (item.run ?? 0) + 1 });
      for (const key of ['fedReview', 'fedSuite', 'passedSha', 'conflictSha', 'untoldSaid']) delete item[key];
      checkedAt.delete(itemKey(item));
    }
    if (items.length || ran) store.save();
  }

  /**
   * Once per session, and only for a pull request it opened: a resumed branch or a PR's own session finds one
   * older than the session. The URL is the session's word, so only its number is used. A watched one (a My Woodshed
   * session's) is never posted, and is watched only when it is the session's owner's (ownersPull), whenever it was
   * opened, so no session is told to push to a teammate's.
   * @param {object} session
   * @param {{name: string, default?: boolean}|null} [project]  the session's project: its pull request is on that repo
   * @param {{watch?: boolean}} [opts]
   * @returns {Promise<boolean|'later'>}  `later` for an app's pull request while the App's login is not read yet
   * @throws {Error}  when GitHub could not be read, which is worth trying again
   */
  async function track(session, project = null, { watch = false } = {}) {
    const number = Number(/\/pull\/(\d+)$/.exec(session.prUrl ?? '')?.[1]);
    if (!number) return false;
    // The URL's repo must be the project's: the number is read on the project's repo, where it may be another pull
    // request altogether.
    const urlRepo = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+$/i.exec(session.prUrl ?? '')?.[1] ?? null;
    if (project?.repo && (!urlRepo || urlRepo.toLowerCase() !== project.repo.toLowerCase())) {
      console.log('slack: pull request on another repo than the session\'s project, not tracked', { id: session.id, number, project: project.name ?? null });
      return false;
    }
    const other = project && !project.default ? project.name : null;
    // An app's pull request waiting for the App's login is read again a minute later, not at every tick.
    const waited = appWaits.get(session.id);
    if (watch && waited !== undefined && now() - waited < CHECK_EVERY_MS) return 'later';
    const pull = await gh({ project: other }).pull(number);
    let owners;
    try {
      owners = !watch || ownersPull(pull, session, ownApp());
    } catch (err) {
      if (waited === undefined) console.log('slack: an app\'s pull request waits for the App\'s login before it is watched', { id: session.id, number });
      appWaits.set(session.id, now());
      return 'later';
    }
    appWaits.delete(session.id);
    if (!owners) {
      console.log('slack: someone else\'s pull request, not watched', { id: session.id, number, author: pull.user?.login ?? null });
      return false;
    }
    if (!watch && Date.parse(pull.created_at) < Date.parse(session.createdAt)) {
      console.log('slack: pull request older than the session, not posted', { id: session.id, number });
      return false;
    }
    const same = (p) => p.number === number && (p.project ?? null) === other && (watch ? p.watch && p.sessionId === session.id : !p.watch);
    const known = pending().find(same);
    const key = itemKey({ number, project: other, sessionId: session.id, watch });
    if (watch && !known && hasExpired(session.id, key)) {
      console.log('slack: pull request watched as long as it may wait already, not watched again until the session is resumed', { id: session.id, number });
      return false;
    }
    if (!known) {
      pending().push({
        number, sessionId: session.id, since: new Date(now()).toISOString(), ...(other ? { project: other } : {}),
        // Each item keeps its repo: a default project replaced since is another repo, whose pull request it is not.
        // From its project, else from the pull request read just now on its project's repo.
        ...((project?.repo ?? pull.base?.repo?.full_name) ? { repo: project?.repo ?? pull.base.repo.full_name } : {}), ...(watch ? { watch: true } : {}),
      });
      store.save();
      console.log(watch ? 'slack: pull request watched for its session, until its review and suites pass' : 'slack: pull request waiting for its review and suites', { id: session.id, number });
    }
    return true;
  }

  // Each verdict and each commit's broken suites are handed over once; the item remembers which it last handed over.
  async function feedBack(item, pull, review, suites, runs, gates) {
    const sha = pull.head.sha;
    const asks = review?.state === 'CHANGES_REQUESTED' && review.commit_id === sha && item.fedReview !== review.id;
    const broken = suites.filter((s) => s.outcome === 'failed' || s.outcome === 'skipped');
    const suiteKey = `${sha}:${broken.map((s) => `${s.name}=${s.outcome}`).join(',')}`;
    const fedSuites = broken.length > 0 && item.fedSuite !== suiteKey;
    if (!asks && !fedSuites) return;
    const text = feedbackFor({ number: item.number, sha, review: asks ? review : null, broken: fedSuites ? broken : [], runs, gates, watch: watched(item) });
    const before = { fedReview: item.fedReview, fedSuite: item.fedSuite, run: item.run ?? 0 };
    if (asks) item.fedReview = review.id;
    if (fedSuites) item.fedSuite = suiteKey;
    store.save();
    console.log('slack: pull request feedback for its session', {
      number: item.number, sessionId: item.sessionId, changesRequested: asks, suites: fedSuites ? broken.map((s) => `${s.name}: ${s.outcome}`) : null,
    });
    const heard = await events.feedback?.(item, text, { stillWanted: stillWanted(item, before.run, sha), sha, untilMs: () => Date.parse(item.since) + giveUpMs() - now() });
    if (heard === 'later') untold(item, before);
    else if (heard === true) told(item);
    return heard;
  }

  // A watched session that could not be typed into just now (claude not open, or statusd not answering) is told again
  // at the next check: nothing is held for it, which a later Resume would type in long after.
  // For the fleet to ask after its own reads, just before typing in: the watch is still this run's and not over, and
  // the pull request is still open on the commit the text is about (a push meanwhile makes it the old commit's).
  function stillWanted(item, run, sha) {
    return async () => {
      if (!watched(item)) return true;
      if ((item.run ?? 0) !== run || !pending().includes(item) || watchOver(item)) return false;
      const latest = await gh(item).pull(item.number);
      return latest.state === 'open' && latest.head?.sha === sha && (item.run ?? 0) === run && pending().includes(item) && !watchOver(item);
    };
  }

  // A session off the list keeps nothing here.
  function forgetGoneSessions() {
    const gone = Object.keys(expired()).filter((id) => !sessionKnown(id));
    for (const id of gone) delete expired()[id];
    if (gone.length) store.save();
  }

  // Told at last: the watch goes back to being read when a webhook says so, and logs the next miss again.
  function told(item) {
    if (!item.untoldSaid) return;
    delete item.untoldSaid;
    store.save();
  }

  function untold(item, { run, ...before }) {
    // A resume while the session was being told has already started the watch over: its reset stands.
    if ((item.run ?? 0) !== run) return;
    const said = item.untoldSaid;
    Object.assign(item, before, { untoldSaid: true });
    store.save();
    // Once until it is told: claude may stay closed for a while, and it is tried every minute.
    if (!said) console.log('slack: watched pull request\'s session not told yet, tried again at each check', { number: item.number, sessionId: item.sessionId });
  }

  // A watched pull request passed its gates on its head commit: the session hears it once for that commit, with the
  // approval's notes to read. It stays watched, so a fix pushed after it is followed to its own verdict.
  async function tellPassed(item, pull, review, suites, gates) {
    const sha = pull.head.sha;
    if (item.passedSha === sha) return undefined;
    const before = { passedSha: item.passedSha, run: item.run ?? 0 };
    item.passedSha = sha;
    store.save();
    console.log('slack: watched pull request passed its review and suites', { number: item.number, sessionId: item.sessionId, sha: sha.slice(0, 7) });
    const heard = await events.feedback?.(item, passedNotesFor({ number: item.number, sha, review, suites, gates }), { stillWanted: stillWanted(item, before.run, sha), sha, untilMs: () => Date.parse(item.since) + giveUpMs() - now() });
    if (heard === 'later') untold(item, before);
    else if (heard === true) told(item);
    return heard;
  }

  // The pull request conflicts with its base branch: the session hears it once for each head commit, so a merge that
  // still conflicts after the base moved again is told again, and one it could not push is not told over and over.
  async function tellConflict(item, pull, gates) {
    // One tracked before items kept their repo cannot be told from another repo's of the same number: its session
    // hears nothing of a conflict, which would name that repo's branch and commit.
    if (!item.repo) return undefined;
    const sha = pull.head.sha;
    if (item.conflictSha === sha) return undefined;
    const before = { conflictSha: item.conflictSha, run: item.run ?? 0 };
    item.conflictSha = sha;
    store.save();
    console.log('slack: pull request conflicts with its base branch, its session told', {
      number: item.number, sessionId: item.sessionId, sha: sha.slice(0, 7), base: pull.base?.ref ?? null, watch: watched(item),
    });
    const text = conflictFor({ number: item.number, sha, base: pull.base?.ref ?? null, gates: hasNoGates(gates) ? null : gates, watch: watched(item) });
    let heard;
    try {
      heard = await events.feedback?.(item, text, {
        why: 'merge conflict', stillWanted: stillWanted(item, before.run, sha), sha, untilMs: () => Date.parse(item.since) + giveUpMs() - now(),
      });
    } catch (err) {
      // A resume that failed is tried again at the next check, not taken for told.
      if ((item.run ?? 0) === before.run) item.conflictSha = before.conflictSha;
      store.save();
      throw err;
    }
    if (heard === 'later') untold(item, before);
    else if (heard === true) told(item);
    return heard;
  }

  // A My Woodshed session's pull request: its session hears each verdict and broken suite, and the pass, and nothing
  // is posted or written on GitHub.
  // Whether a watch is over: its session no longer listens for this pull request, or its wait ran out. Asked before
  // GitHub is read and again before the session is told, since the reads take a while.
  function watchOver(item) {
    if (listening(item) === 'ended') return 'its session ended';
    if (now() - Date.parse(item.since) > giveUpMs()) return 'watched as long as a pull request may wait';
    return null;
  }

  const listening = (item) => events.listening?.(item) ?? 'yes';
  const sameRepo = (item) => events.sameRepo?.(item) ?? true;

  // A watch dropped for its wait running out is remembered, so it is not started again by the session coming back.
  async function endWatch(item, why) {
    if (why === 'watched as long as a pull request may wait') {
      const keys = expired()[item.sessionId] ?? [];
      if (!keys.includes(itemKey(item))) expired()[item.sessionId] = [...keys, itemKey(item)];
    }
    return drop(item, why);
  }

  async function watchOne(item) {
    if (watchOver(item)) return endWatch(item, watchOver(item));
    // A resume while GitHub is read starts a new run of the watch: nothing read for the old one is acted on, not even
    // to drop it. Asked after each read.
    const run = item.run ?? 0;
    const renewed = () => (item.run ?? 0) !== run || !pending().includes(item);
    // A session on another pull request, or a branch with none, for now (or statusd's lookup failed): the watch waits,
    // keeping what it told, so nothing is told twice when the session is back on it. It still ends if the pull request
    // closes meanwhile.
    // Its session ended, or its project left or changed, during a read: nothing read is acted on.
    const over = () => watchOver(item);
    if (listening(item) === 'elsewhere') {
      const gates = await gatesOf(item.project ?? null, item.number);
      const pull = await gh(item).pull(item.number);
      if (renewed()) return;
      if (over()) return endWatch(item, over());
      if (hasNoGates(gates)) return drop(item, 'no review or suite to watch');
      if (pull.state !== 'open') return drop(item, 'closed');
      return;
    }
    const gates = await gatesOf(item.project ?? null, item.number);
    if (renewed()) return;
    if (over()) return endWatch(item, over());
    if (hasNoGates(gates)) return drop(item, 'no review or suite to watch');
    const pull = await gh(item).pull(item.number);
    if (renewed()) return;
    if (over()) return endWatch(item, over());
    if (pull.state !== 'open') return drop(item, 'closed');
    const runs = await gh(item).checkRuns(pull.head.sha);
    const { passed, review, suites } = await gatesPassed(item, pull, runs, gates);
    // A push during these reads makes them the old commit's: nothing is said of it, and the next check reads the new
    // one. A close during them ends the watch.
    const latest = await gh(item).pull(item.number);
    if (renewed()) return;
    if (watchOver(item)) return endWatch(item, watchOver(item));
    if (latest.state !== 'open') return drop(item, 'closed');
    if (listening(item) === 'elsewhere') return;
    if (latest.head?.sha !== pull.head.sha) return;
    // A conflict comes first: its checks will not run, and a pass read before it is no longer one.
    const heard = conflicts(latest) ? await tellConflict(item, latest, gates)
      : passed ? await tellPassed(item, pull, review, suites, gates) : await feedBack(item, pull, review, suites, runs, gates);
    if (heard === false) return drop(item, 'its session ended');
  }

  // Once per pull request: the session is told of the approval and the post waits, so the review's notes are at least read.
  async function holdForNotes(item, pull, review, gates) {
    if (!item.heldAt) {
      const notes = approvalNotesFor({ number: item.number, sha: pull.head.sha, review, gates, graceMinutes: APPROVAL_GRACE_MS / 60_000 });
      const heard = await events.feedback?.(item, notes);
      item.heldAt = new Date(now()).toISOString();
      store.save();
      console.log('slack: approved, holding the post for the session to read the notes', { number: item.number, sessionId: item.sessionId, heard: heard === true });
      if (heard !== true) item.heldAt = new Date(now() - APPROVAL_GRACE_MS).toISOString();
      return heard === true;
    }
    return now() - Date.parse(item.heldAt) < APPROVAL_GRACE_MS;
  }

  // The session may be gone by now, so the console speaks for it, and tags whoever started it.
  async function escalate(item, pull, review, suites, gates, blockers = []) {
    const starter = /Started by @([A-Za-z0-9-]+)/.exec(pull.body ?? '')?.[1] ?? null;
    const conflict = Boolean(item.repo) && conflicts(pull);
    // A conflict is said apart, with its base branch: it is not listed again with the rest.
    const body = gaveUpComment({ starter, pull, review, suites, gates: hasNoGates(gates) ? null : gates, conflict, postedBefore: Boolean(item.post), blockers: blockers.filter((b) => b.kind !== 'conflict') });
    // The ticket is read from the PR body's `Closes #N` / `Part of #N` line, so a stuck PR is not lost in the ticket either.
    const ticket = Number(/\b(?:closes|fixes|resolves|part of)\s+#(\d+)/i.exec(pull.body ?? '')?.[1]) || null;
    const targets = ticket && ticket !== item.number ? [item.number, ticket] : [item.number];
    for (const number of targets) {
      try {
        await gh(item).comment(number, number === item.number ? body : `${body} The pull request is #${item.number}: ${pull.html_url}`);
        console.log('slack: told a thread why the pull request gave up', {
          number, pull: item.number, tagged: Boolean(starter), review: review?.state ?? null, suites: suites.map((s) => s.outcome),
        });
      } catch (err) {
        console.warn('slack: could not comment on a thread', { number, pull: item.number, message: firstLine(err) });
      }
    }
  }

  // A suite's workflow path filters, read from the default branch. Null when they cannot be read: the suite is then
  // waited for, as one that runs.
  async function filtersOf(item, suite) {
    try {
      const text = await gh(item).defaultBranchFile(suite.workflow);
      if (text === null) throw new Error('the workflow file is not on the default branch');
      return pullRequestFilters(text);
    } catch (err) {
      console.warn('slack: a suite\'s path filters not read, waiting for it', { number: item.number, suite: suite.name, workflow: suite.workflow, message: firstLine(err) });
      return null;
    }
  }

  // A pull request touching only paths a suite's workflow ignores gets no jobs from it, ever, so it must not wait for
  // them. Kept for each head commit, unless a workflow could not be read, which is tried again at the next check.
  async function suitesNeverRunning(item, sha, gates) {
    if (item.suitesPathsSha === sha) return new Set(item.suitesNever);
    const files = await gh(item).pullFiles(item.number);
    const never = [];
    let unread = false;
    for (const suite of gates.suites) {
      const filters = await filtersOf(item, suite);
      unread ||= !filters;
      if (filters && suiteNeverRuns(files, filters)) never.push(suite.name);
    }
    if (!unread) {
      item.suitesPathsSha = sha;
      item.suitesNever = never;
      store.save();
    }
    if (never.length) console.log('slack: a suite does not run for these paths, not waiting for it', { number: item.number, sha: sha.slice(0, 7), suites: never });
    return new Set(never);
  }

  /** @returns {Promise<{name: string, suite: object, outcome: string}[]>}  each suite's outcome on the head commit */
  async function suiteOutcomes(item, sha, runs, gates) {
    const outcomes = gates.suites.map((suite) => ({ name: suite.name, suite, outcome: suiteOutcome(runs, suite) }));
    if (!outcomes.some((s) => s.outcome === 'none')) return outcomes;
    const never = await suitesNeverRunning(item, sha, gates);
    return outcomes.map((s) => (s.outcome === 'none' && never.has(s.name) ? { ...s, outcome: 'green', notRun: true } : s));
  }

  // The QA check runs once the review approves, on a pull request with its label, and is posted when it has a verdict.
  // The brief waits for that check on the head commit, from when the commit was first seen approved and green.
  function qaFor(item, pull, runs, qa) {
    if (!qa) return { waiting: false, check: null, notRun: 'not configured' };
    const sha = pull.head.sha;
    const { finished, check } = qaCheckFrom(runs, qa, ownApp());
    if (finished) return { waiting: false, check, notRun: null };
    if (!(pull.labels ?? []).some((l) => l.name === qa.label)) return { waiting: false, check: null, notRun: `no ${qa.label} label` };
    if (item.qaSha !== sha) {
      item.qaSha = sha;
      item.qaSince = new Date(now()).toISOString();
      store.save();
      console.log('slack: approved and green, waiting for the QA check', { number: item.number, sha: sha.slice(0, 7), check: qa.check, waitMinutes: qaWaitMs() / 60_000 });
    }
    if (now() - Date.parse(item.qaSince) < qaWaitMs()) return { waiting: true };
    console.log('slack: the QA check did not finish in time, the brief says it was not run', { number: item.number, sha: sha.slice(0, 7) });
    return { waiting: false, check: null, notRun: `it did not finish within ${Math.round(qaWaitMs() / 60_000)} minutes` };
  }

  // One brief comment for each pull request, kept up to date: the one this console left before is edited.
  async function writeBriefComment(item, comments, body) {
    const existing = comments.find((c) => c.id === item.briefCommentId) ?? briefCommentIn(comments);
    if (existing) {
      await gh(item).updateComment(existing.id, body);
      return { id: existing.id, updated: true };
    }
    const id = await gh(item).comment(item.number, body);
    item.briefCommentId = id;
    store.save();
    return { id, updated: false };
  }

  // A merge risk check's details_url is only a claim: GitHub says which workflow the run it links really is.
  async function reviewRunsFor(item, runs, sha, gates) {
    const trusted = new Set();
    for (const id of mergeRiskRunIds(runs, sha, gates?.mergeRisk?.check ?? null)) {
      const run = await gh(item).workflowRun(id);
      const path = String(run?.path ?? '').split('@')[0];
      // The run's own commit too, so a link to the review of another pull request does not pass.
      if (path === gates.review.workflow && run?.head_sha === sha) trusted.add(id);
      else console.warn('slack: a merge risk check not from the review\'s workflow, ignored', { number: item.number, runId: id, path, sameCommit: run?.head_sha === sha });
    }
    return trusted;
  }

  async function announce(item, { pull, review, runs, suites, qa, gates }) {
    const [comments, reviewRuns] = await Promise.all([gh(item).issueComments(item.number), reviewRunsFor(item, runs, pull.head.sha, gates)]);
    const args = { pull, review, runs, comments: comments ?? [], suites, qa, gates, reviewRuns, ownApp: ownApp() };
    const written = await writeBriefComment(item, comments ?? [], buildBrief(args).comment);
    const brief = buildBrief({ ...args, commentUrl: written.id ? `${pull.html_url}#issuecomment-${written.id}` : null });
    console.log('slack: decision brief written on the pull request', { number: item.number, commentId: written.id, updated: written.updated, ...brief.facts });
    // No `mergeRisk`, no risk tag on the post: undefined leaves it out, where null says the check was not posted.
    const tier = gates?.mergeRisk ? brief.tier : undefined;
    // A post's thread is its repo's: a pull request of the same number on another repo never goes in it.
    if (item.post && !sameRepo(item)) return drop(item, 'its repo is not its project\'s any more');
    const posted = item.post?.channel && item.post.ts && slack.reply ? await postAgain(item, pull, brief) : await slack.postPr({
      title: pull.title, url: pull.html_url, tier, brief: brief.slack, mention: (await events.mention?.(item)) ?? null, project: projectOf(item),
    });
    if (!posted) {
      await maybeAutoMerge(item, { pull, brief, runs, qa, gates });
      return drop(item, 'Slack did not take it');
    }
    // What is read and done after the post is this repo's pull request alone (onItemRepo).
    item.repo ??= pull.base?.repo?.full_name ?? null;
    if (posted?.channel) item.post = { channel: posted.channel, ts: posted.ts ?? null };
    // In Slack: it keeps waiting, and its session with it, until it can merge; after that it is followed for a conflict.
    follow(item);
    item.mergeSince = new Date(now()).toISOString();
    store.save();
    console.log('slack: pull request posted, waiting until it can merge', { number: item.number, sessionId: item.sessionId, waitHours: mergeWaitMs() / 3_600_000 });
    await events.posted?.(item);
    const decision = await maybeAutoMerge(item, { pull, brief, runs, qa, gates });
    // Only checks still running held the merge: the pull request waits for them, and is decided again, not posted again.
    if (decision?.retry) {
      item.autoMergeSince = new Date(now()).toISOString();
      store.save();
      return;
    }
    return mergeWatch(item);
  }

  // A posted pull request: whether it can merge now, read afresh. One that can, or that closed, stops waiting; one past
  // the merge wait gives up with a note on it; otherwise its session hears what it can act on.
  async function mergeWatch(item) {
    let read;
    try {
      read = await mergeReads(item);
    } catch (err) {
      // GitHub not answering is tried again at the next check, but never past the wait's end: the wait is bounded, so
      // once it ran out a failed read ends it on what was last read, and the note says GitHub could not be read.
      if (!item.mergeSince || now() - Date.parse(item.mergeSince) <= mergeWaitMs()) throw err;
      console.warn('slack: posted pull request not read when its merge wait ran out, ended on what was last read', { number: item.number, sessionId: item.sessionId, message: firstLine(err) });
      await noteMergeWaitEnded(item, null, (item.lastRead?.pending ?? []).map((text) => ({ text, kind: 'unknown' })), { unread: true });
      return drop(item, 'not ready to merge in time');
    }
    // Only what GitHub answered is past here: a stop or a message that fails is no read that failed.
    return mergeAct(item, read);
  }

  // GitHub's answers for one check of a posted pull request, read before anything is done with them.
  async function mergeReads(item) {
    const gates = await gatesOf(item.project ?? null, item.number);
    const pull = await gh(item).pull(item.number);
    // Its project's repo is another now (a default project replaced): the same number there is someone else's pull
    // request, so nothing more of it is read.
    if (!onItemRepo(item, pull) || pull.state !== 'open') return { gates, pull };
    const [runs, reviews, threads] = await Promise.all([gh(item).checkRuns(pull.head.sha), gh(item).reviews(item.number), gh(item).reviewThreads(item.number)]);
    return { gates, pull, runs, reviews, threads };
  }

  async function mergeAct(item, { gates, pull, runs, reviews, threads }) {
    // Nothing of another repo's pull request of that number is told or commented on.
    if (!onItemRepo(item, pull)) return drop(item, 'its project is on another repo now');
    if (pull.state !== 'open') return drop(item, pull.merged_at || pull.merged ? 'merged' : 'closed');
    const sha = pull.head.sha;
    const blockers = mergeBlockers({ pull, runs, reviews, threads, ignore: [gates?.mergeRisk?.check].filter(Boolean) });
    if (!blockers.length) return drop(item, 'ready to merge');
    const said = `${sha}:${blockers.map((b) => b.key ?? b.text).join('|')}`;
    if (item.mergeSaid !== said) {
      item.mergeSaid = said;
      // What a wait that runs out while GitHub does not answer says was pending, and whom it tags.
      item.lastRead = { sha, pending: blockers.map((b) => b.text), starter: starterOf(pull) };
      store.save();
      console.log('slack: posted pull request cannot merge yet', { number: item.number, sessionId: item.sessionId, sha: sha.slice(0, 7), pending: blockers.map((b) => b.kind) });
    }
    if (now() - Date.parse(item.mergeSince) > mergeWaitMs()) {
      await noteMergeWaitEnded(item, pull, blockers);
      return drop(item, 'not ready to merge in time');
    }
    // A conflict comes first, with how to merge the base branch in: its checks do not run until it is resolved.
    if (conflicts(pull)) {
      const heard = await tellConflict(item, pull, gates);
      return heard === false ? drop(item, 'its session ended') : undefined;
    }
    await tellBlockers(item, pull, blockers, gates, { posted: true });
  }

  // The session hears what it can act on (a failed check, changes asked for, threads left open, a conflict), once for
  // each head commit and what is left to act on: a session told already is not told again on every read.
  async function tellBlockers(item, pull, blockers, gates, { posted }) {
    const sha = pull.head.sha;
    const actionable = blockers.filter((b) => b.act);
    // By each blocker's key: threads by their ids, so one resolved and another opened on the same head is told again.
    const told = `${sha}:${actionable.map((b) => b.key ?? b.text).join('|')}`;
    if (!actionable.length || item.mergeTold === told) return;
    const heard = await events.feedback?.(item, mergeBlockedNotesFor({ number: item.number, sha, repo: pull.base?.repo?.full_name ?? '', blockers, gates, posted }), { sha });
    // Kept once it was handed over: a delivery that threw, or a session not typed into just now, is told at the next check.
    if (heard === 'later') return;
    item.mergeTold = told;
    store.save();
    console.log(posted ? 'slack: posted pull request\'s session told what keeps it from merging' : 'slack: session told what holds its approved pull request\'s post',
      { number: item.number, sessionId: item.sessionId, sha: sha.slice(0, 7), pending: actionable.map((b) => b.kind) });
  }

  // What holds the post of a pull request whose review and suites passed: any other check not green, a draft, a
  // conflict, or a review thread left unresolved. A person's review is what the post asks for, so it comes after; the
  // QA check is waited for apart (qaFor), and the merge risk check is the review's tier.
  async function postBlockers(item, pull, runs, gates) {
    const threads = await gh(item).reviewThreads(item.number);
    const ignore = [gates?.mergeRisk?.check, gates?.qa?.check].filter(Boolean);
    return mergeBlockers({ pull, runs, reviews: [], threads, ignore }).filter((b) => b.kind !== 'review' && b.kind !== 'changes');
  }

  const starterOf = (pull) => /Started by @([A-Za-z0-9-]+)/.exec(pull.body ?? '')?.[1] ?? null;

  // Whether the pull request read is on the repo the item was tracked or posted on (an item with none never gets this
  // far, checkOne). An answer that names no base repo is taken as its own: GitHub's always names one.
  function onItemRepo(item, pull) {
    const repo = pull.base?.repo?.full_name;
    if (!item.repo || !repo) return Boolean(item.repo);
    return String(repo).toLowerCase() === String(item.repo).toLowerCase();
  }

  // The console speaks for the session it is about to stop, and tags whoever started it.
  // `pull` null when GitHub did not answer: the note is written from what was last read (`lastRead`).
  async function noteMergeWaitEnded(item, pull, blockers, { unread = false } = {}) {
    const starter = pull ? starterOf(pull) : item.lastRead?.starter ?? null;
    const sha = pull?.head?.sha ?? item.lastRead?.sha ?? null;
    const hours = Math.round(mergeWaitMs() / 3_600_000);
    try {
      await gh(item).comment(item.number, mergeWaitEndedComment({ starter, sha, hours, blockers, unread }));
      console.log('slack: told the pull request why its session stopped waiting for it to merge', { number: item.number, tagged: Boolean(starter), pending: blockers.map((b) => b.kind), unread });
    } catch (err) {
      console.warn('slack: could not comment on a thread', { number: item.number, pull: item.number, message: firstLine(err) });
    }
  }

  // A pull request posted before, that went back to wait after a conflict: it is approved and green again, and says so
  // in its post's thread rather than in a new post. Slack refusing the reply leaves it posted, as a brief refused is.
  async function postAgain(item, pull, brief) {
    const { channel, ts } = item.post;
    const head = `🔁 The conflicts with \`${pull.base?.ref ?? 'its base branch'}\` are resolved, and it is approved and green again at \`${pull.head.sha.slice(0, 7)}\`.`;
    let replied = false;
    try {
      replied = await slack.reply({ channel, threadTs: ts, markdown: `${head}\n\n${brief.slack}` });
    } catch (err) {
      console.warn('slack: decision brief not replied', { url: pull.html_url, message: firstLine(err) });
    }
    console.log('slack: pull request back in its thread, its conflicts resolved', { number: item.number, sha: pull.head.sha.slice(0, 7), replied: Boolean(replied) });
    return item.post;
  }

  // A posted pull request is followed for a conflict, once: one already followed keeps its entry.
  function follow(item) {
    // One with no repo kept cannot be told from another repo's of the same number later: it is not followed.
    if (item.watch || !item.repo) return;
    const same = (e) => e.number === item.number && (e.project ?? null) === (item.project ?? null);
    if (followed().some(same)) return;
    followed().push({
      number: item.number, sessionId: item.sessionId, repo: item.repo, postedAt: new Date(now()).toISOString(), ...(item.project ? { project: item.project } : {}),
      ...(item.post ? { post: item.post } : {}), ...(item.briefCommentId ? { briefCommentId: item.briefCommentId } : {}),
    });
    // The post's own reads stand for its first: it is read again five minutes on.
    postedCheckedAt.set(keyOf(item.number, item.project), now());
    store.save();
  }

  function unfollow(entry, why) {
    state.slackPosted = followed().filter((e) => e !== entry);
    postedCheckedAt.delete(keyOf(entry.number, entry.project));
    store.save();
    console.log('slack: posted pull request no longer followed for conflicts', { number: entry.number, why });
  }

  // A posted pull request whose base branch moved on under it: back to wait, with its session resumed to merge the base
  // branch in. One still waiting for its merge (or put back already) is left to that.
  async function checkPosted(entry) {
    if (!sameRepo(entry)) return unfollow(entry, 'its repo is not its project\'s any more');
    if (events.resumable && !events.resumable(entry)) return unfollow(entry, 'its session can no longer be resumed');
    if (pending().some((p) => !p.watch && p.number === entry.number && (p.project ?? null) === (entry.project ?? null))) return;
    const pull = await gh(entry).pull(entry.number);
    // The project may have changed during the read.
    if (!sameRepo(entry)) return unfollow(entry, 'its repo is not its project\'s any more');
    if (pull.state !== 'open') return unfollow(entry, 'closed');
    if (!conflicts(pull)) return;
    const gates = await gatesOf(entry.project ?? null, entry.number);
    state.slackPosted = followed().filter((e) => e !== entry);
    postedCheckedAt.delete(keyOf(entry.number, entry.project));
    const item = {
      number: entry.number, sessionId: entry.sessionId, repo: entry.repo, since: new Date(now()).toISOString(), ...(entry.project ? { project: entry.project } : {}),
      ...(entry.post ? { post: entry.post } : {}), ...(entry.briefCommentId ? { briefCommentId: entry.briefCommentId } : {}),
    };
    pending().push(item);
    store.save();
    console.log('slack: posted pull request conflicts with its base branch, waiting again', { number: entry.number, sessionId: entry.sessionId, base: pull.base?.ref ?? null });
    const heard = await tellConflict(item, pull, gates);
    if (heard === false) return drop(item, 'its session ended');
  }

  // Merge the pull request when the auto-merge rules pass. Reached only with the review approving the head and every
  // suite green; this adds the owner's rules (console/autoMerge.mjs) and the writes that cannot be taken back. The head
  // the brief read goes to GitHub, so a push since this check makes GitHub refuse rather than merge the wrong commit.
  async function maybeAutoMerge(item, { pull, brief, runs, qa, gates }) {
    const autoMerge = gates?.autoMerge ?? null;
    if (!autoMerge?.enabled) return null;
    // A repo connected to several consoles merges from the one that does its automatic work, never from two at once.
    const login = ownApp()?.login ?? null;
    const [app, name = null] = (gates.runsOn ?? '').split('/');
    if (gates.runsOn && (login !== app || (name !== null && name !== runsOnName()))) {
      console.log('auto-merge: held', { number: item.number, reason: 'pullRequests.runsOn names another console', runsOn: gates.runsOn, login, project: projectOf(item) });
      return null;
    }
    // A fork's branch, or one whose fork was deleted (`head.repo` null), is not the repo's own: a person merges it.
    if (!pull.head?.repo?.full_name || pull.head.repo.full_name !== pull.base?.repo?.full_name) {
      console.log('auto-merge: held', { number: item.number, reason: 'the head branch is not in the repo itself', project: projectOf(item) });
      return null;
    }
    // A pull request into another branch (a release, a stacked one) lands where the review's rules were not written for.
    if (!pull.base?.ref || pull.base.ref !== pull.base.repo?.default_branch) {
      console.log('auto-merge: held', { number: item.number, reason: 'it does not target the default branch', project: projectOf(item) });
      return null;
    }
    const files = await safely('auto-merge files', () => gh(item).pullFileChanges(item.number));
    const decision = autoMergeDecision({
      autoMerge, tier: brief.tier, qaConfigured: Boolean(gates?.qa), qaConclusion: qa.check?.conclusion ?? null, qaTitle: qa.check?.output?.title ?? null,
      files: files === undefined ? null : files, ...otherChecks(runs, [gates?.mergeRisk?.check, gates?.qa?.check].filter(Boolean)),
    });
    if (!decision.merge) {
      console.log('auto-merge: held', { number: item.number, reason: decision.reason, retry: decision.retry, project: projectOf(item) });
      return decision;
    }
    const info = await safely('auto-merge info', () => gh(item).mergeInfo(item.number));
    const blocked = !info || info.state !== 'open' || info.draft ? 'not open, a draft, or unread'
      : info.inMergeQueue ? 'already in the merge queue'
        : info.mergeableState === 'dirty' ? 'a conflict blocks it'
          : info.headSha !== pull.head.sha ? 'the head moved' : null;
    if (blocked) {
      console.log('auto-merge: not merging', { number: item.number, reason: blocked, project: projectOf(item) });
      return decision;
    }
    // `unknown` is GitHub not having worked it out yet. `unstable` is a commit status (not a check run, which the
    // decision read) failing or pending: a failing one holds for good, a pending one is decided again.
    if (info.mergeableState === 'unknown' || info.mergeableState === 'unstable') {
      const status = info.mergeableState === 'unstable' ? await safely('auto-merge status', () => gh(item).combinedStatus(pull.head.sha)) : 'pending';
      const failed = status === 'failure' || status === 'error';
      const reason = info.mergeableState === 'unknown' ? 'GitHub has not worked out whether it can merge' : failed ? 'a commit status is failing' : 'a commit status is pending';
      console.log('auto-merge: held', { number: item.number, reason, retry: !failed, project: projectOf(item) });
      return { merge: false, reason, retry: !failed };
    }
    try {
      if (info.mergeQueueEnabled) {
        const position = await gh(item).enqueuePull(info.nodeId, info.headSha);
        console.log('auto-merge: enqueued', { number: item.number, position: position ?? null, reason: decision.reason });
        await tellThread(item, `Added to the merge queue: ${decision.reason}.`);
      } else {
        const sha = await gh(item).squashMergePull(item.number, info.headSha, `${pull.title} (#${item.number})`);
        const short = typeof sha === 'string' ? sha.slice(0, 7) : null;
        console.log('auto-merge: merged', { number: item.number, sha: short, reason: decision.reason });
        await tellThread(item, `Merged${short ? ` as \`${short}\`` : ''}: ${decision.reason}.`);
      }
    } catch (err) {
      console.warn('auto-merge: the merge failed', { number: item.number, message: firstLine(err) });
    }
    return decision;
  }

  // A pull request posted already, whose merge waited only on checks still running: decided again with each read, and
  // let go once the decision is final or the wait runs out, back to waiting until it can merge. It is never posted twice.
  async function decideAgain(item) {
    const gates = await gatesOf(item.project ?? null, item.number);
    const pull = await gh(item).pull(item.number);
    if (!onItemRepo(item, pull)) return drop(item, 'its project is on another repo now');
    if (pull.state !== 'open') return drop(item, pull.merged_at || pull.merged ? 'merged' : 'closed');
    // A conflict ends the deciding: the wait until it can merge tells the session to merge its base branch in.
    if (conflicts(pull)) return autoMergeDone(item, 'conflicts with its base branch');
    if (now() - Date.parse(item.autoMergeSince) > Math.min(giveUpMs(), AUTO_MERGE_WAIT_MS)) return autoMergeDone(item, 'checks still running when the wait ran out');
    const runs = await gh(item).checkRuns(pull.head.sha);
    const { passed, review, suites } = await gatesPassed(item, pull, runs, gates);
    if (!passed) return autoMergeDone(item, 'no longer approved and green');
    const qa = qaFor(item, pull, runs, gates?.qa ?? null);
    const comments = (await gh(item).issueComments(item.number)) ?? [];
    const reviewRuns = await reviewRunsFor(item, runs, pull.head.sha, gates);
    const brief = buildBrief({ pull, review, runs, comments, suites, qa, gates, reviewRuns, ownApp: ownApp() });
    const decision = await maybeAutoMerge(item, { pull, brief, runs, qa, gates });
    if (!decision?.retry) return autoMergeDone(item, 'auto-merge decided');
  }

  // The auto-merge is decided: the pull request goes on waiting until it can merge (one merged just now is read closed).
  async function autoMergeDone(item, why) {
    delete item.autoMergeSince;
    // One posted before posts waited to merge has none: its wait starts now.
    item.mergeSince ??= new Date(now()).toISOString();
    store.save();
    console.log('auto-merge: no longer deciding, waiting until it can merge', { number: item.number, why });
    return mergeWatch(item);
  }

  // The pull request's Slack post says the console merged it: a reaction on the post, so the channel sees it at a glance,
  // and a line in its thread. `:merge:` is a custom emoji many workspaces add; one without it gets ✅. Best effort: Slack
  // failing leaves the merge as it is.
  async function tellThread(item, text) {
    const { channel, ts } = item.post ?? {};
    if (!channel || !ts) return;
    const merge = await slack.react?.({ channel, ts, name: 'merge' });
    if (merge?.error === 'invalid_name') await slack.react?.({ channel, ts, name: 'white_check_mark' });
    await safely('auto-merge Slack reply', () => slack.reply?.({ channel, threadTs: ts, markdown: `🤖 ${text}` }));
  }

  /** @returns {Promise<{passed: boolean, review: object|null, suites: object[]}>}  whether the gates passed on the head */
  async function gatesPassed(item, pull, runs, gates) {
    if (hasNoGates(gates)) {
      if (!item.noGatesSaid) {
        item.noGatesSaid = true;
        store.save();
        console.log('slack: no review or suite configured, waiting for the pull request to be out of draft with its checks passing', { number: item.number });
      }
      // A pull request's checks show a few seconds after it opens: none yet is not passing, until a repo with no CI
      // has had time to show some.
      const settled = runs.length > 0 || now() - Date.parse(item.since) >= NO_CHECKS_WAIT_MS;
      return { passed: !pull.draft && settled && checksPass(runs), review: null, suites: [] };
    }
    const reviews = gates.review ? await gh(item).reviews(item.number) : [];
    const review = reviewVerdict(reviews, gates.review);
    const suites = await suiteOutcomes(item, pull.head.sha, runs, gates);
    // An approval of an older commit does not cover a fix pushed since: wait for the review of the head.
    const approved = !gates.review || (review?.state === 'APPROVED' && (!review.commit_id || review.commit_id === pull.head.sha));
    return { passed: approved && suites.every((s) => s.outcome === 'green'), review, suites };
  }

  // Every read and write of one check goes to the repo the check started on: a project removed meanwhile must not move
  // the rest of them to the default project's repo, where the number is another pull request.
  async function checkOne(item) {
    // Saved by a console from before items kept their repo: its number may be another repo's pull request now (a default
    // project replaced), so nothing of it is read or acted on. The fleet tracks an unposted one again, bound this time.
    if (!watched(item) && !item.repo) return drop(item, UNBOUND_PULL);
    // Every read and write of this check goes to the item's own repo, on a client no change of the project's repo moves
    // midway (`forRepo`); a project on another repo by now lets the item go before anything is read.
    const client = gh(item);
    if (item.repo && client.repo && String(client.repo).toLowerCase() !== String(item.repo).toLowerCase()) return drop(item, 'its project is on another repo now');
    pinned.set(item, item.repo && client.repo && client.forRepo ? client.forRepo(client.repo) : client);
    try {
      return await checkPinned(item);
    } finally {
      pinned.delete(item);
    }
  }

  async function checkPinned(item) {
    if (watched(item)) return watchOne(item);
    return checkShared(item);
  }

  async function checkShared(item) {
    // A shared item keeps its repo: once that is no longer its project's (a default project replaced by another repo),
    // the number names another repo's pull request, which nothing of this item's session may be told of. Before any read.
    if (!sameRepo(item)) return drop(item, 'its repo is not its project\'s any more');
    // An auto-merge still being decided when the merge wait ran out ends with the wait, as any other.
    if (item.autoMergeSince && item.mergeSince && now() - Date.parse(item.mergeSince) > mergeWaitMs()) {
      delete item.autoMergeSince;
      store.save();
      return mergeWatch(item);
    }
    if (item.autoMergeSince) return decideAgain(item);
    if (item.mergeSince) return mergeWatch(item);
    const gates = await gatesOf(item.project ?? null, item.number);
    const pull = await gh(item).pull(item.number);
    if (!onItemRepo(item, pull)) return drop(item, 'its project is on another repo now');
    if (pull.state !== 'open') return drop(item, 'closed');
    const gaveUp = now() - Date.parse(item.since) > giveUpMs();
    const runs = await gh(item).checkRuns(pull.head.sha);
    const { passed, review, suites } = await gatesPassed(item, pull, runs, gates);
    const blocked = Boolean(item.repo) && conflicts(pull);
    // Approved and green by the project file's gates: the rest of CI and the review threads are seen to before the post.
    // A conflict is held apart (below), with its own message.
    const blockers = passed && !blocked ? (await postBlockers(item, pull, runs, gates)).filter((b) => b.kind !== 'conflict') : [];
    // The minute's reads for GitHub's answer last only while it is ready and that answer is unknown.
    if (item.unknownSince && !(passed && !blocked && !gaveUp && pull.mergeable_state === 'unknown')) {
      delete item.unknownSince;
      store.save();
    }
    if (gaveUp && (!passed || blocked || blockers.length)) {
      // Its project may have left during the reads: nothing is written or told for a repo no longer its own.
      if (!sameRepo(item)) return drop(item, 'its repo is not its project\'s any more');
      await escalate(item, pull, review, suites, gates, blockers);
      const reviewState = gates?.review ? review?.state ?? 'none' : 'not configured';
      await events.gaveUp?.(item, { number: item.number, url: pull.html_url, review: reviewState, suites: suites.map(({ name, outcome }) => ({ name, outcome })) });
      return drop(item, 'not approved and green in time');
    }
    // A conflict holds the post, whatever an older run said: the session merges the base branch in, and the commit it
    // pushes goes through the gates again.
    if (blocked) {
      await tellConflict(item, pull, gates);
      return;
    }
    if (passed) {
      // GitHub still working out whether it merges: the post waits for its answer, read again at the next check, and
      // goes out without it once the pull request has waited as long as it may.
      if (pull.mergeable_state === 'unknown' && !gaveUp) {
        if (!item.unknownSince) {
          item.unknownSince = new Date(now()).toISOString();
          store.save();
        }
        console.log('slack: ready, waiting for GitHub to work out whether it conflicts', { number: item.number });
        return;
      }
      // Its channel was cleared after it was tracked: it waits for one, and gives up in time like any other.
      if (!hasChannel(projectOf(item))) {
        if (gaveUp) return drop(item, 'no Slack channel');
        console.log('slack: ready, but its project has no channel now', { number: item.number, project: projectOf(item) });
        return;
      }
      if (blockers.length) {
        const said = `${pull.head.sha}:${blockers.map((b) => b.text).join('|')}`;
        if (item.postSaid !== said) {
          item.postSaid = said;
          store.save();
          console.log('slack: approved and green, the post waits for the rest of CI and the review threads', { number: item.number, sessionId: item.sessionId, sha: pull.head.sha.slice(0, 7), pending: blockers.map((b) => b.kind) });
        }
        return tellBlockers(item, pull, blockers, gates, { posted: false });
      }
      const holding = gates?.review ? await holdForNotes(item, pull, review, gates) : false;
      const qa = qaFor(item, pull, runs, gates?.qa ?? null);
      if (holding || qa.waiting) return;
      return announce(item, { pull, review, runs, suites, qa, gates });
    }
    if (!hasNoGates(gates)) await feedBack(item, pull, review, suites, runs, gates);
  }

  // The grace period after an approval and the wait for the QA check end on the clock, with no webhook to say so. The
  // grace period counts a minute past its end, so a check lands after it and not a fallback period later.
  function waitsOnTheClock(item) {
    const holding = item.heldAt && now() - Date.parse(item.heldAt) < APPROVAL_GRACE_MS + CHECK_EVERY_MS;
    // A watched session not told yet is tried again each minute, with no webhook to say claude opened.
    // So is GitHub's answer on whether a ready one conflicts.
    return Boolean(holding || item.qaSince || item.untoldSaid || item.unknownSince);
  }

  function due(item) {
    const last = checkedAt.get(itemKey(item));
    if (last === undefined) return true;
    if (item.autoMergeSince) return now() - last >= AUTO_MERGE_EVERY_MS;
    const everyMs = webhooksFlowing() && !waitsOnTheClock(item) ? Math.max(fallbackMs, CHECK_EVERY_MS) : CHECK_EVERY_MS;
    return now() - last >= everyMs;
  }

  /**
   * A webhook said these pull requests changed: each one waiting is read at the next check.
   * @param {number[]} numbers
   * @param {string|null} [project]  another project's name, for its repo's pull requests; none for the default project's
   * @returns {number[]}  the numbers that are waiting
   */
  function stale(numbers, project = null) {
    const items = pending().filter((p) => numbers.includes(p.number) && (p.project ?? null) === project);
    for (const item of items) checkedAt.delete(itemKey(item));
    for (const entry of followed().filter((e) => numbers.includes(e.number) && (e.project ?? null) === project)) postedCheckedAt.delete(keyOf(entry.number, project));
    return numbers.filter((n) => items.some((p) => p.number === n));
  }

  /** Each waiting pull request that is due. GitHub or Slack failing leaves it for its next check. Without Slack, only
   * the watched ones are read. */
  async function check() {
    forgetGoneSessions();
    // A posted pull request is followed to its merge even if Slack was disconnected since.
    for (const item of pending().filter((p) => (watched(p) || p.mergeSince || slack?.available) && due(p))) {
      checkedAt.set(itemKey(item), now());
      try {
        await checkOne(item);
      } catch (err) {
        console.warn('slack: pull request check failed', { number: item.number, message: firstLine(err) });
      }
    }
    if (!slack?.available) return;
    for (const entry of [...followed()]) {
      const key = keyOf(entry.number, entry.project);
      const last = postedCheckedAt.get(key);
      if (last !== undefined && now() - last < POSTED_EVERY_MS) continue;
      postedCheckedAt.set(key, now());
      try {
        pinned.set(entry, gh(entry));
        await checkPosted(entry);
      } catch (err) {
        console.warn('slack: posted pull request check failed', { number: entry.number, message: firstLine(err) });
      } finally {
        pinned.delete(entry);
      }
    }
  }

  /** @returns {Set<string>}  the sessions whose pull request is still waiting: to be posted, or posted and to be able to merge */
  function waitingSessions() {
    return new Set(pending().filter((p) => !watched(p)).map((p) => p.sessionId));
  }

  // A getter: the channel is a setting, and can be set or cleared while the console runs.
  return { get available() { return Boolean(slack?.available); }, postsFor, track, renew, check, stale, waitingSessions };
}
