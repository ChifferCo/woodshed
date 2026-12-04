import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPrAnnouncer } from './prAnnouncer.mjs';
import { feedbackFor, passedNotesFor } from './prMessages.mjs';
import { mergeBlockers, reviewVerdict, suiteNeverRuns, suiteOutcome } from './pullGates.mjs';
import { pullRequestFilters } from '../shared/workflowFile.mjs';

const MINUTE = 60_000;
const REVIEW = { author: 'review-bot[bot]', heading: '## Code review', workflow: '.github/workflows/review.yml', rerun: '[review]', commentAuthor: 'review-bot[bot]' };
const SUITE = { name: 'e2e suite', workflow: '.github/workflows/e2e.yml', jobs: 'e2e run', rerun: '[e2e]' };
const GATES = { review: REVIEW, suites: [SUITE], qa: { check: 'QA', label: 'qa', heading: '## QA', author: 'qa-bot[bot]' }, mergeRisk: { check: 'Merge risk' } };
const E2E_WORKFLOW = [
  'name: e2e', '', 'on:', '  push:', '    branches: [main]', '  pull_request:', '    paths-ignore:',
  "      - 'docs/**'", "      - '**/*.md'", "      - '.github/workflows/**'", "      - '!.github/workflows/e2e.yml'", '',
  'jobs:', '  run:', "    name: ${{ format('e2e run ({0}/{1})', matrix.shard, 4) }}", '    steps:', '      - run: |', '          echo [ not yaml lite',
].join('\n');

let reviewIds = 0;
const verdict = (state, commitId = 'abc') => ({
  id: ++reviewIds, user: { login: 'review-bot[bot]' }, state, body: `## Code review — ${state}`, commit_id: commitId,
  html_url: `https://github.com/acme/app/pull/7#pullrequestreview-${reviewIds}`,
});
const shard = (n, conclusion = 'success', status = 'completed') => ({
  name: `e2e run (${n}/4)`, status, conclusion, html_url: `https://github.com/acme/app/runs/${n}`,
});
const allShards = (conclusion) => [1, 2, 3, 4].map((n) => shard(n, conclusion));
// What GitHub really shows for a skipped matrix, as on a draft or a commit without the tag.
const UNEXPANDED_SKIP = {
  name: "matrix.machines == 'flaky' && 'Flaky check' || format('e2e run ({0}/{1})', matrix.shard, 4)",
  status: 'completed', conclusion: 'skipped', html_url: 'https://github.com/acme/app/runs/9',
};

function setup({
  reviews = [verdict('APPROVED')], runs = allShards('success'), pull = {}, heard = false, files = ['app/page.tsx'], qaWaitMs, flowing = false,
  gates = GATES, workflows = { '.github/workflows/e2e.yml': E2E_WORKFLOW }, ownApp = null, runsOnName = null, mergeWaitMs,
} = {}) {
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const github = {
    reviews: async () => reviews,
    checkRuns: async () => runs,
    threads: [],
    reviewThreads: async () => github.threads,
    pullFiles: async () => files,
    pullFileChanges: async () => files.map((f) => (typeof f === 'string' ? { filename: f, previousFilename: null, status: 'modified', patch: '' } : f)),
    defaultBranchFile: async (path) => workflows[path] ?? null,
    comments: [],
    comment: async function (number, body) { github.comments.push({ number, body }); return 1; },
    issueComments: async () => github.onPr,
    workflows: {
      41700000001: { path: '.github/workflows/review.yml', head_sha: 'abc' },
      41700000002: { path: '.github/workflows/review.yml', head_sha: 'other-pr' },
      999: { path: '.github/workflows/sneaky.yml', head_sha: 'abc' },
    },
    workflowRun: async (id) => github.workflows[id] ?? null,
    onPr: [],
    edits: [],
    updateComment: async (id, body) => { github.edits.push({ id, body }); return id; },
    reads: 0,
    pull: async (number) => ({
      reads: ++github.reads,
      number, title: 'Add GTM', html_url: `https://github.com/acme/app/pull/${number}`, state: 'open', draft: false, head: { sha: 'abc' },
      created_at: '2026-10-26T12:00:00Z', user: { login: 'joel' }, base: { repo: { full_name: 'acme/app' } }, ...pull,
    }),
  };
  const slack = {
    available: true, posts: [], replies: [], reactions: [],
    async postPr(pr) { this.posts.push(pr); return this.postResult ?? true; },
    async reply(r) { this.replies.push(r); return true; },
    async react(r) {
      this.reactions.push(r);
      if ((this.missingEmoji ?? []).includes(r.name)) return { ok: false, error: 'invalid_name' };
      return this.reactError ? { ok: false, error: this.reactError } : { ok: true, error: null };
    },
  };
  const store = { state: {}, save() {} };
  const told = [];
  const dropped = [];
  const gaveUp = [];
  const posted = [];
  const events = {
    feedback: (item, text) => { told.push(text); return heard; }, dropped: (item, why) => { dropped.push(why); }, posted: (item) => { posted.push(item.number); },
    gaveUp: (item, info) => { gaveUp.push({ sessionId: item.sessionId, ...info }); },
  };
  const holder = { gates };
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async (name, number) => (typeof holder.gates === 'function' ? holder.gates(name, number) : holder.gates), now: () => clock, events,
    ...(qaWaitMs && { qaWaitMs: () => qaWaitMs }), ...(mergeWaitMs && { mergeWaitMs: () => mergeWaitMs }), ...(ownApp && { ownApp: () => ownApp }), ...(runsOnName && { runsOnName: () => runsOnName }),
    webhooksFlowing: () => flowing, fallbackMs: 5 * MINUTE,
  });
  const session = { id: 's1', prUrl: 'https://github.com/acme/app/pull/7', createdAt: '2026-10-26T11:00:00Z' };
  return { announcer, github, slack, store, session, told, dropped, posted, gaveUp, holder, advance: (ms) => { clock += ms; } };
}

test('the review verdict is its author\'s latest, and only a body under its heading counts', () => {
  assert.equal(reviewVerdict([verdict('CHANGES_REQUESTED'), verdict('APPROVED')], REVIEW)?.state, 'APPROVED');
  assert.equal(reviewVerdict([verdict('APPROVED'), verdict('CHANGES_REQUESTED')], REVIEW)?.state, 'CHANGES_REQUESTED');
  assert.equal(reviewVerdict([{ user: { login: 'octocat' }, state: 'APPROVED', body: '## Code review' }], REVIEW), null);
  assert.equal(reviewVerdict([{ user: { login: 'review-bot[bot]' }, state: 'APPROVED', body: 'LGTM' }], REVIEW), null);
  assert.equal(reviewVerdict([verdict('APPROVED')], null), null, 'no review configured');
});

test('a suite is green only when every job under its name ran and passed', () => {
  const green = (runs) => suiteOutcome(runs, SUITE) === 'green';
  assert.equal(green(allShards('success')), true);
  assert.equal(green(allShards('skipped')), false, 'the workflow passes with every job skipped');
  assert.equal(green([...allShards('success').slice(0, 3), shard(4, 'failure')]), false);
  assert.equal(green([...allShards('success').slice(0, 3), shard(4, null, 'in_progress')]), false);
  assert.equal(green([{ name: 'Lint', status: 'completed', conclusion: 'success' }]), false);
});

test('an approved pull request with a green suite is posted, then no longer waits', async () => {
  const { announcer, slack, store, session } = setup();
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts.map((p) => [p.title, p.url]), [['Add GTM', 'https://github.com/acme/app/pull/7']], 'the one line, as before');
  assert.match(slack.posts[0].brief, /^👉 \*\*Please look before merging\*\*/, 'the thread starts with the verdict: the post above has the title');
  assert.deepEqual(store.state.slackPending, []);
});

test('a pull request whose author chose no review is posted with no verdict: its gates come without the review', async () => {
  const asked = [];
  const { announcer, slack, session } = setup({ reviews: [], gates: (name, number) => { asked.push(number); return { ...GATES, review: null }; } });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(asked, [7, 7], 'the gates are asked for this pull request, to post it and then to see whether it can merge');
  assert.deepEqual(slack.posts.map((p) => p.title), ['Add GTM']);
});

for (const [why, opts] of [
  ['no verdict yet', { reviews: [] }],
  ['changes requested', { reviews: [verdict('APPROVED'), verdict('CHANGES_REQUESTED')] }],
  ['the suite skipped', { runs: allShards('skipped') }],
  ['a shard failed', { runs: [...allShards('success').slice(0, 3), shard(4, 'failure')] }],
]) {
  test(`a pull request is not posted with ${why}, and keeps waiting`, async () => {
    const { announcer, slack, store, session } = setup(opts);
    await announcer.track(session);
    await announcer.check();
    assert.deepEqual(slack.posts, []);
    assert.equal(store.state.slackPending.length, 1);
  });
}

test('it is posted on the first check after it turns approved and green, at most once a minute', async () => {
  const { announcer, github, slack, session, advance } = setup({ reviews: [] });
  await announcer.track(session);
  await announcer.check();
  github.reviews = async () => [verdict('APPROVED')];
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'the next check is a minute away');
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
});

test('a closed pull request, or one waiting over a week, is never posted', async () => {
  const closed = setup({ pull: { state: 'closed' } });
  await closed.announcer.track(closed.session);
  await closed.announcer.check();
  assert.deepEqual([closed.slack.posts, closed.store.state.slackPending], [[], []]);

  const stale = setup({ reviews: [] });
  await stale.announcer.track(stale.session);
  stale.advance(8 * 24 * 60 * MINUTE);
  await stale.announcer.check();
  assert.deepEqual(stale.store.state.slackPending, []);
});

test('the suite\'s outcome tells running, failed and skipped apart', () => {
  const outcome = (runs) => suiteOutcome(runs, SUITE);
  assert.equal(outcome([]), 'none');
  assert.equal(outcome([...allShards('success').slice(0, 3), shard(4, null, 'in_progress')]), 'running');
  assert.equal(outcome(allShards('success')), 'green');
  assert.equal(outcome([...allShards('success').slice(0, 3), shard(4, 'failure')]), 'failed');
  assert.equal(outcome([...allShards('skipped').slice(0, 3), shard(4, 'timed_out')]), 'failed');
  assert.equal(outcome(allShards('skipped')), 'skipped');
  assert.equal(outcome([UNEXPANDED_SKIP]), 'skipped', 'a skipped matrix keeps its unexpanded name, the jobs\' name quoted in it');
  assert.equal(outcome([{ ...UNEXPANDED_SKIP, conclusion: 'success' }]), 'none', 'only a skipped one');
});

test('a posted pull request that can merge at once tells the fleet, which stops its session', async () => {
  const { announcer, session, dropped, told } = setup();
  await announcer.track(session);
  assert.deepEqual([...announcer.waitingSessions()], ['s1']);
  await announcer.check();
  assert.deepEqual(dropped, ['ready to merge']);
  assert.equal(told.length, 1, 'only the approval note');
  assert.match(told[0], /is APPROVE/);
  assert.match(told[0], /once QA has finished on it/);
  assert.match(told[0], /a commit whose subject has \[review\]\[e2e\]/, 'the re-run tags are the project file\'s');
  assert.deepEqual([...announcer.waitingSessions()], []);
});

test('changes asked for on the head commit are handed to the session once', async () => {
  const { announcer, github, session, told, advance } = setup({ reviews: [verdict('APPROVED'), verdict('CHANGES_REQUESTED')] });
  await announcer.track(session);
  await announcer.check();
  assert.equal(told.length, 1);
  assert.match(told[0], /^The review verdict on PR #7 at abc asks for changes: https:\/\/github\.com\/acme\/app\/pull\/7#pullrequestreview-\d+\./);
  assert.match(told[0], /push a commit whose subject has \[review\]\[e2e\]\./);
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, 1, 'the same verdict is not handed over again');

  github.reviews = async () => [verdict('CHANGES_REQUESTED', 'older')];
  github.pull = async (number) => ({ number, title: 't', html_url: 'u', state: 'open', head: { sha: 'def' }, created_at: '2026-10-26T12:00:00Z' });
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, 1, 'a verdict on an older commit says nothing about the new one');
});

test('a failed or skipped suite is handed to the session once for each commit', async () => {
  const failed = setup({ runs: [...allShards('success').slice(0, 3), shard(4, 'failure')] });
  await failed.announcer.track(failed.session);
  await failed.announcer.check();
  assert.equal(failed.told.length, 1);
  assert.match(failed.told[0], /^The e2e suite failed on PR #7 at abc: e2e run \(4\/4\) https:\/\/github\.com\/acme\/app\/runs\/4\./);
  assert.match(failed.told[0], /push a commit whose subject has \[e2e\]\./);
  failed.advance(MINUTE);
  await failed.announcer.check();
  assert.equal(failed.told.length, 1);

  const skipped = setup({ runs: allShards('skipped') });
  await skipped.announcer.track(skipped.session);
  await skipped.announcer.check();
  assert.match(skipped.told[0], /^The e2e suite was skipped on PR #7 at abc/);
  assert.match(skipped.told[0], /whose subject does not have \[e2e\]/);
  assert.match(skipped.told[0], /gh run list --workflow=e2e\.yml --branch/);
  assert.match(skipped.told[0], /git commit --allow-empty -m "\[e2e\] Run the e2e suite"/);
  assert.match(skipped.told[0], /Needs a human:.*Started by @/s, 'a stuck session tags whoever started it');

  const draft = setup({ runs: [UNEXPANDED_SKIP] });
  await draft.announcer.track(draft.session);
  await draft.announcer.check();
  assert.match(draft.told[0], /^The e2e suite was skipped on PR #7 at abc/);

  const running = setup({ reviews: [], runs: [shard(1, null, 'in_progress')] });
  await running.announcer.track(running.session);
  await running.announcer.check();
  assert.deepEqual(running.told, [], 'nothing while it runs');
});

test('a failed check logs GitHub\'s reason from gh, not only the command, and keeps waiting', async (t) => {
  const { announcer, github, slack, store, session } = setup();
  await announcer.track(session);
  github.checkRuns = async () => {
    throw Object.assign(new Error('Command failed: gh api repos/acme/app/commits/abc/check-runs'), {
      stderr: 'gh: Resource not accessible by integration (HTTP 403)\n',
    });
  };
  const warn = t.mock.method(console, 'warn', () => {});
  await announcer.check();
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments), [
    ['slack: pull request check failed', { number: 7, message: 'gh: Resource not accessible by integration (HTTP 403)' }],
  ]);
  assert.deepEqual(slack.posts, []);
  assert.equal(store.state.slackPending.length, 1);
});

test('a project file that cannot be read holds the pull request, rather than posting it with no gates', async (t) => {
  const { announcer, slack, store, session, holder, advance } = setup();
  holder.gates = () => { throw new Error('the project file could not be read: HTTP 502'); };
  const warn = t.mock.method(console, 'warn', () => {});
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, []);
  assert.equal(store.state.slackPending.length, 1);
  assert.match(warn.mock.calls[0].arguments[1].message, /project file could not be read/);
  holder.gates = GATES;
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'posted once it can be read');
});

test('a pull request that gives up waiting gets a comment tagging whoever started its session', async () => {
  const { announcer, github, session, dropped, gaveUp, advance } = setup({
    reviews: [], runs: allShards('skipped'), pull: { body: 'Started by @octocat via [Woodshed](https://x/s/1).\n\nCloses #26385' },
  });
  await announcer.track(session);
  advance(1000 * 60 * 60 * 24 * 30);
  await announcer.check();
  assert.deepEqual(dropped, ['not approved and green in time']);
  assert.deepEqual(github.comments.map((c) => c.number), [7, 26385], 'the PR and the ticket it closes');
  assert.match(github.comments[0].body, /^Needs a human: @octocat this pull request did not pass its review and checks in time/);
  assert.match(github.comments[1].body, /The pull request is #7: https:\/\/github.com\/acme\/app\/pull\/7$/);
  assert.match(github.comments[0].body, /Review verdict: none\. E2e suite: skipped\./);
  assert.deepEqual(gaveUp, [{
    sessionId: 's1', number: 7, url: 'https://github.com/acme/app/pull/7', review: 'none', suites: [{ name: 'e2e suite', outcome: 'skipped' }],
  }], 'and its session hears it, for the assignee');
});

test('giving up without a starter on the PR still comments, and a failed comment does not stop the drop', async () => {
  const { announcer, github, session, dropped, advance } = setup({ reviews: [], runs: allShards('skipped') });
  github.comment = async () => { throw new Error('no'); };
  await announcer.track(session);
  advance(1000 * 60 * 60 * 24 * 30);
  await announcer.check();
  assert.deepEqual(dropped, ['not approved and green in time']);
});

test('an approval is handed to the session once, and the post waits a grace period for it to read the notes', async () => {
  const { announcer, slack, session, told, dropped, advance } = setup({ heard: true });
  await announcer.track(session);
  await announcer.check();
  assert.equal(told.length, 1);
  assert.match(told[0], /is APPROVE/);
  assert.deepEqual(slack.posts, [], 'held');
  advance(2 * MINUTE);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'still inside the grace period');
  assert.equal(told.length, 1, 'told once');
  advance(4 * MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.deepEqual(dropped, ['ready to merge']);
});

test('an approval nobody heard (a private or deleted session) is posted at once', async () => {
  const { announcer, slack, session } = setup({ heard: false });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
});

test('a workflow\'s path filters are read from its on: section alone, as GitHub applies them', () => {
  const filters = pullRequestFilters(E2E_WORKFLOW);
  assert.deepEqual(filters, { pathsIgnore: ['docs/**', '**/*.md', '.github/workflows/**', '!.github/workflows/e2e.yml'], paths: null });
  assert.equal(suiteNeverRuns(['docs/a/b.txt', 'README.md', 'app/notes.md'], filters), true);
  assert.equal(suiteNeverRuns(['docs/a.txt', 'app/page.tsx'], filters), false);
  assert.equal(suiteNeverRuns(['.github/workflows/ci.yml'], filters), true);
  assert.equal(suiteNeverRuns(['.github/workflows/e2e.yml'], filters), false, 'a ! pattern takes a path back');
  assert.equal(suiteNeverRuns(['docsx/a.txt'], filters), false);
  assert.equal(suiteNeverRuns([], filters), false);
  assert.equal(suiteNeverRuns(null, filters), false, 'more files than were read');
  const only = pullRequestFilters("on:\n  pull_request:\n    paths: ['app/**']\njobs: {}\n");
  assert.equal(suiteNeverRuns(['docs/a.txt'], only), true, 'paths: nothing it names was touched');
  assert.equal(suiteNeverRuns(['docs/a.txt', 'app/x/y.ts'], only), false);
  assert.deepEqual(pullRequestFilters('on: [push, pull_request]\n'), { pathsIgnore: null, paths: null });
  assert.throws(() => pullRequestFilters('name: x\n'), /no on: section/);
});

test('an approved pull request touching only ignored paths is posted without waiting for a suite that never runs', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const { announcer, slack, session, dropped } = setup({ runs: [], files: ['docs/guide.txt'] });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.deepEqual(dropped, ['ready to merge']);
  assert.ok(log.mock.calls.some((c) => c.arguments[0] === 'slack: a suite does not run for these paths, not waiting for it'));
});

test('a pull request that touches the app still waits for its suite', async () => {
  const { announcer, slack, session } = setup({ runs: [], files: ['docs/guide.txt', 'app/page.tsx'] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, []);
});

test('a suite workflow that cannot be read is waited for, with a warning, and read again at the next check', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { announcer, github, slack, session, advance } = setup({ runs: [], files: ['docs/guide.txt'], workflows: {} });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'not skipped');
  assert.deepEqual(warn.mock.calls[0].arguments, ['slack: a suite\'s path filters not read, waiting for it', {
    number: 7, suite: 'e2e suite', workflow: '.github/workflows/e2e.yml', message: 'the workflow file is not on the default branch',
  }]);
  github.defaultBranchFile = async () => E2E_WORKFLOW;
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'read again, and then skipped');
});

test('an approval of an older commit does not post a newer head', async () => {
  const { announcer, slack, session } = setup({ reviews: [verdict('APPROVED', 'old')] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'the head is not reviewed yet');
});

test('the files of a pull request that still needs the suite are read once for each commit', async () => {
  const { announcer, github, session, advance } = setup({ runs: [], files: ['app/page.tsx'] });
  let reads = 0;
  const read = github.pullFiles;
  github.pullFiles = async (n) => { reads++; return read(n); };
  await announcer.track(session);
  await announcer.check();
  advance(2 * MINUTE);
  await announcer.check();
  assert.equal(reads, 1);
});

const QA_LABELLED = { labels: [{ name: 'qa' }] };
const qaCheck = (title, conclusion, status = 'completed') => ({
  name: 'QA', app: { slug: 'github-actions' }, status, conclusion, output: { title }, html_url: 'https://github.com/acme/app/runs/50',
});

test('a labelled pull request waits for its QA check after the grace period, then its brief quotes QA', async () => {
  const { announcer, github, slack, session, advance } = setup({ pull: QA_LABELLED });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'approved and green, but QA has not finished');
  github.checkRuns = async () => [...allShards('success'), qaCheck('Waiting for the review to approve this commit', 'neutral')];
  advance(MINUTE);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'the neutral check posted before the approval is not a QA result');
  github.checkRuns = async () => [...allShards('success'), qaCheck('Pass: 4 test cases passed', 'success')];
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.match(slack.posts[0].brief, /\nQA ✅ 4\/4 passed/);
});

test('a QA check that does not finish in time is said to be not run, after the Console setting\'s wait', async () => {
  const { announcer, slack, session, advance } = setup({ pull: QA_LABELLED, qaWaitMs: 10 * MINUTE });
  await announcer.track(session);
  await announcer.check();
  advance(9 * MINUTE);
  await announcer.check();
  assert.deepEqual(slack.posts, []);
  advance(2 * MINUTE);
  await announcer.check();
  assert.match(slack.posts[0].brief, /\nQA not run \(it did not finish within 10 minutes\)/);
});

test('a pull request without the QA label is not held for a QA run that never starts', async () => {
  const { announcer, slack, session } = setup();
  await announcer.track(session);
  await announcer.check();
  assert.match(slack.posts[0].brief, /\nQA not run \(no qa label\)/);
});

test('the brief is one PR comment, written once and then updated in place, and the post links it', async () => {
  const first = setup();
  await first.announcer.track(first.session);
  await first.announcer.check();
  assert.equal(first.github.comments.length, 1);
  assert.match(first.github.comments[0].body, /^## 🧭 Decision brief\n/);
  assert.match(first.slack.posts[0].brief, /\[Full brief →\]\(https:\/\/github\.com\/acme\/app\/pull\/7#issuecomment-1\)$/);

  const again = setup();
  again.github.onPr = [{ id: 42, user: { login: 'acme-woodshed[bot]', type: 'Bot' }, body: '## 🧭 Decision brief\n\nold' }];
  await again.announcer.track(again.session);
  await again.announcer.check();
  assert.deepEqual(again.github.comments, [], 'no second comment');
  assert.equal(again.github.edits.length, 1);
  assert.equal(again.github.edits[0].id, 42);
  assert.match(again.slack.posts[0].brief, /#issuecomment-42\)$/);
});

test('a brief comment a person wrote with the same heading is not the one updated', async () => {
  const { announcer, github, session } = setup();
  github.onPr = [{ id: 5, user: { login: 'octocat', type: 'User' }, body: '## 🧭 Decision brief\n\nmine' }];
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(github.edits, []);
  assert.equal(github.comments.length, 1);
});

const riskCheck = (title, run) => ({
  name: 'Merge risk', status: 'completed', conclusion: 'neutral', app: { slug: 'github-actions' }, head_sha: 'abc',
  details_url: `https://github.com/acme/app/actions/runs/${run}`, output: { title, summary: title },
});

test('a merge risk check is trusted only when GitHub says its run is the review\'s workflow', async () => {
  const real = setup({ runs: [...allShards('success'), riskCheck('Low: Only docs.', 41700000001)] });
  await real.announcer.track(real.session);
  await real.announcer.check();
  assert.match(real.slack.posts[0].brief, /^QA /m);
  assert.equal(real.slack.posts[0].tier, 'Low', 'the post is tagged with the trusted tier');

  for (const [why, run] of [['another workflow', 999], ['the review of another pull request', 41700000002]]) {
    const sneaky = setup({ runs: [...allShards('success'), riskCheck('Low: Trust me.', run)] });
    await sneaky.announcer.track(sneaky.session);
    await sneaky.announcer.check();
    assert.match(sneaky.slack.posts[0].brief, /^\*\*Self-assessed risk\*\* \(no Merge risk check\)/m, why);
    assert.equal(sneaky.slack.posts[0].tier, null, 'an untrusted tier never tags the post');
  }
});

test('while webhooks arrive, a waiting pull request is read when one marks it, or every fallback period', async () => {
  const { announcer, github, session, advance } = setup({ reviews: [], flowing: true });
  await announcer.track(session);
  const tracked = github.reads;
  await announcer.check();
  assert.equal(github.reads, tracked + 1, 'read at once the first time');
  advance(MINUTE);
  await announcer.check();
  assert.equal(github.reads, tracked + 1, 'a minute later it waits for a webhook');
  assert.deepEqual(announcer.stale([7, 99]), [7], 'only a waiting pull request is marked');
  await announcer.check();
  assert.equal(github.reads, tracked + 2, 'read at the next check after the webhook');
  advance(5 * MINUTE);
  await announcer.check();
  assert.equal(github.reads, tracked + 3, 'and after the fallback period without one');
});

test('while webhooks arrive, a pull request in its approval grace period is still read every minute', async () => {
  const { announcer, slack, session, advance } = setup({ heard: true, flowing: true });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'held');
  for (let minute = 1; minute <= 4; minute++) {
    advance(MINUTE);
    await announcer.check();
  }
  assert.deepEqual(slack.posts, [], 'still inside the grace period at the fourth minute');
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'posted at the check the grace period ends on, with no webhook to say so');
});

test('with no gates, a pull request is posted once it is out of draft and its checks pass, waiting for nothing else', async () => {
  const { announcer, github, slack, session, told, advance } = setup({
    gates: null, reviews: [], runs: [{ name: 'lint', status: 'in_progress', conclusion: null }], pull: { draft: true, ...QA_LABELLED },
  });
  let reviewReads = 0;
  github.reviews = async () => { reviewReads += 1; return []; };
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'a draft');
  const pull = github.pull;
  github.pull = async (n) => ({ ...(await pull(n)), draft: false });
  advance(MINUTE);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'a check is still running');
  github.checkRuns = async () => [{ name: 'lint', status: 'completed', conclusion: 'success' }];
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.deepEqual([told, reviewReads], [[], 1], 'no approval to hold for, and the reviews read only to see whether it can merge');
  const { brief } = slack.posts[0];
  assert.match(brief, /\nQA not run \(not configured\)/);
  assert.match(brief, /\*\*Risks:\*\* the review comment is not configured/);
  assert.doesNotMatch(brief, /Merge risk|Self-assessed/, 'no merge risk gate, no merge risk line');
  assert.doesNotMatch(github.comments[0].body, /### Merge risk/);
  assert.equal(slack.posts[0].tier, undefined, 'no risk tag on the post');
  assert.match(github.comments[0].body, /### Checks\nWith every other check green\./);
});

test('with no gates, a pull request with no checks yet waits 2 minutes for some to show', async () => {
  const { announcer, github, slack, session, advance } = setup({ gates: null, runs: [] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'its checks may not have shown yet');
  github.checkRuns = async () => [{ name: 'lint', status: 'in_progress', conclusion: null }];
  advance(MINUTE);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'one showed and is running');
  github.checkRuns = async () => [];
  advance(MINUTE / 2);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'still within the wait');
  advance(MINUTE / 2);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'a repo with no CI is posted once the 2 minutes are over');
});

test('with two suites, each one\'s failure on the same commit is handed over', async () => {
  const smoke = { name: 'smoke tests', workflow: '.github/workflows/smoke.yml', jobs: 'smoke', rerun: '[smoke]' };
  const smokeRun = (conclusion, status = 'completed') => ({ name: 'smoke', status, conclusion, html_url: 'https://github.com/acme/app/runs/20' });
  const { announcer, github, session, told, advance } = setup({
    gates: { ...GATES, suites: [SUITE, smoke] }, runs: [...allShards('success').slice(0, 3), shard(4, 'failure'), smokeRun(null, 'in_progress')],
  });
  await announcer.track(session);
  await announcer.check();
  assert.equal(told.length, 1);
  assert.match(told[0], /^The e2e suite failed/);
  github.checkRuns = async () => [...allShards('success'), smokeRun('failure')];
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, 2, 'the same outcomes on the same commit, from another suite');
  assert.match(told[1], /^The smoke tests failed/);
});

test('with no gates, a draft that never leaves draft gives up with a comment saying so', async () => {
  const { announcer, github, session, dropped, gaveUp, advance } = setup({ gates: null, runs: [], pull: { draft: true } });
  await announcer.track(session);
  advance(1000 * 60 * 60 * 24 * 30);
  await announcer.check();
  assert.deepEqual(dropped, ['not approved and green in time']);
  assert.match(github.comments[0].body, /It is still a draft\./);
  assert.deepEqual(gaveUp[0].suites, []);
  assert.equal(gaveUp[0].review, 'not configured');
});

test('a review alone, with no suites, posts on its approval', async () => {
  const { announcer, slack, session } = setup({ gates: { ...GATES, suites: [], qa: null }, runs: [] });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.match(slack.posts[0].brief, /\nQA not run \(not configured\)/);
});

test('a suite without a re-run tag tells the session to push a commit, with no tag', async () => {
  const { announcer, told } = setup({ gates: { ...GATES, review: { ...REVIEW, rerun: null }, suites: [{ ...SUITE, rerun: null }] }, runs: allShards('skipped') });
  await announcer.track({ id: 's1', prUrl: 'https://github.com/acme/app/pull/7', createdAt: '2026-10-26T11:00:00Z' });
  await announcer.check();
  assert.doesNotMatch(told[0], /\[e2e\]|\[review\]|subject does not have/);
  assert.match(told[0], /git commit --allow-empty -m "Run the e2e suite"/);
});

test('another project\'s pull request is read on its repo, with its gates, and a webhook marks it by project', async () => {
  const { announcer, github, slack, store, session } = setup();
  const toolsReads = [];
  const tools = {
    ...github,
    pull: async (number) => { toolsReads.push(number); return github.pull(number); },
  };
  const gatesAsked = [];
  const two = createPrAnnouncer({
    store, github, githubOf: (name) => (name === 'tools' ? tools : null), slack,
    gates: async (project) => { gatesAsked.push(project); return GATES; }, events: {},
  });
  const onTools = { ...session, id: 's2', prUrl: 'https://github.com/acme/tools/pull/7' };
  await two.track(session, { name: 'app', default: true });
  await two.track(onTools, { name: 'tools', default: false });
  assert.deepEqual(store.state.slackPending.map((p) => [p.number, p.project ?? null]), [[7, null], [7, 'tools']], 'two different #7s');
  assert.deepEqual(toolsReads, [7]);
  assert.deepEqual(two.stale([7], 'tools'), [7]);
  assert.deepEqual(two.stale([8], 'tools'), []);
  await two.check();
  assert.deepEqual(gatesAsked, [null, null, 'tools', 'tools'], 'each read with its own project\'s gates, to post it and to see whether it can merge');
  assert.equal(slack.posts.length, 2);
  assert.deepEqual(store.state.slackPending, []);
});

// Two projects, `app` the default and `tools` added, through the real Slack client and a Slack that answers each post.
async function twoProjects({ appChannel = null, toolsChannel = null, consoleChannel = 'C0CONSOLE01' } = {}) {
  const { createSlack } = await import('./slack.mjs');
  const { github, store, session } = setup({ gates: null, runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] });
  store.state.settings = { slackChannel: consoleChannel };
  const posts = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    posts.push(body);
    return { status: 200, async json() { return { ok: true, ts: body.thread_ts ?? `${posts.length}.0` }; } };
  };
  const slack = createSlack({ store, secrets: { async read() { return 'xoxb-1'; } }, fetchImpl });
  if (appChannel) slack.setProjectChannel({ project: 'app', channel: appChannel, by: 'mia-dev' });
  if (toolsChannel) slack.setProjectChannel({ project: 'tools', channel: toolsChannel, by: 'mia-dev' });
  const dropped = [];
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const announcer = createPrAnnouncer({
    store, github, githubOf: () => github, defaultProjectName: () => 'app', slack, gates: async () => null, now: () => clock,
    events: { dropped: (item, why) => { dropped.push({ item, why }); }, posted: (item) => { dropped.push({ item, why: 'posted' }); } },
  });
  const onTools = { ...session, id: 's2', prUrl: 'https://github.com/acme/tools/pull/8' };
  await announcer.track(session, { name: 'app', default: true });
  await announcer.track(onTools, { name: 'tools', default: false });
  return { announcer, slack, github, store, posts, dropped, advance: (ms) => { clock += ms; } };
}

test('a project with its own channel has its pull request posted there, and the other project\'s goes to the console\'s', async () => {
  const { announcer, posts, dropped } = await twoProjects({ toolsChannel: 'C0TOOLS001' });
  await announcer.check();
  const lines = posts.filter((p) => !p.thread_ts);
  assert.deepEqual(lines.map((p) => [p.channel, p.text.split(' - ')[1]]), [
    ['C0CONSOLE01', 'https://github.com/acme/app/pull/7'],
    ['C0TOOLS001', 'https://github.com/acme/app/pull/8'],
  ]);
  assert.deepEqual(dropped.filter((d) => d.why === 'posted').map((d) => [d.item.sessionId, d.why, d.item.post]), [
    ['s1', 'posted', { channel: 'C0CONSOLE01', ts: '1.0' }],
    ['s2', 'posted', { channel: 'C0TOOLS001', ts: '3.0' }],
  ], 'where each post is goes to the fleet with it');
});

test('the default project\'s own channel counts too, by its name', async () => {
  const { announcer, posts } = await twoProjects({ appChannel: 'C0APPPRS01' });
  await announcer.check();
  assert.deepEqual(posts.filter((p) => !p.thread_ts).map((p) => p.channel), ['C0APPPRS01', 'C0CONSOLE01']);
});

test('the decision brief threads under its own project\'s post', async () => {
  const { announcer, posts } = await twoProjects({ toolsChannel: 'C0TOOLS001' });
  await announcer.check();
  const byTs = new Map(posts.filter((p) => !p.thread_ts).map((p, i) => [`${posts.indexOf(p) + 1}.0`, p.channel]));
  const replies = posts.filter((p) => p.thread_ts);
  assert.equal(replies.length, 2, 'one brief for each');
  for (const r of replies) assert.equal(r.channel, byTs.get(r.thread_ts), 'in the channel of the post it threads under');
  assert.deepEqual(replies.map((r) => r.channel), ['C0CONSOLE01', 'C0TOOLS001']);
});

test('with no console channel, only a project with its own has its pull requests tracked', async () => {
  const { announcer } = await twoProjects({ toolsChannel: 'C0TOOLS001', consoleChannel: '' });
  assert.equal(announcer.postsFor({ name: 'tools' }), true);
  assert.equal(announcer.postsFor({ name: 'app', default: true }), false);
  assert.equal(announcer.postsFor(null), false, 'the default project, by its name');
});

test('a tracked pull request whose channel is cleared waits for one, and is still dropped when it closes or gives up', async () => {
  // Both tracked while each had a channel; then they are cleared, with a third project's keeping Slack on.
  const { announcer, slack, github, posts, store, dropped, advance } = await twoProjects({ appChannel: 'C0APPPRS01', toolsChannel: 'C0TOOLS001', consoleChannel: '' });
  slack.setProjectChannel({ project: 'other', channel: 'C0OTHER001', by: 'mia-dev' });
  slack.setProjectChannel({ project: 'app', channel: '', by: 'mia-dev' });
  slack.setProjectChannel({ project: 'tools', channel: '', by: 'mia-dev' });
  await announcer.check();
  assert.deepEqual(posts, [], 'nowhere to post');
  assert.deepEqual(store.state.slackPending.map((p) => p.number), [7, 8], 'both waiting');
  const pull = github.pull;
  github.pull = async (number) => ({ ...(await pull(number)), ...(number === 7 ? { state: 'closed' } : {}) });
  advance(8 * 24 * 60 * MINUTE);
  await announcer.check();
  assert.deepEqual(dropped.map((d) => [d.item.number, d.why]), [[7, 'closed'], [8, 'no Slack channel']]);
  assert.deepEqual(store.state.slackPending, []);
});

test('a watched pull request is never posted, hears its pass once per commit, and ends with its session', async () => {
  const { announcer, slack, store, session, told, dropped, github } = setup({ heard: true });
  let listening = 'yes';
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); }, listening: () => listening },
  });
  assert.equal(announcer.available, true);
  const { pull } = github;
  github.pull = async (number) => ({ ...(await pull(number)), user: { login: 'joel' } });
  await watcher.track({ ...session, owner: 'Joel', createdAt: '2026-10-27T00:00:00Z' }, null, { watch: true });
  assert.deepEqual(store.state.slackPending.map((p) => [p.number, p.watch]), [[7, true]], 'watched though older than the session: its owner opened it');
  assert.deepEqual([...watcher.waitingSessions()], []);
  await watcher.check();
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 1, 'the second read of the same commit says nothing');
  assert.match(told[0], /^PR #7 at abc passed its review and suites: the review verdict is APPROVE \(https:.*\), and e2e suite passed\. .*\[review\]\[e2e\].*say here what you decline and why.*`gh pr checks 7`: wait for any other check still pending .*name each check that still fails and why it is not your change.s, and stop\.$/);
  assert.doesNotMatch(told[0], /PR comment/, 'its owner reads the terminal');
  assert.deepEqual(slack.posts, []);
  assert.deepEqual(github.comments, []);
  listening = 'ended';
  clock += MINUTE;
  await watcher.check();
  assert.deepEqual([store.state.slackPending, dropped], [[], ['its session ended']]);
});

test('a watched pull request runs out of time with nothing written on GitHub, and one with no gates is not watched', async () => {
  const { store, session, told, dropped, github } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const holder = { gates: GATES };
  const gaveUp = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => holder.gates, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); }, gaveUp: () => { gaveUp.push(1); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  assert.match(told[0], /asks for changes/);
  clock += 61 * MINUTE;
  await watcher.check();
  assert.deepEqual([dropped, gaveUp, github.comments, told.length], [['watched as long as a pull request may wait'], [], [], 1]);
  holder.gates = null;
  await watcher.track({ ...session, id: 's2', owner: 'joel' }, null, { watch: true });
  await watcher.check();
  assert.deepEqual(dropped.at(-1), 'no review or suite to watch');
});

test('a green watched pull request is dropped at the deadline, untold of anything after it', async () => {
  const { store, session, told, dropped, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  assert.equal(told.length, 1, 'the pass');
  clock += 61 * MINUTE;
  github.pull = async (number) => ({ number, state: 'open', draft: false, head: { sha: 'def' }, created_at: '2026-10-26T12:00:00Z', user: { login: 'joel' } });
  await watcher.check();
  assert.deepEqual([told.length, dropped, store.state.slackPending], [1, ['watched as long as a pull request may wait'], []]);
});

test('two My Woodshed sessions and a shared one on one pull request are each tracked, and each private one is told', async () => {
  const { announcer, store, session, told, slack } = setup({ heard: true, reviews: [verdict('CHANGES_REQUESTED')] });
  const tellers = [];
  const watcher = createPrAnnouncer({
    store, github: setup({ reviews: [verdict('CHANGES_REQUESTED')] }).github, slack, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { tellers.push(item.sessionId); told.push(text); return true; } },
  });
  await watcher.track({ ...session, id: 'p1', owner: 'joel' }, null, { watch: true });
  await watcher.track({ ...session, id: 'p2', owner: 'joel' }, null, { watch: true });
  await watcher.track({ ...session, id: 'p1', owner: 'joel' }, null, { watch: true });
  await watcher.track(session);
  assert.deepEqual(store.state.slackPending.map((p) => [p.sessionId, Boolean(p.watch)]), [['p1', true], ['p2', true], ['s1', false]]);
  assert.deepEqual([...watcher.waitingSessions()], ['s1'], 'the shared one still waits for its post');
  assert.deepEqual(watcher.stale([7]), [7]);
  await watcher.check();
  assert.deepEqual(tellers, ['p1', 'p2', 's1']);
  assert.equal(announcer.available, true);
});

for (const [what, pull, watched] of [
  ['a teammate\'s pull request opened after the session started', { user: { login: 'ana-dev' }, body: 'Started by @ana-dev via Woodshed.' }, false],
  ['a teammate\'s pull request whose body names the owner', { user: { login: 'ana-dev' }, body: 'Started by @joel via Woodshed.' }, false],
  ['a pull request the App opened from the session\'s branch after it started', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' } }, true],
  ['a pull request another app opened from the session\'s branch', { user: { login: 'other-bot[bot]', type: 'Bot' } }, false],
  ['a pull request the App opened from a branch differing from the session\'s only in case', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/Joel-s1', repo: { full_name: 'acme/app' } } }, false],
  ['a pull request the App opened from the branch the console made for an issue\'s session', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/42-s1', repo: { full_name: 'acme/app' } } }, true],
  ['a pull request the App opened from a teammate\'s branch the session checked out', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/ana-dev-s1', repo: { full_name: 'acme/app' } } }, false],
  ['a pull request the App opened from an existing branch the session was started on', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'feature/shared', repo: { full_name: 'acme/app' } } }, false],
  ['a pull request the App opened from a fork\'s branch of the same name', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/joel-s1', repo: { full_name: 'someone/app' } } }, false],
  ['a pull request the App opened from another branch', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/other' } }, false],
  ['a pull request the App opened before the session started', { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, created_at: '2026-10-26T10:00:00Z' }, false],
]) {
  test(`a My Woodshed session watches ${what}: ${watched}`, async () => {
    const repo = { full_name: 'acme/app' };
    const { store, session, github } = setup({ pull: { head: { sha: 'abc', ref: 'woodshed/joel-s1', repo }, base: { repo }, ...pull } });
    const watcher = createPrAnnouncer({
      store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'), ownApp: () => ({ slug: 'woodshed-cloud', login: 'woodshed-cloud[bot]' }),
    });
    // The console made the session `woodshed/joel-s1` (or `woodshed/42-s1` for an issue), except a session started on
    // an existing branch, which has no branch of its own; each is checked out on the pull request's branch.
    const ref = pull.head?.ref ?? 'woodshed/joel-s1';
    const madeBranch = ref === 'feature/shared' ? undefined : ref === 'woodshed/42-s1' ? ref : 'woodshed/joel-s1';
    assert.equal(await watcher.track({ ...session, owner: 'joel', branch: ref, ...(madeBranch ? { madeBranch } : {}) }, null, { watch: true }), watched);
    assert.equal((store.state.slackPending ?? []).length, watched ? 1 : 0);
  });
}

test('a watch renewed by a resumed session starts its wait over', async () => {
  const { store, session, told, dropped, github } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  clock += 61 * MINUTE;
  watcher.renew(session.id);
  await watcher.check();
  assert.deepEqual([store.state.slackPending.length, dropped], [1, []]);
  assert.match(told[0], /asks for changes/);
});

test('an app\'s pull request waits for the App\'s login before it is watched or not', async () => {
  const repo = { full_name: 'acme/app' };
  const { store, session, github } = setup({ pull: { user: { login: 'woodshed-cloud[bot]', type: 'Bot' }, head: { sha: 'abc', ref: 'woodshed/joel-s1', repo }, base: { repo } } });
  let app = null;
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const watcher = createPrAnnouncer({ store, github, slack: null, gates: async () => GATES, now: () => clock, ownApp: () => app });
  const mine = { ...session, owner: 'joel', branch: 'woodshed/joel-s1', madeBranch: 'woodshed/joel-s1' };
  assert.equal(await watcher.track(mine, null, { watch: true }), 'later');
  const reads = github.reads;
  assert.equal(await watcher.track(mine, null, { watch: true }), 'later');
  assert.equal(github.reads, reads, 'not read again within the minute');
  clock += MINUTE;
  app = { slug: 'other', login: 'other-bot[bot]' };
  assert.equal(await watcher.track(mine, null, { watch: true }), false);
  app = { slug: 'woodshed-cloud', login: 'woodshed-cloud[bot]' };
  assert.equal(await watcher.track(mine, null, { watch: true }), true);
});

test('the pass note names a suite its path filters leave out as not run, not passed', async () => {
  const { store, session, told, github } = setup({ runs: [], files: ['docs/readme.md'] });
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  assert.match(told[0], /APPROVE \(https:[^)]*\), and e2e suite does not run for the files this PR changes\./);
  assert.doesNotMatch(told[0], /e2e suite passed/);
});

test('a watched session not typed into yet is told again at the next check', async () => {
  const { store, session, github, dropped } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let answer = 'later';
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return answer; }, dropped: (item, why) => { dropped.push(why); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  answer = true;
  clock += MINUTE;
  await watcher.check();
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 2, 'told again once, then not again');
  assert.deepEqual([dropped, store.state.slackPending.length], [[], 1]);
});

test('a watch whose wait runs out while GitHub is read tells the session nothing', async () => {
  const { store, session, github, dropped } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const { checkRuns } = github;
  github.checkRuns = async (sha) => { clock += 2 * MINUTE; return checkRuns(sha); };
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  clock += 59 * MINUTE;
  await watcher.check();
  assert.deepEqual([told, dropped], [[], ['watched as long as a pull request may wait']]);
});

test('the pass note of a pull request with no review says only its suites passed', () => {
  const text = passedNotesFor({ number: 7, sha: 'abcdef1', review: null, suites: [{ name: 'e2e suite' }], gates: { ...GATES, review: null } });
  assert.match(text, /^PR #7 at abcdef1 passed its suites: e2e suite passed\. If there is nothing left to do, run `gh pr checks 7`/);
  assert.doesNotMatch(text, /review/);
});

test('a resumed session\'s watch tells the new run where the pull request stands, whatever the old run heard', async () => {
  const { store, session, github } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return true; } },
  });
  const mine = { ...session, owner: 'joel' };
  await watcher.track(mine, null, { watch: true });
  await watcher.check();
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 1);
  watcher.renew(mine.id);
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 2, 'the verdict is told to the resumed run');
  assert.match(told[1], /asks for changes/);
});

test('a check whose GitHub reads span a resume tells the new run nothing from them', async () => {
  const { store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return true; } },
  });
  const mine = { ...session, owner: 'joel' };
  await watcher.track(mine, null, { watch: true });
  const { checkRuns } = github;
  let resumeDuringRead = true;
  github.checkRuns = async (sha) => {
    if (resumeDuringRead) {
      resumeDuringRead = false;
      watcher.renew(mine.id);
    }
    return checkRuns(sha);
  };
  await watcher.check();
  assert.deepEqual([told, store.state.slackPending[0].passedSha], [[], undefined], 'the old run\'s reads are dropped');
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 1, 'the new run is told on its own check');
});

test('a closed pull request read before a resume does not drop the renewed watch', async () => {
  const { store, session, github } = setup({ pull: { state: 'closed' } });
  const mine = { ...session, owner: 'joel' };
  const watcher = createPrAnnouncer({ store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z') });
  await watcher.track(mine, null, { watch: true });
  const { pull } = github;
  let resumeDuringRead = true;
  github.pull = async (number) => {
    const read = await pull(number);
    if (resumeDuringRead) {
      resumeDuringRead = false;
      watcher.renew(mine.id);
    }
    return read;
  };
  await watcher.check();
  assert.deepEqual(store.state.slackPending.map((p) => [p.number, p.run]), [[7, 1]]);
});

test('a watched session not told yet is tried each minute while webhooks flow, and back to the fallback once told', async () => {
  const { store, session, github } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let answer = 'later';
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, webhooksFlowing: () => true, fallbackMs: 5 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return answer; } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  answer = true;
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 2, 'tried again a minute later, not at the fallback');
  github.reviews = async () => [verdict('CHANGES_REQUESTED')];
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 2, 'told: read again only at the fallback or a webhook');
});

test('a private session\'s feedback asks its owner at the terminal, never Slack or a Needs a human comment', () => {
  const runs = [shard(1, 'failure')];
  for (const broken of [[{ suite: SUITE, outcome: 'failed' }], [{ suite: SUITE, outcome: 'skipped' }]]) {
    const text = feedbackFor({ number: 7, sha: 'abcdef1', review: verdict('CHANGES_REQUESTED'), broken, runs, gates: GATES, watch: true });
    assert.doesNotMatch(text, /Slack|Needs a human/);
    assert.match(text, /ask what to do, then wait for the answer/);
    assert.match(feedbackFor({ number: 7, sha: 'abcdef1', review: null, broken, runs, gates: GATES }), /Needs a human/, 'a shared session\'s is as it was');
  }
});

test('a watch whose session is on another pull request for now waits, keeping what it told, and goes on once it is back', async () => {
  const { store, session, github, dropped } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let where = 'yes';
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); }, listening: () => where },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  where = 'elsewhere';
  github.checkRuns = async () => [...allShards('success').slice(0, 3), shard(4, 'failure')];
  clock += MINUTE;
  await watcher.check();
  assert.deepEqual([told.length, dropped, store.state.slackPending.length], [1, [], 1], 'waits, told nothing');
  where = 'yes';
  clock += MINUTE;
  await watcher.check();
  assert.equal(told.length, 2);
  assert.match(told[1], /e2e suite failed/);
  assert.doesNotMatch(told[1], /asks for changes/, 'the verdict it heard before is not told again');
});

test('a watch that ran out is not started again by its session coming back, only by a resume', async () => {
  const { store, session, github, dropped } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); }, listening: () => 'elsewhere' },
  });
  const mine = { ...session, owner: 'joel' };
  await watcher.track(mine, null, { watch: true });
  clock += 61 * MINUTE;
  await watcher.check();
  assert.deepEqual([dropped, store.state.slackPending], [['watched as long as a pull request may wait'], []]);
  assert.equal(await watcher.track(mine, null, { watch: true }), false, 'back on it: not watched again');
  assert.deepEqual(store.state.slackPending, []);
  watcher.renew(mine.id);
  assert.equal(await watcher.track(mine, null, { watch: true }), true, 'resumed: watched again');
});

test('a waiting watch still ends when its pull request closes', async () => {
  const { store, session, github, dropped } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock,
    events: { feedback: () => true, dropped: (item, why) => { dropped.push(why); }, listening: () => 'elsewhere' },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  assert.equal(store.state.slackPending.length, 1);
  const { pull } = github;
  github.pull = async (number) => ({ ...(await pull(number)), state: 'closed' });
  clock += MINUTE;
  await watcher.check();
  assert.deepEqual([dropped, store.state.slackPending], [['closed'], []]);
});

test('a project removed while a watch reads its gates ends the watch, reading nothing of another repo', async () => {
  const { store, session, github, dropped } = setup();
  let gone = false;
  const defaultReads = [];
  const defaultRepo = { pull: async (number) => { defaultReads.push(number); return { number, state: 'closed', head: { sha: 'zzz' } }; } };
  const told = [];
  const watcher = createPrAnnouncer({
    store, github: defaultRepo, githubOf: (name) => (name === 'web' && !gone ? github : defaultRepo), slack: null,
    gates: async () => { gone = true; return GATES; }, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); }, listening: () => (gone ? 'ended' : 'yes') },
  });
  await watcher.track({ ...session, owner: 'joel', prUrl: 'https://github.com/acme/web/pull/7' }, { name: 'web', repo: 'acme/web' }, { watch: true });
  await watcher.check();
  assert.deepEqual([dropped, defaultReads, told], [['its session ended'], [], []]);
});

test('a push while a watch reads the gates tells nothing of the old commit', async () => {
  const { store, session, github } = setup();
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  const { pull } = github;
  let pushed = false;
  github.pull = async (number) => ({ ...(await pull(number)), head: { sha: pushed ? 'def' : 'abc' } });
  const { checkRuns } = github;
  github.checkRuns = async (sha) => { pushed = true; return checkRuns(sha); };
  await watcher.check();
  assert.deepEqual([told, store.state.slackPending[0].passedSha], [[], undefined]);
});

test('a pull request closed while a watch reads its gates ends the watch, telling nothing', async () => {
  const { store, session, github, dropped } = setup({ reviews: [verdict('CHANGES_REQUESTED')] });
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => { dropped.push(why); } },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  const { pull } = github;
  let closed = false;
  github.pull = async (number) => ({ ...(await pull(number)), state: closed ? 'closed' : 'open' });
  const { checkRuns } = github;
  github.checkRuns = async (sha) => { closed = true; return checkRuns(sha); };
  await watcher.check();
  assert.deepEqual([told, dropped, store.state.slackPending], [[], ['closed'], []]);
});

test('a session\'s ran-out watch is remembered however many others run out, and forgotten once the session is gone', async () => {
  const { store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const known = new Set(['s1']);
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => clock, giveUpMs: () => 60 * MINUTE,
    events: { feedback: () => true, listening: () => 'elsewhere' }, sessionKnown: (id) => known.has(id),
  });
  const mine = { ...session, owner: 'joel' };
  await watcher.track(mine, null, { watch: true });
  for (let n = 0; n < 600; n++) {
    known.add(`o${n}`);
    await watcher.track({ ...session, id: `o${n}`, owner: 'joel' }, null, { watch: true });
  }
  clock += 61 * MINUTE;
  await watcher.check();
  assert.equal(Object.keys(store.state.watchesExpired).length, 601);
  assert.equal(await watcher.track(mine, null, { watch: true }), false, 'still remembered');
  known.delete('s1');
  await watcher.check();
  assert.equal(store.state.watchesExpired.s1, undefined);
});

test('a waiting watch ends when its project file drops every gate', async () => {
  const { store, session, github, dropped } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const holder = { gates: GATES };
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => holder.gates, now: () => clock,
    events: { feedback: () => true, dropped: (item, why) => { dropped.push(why); }, listening: () => 'elsewhere' },
  });
  await watcher.track({ ...session, owner: 'joel' }, null, { watch: true });
  await watcher.check();
  holder.gates = null;
  clock += MINUTE;
  await watcher.check();
  assert.deepEqual([dropped, store.state.slackPending], [['no review or suite to watch'], []]);
});

// A trusted Low merge-risk check and a passing QA check on the head, so the brief's tier is Low and QA passed. The
// Merge risk check links run 41700000001, which the harness maps to review.yml on `abc`, so the console trusts it.
const LOW_RISK = {
  name: 'Merge risk', app: { slug: 'github-actions' }, head_sha: 'abc', status: 'completed', conclusion: 'neutral',
  output: { title: 'Low: a one-line copy change', summary: '' }, details_url: 'https://github.com/acme/app/actions/runs/41700000001',
};
const QA_PASS = { name: 'QA', app: { slug: 'github-actions' }, status: 'completed', conclusion: 'success', output: { title: 'Pass: 2 test cases passed' } };
const OWN_BRANCH = { head: { sha: 'abc', repo: { full_name: 'acme/app' } }, base: { ref: 'main', repo: { full_name: 'acme/app', default_branch: 'main' } } };
const AUTO = (over = {}) => ({ ...GATES, autoMerge: { enabled: true, tiers: ['Low'], paths: ['docs/'], ...over } });

function autoSetup(gatesOver, setupOver = {}) {
  const calls = { merged: [], enqueued: [] };
  const s = setup({
    runs: [...allShards('success'), LOW_RISK, QA_PASS],
    pull: { labels: [{ name: 'qa' }], ...OWN_BRANCH, ...(setupOver.pull ?? {}) }, files: ['docs/x.md'], gates: gatesOver,
    ...setupOver, ...(setupOver.pull ? { pull: { labels: [{ name: 'qa' }], ...OWN_BRANCH, ...setupOver.pull } } : {}),
  });
  s.github.mergeInfo = async () => ({ nodeId: 'PR_1', headSha: 'abc', state: 'open', draft: false, mergeableState: 'clean', mergeQueueEnabled: false, inMergeQueue: false, ...(setupOver.mergeInfo ?? {}) });
  s.github.squashMergePull = async (number, headSha, subject) => { calls.merged.push({ number, headSha, subject }); return 'd'.repeat(40); };
  s.github.combinedStatus = async () => setupOver.status ?? 'pending';
  s.github.enqueuePull = async (nodeId, headSha) => { calls.enqueued.push({ nodeId, headSha }); return 1; };
  return { ...s, calls };
}

test('auto-merge: an eligible pull request is squash-merged when there is no merge queue', async () => {
  const { announcer, session, calls } = autoSetup(AUTO());
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(calls.merged, [{ number: 7, headSha: 'abc', subject: 'Add GTM (#7)' }]);
  assert.deepEqual(calls.enqueued, []);
});

test('auto-merge: it enqueues instead when the base branch has a merge queue', async () => {
  const { announcer, session, calls } = autoSetup(AUTO(), { mergeInfo: { mergeQueueEnabled: true } });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(calls.enqueued, [{ nodeId: 'PR_1', headSha: 'abc' }]);
  assert.deepEqual(calls.merged, []);
});

test('auto-merge: off, a disallowed tier, and a file outside the paths each hold it', async () => {
  for (const over of [{ enabled: false }, { tiers: ['Medium'] }, { paths: ['src/'] }]) {
    const { announcer, session, calls } = autoSetup(AUTO(over));
    await announcer.track(session);
    await announcer.check();
    assert.deepEqual([calls.merged, calls.enqueued], [[], []], JSON.stringify(over));
  }
});

test('auto-merge: a head that moved since the brief is not merged', async () => {
  const { announcer, session, calls } = autoSetup(AUTO(), { mergeInfo: { headSha: 'moved' } });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, calls.enqueued], [[], []]);
});

test('auto-merge: a failing check that is not a configured suite holds it', async () => {
  const lint = { name: 'lint', app: { slug: 'github-actions' }, head_sha: 'abc', status: 'completed', conclusion: 'failure' };
  const { announcer, session, calls } = autoSetup(AUTO(), { runs: [...allShards('success'), LOW_RISK, QA_PASS, lint] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, calls.enqueued], [[], []]);
});

test('auto-merge: only the console pullRequests.runsOn names merges', async () => {
  const other = autoSetup({ ...AUTO(), runsOn: 'woodshed-internal[bot]' }, { ownApp: { slug: 'woodshed-cloud', login: 'woodshed-cloud[bot]' } });
  await other.announcer.track(other.session);
  await other.announcer.check();
  assert.deepEqual([other.calls.merged, other.calls.enqueued], [[], []], 'another console holds it');
  const named = autoSetup({ ...AUTO(), runsOn: 'woodshed-internal[bot]' }, { ownApp: { slug: 'woodshed-internal', login: 'woodshed-internal[bot]' } });
  await named.announcer.track(named.session);
  await named.announcer.check();
  assert.equal(named.calls.merged.length, 1, 'the named console merges');
});

test('auto-merge: a runsOn naming one of an App\'s consoles merges only from that console', async () => {
  const app = { slug: 'woodshed-cloud', login: 'woodshed-cloud[bot]' };
  const gates = { ...AUTO(), runsOn: 'woodshed-cloud[bot]/team-a' };
  const other = autoSetup(gates, { ownApp: app, runsOnName: 'team-b' });
  await other.announcer.track(other.session);
  await other.announcer.check();
  assert.deepEqual([other.calls.merged, other.calls.enqueued], [[], []], 'another console of the same App holds it');
  const named = autoSetup(gates, { ownApp: app, runsOnName: 'team-a' });
  await named.announcer.track(named.session);
  await named.announcer.check();
  assert.equal(named.calls.merged.length, 1, 'the named console merges');
});

test('auto-merge: a branch from a fork, or from a deleted fork, is not merged', async () => {
  for (const repo of [{ full_name: 'someone/app' }, null]) {
    const { announcer, session, calls } = autoSetup(AUTO(), { pull: { head: { sha: 'abc', repo } } });
    await announcer.track(session);
    await announcer.check();
    assert.deepEqual([calls.merged, calls.enqueued], [[], []], JSON.stringify(repo));
  }
});

test('auto-merge: QA with nothing to test passes only for a change the paths confine', async () => {
  const skipped = { ...QA_PASS, conclusion: 'neutral', output: { title: 'Not covered: nothing to test' } };
  const runs = [...allShards('success'), LOW_RISK, skipped];
  const inPaths = autoSetup(AUTO(), { runs });
  await inPaths.announcer.track(inPaths.session);
  await inPaths.announcer.check();
  assert.equal(inPaths.calls.merged.length, 1, 'a docs change QA had nothing to test in merges');
  const anyPath = autoSetup(AUTO({ paths: [] }), { runs, files: ['src/app.ts'] });
  await anyPath.announcer.track(anyPath.session);
  await anyPath.announcer.check();
  assert.deepEqual(anyPath.calls.merged, [], 'with no paths, QA has to pass');
});

test('auto-merge: a change to the repo\'s CI or agent instructions waits for a person', async () => {
  for (const name of ['.github/workflows/ci.yml', 'docs/CLAUDE.md']) {
    const { announcer, session, calls } = autoSetup(AUTO({ paths: [] }), { files: [name] });
    await announcer.track(session);
    await announcer.check();
    assert.deepEqual([calls.merged, calls.enqueued], [[], []], name);
  }
});

test('auto-merge: a pull request that weakens its tests waits for a person', async () => {
  const weaker = { filename: 'src/a.test.ts', previousFilename: null, status: 'modified', patch: "+  it.skip('works', () => {" };
  const { announcer, session, calls } = autoSetup(AUTO({ paths: [] }), { files: [weaker] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, calls.enqueued], [[], []]);
});

test('auto-merge: a check still running holds the post, and once it passes the pull request is posted once and merged', async () => {
  const lint = (status, conclusion) => ({ name: 'lint', app: { slug: 'github-actions' }, head_sha: 'abc', status, conclusion });
  const { announcer, github, slack, store, session, calls, advance, dropped } = autoSetup(AUTO(), { runs: [...allShards('success'), LOW_RISK, QA_PASS, lint('in_progress', null)] });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, slack.posts], [[], []], 'neither posted nor merged while lint runs');
  assert.deepEqual(dropped, []);
  assert.deepEqual([...announcer.waitingSessions()], ['s1']);
  github.checkRuns = async () => [...allShards('success'), LOW_RISK, QA_PASS, lint('completed', 'success')];
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'posted once lint passed');
  assert.equal(calls.merged.length, 1, 'and merged');
  advance(5 * MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'not posted again');
  assert.deepEqual(store.state.slackPending, []);
});

test('auto-merge: a check that fails holds the post, and the pull request goes unmerged', async () => {
  const lint = (status, conclusion) => ({ name: 'lint', app: { slug: 'github-actions' }, head_sha: 'abc', status, conclusion });
  const { announcer, github, store, session, calls, advance, told } = autoSetup(AUTO(), { runs: [...allShards('success'), LOW_RISK, QA_PASS, lint('in_progress', null)] });
  await announcer.track(session);
  await announcer.check();
  github.checkRuns = async () => [...allShards('success'), LOW_RISK, QA_PASS, lint('completed', 'failure')];
  advance(5 * 60 * 1000);
  await announcer.check();
  assert.deepEqual(calls.merged, []);
  assert.equal(store.state.slackPending.length, 1, 'still waiting, for its post');
  assert.equal(store.state.slackPending[0].autoMergeSince, undefined);
  assert.match(told.at(-1), /1 check failed on abc: lint/, 'its session hears the failed check');
});

test('auto-merge: a pull request into a branch other than the default one is not merged', async () => {
  const { announcer, session, calls } = autoSetup(AUTO(), { pull: { base: { ref: 'release-1', repo: { full_name: 'acme/app', default_branch: 'main' } } } });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, calls.enqueued], [[], []]);
});

test('auto-merge: a commit status failing or pending holds it until GitHub no longer calls it unstable', async () => {
  const { announcer, github, store, session, calls, advance } = autoSetup(AUTO(), { mergeInfo: { mergeableState: 'unstable' } });
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([calls.merged, calls.enqueued], [[], []]);
  assert.equal(store.state.slackPending.length, 1, 'decided again later');
  const read = github.mergeInfo;
  github.mergeInfo = async (n) => ({ ...(await read(n)), mergeableState: 'clean' });
  advance(5 * 60 * 1000);
  await announcer.check();
  assert.equal(calls.merged.length, 1);
});

test('auto-merge: a failing commit status holds it for good, and GitHub still working it out is decided again', async () => {
  const failing = autoSetup(AUTO(), { mergeInfo: { mergeableState: 'unstable' }, status: 'failure' });
  await failing.announcer.track(failing.session);
  await failing.announcer.check();
  assert.deepEqual(failing.calls.merged, []);
  assert.deepEqual(failing.store.state.slackPending, [], 'not read again');
  const unknown = autoSetup(AUTO(), { mergeInfo: { mergeableState: 'unknown' } });
  await unknown.announcer.track(unknown.session);
  await unknown.announcer.check();
  assert.equal(unknown.store.state.slackPending.length, 1, 'read again');
});

test('auto-merge: a merge waiting on checks is read every 5 minutes and let go after 3 hours', async () => {
  const { announcer, github, store, session, calls, advance } = autoSetup(AUTO(), { mergeInfo: { mergeableState: 'unstable' } });
  await announcer.track(session);
  await announcer.check();
  let reads = 0;
  const read = github.mergeInfo;
  github.mergeInfo = async (n) => { reads++; return read(n); };
  advance(2 * 60 * 1000);
  await announcer.check();
  assert.equal(reads, 0, 'not read again within 5 minutes');
  advance(3 * 60 * 1000);
  await announcer.check();
  assert.equal(reads, 1);
  advance(3 * 60 * 60 * 1000);
  await announcer.check();
  assert.deepEqual(calls.merged, []);
  assert.deepEqual(store.state.slackPending, [], 'let go once the wait ran out');
});

test('auto-merge: the Slack post gets a :merge: reaction and a line in its thread once the console merges it', async () => {
  const { announcer, slack, session, calls } = autoSetup(AUTO());
  slack.postResult = { channel: 'C1', ts: '111.222' };
  await announcer.track(session);
  await announcer.check();
  assert.equal(calls.merged.length, 1);
  assert.deepEqual(slack.reactions, [{ channel: 'C1', ts: '111.222', name: 'merge' }]);
  assert.deepEqual(slack.replies, [{ channel: 'C1', threadTs: '111.222', markdown: '🤖 Merged as `ddddddd`: Low merge risk, within the auto-merge rules.' }]);
});

test('auto-merge: a pull request added to the merge queue says so in its thread', async () => {
  const { announcer, slack, session } = autoSetup(AUTO(), { mergeInfo: { mergeQueueEnabled: true } });
  slack.postResult = { channel: 'C1', ts: '111.222' };
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.replies.map((r) => r.markdown), ['🤖 Added to the merge queue: Low merge risk, within the auto-merge rules.']);
});

test('auto-merge: a held pull request gets nothing in Slack beyond its post', async () => {
  const { announcer, slack, session } = autoSetup(AUTO({ tiers: ['Medium'] }));
  slack.postResult = { channel: 'C1', ts: '111.222' };
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual([slack.reactions, slack.replies], [[], []]);
});

test('auto-merge: a workspace without a :merge: emoji gets a check mark instead', async () => {
  const { announcer, slack, session } = autoSetup(AUTO());
  slack.postResult = { channel: 'C1', ts: '111.222' };
  slack.missingEmoji = ['merge'];
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.reactions.map((r) => r.name), ['merge', 'white_check_mark']);
});

test('auto-merge: a :merge: reaction refused for another reason is not swapped for a check mark', async () => {
  const { announcer, slack, session } = autoSetup(AUTO());
  slack.postResult = { channel: 'C1', ts: '111.222' };
  slack.reactError = 'already_reacted';
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.reactions.map((r) => r.name), ['merge']);
});

// A conflict with the base branch: GitHub's `mergeable_state` is `dirty` once another pull request merged under it.
const APP = { name: 'app', repo: 'acme/app', default: true };
const DIRTY = { mergeable_state: 'dirty', base: { ref: 'main', sha: 'base1' } };

test('a waiting pull request that conflicts with its base is not posted: its session is told to merge the base in, once per head', async () => {
  const { slack, store, session, github } = setup({ pull: DIRTY });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const conflicted = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text, opts) => { told.push({ text, why: opts?.why }); return true; } },
  });
  await conflicted.track(session, APP);
  await conflicted.check();
  assert.deepEqual(slack.posts, [], 'approved and green, but not posted while it conflicts');
  assert.deepEqual(told.map((t) => t.why), ['merge conflict']);
  assert.match(told[0].text, /^PR #7 at abc now conflicts with main/);
  assert.match(told[0].text, /git merge origin\/main/);
  assert.match(told[0].text, /subject that has \[review\]\[e2e\]/, 'the merge commit runs the gates again');
  assert.match(told[0].text, /Needs a human:/, 'a shared session asks GitHub when it cannot decide');
  clock += MINUTE;
  await conflicted.check();
  assert.equal(told.length, 1, 'the same head is not told again');
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), head: { sha: 'def' } });
  clock += MINUTE;
  await conflicted.check();
  assert.equal(told.length, 2, 'a new head that still conflicts is told again');
  assert.equal(store.state.slackPending.length, 1, 'it keeps waiting');
});

test('a posted pull request is followed, and a conflict puts it back to wait and resumes its session with it', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const dropped = [];
  slack.postResult = { channel: 'C1', ts: '111.222' };
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    // Only the conflict is heard: an approval heard would hold the post for its grace period.
    events: { feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push({ text, why: opts.why }), true) : false), dropped: (item, why) => { dropped.push(why); }, resumable: () => true },
  });
  await announcer.track(session, APP);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.deepEqual([store.state.slackPending, dropped], [[], ['ready to merge']], 'it can merge at once, so its session stops');
  assert.deepEqual(store.state.slackPosted.map((e) => [e.number, e.sessionId, e.post]), [[7, 's1', { channel: 'C1', ts: '111.222' }]]);

  // main moves on and the pull request now conflicts: it is read again five minutes on.
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  clock += MINUTE;
  await announcer.check();
  assert.equal(told.length, 0, 'read every five minutes, not every minute');
  clock += 5 * MINUTE;
  await announcer.check();
  assert.deepEqual(told.map((t) => t.why), ['merge conflict']);
  assert.match(told[0].text, /now conflicts with main/);
  assert.deepEqual(store.state.slackPosted, [], 'no longer followed: it waits again');
  assert.equal(store.state.slackPending.length, 1);
  assert.deepEqual(store.state.slackPending[0].post, { channel: 'C1', ts: '111.222' }, 'it keeps where its post is');

  // The session merged main in and pushed: approved and green on the new head, it goes back in the post's thread.
  github.pull = async (n) => ({ ...(await pull(n)), mergeable_state: 'clean', base: { ref: 'main' }, head: { sha: 'abc' } });
  clock += MINUTE;
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'not posted again');
  const back = slack.replies.find((r) => /conflicts with `main` are resolved/.test(r.markdown));
  assert.ok(back, 'a reply in its thread says so');
  assert.deepEqual([back.channel, back.threadTs], ['C1', '111.222']);
  assert.deepEqual(dropped, ['ready to merge', 'ready to merge'], 'its session stops again once it can merge');
  assert.equal(store.state.slackPosted.length, 1, 'and it is followed again');
});

test('a posted pull request stops being followed once it closes or its session can no longer be resumed', async () => {
  for (const [why, pull, resumable] of [['closed', { state: 'closed' }, true], ['its session can no longer be resumed', {}, false]]) {
    const { slack, store, session, github } = setup();
    let clock = Date.parse('2026-10-26T12:00:00.000Z');
    const told = [];
    const announcer = createPrAnnouncer({
      store, github, slack, gates: async () => GATES, now: () => clock,
      events: { feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), resumable: () => resumable },
    });
    await announcer.track(session, APP);
    await announcer.check();
    assert.equal(store.state.slackPosted.length, 1);
    const { pull: read } = github;
    github.pull = async (n) => ({ ...(await read(n)), ...DIRTY, ...pull });
    clock += 5 * MINUTE;
    await announcer.check();
    assert.deepEqual([store.state.slackPosted, store.state.slackPending, told], [[], [], []], why);
  }
});

test('a posted pull request marked due by a webhook is read before its five minutes are up', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), resumable: () => true },
  });
  await announcer.track(session, APP);
  await announcer.check();
  assert.equal(store.state.slackPosted.length, 1);
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  clock += MINUTE;
  announcer.stale([7]);
  await announcer.check();
  assert.equal(told.length, 1);
});

test('a watched pull request that conflicts tells its session so rather than that it passed', async () => {
  const { store, session, github } = setup({ pull: { ...DIRTY, user: { login: 'joel' } } });
  const told = [];
  const watcher = createPrAnnouncer({
    store, github, slack: null, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; }, listening: () => 'yes' },
  });
  await watcher.track({ ...session, owner: 'joel' }, APP, { watch: true });
  await watcher.check();
  assert.equal(told.length, 1);
  assert.match(told[0], /now conflicts with main/);
  assert.match(told[0], /ask what to do/, 'its owner is asked, at its terminal');
  assert.doesNotMatch(told[0], /passed its review/);
  assert.equal(store.state.slackPosted, undefined, 'a watch is never posted, so never followed');
});

test('a pull request that gave up while it conflicts says so in its Needs a human comment', async () => {
  const { announcer, github, session, advance, dropped } = setup({ pull: DIRTY });
  await announcer.track(session, APP);
  advance(8 * 24 * 60 * MINUTE);
  await announcer.check();
  assert.deepEqual(dropped, ['not approved and green in time']);
  assert.match(github.comments[0].body, /It conflicts with `main`\./);
});

test('a followed post is bound to its repo: a default project replaced by another repo never reads or replies for it', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let repo = 'acme/app';
  const told = [];
  slack.postResult = { channel: 'C1', ts: '111.222' };
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: {
      feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), resumable: () => true,
      sameRepo: (item) => item.repo === repo,
    },
  });
  await announcer.track(session, APP);
  await announcer.check();
  assert.deepEqual(store.state.slackPosted.map((e) => e.repo), ['acme/app']);
  // The console restarts with another repo as its default, whose #7 conflicts.
  repo = 'acme/other';
  const reads = github.reads;
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  clock += 5 * MINUTE;
  await announcer.check();
  assert.deepEqual([store.state.slackPosted, store.state.slackPending, told], [[], [], []]);
  assert.equal(github.reads, reads, 'the other repo\'s #7 is not even read');
});

test('a pull request put back to wait whose repo changed meanwhile is dropped, not replied in the old thread', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let repo = 'acme/app';
  const told = [];
  slack.postResult = { channel: 'C1', ts: '111.222' };
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), resumable: () => true, sameRepo: (item) => item.repo === repo },
  });
  await announcer.track(session, APP);
  await announcer.check();
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  clock += 5 * MINUTE;
  await announcer.check();
  assert.equal(store.state.slackPending.length, 1);
  repo = 'acme/other';
  github.pull = async (n) => ({ ...(await pull(n)), mergeable_state: 'clean', base: { ref: 'main' } });
  clock += MINUTE;
  await announcer.check();
  assert.deepEqual([store.state.slackPending, slack.posts.length], [[], 1]);
  assert.equal(slack.replies.filter((r) => /are resolved/.test(r.markdown)).length, 0, 'nothing in the old thread');
});

test('a pull request put back to wait whose repo changed meanwhile is dropped before it is read, the other repo\'s conflict told to nobody', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let repo = 'acme/app';
  const told = [];
  const gaveUp = [];
  slack.postResult = { channel: 'C1', ts: '111.222' };
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: {
      feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), resumable: () => true,
      sameRepo: (item) => item.repo === repo, gaveUp: (item, info) => gaveUp.push(info),
    },
  });
  await announcer.track(session, APP);
  await announcer.check();
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  clock += 5 * MINUTE;
  await announcer.check();
  assert.deepEqual([told.length, store.state.slackPending.length], [1, 1]);
  // Restarted with another repo as the default, whose #7 also conflicts, on a new head.
  repo = 'acme/other';
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY, head: { sha: 'other-head' } });
  const reads = github.reads;
  const comments = github.comments.length;
  clock += MINUTE;
  await announcer.check();
  assert.equal(github.reads, reads, 'not read');
  assert.deepEqual([told.length, gaveUp, store.state.slackPending, github.comments.length], [1, [], [], comments]);
});

test('a ready pull request still unknown once it has waited as long as it may is posted without the answer', async () => {
  const { announcer, slack, session, advance } = setup({ pull: { mergeable_state: 'unknown' } });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 0);
  advance(8 * 24 * 60 * MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
});

test('a pull request saved with no repo kept is neither posted nor followed', async () => {
  const { announcer, slack, store, dropped } = setup();
  store.state.slackPending = [{ number: 7, sessionId: 's1', since: '2026-10-26T12:00:00.000Z' }];
  await announcer.check();
  assert.deepEqual([slack.posts.length, store.state.slackPosted ?? [], dropped], [0, [], ['tracked before items kept their repo']]);
});

test('a ready pull request waits while GitHub has not worked out whether it conflicts', async () => {
  const { announcer, slack, session, github, advance } = setup({ pull: { mergeable_state: 'unknown' } });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 0);
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), mergeable_state: 'clean' });
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1);
});

test('a conflict ends an auto-merge wait at once, and its session is told while the pull request waits to merge', async () => {
  const { slack, store, session, github } = setup();
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const dropped = [];
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text, opts) => (opts?.why === 'merge conflict' ? (told.push(text), true) : false), dropped: (item, why) => dropped.push(why), resumable: () => true },
  });
  await announcer.track(session, APP);
  // As if posted and waiting on a check still running for its merge.
  Object.assign(store.state.slackPending[0], { autoMergeSince: new Date(clock).toISOString(), post: { channel: 'C1', ts: '1.2' } });
  store.state.slackPosted = [{ number: 7, sessionId: 's1', repo: 'acme/app', post: { channel: 'C1', ts: '1.2' } }];
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  await announcer.check();
  assert.deepEqual(dropped, [], 'it waits on, until it can merge');
  assert.equal(told.length, 1, 'its session hears the conflict on the same pass');
  assert.match(told[0], /now conflicts with main/);
  assert.equal(store.state.slackPending.length, 1);
  assert.equal(store.state.slackPending[0].autoMergeSince, undefined, 'no longer deciding its merge');
});

test('a resume that throws is tried again for the same head', async () => {
  const { slack, store, session, github } = setup({ pull: DIRTY });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let fail = true;
  const told = [];
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { if (fail) throw new Error('launcher down'); told.push(text); return true; } },
  });
  await announcer.track(session, APP);
  await announcer.check();
  fail = false;
  clock += MINUTE;
  await announcer.check();
  assert.equal(told.length, 1);
});

test('the conflict note quotes a base branch a shell would read otherwise', async () => {
  const { conflictFor } = await import('./prMessages.mjs');
  assert.match(conflictFor({ number: 7, sha: 'abc1234', base: 'main', gates: null }), /`git fetch origin main` and `git merge origin\/main`/);
  assert.match(conflictFor({ number: 7, sha: 'abc1234', base: "rel;it's", gates: null }), /`git fetch origin 'rel;it'\\''s'` and `git merge 'origin\/rel;it'\\''s'`/);
});

test('a posted pull request that gave up says its post was not updated, not that it was never posted', async () => {
  const { gaveUpComment } = await import('./prMessages.mjs');
  const pull = { head: { sha: 'abc1234' }, base: { ref: 'main' } };
  assert.match(gaveUpComment({ starter: null, pull, review: null, suites: [], gates: null, conflict: true, postedBefore: true }), /so its Slack post was not updated\. .*It conflicts with `main`\./);
  assert.match(gaveUpComment({ starter: null, pull, review: null, suites: [], gates: null }), /so it was not posted to Slack/);
});

test('an auto-merge wait with no followed post, saved before posts were followed, goes on waiting to merge through a conflict', async () => {
  const { slack, store, session, github } = setup();
  const dropped = [];
  const told = [];
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    events: { feedback: (item, text) => { told.push(text); return true; }, dropped: (item, why) => dropped.push(why), resumable: () => true },
  });
  await announcer.track(session, APP);
  Object.assign(store.state.slackPending[0], { autoMergeSince: '2026-10-26T12:00:00.000Z', post: { channel: 'C1', ts: '1.2' } });
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  await announcer.check();
  assert.deepEqual(dropped, [], 'not let go');
  const [item] = store.state.slackPending;
  assert.deepEqual([item.autoMergeSince, Boolean(item.mergeSince)], [undefined, true], 'no longer deciding its merge: waiting until it can merge');
  assert.equal(told.length, 1);
  assert.match(told[0], /now conflicts with main/, 'its session hears the conflict');
});

test('a ready pull request GitHub has not worked out is read again a minute later, even while webhooks flow', async () => {
  const { announcer, slack, session, github, advance, store } = setup({ pull: { mergeable_state: 'unknown' }, flowing: true });
  await announcer.track(session);
  await announcer.check();
  assert.equal(slack.posts.length, 0);
  assert.ok(store.state.slackPending[0].unknownSince);
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), mergeable_state: 'clean' });
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'not left to the five-minute fallback');
});

test('a waiting pull request tracked before items kept their repo hears nothing of a conflict, and its gave-up comment names none', async () => {
  const { slack, store, session, github, advance } = setup({ pull: DIRTY });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  const told = [];
  const announcer = createPrAnnouncer({
    store, github, slack, gates: async () => GATES, now: () => clock,
    events: { feedback: (item, text) => { told.push(text); return true; }, sameRepo: () => false },
  });
  void advance;
  // As saved by a console before this one: no repo.
  store.state.slackPending = [{ number: 7, sessionId: 's1', since: new Date(clock).toISOString() }];
  await announcer.check();
  assert.ok(told.every((t) => !/conflicts with/.test(t)), 'no conflict note');
  assert.ok(told.every((t) => !/\bbase1\b|now conflicts/.test(t)));
  clock += 8 * 24 * 60 * MINUTE;
  await announcer.check();
  assert.ok(github.comments.every((c) => !/conflicts with/.test(c.body)), 'the gave-up comment names no conflict');
  void session;
});

test('a shared session reporting a pull request on another repo than its project is not tracked', async () => {
  const { announcer, store, session } = setup();
  assert.equal(await announcer.track({ ...session, prUrl: 'https://github.com/acme/elsewhere/pull/7' }, APP), false);
  assert.equal(await announcer.track({ ...session, prUrl: 'https://github.com/acme/elsewhere/pull/7' }, APP, { watch: true }), false);
  assert.deepEqual(store.state.slackPending ?? [], []);
  assert.equal(await announcer.track(session, APP), true, 'its own repo\'s is');
});

test('the minute\'s reads for an unknown merge state stop once the pull request is no longer ready', async () => {
  const { announcer, session, github, advance, store } = setup({ pull: { mergeable_state: 'unknown' }, flowing: true });
  await announcer.track(session, APP);
  await announcer.check();
  assert.ok(store.state.slackPending[0].unknownSince);
  const { pull } = github;
  github.pull = async (n) => ({ ...(await pull(n)), ...DIRTY });
  advance(MINUTE);
  await announcer.check();
  assert.equal(store.state.slackPending[0].unknownSince, undefined, 'cleared on the conflict');
});

test('a project removed during a check that gives up writes nothing, on its repo or the default one', async () => {
  const { store, session, github } = setup({ pull: { ...DIRTY } });
  let clock = Date.parse('2026-10-26T12:00:00.000Z');
  let gone = false;
  const defaultRepo = { comments: [], comment: async (number, body) => { defaultRepo.comments.push({ number, body }); return 1; }, pull: async () => { throw new Error('the default repo was read'); } };
  const gaveUp = [];
  const { pull } = github;
  // The project leaves once its pull request has been read.
  github.pull = async (n) => { const read = await pull(n); gone = true; return read; };
  const announcer = createPrAnnouncer({
    store, github: defaultRepo, githubOf: (name) => (name === 'web' && !gone ? github : defaultRepo), slack: { available: true, postPr: async () => true },
    gates: async () => GATES, now: () => clock,
    events: { feedback: () => true, gaveUp: (item, info) => gaveUp.push(info), sameRepo: (item) => !gone && item.repo === 'acme/web' },
  });
  await announcer.track({ ...session, prUrl: 'https://github.com/acme/web/pull/7' }, { name: 'web', repo: 'acme/web' });
  gone = false;
  clock += 8 * 24 * 60 * MINUTE;
  await announcer.check();
  assert.deepEqual([defaultRepo.comments, github.comments, gaveUp, store.state.slackPending], [[], [], [], []]);
});

// After the post: the pull request, and its session, wait until it can merge.

const HOUR = 60 * MINUTE;
const thread = (id, isResolved = false) => ({ id, isResolved, isOutdated: false, commentId: null, author: 'mia-dev' });
// Threads a person opens once the pull request is in Slack: before the post there are none, or it would be held.
function threadsAfterPost({ github, slack }, list) {
  github.threads = list;
  github.reviewThreads = async () => (slack.posts.length ? github.threads : []);
}

test('what keeps a pull request from merging: CI, the latest review at the head, review threads, a draft or a conflict', () => {
  const pull = { head: { sha: 'abc1234567' } };
  const ok = { pull, runs: allShards('success'), reviews: [verdict('APPROVED', 'abc1234567')], threads: [] };
  assert.deepEqual(mergeBlockers(ok), []);
  const kinds = (over) => mergeBlockers({ ...ok, ...over }).map((b) => b.kind);
  assert.deepEqual(kinds({ runs: [shard(1, null, 'in_progress'), shard(2, 'failure')] }), ['failing', 'running']);
  assert.deepEqual(kinds({ runs: [{ name: 'Merge risk', status: 'completed', conclusion: 'failure' }], ignore: ['Merge risk'] }), [], 'the merge risk check is the review\'s tier, not CI');
  assert.deepEqual(kinds({ reviews: [] }), ['review']);
  assert.deepEqual(kinds({ reviews: [verdict('APPROVED', 'old')] }), ['review'], 'an approval of an older commit');
  assert.deepEqual(kinds({ reviews: [verdict('APPROVED', 'abc1234567'), { ...verdict('COMMENTED', 'abc1234567') }] }), [], 'a comment is no verdict');
  const human = (state) => ({ id: 99, user: { login: 'mia-dev' }, state, commit_id: 'abc1234567', html_url: 'https://github.com/acme/app/pull/7#pullrequestreview-99' });
  assert.deepEqual(kinds({ reviews: [human('CHANGES_REQUESTED'), verdict('APPROVED', 'abc1234567')] }), ['changes'], 'a reviewer\'s changes stand until they approve');
  assert.deepEqual(kinds({ reviews: [human('CHANGES_REQUESTED'), verdict('APPROVED', 'abc1234567'), human('APPROVED')] }), []);
  assert.deepEqual(kinds({ threads: [thread('T1'), thread('T2', true), { ...thread('T3'), isOutdated: true }] }), ['threads']);
  assert.match(mergeBlockers({ ...ok, threads: [thread('T1'), thread('T3')] })[0].text, /^2 review threads unresolved$/);
  assert.deepEqual(kinds({ pull: { ...pull, draft: true, mergeable_state: 'dirty' } }), ['draft', 'conflict']);
  assert.deepEqual(mergeBlockers({ ...ok, runs: [shard(1, null, 'in_progress')], reviews: [] }).map((b) => b.act), [false, false], 'nothing to act on, only to wait for');
});

test('a posted pull request with an unresolved thread keeps its session, which hears it once, until it can merge', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const ctx = setup({ heard: true, gates: { ...GATES, qa: null } });
  const { announcer, github, dropped, posted, told, store, advance, session } = ctx;
  threadsAfterPost(ctx, [thread('T1')]);
  await announcer.track(session);
  await announcer.check();
  advance(6 * MINUTE);
  await announcer.check();
  assert.deepEqual([posted, dropped], [[7], []], 'posted, and still waiting');
  assert.deepEqual([...announcer.waitingSessions()], ['s1'], 'its session is kept, and shows in review');
  assert.equal(told.length, 2, 'the approval, then what keeps it from merging');
  assert.match(told[1], /^PR #7 is in Slack, but cannot merge yet at abc: 1 review thread unresolved\. This session stays until it can/);
  assert.match(told[1], /resolveReviewThread/);
  assert.match(told[1], /\[review\]\[e2e\]/, 'the re-run tags, for a commit it pushes');
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, 2, 'not told again while nothing changed');
  github.threads = [thread('T1', true)];
  announcer.stale([7]);
  await announcer.check();
  assert.deepEqual(dropped, ['ready to merge']);
  assert.deepEqual(store.state.slackPending, []);
  assert.ok(log.mock.calls.some((c) => c.arguments[0] === 'slack: posted pull request cannot merge yet'));
});

test('a commit pushed after the post waits for CI and a new approval of the head, and the session hears only what it can act on', async () => {
  const { announcer, github, slack, dropped, told, advance, session } = setup({ heard: false, gates: { ...GATES, qa: null } });
  await announcer.track(session);
  // Posted on abc; by the time it is read for whether it can merge, def was pushed.
  const pull = github.pull;
  let reads = 0;
  github.pull = async (n) => ({ ...(await pull(n)), head: { sha: reads++ < 1 ? 'abc' : 'def' } });
  await announcer.check();
  assert.equal(slack.posts.length, 1);
  assert.deepEqual(dropped, [], 'the approval is of abc, the head is def');
  assert.equal(told.length, 1, 'only the approval note: nothing to act on, a review to wait for');
  github.checkRuns = async () => [shard(1, 'failure'), shard(2), shard(3), shard(4)];
  advance(MINUTE);
  await announcer.check();
  assert.match(told.at(-1), /cannot merge yet at def: 1 check failed on def: e2e run \(1\/4\); the latest approval is of abc/);
  github.checkRuns = async () => allShards('success');
  github.reviews = async () => [verdict('APPROVED'), verdict('APPROVED', 'def')];
  advance(MINUTE);
  await announcer.check();
  assert.deepEqual(dropped, ['ready to merge']);
});

test('a posted pull request still unable to merge after the merge wait gives up with a note saying what is pending', async (t) => {
  t.mock.method(console, 'log', () => {});
  const ctx = setup({
    heard: false, gates: { ...GATES, qa: null }, mergeWaitMs: 24 * HOUR, pull: { body: 'Started by @mia-dev via Woodshed.' },
  });
  const { announcer, github, dropped, store, advance, session } = ctx;
  threadsAfterPost(ctx, [thread('T1'), thread('T2')]);
  await announcer.track(session);
  await announcer.check();
  // Green when it was posted; a check started after.
  github.checkRuns = async () => [...allShards('success'), { name: 'lint', status: 'in_progress', conclusion: null }];
  advance(23 * HOUR);
  await announcer.check();
  assert.deepEqual(dropped, [], 'still inside the wait');
  advance(2 * HOUR);
  await announcer.check();
  assert.deepEqual(dropped, ['not ready to merge in time']);
  const note = github.comments.at(-1);
  assert.equal(note.number, 7);
  assert.match(note.body, /^@mia-dev This pull request still could not merge 24 hours after it was posted to Slack, so its session was stopped\. Still pending at abc:\n\n- 1 check still running on abc: lint\n- 2 review threads unresolved\n\n/);
  assert.deepEqual(store.state.slackPending, []);
});

test('a posted pull request that merges or closes stops waiting', async () => {
  for (const [over, why] of [[{ state: 'closed', merged_at: '2026-10-26T13:00:00Z' }, 'merged'], [{ state: 'closed', merged_at: null }, 'closed']]) {
    const ctx = setup({ heard: false, gates: { ...GATES, qa: null } });
    const { announcer, github, dropped, advance, session } = ctx;
    threadsAfterPost(ctx, [thread('T1')]);
    await announcer.track(session);
    await announcer.check();
    assert.deepEqual(dropped, []);
    const pull = github.pull;
    github.pull = async (n) => ({ ...(await pull(n)), ...over });
    advance(MINUTE);
    await announcer.check();
    assert.deepEqual(dropped, [why]);
  }
});

test('an approved, green pull request with a thread open or another check failing is not posted until they are seen to', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const { announcer, github, slack, told, dropped, advance, session } = setup({ heard: false, gates: { ...GATES, qa: null } });
  github.threads = [thread('T1')];
  github.checkRuns = async () => [...allShards('success'), { name: 'lint', status: 'completed', conclusion: 'failure' }];
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(slack.posts, [], 'held');
  assert.match(told.at(-1), /^PR #7 passed its review and suites at abc, but is not posted to Slack yet: 1 check failed on abc: lint; 1 review thread unresolved\. It is posted once none is left/);
  assert.ok(log.mock.calls.some((c) => c.arguments[0] === 'slack: approved and green, the post waits for the rest of CI and the review threads'));
  const toldBefore = told.length;
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, toldBefore, 'not told again while nothing changed');
  github.checkRuns = async () => [...allShards('success'), { name: 'lint', status: 'completed', conclusion: 'success' }];
  github.threads = [thread('T1', true)];
  advance(MINUTE);
  await announcer.check();
  assert.equal(slack.posts.length, 1, 'posted once nothing is left');
  assert.deepEqual(dropped, ['ready to merge'], 'and, approved at its head, it can merge at once');
});

test('a held post still held when the wait for it runs out gives up, saying what held it', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { announcer, github, slack, dropped, advance, session } = setup({ heard: false, gates: { ...GATES, qa: null } });
  github.threads = [thread('T1')];
  await announcer.track(session);
  await announcer.check();
  advance(8 * 24 * HOUR);
  await announcer.check();
  assert.deepEqual([slack.posts, dropped], [[], ['not approved and green in time']]);
  assert.match(github.comments.at(-1).body, /Review verdict: APPROVED\. E2e suite: green\. Still pending: 1 review thread unresolved\./);
});

test('a waiting pull request whose project is on another repo now is let go, with nothing told or commented', async () => {
  for (const posted of [false, true]) {
    const { announcer, github, slack, told, dropped, advance, session } = setup({ heard: false, gates: { ...GATES, qa: null } });
    const pull = github.pull;
    let repo = 'acme/app';
    github.pull = async (n) => ({ ...(await pull(n)), base: { repo: { full_name: repo } } });
    if (posted) threadsAfterPost({ github, slack }, [thread('T1')]);
    else github.threads = [thread('T1')];
    await announcer.track(session, { name: 'app', default: true, repo: 'acme/app' });
    await announcer.check();
    assert.equal(slack.posts.length, posted ? 1 : 0);
    const toldBefore = told.length;
    const commentsBefore = github.comments.length;
    // The default project now points at another repo, which has a #7 of its own with another thread open.
    github.threads = [thread('T9')];
    repo = 'acme/private';
    advance(26 * HOUR);
    await announcer.check();
    assert.deepEqual(dropped, ['its project is on another repo now'], posted ? 'posted' : 'not posted yet');
    assert.deepEqual([told.length, github.comments.length], [toldBefore, commentsBefore], 'nothing of the other repo\'s pull request reaches the session or GitHub');
  }
});

test('a thread resolved and another opened on the same head is told again', async () => {
  const ctx = setup({ heard: true, gates: { ...GATES, qa: null } });
  const { announcer, github, told, advance, session } = ctx;
  threadsAfterPost(ctx, [thread('T1')]);
  await announcer.track(session);
  await announcer.check();
  advance(6 * MINUTE);
  await announcer.check();
  const before = told.length;
  github.threads = [thread('T1', true), thread('T2')];
  advance(MINUTE);
  await announcer.check();
  assert.equal(told.length, before + 1);
  assert.match(told.at(-1), /1 review thread unresolved/);
});

test('an item saved before items kept their repo is let go unread, even one whose auto-merge was waiting', async () => {
  for (const saved of [{ autoMergeSince: '2026-10-26T11:00:00.000Z' }, { mergeSince: '2026-10-26T11:00:00.000Z' }, {}]) {
    const { announcer, github, store, told, dropped } = setup({ heard: false, gates: { ...GATES, qa: null } });
    // The default project now points at a private repo with its own #7, whose check failed.
    github.pull = async (n) => { throw new Error(`read #${n}`); };
    github.checkRuns = async () => [{ name: 'secret-deploy', status: 'completed', conclusion: 'failure' }];
    store.state.slackPending = [{ number: 7, sessionId: 's1', since: '2026-10-26T10:00:00.000Z', ...saved }];
    await announcer.check();
    assert.deepEqual([dropped, told, store.state.slackPending], [['tracked before items kept their repo'], [], []], JSON.stringify(saved));
  }
});

test('every read and the timeout comment of a check stay on the item\'s repo when the default repo changes midway', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { createGitHub } = await import('./github.mjs');
  let current = 'acme/app';
  const asked = [];
  const run = async (cmd, args) => {
    const rest = args.slice(1);
    asked.push(rest[0] === 'graphql' ? rest.filter((a) => /^(owner|name)=/.test(a)).join(' ') : rest.filter((a) => a.startsWith('repos/')).join(' '));
    // The default project is pointed at a private repo just after the pull request is read.
    current = 'acme/private';
    const path = rest.find((a) => a.startsWith('repos/')) ?? '';
    if (rest[0] === 'graphql') return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'T1', isResolved: false }] } } } } }) };
    if (/\/pulls\/7$/.test(path)) return { stdout: JSON.stringify({ number: 7, state: 'open', draft: false, head: { sha: 'abc' }, base: { repo: { full_name: path.split('/').slice(1, 3).join('/') } }, body: '' }) };
    if (/check-runs/.test(path)) return { stdout: JSON.stringify({ check_runs: [] }) };
    if (/reviews/.test(path)) return { stdout: '[]' };
    if (/comments$/.test(path)) return { stdout: JSON.stringify({ id: 1 }) };
    return { stdout: '{}' };
  };
  const github = createGitHub({ repo: () => current, run });
  const store = { state: { slackPending: [{ number: 7, sessionId: 's1', since: '2026-10-20T00:00:00.000Z', mergeSince: '2026-10-20T00:00:00.000Z', repo: 'acme/app' }] }, save() {} };
  const dropped = [];
  const announcer = createPrAnnouncer({ store, github, slack: { available: true }, gates: async () => null, now: () => Date.parse('2026-10-26T12:00:00Z'),
    events: { dropped: (item, why) => { dropped.push(why); }, feedback: () => true } });
  await announcer.check();
  assert.deepEqual(dropped, ['not ready to merge in time']);
  assert.ok(asked.length >= 5, 'pull, checks, reviews, threads and the comment');
  for (const a of asked) assert.match(a, /repos\/acme\/app\/|owner=acme name=app/, a);
  assert.ok(asked.some((a) => /repos\/acme\/app\/issues\/7\/comments/.test(a)), 'the note went to its own pull request');
});

test('a merge wait that runs out while GitHub does not answer ends on what was last read, saying GitHub could not be read', async (t) => {
  t.mock.method(console, 'log', () => {});
  const warn = t.mock.method(console, 'warn', () => {});
  const ctx = setup({ heard: false, gates: { ...GATES, qa: null }, mergeWaitMs: 24 * HOUR, pull: { body: 'Started by @mia-dev via Woodshed.' } });
  const { announcer, github, dropped, advance, session, store } = ctx;
  threadsAfterPost(ctx, [thread('T1')]);
  await announcer.track(session);
  await announcer.check();
  assert.deepEqual(dropped, [], 'posted, a thread open');
  // GitHub stops answering threads.
  github.reviewThreads = async () => { throw new Error('HTTP 502'); };
  advance(12 * HOUR);
  await announcer.check();
  assert.deepEqual(dropped, [], 'inside the wait, a failed read is tried again');
  advance(13 * HOUR);
  await announcer.check();
  assert.deepEqual(dropped, ['not ready to merge in time'], 'the wait is bounded, GitHub or not');
  assert.match(github.comments.at(-1).body, /^@mia-dev This pull request still could not merge 24 hours after it was posted to Slack, so its session was stopped\. GitHub could not be read when the wait ran out, so whether it can merge now is not known\. Still pending when it was last read, at abc:\n\n- 1 review thread unresolved\n\n/);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'slack: posted pull request not read when its merge wait ran out, ended on what was last read'));
  assert.deepEqual(store.state.slackPending, []);
});

test('a stop that fails once the posted pull request can merge is not taken for GitHub not answering', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const ctx = setup({ heard: false, gates: { ...GATES, qa: null }, mergeWaitMs: 24 * HOUR });
  const { announcer, github, session } = ctx;
  threadsAfterPost(ctx, [thread('T1')]);
  await announcer.track(session);
  await announcer.check();
  const commentsBefore = github.comments.length;
  github.threads = [];
  assert.ok(ctx.store.state.slackPending[0].mergeSince, 'posted, waiting');
  // The fleet's stop throws, past the wait's end, after GitHub said it can merge.
  const events = { dropped: () => { throw new Error('stop failed'); } };
  const again = createPrAnnouncer({ store: ctx.store, github, slack: ctx.slack, gates: async () => ({ ...GATES, qa: null }), now: () => Date.parse('2026-10-27T13:00:00Z'), events, mergeWaitMs: () => 24 * HOUR });
  await again.check();
  assert.equal(github.comments.length, commentsBefore, 'no note says GitHub could not be read');
});

test('an auto-merge still being decided when the merge wait runs out ends with the wait', async (t) => {
  t.mock.method(console, 'log', () => {});
  const ctx = setup({ heard: false, gates: { ...GATES, qa: null }, mergeWaitMs: 24 * HOUR });
  const { announcer, github, dropped, advance } = ctx;
  github.threads = [thread('T1')];
  ctx.store.state.slackPending = [{ number: 7, sessionId: 's1', since: '2026-10-26T10:00:00.000Z', repo: 'acme/app', mergeSince: '2026-10-26T10:00:00.000Z', autoMergeSince: '2026-10-26T10:00:00.000Z' }];
  advance(25 * HOUR);
  await announcer.check();
  assert.deepEqual(dropped, ['not ready to merge in time']);
  assert.match(github.comments.at(-1).body, /Still pending at abc:\n\n- 1 review thread unresolved/);
});
