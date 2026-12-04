// GitHub, through the `gh` CLI. Webhooks reach the console through a queue
// (webhookDispatch.mjs); this poll finds what they miss, and is all there is
// where no queue is set up, such as on a dev box.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { reduceChecks } from './prChips.mjs';
import { sameLabel } from './repoTriggers.mjs';
import { parseCommand } from './sessions.mjs';

const execFileAsync = promisify(execFile);
const WRITE_ROLES = new Set(['admin', 'maintain', 'write']);
const SEEN_COMMENTS_KEPT = 500;
const PAGE_SIZE = 100;
// The events endpoint always answers with the newest page; a busy repo fills one in seconds.
const MAX_EVENT_PAGES = 10;
const MAX_CHECK_RUN_PAGES = 5;
const MAX_REVIEW_PAGES = 10;
// An answer past these many threads throws rather than calls a pull request ready on part of them.
const MAX_THREAD_PAGES = 10;
const MAX_PULL_FILE_PAGES = 3;
const MAX_COMMENT_PAGES = 5;

const GH_INSTALL = 'https://cli.github.com';

/**
 * Node's `spawn gh ENOENT` says nothing to whoever reads it on the sign-in or poll log line; this says what to do.
 * @returns {Error}  `err` itself unless it is gh missing from the PATH
 */
export function explainGhError(err) {
  if (err?.code !== 'ENOENT') return err;
  return Object.assign(new Error(`gh is not installed on the console, so it cannot call GitHub (${GH_INSTALL})`), { code: 'ENOENT', cause: err });
}

/**
 * Every GitHub call the console makes goes through `gh`, App or not, so a console without it starts and then fails
 * each one. Said once at start, with a warning rather than a refusal: a console still being set up, or the dev console,
 * has no GitHub to call yet, and its pages are how it gets one.
 * @returns {Promise<boolean>}  whether `gh` ran
 */
export async function checkGh({ run = execFileAsync, warn = console.warn } = {}) {
  try {
    await run('gh', ['--version']);
    return true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    warn('console: gh not installed, GitHub calls will fail', { install: GH_INSTALL });
    return false;
  }
}

async function ghApiWith(args, token, run) {
  const env = token ? { ...process.env, GH_TOKEN: await token() } : process.env;
  const { stdout } = await run('gh', ['api', ...args], { maxBuffer: 16 * 1024 * 1024, env }).catch((err) => {
    throw explainGhError(err);
  });
  return stdout.trim() ? JSON.parse(stdout) : null;
}

/** @returns {object|null}  the JSON a failed `gh api graphql` printed, when it printed any */
export function partialGraphql(err) {
  try {
    return JSON.parse(String(err?.stdout ?? ''));
  } catch {
    return null;
  }
}

// The pull request's review threads, each with its first comment's id and author: who opened it, and what a reviewer
// names when it finds the problem fixed.
const REVIEW_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isResolved isOutdated comments(first: 1) { nodes { databaseId author { login } } } } }
  } } }`;
const RESOLVE_THREAD_MUTATION = 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }';

/**
 * The body of a formal review: its inline comments go on the head's lines, the side the change adds.
 * @returns {{commit_id: string, event: string, body: string, comments?: object[]}}
 */
export function reviewPayload({ event, body, sha, comments = [] }) {
  const payload = { commit_id: sha, event, body: body.slice(0, 60_000) };
  if (comments.length) payload.comments = comments.map((c) => ({ path: c.path, line: c.line, side: 'RIGHT', body: c.body }));
  return payload;
}

const LATEST_CHECKS = `commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { status conclusion } ... on StatusContext { state } } } } } } }`;

// Whether the base branch has a merge queue and whether this pull request is already in it: the fields the auto-merge
// read needs that `gh pr view` does not carry on older gh.
const MERGE_QUEUE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { isMergeQueueEnabled isInMergeQueue } }
}`;
// `expectedHeadOid` makes GitHub refuse a head that moved between the console's read and the enqueue.
const ENQUEUE_MUTATION = `mutation($pr: ID!, $sha: GitObjectID!) {
  enqueuePullRequest(input: {pullRequestId: $pr, expectedHeadOid: $sha}) { mergeQueueEntry { position } }
}`;
const PR_STATUS_FIELDS = `number title state isDraft reviewDecision mergeQueueEntry { position } ${LATEST_CHECKS}`;
// The rail's pull request rows: each one's checks and age too, as the shed's rows show them.
const PULL_ROW_FIELDS = `number title isDraft headRefName updatedAt ${LATEST_CHECKS}`;
const PULLS_FOR_QUERY = `query($mine: String!, $review: String!) {
  mine: search(query: $mine, type: ISSUE, first: 10) { nodes { ... on PullRequest { ${PULL_ROW_FIELDS} } } }
  review: search(query: $review, type: ISSUE, first: 10) { nodes { ... on PullRequest { ${PULL_ROW_FIELDS} } } }
}`;

// Every open pull request on the repo, for New session's Work on list: the 100 updated last, with how many there are.
const OPEN_PULLS_LIMIT = 100;
const OPEN_PULLS_QUERY = `query OpenPulls($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, first: ${OPEN_PULLS_LIMIT}, orderBy: {field: UPDATED_AT, direction: DESC}) {
    totalCount nodes { number title isDraft headRefName updatedAt author { login } }
  }
} }`;

// The analytics page's read of a repo's pull requests opened since a day (analytics.mjs): a search, 100 at a time.
// A review in a session labels each one with its merge risk (`merge risk: high`, fleet.mjs). The check run is asked
// apart (checkTiers), for those with no label only: asking every pull request's head commit's check suites in the
// search made GitHub answer 502 on a busy repo (measured on this one, 155 pull requests in a week).
// One search answers at most 1,000 results (10 pages of 100); a window with more is read in date ranges, up to 2,000 in all.
const RECENT_PULLS_PAGES = 10;
const RECENT_PULLS_SEARCH_MAX = 1000;
const RECENT_PULLS_MAX = 2000;
// checkTiers: a page of 25 with check suites took GitHub about 4 s on that repo, and 100 at a time failed.
const CHECK_TIERS_PAGE = 25;
const CHECK_RUNS_FIELDS = 'commits(last: 1) { nodes { commit { checkSuites(first: 20) { nodes { checkRuns(first: 3, filterBy: {checkName: $check}) { nodes { title } } } } } } }';
const RECENT_PULLS_QUERY = `query RecentPulls($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 100, after: $after) {
    issueCount pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number url title createdAt mergedAt closedAt state isDraft additions deletions headRefName headRepository { nameWithOwner } author { login __typename } labels(first: 20) { nodes { name } }
      reviews(first: 100) { totalCount nodes { state author { login __typename } } }
    } }
  } }`;

// Who reviewed: people (a review by a user other than the author, its state kept) and bots, by login. A pending or
// dismissed review is nobody's yet.
function reviewersOf(node) {
  const human = new Set();
  const bots = new Set();
  const author = String(node.author?.login ?? '').toLowerCase();
  for (const r of node.reviews?.nodes ?? []) {
    const login = r?.author?.login;
    if (!login || r.state === 'PENDING' || r.state === 'DISMISSED') continue;
    if (r.author.__typename === 'Bot') bots.add(login.replace(/\[bot\]$/, ''));
    else if (login.toLowerCase() !== author) human.add(login);
  }
  // More reviews than were read: a person may be among the rest, so "none" is not known.
  const partial = (node.reviews?.totalCount ?? 0) > (node.reviews?.nodes?.length ?? 0);
  return { humanReviewers: [...human], botReviewers: [...bots], reviewsPartial: partial };
}

/**
 * One pull request of the search, as analytics.mjs reads it.
 * @returns {{number: number, url: string, title: string, author: string|null, bot: boolean, createdAt: string,
 *   mergedAt: string|null, closedAt: string|null, state: 'open'|'draft'|'merged'|'closed', additions: number,
 *   deletions: number, branch: string, headRepo: string|null, tier: 'Low'|'Medium'|'High'|null,
 *   humanReviewers: string[], botReviewers: string[], reviewsPartial: boolean}}
 */
export function recentPullRow(node) {
  const labelled = (node.labels?.nodes ?? []).map((l) => /^merge risk: (low|medium|high)$/i.exec(l?.name ?? '')?.[1]).find(Boolean);
  const tier = labelled ? labelled[0].toUpperCase() + labelled.slice(1).toLowerCase() : null;
  const state = node.state === 'MERGED' ? 'merged' : node.state === 'CLOSED' ? 'closed' : node.isDraft ? 'draft' : 'open';
  return {
    number: node.number, url: node.url, title: String(node.title ?? '').slice(0, 300), author: node.author?.login ?? null,
    bot: node.author?.__typename === 'Bot', createdAt: node.createdAt, mergedAt: node.mergedAt ?? null, closedAt: node.closedAt ?? null,
    state, additions: Number(node.additions) || 0, deletions: Number(node.deletions) || 0, branch: node.headRefName ?? '',
    headRepo: node.headRepository?.nameWithOwner ?? null, tier, ...reviewersOf(node),
  };
}

const ISSUE_PROJECT_ITEMS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { projectItems(first: 20) { nodes {
    id
    status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
    project { id title field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } }
  } } } }
}`;
const SET_PROJECT_STATUS_MUTATION = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field, value: {singleSelectOptionId: $option}}) {
    projectV2Item { id }
  }
}`;

/**
 * @param {object} node  a pull request from PULLS_FOR_QUERY
 * @param {'yours'|'review'} why
 * @returns {{number: number, title: string, branch: string, why: string, updatedAt: string|null, draft: boolean,
 *            checks: {pass: number, fail: number, pending: number, total: number}|null}}  one row of the rail's list
 */
export function pullRow(node, why) {
  const checks = reduceChecks(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes);
  return {
    number: node.number, title: node.title, branch: node.headRefName, why,
    updatedAt: node.updatedAt ?? null, draft: Boolean(node.isDraft), checks: checks.total ? checks : null,
  };
}
const SKILL_DESCRIPTION_CHARS = 140;
// The repo's skills and commands on its default branch, two folders deep, in one call.
const TREE_TWO_DEEP = 'entries { name object { ... on Blob { text } ... on Tree { entries { name object { ... on Blob { text } } } } } }';
const SKILLS_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  skills: object(expression: "HEAD:.claude/skills") { ... on Tree { ${TREE_TWO_DEEP} } }
  commands: object(expression: "HEAD:.claude/commands") { ... on Tree { ${TREE_TWO_DEEP} } }
} }`;

// A front matter's description, on one line or folded over the indented lines after `description: >`.
function frontMatterDescription(text) {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  if (!head) return null;
  const lines = head.split('\n');
  const at = lines.findIndex((l) => /^description:/.test(l));
  if (at < 0) return null;
  const inline = lines[at].replace(/^description:\s*/, '').trim();
  if (inline && !/^[>|][-+]?$/.test(inline)) return inline.replace(/^["']|["']$/g, '');
  const folded = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s/.test(line)) break;
    folded.push(line.trim());
  }
  return folded.join(' ') || null;
}

function shortDescription(text) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim();
  return one.length > SKILL_DESCRIPTION_CHARS ? `${one.slice(0, SKILL_DESCRIPTION_CHARS - 1)}…` : one;
}

/**
 * @param {object} repository  the answer to SKILLS_QUERY
 * @returns {{name: string, desc: string}[]}  each skill (`.claude/skills/<name>/SKILL.md`) and command
 *   (`.claude/commands/<folder>/<name>.md`, as `<folder>:<name>`), by name
 */
export function skillsFrom(repository) {
  const out = [];
  for (const dir of repository?.skills?.entries ?? []) {
    const file = dir.object?.entries?.find((e) => e.name === 'SKILL.md');
    if (!file?.object?.text) continue;
    out.push({ name: dir.name, desc: shortDescription(frontMatterDescription(file.object.text)) });
  }
  for (const dir of repository?.commands?.entries ?? []) {
    for (const file of dir.object?.entries ?? []) {
      if (!file.name.endsWith('.md') || !file.object?.text) continue;
      const text = file.object.text;
      const first = text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean);
      out.push({ name: `${dir.name}:${file.name.slice(0, -3)}`, desc: shortDescription(frontMatterDescription(text) ?? first) });
    }
  }
  return out.filter((s) => /^[a-z0-9:-]{1,64}$/i.test(s.name)).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {{permission?: string, role_name?: string}} answer  from the collaborators permission endpoint
 * @returns {boolean}
 */
export function canWrite(answer) {
  return WRITE_ROLES.has(answer?.role_name) || WRITE_ROLES.has(answer?.permission);
}

/**
 * @param {object[]} events  repo issue events, newest first as GitHub returns them
 * @param {{label: string, afterId: number}} opts
 * @returns {{id: number, number: number, title: string, kind: 'issue'|'pr', login: string, at: string}[]}  oldest first
 */
export function labelTriggers(events, { label, afterId }) {
  return events
    // GitHub matches a label's name whatever its case, as the repo's settings do (repoTriggers.mjs).
    .filter((e) => e.event === 'labeled' && sameLabel(e.label?.name, label) && e.id > afterId && e.issue)
    .sort((a, b) => a.id - b.id)
    .map((e) => ({
      id: e.id,
      number: e.issue.number,
      title: e.issue.title,
      kind: e.issue.pull_request ? 'pr' : 'issue',
      login: e.actor?.login,
      at: e.created_at,
    }));
}

/**
 * @param {object[]} comments  repo issue comments, oldest update first
 * @param {{seen: Set<number>, notBefore: string}} opts  `notBefore` drops comments
 *   written before the console first ran, so a restart never replays history
 * @returns {{id: number, number: number, login: string, text: string}[]}
 */
export function commandTriggers(comments, { seen, notBefore }) {
  const triggers = [];
  for (const c of comments) {
    if (seen.has(c.id) || c.created_at < notBefore) continue;
    const command = parseCommand(c.body);
    if (!command) continue;
    const number = Number(c.issue_url?.split('/').pop());
    if (!number) continue;
    triggers.push({ id: c.id, number, login: c.user?.login, text: command.text });
  }
  return triggers;
}

/**
 * @param {{repo: string|(() => string), token?: () => Promise<string>, run?: Function}} opts  `token` is the GitHub App's; without it,
 *   `gh` uses its own login or GH_TOKEN. `run` stands in for execFile in tests
 */
export function createGitHub({ repo: repoOrGetter, token, run = execFileAsync }) {
  const ghApi = (args) => ghApiWith(args, token, run);
  // A getter follows the console's default repo, which a console that started with none gets when an admin adds one.
  const currentRepo = typeof repoOrGetter === 'function' ? repoOrGetter : () => repoOrGetter;
  const branches = new Map();
  return {
    get repo() { return currentRepo(); },
    /** @returns {object}  a client of the same token for this repo alone, which no change of the default repo moves */
    forRepo(repo) { return createGitHub({ repo, token, run }); },
    async defaultBranch() {
      const repo = currentRepo();
      if (!branches.has(repo)) {
        const branch = (await ghApi([`repos/${repo}`]))?.default_branch;
        if (!branch) throw new Error(`GitHub did not name ${repo}'s default branch`);
        branches.set(repo, branch);
      }
      return branches.get(repo);
    },
    /** @returns {Promise<string|null>}  a file on the repo's default branch, null when it has none */
    async defaultBranchFile(filePath) {
      try {
        const file = await ghApi([`repos/${currentRepo()}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}`]);
        return file?.content ? Buffer.from(file.content, 'base64').toString('utf8') : null;
      } catch (err) {
        if (/HTTP 404/.test(`${err?.stderr ?? ''}${err?.message ?? ''}`)) return null;
        throw err;
      }
    },
    /** @returns {Promise<string|null>}  the repo's .woodshed/project.yaml on its default branch, null when it has none */
    projectFile() {
      return this.defaultBranchFile('.woodshed/project.yaml');
    },
    compare(base, head) {
      return ghApi([`repos/${currentRepo()}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`]);
    },
    pageSize: PAGE_SIZE,
    async latestEventId() {
      const events = await ghApi([`repos/${currentRepo()}/issues/events?per_page=1`]);
      return events?.[0]?.id ?? 0;
    },
    /**
     * @param {number} afterId
     * @returns {Promise<{events: object[], complete: boolean}>}  newest first, back to `afterId`;
     *   `complete` is false when even the last page read was newer than `afterId`
     */
    async issueEventsSince(afterId) {
      const events = [];
      for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/issues/events?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        events.push(...batch);
        if (batch.length < PAGE_SIZE || batch.some((e) => e.id <= afterId)) return { events, complete: true };
      }
      return { events, complete: false };
    },
    commentsSince(since) {
      return ghApi([`repos/${currentRepo()}/issues/comments?since=${encodeURIComponent(since)}&sort=updated&direction=asc&per_page=${PAGE_SIZE}`]);
    },
    async canWrite(login) {
      try {
        return canWrite(await ghApi([`repos/${currentRepo()}/collaborators/${encodeURIComponent(login)}/permission`]));
      } catch (err) {
        // A 404 is what a non-collaborator, or a bot, gets. Anything else is GitHub or gh failing.
        if (!/HTTP 404/.test(`${err?.stderr ?? ''}${err?.message ?? ''}`)) throw err;
        console.log('github: not a collaborator', { login });
        return false;
      }
    },
    /** @returns {Promise<{id: number, login: string, name: string|null}>}  the account that holds the handle now */
    user(login) {
      return ghApi([`users/${encodeURIComponent(login)}`]);
    },
    issue(number) {
      return ghApi([`repos/${currentRepo()}/issues/${number}`]);
    },
    /**
     * The folder's tree, not its contents: the contents API stops at 1,000 entries, and a tree lists 100,000.
     * @returns {Promise<string[]>}  the names of the files in a folder on the default branch
     */
    async fileNames(folder) {
      const branch = await this.defaultBranch();
      const tree = await ghApi([`repos/${currentRepo()}/git/trees/${encodeURIComponent(`${branch}:${folder}`)}`]);
      if (tree?.truncated) console.warn('github: folder listing cut short', { folder, entries: tree.tree?.length });
      return (tree?.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
    },
    async addAssignees(number, logins) {
      await ghApi(['--method', 'POST', `repos/${currentRepo()}/issues/${Number(number)}/assignees`, ...logins.flatMap((l) => ['-f', `assignees[]=${l}`])]);
    },
    async removeAssignees(number, logins) {
      await ghApi(['--method', 'DELETE', `repos/${currentRepo()}/issues/${Number(number)}/assignees`, ...logins.flatMap((l) => ['-f', `assignees[]=${l}`])]);
    },
    /** @returns {Promise<object[]>}  the issue's cards on project boards, each with its board's Status field and value */
    async issueProjectItems(number) {
      const [owner, name] = currentRepo().split('/');
      const answer = await ghApi(['graphql', '-f', `query=${ISSUE_PROJECT_ITEMS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${Number(number)}`]);
      return answer?.data?.repository?.issue?.projectItems?.nodes ?? [];
    },
    /** @param {{projectId: string, itemId: string, fieldId: string, optionId: string}} move */
    async setProjectStatus({ projectId, itemId, fieldId, optionId }) {
      await ghApi(['graphql', '-f', `query=${SET_PROJECT_STATUS_MUTATION}`, '-f', `project=${projectId}`, '-f', `item=${itemId}`,
        '-f', `field=${fieldId}`, '-f', `option=${optionId}`]);
    },
    pull(number) {
      return ghApi([`repos/${currentRepo()}/pulls/${number}`]);
    },
    /** @returns {Promise<string|null>}  the commit's message, for the review tag the console looks for on the head */
    async commitMessage(sha) {
      const commit = await ghApi([`repos/${currentRepo()}/commits/${sha}`]);
      return commit?.commit?.message ?? null;
    },
    /**
     * What the console reads right before an auto-merge: the pull request's node id and head, whether its base branch
     * has a merge queue, whether it is already in it, and GitHub's mergeable state. The queue fields are not on every
     * gh, so they come from GraphQL.
     * @returns {Promise<{nodeId: string|null, headSha: string|null, state: string, draft: boolean,
     *   mergeableState: string|null, mergeQueueEnabled: boolean, inMergeQueue: boolean}|null>}
     */
    async mergeInfo(number) {
      const pull = await ghApi([`repos/${currentRepo()}/pulls/${number}`]);
      if (!pull) return null;
      const [owner, name] = currentRepo().split('/');
      const q = await ghApi(['graphql', '-f', `query=${MERGE_QUEUE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${Number(number)}`]);
      const prq = q?.data?.repository?.pullRequest ?? {};
      return {
        nodeId: pull.node_id ?? null, headSha: pull.head?.sha ?? null, state: pull.state, draft: Boolean(pull.draft),
        mergeableState: pull.mergeable_state ?? null, mergeQueueEnabled: Boolean(prq.isMergeQueueEnabled), inMergeQueue: Boolean(prq.isInMergeQueue),
      };
    },
    /** @returns {Promise<string|null>}  the commit's combined status: `success`, `pending`, `failure` or `error` */
    async combinedStatus(sha) {
      return (await ghApi([`repos/${currentRepo()}/commits/${sha}/status`]))?.state ?? null;
    },
    /** @returns {Promise<number|null>}  the queue position; `expectedHeadOid` makes GitHub refuse a head that moved. */
    enqueuePull(nodeId, headSha) {
      return ghApi(['graphql', '-f', `query=${ENQUEUE_MUTATION}`, '-f', `pr=${nodeId}`, '-f', `sha=${headSha}`,
        '--jq', '.data.enqueuePullRequest.mergeQueueEntry.position']);
    },
    /** @returns {Promise<string>}  the merge commit's sha; `sha` makes GitHub refuse a head that moved. */
    squashMergePull(number, headSha, subject) {
      return ghApi(['--method', 'PUT', `repos/${currentRepo()}/pulls/${number}/merge`, '-f', 'merge_method=squash',
        '-f', `sha=${headSha}`, '-f', `commit_title=${subject}`, '--jq', '.sha']);
    },
    /**
     * The pull request's changed files with what auto-merge reads of each: a rename's old path, the status and the diff
     * (GitHub leaves `patch` out of a file too big to show).
     * @returns {Promise<{filename: string, previousFilename: string|null, status: string, patch: string|null}[]|null>}
     *   null when there are more than we read
     */
    async pullFileChanges(number) {
      const files = [];
      for (let page = 1; page <= MAX_PULL_FILE_PAGES; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/pulls/${number}/files?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        files.push(...batch.map((f) => ({ filename: f.filename, previousFilename: f.previous_filename ?? null, status: f.status, patch: f.patch ?? null })));
        if (batch.length < PAGE_SIZE) return files;
      }
      return null;
    },
    /** @returns {Promise<string[]|null>}  the pull request's file paths, a rename's old one too, or null when there are more than we read */
    async pullFiles(number) {
      const files = [];
      for (let page = 1; page <= MAX_PULL_FILE_PAGES; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/pulls/${number}/files?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        files.push(...batch.flatMap((f) => (f.previous_filename ? [f.previous_filename, f.filename] : [f.filename])));
        if (batch.length < PAGE_SIZE) return files;
      }
      return null;
    },
    async addLabel(number, label) {
      await ghApi(['--method', 'POST', `repos/${currentRepo()}/issues/${number}/labels`, '-f', `labels[]=${label}`]);
    },
    /** @returns {Promise<string|null>}  who last added the label to the issue or pull request */
    async labeledBy(number, label) {
      let by = null;
      for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/issues/${number}/events?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        by = batch.filter((e) => e.event === 'labeled' && e.label?.name === label).at(-1)?.actor?.login ?? by;
        if (batch.length < PAGE_SIZE) break;
      }
      return by;
    },
    /** @returns {Promise<object[]>}  every review, oldest first, across pages: the latest is what counts */
    async reviews(number) {
      const reviews = [];
      const repo = currentRepo();
      for (let page = 1; page <= MAX_REVIEW_PAGES; page++) {
        const batch = (await ghApi([`repos/${repo}/pulls/${number}/reviews?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        reviews.push(...batch);
        if (batch.length < PAGE_SIZE) break;
        // Past the last page read, a later request for changes may be missed: fail rather than answer with part of them,
        // when there is a page after it.
        if (page === MAX_REVIEW_PAGES) {
          const more = (await ghApi([`repos/${repo}/pulls/${number}/reviews?per_page=1&page=${MAX_REVIEW_PAGES * PAGE_SIZE + 1}`])) ?? [];
          if (more.length) throw new Error(`more than ${MAX_REVIEW_PAGES * PAGE_SIZE} reviews`);
        }
      }
      return reviews;
    },
    /** @returns {Promise<object[]>}  the commit's latest run of each check */
    async checkRuns(sha) {
      const runs = [];
      const repo = currentRepo();
      for (let page = 1; page <= MAX_CHECK_RUN_PAGES; page++) {
        const answer = await ghApi([`repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${PAGE_SIZE}&page=${page}`]);
        const batch = answer?.check_runs ?? [];
        runs.push(...batch);
        if (batch.length < PAGE_SIZE) break;
        // A failing or running check past the last page read must not read as all passed: fail rather than answer
        // with part of them, when GitHub says there are more (`total_count`; without it, as more).
        if (page === MAX_CHECK_RUN_PAGES && !(Number(answer?.total_count) <= runs.length)) throw new Error(`more than ${MAX_CHECK_RUN_PAGES * PAGE_SIZE} check runs`);
      }
      return runs;
    },
    /**
     * @param {string} login
     * @returns {Promise<{number: number, title: string, branch: string, why: 'yours'|'review'}[]>}  open pull requests on
     *   the repo that are theirs, then those waiting on their review, newest first; `branch` finds a session on it
     */
    async openPullsFor(login) {
      const q = (qualifier) => `repo:${currentRepo()} is:pr is:open ${qualifier}:${login} sort:updated-desc`;
      const answer = await ghApi(['graphql', '-f', `query=${PULLS_FOR_QUERY}`, '-f', `mine=${q('author')}`, '-f', `review=${q('review-requested')}`]);
      const mine = answer?.data?.mine?.nodes ?? [];
      const review = answer?.data?.review?.nodes ?? [];
      const seen = new Set();
      return [...mine.map((i) => ({ i, why: 'yours' })), ...review.map((i) => ({ i, why: 'review' }))]
        .filter(({ i }) => i?.number && !seen.has(i.number) && seen.add(i.number))
        .map(({ i, why }) => pullRow(i, why));
    },
    /**
     * The merge risk check's tier on each pull request's head commit, for those the search found with no label. A batch
     * GitHub fails is left out, and logged: the others' tiers stay.
     * @param {number[]} numbers
     * @param {string} check  the project file's `pullRequests.mergeRisk.check`
     * @param {{repo?: string}} [opts]  the repo to read, bound by the caller: the default project's client otherwise
     *   follows whichever repo is the default when it is called
     * @returns {Promise<Map<number, 'Low'|'Medium'|'High'>>}  only those with a tier
     */
    async checkTiers(numbers, check, { repo = currentRepo() } = {}) {
      const [owner, name] = repo.split('/');
      const pages = [];
      for (let i = 0; i < numbers.length; i += CHECK_TIERS_PAGE) pages.push(numbers.slice(i, i + CHECK_TIERS_PAGE));
      const tiers = new Map();
      const results = await Promise.allSettled(pages.map(async (page) => {
        const fields = page.map((n) => `pr${Number(n)}: pullRequest(number: ${Number(n)}) { number ${CHECK_RUNS_FIELDS} }`).join('\n');
        const query = `query($owner: String!, $name: String!, $check: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
        const answer = await ghApi(['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `check=${check}`]);
        for (const pull of Object.values(answer?.data?.repository ?? {})) {
          const titles = (pull?.commits?.nodes?.[0]?.commit?.checkSuites?.nodes ?? []).flatMap((s) => s?.checkRuns?.nodes ?? []).map((r) => r?.title ?? '');
          const tier = titles.map((t) => /^(Low|Medium|High):/.exec(t)?.[1]).find(Boolean);
          if (pull?.number && tier) tiers.set(pull.number, tier);
        }
      }));
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length === results.length && failed.length) throw failed[0].reason;
      if (failed.length) console.warn('github: some merge risk checks not read', { repo, batches: results.length, failed: failed.length, message: String(failed[0].reason?.message ?? failed[0].reason).split('\n').at(-1) });
      return tiers;
    },
    /**
     * The repo's pull requests opened on or after `since` (YYYY-MM-DD), newest first, at most 2000 (recentPullRow).
     * @param {{since: string, repo?: string}} opts  `repo`: bound by the caller, as for checkTiers
     * @returns {Promise<{pulls: ReturnType<typeof recentPullRow>[], total: number, truncated: boolean}>}
     */
    async recentPulls({ since, repo = currentRepo() }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(since))) throw new Error('since must be a date');
      if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo))) throw new Error('repo must be owner/name');
      // GitHub's search returns at most 1,000 results for a query, so a window with more is cut into date ranges (halved
      // until each has 1,000 or fewer, newest first) and read range by range, up to RECENT_PULLS_MAX in all.
      const addDays = (date, d) => new Date(Date.parse(`${date}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
      const dayCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
      const readPage = async (created, after) => {
        const q = `repo:${repo} is:pr created:${created} sort:created-desc`;
        const answer = await ghApi(['graphql', '-f', `query=${RECENT_PULLS_QUERY}`, '-f', `q=${q}`, ...(after ? ['-f', `after=${after}`] : [])]);
        const found = answer?.data?.search;
        return { rows: (found?.nodes ?? []).filter((n) => n?.number && n.url).map(recentPullRow), total: found?.issueCount ?? 0, next: found?.pageInfo?.hasNextPage ? found.pageInfo.endCursor : null };
      };
      const today = new Date().toISOString().slice(0, 10);
      let total = 0;
      const readSpan = async (from, to, whole) => {
        const created = whole ? `>=${from}` : `${from}..${to}`;
        let page = await readPage(created, null);
        if (whole) total = page.total;
        if (page.total > RECENT_PULLS_SEARCH_MAX && from < to) {
          const left = addDays(from, Math.floor((dayCount(from, to) - 1) / 2));
          const newer = await readSpan(addDays(left, 1), to, false);
          if (newer.length >= RECENT_PULLS_MAX) return newer.slice(0, RECENT_PULLS_MAX);
          return [...newer, ...(await readSpan(from, left, false))].slice(0, RECENT_PULLS_MAX);
        }
        const rows = [...page.rows];
        for (let n = 1; n < RECENT_PULLS_PAGES && page.next && rows.length < RECENT_PULLS_MAX; n++) {
          page = await readPage(created, page.next);
          rows.push(...page.rows);
        }
        return rows;
      };
      const pulls = await readSpan(since, today >= since ? today : since, true);
      return { pulls, total, truncated: total > pulls.length };
    },
    /**
     * @returns {Promise<{pulls: {number: number, title: string, branch: string, author: string|null, draft: boolean,
     *   updatedAt: string|null}[], total: number}>}  the repo's open pull requests, updated last first, at most 100 of
     *   `total`
     */
    async openPulls() {
      const [owner, name] = currentRepo().split('/');
      const answer = await ghApi(['graphql', '-f', `query=${OPEN_PULLS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
      const found = answer?.data?.repository?.pullRequests;
      const pulls = (found?.nodes ?? []).filter((p) => p?.number).map((p) => ({
        number: p.number, title: p.title, branch: p.headRefName, author: p.author?.login ?? null,
        draft: Boolean(p.isDraft), updatedAt: p.updatedAt ?? null,
      }));
      return { pulls, total: found?.totalCount ?? pulls.length };
    },
    /**
     * @param {number[]} numbers  at most 50
     * @returns {Promise<object[]>}  each pull request that exists, with its state, review and latest checks
     */
    async pullStatuses(numbers) {
      const [owner, name] = currentRepo().split('/');
      const fields = numbers.map((n) => `pr${Number(n)}: pullRequest(number: ${Number(n)}) { ${PR_STATUS_FIELDS} }`).join('\n');
      const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
      let answer;
      try {
        answer = await ghApi(['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
      } catch (err) {
        // gh exits 1 when one number has no pull request, and still prints the rest of the answer.
        answer = partialGraphql(err);
        if (!answer?.data?.repository) throw err;
        console.warn('github: some pull requests not found', { asked: numbers.length, missing: answer.errors?.length ?? null });
      }
      return Object.values(answer?.data?.repository ?? {}).filter(Boolean);
    },
    async skills() {
      const [owner, name] = currentRepo().split('/');
      const answer = await ghApi(['graphql', '-f', `query=${SKILLS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
      return skillsFrom(answer?.data?.repository);
    },
    /** @returns {Promise<{path: string, head_sha: string}>}  an Actions workflow run: `path` is its workflow file */
    workflowRun(runId) {
      return ghApi([`repos/${currentRepo()}/actions/runs/${Number(runId)}`]);
    },
    /** @returns {Promise<object[]>}  the issue or pull request's comments, oldest first, up to the pages we read */
    async issueComments(number) {
      const comments = [];
      for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/issues/${number}/comments?per_page=${PAGE_SIZE}&page=${page}`])) ?? [];
        comments.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return comments;
    },
    async updateComment(commentId, body) {
      const updated = await ghApi(['--method', 'PATCH', `repos/${currentRepo()}/issues/comments/${commentId}`, '-f', `body=${body}`]);
      return updated?.id ?? null;
    },
    /**
     * Posts a finished check run on a commit, as the console's App. An installation that has not accepted the App's
     * Checks write permission answers 403, which throws.
     * @param {{sha: string, name: string, conclusion: 'success'|'failure'|'neutral', title: string, summary: string,
     *          detailsUrl?: string|null, externalId?: string|null}} check
     * @returns {Promise<string|null>}  the check's page
     */
    async createCheckRun({ sha, name, conclusion, title, summary, detailsUrl = null, externalId = null }) {
      const fields = ['-f', `name=${name}`, '-f', `head_sha=${sha}`, '-f', 'status=completed', '-f', `conclusion=${conclusion}`,
        '-f', `output[title]=${title}`, '-f', `output[summary]=${summary.slice(0, 60_000)}`];
      if (detailsUrl) fields.push('-f', `details_url=${detailsUrl}`);
      if (externalId) fields.push('-f', `external_id=${externalId}`);
      const created = await ghApi(['--method', 'POST', `repos/${currentRepo()}/check-runs`, ...fields]);
      return created?.html_url ?? null;
    },
    /** @returns {Promise<string[]>}  the names of the labels the repo already has (the first 300) */
    async labelNames() {
      const names = [];
      for (let page = 1; page <= 3; page++) {
        const batch = (await ghApi([`repos/${currentRepo()}/labels?per_page=100&page=${page}`])) ?? [];
        names.push(...batch.map((l) => l.name));
        if (batch.length < 100) break;
      }
      return names;
    },
    /** Opens an issue as the console's App. @returns {Promise<{number: number, url: string}>} */
    async createIssue({ title, body, labels = [] }) {
      const created = await ghApi(['--method', 'POST', `repos/${currentRepo()}/issues`, '-f', `title=${title}`, '-f', `body=${body}`, ...labels.flatMap((l) => ['-f', `labels[]=${l}`])]);
      return { number: created.number, url: created.html_url };
    },
    async comment(number, body) {
      const created = await ghApi(['--method', 'POST', `repos/${currentRepo()}/issues/${number}/comments`, '-f', `body=${body}`]);
      return created?.id ?? null;
    },
    /**
     * Submit a formal review on the pull request, at `sha` so a push since makes GitHub refuse rather than approve the
     * wrong commit. `event` is APPROVE, REQUEST_CHANGES or COMMENT. An APPROVE counts as the pull request's approval.
     * @returns {Promise<number|null>}  the review's id
     */
    async createReview(number, { event, body, sha, comments = [] }) {
      // A JSON file, since gh's -f/-F fields cannot build an array of objects.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
      const file = path.join(dir, 'review.json');
      try {
        fs.writeFileSync(file, JSON.stringify(reviewPayload({ event, body, sha, comments })));
        const created = await ghApi(['--method', 'POST', `repos/${currentRepo()}/pulls/${number}/reviews`, '--input', file]);
        return created?.id ?? null;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    /** @returns {Promise<{id: string, isResolved: boolean, isOutdated: boolean, commentId: number|null, author: string}[]>} */
    async reviewThreads(number) {
      const [owner, name] = currentRepo().split('/');
      // Every page: an unresolved thread past the first hundred still keeps a pull request from merging.
      const nodes = [];
      let after = null;
      for (let page = 0; page < MAX_THREAD_PAGES; page++) {
        const answer = await ghApi(['graphql', '-f', `query=${REVIEW_THREADS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${Number(number)}`, ...(after ? ['-f', `after=${after}`] : [])]);
        const threads = answer?.data?.repository?.pullRequest?.reviewThreads;
        nodes.push(...(threads?.nodes ?? []));
        if (!threads?.pageInfo?.hasNextPage) break;
        if (page === MAX_THREAD_PAGES - 1) throw new Error(`more than ${MAX_THREAD_PAGES * PAGE_SIZE} review threads`);
        after = threads.pageInfo.endCursor;
      }
      return nodes.map((t) => ({
        id: t.id, isResolved: Boolean(t.isResolved), isOutdated: Boolean(t.isOutdated),
        commentId: t.comments?.nodes?.[0]?.databaseId ?? null, author: t.comments?.nodes?.[0]?.author?.login ?? '',
      }));
    },
    async resolveThread(threadId) {
      await ghApi(['graphql', '-f', `query=${RESOLVE_THREAD_MUTATION}`, '-f', `id=${threadId}`]);
      return true;
    },
    /** Creates the label, or sets its colour and description when it exists. */
    async ensureLabel({ name, color, description }) {
      try {
        await ghApi(['--method', 'POST', `repos/${currentRepo()}/labels`, '-f', `name=${name}`, '-f', `color=${color}`, '-f', `description=${description}`]);
      } catch (err) {
        if (!/already_exists|HTTP 422/.test(String(err?.message ?? err))) throw err;
        await ghApi(['--method', 'PATCH', `repos/${currentRepo()}/labels/${encodeURIComponent(name)}`, '-f', `color=${color}`, '-f', `description=${description}`]);
      }
      return true;
    },
    /** @returns {Promise<true>}  once GitHub took the label off; a label that was not there answers 404 and throws */
    async removeLabel(number, label) {
      await ghApi(['--method', 'DELETE', `repos/${currentRepo()}/issues/${number}/labels/${encodeURIComponent(label)}`]);
      return true;
    },
    reactToIssue(number, content = 'eyes') {
      return ghApi(['--method', 'POST', `repos/${currentRepo()}/issues/${number}/reactions`, '-f', `content=${content}`]);
    },
    reactToComment(commentId, content = 'eyes') {
      return ghApi(['--method', 'POST', `repos/${currentRepo()}/issues/comments/${commentId}/reactions`, '-f', `content=${content}`]);
    },
  };
}

/**
 * @param {number[]} seen
 * @param {number[]} added
 * @returns {number[]}  the most recent ids, bounded
 */
export function rememberSeen(seen, added) {
  return [...seen, ...added].slice(-SEEN_COMMENTS_KEPT);
}
