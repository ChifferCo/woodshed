// The console's engine: it turns GitHub triggers into sessions, starts them
// when a slot is free, keeps their status fresh from statusd, and stops them
// at their limits. A shared session that stopped keeps its conversation and
// databases, so it can be resumed, until its pull request has been merged or
// closed for a few days. Everything it talks to is passed in, so the tests can
// run it against fakes.

import { FAILED_START } from './workflowRuns.mjs';
import { Readable } from 'node:stream';

import { withDefaultReview } from './defaultReview.mjs';
import { DEFAULT_CONSOLE_NAME } from './config.mjs';
import { DEFAULT_MAX_PAUSED, DEFAULT_RETENTION, spanText } from './consoleSettings.mjs';
import { labelTriggers, commandTriggers, rememberSeen } from './github.mjs';
import { sameLabel } from './repoTriggers.mjs';
import { privateSessionHomeName, sharedHomeName } from './homes.mjs';
import { transcriptOnlyHome } from './homeSeed.mjs';
import { createIssueTracking } from './issueTracking.mjs';
import { createPrAnnouncer, POSTED_IN_PROCESS } from './prAnnouncer.mjs';
import { finishedComment, qaNotStartedComment, runningComment, videoLine } from './qaSessions.mjs';
import { QA_RECORDING_DAYS, newRecordingSecret, opensPublicVideo, qaPublicVideoPath, qaVideoPath } from './qaRecordings.mjs';
import { reviewDoneComment, reviewEndedComment, reviewNotes, notFormalReviewNote, reviewHeading, reviewRunningComment } from './reviewSessions.mjs';
import { reviewVerdict } from './pullGates.mjs';
import { blockerText } from './databaseGate.mjs';
import { forgetUsage, keepUsage, usageRecord } from './analytics.mjs';
import { GAVE_UP_TEXT } from './prMessages.mjs';
import { allProjects, defaultProject, projectFor, projectNamed } from './projects.mjs';
import { TAINT_MESSAGE } from './taint.mjs';
import { MAX_NOTES as MAX_TODO_NOTES, MAX_TITLE as MAX_TODO_TITLE } from './todos/store.mjs';
import { HANDOFF_FILE, handoffDocument, handoffNote, handoffPrompt } from './handoff.mjs';
import { mayStartSessions, newStartToken, startTokenHash, todosOffFor } from './sessionStarts.mjs';
import { checkLimits } from './userSettings.mjs';
import { memoryContainerKilled, memoryUnanswered, OUT_OF_MEMORY_REASON, UNANSWERED_AFTER_MS } from './memoryNotice.mjs';
import { providerWords } from './providerWords.mjs';
import {
  MESSAGE_FILE_MARK, ACTIVE_STATUSES, APP_STATES, CLAUDE_SESSION_RE, activePrivateCount, pausedPrivate, isAsk, isQa, isReview, isWorkflow, keptIds, newSessionId, newSessionToken, sessionLink,
  parseWorkOn, pullNumber, pullRepo, QA_ALREADY_RUNNING, routeQa, routeTrigger, parseTodoCommand, sessionOptions, sessionsToStart, statusUpdate, stopReason, waitProgressFrom, waitsForRetry,
  EXTEND_MS, EXTEND_WINDOW_MS, pauseAt, withSessionLimits,
} from './sessions.mjs';
import logins from './public/logins.cjs';
import agents from '../shared/agents.cjs';
import { changesListed } from '../shared/sessionFilter.mjs';
const { findLogin, sameLogin } = logins;

const CHECKPOINT_TIMEOUT_MS = 90_000;
// A shared session made from a private one (makeShared) is named as its owner confirmed it, or this when no name came.
export const SHARED_FALLBACK_TITLE = 'Made shared from a private session';
// A shared session made from a private one (makeShared) reopens the conversation; this is its prompt only when it cannot.
export const SHARED_FALLBACK_PROMPT = 'This session was made shared from a private one, and its conversation could not be reopened. Read the branch\'s git log and its pull request, if it has one, to see where the work is, then ask what to do next.';
// Reading a session's conversation for a hand-off: a long one is megabytes of transcript to read and shape.
const HANDOFF_READ_TIMEOUT_MS = 20_000;
// How long the repos a session's owner may start on are kept, for the pull requests it reports (reportableRepos).
const STARTABLE_KEEP_MS = 60_000;
const STATUS_TIMEOUT_MS = 5_000;
// A picture handed to a running session: up to 10 MB over the session's network.
const UPLOAD_TIMEOUT_MS = 60_000;
// The tick reads this many sessions' statusd at once: one that does not answer holds up only its own read.
const STATUS_READS_AT_ONCE = 8;
// A session the console just sent something to is read often this long, so its card says Working within a second or
// two (checkLive). A status read costs a session about a tenth of a second of CPU (git, gh's cached lookups), so
// sessions are read this often only while they are likely to change: working, or just sent to.
const LIVE_AFTER_SEND_MS = 30_000;
// The first read after a send: claude's hook says it works a moment after the message is in.
const FIRST_LIVE_READ_MS = 400;
// A session that tells the console of its own state changes (session/stateAnnounce.mjs) is read for them at most this
// often: one that told again sooner is read once more when it is up, so its last change is never missed.
const ANNOUNCED_READ_EVERY_MS = 300;
// While it works, such a session is still read this often: an Esc typed in its TUI tab, Herdr's own word, or a
// background agent ending changes its state with no hook to tell of it.
const ANNOUNCING_WORKING_READ_MS = 6_000;
// How long statusd may take to type a private session's review feedback after getting it (it reads GitHub first).
const GUARDED_SEND_WITHIN_MS = 20_000;
// The quick look at a starting session: statusd answers at once on the same network, or is not up yet.
const STARTING_STATUS_TIMEOUT_MS = 1_500;
// After the agent opened, a start the console has not reached in this long is logged (noteUnreached): it takes a second
// or two.
const UNREACHED_AFTER_MS = 30_000;
// Comments are re-read from a minute before the last poll: GitHub's `since`
// filters on updated_at, which can trail the moment a comment shows up.
const COMMENT_OVERLAP_MS = 60_000;
// A timer that never keeps the process alive by itself.
const laterUnref = (fn, ms) => setTimeout(fn, ms).unref?.();
const LABEL_DEDUPE_MS = 2 * 60_000;
const RECENT_LABELS_KEPT = 50;
// A receive is a 20-second long poll; two missed in a row means the queue is not being read.
const WEBHOOKS_FRESH_MS = 60_000;
const TITLE_CHARS = 80;
// How often a stopped shared session's pull request is read, to see whether it merged or closed.
const PR_STATE_CHECK_MS = 15 * 60_000;
// A Claude home whose delete failed is tried again after this, until it goes.
const HOME_DELETE_RETRY_MS = 10 * 60_000;
const FORGET_RETRY_MS = 10 * 60_000;
const FORGET_TIMEOUT_MS = 30_000;
// ECS's words when the account's Fargate quota, or the region's capacity, has no room for another task.
const NO_ROOM_RE = /limit on the number of vCPUs|LimitExceeded|Capacity is unavailable|RESOURCE:(CPU|MEMORY)/i;
// A start AWS had no room for waits in the queue this long before it is tried again.
const NO_ROOM_RETRY_MS = 60_000;
// The triggers whose starter GitHub vouches for, so the only ones a personal Claude plan may run on. A start from the
// console's page or API (`console`) joins them only when its starter is the person signed in (`signedIn`): a console
// with no sign-in takes the name from the request's body, which could name anyone.
const GITHUB_TRIGGERS = new Set(['label', 'comment', 'qa', 'review']);
// The merge risk labels' colours, the Actions review's.
const MERGE_RISK_COLORS = { Low: '0e8a16', Medium: 'fbca04', High: 'd93f0b' };
// How the tiers are decided, under every rating, so a reader can see which rule a change hit.
const MERGE_RISK_TIERS = '**High** for a plausible serious failure introduced by the diff, with a specific check to run before merging. **Medium** for meaningful changes with contained or reversible consequences, or changes that need more than a quick check. **Low** for narrow changes with limited consequences and an easy way to verify them.';

// GraphQL spells a bot's login without the `[bot]` the REST API and the project file carry.
function sameAccount(a, b) {
  const key = (login) => String(login ?? '').toLowerCase().replace(/\[bot\]$/, '');
  return Boolean(a && b) && key(a) === key(b);
}

// A review's inline comments as lines of its body, for when GitHub would not take them on the diff's lines.
function withFoldedComments(body, comments) {
  const lines = comments.map((c) => `- \`${c.path}:${c.line}\`: ${c.body.replace(/\s*\n\s*/g, ' ')}`);
  return `${body}\n\n**Inline comments**\n\n${lines.join('\n')}`.slice(0, 60_000);
}

// A shared session's branch starts with this, so a bot's pull request from one is a Woodshed session's.
const SESSION_BRANCH_PREFIX = 'woodshed/';

// What Set up app types into claude, on one line as a person would. The fields are docs/reference.md's, which is not in
// the session image, so they are named here.
export const SETUP_APP_PROMPT = 'Woodshed\'s Start app has nothing to run: .woodshed/project.yaml has no `app` section. '
  + 'Work out from this repo how its app runs in development, then add one: `start` (a command that starts the backend '
  + 'and the frontend in the background and returns once both answer), `stop`, `frontendPort` and `backendPort` (the '
  + 'same port twice for one server), `logs` (a name for each server\'s log file) and `howToProve` (how to check a '
  + 'change in the running app); `start`, both ports and `howToProve` are required. Write .woodshed/project.yaml '
  + 'with `version: 1` if there is none, and check it with `node /opt/woodshed/shared/project.mjs get app`. Run the '
  + 'start command yourself and check both ports answer, run the stop, then start it again and leave it running, and '
  + 'commit the file on this branch. The console reads the file within seconds and shows Open app once the frontend '
  + 'answers. Then tell me in a few plain words what you set up and that Open app opens it, at the address your rules '
  + 'give, never a localhost one, which I cannot reach.';

// What statusd said went wrong, for a person: its own error when it gave one (git's push refusal), else the call's.
function statusdError(err) {
  const said = typeof err?.body?.error === 'string' ? err.body.error : firstLine(err);
  return said.split('\n')[0].slice(0, 200);
}

function firstLine(err) {
  return String(err?.message ?? err).split('\n')[0].slice(0, 300);
}

/** @returns {Promise}  the promise's answer, or a rejection once `ms` pass without one */
function withinTime(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Why a container died, from its log's tail: the last `ERROR:` the entrypoint wrote, which says what went wrong, or
 * else the last line, which for a task that never ran is ECS's stop reason. The tail ends with that stop reason even
 * when the session logged, and on its own it says only "Essential container in task exited".
 * @param {string} tail  the launcher's logTail
 * @returns {string|null}
 */
export function failureReason(tail) {
  const lines = String(tail ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const error = lines.findLast((line) => /(^|\] )ERROR: /.test(line));
  const reason = error ? error.replace(/^.*?ERROR: /, '') : lines.at(-1);
  return reason ? reason.slice(0, 500) : null;
}

function shown(message) {
  return Object.assign(new Error(message), { shown: true });
}

// A launcher that has no room for now throws `Capacity is unavailable: <why>` (providers/README.md): the reason is its own.
const PROVIDER_REASON_RE = /Capacity is unavailable: (.+)/i;

/**
 * @param {unknown} err
 * @param {{name?: string|null}|null} [provider]  where sessions run
 * @returns {string}  why a start failed. When there was no room: a launcher's own `Capacity is unavailable: <why>` is
 *   its `<why>`; ECS's words are put in AWS's (Fargate's quota); on any other provider the raw line stays, the page supplying the provider's words.
 */
export function startError(err, provider = null) {
  const line = firstLine(err);
  if (!NO_ROOM_RE.test(line)) return line;
  const own = PROVIDER_REASON_RE.exec(line);
  if (own) return own[1].trim();
  if (provider?.name && provider.name !== 'aws') return line;
  return `AWS has no room for another session: the account's Fargate vCPU quota or the region's capacity is used up. The console tries again every minute; an admin can raise the quota (${line})`;
}

/** @returns {string}  a title from the first line of a prompt, for a session given no name */
function titleFrom(prompt) {
  const line = String(prompt).trim().split('\n')[0].trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
}

/**
 * How long statusd may take to type a message and send it: it types claude's in runs of 50 characters 20 ms apart, a
 * line at a time, then reads the box (session/statusd.mjs, typingSteps), so a long one takes seconds. Each step is
 * allowed 60 ms (a tmux call and its pause), with the box check's wait and the reads around it on top.
 */
export function sendTimeoutMs(text) {
  const steps = Math.ceil(text.length / 50) + text.split('\n').length;
  return 10_000 + steps * 60;
}

// fetch's codes for a connection that was never made: nothing reached statusd (undici's, and Node's own).
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * @param {object} session
 * @param {'GET'|'POST'} method
 * @param {string} path
 * @param {{body?: object, timeoutMs?: number}} [opts]
 */
export async function callStatusd(session, method, path, { body, raw = null, timeoutMs = STATUS_TIMEOUT_MS } = {}) {
  const { host, statusPort } = session.endpoint;
  // `raw` is a file's bytes, as statusd's /upload takes them.
  const res = await fetch(`http://${host}:${statusPort}${path}`, {
    method,
    headers: { authorization: `Bearer ${session.token}`, 'content-type': raw ? 'application/octet-stream' : 'application/json' },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    // Its answer goes with the error: a 409 from /send with `typed` means the text is in the agent's box already.
    const body = await res.json().catch(() => null);
    throw Object.assign(new Error(`statusd ${path} answered ${res.status}`), { status: res.status, body });
  }
  return res.json();
}

/**
 * The console's address for a comment on a project's repo, as its project file's `consoleLinks` says. A file that could
 * not be read (null) keeps the default project's links, as before the setting, and leaves another project's out: its
 * repo may be public. Without one, a comment names no link to the console or a session's app.
 * @param {{publicUrl: string, project: {default?: boolean}|null, consoleLinks: boolean|null}} args
 * @returns {string|null}
 */
export function commentConsoleUrl({ publicUrl, project, consoleLinks }) {
  if (consoleLinks === true) return publicUrl;
  if (consoleLinks === false) return null;
  return project?.default === false ? null : publicUrl;
}

// Who a comment names as the starter. A workflow's `workflow:<name>` is never written as `@workflow`, which is someone's
// GitHub account.
const starterName = (login) => (String(login).startsWith('workflow:') ? `the \`${String(login).slice('workflow:'.length)}\` workflow` : `@${login}`);

/**
 * @param {{session: object, publicUrl: string|null, maxRunning: number, consoleName?: string}} args  `publicUrl`: null
 *   leaves out every link; `consoleName` is config.consoleName, which every comment here calls the console
 * @returns {string}  the comment posted on the issue or PR when a session is created
 */
export function startComment({ session, publicUrl, maxRunning, appDomain = '', linkQuery = null, consoleName = DEFAULT_CONSOLE_NAME, label = 'woodshed' }) {
  if (session.status === 'failed') return failedComment({ session, publicUrl, linkQuery, consoleName, label });
  const head = session.status === 'queued'
    ? `Queued a session on ${consoleName} for ${starterName(session.startedBy)}. It starts when ${Number.isFinite(maxRunning) ? `one of the ${maxRunning} slots frees up` : 'there is room for it'}.`
    : `Started a session on ${consoleName} for ${starterName(session.startedBy)} on \`${session.branch}\`${session.plan ? `, on @${session.plan}'s own Claude plan` : ''}.`;
  const links = publicUrl
    ? [
      `Watch it and type into it: ${sessionLink(publicUrl, session.id, linkQuery)}`,
      ...(appDomain ? [`Its app, once started from that page: https://${session.id}.${appDomain}/`] : []),
    ]
    : [`Watch it and type into it from ${consoleName}.`];
  return [
    head,
    '',
    ...links,
    '',
    'Comment `/woodshed <message>` here to send it a message.',
  ].join('\n');
}

/**
 * @param {{session: object, publicUrl: string|null}} args  `publicUrl`: null leaves out the link
 * @returns {string}  the comment posted on the issue or PR when a `/woodshed` comment resumes a session
 */
export function resumeComment({ session, publicUrl, linkQuery = null, consoleName = DEFAULT_CONSOLE_NAME }) {
  return [
    `Resumed the ${consoleName} session on \`${session.branch}\` for @${session.resumedBy}, with its conversation${session.plan ? `, on @${session.plan}'s own Claude plan` : ''}.`,
    '',
    publicUrl ? `Watch it and type into it: ${sessionLink(publicUrl, session.id, linkQuery)}` : `Watch it and type into it from ${consoleName}.`,
  ].join('\n');
}

/**
 * @param {{login: string, label: string, unlabeled: boolean, member: boolean, publicUrl: string|null}} args
 *   `member`: on People; `publicUrl`: null leaves out the console's address
 * @returns {string}  the comment posted when someone without sessions from GitHub adds the label or comments
 */
export function refusalComment({ login, label, unlabeled, member, publicUrl, consoleName = DEFAULT_CONSOLE_NAME }) {
  let ask;
  if (member) {
    ask = `An admin can make you a Contributor, Member or Owner on the console's People page${publicUrl ? `: ${publicUrl}/people` : '.'}`;
  } else {
    ask = `Ask an admin to add you to the console${publicUrl ? ` (${publicUrl})` : ''} as a Contributor, Member or Owner.`;
  }
  return [
    `@${login} can't start ${consoleName} sessions from GitHub yet, so nothing started${unlabeled ? ` and the \`${label}\` label was taken off` : ''}.`,
    '',
    ask,
  ].join('\n');
}

/**
 * The error itself stays in the console: a launch error can carry the session's tokens.
 * @param {{session: object, publicUrl: string|null, label?: string}} args  `publicUrl`: null leaves out the link;
 *   `label` is the repo's own (repoTriggers.mjs)
 * @returns {string}
 */
export function failedComment({ session, publicUrl, linkQuery = null, consoleName = DEFAULT_CONSOLE_NAME, label = 'woodshed' }) {
  // No Claude to run on: the reason names the starter's own settings (no token saved, their switch off), which the
  // issue's readers need not see, a public repo's above all. The card says it, with its fixes; this points there.
  if (session.noClaude) {
    return [
      `The ${consoleName} session for ${starterName(session.startedBy)} did not start: it has no Claude to run on. ${noClaudeHint(publicUrl, session.id, linkQuery)}`,
      '',
      `Then add the \`${label}\` label again, or comment \`/woodshed <message>\`, to try again.`,
    ].join('\n');
  }
  return [
    `The ${consoleName} session for ${starterName(session.startedBy)} failed to start. The console shows why${publicUrl ? `: ${sessionLink(publicUrl, session.id, linkQuery)}` : '.'}`,
    '',
    `Add the \`${label}\` label again, or comment \`/woodshed <message>\`, to try again.`,
  ].join('\n');
}

/**
 * Where a public comment sends its readers for why a session has no Claude to run on: the session's page, which says it.
 * @returns {string}
 */
export function noClaudeHint(publicUrl, id, linkQuery = null) {
  return publicUrl ? `The console says why and how to fix it: ${sessionLink(publicUrl, id, linkQuery)}` : 'The console says why and how to fix it.';
}

/**
 * Why a session that would run on the console's Anthropic key cannot, and the two ways to fix it: the person's own
 * Claude token, or the console's key. Links where the console has an address.
 * @param {{login: string|null, why: 'no-token'|'switched-off'|'token-unread'|'not-vouched'|'slack'|'asker-unlinked'|'asker-unconfirmed'|
 *   'asker-refused'|'asker-no-token'|'asker-switched-off', reason?: string}} noClaude  whose plan it would have run on,
 *   and why it does not; `asker-*` are a question from Slack's, whose login is its first asker's on GitHub (fleet.mjs,
 *   askPlan), and `reason` the check an asker failed (teamKeyReason)
 * @param {string|null} publicUrl
 * @param {{markdown?: boolean, shown?: boolean, sessionUrl?: string|null}} [opts]  markdown for a Slack thread; plain for
 *   the session's card. `shown`: said in a question's Slack thread, which the whole channel reads, so an asker's reason
 *   names no one's link to GitHub and none of their settings, only every fix and the session's page (`sessionUrl`),
 *   which says which. A comment on GitHub says none of it (noClaudeHint)
 * @returns {string}
 */
export function noClaudeText({ login, why, reason = null }, publicUrl = null, { markdown = true, shown = false, sessionUrl = null } = {}) {
  const at = (path, words) => (markdown && publicUrl ? `[${words}](${publicUrl.replace(/\/+$/, '')}${path})` : words);
  const key = markdown ? '`anthropic-api-key`' : 'anthropic-api-key';
  const mySettings = at('/settings#claude', 'My settings → Claude');
  const secrets = at('/secrets#secret-anthropic-api-key', 'Settings → Secrets & webhooks');
  const peoplePage = at('/people', 'People');
  const noKey = 'and this console has no Anthropic key for it to run on instead.';
  const keyFix = `an admin can set ${key} on ${secrets}`;
  const switchName = '"Also use it for shared sessions I start"';
  const asker = why?.startsWith('asker-');
  // A Slack thread: one sentence whatever the asker's reason, naming no one, with the session's page for which. A token
  // not read just now is said there too: that one would tell the channel they saved one.
  if (shown && (asker || why === 'token-unread')) {
    // The page opens only for the person who asked (sessions.mjs, canSee): the rest of the thread is not sent to a
    // page that refuses them.
    const which = sessionUrl ? ` The question's page says which, for the person who asked: ${sessionUrl}` : '';
    return `this question cannot run on the Claude of the person who asked, ${noKey} To fix it, the person who asked can save `
      + `their Claude token and keep ${switchName} on, on ${mySettings}, and confirm their Slack account on `
      + `${at('/settings#my-slack', 'My settings → Slack')}, an admin can check their Slack link and Sessions from GitHub on `
      + `${peoplePage}, or ${keyFix}.${which}`;
  }
  // A handle GitHub gave another account since is fixed by linking the person's current account, not by a switch.
  const otherAccount = /another account/.test(reason ?? '');
  const person = {
    'no-token': `@${login} has no Claude token saved, ${noKey}`,
    'switched-off': `@${login} has their own Claude switched off for shared sessions, ${noKey}`,
    'token-unread': `@${login}'s Claude token could not be read just now, ${noKey}`,
    'not-vouched': 'it runs on this console\'s Anthropic key, and none is set.',
    slack: 'questions from Slack run on this console\'s Anthropic key, and none is set.',
    // A question runs on its first asker's own Claude, found through their Slack link on People.
    'asker-unlinked': `the person who asked is not linked to a GitHub account on People, so the question cannot run on their own Claude, ${noKey}`,
    'asker-unconfirmed': `the person who asked has a Slack link on People that was matched by email and not confirmed yet, so the question cannot run on their own Claude, ${noKey}`,
    'asker-refused': `@${login}, who asked, may not run it on their own Claude (${reason ?? 'refused'}), ${noKey}`,
    'asker-no-token': `@${login}, who asked, has no Claude token saved, ${noKey}`,
    'asker-switched-off': `@${login}, who asked, has their own Claude switched off for shared sessions and questions, ${noKey}`,
  }[why];
  if (why === 'token-unread') return `${person} Start it again in a minute, or ${keyFix}.`;
  const own = {
    'switched-off': `@${login} can turn on ${switchName} on ${mySettings}`,
    'asker-switched-off': `@${login} can turn on ${switchName} on ${mySettings}`,
    'no-token': `@${login} can save their Claude token on ${mySettings}`,
    'asker-no-token': `@${login} can save their Claude token on ${mySettings}`,
    'asker-unlinked': `an admin can link their Slack account to their GitHub account on ${peoplePage}`,
    'asker-unconfirmed': `they can confirm their Slack account on ${at('/settings#my-slack', 'My settings → Slack')}, or an admin can confirm it on ${peoplePage}`,
    'asker-refused': otherAccount
      ? `an admin can link their Slack account to their current GitHub account on ${peoplePage}`
      : `an admin can turn on Sessions from GitHub for @${login} on ${peoplePage}`,
  }[why] ?? null;
  return `${person} To fix it, ${own ? `${own}, or ` : ''}${keyFix}.`;
}

// What Details lists of the messages between a person's sessions (noteMessage): the newest, each cut to a line.
const MESSAGES_KEPT = 20;
const MESSAGE_PREVIEW_CHARS = 200;

/**
 * @param {{config: object, store: {state: object, save: () => void}, launcher: object,
 *          github: object, statusd?: typeof callStatusd, now?: () => number,
 *          databases?: {available: boolean, createForSession: (id: string) => Promise<void>,
 *                       sweep: (keepIds: Set<string>) => Promise<void>}|null,
 *          homes?: {remove: (name: string) => Promise<void>}|null,
 *          people?: {check: (login: string) => Promise<boolean>}|null, pullWebhooksFlowing?: () => boolean}} deps
 *   `databases`: a shared session's own, copied as it first starts and dropped once it is cleaned up (databases.mjs);
 *   `homes`: where a shared session's Claude home is kept between its runs (the provider's home store)
 *   `people`: refuses a trigger from a handle now on another GitHub account than the one first seen (githubPeople.mjs)
 *   `pullWebhooksFlowing`: pull request webhooks are arriving, so a waiting pull request is read only when one comes,
 *   or every `config.fallbackPollMs` (pullWebhooks.mjs)
 *   `pullRequests`: the repo's project file's gates for a pull request, from the default branch (projectFile.mjs)
 *   `reviewGates`: the same, with every repo's default review where the file names none (defaultReview.mjs), as it is
 *   without it: what starts a review, on the tag or asked for (reviewOnDemand), and the tag a session is told. Only that: the Slack post and QA wait for the file's own review
 *   alone, so a repo that names none posts as before, whether or not a default review ran
 *   `projectBlocker(project)`: why no session that gets databases can start on that project, a blocker, or null
 *   (databaseGate.mjs)
 *   `repoTriggers`: each repo's label and its switches for labels and /woodshed comments (repoTriggers.mjs); without
 *   it, every repo has the console's label and both on
 */

export function createFleet({
  config, store, launcher, github, statusd = callStatusd, startableRepos = null, now = Date.now, later = laterUnref, forgetTimeoutMs = FORGET_TIMEOUT_MS, databases = null, slack = null, homes = null,
  userSettings = null, people = null, autoName = null, attachments = null, qaRecordings = null, members = null, pings = null,
  pullWebhooksFlowing = () => false, pullRequests = async () => null, reviewGates = async (name) => withDefaultReview(await pullRequests(name)), projectBlocker = async () => null, githubFor = null,
  consoleLinks = async () => true, newId = newSessionId, ownApp = () => null, reviewerApp = null, repoTriggers = null, reviewAgents = null, reviewSetup = null,
  mcpServers = null, appShares = null, egress = null, teamKey = null, slackLogin = null, provider = null, ownerSlackToken = null, postedHere = POSTED_IN_PROCESS,
  todos = null, todosOn = () => true,
}) {
  const { state } = store;
  // A shared session's agent: claude unless it names another (Codex runs on OpenAI's key, through the console).
  const runsClaude = (session) => !session.options?.agent || session.options.agent === 'claude';
  // Each repo's label and whether its label and /woodshed comments start anything (repoTriggers.mjs).
  const triggersOf = (project) => repoTriggers?.of(project?.name ?? null) ?? { label: config.label, labels: true, comments: true };
  const nowIso = () => new Date(now()).toISOString();
  const secondsSince = (iso) => (iso ? Math.round((now() - Date.parse(iso)) / 1000) : null);
  const retention = () => config.retention ?? DEFAULT_RETENTION;
  const announcer = createPrAnnouncer({
    store, github, githubOf: (name) => githubOf(projectNamed(config, name) ?? defaultProject(config)), defaultProjectName: () => defaultProject(config).name, slack, gates: (name, number) => gatesFor(name, number), now, giveUpMs: () => retention().slackGiveUpMs, qaWaitMs: () => retention().qaWaitMs ?? DEFAULT_RETENTION.qaWaitMs,
    events: { dropped: prDropped, feedback: prFeedback, ownerPost: prOwnerPost, gaveUp: prGaveUp, mention: prMention, listening: prListening, resumable: prResumable, sameRepo: prSameRepo },
    postedHere,
    webhooksFlowing: pullWebhooksFlowing, fallbackMs: config.fallbackPollMs, ownApp, runsOnName: () => config.runsOnName ?? null, sessionKnown: (id) => Boolean(find(id)),
  });
  const issueTracking = createIssueTracking({ github });
  const issueTrackings = new Map();
  const prCheckedAt = new Map();
  // When each pull request with ended review or QA runs was last read for whether it closed (pruneEndedRuns).
  const pullRunsCheckedAt = new Map();
  // Private sessions whose statusd last refused or missed review feedback, so it is warned of once.
  const untypedSaid = new Set();
  const homeDeleteTriedAt = new Map();
  const forgetTriedAt = new Map();
  // When each running session's statusd first failed to answer, since it last did (noteUnanswered).
  const statusFailingSince = new Map();
  let ticking = false;
  // The quick check has its own guard: sharing the tick's would skip ticks while starting sessions time out.
  let checkingStarts = false;
  let checkingWaits = false;
  // The last error each waiting session's progress read gave, so a launcher that keeps failing logs it once.
  const progressErrors = new Map();
  // Sessions whose statusd is being read, by the tick or the quick check: one read at a time, so a held message is
  // never typed in twice.
  const readingStatus = new Set();
  // When each session's last applied status read was asked for: a read that started earlier and answers later (the
  // tick's, read ahead of the session's turn) would put back an older state.
  const statusAskedAt = new Map();
  // Sessions read often until then (checkLive): the console sent them something.
  const liveUntil = new Map();
  // Sessions that tell the console of their own state changes (stateChanged), and when each was last read for one: the
  // live check leaves their working to them. Kept in memory: after a restart a session is read as before until it tells.
  const announcing = new Map();
  const announcedReadDue = new Set();
  // Sessions to read again as soon as the read in flight ends: it was asked for before what is to be seen happened.
  const readAgain = new Set();
  // Told of every change to a session, for the page's live list (liveSessions.mjs).
  const changeListeners = new Set();
  // The start each session last logged as unreached for (noteUnreached), so each start logs it once.
  const unreachedStarts = new Map();
  // Stops in flight in this process. A session left `stopping` by a restart has none, and tick finishes it.
  const stopsInFlight = new Set();
  // Private sessions being handed off (handOffPrivate): a second Hand off meanwhile would start a second session.
  const handoffsInFlight = new Set();
  // Private sessions being made shared (makeShared): a second Make shared meanwhile would make a second shared session.
  const sharesInFlight = new Set();
  // A Stop pressed while a hand-off's or a Make shared's stop pushes: carried out if that push fails and the session
  // would run on.
  const stopsAskedMidHandoff = new Map();
  // Launches in flight in this process. A session left `starting` with no task by a restart has none, and tick
  // looks for the task it began.
  const launchesInFlight = new Set();
  // Sessions this process began launching: a `starting` one with no ref that is not here lost its start to a restart.
  const launchedHere = new WeakSet();
  let webhooksAliveAt = -Infinity;
  let lastPollAt = -Infinity;
  let pollingSlowly = false;
  // Projects already said to have no GitHub client to poll with: said once, not on every poll.
  const unpolledProjects = new Set();
  // Another project's poll error, by its name, while it keeps failing.
  const failingProjects = new Map();
  // Lockdowns in flight (taint): a session is treated as locked from the moment its lockdown starts.
  const locking = new Map();
  // When each tainted session's notice to its statusd was last tried, so the tick tries again until it lands.
  const taintNoticeTriedAt = new Map();

  function update(session, fields) {
    // When what the list tells of it moved, for `session list --since` (shared/sessionFilter.mjs): not at every read of
    // its status, which only says it is still as it was.
    const changed = changesListed(session, fields);
    Object.assign(session, fields);
    if (changed) session.changedAt = nowIso();
    // A session that stops can start nothing more: its start token goes with its run (sessionStarts.mjs).
    if (session.startTokenHash && !ACTIVE_STATUSES.has(session.status)) session.startTokenHash = null;
    // Nor does it wait on a question it asked (noteQuestion): a Resume starts it with none open.
    if (session.askedAt && !ACTIVE_STATUSES.has(session.status)) {
      Object.assign(session, { askedAt: null, askedOf: null, askedSettled: null, askedLastAt: null });
      console.log('fleet: question answered', { id: session.id, why: 'stopped' });
    }
    store.save();
    for (const fn of changeListeners) {
      try {
        fn(session.id);
      } catch (err) {
        console.error('fleet: change listener failed', { message: firstLine(err) });
      }
    }
  }

  /**
   * @param {(id: string) => void} fn  called after each change to a session, as it is saved
   * @returns {() => void}  stops telling it
   */
  function onChange(fn) {
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }

  // A session's conversation kept beside its home (sessionApi.mjs, /conversation): the page shows it on Chat while the
  // session is stopped. The mark goes with the home (cleanUp), or with every home of the owner's (forgetConversations).
  function conversationSaved(session, savedAt) {
    update(session, { conversationSavedAt: savedAt });
  }

  /** Forget my Claude home and Remove My Woodshed delete every one of the owner's session homes, conversations too. */
  function forgetConversations(owner) {
    const theirs = state.sessions.filter((s) => s.owner === owner && s.conversationSavedAt);
    for (const s of theirs) s.conversationSavedAt = null;
    if (theirs.length) store.save();
  }

  function find(id) {
    return state.sessions.find((s) => s.id === id) ?? null;
  }

  function sessionEnv(session) {
    const env = {
      ...config.sessionEnv,
      SESSION_ID: session.id,
      SESSION_TOKEN: session.token,
      TERMINAL_TOKEN: session.terminalToken,
      STARTED_BY: session.startedBy,
      SESSION_URL: sessionLink(config.publicUrl, session.id, config.linkQuery),
    };
    // A private session fetches its owner's settings from the console's session API at start (sessionApi.mjs).
    if (session.owner) env.SESSION_KIND = 'private';
    // Its person's orchestrator: its rules (session/orchestrator.md), and a checkout it never pushes (statusd).
    if (session.owner && session.orchestrator) env.WOODSHED_ORCHESTRATOR = '1';
    // The session's app answers at `<id>.<appDomain>`; Woodshed's own app (console/bin/devConsole.mjs) lets in that name alone.
    if (config.appDomain) env.SESSION_APP_DOMAIN = config.appDomain;
    // Every project runs in the default project's image for now, so a session on another one clones its repo at start.
    // So does one on a default project an admin added to a console that started with no repo, which no image holds.
    const project = projectFor(config, session);
    if (!project.default || project.clonedAtStart) env.PROJECT_REPO = project.repo;
    // Claude Code is the image's default; any other agent is named (shared/agents.cjs).
    if (agents.isAgent(session.options?.agent) && session.options.agent !== 'claude') env.AGENT = session.options.agent;
    if (session.options?.model) env.MODEL = session.options.model;
    if (session.options?.effort) env.EFFORT = session.options.effort;
    if (session.options?.permissionMode) env.PERMISSION_MODE = session.options.permissionMode;
    if (session.resumeClaude) env.RESUME_SESSION = session.resumeClaude;
    // The entrypoint fetches them from the session API (attachments.mjs) and lists them under the prompt.
    if (session.attachments) env.ATTACHMENTS = String(session.attachments);
    // With a GitHub App, sessions fetch short-lived tokens from the console instead (sessionApi.mjs).
    const ghToken = config.sessionEnv.GH_TOKEN || config.ghToken;
    if (ghToken) env.GH_TOKEN = ghToken;
    // A question from Slack reads the default branch and pushes nothing (asks.mjs): a fixed token could write, so it gets only the
    // session API's read-only one.
    if (isAsk(session)) {
      delete env.GH_TOKEN;
      env.SESSION_MODE = 'ask';
      if (session.slack?.name) env.ASKED_BY = session.slack.name;
    } else if (isQa(session)) {
      // QA reads the pull request and changes nothing on it: the console posts its report (qaSessions.mjs).
      delete env.GH_TOKEN;
      env.SESSION_MODE = 'qa';
      env.PR = String(session.number);
      env.QA_BASE = session.qa.base;
    } else if (isReview(session)) {
      // The review reads the diff and changes nothing: the console submits the verdict and the Merge risk check.
      delete env.GH_TOKEN;
      env.SESSION_MODE = 'review';
      env.PR = String(session.number);
      env.REVIEW_BASE = session.review.base;
      // Whose earlier inline comments are the review's own, for the session to check whether the head fixes them.
      if (session.review.author) env.REVIEW_AUTHOR = session.review.author;
      // Who reviews, as the author chose on My settings when the review started (reviewAgents.mjs), and how its codex
      // reaches OpenAI, through the console either way: the author's ChatGPT login, or a key.
      if (session.review.agents?.length) env.REVIEW_AGENTS = session.review.agents.join(' ');
      if (session.review.agents?.includes('codex')) {
        env.REVIEW_CODEX_AUTH = session.review.codexVia === 'chatgpt' ? 'chatgpt' : 'key';
        if (env.REVIEW_CODEX_AUTH === 'chatgpt' && session.review.codexAccount) env.REVIEW_CODEX_ACCOUNT = session.review.codexAccount;
      }
      // OpenCode reviews on one provider's API key, which the console adds (reviewAgentProxy.mjs): which provider its
      // config points at the console. Grok Build needs nothing more: it calls the console's /grok on a key either way.
      // The author's model picks, `claude=sonnet codex=gpt-5`; a reviewer with none runs on its default (session/review.sh).
      const reviewModels = agents.reviewModelsText(session.review.models);
      if (reviewModels) env.REVIEW_MODELS = reviewModels;
      // Antigravity CLI on its author's own Google login: the console adds it to agy's calls (antigravityLoginProxy.mjs).
      if (session.review.agents?.includes('antigravity') && session.review.ownSignIns?.antigravity) env.REVIEW_ANTIGRAVITY_AUTH = 'own';
      if (session.review.agents?.includes('opencode') && session.review.ownSignIns?.opencode?.provider) env.REVIEW_OPENCODE_PROVIDER = session.review.ownSignIns.opencode.provider;
    } else if (isWorkflow(session)) {
      // A GitHub Actions workflow's run (workflowRuns.mjs) reads and tests, and changes nothing on GitHub: the console
      // hands its report back to the workflow that asked (session/workflow.sh). No BRANCH: its checkout stays local.
      delete env.GH_TOKEN;
      env.SESSION_MODE = 'workflow';
      env.WORKFLOW_PROMPT_FILE = session.workflow.prompt;
      env.WORKFLOW_INPUT = session.workflow.input;
      env.WORKFLOW_MAX_USD = String(session.workflow.maxUsd);
      env.WORKFLOW_RUN = session.workflow.runUrl;
    } else if (session.kind === 'pr') env.PR = String(session.number);
    else {
      if (session.kind === 'issue') env.ISSUE = String(session.number);
      env.BRANCH = session.branch;
    }
    if (session.prompt) env.PROMPT = session.prompt;
    // The review's tag, for the session's rules when its checkout's project file names none (entrypoint.sh, writeRules).
    if (session.reviewTag) env.WOODSHED_REVIEW_TAG = session.reviewTag;
    // Claude opens with nothing to do: the person came to read the review, which the session starts itself.
    if (session.reviewOnly) env.REVIEW_ONLY = '1';
    // Its agent's terminal comes from its person's Herdr, as a child of theirs (`woodshed session new --herdr --parent`):
    // the entrypoint waits for it rather than make its own. Set for this run alone, by the start or resume that asked.
    if (session.owner && session.herdrParent) env.WOODSHED_HERDR_PARENT = '1';
    // The MCP servers the console hands this session (mcpServers.mjs), each reached through its relay: names only, the
    // session never holds what a server takes. A production one is turned off until its person turns it on. A launcher
    // whose sessions cannot be moved onto a locked network later (AWS) starts a session that may use one on a guarded
    // network at once, whose only way out is the console's egress proxy. A tainted session starts locked down, whatever
    // it is resumed as, with its production servers alone.
    // An orchestrator reads every session of its person's: it never holds production data, so it gets no server of it.
    const servers = (mcpServers?.forSession(session, project.repo ?? null) ?? []).filter((s) => !(session.orchestrator && s.production));
    if (servers.length) env.WOODSHED_MCP_SERVERS = JSON.stringify(servers);
    const production = Boolean(session.taintedAt) || servers.some((s) => s.production);
    if (production) env.WOODSHED_PROD_MCP = '1';
    if (session.taintedAt) env.WOODSHED_TAINTED = '1';
    if (production && egress?.sessionUrl && (session.taintedAt || launcher.guardsEgress)) env.WOODSHED_EGRESS_PROXY = egress.sessionUrl;
    return env;
  }

  /** @returns {boolean}  whether the session's egress is held to the lockdown's: tainted, or its lockdown under way */
  function isLocked(session) {
    return Boolean(session?.taintedAt) || locking.has(session?.id);
  }

  /**
   * Taints a session: its network is locked down by the launcher, outside the container, and only once that is in
   * place is it marked, which nothing ever undoes. A lockdown that fails leaves the session untainted and throws, so
   * the call that asked for it is refused (mcpRelay.mjs). Called again while one is under way, it waits for that one.
   * @param {object} session
   * @param {{why?: string}} [opts]
   * @returns {Promise<object>}  the session, tainted
   */
  // Called with a session's id the moment its lockdown starts (onLocking).
  const lockingListeners = [];
  function onLocking(fn) {
    lockingListeners.push(fn);
  }

  function taint(session, { why = null } = {}) {
    if (session.taintedAt) return Promise.resolve(session);
    if (locking.has(session.id)) return locking.get(session.id);
    const run = (async () => {
      // A hand-off reads the conversation into a session that outlives this one (handoff.mjs): never both at once.
      if (handoffsInFlight.has(session.id)) throw shown('the session is being handed off to another agent: try again once it is done');
      // Nor while its conversation is being moved to a shared session (makeShared), which every member opens.
      if (sharesInFlight.has(session.id)) throw shown('the session is being made shared: try again once it is done');
      if (session.status !== 'running' || !session.ref || !session.endpoint) throw shown('the session is not running');
      // An orchestrator follows every session of its person's, and is kept for good: production data never reaches it.
      if (session.orchestrator) throw shown('an orchestrator never uses production data: ask it to start a session for that');
      // One started before it could use production holds what an untainted session does (its owner's databases, maybe
      // the machine's Docker): it is never tainted, whatever the servers say now.
      if (!session.mayUseProduction) {
        throw shown('this session started before it could use production, so it holds its owner\'s databases: start a new My Woodshed session, which starts ready for it');
      }
      // The agents its owner started beside its own lose what they were allowed (a Codex one's sign-in and the team's
      // OpenAI key) from the moment the lockdown starts, whether or not it succeeds: statusd stops them at its taint.
      if (session.extraAgents?.length) {
        console.log('fleet: other agents\' access dropped at the lockdown', { id: session.id, agents: session.extraAgents });
        update(session, { extraAgents: null });
      }
      // Whatever it has open that the lockdown does not cover (the egress proxy's tunnels, an ordinary MCP server's
      // stream) is cut before anything of production reaches it.
      for (const cut of lockingListeners) {
        try {
          cut(session.id);
        } catch (err) {
          console.warn('fleet: a cut at the lockdown failed', { id: session.id, message: firstLine(err) });
        }
      }
      // Root on the machine could join the session to any network again: only a session without it is locked down.
      if (session.endpoint.docker === 'host' && !session.endpoint.lockdownOutside) {
        throw shown('this session holds the machine\'s Docker socket, which could undo a lockdown: start a new My Woodshed session, which production access starts without it');
      }
      if (typeof launcher.lockDown !== 'function') throw shown(`this console's sessions (${launcher.kind}) cannot be locked down`);
      console.log('fleet: locking a session down', { id: session.id, owner: session.owner ?? null, why });
      let endpoint;
      try {
        endpoint = await launcher.lockDown(session.ref, { sessionId: session.id, endpoint: session.endpoint, env: sessionEnv(session), egressUrl: egress?.sessionUrl ?? null });
      } catch (err) {
        console.warn('fleet: lockdown failed, the session stays untainted', { id: session.id, message: firstLine(err) });
        throw shown(`the session could not be locked down: ${firstLine(err)}`);
      }
      update(session, { taintedAt: nowIso(), taintedWhy: why, ...(endpoint ? { endpoint: { ...session.endpoint, ...endpoint } } : {}) });
      console.log('fleet: session tainted', { id: session.id, owner: session.owner ?? null, taintedAt: session.taintedAt, launcher: launcher.kind, why });
      // Nobody outside the session's people sees its app from now on.
      appShares?.clearSession(session.id);
      tellTainted(session).catch(() => {});
      return session;
    })().finally(() => locking.delete(session.id));
    locking.set(session.id, run);
    return run;
  }

  // The session's statusd is told, so claude reopens on the console's Anthropic proxy with the lockdown's rules and the
  // agent is told what is blocked. Tried again on each tick until it lands: an image from before it answers 404.
  async function tellTainted(session) {
    if (!session.taintedAt || session.taintNoticedAt || session.status !== 'running' || !session.endpoint) return;
    if (now() - (taintNoticeTriedAt.get(session.id) ?? -Infinity) < 20_000) return;
    taintNoticeTriedAt.set(session.id, now());
    try {
      const ca = egress?.caPem ? await egress.caPem() : null;
      await statusd(session, 'POST', '/taint', { body: { proxy: egress?.sessionUrl ?? null, ca, message: TAINT_MESSAGE }, timeoutMs: 15_000 });
    } catch (err) {
      console.warn('fleet: the tainted session was not told yet', { id: session.id, message: firstLine(err) });
      return;
    }
    taintNoticeTriedAt.delete(session.id);
    update(session, { taintNoticedAt: nowIso() });
    console.log('fleet: tainted session told', { id: session.id });
  }

  // A tainted session goes once it has been stopped for the Console settings page's time (24 hours by default),
  // with everything it kept: its Claude home, its attachments, its record.
  async function removeTainted(session) {
    if (!session.taintedAt || !session.owner || ACTIVE_STATUSES.has(session.status) || session.status === 'stopping') return;
    const after = retention().taintedRemoveAfterMs ?? 24 * 3_600_000;
    const from = Date.parse(session.stoppedAt ?? session.taintedAt);
    if (!Number.isFinite(from) || now() < from + after) return;
    console.log('fleet: tainted session removed', { id: session.id, owner: session.owner, why: `stopped ${spanText(after)} ago` });
    await removePrivateSession({ owner: session.owner, id: session.id });
  }

  // Tells the launcher, once, that a session is gone for good, for one that keeps something per stopped session (a
  // machine kept for a Resume). A launcher without `forget` is unaffected. The call never fails the caller: one that
  // throws or does not answer in time is queued in `state.forgetPending` and tried again on a later tick, so the
  // launcher may be asked more than once for the same session and must take that.
  // Queued first, in the state change that makes the session non-resumable, so a restart in between loses none.
  function queueForget(session, why) {
    if (typeof launcher.forget !== 'function') return;
    if ((state.forgetPending ??= []).some((item) => item.id === session.id)) return;
    state.forgetPending.push({ id: session.id, why });
    store.save();
  }

  async function attemptForget(id) {
    const item = (state.forgetPending ?? []).find((i) => i.id === id);
    if (!item || typeof launcher.forget !== 'function') return;
    // A stop still pushing its work is waited for: the launcher may free the machine inside forget.
    if (stopsInFlight.has(id)) return;
    // A session still on the list that can be resumed (kept, running, or a private one) is never forgotten.
    const listed = find(id);
    if (listed && (listed.kept || listed.owner || ACTIVE_STATUSES.has(listed.status) || listed.status === 'stopping')) {
      state.forgetPending = state.forgetPending.filter((i) => i !== item);
      store.save();
      return;
    }
    forgetTriedAt.set(id, now());
    let timer;
    try {
      await Promise.race([
        launcher.forget(id, { why: item.why }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the launcher did not answer in time')), forgetTimeoutMs); timer.unref?.(); }),
      ]);
    } catch (err) {
      console.warn('fleet: launcher not told the session was forgotten', { id, why: item.why, message: firstLine(err) });
      return;
    } finally {
      clearTimeout(timer);
    }
    forgetTriedAt.delete(id);
    state.forgetPending = (state.forgetPending ?? []).filter((i) => i !== item);
    store.save();
    console.log('fleet: launcher told the session was forgotten', { id, why: item.why });
  }

  async function retryForgets() {
    for (const item of [...(state.forgetPending ?? [])]) {
      if (now() - (forgetTriedAt.get(item.id) ?? -Infinity) < FORGET_RETRY_MS) continue;
      await attemptForget(item.id);
    }
  }

  // A tainted session's saved home that could not be deleted when it was removed: tried again until it goes.
  async function retryTaintedHomes() {
    const pending = state.taintedHomesPending ?? [];
    if (!pending.length || !homes) return;
    const left = [];
    for (const item of pending) {
      if (now() - (homeDeleteTriedAt.get(item.name) ?? -Infinity) < HOME_DELETE_RETRY_MS) {
        left.push(item);
        continue;
      }
      homeDeleteTriedAt.set(item.name, now());
      try {
        await homes.remove(item.name);
        homeDeleteTriedAt.delete(item.name);
        console.log('fleet: tainted session\'s Claude home deleted', { id: item.id });
      } catch (err) {
        console.warn('fleet: tainted session\'s Claude home not deleted yet, tried again later', { id: item.id, message: firstLine(err) });
        left.push(item);
      }
    }
    // Only what this sweep deleted goes: an entry added while it awaited storage stays in the queue.
    const done = new Set(pending.filter((item) => !left.includes(item)));
    if (done.size) {
      state.taintedHomesPending = (state.taintedHomesPending ?? []).filter((item) => !done.has(item));
      store.save();
    }
  }

  // Decided at each start and resume, from whoever started the session: its token itself never leaves the console,
  // whose Anthropic proxy adds it to this session's calls alone.
  // Only a label or a /woodshed comment: GitHub says who that was, and checked their write access. Whether or not the
  // console makes the session's databases: the entrypoint asks the session API's /settings for the plan either way, so
  // a console with no db-admin (or a project with no database) is no reason to fall back to a team key it may not have.
  // `why` says, when it is the team key, why not the starter's plan: what the page and the issue say when the console
  // has no team key either (noClaudeText).
  async function planFor(session) {
    if (isAsk(session)) return askPlan(session);
    const vouched = GITHUB_TRIGGERS.has(session.trigger) || (session.trigger === 'console' && session.signedIn === true);
    if (!vouched || session.review?.teamKey || session.qa?.teamKey) return { plan: null, why: 'not-vouched', login: null };
    return ownPlan(session, session.startedBy);
  }

  // A question from Slack runs on the Claude of whoever first mentioned the bot in its thread (`slack.user`, which a
  // follow-up never changes): follow-ups from others run in the same session, so on the same plan. Slack says who they
  // are, People's Slack link says who that is on GitHub (slackPeople.mjs), and they then pass the checks a GitHub starter
  // does (teamKeyReason) before their switch and token are read. `login` is what the fleet records as `askerLogin`,
  // the only name the proxy and the session API accept for an ask's plan (sessions.mjs, planStarter).
  async function askPlan(session) {
    if (!slackLogin) return { plan: null, why: 'slack', login: null };
    const { login, confirmed } = askerLinkOf(session, 'fleet: the asker\'s GitHub login not read, the team key it is');
    if (!login) return { plan: null, why: 'asker-unlinked', login: null };
    // A link matched by email that neither its person nor an admin confirmed may point at someone else (a work email
    // Slack gave to a new person): it spends nobody's plan, and the question is recorded as nobody's.
    if (!confirmed) {
      console.log('fleet: the asker\'s Slack link is not confirmed, the team key it is', { id: session.id });
      return { plan: null, why: 'asker-unconfirmed', login: null };
    }
    const refused = await teamKeyReason(login);
    if (refused) {
      console.log('fleet: the asker may not run it on their own Claude', { id: session.id, login, why: refused });
      return { plan: null, why: 'asker-refused', login, refused };
    }
    return ownPlan(session, login);
  }

  // The GitHub login People links a question's first asker to (slackPeople.mjs), and whether the link is confirmed: a
  // login of null when not linked, or not read. A bare login is a link that needs no confirming (a caller with no
  // confirmations, such as askInImage.mjs).
  function askerLinkOf(session, warning) {
    if (!slackLogin || !session.slack?.user) return { login: null, confirmed: false };
    let found = null;
    try {
      found = slackLogin(session.slack.user);
    } catch (err) {
      console.warn(warning, { id: session.id, message: firstLine(err) });
    }
    const { login = null, confirmed = true } = typeof found === 'string' ? { login: found } : found ?? {};
    return { login, confirmed };
  }

  // Who may open a question in the console: its asker through a confirmed link alone, as only that link may spend their
  // plan. One not confirmed may point at someone else (a work email Slack gave to a new person), so it opens to nobody.
  function askerLoginOf(session, warning) {
    const { login, confirmed } = askerLinkOf(session, warning);
    return confirmed ? login : null;
  }

  // The person's own plan when their switch for shared sessions is on and a token is saved; otherwise why not.
  async function ownPlan(session, login) {
    await userSettings?.refresh?.(login, { force: true });
    // Off, or no token saved: which of the two is asked only when the reason is shown (offReason), not at every start.
    if (!userSettings?.usesOwnTokenForShared(login)) return { plan: null, why: 'off', login };
    try {
      if (await userSettings.claudeToken(login)) return { plan: login, why: null, login };
      console.warn('fleet: the starter\'s Claude token is not saved, the team key it is', { id: session.id, startedBy: login });
    } catch (err) {
      console.warn('fleet: the starter\'s Claude token could not be read, the team key it is', { id: session.id, startedBy: login, message: firstLine(err) });
      return { plan: null, why: 'token-unread', login };
    }
    return { plan: null, why: 'no-token', login };
  }

  // The starter's switch off, or no token saved: a token saved means they turned it off.
  async function offReason(login) {
    try {
      return (await userSettings?.claudeToken(login)) ? 'switched-off' : 'no-token';
    } catch (err) {
      // Not read is not missing: telling them to save a token they may have would send them the wrong way.
      console.warn('fleet: the starter\'s Claude token could not be read for the reason', { login, message: firstLine(err) });
      return 'token-unread';
    }
  }

  // Whether the console's Anthropic key is set. Not read (the secret store failing) counts as set: the start goes on,
  // and the proxy says so at its first call, as before.
  async function hasTeamKey() {
    if (!teamKey) return true;
    try {
      return Boolean(await teamKey());
    } catch (err) {
      console.warn('fleet: the team Anthropic key not read, starting anyway', { message: firstLine(err) });
      return true;
    }
  }

  async function launch(session) {
    launchesInFlight.add(session.id);
    launchedHere.add(session);
    try {
      await launchNow(session);
    } finally {
      launchesInFlight.delete(session.id);
    }
  }

  async function launchNow(session) {
    // Two callers can list the same queued session before either has launched it.
    if (session.status !== 'queued') return;
    update(session, { status: 'starting', startedAt: nowIso(), retryAt: null, waitProgress: null, error: null });
    console.log('fleet: starting session', { id: session.id, number: session.number, launcher: launcher.kind });
    if (!session.owner) {
      const { plan, why, login, refused } = await planFor(session);
      // An ask's asker is mapped again at each launch (a Resume too), so a link changed on People since is followed.
      // `openTo` is set once, at the first confirmed link that names someone: an asker linked only later gets their question,
      // and one whose link moved to another account keeps it with the account that saw it first.
      // A question made before `openTo` was kept takes the asker it last ran on (its askerLogin, read before this launch
      // replaces it), as canSee does, never the link now.
      let openTo = session.openTo;
      if (openTo === undefined) openTo = session.askerLogin ?? login;
      else if (!openTo) openTo = login;
      update(session, { plan, noClaude: null, ...(isAsk(session) ? { askerLogin: login, openTo: openTo ?? null } : {}) });
      const relinked = isAsk(session) && Boolean(login && session.openTo && login.toLowerCase() !== session.openTo.toLowerCase());
      if (relinked) {
        console.log('fleet: the asker\'s link names another account now, the question stays with the first', { id: session.id, openTo: session.openTo, asker: login });
      }
      console.log('fleet: whose Claude the session runs on', { id: session.id, plan: plan ?? 'team key', ...(isAsk(session) ? { asker: login } : {}) });
      // A claude on the team key with no team key would stop at its first call, in a terminal nobody may be watching:
      // it fails here instead, saying why and how to fix it, on the card, the issue and the Slack thread. A review
      // leaves Claude Code out by itself when nothing can run it (reviewAgents.mjs), and Codex runs on OpenAI's.
      if (!plan && !isReview(session) && runsClaude(session) && !(await hasTeamKey())) {
        const reason = why === 'off' ? await offReason(login) : why;
        // A question's reasons say it was its asker's (noClaudeText), all but a token not read just now.
        const shownWhy = isAsk(session) && (reason === 'no-token' || reason === 'switched-off') ? `asker-${reason}` : reason;
        const noClaude = { login: login ?? null, why: shownWhy ?? (isAsk(session) ? 'slack' : 'not-vouched'), ...(refused ? { reason: refused } : {}) };
        console.warn('fleet: session not started, no Claude to run on', { id: session.id, startedBy: session.startedBy, why: noClaude.why, ...(relinked ? { asker: login, openTo: session.openTo } : {}) });
        // A question its asker's link moved off is still the first account's to open: its card names nothing of the new
        // account's (its login, or which of its settings is missing), only the fixes the Slack thread is given. The
        // line above says which, for whoever reads the console's log.
        const kept = relinked ? { login: null, why: noClaude.why } : noClaude;
        const error = relinked ? noClaudeText(kept, null, { markdown: false, shown: true }) : noClaudeText(noClaude, null, { markdown: false });
        update(session, { status: 'failed', stoppedAt: nowIso(), error, noClaude: kept });
        // A QA run says so in its own comment, which it keeps writing over (postQaComment); the rest as any failure.
        if (isQa(session)) {
          const project = projectFor(config, session);
          await postQaComment(session, githubOf(project), qaNotStartedComment({ heading: session.qa.heading, hint: noClaudeHint(await consoleUrlOf(project), session.id, config.linkQuery) }));
        } else await announceFailure(session);
        return;
      }
    }
    // Whether this session may use production is decided at a start, its first or a Resume (a new container either way),
    // once and for good, and only such a session can ever be tainted
    // (taint): it starts as one must be for the lockdown (no machine's Docker, on AWS the guarded network), and works on
    // databases of its own, as a shared session does, never its owner's: what it writes there after a taint is dropped
    // with it (keptIds), and no untainted session reads it.
    if (session.owner && !session.mayUseProduction && mcpServers?.forSession(session, projectFor(config, session).repo ?? null).some((s) => s.production)) {
      update(session, { mayUseProduction: true, ...(databases?.available ? { ownDatabases: true } : {}) });
      console.log('fleet: a session that may use production', { id: session.id, owner: session.owner, ownDatabases: Boolean(session.ownDatabases) });
    }
    // The tag that asks for the repo's review, which a coding session's rules tell its agent to put on its commits: the
    // project file's, or every repo's default where the file names none, which the file in the checkout cannot say
    // (defaultReview.mjs). None for every-commit review, a review run elsewhere, or a file that could not be read, which
    // starts the session all the same.
    if (!isAsk(session) && !isQa(session) && !isReview(session) && !isWorkflow(session)) {
      const review = (await reviewGates(projectFor(config, session).name).catch((err) => {
        console.warn('fleet: review tag not read, the session starts with none', { id: session.id, message: firstLine(err) });
        return null;
      }))?.review ?? null;
      update(session, { reviewTag: review?.rerun ?? null });
    }
    let started;
    try {
      // Copied while the container starts: the session waits for them at the session API before it writes its env.
      if (((!session.owner && !isAsk(session) && !isReview(session)) || session.ownDatabases) && databases?.available) await databases.createForSession(session.id);
      // A Resume on the latest image asks the launcher to leave a machine it kept for the session, made from an older
      // image, and start it on a new one (keptMachine). A launcher that keeps none has nothing to leave.
      started = await launcher.start(session.id, { ...sessionEnv(session), ...startTokenFor(session) }, ...(session.latestImage ? [{ latestImage: true }] : []));
    } catch (err) {
      const error = startError(err, provider);
      // No room is the provider being full for now, not the session failing: it waits in the queue until a task stops.
      if (NO_ROOM_RE.test(firstLine(err))) {
        update(session, { status: 'queued', startedAt: null, error, retryAt: new Date(now() + NO_ROOM_RETRY_MS).toISOString() });
        console.warn('fleet: provider has no room, session back in the queue', { id: session.id, retryInMs: NO_ROOM_RETRY_MS });
        // Not waited for: the queue goes on, and checkWaiting reads it again within a couple of seconds.
        readProgress(session).catch((err) => console.error('fleet: wait progress failed', { id: session.id, message: firstLine(err) }));
        return;
      }
      console.error('fleet: session failed to start', { id: session.id, message: firstLine(err) });
      update(session, { status: 'failed', stoppedAt: nowIso(), error });
      await announceFailure(session);
      return;
    }
    // Stopped while the container was coming up: nothing else will ever clean it up.
    if (session.status !== 'starting') {
      await launcher.stop(started.ref);
      return;
    }
    const { ref, ...endpoint } = started;
    // Asked of this start alone: a start the launcher has made never leaves the machine again.
    if (session.latestImage) update(session, { latestImage: null });
    // The container may already have reported a step of its own: the docker launcher starts it before answering.
    update(session, { ref, endpoint, startSteps: { machine: nowIso(), ...session.startSteps } });
    console.log('fleet: machine ready', { id: session.id, seconds: secondsSince(session.startedAt) });
  }

  // Each run of a person's own session gets a token to start sessions of theirs with (sessionStarts.mjs), made here so the
  // console only ever keeps its hash: the session holds the token, the record its hash, and a resume makes another.
  function startTokenFor(session) {
    if (!mayStartSessions(session)) {
      if (session.startTokenHash) update(session, { startTokenHash: null });
      return {};
    }
    const token = newStartToken();
    update(session, { startTokenHash: startTokenHash(token) });
    return { WOODSHED_START_TOKEN: token };
  }


  async function startQueued() {
    const limits = { maxRunning: config.maxRunning, maxPrivate: config.maxPrivatePerPerson, maxAsks: config.maxAsks };
    for (const session of sessionsToStart(state.sessions, limits, now())) await launch(session);
  }

  // In the background the caller gets the session back as soon as it is 'starting', not after the container has an
  // address, which run-task and its wait make take several seconds. The loop may go on to other queued sessions, as a tick does.
  async function runStartQueued({ background }) {
    if (!background) return startQueued();
    startQueued().catch((err) => console.error('fleet: background start failed', { message: firstLine(err) }));
  }

  /**
   * @param {{kind: 'issue'|'pr'|'task'|'ask', number: number|null, title: string, startedBy: string,
   *          trigger: 'label'|'comment'|'console'|'my-woodshed'|'slack'|'qa', prompt?: string, branch?: string|null,
   *          owner?: string|null, options?: {model: string, effort: string, permissionMode: string}|null,
   *          attach?: ((id: string) => Promise<number>)|null, background?: boolean, reviewOnly?: boolean, herdrParent?: boolean,
   *          slack?: {channel: string, threadTs: string, user: string, name: string|null}|null}} args
   *   `qa` ({base, sha, heading, commentId}) makes a 'pr' session a QA session (qaSessions.mjs), which tests the pull
   *   request against `base` and changes nothing on it.
   *   `kind` 'task' is a private session on no issue or PR, 'ask' a question from Slack on no branch, answered in
   *   the `slack` thread; `owner` makes a session private to that login; `attach` moves the files attached to New
   *   session under it before it launches, and says how many; `background` answers without waiting for the launch
   */
  // A console that started with no repo has nothing to check out until an admin adds one on the Console settings page.
  function refuseWithoutRepo(project, { kind, trigger }) {
    if (project?.repo) return;
    console.warn('fleet: session refused, the console has no repo yet', { kind, trigger });
    throw shown('Not started: the console has no repo yet. An admin adds one on the Console settings page, under Repos.');
  }

  async function createSession({
    kind, number, title, startedBy, trigger, prompt = '', branch = null, owner = null, options = null, resumeClaude = null, attach = null,
    background = false, reviewOnly = false, slack: thread = null, assignTo = null, project = defaultProject(config), qa = null, review = null,
    herdrParent = false, startedFrom = null, startedApart = false, signedIn = false, orchestrator = false, sharedFrom = null, seed = null, workflow = null, workflowIssue = null,
  }) {
    refuseWithoutRepo(project, { kind, trigger });
    // An agent with an own sign-in (Grok Build, OpenCode, and Antigravity, whose team key is for a private session too) runs only in its owner's private session: a shared session,
    // a question, a QA run and a review hold no one's sign-in (shared/agents.cjs).
    if (!owner && agents.agent(options?.agent).signIn) {
      console.warn('fleet: session refused, its agent needs an owner\'s own sign-in', { kind, number, trigger, agent: options.agent });
      throw shown(`${agents.agent(options.agent).product} runs only in a My Woodshed session`);
    }
    // A question from Slack, and a review that only reads the diff, get no databases, so they need none hosted.
    // A question from Slack, and a review that only reads the diff, get no databases, so they need none hosted; nor
    // anything else of the project's start, so a blocker does not hold them back.
    const blocked = kind === 'ask' || review ? null : await projectBlocker(project);
    if (blocked) {
      const why = blockerText(blocked);
      console.warn('fleet: session refused, its project is not ready', { kind, number, trigger, why, ...projectField(project) });
      throw shown(`Not started: ${why}`);
    }
    const id = newId();
    const attached = attach ? await attach(id) : 0;
    // What its Claude home starts from, written before the session exists, so its start never finds it missing: a
    // shared session made from a private one (makeShared). A seed that fails makes no session.
    if (seed) await seed(id);
    // A workflow's run has no owner to name, and pushes nothing.
    const defaultBranch = kind === 'issue' ? `woodshed/${number}-${id}` : kind === 'task' ? `woodshed/${workflow ? 'workflow' : owner}-${id}` : null;
    const session = {
      id, project: project.name, repo: project.repo, kind, number, title, startedBy, trigger, prompt, owner, options, resumeClaude, slack: thread,
      branch: branch || defaultBranch,
      // The branch the console made for it, when it made one: `branch` follows what statusd says is checked out.
      ...(!branch && defaultBranch ? { madeBranch: defaultBranch } : {}),
      status: 'queued', state: null, createdAt: nowIso(), startedAt: null, stoppedAt: null,
      lastActiveAt: null, checkedAt: null, stopReason: null, error: null,
      head: null, prUrl: null, lastMessage: null, commentId: null,
      token: newSessionToken(), terminalToken: newSessionToken(), ref: null, endpoint: null, pendingMessages: [],
      ...(attached ? { attachments: attached } : {}),
      ...(reviewOnly ? { reviewOnly: true } : {}),
      ...(owner && herdrParent ? { herdrParent: true } : {}),
      // Its person's orchestrator (orchestrator.mjs): its own rules, no production server, never tainted.
      ...(owner && orchestrator ? { orchestrator: true } : {}),
      // The session of the same person's that started this one (sessionStarts.mjs), for the pages to link both ways.
      // `startedApart`: started on its own (woodshed-session new --separate), not as a piece of the starting session's
      // work: the rail shows it at the top level, and the starting session's own list leaves it out.
      ...(owner && startedFrom ? { startedFrom, ...(startedApart ? { startedApart: true } : {}) } : {}),
      // The private session it was made from (makeShared), for the pages to link both ways.
      ...(!owner && sharedFrom ? { sharedFrom } : {}),
      ...(qa ? { qa } : {}),
      ...(review ? { review } : {}),
      ...(workflow ? { workflow } : {}),
      // The workflow that asked for this issue session (workflowRuns.mjs), which is otherwise the label's.
      ...(workflowIssue ? { workflowIssue } : {}),
      // Started from the console by the person signed in, who may then run it on their own Claude (planFor).
      ...(trigger === 'console' && signedIn ? { signedIn: true } : {}),
      ...(assignTo ? { assignee: assignTo.login, assignedBy: assignTo.login, assignedHow: assignTo.how, assignedAt: nowIso() } : {}),
    };
    // Who may open a question in the console (`openTo`, sessions.mjs canSee) is its asker, mapped as it is made, so a
    // question waiting in its line or starting is theirs already. It is kept apart from `askerLogin`, which the launch
    // maps again for the plan (askPlan): a Slack link changed on People since never hands an earlier conversation to
    // another account.
    if (kind === 'ask') session.openTo = askerLoginOf(session, 'fleet: the asker\'s GitHub login not read, nobody opens the question in the console');
    // Again, with nothing awaited between this and the push: a label or a comment may have started one meanwhile.
    if (workflowIssue) refuseTakenIssue(project, number);
    state.sessions.push(session);
    store.save();
    console.log('fleet: session created', {
      id, kind, number, trigger, startedBy, private: Boolean(owner), resumed: Boolean(branch), background, assignee: session.assignee ?? null, qa: Boolean(qa),
      ...(kind === 'ask' ? { asker: session.openTo } : {}),
      ...(project.default ? {} : { project: project.name, repo: project.repo }),
      ...(session.herdrParent ? { herdrParent: true } : {}),
      ...(session.orchestrator ? { orchestrator: true } : {}),
      ...(session.startedFrom ? { startedFrom: session.startedFrom, ...(session.startedApart ? { startedApart: true } : {}) } : {}),
      ...(session.sharedFrom ? { sharedFrom: session.sharedFrom } : {}),
    });
    await runStartQueued({ background });
    return session;
  }

  // The messages between two sessions of a person's (sessionStarts.mjs), on both, for the page's Details: when, which
  // way, with which session, whether it asked something, and the start of what it said. The newest MESSAGES_KEPT.
  // `unconfirmed`: the console did not hear back that it went in (fleet.send's `unknown`): it may not have arrived.
  function noteMessage({ from, to, text, question = false, unconfirmed = false }) {
    const at = nowIso();
    const said = String(text).replace(/\s+/g, ' ').trim().slice(0, MESSAGE_PREVIEW_CHARS);
    for (const [s, other, dir] of [[from, to, 'out'], [to, from, 'in']]) {
      update(s, { messages: [{ at, dir, with: other.id, question: Boolean(question), text: said, ...(unconfirmed ? { unconfirmed: true } : {}) }, ...(s.messages ?? [])].slice(0, MESSAGES_KEPT) });
    }
  }

  // A question a session asked another of its person's (sessionStarts.mjs, --question): it waits for an answer, which the
  // rail says (public/common.js displayStatus). It ends with any message typed into it, or once it works again after its
  // turn on the question ended: the person may answer in its own Chat or TUI.
  function noteQuestion(session, { to }) {
    update(session, { askedAt: nowIso(), askedOf: to, askedSettled: false, askedLastAt: null });
    console.log('fleet: session asked a question', { id: session.id, of: to });
  }
  // A question to the person's orchestrator, made before it ever ran, is noted as asked of `orchestrator.mjs`'s
  // UNSTARTED_ORCHESTRATOR; once one runs and the question is typed into it, it names that session, from the same time.
  function questionReached(session, to) {
    if (!session.askedAt || session.askedOf === to) return;
    update(session, { askedOf: to });
  }

  // Messages for the person's orchestrator, sent before it ever ran (sessionStarts.mjs): kept on the session that sent
  // them, a stop of it included, until one runs and they are typed into it (orchestrator.mjs, deliverHeld).
  function holdForOrchestrator(session, message) {
    update(session, { forOrchestrator: [...(session.forOrchestrator ?? []), message] });
    console.log('fleet: message held for an orchestrator that has not run', { id: session.id, held: session.forOrchestrator.length });
  }
  /** Its inbox for an agent outside Woodshed (sessionInbox.mjs), or null for none. */
  function setInbox(session, inbox) {
    update(session, { inbox });
  }
  /** One held message typed into the orchestrator, or held there by its fleet.send: taken off the session that sent it. */
  function sentForOrchestrator(session, message) {
    const left = (session.forOrchestrator ?? []).filter((m) => m !== message);
    update(session, { forOrchestrator: left.length ? left : null });
  }
  /** @returns {object[]}  the messages it held for the orchestrator, taken off it */
  function takeForOrchestrator(session) {
    const held = session.forOrchestrator ?? [];
    if (held.length) update(session, { forOrchestrator: null });
    return held;
  }

  function answered(session, why) {
    if (!session.askedAt) return;
    update(session, { askedAt: null, askedOf: null, askedSettled: null, askedLastAt: null });
    console.log('fleet: question answered', { id: session.id, why });
  }
  // The last thing it said when its turn on the question ended (`askedLastAt`): a newer one is a turn since, one whose
  // working the reads every few seconds may have missed (an answer typed in its TUI and done with quickly).
  function settleQuestion(session) {
    if (!session.askedAt) return;
    const lastAt = session.lastMessage?.at ?? null;
    if (session.state === 'working') {
      if (session.askedSettled) answered(session, 'working again');
    } else if (['done', 'needs-you', 'idle'].includes(session.state)) {
      if (!session.askedSettled) update(session, { askedSettled: true, askedLastAt: lastAt });
      else if (lastAt && lastAt !== session.askedLastAt) answered(session, 'a turn since');
    }
  }

  // A held message is its text, or {id?, text, whole?, fileName?, saved?}: the page's id for it, and for a long message
  // from another session, all of it, kept until it is typed: `saved` is the file it was saved in and the run that has it
  // (typeable), which a Resume's new container does not.
  function hold(session, text, id = null, { whole = null, fileName = null, saved = null } = {}) {
    const entry = whole ? { ...(id ? { id } : {}), text, whole, fileName, ...(saved ? { saved } : {}) } : id ? { id, text } : text;
    update(session, { pendingMessages: [...session.pendingMessages, entry] });
    console.log('fleet: message held until the agent is at its prompt', { id: session.id, pending: session.pendingMessages.length });
  }

  function canType(session) {
    // While claude opens the pane holds a shell, which would run the text as a command.
    if (!(session.status === 'running' && session.state && session.state !== 'not-running' && session.state !== 'starting')) return false;
    // A statusd from before the guarded send (a session started before an upgrade) types blind, Enter and all: through
    // it, only while the agent is plainly idle, never at a prompt it could answer.
    return session.safeSend === true || session.state === 'done';
  }

  // Through a statusd that types blind, the idle state is only as good as its read: such a message is always held, and
  // deliverHeld types one right after each status read that says the agent is idle, then waits for the next read.
  function guarded(session) {
    return session.safeSend === true;
  }

  // A send statusd never answered may have gone in: it may still be typing it and press its Enter after (a timeout), or
  // have sent it before the connection dropped (a reset, a reply cut off). Sent again it could reach the agent twice, so
  // it is not: the agent's record says whether it arrived. Only a connection that was never made, or an answer statusd
  // gave in full (`status` with its body), says it typed nothing; that is held to try again.
  function unknownOutcome(session, err) {
    // statusd always answers with its reasons: an answer with none was cut off, or is not statusd's, and says nothing of
    // what was typed (a 409's `typed`).
    if (typeof err?.status === 'number' && err.body && typeof err.body === 'object') return false;
    const code = err?.cause?.code ?? err?.code ?? null;
    if (NEVER_CONNECTED.has(code)) return false;
    console.warn('fleet: message send got no answer, not sent again: it may have gone in', { id: session.id, why: code ?? err?.name ?? null });
    return true;
  }

  // A send statusd refused after the text went in (a prompt came up as it was typed): typing it again would put it in
  // the agent's box twice. It is there, for the agent to read once the prompt is answered.
  // The page is told which of its messages that was, by its own id and when, never its text (`leftInBox`), so its bubble
  // can say it sits in the box; a status read with the box empty again forgets it (readStatus).
  function inTheBox(session, err, messageId = null) {
    if (!(err?.status === 409 && err.body?.typed === true)) return false;
    console.warn('fleet: message left in the agent\'s box, not sent', { id: session.id, why: err.body?.why ?? null });
    update(session, { leftInBox: { at: nowIso(), id: messageId } });
    return true;
  }

  // The page's id for each message the console held and has since sent, the last 20: its bubble turns sent on its own id
  // alone, which an older read of the session never holds.
  function noteDelivered(session, messageId) {
    if (!messageId) return;
    update(session, { deliveredIds: [...(session.deliveredIds ?? []), messageId].slice(-20) });
  }

  // statusd typed nothing because the agent is not at its prompt for it (working, asking, a message not yet taken):
  // held, and sent again once it is. Not a failure, so said once per reason, quietly.
  function busyWhy(err) {
    if (err?.status !== 409 || typeof err.body?.why !== 'string' || err.body.typed) return null;
    return err.body.why;
  }
  // Why each session's held messages last did not go, so it is logged once per reason.
  const heldWhy = new Map();

  function withoutFirst(list, text) {
    const at = list.indexOf(text);
    return at === -1 ? list : [...list.slice(0, at), ...list.slice(at + 1)];
  }

  /**
   * @param {string} text  typed as statusd types it: CRLF made newlines, other control characters left out
   * @param {{id?: string|null, whole?: string|null, fileName?: string|null}} [opts]  `whole`: all of a long message, which
   *   `text` names by MESSAGE_FILE_MARK; saved in the session's uploads as `fileName` as it is typed (typeable)
   * @returns {Promise<'sent'|'queued'|'in-box'|'unknown'>}  unknown: no answer in time, so it may have gone in  in-box: typed with no Enter (a prompt came up as it went in), so it sits
   *   in the agent's box unsent, for the person to send or clear in the TUI tab; never typed again
   */
  async function send(session, raw, { id = null, whole = null, fileName = null } = {}) {
    const outcome = await sendNow(session, raw, { id, whole, fileName });
    soon(session);
    // On its way, or in: an answer to a question the session asked. One left in its box unsent is not, yet.
    if (outcome !== 'in-box') answered(session, 'a message');
    return outcome;
  }

  /**
   * A file saved in a running session's uploads folder (statusd's /upload), typed nowhere: the message that names it
   * follows. A question's pictures from Slack go this way (asks.mjs).
   * @returns {Promise<string>}  its path in the session
   * @throws {Error}  when statusd refused it or could not be reached
   */
  async function upload(session, name, bytes) {
    const saved = await statusd(session, 'POST', `/upload?${new URLSearchParams({ name })}`, { raw: bytes, timeoutMs: UPLOAD_TIMEOUT_MS });
    if (typeof saved?.path !== 'string') throw new Error('statusd /upload named no path');
    return saved.path;
  }

  // A long message from another session (sessionStarts.mjs typedMessage): all of it saved in the session's uploads,
  // and its path typed in place of the mark. A file saved in this run already is used again (a send refused as busy
  // after it was saved); one saved in an earlier run went with that container, so it is saved again. A statusd with no
  // /upload (404, an image from before it) gets all of it typed, as before. Throws when the file could not be saved.
  // @returns {Promise<{text: string, saved: {path: string, run: string|null}|null}>}
  async function typeable(session, text, whole, fileName, saved = null) {
    if (!whole) return { text, saved: null };
    const run = session.startedAt ?? null;
    if (saved?.path && saved.run === run) return { text: text.replace(MESSAGE_FILE_MARK, saved.path), saved };
    try {
      const path = await upload(session, fileName || 'message.md', Buffer.from(whole));
      console.log('fleet: long message saved in the session, its start typed', { id: session.id, chars: whole.length });
      return { text: text.replace(MESSAGE_FILE_MARK, path), saved: { path, run } };
    } catch (err) {
      if (err?.status === 404) return { text: whole, saved: null };
      throw err;
    }
  }

  async function sendNow(session, raw, { id = null, whole = null, fileName = null } = {}) {
    // As statusd will take it (session/statusd.mjs, typeableText), so what is held is what can be typed, and the same
    // length the page is told of.
    const clean = (value) => String(value).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    const text = clean(raw);
    const all = whole ? clean(whole) : null;
    let typed = text;
    let saved = null;
    if (!text.trim()) {
      console.warn('fleet: message dropped, nothing in it to type', { id: session.id });
      return 'sent';
    }
    // Behind the ones already waiting, in the order they were sent.
    if (!canType(session) || !guarded(session) || session.pendingMessages.length) {
      hold(session, text, id, { whole: all, fileName });
      return 'queued';
    }
    try {
      ({ text: typed, saved } = await typeable(session, text, all, fileName));
    } catch (err) {
      console.warn('fleet: long message not saved in the session, holding it', { id: session.id, message: firstLine(err) });
      hold(session, text, id, { whole: all, fileName });
      return 'queued';
    }
    try {
      await statusd(session, 'POST', '/send', { body: { text: typed }, timeoutMs: sendTimeoutMs(typed) });
    } catch (err) {
      if (inTheBox(session, err, id)) return 'in-box';
      // It may have gone in: not held to send again, and said to the page as not known, not as sent.
      if (unknownOutcome(session, err)) return 'unknown';
      // Busy is not a failure: hold() says it is held. A long message is held whole, with the file it was saved in.
      if (!busyWhy(err)) console.warn('fleet: send failed, holding the message', { id: session.id, message: firstLine(err) });
      if (saved) hold(session, text, id, { whole: all, fileName, saved });
      else hold(session, typed, id);
      return 'queued';
    }
    console.log('fleet: message sent', { id: session.id, chars: typed.length });
    return 'sent';
  }

  async function deliverHeld(session) {
    while (session.pendingMessages.length && canType(session)) {
      let [held] = session.pendingMessages;
      const messageId = typeof held === 'string' ? null : held.id;
      // A long message stays held whole until it is typed: its file is saved once in each run of the session, and the
      // entry remembers where, so a busy refusal does not save it again, and a Resume's new container gets it anew.
      let text = typeof held === 'string' ? held : held.text;
      if (typeof held === 'object' && held.whole) {
        try {
          const done = await typeable(session, held.text, held.whole, held.fileName, held.saved);
          text = done.text;
          if (done.saved && done.saved !== held.saved) {
            const kept = { ...held, saved: done.saved };
            update(session, { pendingMessages: session.pendingMessages.map((m) => (m === held ? kept : m)) });
            held = kept;
          }
        } catch (err) {
          const why = `file not saved: ${firstLine(err)}`;
          if (heldWhy.get(session.id) !== why) console.log('fleet: held message not delivered yet', { id: session.id, why });
          heldWhy.set(session.id, why);
          return;
        }
      }
      // A message from Chat (it has the page's id) held before the session came back on a statusd that types blind (a
      // resume on an older image): never typed there, as the page's own send is refused (server.mjs). The page is told.
      if (messageId && !guarded(session)) {
        console.warn('fleet: held message from the page dropped, the session cannot send safely', { id: session.id, chars: text.length });
        update(session, {
          pendingMessages: withoutFirst(session.pendingMessages, held),
          refusedIds: [...(session.refusedIds ?? []), messageId].slice(-20),
        });
        continue;
      }
      let boxed = false;
      try {
        await statusd(session, 'POST', '/send', { body: { text }, timeoutMs: sendTimeoutMs(text) });
      } catch (err) {
        // One statusd will never take (too long, not text) would hold every message behind it: it goes, said so.
        if (err?.status === 400) {
          console.warn('fleet: held message dropped, the session refuses it', { id: session.id, chars: text.length, message: firstLine(err) });
          update(session, {
            pendingMessages: withoutFirst(session.pendingMessages, held),
            ...(messageId && { refusedIds: [...(session.refusedIds ?? []), messageId].slice(-20) }),
          });
          continue;
        }
        // A send with no answer in time may have gone in: not sent again, and the page told so, by its id, rather than
        // left promising it.
        const inBox = inTheBox(session, err, messageId);
        const unknown = !inBox && unknownOutcome(session, err);
        if (unknown && messageId) update(session, { unknownIds: [...(session.unknownIds ?? []), messageId].slice(-20) });
        boxed = inBox || unknown;
        if (!boxed) {
          // Busy is the usual answer mid-turn: said once per reason, not on every status read.
          const why = busyWhy(err) ?? firstLine(err);
          if (heldWhy.get(session.id) !== why) console.log('fleet: held message not delivered yet', { id: session.id, why });
          heldWhy.set(session.id, why);
          return;
        }
      }
      heldWhy.delete(session.id);
      // The list as it is now: a message held while this one went in stays.
      update(session, {
        pendingMessages: withoutFirst(session.pendingMessages, held),
        // Perhaps an outside agent's request: its inbox stays its own until the session shows as working (sessionInbox.mjs).
        ...(session.inbox && { inbox: { ...session.inbox, askedAt: nowIso() } }),
      });
      if (!boxed) noteDelivered(session, messageId);
      // In the agent's box with no Enter: inTheBox said so; it is not sent, and not typed again.
      if (!boxed) console.log('fleet: held message sent', { id: session.id, chars: text.length, left: session.pendingMessages.length });
      // The agent is working on it now, which a blind statusd would not check before the next one's Enter.
      if (!guarded(session)) return;
    }
  }

  /**
   * @param {{by?: string|null, requireCheckpoint?: boolean}} [opts]  requireCheckpoint: a hand-off's stop, which goes on
   *   only once the work is pushed; a checkpoint that fails leaves the session running and throws
   * @returns {Promise<object|null>}  statusd's answer to the stop's checkpoint (`homeSaved` among it), when it made one
   */
  async function stop(session, reason, { by = null, requireCheckpoint = false } = {}) {
    if (session.status === 'queued' || (session.status === 'starting' && !session.ref)) {
      // A start the console lost track of, e.g. across a restart, may still have made a container.
      if (session.status === 'starting') await launcher.stop(launcher.refFor(session.id));
      update(session, { status: 'stopped', stoppedAt: nowIso(), stopReason: reason, stoppedBy: by });
      console.log('fleet: session stopped before it ran', { id: session.id, reason, by });
      await shareReturned(session);
      return;
    }
    // One that stopped by itself (paused when idle or at its lifetime, or failed) waits on its person in Needs you;
    // a person stopping it says it waits on nobody, so it moves to Stopped. Resume still picks it up.
    if (session.status === 'stopped' || session.status === 'failed') {
      if (!by || session.stoppedBy) return;
      // When a person stopped it, apart from when it paused: a private session's retention counts from then (retainPrivate).
      update(session, { stoppedBy: by, stoppedByAt: nowIso() });
      console.log('fleet: stopped session moved to Stopped', { id: session.id, by, stopReason: session.stopReason });
      return;
    }
    if (session.status === 'stopping' && (handoffsInFlight.has(session.id) || sharesInFlight.has(session.id))) {
      stopsAskedMidHandoff.set(session.id, { reason, by });
      console.log('fleet: stop asked during a hand-off, held until its push is done', { id: session.id, by });
      return;
    }
    if (session.status !== 'starting' && session.status !== 'running') return;
    update(session, { status: 'stopping', stoppingAt: nowIso(), stopReason: reason, stoppedBy: by });
    console.log('fleet: stopping session', { id: session.id, reason, by });
    stopsInFlight.add(session.id);
    let checkpoint;
    try {
      checkpoint = await checkpointAndRemove(session, { requireCheckpoint });
    } finally {
      stopsInFlight.delete(session.id);
    }
    await startQueued();
    return checkpoint;
  }

  async function checkpointAndRemove(session, { requireCheckpoint = false } = {}) {
    if (requireCheckpoint && !session.endpoint) {
      update(session, { status: 'running', stoppingAt: null, stopReason: null, stoppedBy: null });
      throw shown('the console cannot reach it to push its work: it keeps running');
    }
    let result = null;
    if (session.endpoint) {
      try {
        result = await statusd(session, 'POST', '/checkpoint', { timeoutMs: CHECKPOINT_TIMEOUT_MS, ...(requireCheckpoint ? { body: { keepRunningOnFailure: true } } : {}) });
        console.log('fleet: checkpoint pushed', { id: session.id, committed: result?.committed, head: result?.head });
        // The conversation its home was saved with, as statusd read it then (a /clear since the last status read changed
        // it): what a Make shared of this stop moves, and nothing else (makeShared).
        if (session.owner) {
          const open = CLAUDE_SESSION_RE.test(result?.claudeSession ?? '') ? result.claudeSession : null;
          // Kept only with a home that was saved: one that was not leaves an earlier periodic save, without that
          // conversation's last turns, which nothing may share.
          update(session, { stopConversation: result?.homeSaved === true ? open : null, ...(open ? { claudeSession: open } : {}) });
        }
      } catch (err) {
        if (requireCheckpoint) {
          // Its container and checkout stay: what it could not push is still there, and it runs on as it did.
          update(session, { status: 'running', stoppingAt: null, stopReason: null, stoppedBy: null });
          console.warn('fleet: checkpoint failed, the session keeps running', { id: session.id, message: firstLine(err) });
          throw shown(`its work could not be pushed (${statusdError(err)}): it keeps running, with its work in its checkout`);
        }
        console.warn('fleet: checkpoint failed, stopping anyway', { id: session.id, message: firstLine(err) });
      }
    }
    await launcher.stop(session.ref);
    update(session, { status: 'stopped', stoppedAt: nowIso(), endpoint: null, ...keptFields(session) });
    return result;
  }

  // A shared session that ran keeps its conversation and databases once stopped, however it stopped. A QA or review
  // run is never resumed: the next commit gets a run of its own, so it ends when it stops, and the conversation its
  // stop saved is deleted on the next tick.
  function keptFields(session) {
    if (session.owner) return {};
    return isQa(session) || isReview(session) || isWorkflow(session) ? { homeDeletePending: Boolean(homes) } : { kept: true };
  }

  // A QA run that stopped before its stop deleted its conversation left it saved, with nothing to delete it: its
  // homeDeletePending was never set. Marked once, so the delete is tried as for any other. Its trigger names it too,
  // for a run whose qa or review fields are missing.
  function endedRunHome(session) {
    const run = isQa(session) || isReview(session) || isWorkflow(session) || session.trigger === 'qa' || session.trigger === 'review';
    if (session.owner || session.kept || session.homeDeletePending !== undefined || !run) return;
    if (ACTIVE_STATUSES.has(session.status) || session.status === 'stopping') return;
    update(session, { homeDeletePending: Boolean(homes) });
  }

  async function finishInterruptedStop(session) {
    console.log('fleet: finishing a stop the last run did not', { id: session.id });
    await launcher.stop(session.ref);
    update(session, { status: 'stopped', stoppedAt: nowIso(), endpoint: null, ...keptFields(session) });
  }

  async function containerGone(session, task = {}) {
    // A tainted session's own output may hold what it saw: its log is never read into the console's.
    const tail = session.taintedAt ? '' : await launcher.logTail(session.ref);
    // The launcher says when the container was killed for memory (providers/README.md, "A container killed for memory").
    const outOfMemory = task.outOfMemory === true;
    const reason = outOfMemory ? OUT_OF_MEMORY_REASON : failureReason(tail) || 'container exited';
    const failed = session.status === 'starting';
    console.warn('fleet: container is gone', { id: session.id, failed, reason, outOfMemory });
    await launcher.stop(session.ref);
    update(session, {
      status: failed ? 'failed' : 'stopped', stoppedAt: nowIso(), endpoint: null,
      stopReason: failed ? null : outOfMemory ? OUT_OF_MEMORY_REASON : 'container exited', error: failed ? reason : null,
      ...(outOfMemory ? { memory: memoryContainerKilled(session, nowIso(), memoryWordsOf(session)) } : {}),
      ...(failed ? {} : keptFields(session)),
    });
    statusFailingSince.delete(session.id);
    if (failed) await announceFailure(session);
  }

  // Only once the issue has been told the session started or queued: a first start that fails is
  // announced by startComment itself.
  async function announceFailure(session) {
    if (!session.commentId) return;
    const project = projectFor(config, session);
    const body = failedComment({ session, publicUrl: await consoleUrlOf(project), linkQuery: config.linkQuery, consoleName: config.consoleName, label: triggersOf(project).label });
    const posted = await safely('failure comment', () => githubOf(project).comment(session.number, body));
    if (posted && state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
  }

  // The console restarted while it waited for a starting task's address: the task came up, and with no ref nothing
  // read its status, so it sat on Starting until the start timeout stopped it.
  const LOST_START_GRACE_MS = 3 * 60_000;
  async function findLostStart(session) {
    if (session.status !== 'starting' || launchesInFlight.has(session.id)) return;
    let found;
    try {
      found = launcher.find ? await launcher.find(session.id) : null;
    } catch (err) {
      // AWS failing here must not keep the tick from the start timeout, which ends a start that never comes back.
      console.warn('fleet: lost start not looked up', { id: session.id, message: firstLine(err) });
      return;
    }
    // Stopped while it looked, e.g. from the card's menu: that stop already removed the task by the session id.
    if (session.status !== 'starting') return;
    if (!found) {
      // Nothing was placed and no launch of this process drives it: the console restarted mid-start. Clear whatever
      // the cut-off start made and queue it again, rather than let it wait out the start timeout.
      if (launchedHere.has(session)) return;
      // An ECS task still provisioning has no address, so find answers null for it too: give it a few minutes to come up.
      if (now() - Date.parse(session.startedAt) < LOST_START_GRACE_MS) return;
      try {
        await launcher.stop(launcher.refFor(session.id), { strict: true });
      } catch (err) {
        console.warn('fleet: cut-off start not cleaned up', { id: session.id, message: firstLine(err) });
        return;
      }
      if (session.status !== 'starting') return;
      update(session, { status: 'queued', startedAt: null, startSteps: null, error: null, ref: null, endpoint: null });
      console.log('fleet: start cut off by a restart, queued again', { id: session.id });
      return;
    }
    const { ref, ...endpoint } = found;
    update(session, { ref, endpoint, startSteps: { machine: nowIso(), ...session.startSteps } });
    console.log('fleet: lost start found again', { id: session.id, seconds: secondsSince(session.startedAt) });
  }

  // Every checked task in one AWS call, not one each: each call is an AWS CLI process, and the console runs only a few at
  // once (MAX_CLI_PROCESSES in providers/aws/ecsLauncher.mjs), so one per session kept a save on My settings waiting its turn.
  async function taskStatesFor(sessions) {
    const refs = sessions.filter((s) => (s.status === 'starting' || s.status === 'running') && s.ref).map((s) => s.ref);
    if (!launcher.taskStates || !refs.length) return new Map();
    try {
      return await launcher.taskStates(refs);
    } catch (err) {
      console.warn('fleet: task states not read together, reading each', { count: refs.length, message: firstLine(err) });
      return new Map();
    }
  }

  async function refresh(session, taskStates, ahead = null) {
    if (!session.ref) await findLostStart(session);
    if (!session.ref) return;
    // A start found again this tick was not in the tick's read. The docker launcher has no pull to report.
    const task = taskStates?.get(session.ref)
      ?? (launcher.taskState ? await launcher.taskState(session.ref) : { alive: await launcher.isAlive(session.ref) });
    if (!task.alive) return containerGone(session, task);
    if (task.pullStartedAt) startStep(session, 'pullStarted', task.pullStartedAt);
    await readStatus(session, STATUS_TIMEOUT_MS, ahead);
  }

  /**
   * The repos besides its own a session may report a pull request on (claude's, opened from another clone:
   * session/openedPulls.mjs). The console reads each with that project's token and shows its title and state, so only a
   * private session's, on the repos its owner may start on, as New session and /api/pulls allow; a shared session,
   * review, QA run or question has none. Asked only when the status names another repo's.
   * @returns {Promise<string[]>}
   */
  const startableKept = new Map();
  async function reportableRepos(session, status) {
    if (!session.owner || !startableRepos || !Array.isArray(status.prUrls)) return [];
    const own = String(session.repo ?? '').toLowerCase();
    if (!status.prUrls.some((url) => { const repo = pullRepo(url); return repo && repo.toLowerCase() !== own; })) return [];
    // Kept a minute per owner: projectAccess keeps no failed write check, which would be asked again on every read.
    const kept = startableKept.get(session.owner);
    if (kept && now() - kept.at < STARTABLE_KEEP_MS) return kept.repos;
    try {
      const repos = (await startableRepos(session.owner)).filter((repo) => allProjects(config).some((p) => p.repo === repo));
      startableKept.set(session.owner, { at: now(), repos });
      return repos;
    } catch (err) {
      console.warn('fleet: the owner\'s projects not read, other repos\' pull requests left out', { id: session.id, message: firstLine(err) });
      return [];
    }
  }

  // How this installation gives sessions more memory, for the out-of-memory notice (memoryNotice.mjs).
  function memoryWordsOf() {
    return { raise: providerWords(provider).words.memoryRaise ?? null };
  }

  // A running session whose statusd stopped answering: its container is up (the launcher said so this tick), but the
  // process that answers is gone or starved, as when it ran out of memory. Said once it has been quiet for
  // UNANSWERED_AFTER_MS, rather than the page showing its last state as if nothing were wrong.
  function noteUnanswered(session, at) {
    // A quiet spell from before its last start (a stop while it was not answering) is not this run's.
    if (!statusFailingSince.has(session.id) || statusFailingSince.get(session.id) < Date.parse(session.startedAt ?? 0)) statusFailingSince.set(session.id, at);
    const since = statusFailingSince.get(session.id);
    if (now() - since < UNANSWERED_AFTER_MS || session.memory?.kind === 'unanswered') return;
    update(session, { memory: memoryUnanswered(session, new Date(since).toISOString(), memoryWordsOf(session), nowIso()) });
    console.warn('fleet: session not answering', { id: session.id, seconds: secondsSince(new Date(since).toISOString()), kills: session.memory.kills, usedBytes: session.memory.usedBytes, limitBytes: session.memory.limitBytes });
  }

  // A statusd read, with when it was asked for, which never throws.
  function askStatus(session, timeoutMs = STATUS_TIMEOUT_MS) {
    const at = now();
    return statusd(session, 'GET', '/status', { timeoutMs }).then((status) => ({ at, status }), (error) => ({ at, error }));
  }

  /**
   * One read of a session's statusd, applied unless a read asked for after it was applied first.
   * @param {object} session
   * @param {number} [timeoutMs]
   * @param {Promise<{at: number, status?: object, error?: Error}>|null} [ahead]  the tick's read, asked for ahead of
   *   the session's turn (readAhead)
   */
  async function readStatus(session, timeoutMs = STATUS_TIMEOUT_MS, ahead = null, { again = false } = {}) {
    if (readingStatus.has(session.id)) {
      if (again) readAgain.add(session.id);
      return;
    }
    readingStatus.add(session.id);
    try {
      const read = await (ahead ?? askStatus(session, timeoutMs));
      if (read.at < (statusAskedAt.get(session.id) ?? -Infinity)) return;
      statusAskedAt.set(session.id, read.at);
      const { status } = read;
      if (read.error) {
        const err = read.error;
        // statusd is the last thing a container starts, so a starting session has none yet.
        if (session.status === 'running') {
          console.warn('fleet: status check failed', { id: session.id, message: firstLine(err) });
          noteUnanswered(session, read.at);
        } else noteUnreached(session, firstLine(err));
        return;
      }
      statusFailingSince.delete(session.id);
      // A session stopped or gone while it was read is not brought back by its last answer.
      if (session.status !== 'starting' && session.status !== 'running') return;
      const wasStarting = session.status === 'starting';
      const wasAsking = session.state === 'needs-you';
      const killsBefore = session.memory?.run === session.startedAt ? session.memory?.kills ?? 0 : 0;
      update(session, statusUpdate(session, status, nowIso(), { repos: await reportableRepos(session, status), memoryWords: memoryWordsOf(session) }));
      if (session.memory?.kind === 'killed' && session.memory.kills > killsBefore) {
        console.warn('fleet: a process in the session was killed for memory', {
          id: session.id, kills: session.memory.kills, usedBytes: session.memory.usedBytes, limitBytes: session.memory.limitBytes, state: session.state,
        });
      }
      settleQuestion(session);
      // A message left in the box: sent or cleared in the TUI tab once the box is empty again.
      if (session.leftInBox && status.boxText === false) {
        update(session, { leftInBox: null });
        console.log('fleet: the agent\'s box is empty again, the message left in it sent or cleared', { id: session.id });
      }
      // Once each time it starts to ask: a session still asking on the next read is not told about again.
      if (!wasAsking && session.state === 'needs-you' && pings) await safely('assignee message', () => pings.needsYou(session));
      if (wasStarting) console.log('fleet: session running', { id: session.id, branch: session.branch, seconds: secondsSince(session.startedAt) });
      // A shared session made from a private one holds the conversation from here on (shareReturned).
      if (session.sharedFrom && !session.sharedRan) update(session, { sharedRan: true });
      // It was to reopen the private session's conversation (RESUME_SESSION): another one at the first conversation it
      // reports means its start did not find it and ran its fallback prompt. Compared once, at that first report: a
      // /clear or a Resume since starts another conversation on purpose.
      if (session.sharedFrom && session.resumeClaude && session.claudeSession && !session.sharedResumeChecked) {
        const missed = session.claudeSession !== session.resumeClaude;
        update(session, { sharedResumeChecked: true, ...(missed ? { sharedResumeMissed: true } : {}) });
        if (missed) console.warn('fleet: shared session did not reopen the private session\'s conversation', { id: session.id, from: session.sharedFrom, expected: session.resumeClaude, running: session.claudeSession });
      }
      await deliverHeld(session);
      await announcePull(session);
    } finally {
      readingStatus.delete(session.id);
      if (readAgain.delete(session.id) && session.status === 'running') {
        readStatus(session).catch((err) => console.error('fleet: session check failed', { id: session.id, message: firstLine(err) }));
      }
    }
  }

  // A shared session's pull request is posted to Slack once it passes; a My Woodshed session's is only watched, its
  // owner's work being their own, so its session hears each verdict and broken suite until it passes, with or without
  // Slack. A GitHub that cannot be read is tried again on the next tick. Each pull request a session reports is tracked
  // once, so a session that closes its pull request and opens another from a new branch gets the new one too.
  async function announcePull(session) {
    if (!session.prUrl || session.announcedPrUrl === session.prUrl) return;
    const project = projectFor(config, session);
    const watch = Boolean(session.owner);
    // A review-only session reads someone's pull request: it is never told to fix and push it.
    if (watch && session.reviewOnly) return;
    // An older image's statusd would type into the shell of an agent that exited: nothing is typed into it unasked.
    if (watch && !session.agentOnlySend) {
      if (!session.watchSkippedSaid) {
        console.log('fleet: pull request not watched, the session\'s image types into its pane unchecked', { id: session.id });
        update(session, { watchSkippedSaid: true });
      }
      return;
    }
    // Its pull request is read on its project's repo by number: one on another repo is not that one.
    if (watch && !onProjectRepo(session.prUrl, project)) {
      console.log('fleet: pull request on another repo than the session\'s project, not watched', { id: session.id, project: project.name });
      update(session, { announcedPrUrl: session.prUrl });
      return;
    }
    if (!watch && (!announcer.available || !announcer.postsFor(project))) return;
    const tracked = await safely('pull request read for Slack', async () => (await announcer.track(session, project, { watch })) !== 'later');
    if (tracked) update(session, { announcedPrUrl: session.prUrl });
  }

  /**
   * A start step, for the session page's checklist: one its entrypoint reported, or `pullStarted` from ECS. Only the
   * first of each counts, and only while the session starts.
   * @param {object} session
   * @param {string} step  one of START_STEPS, checked by the session API, or `pullStarted`
   * @param {string} [at]  when it happened, if not now: ECS's time, which the tick reads up to 10 s late
   */
  function startStep(session, step, at = nowIso()) {
    if (session.status !== 'starting' || session.startSteps?.[step]) return;
    update(session, { startSteps: { ...session.startSteps, [step]: at } });
    console.log('fleet: start step', { id: session.id, step, seconds: Math.round((Date.parse(at) - Date.parse(session.startedAt)) / 1000) });
  }

  /**
   * A start whose agent opened a while ago, and which the console has still not reached: its launcher has not answered
   * with the session's address (`address: false`, `launching` while its start call is still out), or statusd does not
   * answer there (`message`, the read's error). The page shows it as Connecting to the session and its clock, and a
   * person sees nothing else, so it is logged once each start.
   * @param {object} session
   * @param {string|null} [message]
   */
  function noteUnreached(session, message = null) {
    const opened = session.startSteps?.claude;
    if (session.status !== 'starting' || !opened || now() - Date.parse(opened) < UNREACHED_AFTER_MS) return;
    if (unreachedStarts.get(session.id) === session.startedAt) return;
    unreachedStarts.set(session.id, session.startedAt);
    console.warn('fleet: the agent is open but the console has not reached the session', {
      id: session.id, seconds: secondsSince(opened), address: Boolean(session.endpoint), launching: launchesInFlight.has(session.id), message,
    });
  }

  // Every couple of seconds, a starting session's statusd alone, so its page turns to the terminal as soon as claude
  // opens rather than on the next tick. Whether the task is alive is left to the tick: that is an aws call.
  async function checkStarting() {
    if (checkingStarts) return;
    checkingStarts = true;
    try {
      for (const session of state.sessions) if (session.status === 'starting' && !session.endpoint) noteUnreached(session);
      const starting = state.sessions.filter((s) => s.status === 'starting' && s.endpoint);
      await Promise.all(starting.map(async (session) => {
        try {
          await readStatus(session, STARTING_STATUS_TIMEOUT_MS);
        } catch (err) {
          console.error('fleet: session check failed', { id: session.id, message: firstLine(err) });
        }
      }));
    } finally {
      checkingStarts = false;
    }
  }

  /**
   * Every tick's statusd reads at once, a few at a time, each applied in its session's turn: one after another, a
   * session that did not answer held every session after it for its whole timeout, and the last of many was read
   * seconds after the first.
   * @returns {Map<string, Promise<{at: number, status?: object, error?: Error}>>}
   */
  function readAhead(sessions) {
    // One being read already is left out: its turn finds it being read, as before.
    const queue = sessions.filter((s) => (s.status === 'running' || s.status === 'starting') && s.ref && s.endpoint && !readingStatus.has(s.id));
    // Each session's promise exists before its read starts, so its turn waits on that read and never asks again.
    const slots = queue.map((session) => {
      let resolve;
      const read = new Promise((r) => { resolve = r; });
      return { session, read, resolve };
    });
    let next = 0;
    const lane = async () => {
      while (next < slots.length) {
        const { session, resolve } = slots[next++];
        resolve(await askStatus(session));
      }
    };
    for (let i = 0; i < Math.min(STATUS_READS_AT_ONCE, slots.length); i += 1) void lane();
    return new Map(slots.map(({ session, read }) => [session.id, read]));
  }

  /**
   * A session the console just sent something to: read in a moment, and often for a while after (checkLive).
   * @param {object|string} sessionOrId
   */
  function soon(sessionOrId) {
    const session = typeof sessionOrId === 'string' ? find(sessionOrId) : sessionOrId;
    if (!session || session.status !== 'running') return;
    liveUntil.set(session.id, now() + LIVE_AFTER_SEND_MS);
    later(() => {
      if (session.status !== 'running') return;
      readStatus(session, STATUS_TIMEOUT_MS, null, { again: true }).catch((err) => console.error('fleet: session check failed', { id: session.id, message: firstLine(err) }));
    }, FIRST_LIVE_READ_MS);
  }

  // Every couple of seconds, the running sessions likely to change soon: those working, which turn to done or to
  // needing someone, and those just sent something, which turn to working. The rest wait for the tick.
  // Starts the reads and returns without waiting for them: the loop that calls it waits for what it returns before its
  // next pass, so one session slow to answer would hold up every other session's next read. A session still being read
  // is skipped (readStatus), so it delays only its own.
  function checkLive() {
    for (const [id, until] of liveUntil) if (until <= now()) liveUntil.delete(id);
    for (const map of [statusAskedAt, announcing]) {
      for (const id of map.keys()) {
        const session = find(id);
        if (!session || !ACTIVE_STATUSES.has(session.status)) map.delete(id);
      }
    }
    // A session that tells of its own changes is read for them only every ANNOUNCING_WORKING_READ_MS while it works, for
    // the changes no hook tells of; one just sent something, or holding a message back for it, every pass, since only a
    // read sends what is held.
    const workingDue = (s) => !announcing.has(s.id) || now() - (statusAskedAt.get(s.id) ?? -Infinity) >= ANNOUNCING_WORKING_READ_MS;
    const live = state.sessions.filter((s) => s.status === 'running' && s.endpoint
      && ((s.state === 'working' && workingDue(s)) || liveUntil.has(s.id) || s.pendingMessages?.length));
    for (const session of live) {
      readStatus(session).catch((err) => console.error('fleet: session check failed', { id: session.id, message: firstLine(err) }));
    }
  }

  /**
   * The session says its agent's state changed (POST /state-changed, session/stateAnnounce.mjs): read it now, as the
   * live check would, at most every ANNOUNCED_READ_EVERY_MS. What the card shows is still what the console reads.
   * @param {object} session  the session whose token made the call
   */
  function stateChanged(session) {
    if (session.status !== 'running' || !session.endpoint) return;
    if (!announcing.has(session.id)) console.log('fleet: session tells of its own state changes', { id: session.id });
    const last = announcing.get(session.id) ?? -Infinity;
    if (now() - last < ANNOUNCED_READ_EVERY_MS) {
      if (announcedReadDue.has(session.id)) return;
      announcedReadDue.add(session.id);
      later(() => {
        announcedReadDue.delete(session.id);
        stateChanged(session);
      }, ANNOUNCED_READ_EVERY_MS - (now() - last));
      return;
    }
    announcing.set(session.id, now());
    readStatus(session, STATUS_TIMEOUT_MS, null, { again: true }).catch((err) => console.error('fleet: session check failed', { id: session.id, message: firstLine(err) }));
  }

  // While a start waits for room (waitsForRetry), its launcher may say how the wait is going, as steps: an embedding
  // whose sessions wait for a machine being set up shows that setup on the session page. Read with the starting check,
  // and saved only when it changed.
  async function checkWaiting() {
    if (checkingWaits) return;
    checkingWaits = true;
    try {
      await Promise.all(state.sessions.map(readProgress));
    } finally {
      checkingWaits = false;
    }
  }

  async function readProgress(session) {
    if (!(session.status === 'queued' && waitsForRetry(session, now()))) {
      progressErrors.delete(session.id);
      if (session.waitProgress) update(session, { waitProgress: null });
      return;
    }
    if (!launcher.progress) return;
    let progress;
    try {
      progress = waitProgressFrom(await withinTime(launcher.progress(session.id), STATUS_TIMEOUT_MS));
    } catch (err) {
      const message = firstLine(err);
      if (progressErrors.get(session.id) !== message) console.warn('fleet: wait progress not read', { id: session.id, message });
      progressErrors.set(session.id, message);
      return;
    }
    progressErrors.delete(session.id);
    // Started, or stopped, while the launcher answered.
    if (!(session.status === 'queued' && waitsForRetry(session, now()))) return;
    if (JSON.stringify(progress) === JSON.stringify(session.waitProgress ?? null)) return;
    update(session, { waitProgress: progress });
    const steps = progress?.steps ?? [];
    console.log('fleet: wait progress', {
      id: session.id, steps: steps.length, done: steps.filter((s) => s.state === 'done').length, failed: steps.some((s) => s.state === 'failed'),
    });
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const taskStates = await taskStatesFor(state.sessions);
      const ahead = readAhead(state.sessions);
      for (const session of [...state.sessions]) {
        try {
          if (session.status === 'stopping' && !stopsInFlight.has(session.id)) await finishInterruptedStop(session);
          if (session.status !== 'starting' && session.status !== 'running') continue;
          await refresh(session, taskStates, ahead.get(session.id));
          // An orchestrator its working hours hold never pauses nor stops by itself; a start that hangs still fails.
          const reason = heldForHours(session)
            ? stopReason({ ...session, status: session.status === 'running' ? 'held' : session.status }, now(), limitsOf(session))
            : stopReason(session, now(), limitsOf(session));
          if (reason) await stop(session, reason);
        } catch (err) {
          console.error('fleet: session check failed', { id: session.id, message: firstLine(err) });
        }
      }
      await startQueued();
      // Before retention, which can take an ended QA run off the list at once.
      for (const session of [...state.sessions]) await safely('QA run ended without a report', () => qaEndedUnreported(session));
      for (const session of [...state.sessions]) await safely('review ended without a report', () => reviewEndedUnreported(session));
      for (const session of [...state.sessions]) await safely('workflow run ended without a report', () => workflowEndedUnreported(session));
      for (const session of [...state.sessions]) await safely('retention check', () => retain(session));
      await safely('ended pull request runs', () => pruneEndedRuns());
      for (const session of [...state.sessions]) await safely('tainted session removal', () => removeTainted(session));
      for (const session of [...state.sessions]) await safely('taint notice', () => tellTainted(session));
      await safely('tainted homes', () => retryTaintedHomes());
      for (const session of [...state.sessions]) await safely('shared session that never ran', () => shareReturned(session));
      await safely('launcher forgets', () => retryForgets());
      await sweepDatabases();
      await announcer.check();
    } finally {
      ticking = false;
    }
  }

  // A session that ended without being kept (a failed first start, a private one, one cleaned up, one removed
  // from the list) is left out of this set, so its databases go on the next tick.
  async function sweepDatabases() {
    if (!databases?.available) return;
    try {
      await databases.sweep(keptIds(state.sessions));
    } catch (err) {
      console.error('fleet: database sweep failed', { message: firstLine(err) });
    }
  }

  // When a kept session goes, by the Console settings page's numbers as they are now: after its pull request merged
  // or closed, after it stopped with its pull request still open, or after it stopped with none.
  function keepRule(session) {
    const r = retention();
    if (session.prClosedAt) {
      return { from: Date.parse(session.prClosedAt), ms: r.afterCloseMs, why: `its pull request ${session.prMerged ? 'merged' : 'closed'} ${spanText(r.afterCloseMs)} ago` };
    }
    if (pullNumber(session.prUrl)) return { from: Date.parse(session.stoppedAt), ms: r.openPrMs, why: `stopped ${spanText(r.openPrMs)} ago with its pull request still open` };
    return { from: Date.parse(session.stoppedAt), ms: r.withoutPrMs, why: `stopped ${spanText(r.withoutPrMs)} ago with no pull request` };
  }

  async function retain(session) {
    endedRunHome(session);
    if (session.homeDeletePending) await deleteHome(session);
    if (isGone(session)) return dropIfDue(session);
    if (session.owner) return retainPrivate(session);
    if (!session.kept || ACTIVE_STATUSES.has(session.status)) return;
    await readPullState(session);
    const rule = keepRule(session);
    if (!Number.isFinite(rule.from)) return;
    const deletesAt = new Date(rule.from + rule.ms).toISOString();
    if (session.deletesAt !== deletesAt) update(session, { deletesAt });
    if (now() >= Date.parse(deletesAt)) await cleanUp(session, rule.why);
  }

  // A private session a person stopped goes by the same Retention numbers as a shared one, with the home it kept for its
  // Resume: each holds up to a whole ~/.claude (MAX_HOME_BYTES), and one person's hundreds of stopped sessions, kept
  // until they pressed Remove, filled an installation's disk. One that paused by itself (idle, its lifetime, a failed
  // start) has no `stoppedBy` and stays: its person has not said they are done with it. A tainted one goes sooner, by its
  // own number (removeTainted), and one being made shared is left to that. An orchestrator is kept for good: its
  // schedule stops it with its owner's name at the end of each stretch of hours (orchestrator.mjs). One made shared is
  // kept until its shared session has run: until then the conversation may come back to it (shareReturned).
  async function retainPrivate(session) {
    if (!session.stoppedBy || session.orchestrator || session.taintedAt || ACTIVE_STATUSES.has(session.status) || session.status === 'stopping' || sharesInFlight.has(session.id)) return;
    const shared = session.sharedAs ? find(session.sharedAs) : null;
    if (shared && !shared.sharedRan) return;
    // Its pull request is read only on its own project's repo: one it opened elsewhere counts as still open.
    if (onProjectRepo(session.prUrl, projectFor(config, session))) await readPullState(session);
    // One that paused first and was stopped later counts from the person's stop, not the pause; and one resumed after
    // its pull request merged counts that merge's days from its last stop, not from the merge.
    const stoppedAt = session.stoppedByAt ?? session.stoppedAt;
    const prClosedAt = session.prClosedAt && Date.parse(stoppedAt) > Date.parse(session.prClosedAt) ? stoppedAt : session.prClosedAt;
    const rule = keepRule({ ...session, stoppedAt, prClosedAt });
    if (!Number.isFinite(rule.from)) return;
    const deletesAt = new Date(rule.from + rule.ms).toISOString();
    if (session.deletesAt !== deletesAt) update(session, { deletesAt });
    if (now() < Date.parse(deletesAt)) return;
    console.log('fleet: stopped private session removed', { id: session.id, owner: session.owner, why: rule.why });
    await removePrivateSession({ owner: session.owner, id: session.id });
  }

  async function readPullState(session) {
    const number = pullNumber(session.prUrl);
    if (number && !session.prClosedAt && now() - (prCheckedAt.get(session.id) ?? -Infinity) >= PR_STATE_CHECK_MS) {
      prCheckedAt.set(session.id, now());
      const pull = await githubOf(projectFor(config, session)).pull(number);
      if (pull.state === 'closed') {
        update(session, { prClosedAt: new Date(Date.parse(pull.closed_at) || now()).toISOString(), prMerged: Boolean(pull.merged_at) });
        console.log('fleet: a kept session\'s pull request closed', { id: session.id, number, merged: session.prMerged });
      }
    }
  }

  /**
   * A webhook said these pull requests changed: a waiting one is read at the next check, and a kept session's is
   * read for its retention at the next tick.
   * @param {number[]} numbers
   * @param {string|null} [projectName]  the project whose repo they are on: the default one when none is named
   * @returns {number[]}  the numbers either of them cares about
   */
  function pullsChanged(numbers, projectName = null) {
    const project = projectOfEvent(projectName);
    if (!project) return [];
    const marked = new Set(announcer.stale(numbers, project.default ? null : project.name));
    for (const session of state.sessions) {
      const number = pullNumber(session.prUrl);
      if (!number || !numbers.includes(number) || !onProject(session, project) || session.prClosedAt || !prCheckedAt.has(session.id)) continue;
      prCheckedAt.delete(session.id);
      marked.add(number);
    }
    for (const number of numbers) {
      if (pullRunsCheckedAt.delete(`${project.name}#${number}`)) marked.add(number);
    }
    return [...marked];
  }

  // Its databases go on the sweep after this; the branch stays on GitHub. A home that cannot be deleted now is
  // tried again on a later tick.
  async function cleanUp(session, why) {
    update(session, { kept: false, cleanedAt: nowIso(), deletesAt: null, homeDeletePending: Boolean(homes), conversationSavedAt: null });
    queueForget(session, why);
    prCheckedAt.delete(session.id);
    console.log('fleet: kept session cleaned up', { id: session.id, why });
    // A question's pictures from Slack (asks.mjs) were kept for its Resume.
    await dropAttachments(session);
    await deleteHome(session);
    await attemptForget(session.id);
  }

  async function deleteHome(session) {
    if (!homes) return update(session, { homeDeletePending: false });
    if (now() - (homeDeleteTriedAt.get(session.id) ?? -Infinity) < HOME_DELETE_RETRY_MS) return;
    homeDeleteTriedAt.set(session.id, now());
    try {
      await homes.remove(sharedHomeName(session.id));
    } catch (err) {
      console.warn('fleet: Claude home not deleted yet, tried again later', { id: session.id, message: firstLine(err) });
      return;
    }
    homeDeleteTriedAt.delete(session.id);
    update(session, { homeDeletePending: false });
  }

  // A shared session that ended keeping nothing: deleted, or one that never ran. Only its card is left.
  function isGone(session) {
    return !session.owner && !session.kept && !ACTIVE_STATUSES.has(session.status) && session.status !== 'stopping';
  }

  // Off the list once it has shown as Deleted for the Console settings page's number of days. A question waits until
  // its thread has been told it went unanswered, and a Claude home still being deleted until it is gone, since
  // nothing retries it once the session is off the list.
  // An ended review stays while the approval it holds for QA waits on its record (heldApproval), then as long as a
  // kept review lasted: its record is what tells reviewOnTag that its commit was reviewed.
  function dropIfDue(session) {
    if (session.homeDeletePending || (isAsk(session) && !session.noticedAt) || session.review?.held) return;
    const from = Date.parse(session.cleanedAt ?? session.stoppedAt ?? session.createdAt);
    const removeMs = retention().removeAfterDeleteMs ?? DEFAULT_RETENTION.removeAfterDeleteMs;
    const listed = isReview(session) ? removeMs + (retention().withoutPrMs ?? DEFAULT_RETENTION.withoutPrMs) : removeMs;
    // A QA run's recordings are watched as its session (qaRecordings.mjs): it stays listed as long as they are kept.
    const watched = isQa(session) && session.qa?.videos?.length ? Math.max(listed, QA_RECORDING_DAYS * 86_400_000) : listed;
    // A workflow's run keeps its report on its record alone, where the workflow polls for it (workflowRuns.mjs): a day
    // at least, so a delete timer of 0 days does not remove it before the next poll.
    const ms = isWorkflow(session) ? Math.max(watched, 86_400_000) : watched;
    if (!Number.isFinite(from) || now() < from + ms) return;
    dropRecord(session, `deleted ${spanText(ms)} ago`);
  }

  // A review's or QA run's record is what the next run on its pull request reads: whether a commit was reviewed or
  // tested, the comment it writes over, the approval held for QA, the review's last posted verdict (approvalDismissed)
  // and the recordings a QA comment links. Each read takes the latest record that has it, and none is read once the pull request
  // merged or closed. Every run of every commit stayed listed until the delete timer (dropIfDue), weeks later, which
  // piled up hundreds of cards: the ones nothing reads go off the list as soon as they have ended.
  async function pruneEndedRuns() {
    const byPull = new Map();
    for (const session of state.sessions) {
      if (session.owner || !Number.isInteger(session.number) || !(isQa(session) || isReview(session))) continue;
      const key = `${projectFor(config, session).name}#${session.number}`;
      byPull.set(key, [...(byPull.get(key) ?? []), session]);
    }
    // A pull request whose runs all went off the list is not read again.
    for (const key of pullRunsCheckedAt.keys()) if (!byPull.has(key)) pullRunsCheckedAt.delete(key);
    for (const [key, runs] of byPull) {
      // Not yet settled: still going, or its end not yet told (qaEndedUnreported, reviewEndedUnreported), or a Claude
      // home still being deleted, which nothing retries once the record is gone.
      const settled = (s) => !ACTIVE_STATUSES.has(s.status) && s.status !== 'stopping' && !s.homeDeletePending
        && (isQa(s) ? Boolean(s.qa.conclusion || s.qa.endChecked) : Boolean(s.review.reported || s.review.endChecked));
      const watched = (s) => isQa(s) && s.qa.videos?.length && now() < Date.parse(s.stoppedAt ?? s.createdAt) + QA_RECORDING_DAYS * 86_400_000;
      const ended = runs.filter(settled);
      if (!ended.length) continue;
      const latest = (kind, has = () => true) => runs.filter((s) => (kind === 'qa' ? isQa(s) : isReview(s)) && has(s)).at(-1);
      // Each run writes over the QA comment, so only the last run's recordings are linked from it. A run that could
      // not edit it posted a comment of its own, which leaves the old one linking its run's recordings: the last
      // settled run of each comment is kept while its recordings are.
      const linked = latest('qa', settled);
      const comments = new Map();
      for (const s of runs) if (isQa(s) && settled(s) && s.qa.commentId) comments.set(s.qa.commentId, s);
      const linking = new Set([linked, ...comments.values()].filter((s) => s && watched(s)));
      if (ended.length === runs.length && await pullClosed(key, runs[0])) {
        for (const s of ended) if (!linking.has(s)) dropRecord(s, 'its pull request merged or closed');
        continue;
      }
      // The last settled run of each kind too, while a later one still runs: its result is the pull request's until then.
      const read = new Set([
        latest('qa'), linked, latest('qa', (s) => s.qa.commentId),
        latest('review', settled),
        latest('review'), latest('review', (s) => s.review.commentId),
        latest('review', (s) => s.review.conclusion && s.review.posted),
        ...runs.filter((s) => isReview(s) && s.review.held), ...linking,
      ]);
      for (const s of ended) if (!read.has(s)) dropRecord(s, 'a later run on its pull request replaced it');
    }
  }

  // Read at most every PR_STATE_CHECK_MS for each pull request with ended runs, and at the next tick after a webhook
  // said it changed (pullsChanged).
  async function pullClosed(key, session) {
    if (now() - (pullRunsCheckedAt.get(key) ?? -Infinity) < PR_STATE_CHECK_MS) return false;
    pullRunsCheckedAt.set(key, now());
    const pull = await safely('pull request of ended runs', () => githubOf(projectFor(config, session)).pull(session.number));
    return pull?.state === 'closed';
  }

  function dropRecord(session, why) {
    // The Analytics page still counts it (analytics.mjs).
    keepUsage(state, [usageRecord(session, projectFor(config, session))], now());
    state.sessions = state.sessions.filter((s) => s !== session);
    prCheckedAt.delete(session.id);
    store.save();
    console.log('fleet: deleted session taken off the list', { id: session.id, why });
  }

  /**
   * Remove, on a shared session already deleted: its card goes from the list for everyone. Its branch and pull
   * request stay on GitHub.
   * @param {object} session
   * @param {string} by
   */
  function removeShared(session, by) {
    if (session.owner) throw shown('a My Woodshed session is removed from My Woodshed');
    if (!isGone(session)) throw shown('only a session whose conversation and databases are deleted can be removed: delete it first');
    if (session.homeDeletePending) throw shown('its saved conversation is still being deleted: try again in a minute');
    dropRecord(session, `removed from the console by @${by}`);
  }

  /**
   * A session stuck starting or stopping, from the Console settings page: its task is stopped and it is marked
   * stopped, keeping what it has, without the checkpoint a stop would wait on.
   * @param {object} session
   * @param {string} by
   */
  async function forceStop(session, by) {
    if (session.status !== 'starting' && session.status !== 'stopping') throw shown('only a session stuck starting or stopping is stopped from here');
    console.log('fleet: stuck session stopped', { id: session.id, status: session.status, by });
    await launcher.stop(session.ref ?? launcher.refFor(session.id));
    stopsInFlight.delete(session.id);
    update(session, {
      status: 'stopped', stoppedAt: nowIso(), endpoint: null, stopReason: session.stopReason ?? `stuck ${session.status}, stopped by @${by}`,
      ...(session.startedAt && !session.owner ? keptFields(session) : {}),
    });
    return session;
  }

  /**
   * Resume on a stopped shared session: the same session runs again, with its page, branch and databases, and
   * claude reopens its conversation from the Claude home it saved. `text`, when given, is typed in once claude is
   * open. Without a saved conversation claude starts on the session's own prompt, as a new session would.
   * @param {object} session
   * @param {{text?: string, by: string, why: string}} args
   */
  async function resumeShared(session, { text = '', by, why }) {
    if (session.owner) throw shown('a My Woodshed session is resumed from My Woodshed');
    if (ACTIVE_STATUSES.has(session.status)) throw shown('that session is still running');
    if (isWorkflow(session)) throw shown('a workflow\'s run is not resumed: its workflow starts a new one');
    if (!session.kept) throw shown(`its conversation and databases are deleted: comment /woodshed on ${session.kind === 'pr' ? 'PR ' : ''}#${session.number} to start a new session on its branch`);
    const message = String(text ?? '').trim();
    update(session, {
      status: 'queued', state: null, startedAt: null, stoppedAt: null, stopReason: null, stoppedBy: null, error: null, ref: null, endpoint: null,
      startSteps: null, token: newSessionToken(), terminalToken: newSessionToken(), resumeClaude: session.claudeSession ?? null,
      pendingMessages: message ? [...session.pendingMessages, message] : session.pendingMessages,
      lastActiveAt: null, checkedAt: null, app: null, appServers: null, appName: null, apps: null,
      prClosedAt: null, prMerged: null, deletesAt: null, resumedAt: nowIso(), resumedBy: by,
      // Whoever resumed it has it now: its workflow no longer waits for it, or replaces it (workflowRuns.mjs). The
      // console's own resume (review feedback, a conflict) is the same run going on.
      ...(session.workflowIssue && by !== 'woodshed' ? { workflowIssue: { ...session.workflowIssue, over: true } } : {}),
    });
    prCheckedAt.delete(session.id);
    console.log('fleet: resuming a shared session', { id: session.id, by, why, claudeSession: Boolean(session.resumeClaude), message: Boolean(message) });
    await startQueued();
    return session;
  }

  /**
   * Delete now, on a shared session (a running one is stopped first): its conversation and databases go at once, rather than days after
   * its pull request closed.
   * @param {object} session
   * @param {string} by
   */
  async function deleteShared(session, by) {
    if (session.owner) throw shown('a My Woodshed session keeps nothing of its own to delete');
    const wasActive = ACTIVE_STATUSES.has(session.status);
    await stopForRemoval(session, `deleted from the console by @${by}`);
    // A session stopped before it ran kept nothing, so there is nothing left to clean up.
    if (!session.kept && wasActive) return session;
    if (!session.kept) throw shown('its conversation and databases are already deleted');
    await cleanUp(session, `deleted from the console by @${by}`);
    return session;
  }

  // The announcer says a pull request stopped waiting. Once one is in Slack and none of the session's others is
  // still waiting, its work is done: it stops, keeping what it has, and shows as finished. Only a post stops it: a
  // pull request that closed or gave up may be about to be replaced by one statusd has not reported yet.
  async function prDropped(item, why) {
    const session = find(item.sessionId);
    if (!session || why !== 'posted') return;
    // Where the post is stays with it, so its thread is found again after the project's channel changes.
    update(session, { slackPostedAt: nowIso(), ...(item.post ? { slackPost: item.post } : {}) });
    if (announcer.waitingSessions().has(session.id)) {
      console.log('fleet: session kept, another pull request is still waiting', { id: session.id, number: item.number });
      return;
    }
    if (session.status === 'queued' || session.status === 'starting' || session.status === 'running') await stop(session, 'posted to Slack');
  }

  // The announcer gave up on a pull request: its assignee hears it, besides the GitHub comment the announcer leaves.
  async function prGaveUp(item, pull) {
    const session = find(item.sessionId);
    if (session && pings) await safely('assignee message', () => pings.gaveUp(session, pull));
  }

  // Whether the watched pull request's owner asked for it to be posted to Slack as them, which the console does itself with
  // their own token (prAnnouncer.mjs, postForOwner): to the channel the console's bot posts this project's pull requests to
  // (the project's own, else the console's). Null when they did not, when their Slack sign-in is not working, or when there
  // is no channel or it is not the one they agreed to.
  function prOwnerPost(item) {
    const session = find(item.sessionId);
    const owner = session?.owner;
    const own = owner && ownerSlackToken && userSettings?.slackPost?.(owner, { places: true });
    if (!own?.on || !own.connected || own.expired) return null;
    // A watch keeps null for the default project, which has a channel of its own to resolve.
    const project = item.project ?? defaultProject(config).name;
    const channel = slack?.channelFor?.(project)?.channel;
    // Only where the owner agreed to when they turned it On: a channel changed since (a project's own one removed, so the
    // wider console one applies) is not posted to unasked. Turning it Off and On again agrees to what is there now.
    if (!channel || own.places?.[project] !== channel) {
      if (channel) console.log('fleet: Slack post skipped, the channel is not the one the owner agreed to', { project, owner });
      return null;
    }
    return { token: () => ownerSlackToken(owner), channel };
  }

  // The assignee is tagged in the thread of the pull request's post, by the rules of their messages.
  function prMention(item) {
    const session = find(item.sessionId);
    return session && pings ? pings.mentionFor(session) : null;
  }

  // Whether a watched pull request's session (a My Woodshed one) can still hear about it: only while it runs, since
  // nothing but its owner resumes it. A stopping one cannot: a message held for it would be typed in at a later Resume.
  const ownListening = (session) => Boolean(session && ACTIVE_STATUSES.has(session.status) && session.status !== 'stopping');
  // It listens only for the pull request it reports now, on the item's repo: while it reports another or none (or
  // statusd's lookup failed), the watch waits for it to be back.
  function prListening(item) {
    const session = find(item.sessionId);
    if (!ownListening(session)) return 'ended';
    const project = item.project ? projectNamed(config, item.project) : defaultProject(config);
    // Its project left the console, or its repo is another now (a default project replaced): its pull request is no
    // longer that project's.
    if (!project || (item.repo && item.repo.toLowerCase() !== String(project.repo ?? '').toLowerCase())) return 'ended';
    const current = session.reportedPrUrl === undefined ? session.prUrl : session.reportedPrUrl;
    return pullNumber(current) === item.number && onProjectRepo(current, project) ? 'yes' : 'elsewhere';
  }

  // Whether a pull request's repo, kept when it was tracked, is still its project's: a project that left the console, or a
  // default project replaced by another repo, makes a pull request of the same number another one.
  function prSameRepo(item) {
    const project = item.project ? projectNamed(config, item.project) : defaultProject(config);
    return Boolean(project && item.repo && item.repo.toLowerCase() === String(project.repo ?? '').toLowerCase());
  }

  // Whether a posted pull request's shared session can still be told of a conflict: it runs, or is kept to resume.
  function prResumable(item) {
    const session = find(item.sessionId);
    return Boolean(session && !session.owner && (ACTIVE_STATUSES.has(session.status) || session.kept));
  }

  // Whether a pull request URL is the item's pull request, on its project's repo.
  function samePull(prUrl, item) {
    const project = item.project ? projectNamed(config, item.project) : defaultProject(config);
    return pullNumber(prUrl) === item.number && onProjectRepo(prUrl, project);
  }

  // Whether a pull request URL is on a project's repo.
  function onProjectRepo(prUrl, project) {
    const repo = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+$/i.exec(prUrl ?? '')?.[1];
    return Boolean(repo && project?.repo && repo.toLowerCase() === project.repo.toLowerCase());
  }

  // A review asking for changes, an approval's notes, a suite that failed or was skipped, or a conflict with the base
  // branch: typed into the session, or resumed with it (a shared one: a stopped My Woodshed session is not). True when
  // the session was told. `why` is what a resume is logged with.
  async function prFeedback(item, text, { stillWanted = async () => true, sha = null, untilMs = () => Infinity, why = 'review feedback' } = {}) {
    const session = find(item.sessionId);
    if (!session) return false;
    // A My Woodshed session is typed into now or told again at the next check, never held: a held message would be
    // typed in at a later Resume, after its watch ended.
    if (session.owner) {
      if (!ownListening(session)) {
        console.log('fleet: review feedback dropped, the My Woodshed session is not running', { id: session.id, number: item.number });
        return false;
      }
      if (!canType(session)) return 'later';
      try {
        // claude may have closed since the last status read, and the pane would then be a shell that runs the text:
        // its state is read again just before.
        const fresh = await statusd(session, 'GET', '/status');
        // The session may have started stopping, or the watch ended or been renewed, while statusd answered.
        if (!ownListening(session) || !(await stillWanted()) || !ownListening(session)) return 'later';
        if (!fresh?.state || fresh.state === 'not-running' || fresh.state === 'starting' || fresh.agentOnlySend !== true) return 'later';
        // And it must still be on this pull request.
        if ('prUrl' in fresh && !samePull(fresh.prUrl, item)) return 'later';
        // statusd checks the pane once more as it types (`agentOnly`, a 409 otherwise; an older statusd ignores it).
        // With the pull request it is about, which statusd checks afresh on the branch checked out, just before typing.
        const project = item.project ? projectNamed(config, item.project) : defaultProject(config);
        // statusd reads GitHub before typing: it may take a while, and types only within withinMs of getting it, while
        // the console still waits, so a reply the console gave up on never types a text it then sends again.
        // Never past the watch's own end: what is left of its wait, if that is shorter.
        const withinMs = Math.floor(Math.min(GUARDED_SEND_WITHIN_MS, untilMs()));
        if (withinMs < 1000) return 'later';
        await statusd(session, 'POST', '/send', {
          // notAfter as well: withinMs counts from statusd getting it, and time in transit must count too.
          body: { text, agentOnly: true, prUrl: `https://github.com/${project.repo}/pull/${item.number}`, ...(sha ? { headSha: sha } : {}), withinMs, notAfter: now() + withinMs },
          timeoutMs: withinMs + 10_000,
        });
      } catch (err) {
        // Once until it is typed in: it is tried every minute while the session refuses it.
        if (!untypedSaid.has(session.id)) console.warn('fleet: review feedback not typed in yet', { id: session.id, number: item.number, message: firstLine(err) });
        untypedSaid.add(session.id);
        return 'later';
      }
      untypedSaid.delete(session.id);
      console.log('fleet: review feedback typed in', { id: session.id, number: item.number, outcome: 'sent', owner: true });
      return true;
    }
    if (ACTIVE_STATUSES.has(session.status)) {
      const outcome = await send(session, text);
      console.log('fleet: review feedback typed in', { id: session.id, number: item.number, outcome });
      return true;
    }
    if (!session.kept) {
      console.log('fleet: review feedback dropped, the session is deleted', { id: session.id, number: item.number });
      return false;
    }
    await resumeShared(session, { text, by: 'woodshed', why });
    return true;
  }

  // Only for what is best effort: a reaction or a comment that fails must not undo a session.
  async function safely(what, fn) {
    try {
      return await fn();
    } catch (err) {
      console.warn(`fleet: ${what} failed`, { message: firstLine(err) });
      return null;
    }
  }

  /**
   * A shared session's assignee: the member who has it. Anyone who can be assigned may take an unassigned one, hand one
   * over to another, or unassign it, so work does not wait on someone who is away.
   * @param {{id: string, by: string, to: string|null}} args  `to` is the handle of someone who can be assigned, or null to unassign
   */
  function assign({ id, by, to }) {
    const session = find(id);
    if (!session || session.owner) throw shown('no shared session with that id');
    if (session.kind === 'ask') throw shown('a question from Slack has nobody to assign');
    if (isQa(session) || isReview(session)) throw shown('a review or QA run has nobody to assign: it runs by itself and ends');
    if (isWorkflow(session)) throw shown('a workflow\'s run has nobody to assign: it runs by itself and ends');
    if (!members?.isAssignable(by)) throw shown('only someone who can be assigned sessions can assign one');
    const target = to ? findLogin(members.assignables(), to) : null;
    if (to && !target) throw shown(`@${to} cannot be assigned sessions`);
    const from = session.assignee ?? null;
    if ((from === null && target === null) || sameLogin(from, target)) return session;
    const how = !target ? 'unassign' : sameLogin(target, by) && !from ? 'take it' : 'hand over';
    update(session, target
      ? { assignee: target, assignedBy: by, assignedHow: how, assignedAt: nowIso() }
      : { assignee: null, assignedBy: by, assignedHow: how, assignedAt: nowIso() });
    console.log('fleet: session assigned', { id, from, to: target, by, how });
    mirrorAssignee(session);
    return session;
  }

  // Sessions of someone who can no longer be assigned, or left the console, go back to Unassigned, where anyone who can
  // be assigned sees them and can take them.
  function releaseAssignments({ login, by }) {
    const held = state.sessions.filter((s) => !s.owner && s.assignee && sameLogin(s.assignee, login));
    for (const s of held) {
      update(s, { assignee: null, assignedBy: by, assignedHow: 'unassign', assignedAt: nowIso() });
      mirrorAssignee(s);
    }
    if (held.length) console.log('fleet: assignments released', { login, by, sessions: held.length });
    return held.length;
  }

  // The spelling the members list has, so one person is spelled one way on every session.
  function assignableSpelling(login) {
    return findLogin(members?.assignables() ?? [], login) ?? login;
  }

  // Someone who can be assigned and speaks up on a session nobody has takes it. Whoever has it keeps it: a later
  // comment only talks.
  function takeIfUnassigned(session, login, how) {
    if (!session || session.owner || session.kind === 'ask' || session.assignee || !members?.isAssignable(login)) return;
    const spelled = assignableSpelling(login);
    update(session, { assignee: spelled, assignedBy: spelled, assignedHow: how, assignedAt: nowIso() });
    console.log('fleet: session assigned', { id: session.id, from: null, to: spelled, by: spelled, how });
    mirrorAssignee(session);
  }

  // The issue's assignee follows the session's, in the background: assigning answers the page at once, and a GitHub
  // refusal only logs. One change at a time per session, so a quick take and hand over land in order.
  const assigneeSyncs = new Map();
  function mirrorAssignee(session) {
    if (session.kind !== 'issue' || session.owner) return Promise.resolve();
    const run = (assigneeSyncs.get(session.id) ?? Promise.resolve()).then(() => safely('issue assignee', async () => {
      const githubAssignee = await issueTrackingOf(projectFor(config, session)).syncAssignee({ number: session.number, to: session.assignee ?? null, added: session.githubAssignee ?? null });
      update(session, { githubAssignee });
    }));
    assigneeSyncs.set(session.id, run);
    return run;
  }

  async function startFromGitHub({ number, login, trigger, text, commentId, title, kind, resumeBranch, announce = true, project = defaultProject(config), signedIn = false, workflowIssue = null }) {
    const gh = githubOf(project);
    let target = { title, kind };
    if (!title) {
      const issue = await gh.issue(number);
      target = { title: issue.title, kind: issue.pull_request ? 'pr' : 'issue' };
    }
    const branch = target.kind === 'pr' ? (await gh.pull(number)).head.ref : resumeBranch;
    // Whoever tags the ticket or comments /woodshed has the session, when they can be assigned. Anyone else leaves it
    // unassigned, for someone who can to take.
    const assignTo = members?.isAssignable(login) ? { login: assignableSpelling(login), how: trigger } : null;
    if (!assignTo) console.log('fleet: session starts unassigned, its starter cannot be assigned', { number, login, trigger });
    const session = await createSession({
      kind: target.kind, number, title: target.title, startedBy: login, trigger, prompt: text, branch, assignTo, project, signedIn, workflowIssue,
    });
    // A start refused for want of Claude runs nothing: the board and the assignee stay as they were.
    if (session.kind === 'issue' && !session.noClaude) {
      await safely('issue in progress', () => issueTrackingOf(project).markInProgress(number));
      if (session.assignee) await mirrorAssignee(session);
    }
    if (!announce) return session;
    await safely('reaction', () => (commentId ? gh.reactToComment(commentId) : gh.reactToIssue(number)));
    const publicUrl = await consoleUrlOf(project);
    const posted = await safely('start comment', () => gh.comment(number, startComment({
      session, publicUrl, maxRunning: config.maxRunning, appDomain: config.appDomain, linkQuery: config.linkQuery, consoleName: config.consoleName,
      label: triggersOf(project).label,
    })));
    if (posted) {
      update(session, { commentId: posted });
      if (state.github) state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
    return session;
  }

  // An issue has a session while the label would send to one or resume it.
  function refuseTakenIssue(project, number) {
    const sessions = state.sessions.filter((s) => onProject(s, project));
    const route = routeTrigger({ sessions, number, trigger: 'label' });
    if (route.action !== 'start') throw shown(`#${number} already has a session`);
    return route;
  }

  /**
   * Checks that a workflow may start the issue session of an issue (workflowRuns.mjs): an open issue of the project's
   * own repo with no session. Refuses with an error to show; nothing is changed.
   * @param {{project: object, number: number}} args
   * @returns {Promise<{title: string, resumeBranch: string|null}>}
   */
  async function issueForWorkflow({ project, number }) {
    let issue;
    try {
      issue = await githubOf(project).issue(number);
    } catch (err) {
      if (!/\b(404|410)\b|Not Found/.test(firstLine(err))) throw err;
      throw Object.assign(shown(`${project.repo} has no issue #${number}`), { status: 404 });
    }
    // GitHub follows a transferred issue to its new repo, and answers with that one's.
    if (!String(issue.repository_url ?? '').toLowerCase().endsWith(`/repos/${project.repo.toLowerCase()}`)) {
      throw shown(`#${number} is not an issue of ${project.repo}: it was moved to another repo`);
    }
    if (issue.pull_request) throw shown(`#${number} is a pull request, not an issue`);
    if (issue.state !== 'open') throw shown(`#${number} is closed`);
    const { resumeBranch } = refuseTakenIssue(project, number);
    if (runsElsewhere(await pullRequests(project.name), project, number, 'workflow')) throw shown(`${project.repo}'s pullRequests.runsOn names another console`);
    // createSession checks this too, but by then a run this one replaces is stopped.
    const blocked = await projectBlocker(project);
    if (blocked) throw shown(`Not started: ${blockerText(blocked)}`);
    return { title: issue.title, resumeBranch };
  }

  /** The issue session a label starts, asked for by a workflow once issueForWorkflow let it: on the team key. */
  function startIssueForWorkflow({ project, number, title, resumeBranch, startedBy, workflowIssue }) {
    return startFromGitHub({ number, login: startedBy, trigger: 'workflow-issue', title, kind: 'issue', resumeBranch, project, workflowIssue });
  }

  /**
   * A session started from the console's API, by whoever is signed in (server.mjs), with nothing posted to GitHub.
   * It runs on the starter's own Claude, as a label's does, only when they are the person signed in (`signedIn`): on a
   * console with no sign-in the name is the request's word, so it runs on the team key.
   *
   * @param {{number: number, startedBy: string, prompt?: string, signedIn?: boolean}} args
   */
  async function startManual({ number, startedBy, prompt = '', signedIn = false }) {
    const route = routeTrigger({ sessions: state.sessions, number, trigger: 'label' });
    if (route.action === 'ignore') throw new Error(`#${number} ${route.reason}`);
    if (route.action === 'resume') return resumeShared(find(route.sessionId), { text: prompt, by: startedBy, why: 'console' });
    return startFromGitHub({ number, login: startedBy, trigger: 'console', text: prompt, resumeBranch: route.resumeBranch, announce: false, signedIn });
  }

  async function targetFor(on, project = defaultProject(config)) {
    if (on.kind === 'task') return { kind: 'task', number: null, title: '', branch: null };
    if (on.kind === 'branch') return { kind: 'task', number: null, title: '', branch: on.branch };
    const repoGitHub = githubOf(project);
    let issue;
    try {
      issue = await repoGitHub.issue(on.number);
    } catch (err) {
      if (/HTTP 404/.test(`${err?.stderr ?? ''}${err?.message ?? ''}`)) throw shown(`#${on.number} is no issue or pull request on ${project.repo}`);
      throw err;
    }
    const isPr = Boolean(issue?.pull_request);
    if (on.pr && !isPr) throw shown(`#${on.number} is an issue, not a pull request`);
    if (!isPr) return { kind: 'issue', number: on.number, title: issue.title, branch: null };
    const pull = await repoGitHub.pull(on.number);
    // A merged or closed pull request's branch is often deleted, and the session's checkout of it then fails after it
    // waited for a machine. Refused here instead, naming the repo: a number looked up on the wrong project reads as one.
    if (pull.state === 'closed') {
      throw shown(`#${on.number} on ${project.repo} was ${pull.merged_at ? 'merged' : 'closed'}: start on an open pull request, or on its branch`);
    }
    return { kind: 'pr', number: on.number, title: issue.title, branch: pull.head.ref };
  }

  // The GitHub client of a project's repo: the fleet's own for the default project.
  function githubOf(project) {
    return project.default ? github : (githubFor?.(project) ?? github);
  }

  // The project a GitHub event is about: the default one when it names none (the poll's, and every event from before
  // projects), null when it names one the installation no longer has.
  function projectOfEvent(name) {
    return name ? projectNamed(config, name) : defaultProject(config);
  }

  function onProject(session, project) {
    return projectFor(config, session).name === project.name;
  }

  // An issue's assignee and board status, kept on the repo the issue is on.
  function issueTrackingOf(project) {
    if (project.default) return issueTracking;
    const key = `${project.name}\n${project.repo}`;
    if (!issueTrackings.has(key)) issueTrackings.set(key, createIssueTracking({ github: githubOf(project) }));
    return issueTrackings.get(key);
  }

  // What a log line adds for another project's session or event: nothing for the default project's, as before projects.
  function projectField(project) {
    return project.default ? {} : { project: project.name };
  }

  // The console's address for a comment on a project's repo, as that repo's project file says (commentConsoleUrl).
  async function consoleUrlOf(project) {
    const links = await consoleLinks(project.name);
    const url = commentConsoleUrl({ publicUrl: config.publicUrl, project, consoleLinks: links });
    if (!url) console.log('fleet: comment names no console address', { ...projectField(project), why: links === false ? 'consoleLinks' : 'project file not read' });
    return url;
  }

  /**
   * The idle pause and lifetime a session runs on: the console's, then its owner's own from My settings for a private
   * session, then the session's own, set on its page.
   */
  function limitsOf(session) {
    const own = session.owner ? userSettings?.limitsFor(session.owner) : null;
    return withSessionLimits(own ? { ...config.limits, ...own } : config.limits, session.limits);
  }

  /**
   * @returns {boolean}  an orchestrator its working hours keep running (orchestrator.mjs): no idle pause, no lifetime.
   *   Past their end too, until the schedule stops it once its turn is over, or lets it go.
   */
  function heldForHours(session) {
    return Boolean(session.orchestrator && session.scheduledUntil);
  }

  /**
   * The schedule's hold on an orchestrator: running until `until` whatever its limits, or with null back on them.
   * `stretch` is when the hours it runs for began, so a stop in them is not undone until the next (orchestrator.mjs).
   */
  function holdForHours(session, until, { stretch = undefined, restarts = undefined } = {}) {
    if (!session.orchestrator) return;
    update(session, {
      scheduledUntil: until ?? null,
      ...(stretch !== undefined ? { orchestratorStretch: stretch } : {}),
      ...(restarts !== undefined ? { orchestratorRestarts: restarts } : {}),
    });
  }

  /** @returns {{at: string, why: 'idle'|'lifetime'}|null}  when a running session pauses or stops by itself */
  function pauseOf(session) {
    if (heldForHours(session)) return null;
    const end = pauseAt(session, limitsOf(session));
    return end ? { at: new Date(end.at).toISOString(), why: end.why } : null;
  }

  /**
   * Whose call when a session pauses and stops: a private session's owner (nobody else can open it), and a shared
   * session's assignee alone, since it is their work the change holds open or cuts short. An unassigned one is taken
   * first.
   */
  function refuseUnlessLimitsAreTheirs(session, by) {
    if (session.owner) return;
    if (sameLogin(session.assignee, by)) return;
    throw Object.assign(shown(session.assignee
      ? `only ${session.assignee}, who has this session, can change when it pauses or stops`
      : 'nobody has this session: take it to change when it pauses or stops'), { forbidden: true });
  }

  /**
   * Extend: the session's pause or stop, whichever comes first, an hour later than it would be, in its last 15 minutes.
   */
  function extend(session, by) {
    if (session.status !== 'running') throw shown('only a running session can be extended');
    if (isAsk(session)) throw shown('a question from Slack cannot be extended');
    refuseUnlessLimitsAreTheirs(session, by);
    const end = pauseAt(session, limitsOf(session));
    if (!end) throw shown('this session has no pause to put off yet');
    // Only in the last 15 minutes, as the page offers it: an Extend is a person there to say so, not a way round the
    // limits, which the session's own Pause and stop sets.
    if (end.at - now() > EXTEND_WINDOW_MS) throw shown(`Extend is offered in the last ${spanText(EXTEND_WINDOW_MS)} before it ${end.why === 'lifetime' ? 'stops' : 'pauses'}`);
    const until = new Date(Math.max(end.at, now()) + EXTEND_MS).toISOString();
    update(session, { extendedUntil: until, extendedAt: nowIso() });
    console.log('fleet: session extended', { id: session.id, by, why: end.why, until });
    return session;
  }

  /**
   * A session's own pause and stop, in place of its owner's or the console's: `{idleHours, lifetimeHours}` in Console
   * settings' ranges, a key left out or empty going back to what it would run on otherwise.
   */
  function setLimits(session, values, by) {
    if (isAsk(session)) throw shown('a question from Slack runs on the console\'s limits for questions');
    refuseUnlessLimitsAreTheirs(session, by);
    const limits = checkLimits(values);
    update(session, { limits: Object.keys(limits).length ? limits : null });
    console.log('fleet: session limits changed', { id: session.id, by, ...limits });
    return session;
  }

  /**
   * Puts one of a person's private sessions under another of theirs on the rail, as a piece of its work, or with `under`
   * null takes it out of its group (railGroups in public/sessionStatus.cjs, which nests by `startedFrom`). The session that
   * now has it lists it with woodshed-session list (sessionStarts.mjs), and its questions go there. Never under itself,
   * one in its own group, a session not running, or someone else's.
   * @param {object} session
   * @param {object|null} under
   */
  function regroup(session, under) {
    if (!session.owner) throw shown('only a My Woodshed session is in a group');
    if (!under) {
      if (!session.startedFrom || session.startedApart) return session;
      console.log('fleet: session taken out of its group', { id: session.id, from: session.startedFrom });
      update(session, { startedApart: true });
      return session;
    }
    if (under.id === session.id) throw shown('a session cannot be put under itself');
    if (under.owner !== session.owner) throw shown('only under another of your own sessions');
    if (!ACTIVE_STATUSES.has(under.status)) throw shown(`"${under.title}" is not running: a group is shown only under a running session`);
    // Not under a session in its own group, which would make a loop.
    // The whole chain, however long, each session once: one already seen is a loop the rail nests none of.
    const seen = new Set();
    for (let p = under; p?.startedFrom && !p.startedApart && !seen.has(p.id); p = find(p.startedFrom)) {
      if (p.startedFrom === session.id) throw shown(`"${under.title}" is in this session's own group`);
      seen.add(p.id);
    }
    if (session.startedFrom === under.id && !session.startedApart) return session;
    console.log('fleet: session put under another', { id: session.id, under: under.id, from: session.startedFrom ?? null });
    // Through update, so a session put back in the group it was taken out of counts as changed for `session list
    // --since`; then off the record, not left as a key holding undefined.
    update(session, { startedFrom: under.id, startedApart: undefined });
    delete session.startedApart;
    return session;
  }

  /**
   * A new name for a session, the one every page shows. A shared session's is everyone's, as its title is.
   * @param {object} session
   * @param {string} title
   */
  function rename(session, title) {
    const next = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS);
    if (!next) throw shown('a name cannot be empty');
    console.log('fleet: session renamed', { id: session.id, chars: next.length });
    update(session, { title: next });
    return session;
  }

  /**
   * Another agent started in a private session beside its own (session/agents.mjs), recorded once the session started
   * it: a Codex one may then use the team's key (openaiProxy.mjs) and send its refreshed sign-in back at the stop
   * (sessionApi.mjs POST /codex-auth), as a Codex session does.
   * @param {object} session
   * @param {'claude'|'codex'|'grok'|'opencode'} agent
   * @returns {boolean}  whether it was allowed now, rather than before
   */
  /**
   * Which personal credentials (`claude`, `codex`, `agent`) a run's first successful /settings answer handed out, kept for the
   * run: the first answer stands. Asked again, a run is handed only those, so a credential the owner saved after the run
   * started, which the repo's code in the container could ask for with the session's token, never reaches it
   * (sessionApi.mjs settingsReply). A Resume starts the decision again.
   * @param {object} session
   * @param {{claude: boolean, codex: boolean, agent: boolean}} given
   * @returns {{claude: boolean, codex: boolean, agent: boolean}}  the one in force
   */
  function rememberCredentials(session, given) {
    if (session.credentialsGiven) return session.credentialsGiven;
    update(session, { credentialsGiven: given });
    return given;
  }

  /**
   * Whether startup code of the repo's runs in the session, asked of its statusd now rather than read from the last poll, which
   * may be seconds old: the owner's own sign-in is sent into a session only after this says no (server.mjs). Kept on the record
   * once true. Throws when statusd could not be asked: nothing personal is sent then either.
   * @returns {Promise<boolean>}
   */
  async function readStartupCode(session) {
    if (session.startupCodeRuns) return true;
    const fresh = await statusd(session, 'GET', '/status', { timeoutMs: 8000 });
    if (fresh?.startupCodeRuns !== true) return false;
    update(session, { startupCodeRuns: true });
    return true;
  }

  function allowAgent(session, agent) {
    if ((session.extraAgents ?? []).includes(agent)) return false;
    console.log('fleet: another agent allowed in the session', { id: session.id, agent });
    update(session, { extraAgents: [...(session.extraAgents ?? []), agent] });
    return true;
  }


  /**
   * New session on My Woodshed: a session private to `owner`, on their own Claude token. The console posts no comment
   * or reaction; the session itself still pushes its branch and opens a PR, as any session does.
   * @param {{owner: string, prompt: string, name?: string, workOn?: string, model?: string, effort?: string,
   *          permissionMode?: string, background?: boolean}} args  `workOn` is the form's optional issue, pull request or branch
   */
  async function startPrivate({ owner, prompt, name = '', workOn = '', attachmentIds = [], files = [], background = false, project = defaultProject(config), herdrParent = false, startedFrom = null, startedApart = false, orchestrator = false, replacing = null, handedOff = false, ...picked }) {
    refuseWithoutRepo(project, { kind: 'task', trigger: 'my-woodshed' });
    // One per person: the schedule resumes the one there is (orchestrator.mjs). A hand-off's new session replaces it.
    if (orchestrator && state.sessions.some((s) => s.orchestrator && s.owner === owner && s.id !== replacing)) throw shown('you have an orchestrator already: resume it');
    // Each paused session keeps its saved Claude home until its owner removes it, and one person's hundreds of them
    // filled an installation's disk: at Console settings' number, a new one waits until some are removed. Not an
    // orchestrator, one per person, nor a hand-off's (handOffPrivate), which only moves the work along: the one it
    // stopped was stopped by its person, and counts no more.
    if (!orchestrator && !handedOff) refuseAtPausedCap(owner);
    const on = parseWorkOn(workOn, { defaultBranch: await githubOf(project).defaultBranch?.() ?? null });
    const reviewOnly = !String(prompt ?? '').trim() && on.kind !== 'task';
    const text = String(prompt ?? '').trim();
    const agentName = picked.agent === 'claude' || !picked.agent ? 'Claude' : agents.agent(picked.agent).product;
    if (!text && !reviewOnly) throw shown(`say what ${agentName} should do`);
    const options = sessionOptions(picked);
    logIfInLine(owner);
    const target = await targetFor(on, project);
    if (reviewOnly && target.kind === 'issue') throw shown(`say what ${agentName} should do`);
    if (reviewOnly) console.log('fleet: private session starts as a review, no prompt given', { owner, on: on.kind });
    // With no prompt there is nothing for Haiku to name from, so a branch is named for itself.
    const given = String(name ?? '').trim().slice(0, TITLE_CHARS) || target.title || (reviewOnly ? `Review ${target.branch}` : '');
    // With no namer the first line stays, and the page offers the rename all the same.
    const naming = given ? null : (autoName?.(text) ?? Promise.resolve(null));
    // The files the person attached, then any the console made for it (a hand-off's conversation).
    const attach = attachments && (attachmentIds?.length || files.length) ? async (sessionId) => {
      const claimed = attachmentIds?.length ? await attachments.claim({ login: owner, ids: attachmentIds, sessionId }) : 0;
      return claimed + (files.length ? await attachments.put({ sessionId, files, after: claimed }) : 0);
    } : null;
    const session = await createSession({
      ...target, title: given || titleFrom(text), startedBy: owner, owner, trigger: 'my-woodshed', prompt: text, options, attach, background, reviewOnly, project,
      herdrParent, startedFrom, startedApart, orchestrator,
    });
    if (naming) renameWhenNamed(session, naming);
    return session;
  }

  function refuseAtPausedCap(owner) {
    // A config not made live by Console settings (an embedding program's, a test's) has the default.
    const limit = config.maxPausedPerPerson ?? DEFAULT_MAX_PAUSED;
    const paused = pausedPrivate(state.sessions, owner).length;
    if (paused < limit) return;
    console.log('fleet: private session refused, at the paused limit', { owner, paused, limit });
    throw Object.assign(shown(`you have ${paused} paused sessions, and this console keeps ${limit}: remove some on New session first`), { pausedCap: true });
  }

  /**
   * Hand off, on a running private session: its work goes on in a new private session of the same owner, on the same
   * branch, run by the agent picked (handoff.mjs). Its conversation is read first, while it runs; then it stops, which
   * commits and pushes its work as any stop does; then the new one starts on the branch with the conversation attached
   * and a prompt that says where it came from. The old one stays on the list, stopped, and Resume picks it up as ever.
   * @param {{owner: string, id: string, conversation?: boolean, note?: string, project?: object, agent?: string,
   *   model?: string, effort?: string, permissionMode?: string}} args  conversation: whether it goes across
   * @returns {Promise<object>}  the new session
   */
  async function handOffPrivate({ owner, id, conversation = true, note = '', project: given = null, ...picked }) {
    const from = find(id);
    if (!from || from.owner !== owner) throw shown('no session you can open with that id');
    // Nothing a tainted session holds is copied anywhere that outlives it (CLAUDE.md, "Production data").
    // Its lockdown under way counts as seen: the call that started it may be answering with production data now.
    if (isLocked(from)) throw shown('it has seen production data: nothing it holds goes to another session');
    if (handoffsInFlight.has(id)) throw shown('it is being handed off already');
    if (sharesInFlight.has(id)) throw shown('it is being made shared');
    if (from.status !== 'running' || !from.endpoint) throw shown('only a running session can be handed off: resume it first');
    if (!from.branch) throw shown('it has no branch to hand off');
    const text = handoffNote(note);
    const sourceAgent = agents.agentOfSession(from);
    // The new agent's loosest mode that lets it do no more unasked than the old one could, as a session started from
    // another gets (shared/agents.cjs, modeForStartedSession), unless the person picked one.
    const carried = picked.permissionMode || agents.modeForStartedSession(sourceAgent, from.options?.permissionMode || 'auto', picked.agent || 'claude');
    const options = sessionOptions({ ...picked, permissionMode: carried });
    const source = { id, title: from.title, agent: sourceAgent, branch: from.branch };
    const project = given ?? projectFor(config, from);
    // The branch the new session starts on is checked as its start would, before anything stops: the agent may have
    // checked out the default branch, or a pull request's branch may have a name a session cannot take.
    const workOn = parseWorkOn(from.branch, { defaultBranch: await githubOf(project).defaultBranch?.() ?? null });
    if (workOn.kind !== 'branch' || workOn.branch !== from.branch) throw shown(`${from.branch} is not a branch name a session can work on`);
    // Taken before anything is awaited after the checks above, so a lockdown that starts from here on is refused (taint).
    if (isLocked(from) || handoffsInFlight.has(id)) throw shown('it has seen production data, or is being handed off already');
    handoffsInFlight.add(id);
    try {
      let entries = [];
      if (conversation) {
        try {
          const read = await statusd(from, 'GET', '/transcript', { timeoutMs: HANDOFF_READ_TIMEOUT_MS });
          entries = Array.isArray(read?.entries) ? read.entries : [];
        } catch (err) {
          console.warn('fleet: hand-off refused, the conversation not read', { id, message: firstLine(err) });
          throw shown('its conversation could not be read: try again, or hand off without it');
        }
      }
      // A lockdown that won the race before the hand-off was taken: nothing read from it goes anywhere.
      if (isLocked(from)) throw shown('it has seen production data: nothing it holds goes to another session');
      // A Stop pressed during the read is an ordinary stop, which removes the checkout even when its push is refused.
      // Stopped or still stopping, the hand-off's own stop would find nothing left to push, and the new session would
      // start from the branch's old remote commit: the case requireCheckpoint is there to prevent.
      if (from.status !== 'running') throw shown('it was stopped meanwhile: nothing was handed off');
      // Stopped only once its work is pushed: a push refused (a branch moved on remotely) leaves it running, its work
      // in its checkout, and nothing handed off.
      try {
        await stop(from, `handed off to ${agents.agent(options.agent).product}`, { by: owner, requireCheckpoint: true });
      } catch (err) {
        // Someone pressed Stop meanwhile: it runs on only because the hand-off failed, so their stop goes ahead.
        const asked = stopsAskedMidHandoff.get(id);
        if (asked) {
          stopsAskedMidHandoff.delete(id);
          handoffsInFlight.delete(id);
          await stop(from, asked.reason, { by: asked.by });
          throw shown(`${err.message.replace(/: it keeps running.*$/, '')}: it was stopped, as asked meanwhile`);
        }
        throw err;
      }
      if (from.status !== 'stopped') throw shown('it did not stop: try again in a moment');
      const files = conversation ? [{ name: HANDOFF_FILE, text: handoffDocument({ from: source, to: options, entries, at: nowIso() }) }] : [];
      let next;
      try {
        next = await startPrivate({
          owner, prompt: handoffPrompt({ from: source, to: options, note: text, conversation }), name: from.title, workOn: from.branch,
          files, background: true, project, ...options, handedOff: true,
          // An orchestrator's work goes on as its person's orchestrator: the new session is it now.
          ...(from.orchestrator ? { orchestrator: true, replacing: from.id } : {}),
        });
      } catch (err) {
        console.warn('fleet: hand-off stopped the session, the new one did not start', { id, agent: options.agent, message: firstLine(err) });
        throw shown(`it stopped with its work pushed, but the new session did not start (${err.message}): Resume picks it up again`);
      }
      update(from, { handedOffTo: next.id });
      update(next, { handedOffFrom: id });
      // Its hold for the hours goes with it, and the old one is an ordinary stopped session from now on.
      if (from.orchestrator) {
        update(next, { scheduledUntil: from.scheduledUntil ?? null, orchestratorStretch: from.orchestratorStretch ?? null });
        update(from, { orchestrator: null, scheduledUntil: null });
      }
      console.log('fleet: session handed off', {
        id, to: next.id, owner, from: source.agent, agent: options.agent, model: options.model || null, conversation, entries: entries.length, note: Boolean(text),
      });
      return next;
    } finally {
      handoffsInFlight.delete(id);
      stopsAskedMidHandoff.delete(id);
    }
  }

  /**
   * Make shared, on a private Claude Code session of its owner's (issue #553): its work goes on in a new shared session,
   * which every member sees, on the same branch and with the same conversation. One way only.
   *
   * The private session is never turned shared itself: its `owner` also decides whose Claude, sign-ins and databases it
   * runs on, and a shared session's terminal is anyone's. So it stops (a running one commits, pushes and saves its home
   * first, as any stop does, and goes no further when the push fails), a new shared session's home is written with the
   * conversation's transcript and nothing else of the owner's home (homeSeed.mjs), and the shared session starts on the
   * branch, reopening that conversation, assigned to the owner. The two then say where each went (`sharedAs`,
   * `sharedFrom`), and the private one is not resumed again.
   * @param {{owner: string, id: string, project?: object}} args
   * @returns {Promise<object>}  the new shared session
   */
  async function makeShared({ owner, id, title: givenTitle = null, project: given = null }) {
    const from = find(id);
    if (!from || from.owner !== owner) throw shown('no session you can open with that id');
    if (from.sharedAs) throw shown('it was made shared already');
    // Taken before anything is awaited, so a second press, or a lockdown, from here on is refused.
    if (sharesInFlight.has(id)) throw shown('it is being made shared already');
    if (handoffsInFlight.has(id)) throw shown('it is being handed off: try again once it is done');
    // Nothing a tainted session holds is copied anywhere that outlives it (CLAUDE.md, "Production data"), its lockdown
    // under way included.
    if (isLocked(from)) throw shown('it has seen production data: nothing it holds goes to a shared session');
    if (isAsk(from)) throw shown('a question from Slack cannot be made shared');
    if (from.orchestrator) throw shown('your orchestrator stays yours: it cannot be made shared');
    // Only claude reopens a conversation from its home; every other agent keeps its own differently.
    if (agents.agentOfSession(from) !== 'claude') throw shown('only a Claude Code session can be made shared for now');
    if (!homes) throw shown('this console keeps no Claude homes, so the conversation has nowhere to go');
    if (!from.branch) throw shown('it has no branch to share');
    if (!from.claudeSession) throw shown('it has no conversation to share yet');
    if (!['running', 'stopped', 'failed'].includes(from.status)) throw shown(`it is ${from.status}: try again once it runs or has stopped`);
    if (from.status === 'running' && !from.endpoint) throw shown('the console cannot reach it to push its work: try again in a moment');
    // Another shared session on the branch, running or kept for its Resume, would push to it beside this one.
    const busy = state.sessions.find((s) => !s.owner && s.branch === from.branch && s.repo === from.repo && !isQa(s) && !isReview(s)
      && (ACTIVE_STATUSES.has(s.status) || s.status === 'stopping' || s.kept));
    if (busy) {
      throw shown(ACTIVE_STATUSES.has(busy.status) || busy.status === 'stopping'
        ? `a shared session already works on ${from.branch}: Assign that one instead`
        : `a stopped shared session is kept on ${from.branch}: Resume or Assign that one, or delete it first`);
    }
    // The name every member sees: the one its owner confirmed in the dialog. Never the private session's own unasked:
    // with no name given at its start, that is its first prompt's first line, which may be an earlier conversation's.
    const sharedTitle = String(givenTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS) || SHARED_FALLBACK_TITLE;
    sharesInFlight.add(id);
    const ownHome = privateSessionHomeName(owner, id);
    try {
      const project = given ?? projectFor(config, from);
      // The branch the shared session starts on is checked as its start would, before anything stops: the agent may
      // have checked out the default branch.
      const workOn = parseWorkOn(from.branch, { defaultBranch: await githubOf(project).defaultBranch?.() ?? null });
      if (workOn.kind !== 'branch' || workOn.branch !== from.branch) throw shown(`${from.branch} is not a branch name a session can work on`);
      // The shared session runs on what a console start by its owner would (planFor): their own Claude when their switch
      // for shared sessions is on, else the team key. With neither it would fail at its launch, after this one stopped.
      const { plan } = await planFor({ id, trigger: 'console', signedIn: true, startedBy: owner });
      if (!plan && !(await hasTeamKey())) {
        console.warn('fleet: not made shared, no Claude to run the shared session on', { id, owner });
        throw shown('a shared session would have no Claude to run on: this console has no team Anthropic key, so turn on "Also use it for shared sessions I start" on My settings → Claude first');
      }
      console.log('fleet: making a session shared', { id, owner, status: from.status, branch: from.branch });
      if (from.status === 'running') {
        // Stopped only once its work is pushed and its home saved (statusd's checkpoint saves it first): a push refused
        // leaves it running, its work in its checkout, and nothing shared.
        let checkpoint;
        try {
          checkpoint = await stop(from, 'made shared', { by: owner, requireCheckpoint: true });
        } catch (err) {
          const asked = stopsAskedMidHandoff.get(id);
          if (asked) {
            stopsAskedMidHandoff.delete(id);
            sharesInFlight.delete(id);
            await stop(from, asked.reason, { by: asked.by });
            throw shown(`${err.message.replace(/: it keeps running.*$/, '')}: it was stopped, as asked meanwhile`);
          }
          throw err;
        }
        if (from.status !== 'stopped') throw shown('it did not stop: try again in a moment');
        // statusd saves the home before it pushes, and a save that failed does not stop the push: the home kept is then an
        // earlier one (a periodic save), without the last turns. Nothing is shared from it.
        if (checkpoint?.homeSaved !== true) {
          console.warn('fleet: not made shared, its Claude home was not saved at the stop', { id, homeSaved: checkpoint?.homeSaved ?? null });
          throw shown('it stopped with its work pushed, but its conversation was not saved as it stopped: Resume it, then try again');
        }
        console.log('fleet: session to share stopped, its work pushed and its home saved', { id });
      }
      // The conversation the home was saved with, as statusd read it at the stop, never the console's last status read: a
      // /clear since started another, and the earlier one, a private conversation of its own, still passes the transcript
      // check. A stop that did not say (a crash, a session image from before, a stop from before the console kept it) is
      // refused rather than guessed.
      if (!from.stopConversation) {
        console.warn('fleet: not made shared, its last stop did not say which conversation it saved', { id });
        throw shown('its last stop did not say which conversation it saved: Resume it, then make it shared from there');
      }
      // A lockdown that won the race while it stopped: nothing of it goes anywhere.
      if (isLocked(from)) throw shown('it has seen production data: nothing it holds goes to a shared session');
      const claudeSession = from.stopConversation;
      const saved = await homes.get(ownHome);
      if (!saved) {
        console.warn('fleet: not made shared, no Claude home saved', { id });
        throw shown('its conversation was never saved: Resume it, then try again');
      }
      let seedHome;
      try {
        seedHome = await transcriptOnlyHome(saved.stream, claudeSession);
      } catch (err) {
        console.warn('fleet: not made shared, its Claude home not read', { id, message: firstLine(err) });
        throw shown(`its saved conversation could not be read (${firstLine(err)}): it stays as it was`);
      }
      if (!seedHome.files.length) {
        console.warn('fleet: not made shared, the conversation is not in its Claude home', { id, entries: seedHome.skipped });
        throw shown('its conversation is not in its saved Claude home: Resume it, then try again');
      }
      console.log('fleet: conversation read for the shared session', { id, files: seedHome.files.length, bytes: seedHome.archive.length, leftOut: seedHome.skipped });
      // The private session's saved Chat (conversation.json) is not copied: it names no conversation, and after a /clear it
      // can be an earlier one's, saved before a stop whose own save failed. The shared session's Chat is read from the
      // transcript above, which is checked to be this conversation's, once it runs.
      const assignTo = members?.isAssignable(owner) ? { login: assignableSpelling(owner), how: 'shared' } : null;
      if (!assignTo) console.log('fleet: shared session starts unassigned, its owner cannot be assigned', { id, owner });
      // Its model and effort go with it; its permission mode is a shared session's own, auto, which every member's runs in.
      const options = from.options?.model || from.options?.effort
        ? { agent: 'claude', model: from.options.model ?? '', effort: from.options.effort ?? '', permissionMode: 'auto' } : null;
      // A session started on a pull request runs on its head (sessionEnv's PR). One whose agent moved to another branch
      // goes on on that branch, as the branch it is: its pull request, if it has one, is found from its push.
      let target = { kind: from.kind, number: from.number ?? null };
      if (from.kind === 'pr') {
        const head = await githubOf(project).pull(from.number).then((p) => p?.head?.ref ?? null).catch((err) => {
          console.warn('fleet: pull request head not read, the shared session starts on the branch', { id, number: from.number, message: firstLine(err) });
          return null;
        });
        if (head !== from.branch) target = { kind: 'task', number: null };
      }
      let next;
      let seeded = null;
      try {
        next = await createSession({
          ...target, title: sharedTitle, startedBy: owner, trigger: 'console', signedIn: true,
          // Never the private session's own prompt: it may be an earlier conversation's, before a /clear, which every member
          // would read on the list and the session would be given. Used only when the conversation cannot be reopened.
          prompt: SHARED_FALLBACK_PROMPT, branch: from.branch, resumeClaude: claudeSession, assignTo, project, options, background: true,
          sharedFrom: id,
          seed: async (newId) => {
            const name = sharedHomeName(newId);
            seeded = newId;
            try {
              await homes.put(name, Readable.from([seedHome.archive]));
            } catch (err) {
              await homes.remove(name).catch(() => {});
              throw err;
            }
            console.log('fleet: shared session\'s Claude home written', { id: newId, from: id, bytes: seedHome.archive.length });
          },
        });
      } catch (err) {
        // A home written for a session that never joined the list: nothing would ever delete it.
        if (seeded && !find(seeded)) await homes.remove(sharedHomeName(seeded)).catch(() => {});
        console.warn('fleet: not made shared, the shared session did not start', { id, message: firstLine(err) });
        throw shown(`${from.status === 'stopped' ? 'it stopped with its work pushed, but ' : ''}the shared session did not start (${err.message}): Resume picks it up again`);
      }
      // It waits on nobody from now on: a stopped one that paused by itself moves out of Needs you and Idle to Stopped.
      // `sharedStoppedIt` says this, not a person's Stop, set `stoppedBy`: a shared session that never runs hands the
      // private one back paused, as it was (shareReturned), rather than on its retention's count from an old pause.
      update(from, { sharedAs: next.id, stopReason: 'made shared', stoppedBy: from.stoppedBy ?? owner, ...(from.stoppedBy ? {} : { sharedStoppedIt: true, stoppedByAt: nowIso() }) });
      console.log('fleet: session made shared', { id, to: next.id, owner, branch: next.branch, assignee: next.assignee ?? null, named: Boolean(givenTitle) });
      return next;
    } finally {
      sharesInFlight.delete(id);
      stopsAskedMidHandoff.delete(id);
    }
  }

  /**
   * A shared session made from a private one that ended without ever running (stopped while it waited, a launcher or
   * database error, no Claude to run on) never held the conversation: it goes back to the private session, whose Resume
   * works again and which can be made shared again, and the home seeded for it is deleted. Once it ran, the shared
   * session has it, and nothing here changes.
   */
  async function shareReturned(session) {
    if (!session.sharedFrom || session.sharedRan || session.shareReturned || !['stopped', 'failed'].includes(session.status)) return;
    if (sharesInFlight.has(session.sharedFrom)) return;
    const from = find(session.sharedFrom);
    update(session, { shareReturned: true, kept: false, conversationSavedAt: null });
    if (homes) {
      await homes.remove(sharedHomeName(session.id)).catch((err) => {
        console.warn('fleet: the unused shared home not deleted', { id: session.id, message: firstLine(err) });
      });
    }
    if (from && from.sharedAs === session.id) {
      update(from, {
        sharedAs: null, stopReason: `its shared session did not start${session.error ? `: ${firstLine(session.error)}` : ''}`,
        ...(from.sharedStoppedIt ? { stoppedBy: null, stoppedByAt: null, sharedStoppedIt: null } : {}),
      });
    }
    console.log('fleet: shared session never ran, the conversation is the private session\'s again', { id: session.id, from: session.sharedFrom, status: session.status, back: Boolean(from) });
  }

  // At the limit a private session waits in its owner's own line, and starts when one of their tasks stops.
  function logIfInLine(owner) {
    const running = activePrivateCount(state.sessions, owner);
    if (running < config.maxPrivatePerPerson) return;
    // Called before the new or resumed session joins the line, so it is not among those counted.
    const ahead = state.sessions.filter((s) => s.owner === owner && s.status === 'queued' && !waitsForRetry(s, now())).length;
    console.log('fleet: private session waits in line, at the limit', { owner, running, limit: config.maxPrivatePerPerson, ahead });
  }

  // The session starts on its prompt's first line, and the rail shows Haiku's name on its next poll. A name the person
  // gave it on the rail meanwhile is theirs to keep. `namedAt` says the naming is over, named or not: the session's page
  // then offers a rename for a few seconds, since New session asks for no name.
  function renameWhenNamed(session, naming) {
    const startedAs = session.title;
    naming.catch((err) => {
      console.warn('fleet: session not renamed', { id: session.id, message: firstLine(err) });
      return null;
    }).then((name) => {
      if (!find(session.id) || session.title !== startedAs) return;
      update(session, { ...(name ? { title: name } : {}), namedAt: nowIso() });
      console.log('fleet: session named', { id: session.id, named: Boolean(name) });
    }).catch((err) => console.warn('fleet: session name not saved', { id: session.id, message: firstLine(err) }));
  }

  /**
   * Resume on a stopped private session: the same session runs again, with its page, branch and options, and claude
   * reopens its conversation from the Claude home it saved. Its prompt starts again when there is no conversation to
   * reopen, such as one that never reached claude.
   * @param {{owner: string, id: string, background?: boolean, herdrParent?: boolean}} args  herdrParent: for this run, as
   *   startPrivate's
   */
  async function resumePrivate({ owner, id, background = false, herdrParent = false, latestImage = false }) {
    const session = find(id);
    if (!session || session.owner !== owner) throw shown('no session you can open with that id');
    if (ACTIVE_STATUSES.has(session.status)) throw shown('that session is still running');
    // Its work goes on in the shared session it was made into: resumed too, the two would push to one branch.
    if (session.sharedAs) throw shown('it was made shared: its work goes on in the shared session, open that one');
    if (sharesInFlight.has(id)) throw shown('it is being made shared');
    logIfInLine(owner);
    update(session, {
      status: 'queued', state: null, startedAt: null, stoppedAt: null, stopReason: null, stoppedBy: null, error: null, ref: null,
      // Only claude reopens a conversation; every other agent starts its prompt again.
      endpoint: null, startSteps: null, token: newSessionToken(), terminalToken: newSessionToken(), resumeClaude: agents.agentOfSession(session) === 'claude' ? session.claudeSession ?? null : null,
      lastActiveAt: null, checkedAt: null, app: null, appServers: null, appName: null, apps: null, resumedAt: nowIso(), resumedBy: owner, queuedAt: nowIso(),
      // Its retention counts again from its next stop (retainPrivate), and a pull request it opens then is read afresh.
      deletesAt: null, prClosedAt: null, prMerged: null, stoppedByAt: null,
      herdrParent: herdrParent ? true : null,
      // For this run alone: the next Resume keeps the machine again, unless it is asked too.
      latestImage: latestImage ? true : null,
      // A Resume starts its own agent alone: what the agents of the last run were allowed (a Codex one's sign-in) is
      // not this run's, and the last run's list is not either.
      extraAgents: null, agents: null, credentialsGiven: null, startupCodeRuns: null,
      // Its next stop says which conversation it saved; until then none is known (makeShared).
      stopConversation: null,
      // Its pull request's watch ended when it stopped: it is watched again once statusd reports it.
      announcedPrUrl: null,
      // A tainted session starts locked down, its entrypoint told so (WOODSHED_TAINTED): its statusd needs no notice.
      ...(session.taintedAt ? { taintNoticedAt: nowIso() } : {}),
    });
    // Its pull request is read again at its next stop, however recently it was read before this run.
    prCheckedAt.delete(id);
    // Or, when its stop was not read yet, the watch starts a new run for this one.
    announcer.renew(session.id);
    console.log('fleet: resuming a private session', { id, owner, claudeSession: Boolean(session.resumeClaude), background, tainted: Boolean(session.taintedAt), herdrParent: Boolean(herdrParent), latestImage: Boolean(latestImage) });
    await runStartQueued({ background });
    return session;
  }

  /**
   * The machine a launcher keeps for a stopped private session between its runs, as its owner's Resume would find it:
   * `outdated` when it was made from an older image of its repo than a new session gets, which its next start would run
   * on all the same. Only a launcher that keeps one says (`keptMachine`); every other answers none.
   * @returns {Promise<{kept: boolean, outdated: boolean}>}
   */
  async function keptMachine({ owner, id }) {
    const session = find(id);
    if (!session || session.owner !== owner) throw shown('no session you can open with that id');
    const none = { kept: false, outdated: false };
    if (ACTIVE_STATUSES.has(session.status) || typeof launcher.keptMachine !== 'function') return none;
    try {
      const kept = await launcher.keptMachine(session.id);
      return kept ? { kept: true, outdated: kept.outdated === true } : none;
    } catch (err) {
      console.warn('fleet: kept machine not read', { id, message: firstLine(err) });
      return none;
    }
  }

  // Remove and Delete work on a running session too: it is stopped first, pushing its work as any stop does. One
  // already stopping is not waited for, since its stop is in flight and finishes by itself.
  async function stopForRemoval(session, reason) {
    if (session.status === 'stopping') throw shown('it is stopping: try again in a moment');
    if (!ACTIVE_STATUSES.has(session.status)) return;
    console.log('fleet: stopping a session to remove it', { id: session.id, status: session.status, reason });
    await stop(session, reason);
    if (ACTIVE_STATUSES.has(session.status)) throw shown('it did not stop: try again in a moment');
  }

  /**
   * Remove, on a private session: off the list, with the Claude home it kept for its Resume. Its branch stays.
   * @param {{owner: string, id: string, onlyPaused?: boolean}} args  onlyPaused: New session's list of paused sessions
   *   (pausedPrivate), read before the press: one resumed meanwhile, in another tab say, is refused rather than stopped
   */
  async function removePrivateSession({ owner, id, onlyPaused = false }) {
    const session = find(id);
    if (!session || session.owner !== owner) throw shown('no session you can open with that id');
    if (onlyPaused && !pausedPrivate([session], owner).length) throw shown('it is no longer paused: it was resumed or stopped since, so it is left as it is');
    // Its saved home is being read for the conversation: removed now, the shared session would start without it.
    if (sharesInFlight.has(id)) throw shown('it is being made shared: remove it once that is done');
    await stopForRemoval(session, 'removed from the console');
    // Off the list before the delete is awaited, so a Resume meanwhile finds no session rather than starting one the
    // list then drops, which tick would never watch. The Analytics page still counts it, with no title (analytics.mjs),
    // unless it saw production data: nothing of a tainted session's outlives it.
    if (!session.taintedAt) keepUsage(state, [usageRecord(session, projectFor(config, session))], now());
    state.sessions = state.sessions.filter((s) => s !== session);
    queueForget(session, 'removed from the console');
    store.save();
    console.log('fleet: private session removed', { id, owner });
    await forgetPrivateData(session);
    await attemptForget(session.id);
  }

  // The files attached at its start (or a question's pictures) were kept for each Resume.
  async function dropAttachments(session) {
    await attachments?.drop(session.id).catch((err) => {
      console.warn('fleet: session\'s attachments not deleted', { id: session.id, message: firstLine(err) });
    });
  }

  // Best effort: a home left behind costs storage, and Forget or Remove My Woodshed deletes it with the rest.
  // A tainted session's is tried again until it goes (retryTaintedHomes): it may hold what the session saw.
  async function forgetPrivateData(session) {
    await dropAttachments(session);
    if (!homes) return;
    const name = privateSessionHomeName(session.owner, session.id);
    await homes.remove(name).catch((err) => {
      console.warn('fleet: private session\'s Claude home not deleted', { id: session.id, tainted: Boolean(session.taintedAt), message: firstLine(err) });
      if (!session.taintedAt) return;
      state.taintedHomesPending = [...(state.taintedHomesPending ?? []), { id: session.id, name }];
      store.save();
    });
  }

  /**
   * Remove My Woodshed, for its sessions: each of the owner's private sessions stops, pushing its work first as
   * any stop does, and then every one of them leaves the console's records. Their branches stay on GitHub.
   * @param {string} owner
   * @returns {Promise<{stopped: number, removed: number}>}
   */
  async function removePrivate(owner) {
    const theirs = state.sessions.filter((s) => s.owner === owner);
    const live = theirs.filter((s) => ['queued', 'starting', 'running'].includes(s.status));
    // A stop this process is running removes its task itself. One a restart interrupted is only ever finished by
    // tick, which never sees a session off the list, so it is finished here, or its task would run on, unwatched.
    const interrupted = theirs.filter((s) => s.status === 'stopping' && !stopsInFlight.has(s.id));
    await Promise.all([...live.map((s) => stop(s, 'My Woodshed removed')), ...interrupted.map(finishInterruptedStop)]);
    await Promise.all(theirs.map(dropAttachments));
    state.sessions = state.sessions.filter((s) => s.owner !== owner);
    // Nor does the Analytics page keep any of them, those removed one by one before included.
    const forgotten = forgetUsage(state, owner);
    for (const session of theirs) queueForget(session, 'My Woodshed removed');
    store.save();
    console.log('fleet: private sessions removed', { owner, stopped: live.length + interrupted.length, removed: theirs.length, usageForgotten: forgotten });
    await Promise.all(theirs.map((session) => attemptForget(session.id)));
    return { stopped: live.length + interrupted.length, removed: theirs.length };
  }

  /**
   * @param {{number: number, login: string, trigger: 'label'|'comment', text?: string,
   *          commentId?: number, title?: string, kind?: 'issue'|'pr'}} trigger
   * @returns {Promise<{outcome: 'started'|'sent'|'resumed'|'todo'|'ignored', sessionId?: string, todoId?: string, reason?: string}>}
   *   `todo`: a `/woodshed todo` comment added a todo (todoFromComment), and started nothing
   */
  async function handleTrigger(trigger) {
    const { number, login, commentId } = trigger;
    const project = projectOfEvent(trigger.project);
    if (!project) {
      console.log('fleet: trigger ignored, its project is not this console\'s', { number, login, trigger: trigger.trigger, project: trigger.project });
      return { outcome: 'ignored', reason: `${trigger.project} is not one of this console's projects` };
    }
    // Write access, the issue and its sessions are all the project's own: another repo's #12 is not this one's.
    const gh = githubOf(project);
    if (!(await gh.canWrite(login))) {
      console.log('fleet: trigger ignored, no write access', { number, login, trigger: trigger.trigger, ...projectField(project) });
      return { outcome: 'ignored', reason: 'no write access to the repo' };
    }
    if (people && !(await people.check(login))) {
      console.log('fleet: trigger ignored, the handle was another account\'s', { number, login, trigger: trigger.trigger, ...projectField(project) });
      return { outcome: 'ignored', reason: 'the GitHub name was another account\'s when last used here' };
    }
    // `/woodshed todo [title]` adds a todo for whoever commented, and starts nothing.
    const todo = trigger.trigger === 'comment' ? parseTodoCommand(trigger.text) : null;
    if (todo) return todoFromComment(trigger, todo, gh, project);
    const sessions = state.sessions.filter((s) => onProject(s, project));
    const route = routeTrigger({ sessions, number, trigger: trigger.trigger, kind: trigger.kind, text: trigger.text });
    console.log('fleet: trigger routed', { number, login, trigger: trigger.trigger, action: route.action, reason: route.reason, ...projectField(project) });
    if (route.action === 'ignore') return { outcome: 'ignored', reason: route.reason };
    if (route.action === 'start' && runsElsewhere(await pullRequests(project.name), project, number, trigger.trigger)) {
      return { outcome: 'ignored', reason: 'pullRequests.runsOn names another console' };
    }
    if (members && !members.hasGithubSessions(login)) return refuseFromGitHub(trigger, gh, project);
    if (route.action === 'send') {
      await send(find(route.sessionId), trigger.text);
      takeIfUnassigned(find(route.sessionId), login, trigger.trigger);
      await safely('reaction', () => gh.reactToComment(commentId));
      return { outcome: 'sent', sessionId: route.sessionId };
    }
    if (route.action === 'resume') return resumeFromGitHub(find(route.sessionId), trigger, gh);
    const blocked = await projectBlocker(project);
    if (blocked) return refuseForDatabases(trigger, blockerText(blocked), gh, project);
    const session = await startFromGitHub({ ...trigger, resumeBranch: route.resumeBranch, project });
    return { outcome: 'started', sessionId: session.id };
  }

  /**
   * A todo for the commenter (todos/store.mjs), with the issue or pull request linked and `source: github`, and a short reply
   * on it. The title is what follows `todo`, else the issue's own. Write access was asked already, as for any
   * `/woodshed` comment; a commenter who is not on People gets nothing, since they could never see it, and one whose
   * Todos switch on My settings is off is told so on the issue.
   */
  async function todoFromComment({ number, login, commentId }, { title, notes }, gh, project) {
    const ignored = (reason) => {
      console.log('fleet: todo comment ignored', { number, login, reason, ...projectField(project) });
      return { outcome: 'ignored', reason };
    };
    if (!todos) return ignored('this console keeps no todos');
    if (members?.isMember && !members.isMember(login)) return ignored(`@${login} is not on this console's People list`);
    // Its own page, for the link and its title: a pull request's URL is /pull/, an issue's /issues/.
    const issue = await safely('issue read', () => gh.issue(number));
    const url = typeof issue?.html_url === 'string' && issue.html_url.startsWith('https://github.com/')
      ? issue.html_url : `https://github.com/${project.repo}/issues/${number}`;
    const named = (title || String(issue?.title ?? '').trim() || `${project.repo}#${number}`).slice(0, MAX_TODO_TITLE);
    let added;
    try {
      // Only while the commenter's own Todos switch on My settings is on, as every Todos route asks (viewPrefs.mjs).
      if (!todosOn(login)) throw Object.assign(new Error(todosOffFor(login)), { shown: true, status: 409 });
      added = todos.add({
        by: login, owner: login, title: named, notes: notes.slice(0, MAX_TODO_NOTES), project: project.name, links: [url],
        source: { kind: 'github', url },
      });
    } catch (err) {
      if (!err?.shown) throw err;
      console.log('fleet: todo from a comment refused', { number, login, why: err.message, ...projectField(project) });
      await safely('todo comment', () => gh.comment(number, `Not added to @${login}'s todos: ${err.message}.`));
      return { outcome: 'ignored', reason: err.message };
    }
    console.log('fleet: todo added from a comment', { number, login, todo: added.id, titled: Boolean(title), ...projectField(project) });
    await safely('reaction', () => gh.reactToComment(commentId));
    const posted = await safely('todo comment', () => gh.comment(number, `Added to @${login}'s todos.`));
    if (posted && state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
    return { outcome: 'todo', todoId: added.id, reason: `added to @${login}'s todos` };
  }

  // The project is not ready (databaseGate.mjs: an engine it needs is not hosted, or the program's hook said why):
  // said once on the issue, as a refusal.
  async function refuseForDatabases({ number, login, trigger }, why, gh = github, project = defaultProject(config)) {
    console.warn('fleet: trigger refused, its project is not ready', { number, login, trigger, why, ...projectField(project) });
    const posted = await safely('refusal comment', () => gh.comment(number, `${config.consoleName || DEFAULT_CONSOLE_NAME} cannot start a session here: ${why}`));
    if (posted && state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
    return { outcome: 'ignored', reason: why };
  }

  // A member without sessions from GitHub (People) is told on the issue, and their label taken off, so it does not
  // look like it is working. A later label from someone with it starts the session as usual.
  async function refuseFromGitHub({ number, login, trigger }, gh = github, project = defaultProject(config)) {
    const member = Boolean(members?.isMember?.(login));
    console.log('fleet: trigger ignored, no sessions from GitHub', { number, login, trigger, member });
    const { label } = triggersOf(project);
    const unlabeled = trigger === 'label' ? await safely('label removal', () => gh.removeLabel(number, label)) : null;
    const body = refusalComment({ login, label, unlabeled: Boolean(unlabeled), member, publicUrl: await consoleUrlOf(project), consoleName: config.consoleName });
    const posted = await safely('refusal comment', () => gh.comment(number, body));
    if (posted && state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
    return { outcome: 'ignored', reason: `@${login} has no sessions from GitHub` };
  }

  // A resume leaves who has the session as it was, assigned or not.
  async function resumeFromGitHub(session, { number, login, trigger, text, commentId }, gh = github) {
    const message = text || `Carry on with ${session.kind === 'pr' ? 'PR ' : ''}#${session.number}: the ${triggersOf(projectFor(config, session)).label} label was added again.`;
    await resumeShared(session, { text: message, by: login, why: trigger });
    await safely('reaction', () => (commentId ? gh.reactToComment(commentId) : gh.reactToIssue(number)));
    const publicUrl = await consoleUrlOf(projectFor(config, session));
    const posted = await safely('resume comment', () => gh.comment(number, resumeComment({ session, publicUrl, linkQuery: config.linkQuery, consoleName: config.consoleName })));
    if (posted && state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
      store.save();
    }
    return { outcome: 'resumed', sessionId: session.id };
  }

  // A webhook and the poll can both see one label. Whichever comes second skips it: the webhook's
  // receive time and the event's own time are seconds apart, however late the poll runs.
  // Another project's label is kept with its project's name, so its #12 is not the default project's #12.
  function claimLabel(number, at, project = null) {
    const time = Date.parse(at);
    const recent = state.recentLabels ?? [];
    if (recent.some((l) => l.number === number && (l.project ?? null) === project && Math.abs(Date.parse(l.at) - time) <= LABEL_DEDUPE_MS)) return false;
    state.recentLabels = [...recent, { number, at, ...(project ? { project } : {}) }].slice(-RECENT_LABELS_KEPT);
    store.save();
    return true;
  }

  /**
   * Why a label or /woodshed comment is not acted on because its repo's settings turn it off, or null. Logged; nothing
   * is posted on the issue, since the repo was turned off on purpose.
   * @returns {string|null}
   */
  function switchedOff({ trigger, number, login, project: name = null }) {
    const project = projectOfEvent(name);
    if (!project) return null;
    const t = triggersOf(project);
    const off = trigger === 'label' ? !t.labels : trigger === 'comment' ? !t.comments : false;
    if (!off) return null;
    console.log('fleet: trigger ignored, the repo turns it off', { number, login, trigger, ...projectField(project) });
    return trigger === 'label' ? `${project.repo}'s settings turn its label off` : `${project.repo}'s settings turn /woodshed comments off`;
  }

  function claimComment(commentId) {
    if (state.github?.seenComments.includes(commentId)) return false;
    // Before the poll's first run there is no cursor; that run then skips everything older than itself.
    if (state.github) {
      state.github.seenComments = rememberSeen(state.github.seenComments, [commentId]);
      store.save();
    }
    return true;
  }

  function releaseClaim(trigger) {
    if (trigger.trigger === 'comment') {
      if (state.github) state.github.seenComments = state.github.seenComments.filter((id) => id !== trigger.commentId);
    } else {
      state.recentLabels = (state.recentLabels ?? []).filter((l) => !(l.number === trigger.number && l.at === trigger.at && (l.project ?? null) === (trigger.project ?? null)));
    }
    store.save();
  }

  /**
   * A trigger from the webhooks queue (webhookDispatch.mjs), checked against what the poll already handled.
   * @param {{number: number, login: string, trigger: 'label'|'comment', at?: string, text?: string,
   *          commentId?: number, title?: string, kind?: 'issue'|'pr'}} trigger
   * @returns {Promise<{outcome: 'started'|'sent'|'resumed'|'ignored'|'duplicate', sessionId?: string, reason?: string}>}
   */
  async function handleWebhookTrigger(trigger) {
    const off = switchedOff(trigger);
    if (off) return { outcome: 'ignored', reason: off };
    const claimed = trigger.trigger === 'comment' ? claimComment(trigger.commentId) : claimLabel(trigger.number, trigger.at, trigger.project ?? null);
    if (!claimed) {
      console.log('fleet: webhook trigger already handled', { number: trigger.number, trigger: trigger.trigger });
      return { outcome: 'duplicate', reason: 'already handled by the poll' };
    }
    const sessionsBefore = state.sessions.length;
    const { at, ...rest } = trigger;
    try {
      return await handleTrigger(rest);
    } catch (err) {
      // Released so the queue's retry is handled again, unless a session already started: a retry would start a second one.
      const started = state.sessions.length > sessionsBefore;
      if (!started) releaseClaim(trigger);
      console.warn('fleet: webhook trigger failed', { number: trigger.number, trigger: trigger.trigger, released: !started });
      throw err;
    }
  }

  /**
   * A label on a pull request that is not the console's own: when it is the project's QA label and its QA runs here
   * (`pullRequests.qa.runner: woodshed`), a QA session starts on the pull request's branch, once the review has approved
   * its latest commit (qaAfterReview starts it then). Any other label is dropped without a word, as the console's
   * webhooks drop every label that is not theirs.
   * @param {{number: number, label: string, login: string, project?: string}} trigger
   * @returns {Promise<{outcome: 'started'|'ignored'|'waiting', sessionId?: string, reason?: string}|{unrecorded: true}>}
   */
  async function handleQaLabel({ number, label, login, project: projectName = null }) {
    const project = projectOfEvent(projectName);
    const gates = project ? await pullRequests(project.name) : null;
    const qa = gates?.qa;
    if (!qa || qa.runner !== 'woodshed' || qa.label !== label) return { unrecorded: true };
    return startQa({ project, gates, number, login, why: 'label' });
  }

  /**
   * A review on a pull request: when the project's review approved its latest commit and the pull request carries the
   * QA label, QA runs on that commit, as whoever added the label. Once for each commit, however many times it is approved.
   * @param {{number: number, project?: string|null}} args
   * @returns {Promise<{outcome: 'started'|'ignored'|'waiting', sessionId?: string, reason?: string}|{unrecorded: true}>}
   */
  async function qaAfterReview({ number, project: projectName = null }) {
    const project = projectOfEvent(projectName);
    const gates = project ? await pullRequests(project.name) : null;
    const qa = gates?.qa;
    if (!qa || qa.runner !== 'woodshed' || !gates.review) return { unrecorded: true };
    const gh = githubOf(project);
    const pull = await gh.pull(number);
    if (!(pull.labels ?? []).some((l) => l.name === qa.label)) return { unrecorded: true };
    const tested = state.sessions.some((s) => isQa(s) && s.number === number && onProject(s, project) && s.qa.sha === pull.head.sha);
    if (tested) return { unrecorded: true };
    // The label already posted the Waiting check: a review that does not approve the head adds nothing.
    if (!(await reviewApproved({ project, gates, gh, number, sha: pull.head.sha })).approved) return { unrecorded: true };
    const login = await gh.labeledBy(number, qa.label);
    if (!login) {
      console.log('fleet: QA after review skipped, no one added the label', { number, ...projectField(project) });
      return { outcome: 'ignored', reason: 'could not tell who added the QA label' };
    }
    return startQa({ project, gates, number, login, why: 'review', pull });
  }

  // The checks a person starting QA passes, then the session. A project with a review waits for it to approve the
  // head commit, as QA in the repo's CI does: the label posts a neutral `Waiting` check, which the brief reads as no result.
  async function startQa({ project, gates, number, login, why, pull: known = null }) {
    const { qa } = gates;
    const gh = githubOf(project);
    const ignored = (reason) => {
      console.log('fleet: QA not started', { number, login, why, reason, ...projectField(project) });
      return { outcome: 'ignored', reason };
    };
    // A person who added the label must pass the identity checks. A label the console's own App added (qa.autoLabel)
    // stands for the pull request's author, on a same-repo head, on the team key when the author fails the checks.
    let teamKeyWhy = null;
    let owner = null;
    const appLogin = ownApp()?.login ?? null;
    if (qa.autoLabel && appLogin && login === appLogin) {
      const autoPull = known ?? await gh.pull(number);
      if (autoPull.head?.repo?.full_name && autoPull.head.repo.full_name !== project.repo) return ignored('the pull request is from a fork');
      owner = pullOwner(project, autoPull, number);
      login = owner.login;
      teamKeyWhy = await teamKeyReason(login);
      console.log('fleet: QA label added by the console, run as the author', { number, login, teamKey: Boolean(teamKeyWhy), ...projectField(project) });
    } else {
      if (!(await gh.canWrite(login))) return ignored('no write access to the repo');
      if (people && !(await people.check(login))) return ignored('the GitHub name was another account\'s when last used here');
      if (members && !members.hasGithubSessions(login)) return ignored(`${login} cannot start sessions from GitHub`);
    }
    const route = routeQa({ sessions: state.sessions.filter((s) => onProject(s, project)), number });
    if (route.action === 'ignore') return ignored(route.reason);
    if (runsElsewhere(gates, project, number, 'qa', owner)) return ignored(owner?.elsewhere ? 'another console\'s session opened it' : 'pullRequests.runsOn names another console');
    const pull = known ?? await gh.pull(number);
    if (pull.state !== 'open') return ignored('the pull request is not open');
    if (gates.review) {
      const verdict = await reviewApproved({ project, gates, gh, number, sha: pull.head.sha });
      if (!verdict.approved) {
        await safely('QA waiting check', () => gh.createCheckRun({
          sha: pull.head.sha, name: qa.check, conclusion: 'neutral', title: 'Waiting for the review to approve this commit',
          summary: 'QA runs here once the review approves the pull request\'s latest commit.',
        }));
        console.log('fleet: QA waiting for the review', { number, login, verdict: verdict.state, ...projectField(project) });
        return { outcome: 'waiting', reason: 'the review has not approved the latest commit' };
      }
    }
    const blocked = await projectBlocker(project);
    if (blocked) return ignored(blockerText(blocked));
    // One QA comment per pull request: a later run writes over the last one's.
    const commentId = state.sessions.filter((s) => isQa(s) && s.number === number && onProject(s, project) && s.qa.commentId).at(-1)?.qa.commentId ?? null;
    const session = await createSession({
      kind: 'pr', number, title: `QA: ${pull.title}`, startedBy: login, trigger: 'qa', branch: pull.head.ref, project,
      qa: {
        base: pull.base.ref, sha: pull.head.sha, heading: qa.heading, check: qa.check, commentId, ...(teamKeyWhy ? { teamKey: true } : {}),
        // A repo whose recordings are public (qa.recordings) gets its run's videos at names only this secret opens.
        ...(qa.recordings === 'public' ? { share: newRecordingSecret() } : {}),
      },
    });
    // A run refused at its start (no Claude to run on) already wrote its comment saying so.
    if (session.noClaude) {
      console.log('fleet: QA not started, no Claude to run on', { id: session.id, number, login, why, reason: session.noClaude.why, ...projectField(project) });
      // The reason may reach the pull request (a held approval released with it): the link, never the starter's settings.
      return { outcome: 'ignored', reason: `it has no Claude to run on. ${noClaudeHint(await consoleUrlOf(project), session.id, config.linkQuery)}`, sessionId: session.id };
    }
    await postQaComment(session, gh, runningComment({ heading: qa.heading, sessionUrl: await qaSessionUrl(session, project) }));
    console.log('fleet: QA session started', { id: session.id, number, login, why, base: pull.base.ref, ...projectField(project) });
    return { outcome: 'started', sessionId: session.id };
  }

  /**
   * A pull request opened or marked ready (qa.autoLabel): the console adds the QA label, once, and the label's own flow
   * runs QA after the review approves. Someone who removes the label opts the pull request out.
   * @param {{number: number, project?: string|null}} args
   */
  async function qaAutoLabel({ number, project: projectName = null }) {
    const project = projectOfEvent(projectName);
    const gates = project ? await pullRequests(project.name) : null;
    const qa = gates?.qa;
    if (!qa?.autoLabel || qa.runner !== 'woodshed') return { unrecorded: true };
    const gh = githubOf(project);
    const pull = await gh.pull(number);
    // The label's author is whose QA it is: another console's would read to the one that runs it as a stranger's.
    if (runsElsewhere(gates, project, number, 'qa label', pullOwner(project, pull, number))) return { unrecorded: true };
    if (pull.state !== 'open' || pull.draft || (pull.labels ?? []).some((l) => l.name === qa.label)) return { unrecorded: true };
    if (pull.head?.repo?.full_name && pull.head.repo.full_name !== project.repo) return { unrecorded: true };
    await gh.addLabel(number, qa.label);
    console.log('fleet: QA label added', { number, label: qa.label, ...projectField(project) });
    return { outcome: 'labelled' };
  }

  async function qaSessionUrl(session, project) {
    const publicUrl = await consoleUrlOf(project);
    return publicUrl ? sessionLink(publicUrl, session.id, config.linkQuery) : null;
  }

  async function postQaComment(session, gh, body) {
    const { commentId } = session.qa;
    if (commentId) {
      const updated = await safely('QA comment', async () => { await gh.updateComment(commentId, body); return true; });
      if (updated) return;
    }
    const posted = await safely('QA comment', () => gh.comment(session.number, body));
    if (!posted) return;
    update(session, { qa: { ...session.qa, commentId: posted } });
    if (state.github) state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
    store.save();
  }

  /**
   * One of a QA session's videos, sent before its report: kept where the provider keeps files (qaRecordings.mjs) for
   * the QA comment to link, behind the console's sign-in. Throws when the store refuses it.
   * @param {object} session
   * @param {Buffer} video  WebM
   * @returns {Promise<{n: number}>}  its number in the run
   */
  async function qaVideo(session, video) {
    if (!qaRecordings) throw new Error('this console keeps no QA recordings');
    const videos = session.qa.videos ?? [];
    const n = videos.length + 1;
    await qaRecordings.saveVideo(session.id, n, video);
    update(session, { qa: { ...session.qa, videos: [...videos, { n, bytes: video.length }] } });
    console.log('fleet: QA video saved', { id: session.id, number: session.number, n, bytes: video.length });
    return { n };
  }

  /**
   * A QA run's log (POST /qa-log): how each of its claude passes ended and the steps the run took, kept on the session
   * for the console's page to show (GET /api/sessions/<id>/qa-log) whether or not the run ever got to its report. It holds
   * what claude and its tools printed, so only an admin or the person who started the run reads it.
   * @param {object} session
   * @param {string} text
   */
  function qaLog(session, text) {
    update(session, { qa: { ...session.qa, log: text } });
    console.log('fleet: QA run log kept', { id: session.id, number: session.number, bytes: Buffer.byteLength(text) });
  }

  /**
   * A review run's log (POST /review-log), kept and read as a QA run's is (qaLog).
   */
  function reviewLog(session, text) {
    update(session, { review: { ...session.review, log: text } });
    console.log('fleet: review run log kept', { id: session.id, number: session.number, bytes: Buffer.byteLength(text) });
  }

  /**
   * The still the QA comment shows, from the run's first video: kept beside the videos at a name nobody can guess, the
   * one part of a recording served without sign-in, since GitHub fetches a comment's images with none.
   * @param {object} session
   * @param {Buffer} png
   */
  async function qaPoster(session, png) {
    if (!qaRecordings) throw new Error('this console keeps no QA recordings');
    const { path: posterPath } = await qaRecordings.savePoster(session.id, png);
    update(session, { qa: { ...session.qa, poster: posterPath } });
    console.log('fleet: QA poster saved', { id: session.id, number: session.number, bytes: png.length });
    return { saved: true };
  }

  /**
   * One of a QA run's screenshots, a test case's last or the one at its failure: kept as the poster is, at a name nobody
   * can guess, for the QA comment to show under its test case. One the comment would not show (no address for it, as
   * qaRecordingLinks decides: a repo whose project file says `consoleLinks: false`, or a console with none) is not
   * kept, since it would still open with no sign-in for 14 days; the session then sends no more.
   * @param {object} session
   * @param {Buffer} png
   * @param {string} name  `TC-<n>-final`, `TC-<n>-FAILED`, or an edge case's `EC-<n>-…` (qaSessions.QA_SCREENSHOT_NAME_RE)
   * @returns {Promise<{saved: true}|{saved: false, why: string}>}
   */
  async function qaScreenshot(session, png, name) {
    if (!qaRecordings) throw new Error('this console keeps no QA recordings');
    if (!(session.qa.share ? config.publicUrl : await consoleUrlOf(projectFor(config, session)))) {
      console.log('fleet: QA screenshot not kept, the comment shows none', { id: session.id, number: session.number, name });
      return { saved: false, why: 'the QA comment on this repo names no console address, so it shows no screenshot' };
    }
    const { path: shotPath } = await qaRecordings.savePoster(session.id, png);
    update(session, { qa: { ...session.qa, screenshots: [...(session.qa.screenshots ?? []), { name, path: shotPath, bytes: png.length }] } });
    console.log('fleet: QA screenshot saved', { id: session.id, number: session.number, name, bytes: png.length });
    return { saved: true };
  }

  // The links a QA comment gives its recordings, on the console's public address; none without one. A public run's
  // (qa.share) open with no sign-in, so they name the console even where the project file says `consoleLinks: false`:
  // they are what its repo asked to show, and open nothing else there.
  async function qaRecordingLinks(session, project) {
    const { share } = session.qa;
    const base = share ? config.publicUrl : await consoleUrlOf(project);
    if (!base) return { videos: [], poster: null, open: false, screenshots: [] };
    const screenshots = (session.qa.screenshots ?? []).map((s) => ({ name: s.name, url: `${base}${s.path}` }));
    if (!session.qa.videos?.length) return { videos: [], poster: null, open: false, screenshots };
    const pathOf = (n) => (share ? qaPublicVideoPath(session.id, share, n) : qaVideoPath(session.id, n));
    return {
      videos: session.qa.videos.map((v) => ({ url: `${base}${pathOf(v.n)}`, bytes: v.bytes })),
      poster: session.qa.poster ? `${base}${session.qa.poster}` : null,
      open: Boolean(share),
      screenshots,
    };
  }

  /**
   * A public run's video, for anyone with its name (GET /qa-video/…): the session its id names, if its secret matches.
   * @returns {object|null}  the session, or null for a name that opens nothing
   */
  function publicQaVideo(id, secret, n) {
    const session = find(id);
    return session && isQa(session) && opensPublicVideo(session, { secret, n }) ? session : null;
  }

  /**
   * A QA session's report (POST /qa-report): written into the pull request's QA comment, then the session stops.
   * @param {object} session
   * @param {{verdict: {conclusion: string, title: string, status: string, total: number}, report: string, sha: string,
   *   costUsd: number|null}} result  from parseQaReport
   */
  async function qaFinished(session, { verdict, report, sha, costUsd }) {
    const project = projectFor(config, session);
    const gh = githubOf(project);
    const sessionUrl = await qaSessionUrl(session, project);
    const { videos, poster, open, screenshots } = await qaRecordingLinks(session, project);
    await postQaComment(session, gh, finishedComment({ heading: session.qa.heading, verdict, report, sessionUrl, videos, poster, open, screenshots }));
    // The check carries the report too: sessions comment as the App, but cannot post a check, so the brief reads it here.
    // The session runs the pull request's code, which can send any commit: only this pull request's gets a check.
    const ours = sha === session.qa.sha || sha === (await safely('QA pull request', () => gh.pull(session.number)))?.head?.sha;
    if (!ours) console.warn('fleet: QA check skipped, not the pull request\'s commit', { id: session.id, number: session.number, reported: sha, started: session.qa.sha });
    const checkUrl = ours ? await safely('QA check', () => gh.createCheckRun({
      sha, name: session.qa.check ?? 'QA', conclusion: verdict.conclusion, title: verdict.title,
      summary: `${verdict.status}\n\n${videos.length ? `${videoLine(videos, null, open)}\n\n` : ''}${report}`.trim(), detailsUrl: sessionUrl, externalId: session.id,
    })) : null;
    update(session, { qa: { ...session.qa, conclusion: verdict.conclusion, title: verdict.title, testedSha: sha, costUsd } });
    console.log('fleet: QA finished', { id: session.id, number: session.number, conclusion: verdict.conclusion, total: verdict.total, costUsd, checkPosted: Boolean(checkUrl) });
    // Only the commit this session was started on: a report naming another sha did not test what that approval waits for.
    if (sha === session.qa.sha) {
      await releaseApprovalWithQaResult(project, session.number, sha, verdict);
    }
    // In the background: the session waits on this reply, and the stop saves its home through it first.
    stop(session, `QA finished: ${verdict.title}`)
      .catch((err) => console.warn('fleet: stopping a finished QA session failed', { id: session.id, message: firstLine(err) }))
      // A commit the review approved while this one ran was turned away as already running: it runs now.
      .then(() => safely('QA of a commit approved meanwhile', () => qaAfterReview({ number: session.number, project: project.name })));
  }

  /**
   * A pull request whose review runs in a session (pullRequests.review.runner: woodshed): when its head commit carries
   * the review's rerun tag or one of its aliases, or was pushed over the review's approval and dismissed it (approvalDismissed), and no
   * session has reviewed that commit, a review session starts, as the pull request's author. Once for each commit. Cheap to call on any pull request change: it returns early unless the runner is
   * `woodshed`.
   * @param {{number: number, project?: string|null}} args
   */
  async function reviewOnTag({ number, project: projectName = null }) {
    const project = projectOfEvent(projectName);
    const gates = project ? await reviewGates(project.name) : null;
    const review = gates?.review;
    if (!review || review.runner !== 'woodshed') return { unrecorded: true };
    const gh = githubOf(project);
    const pull = await gh.pull(number);
    if (pull.state !== 'open' || pull.draft) return { unrecorded: true };
    if (state.sessions.some((s) => isReview(s) && s.number === number && onProject(s, project) && s.review.sha === pull.head.sha)) return { unrecorded: true };
    if (review.rerun) {
      const message = await safely('review head commit', () => gh.commitMessage(pull.head.sha));
      const tagged = [review.rerun, ...(review.rerunAliases ?? [])].some((tag) => message?.includes(tag));
      if (!tagged && !(await approvalDismissed(project, gh, number, pull.head.sha))) return { unrecorded: true };
    }
    const owner = pullOwner(project, pull, number);
    return startReview({ project, gates, number, login: owner.login, owner, pull });
  }

  /**
   * Whether the review's own last verdict on this pull request was an approval of an older commit, which GitHub now
   * shows dismissed: a push to a repo that dismisses stale approvals took it away. Such a push is reviewed tag or not,
   * since nothing else gives the approval back and git's own merge message carries no tag (#333, #334). A fix after
   * changes were asked for, or a push to a repo that keeps stale approvals, still waits for the tag.
   */
  async function approvalDismissed(project, gh, number, head) {
    const last = state.sessions.filter((s) => isReview(s) && s.number === number && onProject(s, project) && s.review.conclusion && s.review.posted).at(-1);
    if (last?.review.conclusion !== 'APPROVE' || last.review.sha === head) return false;
    const reviews = await safely('reviews of the pull request', () => gh.reviews(number));
    const dismissed = Boolean(reviews?.some((r) => r.commit_id === last.review.sha && r.state === 'DISMISSED'));
    if (dismissed) console.log('fleet: the review\'s approval was dismissed by a push, reviewing it again', { number, approved: last.review.sha, head, ...projectField(project) });
    return dismissed;
  }

  /**
   * A review its author asks for (`woodshed review start`, POST /api/my/pulls/<number>/review): the same review
   * session a tagged commit starts (reviewOnTag), on the pull request's head as it is now, tag or not. Only the author
   * may ask, since it runs on their own sign-ins and their choice on My settings, and only where the project's review
   * runs in a session. A head a review session gave its verdict on, or is reviewing, answers with that session; one whose
   * review failed, was stopped with no verdict, or whose verdict GitHub did not take may be asked again. An explicit
   * rerun can also review a head with a posted verdict. One ask at a
   * time for each pull request, and one start (startReview), so two at once cannot both start a session.
   * @param {{project: object, number: number, login: string, rerun?: boolean}} args
   * @returns {Promise<{outcome: 'started'|'running'|'reviewed', sessionId: string}|{outcome: 'refused', status: number, reason: string}>}
   */
  async function reviewOnDemand({ project, number, login, rerun = false }) {
    const key = `${project.name}#${number}`;
    if (askingReview.has(key) || startingReview.has(key)) {
      console.log('fleet: review asked for, refused', { number, login, reason: 'already being asked for', ...projectField(project) });
      return { outcome: 'refused', status: 409, reason: `a review of #${number} is being started already: try again in a moment` };
    }
    askingReview.add(key);
    try {
      return await askReview({ project, number, login, rerun });
    } finally {
      askingReview.delete(key);
    }
  }

  async function askReview({ project, number, login, rerun }) {
    const refused = (status, reason) => {
      console.log('fleet: review asked for, refused', { number, login, reason, ...projectField(project) });
      return { outcome: 'refused', status, reason };
    };
    // The review the fleet runs by: the project file's, or every repo's default where it names none (reviewGates,
    // defaultReview.mjs). Refused only where the file itself chooses another runner, or runsOn another console.
    const gates = await reviewGates(project.name);
    const runner = gates?.review?.runner ?? null;
    if (runner !== 'woodshed') {
      return refused(409, `${project.repo}'s project file runs its review in ${runner === 'actions' ? 'GitHub Actions' : runner}, not in this console: its pullRequests.review chooses that runner`);
    }
    const gh = githubOf(project);
    let pull;
    try {
      pull = await gh.pull(number);
    } catch (err) {
      return refused(/\b404\b|Not Found/.test(firstLine(err)) ? 404 : 502, `pull request #${number} on ${project.repo} was not read: ${firstLine(err)}`);
    }
    if (!pull?.head?.sha) return refused(404, `no pull request #${number} on ${project.repo}`);
    const owner = pullOwner(project, pull, number);
    if (owner.login !== login) return refused(403, `#${number} is not your pull request: only its author asks for its review, which runs on their sign-ins`);
    if (runsElsewhere(gates, project, number, 'review', owner)) {
      return refused(409, `${project.repo}'s pullRequests.runsOn names another console (${gates.runsOn}), which runs its reviews`);
    }
    if (pull.state !== 'open') return refused(409, `#${number} is not open`);
    if (pull.draft) return refused(409, `#${number} is a draft: mark it ready for review first`);
    // The held approval can still submit a verdict after its review session stopped.
    const releaseKey = heldApprovalKey(project, number, pull.head.sha);
    if (rerun && (publishingHeldApprovals.has(releaseKey) || heldApproval(project, number, pull.head.sha))) {
      return refused(409, `a review of #${number} is waiting for its QA verdict to be posted: try again once it finishes`);
    }
    const done = state.sessions.filter((s) => isReview(s) && s.number === number && onProject(s, project) && s.review.sha === pull.head.sha
      && (ACTIVE_STATUSES.has(s.status) || (!rerun && s.review.conclusion && s.review.posted !== false))).at(-1);
    if (done) {
      const outcome = ACTIVE_STATUSES.has(done.status) ? 'running' : 'reviewed';
      console.log('fleet: review asked for', { number, login, outcome, id: done.id, ...projectField(project) });
      return { outcome, sessionId: done.id };
    }
    const started = await startReview({ project, gates, number, login, owner, pull });
    if (started.outcome !== 'started') return refused(409, started.reason);
    console.log('fleet: review asked for', { number, login, outcome: 'started', id: started.sessionId, ...projectField(project) });
    return started;
  }

  // Pull requests whose review is being asked for by hand (reviewOnDemand) or started (startReview), by project and
  // number: a tagged commit's start and an ask that overlap start one session, not two.
  const askingReview = new Set();
  const startingReview = new Set();

  // The review runs as a session (pullRequests.review.runner: woodshed) instead of the Actions workflow: the
  // `[woodshed-review]` tag on the head commit starts it, session/review.sh runs the review, and the console submits
  // the verdict and the Merge risk check here (reviewFinished), as its own App. One review session per commit.
  const skipKey = (project, number) => `${project?.name ?? ''}#${number}`;

  /**
   * Whether this pull request's author chose no code review (or nothing could run one) at its last review: then what
   * waits for a review, the Slack post and QA, goes on without it. A later review that runs clears it.
   */
  function reviewSkipped(projectName, number) {
    return Boolean(state.reviewSkips?.[`${projectName ?? ''}#${number}`]);
  }

  /** The project's pull request gates, without the review for a pull request whose review was skipped. */
  async function gatesFor(projectName, number) {
    const gates = await pullRequests(projectName);
    if (!gates?.review || number == null || !reviewSkipped(projectName ?? defaultProject(config).name, number)) return gates;
    return { ...gates, review: null };
  }

  async function startReview(args) {
    const key = `${args.project.name}#${args.number}`;
    // A tagged commit's start goes on while an ask only reads GitHub, and is never dropped for one: whichever reaches
    // here second finds the other's session (`already running`) or waits out this guard's few reads.
    if (startingReview.has(key)) {
      console.log('fleet: review not started', { number: args.number, login: args.login, reason: 'a review of it is being started already', ...projectField(args.project) });
      return { outcome: 'ignored', reason: 'a review of it is being started already' };
    }
    startingReview.add(key);
    try {
      return await startReviewNow(args);
    } finally {
      startingReview.delete(key);
    }
  }

  async function startReviewNow({ project, gates, number, login, owner = null, pull: known = null }) {
    const { review, mergeRisk } = gates;
    const gh = githubOf(project);
    const ignored = (reason) => {
      console.log('fleet: review not started', { number, login, reason, ...projectField(project) });
      return { outcome: 'ignored', reason };
    };
    if (runsElsewhere(gates, project, number, 'review', owner)) return ignored(owner?.elsewhere ? 'another console\'s session opened it' : 'pullRequests.runsOn names another console');
    const pull = known ?? await gh.pull(number);
    if (pull.state !== 'open' || pull.draft) return ignored('the pull request is not open, or is a draft');
    // The session runs on the author's Claude plan only when they pass the label trigger's identity checks: a reused
    // handle must not spend the old person's token, and only someone set up for sessions runs on their plan. Failing them
    // still gets a review, on the team key. A bot author (a pull request a session opened) has no plan.
    const teamKeyWhy = await teamKeyReason(login);
    if (teamKeyWhy) console.log('fleet: review runs on the team key', { number, login, why: teamKeyWhy, ...projectField(project) });
    // The head must be a branch in the repo, never a fork, as the Actions review requires too.
    if (pull.head?.repo?.full_name && pull.head.repo.full_name !== project.repo) return ignored('the pull request is from a fork');
    if (state.sessions.some((s) => isReview(s) && s.number === number && onProject(s, project) && ACTIVE_STATUSES.has(s.status))) {
      return ignored('a review session is already running on it');
    }
    const commentId = state.sessions.filter((s) => isReview(s) && s.number === number && onProject(s, project) && s.review.commentId).at(-1)?.review.commentId ?? null;
    // The author's choice and own sign-ins only for someone who passed the same checks as their Claude plan; never a
    // bot's. Anyone else's review runs the most the team keys can.
    const ownLogin = teamKeyWhy || login.endsWith('[bot]') ? null : login;
    const { agents, choice = null, models = null, leftOut = [], codexLogin = null, codexVia = null, codexAccount = null, codexTeamKey = false, ownSignIns = null, why: agentsWhy, keysUnread = false, expanded = true } = reviewAgents
      ? await reviewAgents.forReview({ login: ownLogin }) : { agents: ['claude'], why: null };
    if (agentsWhy) console.warn('fleet: review runs other than the author chose', { number, login, choice, agents, why: agentsWhy, ...projectField(project) });
    if (!agents.length && choice !== 'none' && keysUnread) {
      // Nothing to run only because the team keys could not be read: no review was chosen, so nothing is skipped, and
      // what waits for a review keeps waiting. The next commit with the review tag tries again.
      return ignored('the team keys could not be read, so whom to review with is not known');
    }
    if (!agents.length) {
      // No review: what waits for one (the Slack post, QA) goes on without it for this pull request (reviewSkipped).
      state.reviewSkips = { ...state.reviewSkips, [skipKey(project, number)]: { login, sha: pull.head.sha, at: nowIso(), why: choice === 'none' ? 'the author chose no review' : 'nothing can run a review' } };
      store.save();
      return ignored(choice === 'none' ? 'the author chose no code review' : 'no team key and no sign-in of the author\'s can run a review');
    }
    if (state.reviewSkips?.[skipKey(project, number)]) {
      const { [skipKey(project, number)]: _dropped, ...rest } = state.reviewSkips;
      state.reviewSkips = rest;
    }
    const session = await createSession({
      kind: 'pr', number, title: `Review: ${pull.title}`, startedBy: login, trigger: 'review', branch: pull.head.ref, project,
      review: {
        base: pull.base.ref, sha: pull.head.sha, heading: review.heading, author: review.author ?? null, check: mergeRisk?.check ?? null, commentId,
        agents, ...(leftOut.length ? { leftOut: leftOut.map(({ agent }) => ({ agent })) } : {}), ...(codexLogin ? { codexLogin } : {}), ...(codexVia ? { codexVia } : {}), ...(codexAccount ? { codexAccount } : {}),
        ...(codexTeamKey ? { codexTeamKey: true } : {}),
        // Whose sign-in a Grok Build or OpenCode reviewer runs on, and how: never the sign-in itself, which the console's
        // proxy reads at each call (reviewAgentProxy.mjs).
        ...(ownSignIns ? { ownSignIns } : {}),
        ...(models ? { models } : {}),
        ...(teamKeyWhy ? { teamKey: true } : {}),
      },
    });
    console.log('fleet: review session started', {
      id: session.id, number, login, base: pull.base.ref, agents, choice: choice ?? (expanded ? 'every reviewer that can run' : 'Claude Code and Codex, as before'),
      codex: agents.includes('codex') ? (codexLogin ? `own ${codexVia === 'chatgpt' ? 'ChatGPT login' : 'key'}` : 'team key') : null,
      ...(ownSignIns?.grok ? { grok: `own ${ownSignIns.grok.via === 'login' ? 'login' : 'key'}` } : {}),
      ...(ownSignIns?.opencode ? { opencode: `own ${ownSignIns.opencode.provider} key` } : {}),
      ...(ownSignIns?.antigravity ? { antigravity: 'own login' } : {}),
      ...projectField(project),
    });
    update(session, { review: { ...session.review, runningPosted: true } });
    await postReviewComment(session, gh, reviewRunningComment({ sessionUrl: await qaSessionUrl(session, project), agents, leftOut, codexTeamKey }));
    return { outcome: 'started', sessionId: session.id };
  }

  // A repo connected to several consoles names the one that does its automatic work (label and comment sessions,
  // review, QA) in pullRequests.runsOn, by the login its App acts as, and after a slash which of that App's consoles
  // (config.runsOnName), for a host that runs several on one App. The others still start sessions by hand.
  function runsElsewhere(gates, project, number, what, owner = null) {
    if (owner?.own) return false;
    if (owner?.elsewhere) return true;
    const runsOn = gates?.runsOn ?? null;
    if (!runsOn) return false;
    const login = ownApp()?.login ?? null;
    const [app, name = null] = runsOn.split('/');
    if (login === app && (name === null || name === (config.runsOnName ?? null))) return false;
    console.log('fleet: skipped, pullRequests.runsOn names another console', { number, what, runsOn, login, name: config.runsOnName ?? null, ...projectField(project) });
    return true;
  }

  // Each console runs review and QA of the pull requests its own sessions opened, as the person who started the session,
  // on their plan; every other console leaves them alone. The App that opened one is its author, and has no plan.
  // Its branch finds the session too, since GitHub can announce the pull request before the session reports its URL.
  // A bot-authored session branch this console has no session for is another console's (consoles may share one App), and
  // is skipped: a branch name can only make a console skip, never spend someone's plan.
  function pullOwner(project, pull, number) {
    const author = pull.user?.login ?? '';
    const branch = pull.head?.ref ?? '';
    const appLogin = ownApp()?.login ?? null;
    const sessionBranch = branch.startsWith(SESSION_BRANCH_PREFIX);
    if (!author.endsWith('[bot]') || !(author === appLogin || sessionBranch)) return { login: author };
    const opener = author === appLogin ? state.sessions
      .filter((s) => !isQa(s) && !isReview(s) && onProject(s, project) && (pullNumber(s.prUrl) === number || (branch && s.branch === branch))).at(-1) : null;
    const starter = opener?.startedBy ?? null;
    // A workflow's issue session is this console's, and nobody's: its pull request is reviewed as the App's own.
    if (starter?.startsWith('workflow:')) return { login: author, own: true };
    if (starter && !starter.endsWith('[bot]')) {
      console.log('fleet: pull request opened by a session, run as its starter', { number, sessionId: opener.id, starter, ...projectField(project) });
      return { login: starter, own: true };
    }
    if (sessionBranch) {
      console.log('fleet: pull request opened by another console\'s session, left to it', { number, author, found: Boolean(opener), ...projectField(project) });
      return { login: author, elsewhere: true };
    }
    console.log('fleet: pull request opened by the App, no session starter to stand for', { number, found: Boolean(opener), ...projectField(project) });
    return { login: author };
  }

  async function teamKeyReason(login) {
    if (login.endsWith('[bot]')) return null;
    if (people && !(await people.check(login))) return 'the GitHub name was another account\'s when last used here';
    if (members && !members.hasGithubSessions(login)) return 'cannot start sessions from GitHub';
    return null;
  }

  /**
   * A review session's result (POST /review-report): the console submits the formal review and the Merge risk check as
   * its App, then the session stops. A null conclusion (the session wrote no verdict) submits nothing and only stops it.
   * @param {object} session
   * @param {{conclusion: 'APPROVE'|'REQUEST_CHANGES'|'COMMENT'|null, summary: string, comment: string, agents?: string[]|null,
   *   mergeRisk: {tier: string|null, reason: string, summary: string}, sha: string, costUsd: number|null}} result
   */
  async function reviewFinished(session, { conclusion, summary, comment, mergeRisk, inlineComments = [], resolved = [], sha, costUsd, agents, why = '' }) {
    const project = projectFor(config, session);
    const gh = githubOf(project);
    const hold = conclusion === 'APPROVE' && await qaWillRun(project, session.number);
    const scheduled = session.review.agents;
    const heading = reviewHeading(session.review.heading, agents ?? (scheduled?.length === 1 ? scheduled : null));
    // The console's own sentences for a reviewer it left out and for Codex on the team key, never the session's
    // (reviewSessions.mjs reviewNotes).
    const note = reviewNotes(session.review, { consoleUrl: session.review.leftOut?.length || session.review.codexTeamKey ? await consoleUrlOf(project) : null });
    if (note) {
      summary = [summary, note].filter(Boolean).join('\n\n');
      if (comment) comment = `${comment}\n\n${note}`;
    }
    // A verdict the reviewer App cannot submit (not installed on the repo) lands as a plain comment: say so, with the step.
    // reviewSetup is the readiness check's missing steps, so the note and `woodshed review status` never disagree.
    const setup = conclusion && reviewSetup ? await safely('reviewer App setup', () => reviewSetup(project)) : null;
    const setupNote = notFormalReviewNote(setup?.filter((m) => m.key === 'reviewer-installed'));
    if (setupNote) {
      console.warn('fleet: review will not be a formal review, the reviewer App is not installed', { id: session.id, number: session.number, ...projectField(project) });
      comment = `${comment || reviewDoneComment({ conclusion, tier: mergeRisk?.tier ?? null, leftOut: session.review.leftOut, codexTeamKey: session.review.codexTeamKey })}\n\n${setupNote}`;
    }
    const ours = conclusion ? await submitReview(session, gh, { conclusion, heading, summary, comment, mergeRisk, inlineComments, sha, hold }) : false;
    if (ours && conclusion === 'APPROVE' && !hold) await resolveFixedThreads(session, gh, resolved);
    if (!conclusion) {
      console.warn('fleet: review session wrote no verdict, nothing submitted', { id: session.id, number: session.number, why });
      await postReviewEnded(session, project, why ? `the session wrote no verdict (${why.replace(/[;\s]+$/, '')})` : 'the session wrote no verdict');
    } else if (!comment && session.review.runningPosted && session.review.commentId) {
      console.log('fleet: review wrote no comment, its running comment closed', { id: session.id, number: session.number, conclusion });
      await postReviewComment(session, gh, reviewDoneComment({ conclusion, tier: mergeRisk?.tier ?? null, leftOut: session.review.leftOut, codexTeamKey: session.review.codexTeamKey }));
    }
    const held = hold && ours ? { sha, heading, summary, inlineComments, resolved } : null;
    // `posted`: GitHub took the verdict (or the console holds it for QA), which an ask for the same head stands on.
    update(session, { review: { ...session.review, conclusion, reported: true, reportedAgents: agents?.length ? agents : null, reviewedSha: sha, costUsd, held, posted: Boolean(ours), tier: mergeRisk?.tier ?? null } });
    console.log('fleet: review finished', { id: session.id, number: session.number, conclusion, tier: mergeRisk?.tier ?? null, costUsd, posted: ours, held: Boolean(held) });
    stop(session, conclusion ? `Review finished: ${conclusion}` : 'Review finished without a verdict')
      .catch((err) => console.warn('fleet: stopping a finished review session failed', { id: session.id, message: firstLine(err) }));
    // Nothing went to GitHub, so no review webhook comes: QA starts from the held approval here. When it cannot start,
    // the approval goes out now with the reason, or the pull request would wait for an approval that never comes. A QA
    // run already going on it picks this commit up when it finishes (qaFinished).
    if (!held) return;
    const qa = await safely('QA after a held approval', () => qaAfterReview({ number: session.number, project: project.name }));
    const pending = qa?.outcome === 'started' || (qa?.outcome === 'ignored' && qa.reason === QA_ALREADY_RUNNING);
    if (pending) return;
    // QA runs once per commit after approval. A code review of that commit again must carry its existing QA result.
    const completed = state.sessions.findLast((s) => isQa(s) && s.number === session.number && onProject(s, project)
      && s.qa.sha === sha && s.qa.testedSha === sha && s.qa.conclusion);
    if (completed) {
      await releaseApprovalWithQaResult(project, session.number, sha, completed.qa);
      return;
    }
    const reason = qa?.reason ?? 'no QA session could start';
    console.warn('fleet: held approval released, QA did not start', { id: session.id, number: session.number, reason });
    await safely('held approval without QA', () => releaseHeldApproval(project, session.number, { sha, failed: false, qaLine: `QA did not start: ${reason}.` }));
  }

  // QA runs on this pull request here (pullRequests.qa.runner: woodshed, and it carries the QA label), so the review's
  // APPROVE waits for it: "Approved" on GitHub then means reviewed and tested, in any repo, with no branch rule needed.
  async function qaWillRun(project, number) {
    const qa = (await pullRequests(project.name))?.qa;
    if (!qa || qa.runner !== 'woodshed') return false;
    const pull = await safely('QA label of the reviewed pull request', () => githubOf(project).pull(number));
    return (pull?.labels ?? []).some((l) => l.name === qa.label);
  }

  // The review approved this commit: on GitHub, or held for QA (reviewFinished).
  function heldApproval(project, number, sha) {
    return state.sessions.filter((s) => isReview(s) && s.number === number && onProject(s, project) && s.review.held?.sha === sha).at(-1) ?? null;
  }

  async function reviewApproved({ project, gates, gh, number, sha }) {
    if (heldApproval(project, number, sha)) return { approved: true, state: 'held for QA' };
    if (reviewSkipped(project?.name ?? null, number)) return { approved: true, state: 'no review, by the author\'s choice' };
    const verdict = reviewVerdict(await gh.reviews(number), gates.review);
    return { approved: verdict?.state === 'APPROVED' && verdict.commit_id === sha, state: verdict?.state ?? null };
  }

  /**
   * QA finished on a commit whose approval was held for it: the approval goes to GitHub with QA's result in it, or, when
   * QA failed, the verdict becomes REQUEST_CHANGES. Not when the head moved since: that commit gets its own review.
   */
  /**
   * A QA run that ended without its report (paused when idle or at its lifetime, stopped by someone, or failed to
   * start) never reaches qaFinished, so the approval its review holds for it would wait for good. Once it has ended,
   * that approval goes out saying QA did not finish, unless another QA run on the same commit is still going, which
   * will report on it. A commit approved meanwhile, while this run held QA, gets its own run, as qaFinished starts it.
   * Checked once per run, on a tick.
   * @param {object} session
   */
  async function qaEndedUnreported(session) {
    if (!isQa(session) || session.qa.conclusion || session.qa.endChecked) return;
    if (session.status !== 'stopped' && session.status !== 'failed') return;
    const project = projectFor(config, session);
    const { sha } = session.qa;
    const same = (s) => s !== session && isQa(s) && s.number === session.number && onProject(s, project);
    if (state.sessions.some((s) => same(s) && s.qa.sha === sha && (ACTIVE_STATUSES.has(s.status) || s.status === 'stopping'))) return;
    update(session, { qa: { ...session.qa, endChecked: true } });
    const holding = state.sessions.filter((s) => isReview(s) && s.number === session.number && onProject(s, project) && s.review.held);
    if (!holding.length) return;
    // No Claude to run on: the card's reason names the starter's own settings, and this goes on the pull request.
    const reason = session.noClaude
      ? `it had no Claude to run on. ${noClaudeHint(await consoleUrlOf(project), session.id, config.linkQuery)}`
      : firstLine(session.stopReason ?? session.error ?? '') || 'it stopped without a report';
    if (heldApproval(project, session.number, sha)) {
      console.log('fleet: held approval released, QA stopped without a report', { id: session.id, number: session.number, sha, reason });
      await releaseHeldApproval(project, session.number, { sha, failed: false, qaLine: `QA did not finish: ${reason}.` });
    }
    if (holding.some((s) => s.review.held?.sha !== sha)) await qaAfterReview({ number: session.number, project: project.name });
  }

  async function releaseApprovalWithQaResult(project, number, sha, { conclusion, title }) {
    const failed = conclusion === 'failure';
    const qaLine = failed ? `The review approved this commit, but QA failed (${title}): see the QA comment.` : `QA: ${title}.`;
    await safely('held approval after QA', () => releaseHeldApproval(project, number, { sha, failed, qaLine }));
  }

  // Claiming a release clears the held record before GitHub answers. Keep reruns blocked through that window too.
  const publishingHeldApprovals = new Set();
  const heldApprovalKey = (project, number, sha) => `${skipKey(project, number)}@${sha}`;

  async function releaseHeldApproval(project, number, { sha, failed, qaLine }) {
    const review = heldApproval(project, number, sha);
    if (!review) return;
    const gh = githubOf(project);
    const { heading = review.review.heading, summary, inlineComments, resolved } = review.review.held;
    const key = heldApprovalKey(project, number, sha);
    publishingHeldApprovals.add(key);
    try {
      update(review, { review: { ...review.review, held: null } });
      const head = (await safely('pull request for a held approval', () => gh.pull(number)))?.head?.sha;
      if (head !== sha) {
        console.log('fleet: held approval dropped, the head moved since', { id: review.id, number, sha, head: head ?? null });
        return;
      }
      const verdict = failed ? 'REQUEST_CHANGES' : 'APPROVE';
      const ok = await sendVerdict(review, gh, { conclusion: verdict, body: `${heading} — ${verdict}\n\n${summary}\n\n${qaLine}`.trim(), inlineComments, sha });
      if (ok && !failed) await resolveFixedThreads(review, gh, resolved);
      console.log('fleet: held approval released', { id: review.id, number, verdict, ok });
    } finally {
      publishingHeldApprovals.delete(key);
    }
  }

  // Only submits when the reviewed commit is still the head: a push since makes the review stale, so it is dropped
  // rather than approving the wrong commit.
  async function submitReview(session, gh, { conclusion, heading, summary, comment, mergeRisk, inlineComments = [], sha, hold = false }) {
    if (comment) await postReviewComment(session, gh, comment);
    const pull = await safely('review pull request', () => gh.pull(session.number));
    if (!pull?.head?.sha) {
      console.warn('fleet: review not submitted, the pull request could not be read', { id: session.id, number: session.number });
      return false;
    }
    if (sha !== pull.head.sha) {
      console.warn('fleet: review not submitted, the head moved since it was reviewed', { id: session.id, number: session.number, reported: sha, head: pull.head.sha });
      return false;
    }
    const body = `${heading} — ${conclusion}\n\n${summary}`.trim();
    const submitted = hold ? true : await sendVerdict(session, gh, { conclusion, body, inlineComments, sha });
    if (hold) console.log('fleet: review approval held until QA finishes', { id: session.id, number: session.number, sha });
    if (mergeRisk?.tier) {
      if (session.review.check) {
        await safely('Merge risk check', () => gh.createCheckRun({
          sha, name: session.review.check, conclusion: 'neutral', title: `${mergeRisk.tier}: ${mergeRisk.reason}`.slice(0, 250),
          summary: `${mergeRisk.summary}\n\n${MERGE_RISK_TIERS}\n\nSet by the AI review. It does not block merging.`.trim(), externalId: session.id,
        }));
      }
      await safely('merge risk label', () => setMergeRiskLabel(gh, session.number, mergeRisk.tier));
    }
    return submitted;
  }

  // The formal review, at `sha`: GitHub refuses it once a push moved the head, rather than approving the wrong commit.
  async function sendVerdict(session, gh, { conclusion, body, inlineComments = [], sha }) {
    // As the reviewer App when there is one: GitHub refuses an approval from the pull request's author, and a pull request
    // a shared session opened is the console App's.
    const asReviewer = Boolean(reviewerApp?.configured());
    const send = (review) => (asReviewer
      ? reviewerApp.submitReview({ repo: projectFor(config, session).repo, number: session.number, event: conclusion, sha, ...review })
      : gh.createReview(session.number, { event: conclusion, sha, ...review }));
    let submitted = await safely('review verdict', () => send({ body, comments: inlineComments }));
    // GitHub refuses the whole review when one comment is on a line the diff does not show: the verdict still goes in,
    // with the comments in its body.
    const folded = submitted === null && inlineComments.length > 0;
    if (folded) submitted = await safely('review verdict without inline comments', () => send({ body: withFoldedComments(body, inlineComments), comments: [] }));
    console.log('fleet: review verdict submitted', {
      id: session.id, number: session.number, as: asReviewer ? 'reviewer App' : 'console App', ok: submitted !== null,
      inlineComments: inlineComments.length, folded,
    });
    // With no reviewer App the gates trust no verdict (reviewLogins.mjs): say so, or a pull request waits with no reason.
    if (!session.review.author) console.warn('fleet: review verdict not counted, no reviewer App and no review.author', { id: session.id, number: session.number });
    return submitted !== null;
  }

  // The label is for people to see at a glance. Anyone who can triage can change it, so the console and any merge rule
  // read the Merge risk check, never the label.
  async function setMergeRiskLabel(gh, number, tier) {
    const name = `merge risk: ${tier.toLowerCase()}`;
    await gh.ensureLabel({ name, color: MERGE_RISK_COLORS[tier], description: 'Set by the AI review' });
    for (const other of Object.keys(MERGE_RISK_COLORS)) {
      if (other === tier) continue;
      await gh.removeLabel(number, `merge risk: ${other.toLowerCase()}`).catch(() => false);
    }
    await gh.addLabel(number, name);
    return true;
  }

  /**
   * After an APPROVE, resolves the review's own open threads that are outdated or that the session found fixed, as the
   * Actions review does, so they block no merge. A person's thread, or an id the session made up, matches nothing.
   */
  async function resolveFixedThreads(session, gh, fixedIds) {
    const own = session.review.author;
    if (!own) return;
    const threads = await safely('review threads', () => gh.reviewThreads(session.number));
    if (!threads) return;
    const fixed = new Set(fixedIds);
    const mine = threads.filter((t) => !t.isResolved && sameAccount(t.author, own));
    const picked = mine.filter((t) => t.isOutdated || fixed.has(t.commentId));
    let resolved = 0;
    for (const t of picked) if (await safely('resolve review thread', () => gh.resolveThread(t.id))) resolved++;
    console.log('fleet: review threads resolved', {
      id: session.id, number: session.number, threads: threads.length, own: mine.length, outdated: mine.filter((t) => t.isOutdated).length,
      given: fixed.size, picked: picked.length, resolved,
    });
  }

  // A review session that stopped or failed before reporting (reviewFinished) would leave its comment saying it is
  // still reviewing. Checked once per run, on a tick.
  async function reviewEndedUnreported(session) {
    if (!isReview(session) || session.review.reported || session.review.endChecked) return;
    if (session.status !== 'stopped' && session.status !== 'failed') return;
    update(session, { review: { ...session.review, endChecked: true } });
    const reason = firstLine(session.stopReason ?? session.error ?? '') || 'it stopped without a report';
    console.log('fleet: review ended without a report', { id: session.id, number: session.number, reason });
    await postReviewEnded(session, projectFor(config, session), reason);
  }

  async function postReviewEnded(session, project, reason) {
    // Only a run that posted its own running comment: an older run's comment id may hold an earlier review.
    if (!session.review.runningPosted || !session.review.commentId) return;
    await postReviewComment(session, githubOf(project), reviewEndedComment({ reason, sessionUrl: await qaSessionUrl(session, project), leftOut: session.review.leftOut, codexTeamKey: session.review.codexTeamKey }));
  }

  async function postReviewComment(session, gh, body) {
    const { commentId } = session.review;
    if (commentId && await safely('review comment', async () => { await gh.updateComment(commentId, body); return true; })) return;
    const posted = await safely('review comment', () => gh.comment(session.number, body));
    if (!posted) return;
    update(session, { review: { ...session.review, commentId: posted } });
    if (state.github) state.github.seenComments = rememberSeen(state.github.seenComments, [posted]);
    store.save();
  }

  /**
   * A GitHub Actions workflow's run reported its result (POST /workflow-report): kept on the session, where the workflow
   * that asked for it reads it (workflowRuns.mjs), and said in its entry's Slack channel, when it names one. Then the session stops.
   * @param {object} session
   * @param {{conclusion: 'success'|'failure'|'error', report: string, costUsd: number|null}} result
   */
  async function workflowFinished(session, { conclusion, report, costUsd }) {
    update(session, { workflow: { ...session.workflow, reported: true, conclusion, report, costUsd } });
    console.log('fleet: workflow run finished', { id: session.id, workflow: session.workflow.file, conclusion, costUsd });
    stop(session, `Workflow run finished: ${conclusion}`)
      .catch((err) => console.warn('fleet: stopping a finished workflow run failed', { id: session.id, message: firstLine(err) }));
    await announceWorkflow(session, { conclusion, report, costUsd });
  }

  // A run that stopped or failed before reporting would leave its Slack channel without a word. Once per run, on a tick.
  async function workflowEndedUnreported(session) {
    if (!isWorkflow(session) || session.workflow.reported || session.workflow.endChecked) return;
    if (session.status !== 'stopped' && session.status !== 'failed') return;
    update(session, { workflow: { ...session.workflow, endChecked: true } });
    const reason = firstLine(session.stopReason ?? session.error ?? '') || 'it stopped without a report';
    console.log('fleet: workflow run ended without a report', { id: session.id, workflow: session.workflow.file, reason });
    // A failed start's error is the launcher's own words, which can name the installation's account: the console alone
    // shows it, as the workflow that asked is told (workflowRuns.mjs).
    const report = session.status === 'failed' ? FAILED_START : `The run ended without a report: ${reason}`;
    await announceWorkflow(session, { conclusion: 'error', report, costUsd: null });
  }

  async function announceWorkflow(session, { conclusion, report, costUsd }) {
    if (!slack?.postWorkflowResult) return;
    const project = projectFor(config, session);
    const publicUrl = await consoleUrlOf(project);
    await safely('workflow result in Slack', () => slack.postWorkflowResult({
      channel: session.workflow.slack ?? null, repo: project.repo, workflow: session.workflow.file, conclusion, costUsd, report,
      runUrl: session.workflow.runUrl, sessionUrl: publicUrl ? sessionLink(publicUrl, session.id, config.linkQuery) : null,
    }));
  }

  /**
   * A session asked for a person in a `Needs a human:` comment on its issue or pull request (the webhooks Lambda queues
   * only the App's own). Its assignee is told in Slack, once for each comment. The console's own such comment, for a
   * pull request that gave up, already sent them a message.
   * @param {{number: number, commentId: number, url?: string|null, body?: string, project?: string}} message
   *   `project` names the project whose repo it is on: the default one when it names none
   */
  async function handleNeedsHuman({ number, commentId, url = null, body = '', project: projectName = null }) {
    if (String(body).includes(GAVE_UP_TEXT)) return { outcome: 'ignored', reason: 'the console\'s own comment, already messaged' };
    const project = projectOfEvent(projectName);
    const session = project && state.sessions
      .filter((s) => !s.owner && !isQa(s) && !isReview(s) && onProject(s, project) && (s.number === number || pullNumber(s.prUrl) === number)).at(-1);
    if (!session) {
      console.log('fleet: a Needs a human comment with no shared session on it', { number, ...(projectName ? { project: projectName } : {}) });
      return { outcome: 'ignored', reason: 'no shared session works on this issue or pull request' };
    }
    if (!claimComment(commentId)) return { outcome: 'duplicate', reason: 'already handled', sessionId: session.id };
    const sent = pings ? await safely('assignee message', () => pings.needsHuman(session, { number, url })) : null;
    console.log('fleet: a session asked for a person', { id: session.id, number, assignee: session.assignee ?? null, told: sent === true });
    return sent === true
      ? { outcome: 'sent', sessionId: session.id }
      : { outcome: 'ignored', sessionId: session.id, reason: session.assignee ? 'the assignee has no Slack link, or Slack refused' : 'the session has no assignee' };
  }

  function webhooksAlive() {
    webhooksAliveAt = now();
  }

  // While webhooks arrive, the poll is only a fallback for a lost delivery and runs every fallbackPollMs.
  function pollIsDue() {
    const webhooksUp = now() - webhooksAliveAt < WEBHOOKS_FRESH_MS;
    if (webhooksUp !== pollingSlowly) {
      pollingSlowly = webhooksUp;
      console.log('fleet: github poll interval changed', { webhooks: webhooksUp, everyMs: webhooksUp ? config.fallbackPollMs : config.pollMs });
    }
    return !webhooksUp || now() - lastPollAt >= config.fallbackPollMs;
  }

  // Each project's repo is polled on its own client: the default's cursors are `state.github`, as before projects, and
  // another's are `state.githubProjects` under its name. GitHub's comment ids are unique across repos, so the one seen
  // list in `state.github` serves them all. The default's name the repo they were read on: on a console that started
  // with no repo, removing the first one added makes the next the default, which must start from now, not from the old
  // repo's last event and replay its own labels. Cursors kept from before they named one are the environment's repo's.
  function cursorsOf(project) {
    if (project.default) {
      const kept = state.github;
      return kept && (!kept.repo || kept.repo.toLowerCase() === project.repo.toLowerCase()) ? kept : null;
    }
    const kept = state.githubProjects?.[project.name];
    return kept && kept.repo.toLowerCase() === project.repo.toLowerCase() ? kept : null;
  }

  // A removed repo's cursors go, so the same name on another repo, or the repo added again, starts from now.
  function dropGoneCursors(projects) {
    for (const name of Object.keys(state.githubProjects ?? {})) {
      const project = projects.find((p) => p.name === name && !p.default);
      if (project && cursorsOf(project)) continue;
      delete state.githubProjects[name];
      store.save();
      console.log('fleet: github cursors dropped, no longer a project', { project: name });
    }
  }

  // Only the project's own client: falling back to the default's would poll the default repo again under another name.
  function pollClientOf(project) {
    if (project.default) return github;
    const gh = githubFor?.(project) ?? null;
    if (!gh && !unpolledProjects.has(project.name)) {
      unpolledProjects.add(project.name);
      console.warn('fleet: project not polled, it has no GitHub client', { project: project.name });
    }
    return gh;
  }

  // The first poll of a repo only records where GitHub is, so a restart or a repo just added never replays history.
  async function startCursors(project, gh) {
    const startedAt = nowIso();
    const cursors = { lastEventId: await gh.latestEventId(), commentsSince: startedAt, notBefore: startedAt };
    // The comments already acted on stay seen: their ids are unique across repos.
    if (project.default) state.github = { repo: project.repo, ...cursors, seenComments: state.github?.seenComments ?? [] };
    else state.githubProjects = { ...state.githubProjects, [project.name]: { repo: project.repo, ...cursors } };
    store.save();
    console.log('fleet: github cursors initialised', { lastEventId: cursors.lastEventId, ...projectField(project) });
  }

  // One project failing leaves the others polled. The default project's failure is still the poll's own, as before
  // projects (`console: github poll failed`); another's is logged here with its project, once until its error changes
  // or it recovers, not every 30 seconds.
  async function pollGitHub() {
    const projects = allProjects(config);
    dropGoneCursors(projects);
    let failure = null;
    async function guarded(project, work) {
      try {
        await work();
        if (failingProjects.delete(project.name)) console.log('fleet: a project\'s github poll recovered', { project: project.name });
      } catch (err) {
        if (project.default) {
          failure ??= err;
          return;
        }
        const message = firstLine(err);
        if (failingProjects.get(project.name) === message) return;
        failingProjects.set(project.name, message);
        console.warn('fleet: a project\'s github poll failed', { project: project.name, message });
      }
    }
    const due = [];
    for (const project of projects) {
      const gh = pollClientOf(project);
      if (!gh) continue;
      if (cursorsOf(project)) due.push({ project, gh });
      else await guarded(project, () => startCursors(project, gh));
    }
    // Another project's comments are marked in the default's seen list, so they wait for it.
    if (state.github && due.length && pollIsDue()) {
      lastPollAt = now();
      for (const { project, gh } of due) await guarded(project, () => pollProject(project, gh, cursorsOf(project)));
    }
    if (failure) throw failure;
  }

  async function pollProject(project, gh, cursors) {
    const pollStartedAt = now();
    const on = project.default ? {} : { project: project.name };

    const { events, complete } = await gh.issueEventsSince(cursors.lastEventId);
    if (!complete) console.warn('fleet: more issue events than one poll reads, older ones skipped', { count: events.length, ...on });
    const afterId = cursors.lastEventId;
    const own = triggersOf(project);
    for (const t of labelTriggers(events, { label: own.label, afterId: cursors.lastEventId })) {
      cursors.lastEventId = t.id;
      store.save();
      if (switchedOff({ trigger: 'label', number: t.number, login: t.login, ...on })) continue;
      if (!claimLabel(t.number, t.at, on.project ?? null)) {
        console.log('fleet: polled label already handled by a webhook', { number: t.number, ...on });
        continue;
      }
      const { at, ...rest } = t;
      await handleTrigger({ ...rest, trigger: 'label', ...on });
    }
    await pollQaLabels(project, events, afterId, on);
    cursors.lastEventId = Math.max(cursors.lastEventId, ...events.map((e) => e.id));

    const comments = (await gh.commentsSince(cursors.commentsSince)) ?? [];
    // Oldest update first: a full page means newer comments wait for the next poll, from where this one stopped.
    const full = comments.length >= gh.pageSize;
    const triggers = commandTriggers(comments, { seen: new Set(state.github.seenComments), notBefore: cursors.notBefore });
    for (const t of triggers) {
      // Marked before handling, so a trigger that throws is logged once and not retried every 30 seconds.
      state.github.seenComments = rememberSeen(state.github.seenComments, [t.id]);
      store.save();
      if (switchedOff({ trigger: 'comment', number: t.number, login: t.login, ...on })) continue;
      await handleTrigger({ number: t.number, login: t.login, text: t.text, commentId: t.id, trigger: 'comment', ...on });
    }
    cursors.commentsSince = full
      ? comments.at(-1).updated_at
      : new Date(pollStartedAt - COMMENT_OVERLAP_MS).toISOString();
    store.save();
  }

  // A QA label whose webhook was lost. The poll does what a review approving the pull request does (qaAfterReview): QA
  // starts on the head commit once the review approves it, as whoever added the label, and never on a commit a QA
  // session already ran or runs on, which is how a start from the webhook shows. With no review it is the label's own
  // start, on the same condition.
  // Failures are logged and skipped: a project file that does not parse, or one pull request GitHub will not read, must
  // not stop the rest of the poll, which is the only way /woodshed comments arrive with webhooks off.
  async function pollQaLabels(project, events, afterId, on) {
    const own = triggersOf(project).label;
    if (!events.some((e) => e.event === 'labeled' && e.id > afterId && e.issue?.pull_request && !sameLabel(e.label?.name, own))) return;
    let gates;
    try {
      gates = await pullRequests(project.name);
    } catch (err) {
      console.warn('fleet: QA labels not polled, the project file could not be read', { message: firstLine(err), ...on });
      return;
    }
    const qa = gates?.qa;
    if (!qa || qa.runner !== 'woodshed') return;
    for (const t of labelTriggers(events, { label: qa.label, afterId })) {
      if (t.kind !== 'pr') continue;
      try {
        const result = await pollQaLabel(project, gates, t, on);
        console.log('fleet: QA label seen by the poll', { number: t.number, login: t.login, outcome: result.outcome ?? 'nothing to start', ...on });
      } catch (err) {
        console.warn('fleet: QA label seen by the poll, not handled', { number: t.number, message: firstLine(err), ...on });
      }
    }
  }

  async function pollQaLabel(project, gates, t, on) {
    if (gates.review) return qaAfterReview({ number: t.number, project: on.project ?? null });
    const pull = await githubOf(project).pull(t.number);
    const tested = state.sessions.some((s) => isQa(s) && s.number === t.number && onProject(s, project) && s.qa.sha === pull.head?.sha);
    if (tested) return { outcome: 'already tested at this commit' };
    return handleQaLabel({ number: t.number, label: gates.qa.label, login: t.login, project: on.project ?? null });
  }

  // The session's statusd runs the project file's `app.start`; the next status check says when the app is up, or down.
  // `app` picks one of several by name; without it statusd starts the default, as an image from before several apps
  // starts its one app whatever it is sent. `said` gets whether statusd took the start: it takes none while a stop
  // script runs, and says so with `started: false`; a switch to another app it queues behind the stop is taken.
  async function startApp(session, { app = null, said = {} } = {}) {
    if (session.status !== 'running' || !session.endpoint) throw Object.assign(new Error('the session is not running'), { notRunning: true });
    if (app !== null && !session.apps?.some((a) => a.name === app)) {
      throw Object.assign(new Error(session.apps ? `the project has no app named ${app}` : 'this session\'s image starts its one app only'), { refused: true });
    }
    const result = await statusd(session, 'POST', '/app/start', ...(app === null ? [] : [{ body: { app } }]));
    if (typeof result?.started === 'boolean') said.started = result.started;
    update(session, { app: APP_STATES.has(result?.app) ? result.app : 'starting', ...(app !== null && { appName: app }) });
    console.log('fleet: app start asked', { id: session.id, started: Boolean(result?.started), app: session.app, appName: session.appName ?? null });
    return session;
  }

  // A project file with no app leaves Start app nothing to run: Set up app asks the session's claude to write one, which
  // its statusd reads at the next Start app.
  async function setupApp(session) {
    if (session.status !== 'running' || !session.endpoint) throw Object.assign(new Error('the session is not running'), { notRunning: true });
    if (isAsk(session)) throw Object.assign(new Error('a question from Slack has no app'), { refused: true });
    if (session.app !== 'none') throw Object.assign(new Error('the project already has an app: Start app runs it'), { refused: true });
    const sent = await send(session, SETUP_APP_PROMPT);
    console.log('fleet: app setup asked', { id: session.id, sent });
    return { session, sent };
  }

  // A private session's claude is asked for /woodshed:remote-control, which signs in without leaving it
  // (session/bin/woodshed-login); an image from before that command types woodshed-login at the Terminal tab instead.
  // `where` is the tab the person pastes the code in.
  async function startClaudeLogin(session) {
    if (session.status !== 'running' || !session.endpoint) throw Object.assign(new Error('the session is not running'), { notRunning: true });
    if (!session.owner) throw Object.assign(new Error('only a My Woodshed session can sign in'), { notPrivate: true });
    // Remote Control would carry the session's screen to claude.ai: a session that has seen production data never has it.
    if (session.taintedAt) throw Object.assign(new Error('this session has seen production data, so Remote Control is off'), { notPrivate: true });
    const result = await statusd(session, 'POST', '/claude-login');
    const where = result?.where === 'agent' ? 'agent' : 'terminal';
    console.log('fleet: Claude login started', { id: session.id, where });
    return { session, where };
  }

  // `said` gets whether statusd ran a stop: none when the app has no stop command, or one already runs.
  async function stopApp(session, { said = {} } = {}) {
    if (session.status !== 'running' || !session.endpoint) throw Object.assign(new Error('the session is not running'), { notRunning: true });
    const result = await statusd(session, 'POST', '/app/stop');
    if (typeof result?.stopping === 'boolean') said.stopping = result.stopping;
    update(session, { app: APP_STATES.has(result?.app) ? result.app : 'stopping' });
    console.log('fleet: app stop asked', { id: session.id, stopping: Boolean(result?.stopping), app: session.app });
    return session;
  }

  return {
    noteMessage, noteQuestion, clearQuestion: (session) => answered(session, 'a message'), questionReached, holdForOrchestrator, takeForOrchestrator, sentForOrchestrator, setInbox,
    onChange, soon, checkLive, stateChanged, createSession, conversationSaved, forgetConversations, assign, releaseAssignments, startManual, startPrivate, handOffPrivate, makeShared, taint, isLocked, onLocking, rename, regroup, allowAgent, rememberCredentials, readStartupCode, extend, setLimits, limitsOf, pauseOf, holdForHours, heldForHours, resumePrivate, keptMachine, removePrivateSession, removePrivate, resumeShared, deleteShared, removeShared, forceStop, send, upload, stop, startApp, stopApp, setupApp, startClaudeLogin, tick, checkStarting, checkWaiting, startStep, pollGitHub,
    handleTrigger, handleWebhookTrigger, issueForWorkflow, startIssueForWorkflow, workflowFinished, handleQaLabel, qaAfterReview, qaAutoLabel, qaFinished, qaLog, reviewLog, qaVideo, qaPoster, qaScreenshot, publicQaVideo, reviewOnTag, reviewOnDemand, reviewFinished, handleNeedsHuman, webhooksAlive, pullsChanged, find,
    sessions: () => state.sessions,
    slackWaiting: () => announcer.waitingSessions(),
  };
}
