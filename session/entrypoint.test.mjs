import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { seedEnv, seedEnvFiles } from './dbAdmin.mjs';
import { pathOf, readToml } from '../shared/codexConfig.mjs';
import { loadProject } from '../shared/project.mjs';
import { fixtureApp, fixtureCheckout, fixtureProject } from '../shared/projectFixture.mjs';
import { isolatedEnv } from '../test/isolatedEnv.mjs';

const SESSION_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENTRYPOINT = fs.readFileSync(path.join(SESSION_DIR, 'entrypoint.sh'), 'utf8');

// One function of the entrypoint, as it is written there, so the test runs the real thing under its own options.
function fn(name) {
  const at = ENTRYPOINT.indexOf(`\n${name}() {`);
  assert.ok(at >= 0, `${name} is in entrypoint.sh`);
  const end = ENTRYPOINT.indexOf('\n}\n', at);
  return ENTRYPOINT.slice(at + 1, end + 2);
}

// woodshed/shared/, where the project file's reader lives: the image's SHARED_DIR.
const SHARED_DIR = path.resolve(SESSION_DIR, '../shared');

// A repo whose project file names the rules and notes its sessions add to Woodshed's own.
const PROJECT_RULE = 'Run `make check` before every push.';
const PROJECT_NOTE = 'Before anything that needs `vendor/`, wait for the install.';
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-project-'));
after(() => fs.rmSync(REPO, { recursive: true, force: true }));
fs.mkdirSync(path.join(REPO, '.woodshed'));
fs.writeFileSync(path.join(REPO, '.woodshed/project.yaml'), fixtureProject({ rules: '.woodshed/rules.md', setup: '.woodshed/setup.md' }));
fs.writeFileSync(path.join(REPO, '.woodshed/rules.md'), `- ${PROJECT_RULE}\n`);
// The notes' title and the blank line after it, which a shared session's inline copy drops.
fs.writeFileSync(path.join(REPO, '.woodshed/setup.md'), `Environment notes:\n\n- ${PROJECT_NOTE}\n`);

function writePrompt({ attachments, rulesOverride = null, kind = 'private', reviewOnly = false, repoDir = REPO, defaultBranch = 'main', sessionUrl = null, hostDocker = null, appDomain = null, reviewTag = null, mcp = null, tainted = false, agent = null }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-prompt-'));
  const script = [
    'set -euo pipefail',
    'log() { echo "[woodshed] $*"; }',
    'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }',
    fn('taskText'),
    // The function writes and reads under /tmp; point both at this test's own folder.
    fn('writePrompt').replaceAll('/tmp/', `${tmp}/`),
    fn('leaveOutConsoleLinks'),
    fn('readProjectFrom'),
    fn('appRules'),
    fn('promptText'),
    `PROMPTS_DIR=${tmp}/no-prompts`,
    'tainted() { [ "${WOODSHED_TAINTED:-}" = 1 ]; }',
    fn('writeRules').replaceAll('/tmp/', `${tmp}/`),
    'writePrompt',
    'writeRules',
    'echo "after writePrompt"',
  ].join('\n');
  if (rulesOverride !== null) {
    fs.mkdirSync(path.join(tmp, 'no-prompts'));
    fs.writeFileSync(path.join(tmp, 'no-prompts', 'session-rules.txt'), rulesOverride);
  }
  if (attachments) fs.writeFileSync(path.join(tmp, 'woodshed-attachments.md'), '\n[Attached file 1: /tmp/uploads/1-notes.md]\n');
  try {
    const out = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: isolatedEnv({ PATH: process.env.PATH, PROMPT: reviewOnly ? '' : 'Fix the export button', STARTED_BY: 'octocat', BRANCH: 'woodshed/x', DEFAULT_BRANCH: defaultBranch, SESSION_DIR, SHARED_DIR, REPO_DIR: repoDir, SESSION_KIND: kind, ...(reviewOnly ? { REVIEW_ONLY: '1' } : {}), ...(sessionUrl ? { SESSION_URL: sessionUrl } : {}), ...(hostDocker !== null ? { WOODSHED_SESSION_DOCKER: hostDocker, SESSION_ID: '0a1b2c3d' } : {}), ...(appDomain !== null ? { SESSION_APP_DOMAIN: appDomain, SESSION_ID: '0a1b2c3d' } : {}), ...(reviewTag !== null ? { WOODSHED_REVIEW_TAG: reviewTag } : {}), ...(mcp ? { WOODSHED_MCP_SERVERS: JSON.stringify(mcp), WOODSHED_CONSOLE_URL: 'http://c:7691' } : {}), ...(tainted ? { WOODSHED_TAINTED: '1' } : {}), ...(agent ? { AGENT: agent } : {})  }),
    });
    return {
      out,
      prompt: fs.existsSync(path.join(tmp, 'woodshed-prompt.md')) ? fs.readFileSync(path.join(tmp, 'woodshed-prompt.md'), 'utf8') : null,
      rules: fs.readFileSync(path.join(tmp, 'woodshed-rules.md'), 'utf8'),
      setup: fs.readFileSync(path.join(tmp, 'woodshed-setup.md'), 'utf8'),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a session with no files attached still gets its prompt written, under the entrypoint\'s set -e', () => {
  const { out, prompt } = writePrompt({ attachments: false });
  assert.match(out, /Prompt written/);
  assert.match(out, /after writePrompt/);
  assert.match(prompt, /Fix the export button/);
  assert.doesNotMatch(prompt, /Attached file/);
});

test('a review-only session writes no prompt, and claude starts with none', () => {
  const { out, prompt, rules } = writePrompt({ attachments: false, reviewOnly: true });
  assert.match(out, /Prompt skipped/);
  assert.match(out, /after writePrompt/);
  assert.equal(prompt, null);
  assert.match(rules, /You are running in a Woodshed session/);
  assert.match(fn('startAgent'), /REVIEW_ONLY:-\}" = 1 \]; then\n\s+agentRun "\$SESSION_DIR\/bin\/claude\$\(claudeFlags\)"\n/);
});

test('attached files are listed under the prompt', () => {
  const { prompt } = writePrompt({ attachments: true });
  assert.match(prompt, /Fix the export button\n\[Attached file 1: /);
});

test('the first message is the request alone, and the rules are written apart for the system prompt', () => {
  const { prompt, rules } = writePrompt({ attachments: false });
  assert.doesNotMatch(prompt, /You are running in a Woodshed session/);
  assert.match(rules, /You are running in a Woodshed session/);
  assert.match(rules, /branch `woodshed\/x`/);
  assert.match(rules, /Started by @octocat/);
  assert.doesNotMatch(rules, /\{\{/);
});

test('a shared session\'s rules drop the private lines, and a private one\'s drop the shared lines', () => {
  assert.match(writePrompt({ attachments: false, kind: 'shared' }).rules, /Nobody is waiting on this terminal/);
  const { rules } = writePrompt({ attachments: false });
  assert.doesNotMatch(rules, /Nobody is waiting on this terminal/);
  assert.match(rules, /Someone may be watching this terminal/);
});

test('every session, private or shared, is told to wait for CI once it opens its pull request', () => {
  for (const kind of ['private', 'shared']) {
    const { rules } = writePrompt({ attachments: false, ...(kind === 'shared' ? { kind } : {}) });
    assert.equal(rules.match(/Do not end the session when you open the PR: wait for CI\./g)?.length, 1, kind);
    // A private session's owner reads its terminal; a shared one's notes go on the pull request.
    assert.match(rules, kind === 'shared' ? /is flaky: note it in a PR comment\./ : /is flaky: say so here\./, kind);
    // A foreground poll holds the terminal: what its person types queues behind it until the wait ends.
    assert.equal(rules.match(/Wait in the background, never in a foreground loop of `sleep`/g)?.length, 1, kind);
    // Codex, Grok Build and OpenCode are not woken when a background command ends: they must not end their turn on one.
    assert.match(rules, /An agent that is not told when a background command ends keeps polling in the foreground/, kind);
  }
});

test('the project\'s rules follow Woodshed\'s, and its notes go inline in a shared session and in a file for a private one', () => {
  const shared = writePrompt({ attachments: false, kind: 'shared' });
  assert.ok(shared.rules.includes(PROJECT_RULE));
  assert.ok(shared.rules.indexOf('You are running in a Woodshed session') < shared.rules.indexOf(PROJECT_RULE));
  assert.ok(shared.rules.includes(`- ${PROJECT_NOTE}`));
  assert.doesNotMatch(shared.rules, /Environment notes:/);
  const own = writePrompt({ attachments: false });
  assert.match(own.rules, /Environment notes .* are in `[^`]*\/woodshed-setup\.md`/);
  assert.ok(!own.rules.includes(PROJECT_NOTE));
  assert.ok(own.setup.includes(PROJECT_NOTE));
});

test('a project of several apps has its rules name each, with how it starts and how to prove a change; one app adds nothing', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-apps-'));
  after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repo, '.woodshed'));
  const apps = [
    { name: 'web', label: 'Web app', ...fixtureApp({ start: 'make web', frontendPort: 3001, paths: ['web/'], howToProve: 'Open the page in the browser.' }) },
    { name: 'admin', ...fixtureApp({ start: 'make admin', frontendPort: 3000, howToProve: 'Open the admin pages.' }) },
  ];
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ apps }));
  const { rules, out } = writePrompt({ attachments: false, repoDir: repo });
  assert.match(rules, /^- This project has several apps, and one runs at a time/m);
  assert.match(rules, /^ {2}- `web` \(Web app\), the default: `make web`, its frontend on port 3001, for changes under `web\/`\. To prove a change in it: Open the page in the browser\.$/m);
  assert.match(rules, /^ {2}- `admin`: `make admin`, its frontend on port 3000\. To prove a change in it: Open the admin pages\.$/m);
  assert.match(out, /Rules written .*apps: 2\)/);
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ app: fixtureApp() }));
  assert.doesNotMatch(writePrompt({ attachments: false, repoDir: repo }).rules, /several apps/);
});

test('the rules give the app\'s address the person can open, never localhost, only where the console serves session apps', () => {
  const { rules } = writePrompt({ attachments: false, appDomain: 'apps.example.com' });
  assert.match(rules, /^- The person is not on this machine: a `localhost` or `127\.0\.0\.1` address means nothing to them/m);
  assert.match(rules, /This session's app is theirs at https:\/\/0a1b2c3d\.apps\.example\.com\/, which the console forwards to `127\.0\.0\.1:<frontendPort>` here/);
  assert.match(rules, /--baseURL https:\/\/0a1b2c3d\.apps\.example\.com\/ --appendPort=false/);
  assert.doesNotMatch(rules, /\{\{/);
  assert.doesNotMatch(writePrompt({ attachments: false }).rules, /The person is not on this machine/, 'no app domain, no address');
});

test('a repo with no app, or no project file, has its rules say what Set up app does: a private session offers it, a shared one does it to prove a change', () => {
  // REPO's project file has no app.
  const own = writePrompt({ attachments: false }).rules;
  assert.match(own, /^- This repo's `\.woodshed\/project\.yaml` has no `app` section, so Woodshed does not know how to start this repo's app: the console shows \*\*Set up app\*\*/m);
  assert.match(own, /offer once to set it up, and say what that means/);
  assert.match(own, /Do not write it unasked\./);
  assert.doesNotMatch(own, /When proving the change needs the app running/);
  for (const field of ['start', 'stop', 'frontendPort', 'backendPort', 'logs', 'howToProve']) assert.match(own, new RegExp(`\`${field}\``), `names ${field}`);
  assert.doesNotMatch(own, /\{\{/);
  const shared = writePrompt({ attachments: false, kind: 'shared' }).rules;
  assert.match(shared, /When proving the change needs the app running, you may .* keep it out of every commit/);
  assert.doesNotMatch(shared, /offer once/);

  // No project file at all: the default branch has none either.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-bare-'));
  after(() => fs.rmSync(bare, { recursive: true, force: true }));
  fixtureCheckout(bare);
  assert.match(writePrompt({ attachments: false, repoDir: bare }).rules, /^- This repo has no `\.woodshed\/project\.yaml`, so Woodshed does not know how to start this repo's app/m);

  // An app: nothing of the kind.
  const withApp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-app-'));
  after(() => fs.rmSync(withApp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(withApp, '.woodshed'));
  fs.writeFileSync(path.join(withApp, '.woodshed/project.yaml'), fixtureProject({ app: fixtureApp() }));
  assert.doesNotMatch(writePrompt({ attachments: false, repoDir: withApp }).rules, /Set up app/);
});

test('a project whose CI runs QA on a label tells its sessions to add it once ready; QA run by the console, or none, says nothing', () => {
  assert.doesNotMatch(writePrompt({ attachments: false }).rules, /QA runs in its CI|\{\{QA_LABEL/);
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-qalabel-'));
  try {
    fs.mkdirSync(path.join(repo, '.woodshed'));
    const review = { author: 'ci[bot]', heading: '## Review', workflow: '.github/workflows/review.yml', rerun: '[run-review]', commentAuthor: null };
    const withQa = (q) => fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ pullRequests: { review, suites: [], qa: q, mergeRisk: null } }));
    // QA in the repo's CI: a label added with the session's gh, the App's or its owner's, starts the workflow.
    withQa({ check: 'QA', label: "qa: Bob's, run", heading: '## QA', author: 'ci[bot]', runner: 'actions' });
    for (const kind of ['shared', 'private']) {
      const told = writePrompt({ attachments: false, kind, repoDir: repo });
      assert.ok(told.rules.includes("PR that has the `qa: Bob's, run` label"), kind);
      assert.ok(told.rules.includes("`gh api repos/{owner}/{repo}/issues/<PR number>/labels -f labels\\[\\]=qa:\\ Bob\\'s\\,\\ run`"), 'whole, shell-quoted for the command, brackets and all');
      assert.match(told.rules, /once the PR is ready for review, when you open it ready or mark a draft ready, never to a draft/);
      assert.doesNotMatch(told.rules, /\{\{/);
      assert.match(told.out, /QA label: qa: Bob's, run/);
    }
    // QA run by the console: it starts for a person's label, or the console's own with autoLabel, never the App's that a
    // session adds, so a session is not told to add it.
    for (const q of [{ check: 'QA', label: 'run-qa', heading: '## QA', runner: 'woodshed' }, { check: 'QA', label: 'run-qa', heading: '## QA', runner: 'woodshed', autoLabel: true }]) {
      withQa(q);
      const told = writePrompt({ attachments: false, kind: 'shared', repoDir: repo });
      assert.doesNotMatch(told.rules, /QA runs in its CI|\{\{QA_LABEL/, JSON.stringify(q));
      assert.match(told.out, /QA label: none/);
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('sessions open their pull requests ready, and a requirement they could not prove is no reason for a draft', () => {
  for (const kind of ['shared', 'private']) {
    const { rules } = writePrompt({ attachments: false, kind });
    assert.match(rules, /^- Open the PR ready for review, not as a draft\. A draft is only for work that is not finished/m, kind);
    assert.match(rules, /A requirement you could not prove is not a reason for a draft/);
    assert.match(rules, /Always try your best to check it in the running app/);
    assert.doesNotMatch(rules, /could have proven it here and did not, open the PR as a draft/);
    assert.doesNotMatch(rules, /Once the PR is ready for review/, 'the review tag goes on from the first push');
  }
});

test('a project with a review tag tells its sessions to end each push\'s last commit with it; one with none says nothing', () => {
  const none = writePrompt({ attachments: false, kind: 'shared' });
  assert.doesNotMatch(none.rules, /code review runs on a push|\{\{REVIEW_TAG\}\}/);
  assert.match(none.out, /review tag: none/);

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-reviewtag-'));
  try {
    fs.mkdirSync(path.join(repo, '.woodshed'));
    const review = { author: 'ci[bot]', heading: '## Review', workflow: '.github/workflows/review.yml', rerun: '[run-review]', commentAuthor: null };
    fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ pullRequests: { review, suites: [], qa: null, mergeRisk: null } }));
    for (const kind of ['shared', 'private']) {
      const tagged = writePrompt({ attachments: false, kind, repoDir: repo });
      assert.ok(tagged.rules.includes('End the subject of the last commit of each push with ` [run-review]`'), kind);
      assert.match(tagged.rules, /keep the tag out of the PR title/);
      assert.doesNotMatch(tagged.rules, /\{\{/);
      assert.match(tagged.out, /review tag: \[run-review\]/);
    }
    // The console's tag fills in only where the file names no review (console/defaultReview.mjs).
    assert.ok(writePrompt({ attachments: false, repoDir: repo, reviewTag: '[woodshed-review]' }).rules.includes('` [run-review]`'), 'the file\'s own wins');
    fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ pullRequests: { review: { ...review, rerun: null }, suites: [], qa: null, mergeRisk: null } }));
    assert.doesNotMatch(writePrompt({ attachments: false, repoDir: repo, reviewTag: '[woodshed-review]' }).rules, /code review runs on a push/, 'a file reviewing every commit asks for no tag');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
  // No project file at all: the console's tag, so the pull requests the session opens are reviewed.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-bare-tag-'));
  after(() => fs.rmSync(bare, { recursive: true, force: true }));
  fixtureCheckout(bare);
  const byDefault = writePrompt({ attachments: false, repoDir: bare, reviewTag: '[woodshed-review]' });
  assert.ok(byDefault.rules.includes('End the subject of the last commit of each push with ` [woodshed-review]`'));
  assert.match(byDefault.out, /review tag: \[woodshed-review\]/);
});

test('a project file with consoleLinks: false keeps the session\'s link out of its pull requests, on any repo', () => {
  const url = 'https://console.example/s/0a1b2c3d';
  const linked = writePrompt({ attachments: false, sessionUrl: url });
  assert.ok(linked.rules.includes(`Started by @octocat via [Woodshed](${url}).`), 'left out, the link stays');
  assert.doesNotMatch(linked.out, /Session link left out/);

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-nolinks-'));
  try {
    fs.mkdirSync(path.join(repo, '.woodshed'));
    fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), fixtureProject({ consoleLinks: false }));
    const unlinked = writePrompt({ attachments: false, sessionUrl: url, repoDir: repo });
    assert.match(unlinked.out, /Session link left out of pull requests \(the project file's consoleLinks\)/);
    assert.ok(unlinked.rules.includes('Started by @octocat via Woodshed.'));
    assert.doesNotMatch(unlinked.rules, /console\.example/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('a consoleLinks read that fails never stops the start: the link stays', () => {
  const script = [
    'set -euo pipefail',
    'log() { echo "[woodshed] $*"; }',
    'die() { log "ERROR: $*"; exit 1; }',
    'project() { return 1; }',
    fn('leaveOutConsoleLinks'),
    'leaveOutConsoleLinks',
    'echo "link: ${SESSION_URL:-unset}"',
  ].join('\n');
  const out = execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, SESSION_URL: 'https://console.example/s/0a1b2c3d' } });
  assert.match(out, /link: https:\/\/console\.example\/s\/0a1b2c3d/);
  assert.doesNotMatch(out, /ERROR/);
});

test('a repo with no project file gets Woodshed\'s rules alone, and no notes', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-noproject-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  // A repository whose default branch, `trunk`, has no project file, as a session's checkout of another repo would be.
  const git = (...args) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'trunk');
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  const { rules, setup } = writePrompt({ attachments: false, kind: 'shared', repoDir, defaultBranch: 'trunk' });
  assert.match(rules, /You are running in a Woodshed session/);
  assert.match(rules, /Started by @octocat/);
  assert.ok(!rules.includes(PROJECT_RULE), 'no project rules');
  assert.doesNotMatch(rules, /\{\{/);
  assert.match(rules, /open the PR against trunk/);
  assert.doesNotMatch(rules, /master/);
  assert.equal(setup, '\n');
});

test('claude gets the rules as a system prompt on a fresh start and on a resume, which rewrites them', () => {
  assert.match(fn('claudeFlags'), /--append-system-prompt-file %s' \/tmp\/woodshed-rules\.md/);
  const run = ENTRYPOINT.slice(ENTRYPOINT.indexOf(' [ "${AGENT:-claude}" = claude ] && resumable; then\n    log "Resuming'));
  assert.ok(run.indexOf('  writeRules\n') > run.indexOf('  fi\n'), 'writeRules runs after the resume branch, for both');
  assert.ok(run.indexOf('  writeRules\n') < run.indexOf('  startClaude\n'), 'writeRules runs before claude is started, which reads its file');
});

// Auto mode asks a person before the first read outside the working directories ("Read outside the working
// directories", Claude Code 2.1.325), which held every private session at Needs you on its environment notes. Each
// file outside the repo that Woodshed points claude at is allowed by name in claudeHooks.json instead: a folder given
// with --add-dir would also take writes, and be named to the model.
test('every file outside the repo that Woodshed points claude at is one claude reads without asking', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(SESSION_DIR, 'claudeHooks.json'), 'utf8'));
  const flags = fn('claudeFlags');
  assert.match(flags, /--settings %s' "\$SESSION_DIR\/claudeHooks\.json"/);
  const addDirs = [...flags.matchAll(/--add-dir %s' "\$\{UPLOADS_DIR:-([^}]+)\}"/g)].map((m) => m[1]);
  assert.deepEqual(addDirs, ['/tmp/uploads']);
  // What claude is told: Woodshed's rules for each kind of session, the notes' pointer, and the dependencies' status,
  // which the project's notes have claude wait for.
  const told = [
    ...['prompt.md', 'ask.md', 'prodMcp.md', 'hostDocker.md', 'ownDocker.md', 'appAddress.md', 'noApp.md'].map((f) => fs.readFileSync(path.join(SESSION_DIR, f), 'utf8')),
    fn('writeRules').split('\n').find((line) => line.includes('Environment notes (')),
  ].join('\n');
  const paths = [...new Set([...told.matchAll(/\/tmp\/[\w.\-/]+/g)].map((m) => m[0]))];
  paths.push(ENTRYPOINT.match(/^DEPS_STATUS=(\S+)$/m)[1]);
  assert.deepEqual(paths.sort(), ['/tmp/answer.md', '/tmp/issue.json', '/tmp/woodshed-deps', '/tmp/woodshed-docker-ports.log', '/tmp/woodshed-dockerd.log', '/tmp/woodshed-setup.md']);
  for (const p of paths) {
    const allowed = hooks.permissions.allow.includes(`Read(/${p})`) || addDirs.some((dir) => p.startsWith(`${dir}/`));
    assert.ok(allowed, `${p} has a Read rule in claudeHooks.json (an absolute path is written //${p.slice(1)})`);
  }
  // Read alone, file by file: nothing else outside the repo, and no write.
  const reads = hooks.permissions.allow.filter((rule) => rule.startsWith('Read('));
  assert.deepEqual(reads.sort(), paths.map((p) => `Read(/${p})`).sort());
  assert.ok(!hooks.permissions.allow.some((rule) => /^(Edit|Write)\(/.test(rule)));
});

// Claude Code asks "Adding a new directory: … Is this a directory you trust?" at start for each --add-dir folder no
// project entry in ~/.claude.json trusts, which held every session before its first prompt (Claude Code 2.1.326).
test('claude starts trusting the checkout and every folder it is given with --add-dir, so no trust dialog opens', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/tmp/uploads': { allowedTools: ['Bash'] } } }));
  execFileSync('bash', ['-c', `set -euo pipefail\n${fn('configureClaude')}\nconfigureClaude`], {
    env: { PATH: process.env.PATH, HOME: home, REPO_DIR: REPO, SESSION_KIND: 'private', WOODSHED_CLAUDE_AUTH: 'own' },
  });
  const config = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  const addDirs = [...fn('claudeFlags').matchAll(/--add-dir %s' "\$\{UPLOADS_DIR:-([^}]+)\}"/g)].map((m) => m[1]);
  for (const dir of [REPO, ...addDirs]) assert.equal(config.projects[dir]?.hasTrustDialogAccepted, true, `${dir} is trusted`);
  assert.deepEqual(config.projects['/tmp/uploads'].allowedTools, ['Bash'], 'what the home already held for the folder stays');
});

test('a session given this machine\'s Docker is told so, with its own id to name stacks by, and one without is told nothing', () => {
  const on = writePrompt({ attachments: false, hostDocker: '1' });
  assert.match(on.rules, /`docker` here is the Docker of the machine Woodshed runs on, not this container's own/);
  assert.match(on.rules, /keep running after this session ends unless you stop them/);
  assert.match(on.rules, /use named volumes/);
  assert.match(on.rules, /forwarded to the same port on 127\.0\.0\.1 here/);
  assert.match(on.rules, /this session's id, `0a1b2c3d`/);
  assert.match(on.rules, /other ports too/);
  assert.doesNotMatch(on.rules, /\{\{/);
  assert.doesNotMatch(on.rules, /this session's own Docker/);
  assert.match(on.out, /docker: 1/);
  for (const off of [writePrompt({ attachments: false }), writePrompt({ attachments: false, hostDocker: '0' })]) {
    assert.doesNotMatch(off.rules, /`docker` here/);
  }
});

test('a session with its own Docker is told it is its own, goes with the session and where its log is, and nothing of the machine\'s', () => {
  const own = writePrompt({ attachments: false, hostDocker: 'own' });
  assert.match(own.rules, /`docker` here is this session's own Docker, inside this container/);
  assert.match(own.rules, /everything in it goes when the session ends/);
  assert.match(own.rules, /on this container's 127\.0\.0\.1/);
  assert.match(own.rules, /`\/tmp\/woodshed-dockerd\.log`/);
  assert.doesNotMatch(own.rules, /the machine Woodshed runs on|forwarded|named volumes/);
  assert.match(own.out, /docker: own/);
  assert.doesNotMatch(fn('startDockerPorts'), /own/, 'its containers publish on this container already: nothing to forward');
});

test('the forwarder of the machine\'s ports starts only with the machine\'s Docker, after the session\'s Redis', () => {
  assert.match(fn('startDockerPorts'), /\[ "\$\{WOODSHED_SESSION_DOCKER:-\}" = 1 \] \|\| return 0\n\s+node "\$SESSION_DIR\/dockerPorts\.mjs" >\/tmp\/woodshed-docker-ports\.log 2>&1 &/);
  const start = fn('startClaude');
  assert.ok(start.indexOf('startRedisIfUsed viewer') < start.indexOf('startDockerPorts'), 'Redis has 6379 first');
  assert.ok(start.indexOf('startDockerPorts') < start.indexOf('tmux new-session -d -s claude'), 'before claude can start a container');
});

test('a QA session writes no prompt, and runs qa.sh in claude\'s pane once statusd answers, working from the start', () => {
  assert.match(ENTRYPOINT, /if \[ "\$\{SESSION_MODE:-\}" = qa \]; then\n    log "Prompt skipped"/);
  const start = fn('startAgent');
  const qa = start.slice(start.indexOf('SESSION_MODE:-}" = qa'), start.indexOf('elif [ "${AGENT:-claude}" != claude ]'));
  assert.ok(qa.indexOf('touch /tmp/qa-running') < qa.indexOf('agentRun'), 'the session reads as working before the run starts');
  assert.match(qa, /until curl -s -o \/dev\/null http:\/\/127\.0\.0\.1:.*; do sleep 1; done; SESSION_DIR=\$SESSION_DIR bash \$SESSION_DIR\/qa\.sh/);
});

// installDefaultPlugins with a stand-in claude that records each install, in a home of the test's own.
function installDefaultPlugins({ kind, installed = null, offered = null, failInstall = false, brokenList = false }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-plugins-'));
  const sessionDir = path.join(tmp, 'session');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(sessionDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  if (brokenList) fs.writeFileSync(path.join(sessionDir, 'defaultPlugins.mjs'), 'process.exit(3);\n');
  else fs.copyFileSync(path.join(SESSION_DIR, 'defaultPlugins.mjs'), path.join(sessionDir, 'defaultPlugins.mjs'));
  // Beside it, in the image's layout: ../shared/isMain.mjs.
  fs.mkdirSync(path.join(tmp, 'shared'));
  fs.copyFileSync(path.join(SHARED_DIR, 'isMain.mjs'), path.join(tmp, 'shared', 'isMain.mjs'));
  fs.writeFileSync(path.join(sessionDir, 'bin', 'claude'),
    `#!/bin/bash\necho "$*" >> ${tmp}/calls\n${failInstall ? 'echo "no network" >&2; exit 1' : 'exit 0'}\n`, { mode: 0o755 });
  if (installed) fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
  if (offered) fs.writeFileSync(path.join(home, '.claude', 'woodshed-default-plugins.json'), JSON.stringify(offered));
  const script = ['set -euo pipefail', 'log() { echo "[woodshed] $*"; }', fn('installDefaultPlugins'), 'installDefaultPlugins', 'echo "start goes on"'].join('\n');
  try {
    let out = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, SESSION_DIR: sessionDir, REPO_DIR: tmp, ...(kind ? { SESSION_KIND: kind } : {}) },
    });
    const calls = fs.existsSync(path.join(tmp, 'calls')) ? fs.readFileSync(path.join(tmp, 'calls'), 'utf8') : '';
    const offeredFile = path.join(home, '.claude', 'woodshed-default-plugins.json');
    assert.match(out, /start goes on\n$/, 'the start goes on under set -e');
    out = out.replace(/start goes on\n$/, '');
    const offeredNow = fs.existsSync(offeredFile) ? JSON.parse(fs.readFileSync(offeredFile, 'utf8')) : null;
    return { out, calls, offered: offeredNow };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a private session installs the default plugins, Slack among them, into a home without them', () => {
  const { out, calls, offered } = installDefaultPlugins({ kind: 'private' });
  assert.match(calls, /^plugin install --scope user slack@anthropic-plugin-directory$/m);
  assert.deepEqual(offered, ['slack@anthropic-plugin-directory']);
  assert.match(out, /Default plugins installed \(installed: 1, failed: 0\)/);
});

test('a shared session never gets the default plugins', () => {
  assert.deepEqual(installDefaultPlugins({ kind: undefined }), { out: '', calls: '', offered: null });
});

test('a home that has them installs nothing, and a failed install does not stop the start', () => {
  const installed = { version: 2, plugins: { 'slack@anthropic-plugin-directory': [{ scope: 'user' }] } };
  // One installed by hand before the list existed is recorded as offered, so uninstalling it later sticks.
  assert.deepEqual(installDefaultPlugins({ kind: 'private', installed }),
    { out: '[woodshed] Default plugins already there\n', calls: '', offered: ['slack@anthropic-plugin-directory'] });
  const failed = installDefaultPlugins({ kind: 'private', failInstall: true });
  assert.match(failed.out, /WARNING: a default plugin could not be installed \(plugin: slack@anthropic-plugin-directory, error: no network\)/);
  assert.match(failed.out, /installed: 0, failed: 1/);
  assert.equal(failed.offered, null, 'a failed install is tried again next time');
});

test('a private session is told how to post to Slack itself, and a shared one is not', () => {
  assert.match(writePrompt({ attachments: false }).rules, /Slack MCP/);
  assert.doesNotMatch(writePrompt({ attachments: false, kind: 'shared' }).rules, /Slack MCP/);
});

test('a default plugin its owner uninstalled is not installed again', () => {
  assert.deepEqual(installDefaultPlugins({ kind: 'private', offered: ['slack@anthropic-plugin-directory'] }),
    { out: '[woodshed] Default plugins already there\n', calls: '', offered: ['slack@anthropic-plugin-directory'] });
});

test('a default plugin list that cannot be read leaves the start going', () => {
  assert.match(installDefaultPlugins({ kind: 'private', brokenList: true }).out, /WARNING: the default plugins could not be read, none installed/);
});

test('an ask session clears the env files\' secrets and the install secrets, and stops when the project file cannot say which', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-ask-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  // The lines of runAsk that clear the secrets, run as they are written there.
  const body = fn('runAsk');
  const clearing = body.slice(body.indexOf('  local name secretVars'), body.indexOf('  local restoring'));
  const run = () => spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'f() {', clearing, 'env | grep -E "^(API_ENV|REGISTRY_TOKEN|OTHER_TOKEN|GH_TOKEN)=" || echo cleared', '}', 'f',
  ].join('\n')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, SESSION_DIR, SHARED_DIR, REPO_DIR: repoDir, API_ENV: 's', GH_TOKEN: 's',
      WOODSHED_INSTALL_SECRETS: 'OTHER_TOKEN REGISTRY_TOKEN', REGISTRY_TOKEN: 's', OTHER_TOKEN: 's',
    },
  });
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({
    envFiles: [{ path: 'api/.env', secret: 'api-env', overrides: [] }],
  }));
  assert.equal(run().stdout, 'cleared\n', 'the project\'s secret, each install secret WOODSHED_INSTALL_SECRETS lists, and the fixed ones');
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), '{ not json');
  const broken = run();
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /ERROR: the project's secret variables could not be read/);
  assert.doesNotMatch(broken.stdout, /API_ENV=/);
});

test('an ask asks the console for its asker\'s plan before it chooses how claude reaches Anthropic', (t) => {
  const body = fn('runAsk');
  assert.ok(body.indexOf('fetchStarterPlan') > 0 && body.indexOf('fetchStarterPlan') < body.indexOf('chooseClaudeAuth'), 'the plan first');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-ask-plan-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (answer) => spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'tainted() { return 1; }',
    `consoleCall() { printf '%s' '${answer.body}' > "$2"; printf '%s' '${answer.status}'; }`,
    `SETTINGS_ANSWER=${home}/settings.json`, "PLAN_ONLY_HEADER='X-Woodshed-Plan-Only: 1'",
    fn('fetchStarterPlan'), fn('chooseClaudeAuth'), 'fetchStarterPlan', 'chooseClaudeAuth', 'echo "auth=${WOODSHED_CLAUDE_AUTH:-none}"',
  ].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, HOME: home, SESSION_DIR, SESSION_MODE: 'ask', WOODSHED_CONSOLE_URL: 'http://console:7691', SESSION_TOKEN: 't' }) });
  const plan = run({ status: 200, body: '{"plan":"joel"}' });
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.match(plan.stdout, /claude runs on a Claude plan, through the console \(plan: joel\)/);
  assert.match(plan.stdout, /auth=plan$/m);
  const team = run({ status: 200, body: '{}' });
  assert.match(team.stdout, /claude runs on the team key, through the console/);
  assert.match(team.stdout, /auth=key$/m);
});

test('an ask fetches the pictures from its Slack thread and lists them under the question', (t) => {
  const body = fn('runAsk');
  assert.ok(body.indexOf('fetchAttachments') > body.indexOf('configureClaude') && body.indexOf('fetchAttachments') < body.indexOf('writeAskPrompt'), 'fetched before the prompt is written');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-ask-pictures-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  // The console's POST /attachments: a tar of the session's files (console/attachments.mjs).
  const files = path.join(work, 'files');
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, '1-screen.png'), 'png bytes');
  spawnSync('tar', ['cf', path.join(work, 'attachments.tar'), '-C', files, '1-screen.png']);
  const repoDir = path.join(work, 'repo');
  spawnSync('git', ['init', '-q', repoDir]);
  spawnSync('git', ['-C', repoDir, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
  const uploads = path.join(work, 'uploads');
  const run = spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'resumable() { return 1; }',
    `consoleCall() { cp ${path.join(work, 'attachments.tar')} "$2"; printf 200; }`,
    fn('promptText'), `PROMPTS_DIR=${work}/no-prompts`,
    // Its own files in the test's folder: /tmp's are a running session's own.
    ...[fn('fetchAttachments'), fn('writeAskPrompt')].map((f) => f.replaceAll('/tmp/woodshed-', `${work}/woodshed-`)),
    'fetchAttachments', 'writeAskPrompt', `cat ${work}/woodshed-prompt.md`,
  ].join('\n')], {
    encoding: 'utf8',
    env: isolatedEnv({ PATH: process.env.PATH, SESSION_DIR, SESSION_MODE: 'ask', ATTACHMENTS: '1', WOODSHED_CONSOLE_URL: 'http://console:7691', UPLOADS_DIR: uploads, REPO_DIR: repoDir, DEFAULT_BRANCH: 'main', PROMPT: 'why is the button grey?', ASKED_BY: 'Ana' }),
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(fs.readFileSync(path.join(uploads, '1-screen.png'), 'utf8'), 'png bytes');
  assert.match(run.stdout, /Attachments fetched \(files: 1\)/);
  assert.match(run.stdout, new RegExp(`Question from Ana in Slack:\\nwhy is the button grey\\?\\n\\n\\[Attached file 1: ${uploads}/1-screen\\.png\\]\\nThese are the pictures posted in the Slack thread\\.`));
});

// A repo with one install, whose command stands in for a package manager and counts its runs, and the image's record
// of the files it was built from.
function depsRepo(t, { command = 'echo run >> ran' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-refresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoDir = path.join(root, 'app');
  fs.mkdirSync(path.join(repoDir, '.woodshed'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'api/pkgs/a'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'api/deps.lock'), 'v1');
  fs.writeFileSync(path.join(repoDir, 'api/pkgs/a/manifest'), 'a');
  const install = { dir: 'api', files: ['deps.lock', 'pkgs/*/manifest'], command, output: ['vendor'] };
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({ dependencies: { installs: [install] } }));
  const records = path.join(root, 'records');
  fs.mkdirSync(path.join(records, 'api'), { recursive: true });
  const recorded = execFileSync('bash', ['-c', `. "${SESSION_DIR}/deps.sh"; depsRecord "$1" "$2" vendor`, 'x', path.join(repoDir, 'api'), install.files.join(' ')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH }) });
  fs.writeFileSync(path.join(records, 'api/built-from'), recorded);
  return { root, repoDir, records };
}

// refreshDeps as it is written there, with deps.sh sourced as the entrypoint does, and `env` the session's own.
function refreshDeps({ root, repoDir, records }, env = {}) {
  const script = [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', `. "${SESSION_DIR}/deps.sh"`,
    `DEPS_STATUS=${root}/woodshed-deps`, fn('refreshDeps'), 'refreshDeps',
  ].join('\n');
  const run = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, WOODSHED_DEPS_RECORDS: records, ...env }) });
  const ran = path.join(repoDir, 'api/ran');
  return { ...run, status: fs.readFileSync(path.join(root, 'woodshed-deps'), 'utf8'), runs: fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0 };
}

test('refreshDeps runs nothing while each install\'s files are the ones the image was built from', (t) => {
  const result = refreshDeps(depsRepo(t));
  assert.equal(result.status, 'ready\n');
  assert.equal(result.runs, 0);
  assert.match(result.stdout, /Dependencies ready/);
  assert.doesNotMatch(result.stdout, /reinstalling/);
});

test('refreshDeps runs an install again where a file changed or a glob matches a new one, and records it', (t) => {
  const repo = depsRepo(t);
  fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
  const changed = refreshDeps(repo);
  assert.equal(changed.status, 'ready\n');
  assert.equal(changed.runs, 1);
  assert.match(changed.stdout, /Dependency files changed since the image was built, reinstalling \(dir: api\)/);
  assert.equal(refreshDeps(repo).runs, 1, 'the new record is what the next start compares with');
  fs.mkdirSync(path.join(repo.repoDir, 'api/pkgs/b'));
  fs.writeFileSync(path.join(repo.repoDir, 'api/pkgs/b/manifest'), 'b');
  assert.equal(refreshDeps(repo).runs, 2);
  fs.rmSync(path.join(repo.records, 'api'), { recursive: true });
  assert.equal(refreshDeps(repo).runs, 3, 'an install the image has no record of, as one a branch added, runs');
});

test('a Grok Build or OpenCode session runs none of the branch\'s installs by itself, and says which to run', (t) => {
  for (const [agent, product] of [['grok', 'Grok Build'], ['opencode', 'OpenCode']]) {
    const repo = depsRepo(t);
    assert.equal(refreshDeps(repo, { AGENT: agent }).status, 'ready\n', `${agent}: nothing changed, nothing to run`);
    fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
    const changed = refreshDeps(repo, { AGENT: agent });
    assert.equal(changed.runs, 0, `${agent}: the branch's command never ran`);
    assert.equal(changed.status, `skipped: this ${product} session runs none of the branch's installs by itself, since they could read its owner's own sign-in. These changed since the image was built, and are yours to run before you need what they install: \`echo run >> ran\` in api.\n`);
    assert.match(changed.stdout, new RegExp(`Dependencies not refreshed: this ${product} session runs none of the branch's installs by itself \\(changed: 1\\)`));
    assert.doesNotMatch(changed.stdout, /reinstalling/);
  }
  // Claude Code and Codex sessions run it, as before: each on a fixture of its own, so each has a change to install.
  for (const agent of ['claude', 'codex']) {
    const repo = depsRepo(t);
    fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
    const installed = refreshDeps(repo, { AGENT: agent });
    assert.deepEqual([installed.status, installed.runs], ['ready\n', 1], agent);
  }
});

test('a reinstall reads the install secrets already in the session\'s environment, and not the manifest on its stdin', (t) => {
  const repo = depsRepo(t, { command: 'cat > /dev/null; printf %s "$REGISTRY_TOKEN" > token; echo run >> ran' });
  fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
  const result = refreshDeps(repo, { WOODSHED_INSTALL_SECRETS: 'REGISTRY_TOKEN', REGISTRY_TOKEN: 'the-token' });
  assert.equal(result.status, 'ready\n');
  assert.equal(fs.readFileSync(path.join(repo.repoDir, 'api/token'), 'utf8'), 'the-token');
  assert.doesNotMatch(result.stdout + result.stderr, /the-token/, 'a value is never logged');
});

test('a failed install says which command in which dir, and names the install secrets only when there are some', (t) => {
  const repo = depsRepo(t, { command: 'exit 3' });
  fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
  const failed = refreshDeps(repo, { WOODSHED_INSTALL_SECRETS: 'REGISTRY_TOKEN' });
  assert.equal(failed.status, 'failed: `exit 3` in api. Are the install secrets (REGISTRY_TOKEN) right? Run it again there.\n');
  assert.match(failed.stdout, /ERROR: the install failed \(dir: api\)/);
  assert.equal(refreshDeps(repo).status, 'failed: `exit 3` in api. Run it again there.\n');
});

test('refreshDeps reports a project file it cannot read as failed, not ready', (t) => {
  const repo = depsRepo(t);
  fs.writeFileSync(path.join(repo.repoDir, '.woodshed/project.yaml'), fixtureProject({ dependencies: ['api'] }));
  const broken = refreshDeps(repo);
  assert.equal(broken.status, 'failed: the project file (.woodshed/project.yaml) could not be read\n');
});

test('the default branch is what the remote says, not a name the entrypoint assumes', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-default-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });
  const remote = path.join(base, 'remote.git');
  const clone = path.join(base, 'clone');
  sh(base, 'init', '-q', '--bare', '-b', 'trunk', remote);
  sh(base, 'clone', '-q', remote, clone);
  sh(clone, 'checkout', '-q', '-b', 'trunk');
  sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first');
  sh(clone, 'push', '-q', 'origin', 'trunk');
  const run = (extra = '') => spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }', fn('findDefaultBranch'), extra, 'findDefaultBranch', 'echo "$DEFAULT_BRANCH"',
  ].join('\n')], { encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: clone } });
  assert.equal(run().stdout.trim().split('\n').at(-1), 'trunk');
  // The remote cannot be asked: the clone's own origin/HEAD answers.
  sh(clone, 'remote', 'set-url', 'origin', path.join(base, 'gone.git'));
  sh(clone, 'remote', 'set-head', 'origin', 'trunk');
  assert.equal(run().stdout.trim().split('\n').at(-1), 'trunk');
});

test('a project file that does not parse stops the start with the reader\'s reason, which the console shows as its status', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-unread-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  // A field this reader does not know, as a branch gets by merging a newer default branch into an older session.
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), `${fixtureProject({})}surprise: true\n`);
  const run = spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
    fn('usesVariable'), fn('readProjectFrom'), fn('writeEnvFiles'), 'writeEnvFiles', 'echo "went on"',
  ].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir }) });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout, /went on/);
  assert.match(run.stdout, /ERROR: the project file could not be read: \.woodshed\/project\.yaml: .*surprise/);
  // The console's status is the last ERROR line (console/fleet.mjs, failureReason): it is this one.
  assert.match(run.stdout.trim().split('\n').findLast((line) => line.includes('ERROR: ')), /surprise/);
  assert.match(run.stderr, /^project: /m, 'the reader\'s whole message is still logged');
});

test('a failed start shows the repo\'s own reason, never what the installation\'s files say, which the log keeps', (t) => {
  // The real reader. The status reaches a review's comment on the pull request: the installation's paths stay out of it.
  const scratch = (prefix) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const start = (repoDir, files) => spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', fn('readProjectFrom'), 'readProjectFrom from', 'echo "went on"',
  ].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, WOODSHED_PROJECT_FILES_DIR: files }) });
  const errorOf = (run) => run.stdout.trim().split('\n').findLast((line) => line.includes('ERROR: '));

  // The repo's own file does not read, and the installation has two files for the repo, differing in case.
  const repo = fixtureCheckout(scratch('woodshed-reason-'), { repo: 'acme/app' });
  fs.mkdirSync(path.join(repo, '.woodshed'));
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), 'version: 1\nsurprise: true\n');
  const files = scratch('woodshed-reason-files-');
  fs.mkdirSync(path.join(files, 'acme'));
  fs.writeFileSync(path.join(files, 'acme', 'app.yaml'), fixtureProject());
  fs.writeFileSync(path.join(files, 'acme', 'App.yaml'), fixtureProject());
  const both = start(repo, files);
  assert.equal(both.status, 1);
  assert.doesNotMatch(both.stdout, /went on/);
  assert.match(errorOf(both), /ERROR: the project file could not be read: \.woodshed\/project\.yaml: has surprise, which is not a field/);
  assert.ok(!both.stdout.includes(files), 'no installation path in the status');
  assert.ok(both.stderr.includes(files), 'the reader\'s own message, in the log');

  // No file of the repo's own, and the installation's does not read: the status says no more than that.
  const bare = fixtureCheckout(scratch('woodshed-reason-bare-'), { repo: 'acme/app' });
  const broken = scratch('woodshed-reason-broken-');
  fs.mkdirSync(path.join(broken, 'acme'));
  fs.writeFileSync(path.join(broken, 'acme', 'app.yaml'), 'version: 1\nregistry: private.example/secret-image\n');
  const installation = start(bare, broken);
  assert.equal(installation.status, 1);
  assert.match(errorOf(installation), /ERROR: the project file could not be read$/);
  assert.doesNotMatch(installation.stdout, /private\.example|secret-image/);
  assert.ok(installation.stderr.includes(broken), 'the reader\'s own message, in the log');
});

test('a session starts only the services its project\'s env uses, and warns of a line whose variable is unset', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-services-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  const run = (envFiles, env = {}) => {
    fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({ env: { NODE_ENV: 'test' }, envFiles }));
    return spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
      'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
      fn('usesVariable'), fn('readProjectFrom'), fn('writeEnvFiles'), 'writeEnvFiles', 'usesVariable REDIS_URL && echo redis || echo no-redis',
    ].join('\n')], { encoding: 'utf8', env: { PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, ...env } });
  };
  const none = run([]);
  assert.equal(none.status, 0, 'a repo that uses none of them is given none');
  assert.match(none.stdout, /no-redis/);
  assert.doesNotMatch(none.stdout, /WARNING/);
  const uses = [{ path: 'a/.env', secret: null, overrides: ['STORE_URL={{STORE_URL}}', 'REDIS_URL=redis://127.0.0.1:6379'] }];
  const missing = run(uses);
  assert.equal(missing.status, 0, 'a service is the installation\'s, so one missing is a warning, not a stop');
  assert.match(missing.stdout, /a\/\.env \(base: 0 bytes, unset: STORE_URL\)/);
  assert.match(missing.stdout, /WARNING: an env file line needs a variable that is not set/);
  const given = run(uses, { STORE_URL: 'http://store:4566', WOODSHED_SERVICES: 'STORE_URL' });
  assert.equal(given.status, 0);
  assert.match(given.stdout, /redis/);
  assert.doesNotMatch(given.stdout, /no-redis|WARNING/);
});

test('a session starts Redis and its viewer only when its project uses REDIS_URL, and says which', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-redis-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'repo/.woodshed'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bin'));
  const calls = path.join(dir, 'calls');
  for (const program of ['redis-server', 'redis-commander']) {
    fs.writeFileSync(path.join(dir, 'bin', program), `#!/bin/bash\necho ${program} >> '${calls}'\n`, { mode: 0o755 });
  }
  const run = (project, args = '') => {
    fs.rmSync(calls, { force: true });
    fs.writeFileSync(path.join(dir, 'repo/.woodshed/project.yaml'), fixtureProject(project));
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'project() { node "$SHARED_DIR/project.mjs" "$@"; }',
      fn('usesVariable'), fn('startRedis'), fn('startRedisViewer'), fn('startRedisIfUsed'), `startRedisIfUsed ${args}`, 'wait',
    ].join('\n')], { encoding: 'utf8', env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, SHARED_DIR, REPO_DIR: path.join(dir, 'repo'), SESSION_ID: '0a1b2c3d' } });
    assert.equal(result.status, 0, result.stderr);
    return { stdout: result.stdout, started: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').sort() : [] };
  };
  const none = run({ env: { NODE_ENV: 'test' } }, 'viewer');
  assert.deepEqual(none.started, [], 'a repo whose app uses no Redis is given none');
  assert.match(none.stdout, /Redis not started \(the project uses none/);
  const inEnv = run({ env: { REDIS_URL: 'redis://127.0.0.1:6379' } }, 'viewer');
  assert.deepEqual(inEnv.started, ['redis-commander', 'redis-server']);
  assert.match(inEnv.stdout, /Redis started \(viewer: yes\)/);
  const inFile = run({ envFiles: [{ path: 'a/.env', secret: null, overrides: ['REDIS_URL={{REDIS_URL}}'] }] });
  assert.deepEqual(inFile.started, ['redis-server'], 'the template commands need Redis, not its viewer');
  assert.match(inFile.stdout, /Redis started \(viewer: no\)/);
});

const PG = { engine: 'postgres', dir: '.', migrate: null, seed: null, envFiles: [], paths: [], migrations: null, user: 'app_user', name: 'app' };
const MONGO = { ...PG, engine: 'mongo', user: null, name: null };

test('a project with no databases needs no engine to start, and one with databases needs each one\'s', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-databases-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  // runSession's database check, then writeEnvFiles, as they are written there; the console's credentials as
  // useDatabaseFrom leaves them.
  const run = (project, env = {}) => {
    fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject(project));
    return spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
      'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
      fn('usesVariable'), fn('requireDatabases'), fn('readProjectFrom'), fn('writeEnvFiles'),
      'requireDatabases', 'writeEnvFiles', 'echo "mongo=${MONGODB_URI:-none} pg=${PG_URL:-none} app=${APP_DB:-none}"', 'cat a/.env',
    ].join('\n')], { encoding: 'utf8', cwd: repoDir, env: { PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, ...env } });
  };
  const lines = { envFiles: [{ path: 'a/.env', secret: null, overrides: ['DATABASE_HOST={{PGHOST}}', 'DB_PASSWORD="{{PGPASSWORD}}"', 'MONGO_URL={{MONGODB_URI}}'] }] };
  const none = run({ env: { DATABASE_URL: 'postgres://postgres:postgres@db:5432/app' }, envFiles: [{ path: 'a/.env', secret: null, overrides: [] }] });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.match(none.stdout, /mongo=none pg=none/);
  const missing = run({ ...lines, databases: [PG, MONGO] });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /ERROR: the project file's databases need postgres and mongo, which this installation does not host \(it hosts none\)/);
  // An installation with Postgres alone, for a project with a Mongo database too.
  const noMongo = run({ ...lines, databases: [PG, MONGO] }, { PGHOST: 'pg' });
  assert.equal(noMongo.status, 1);
  assert.match(noMongo.stdout, /ERROR: the project file's databases need mongo, which this installation does not host \(it hosts postgres\)/);
  const creds = { WOODSHED_DB_USER: 'woodshed__ab12cd34', WOODSHED_DB_PASSWORD: 'p#ss', WOODSHED_DB_NAME: 'woodshed__ab12cd34' };
  // Mongo alone, with no Postgres anywhere.
  const mongoOnly = run({ ...lines, env: { APP_DB: '{{MONGODB_URI}}' }, databases: [MONGO] }, { WOODSHED_MONGO_HOST: 'mongo:27017', ...creds });
  assert.equal(mongoOnly.status, 0, mongoOnly.stdout + mongoOnly.stderr);
  assert.match(mongoOnly.stdout, /mongo=mongodb:\/\/woodshed__ab12cd34:p%23ss@mongo:27017\/woodshed__ab12cd34\?authSource=woodshed__ab12cd34 pg=none app=mongodb:/);
  const both = run({ ...lines, databases: [PG, MONGO] }, { PGHOST: 'pg', PGSSLMODE: 'require', WOODSHED_MONGO_HOST: 'mongo:27017', ...creds });
  assert.equal(both.status, 0, both.stdout + both.stderr);
  assert.match(both.stdout, /pg=postgres:\/\/woodshed__ab12cd34:p%23ss@pg:5432\/woodshed__ab12cd34\?sslmode=require/);
  assert.match(both.stdout, /DATABASE_HOST=pg\nDB_PASSWORD="p#ss"\nMONGO_URL=mongodb:\/\/woodshed__ab12cd34:/);
  // The docker launcher: a database the environment names whole, and the project file's user and name for the rest.
  const given = run({ ...lines, env: { APP_DB: '{{PGUSER}}/{{PGDATABASE}}' }, databases: [PG] }, { PGHOST: 'pg', PGPASSWORD: 'x' });
  assert.equal(given.status, 0, given.stdout + given.stderr);
  assert.match(given.stdout, /app=app_user\/app/);
});

test('the database viewers start for the databases the console made and for the ones the environment names', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-viewers-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  t.after(() => fs.rmSync('/tmp/woodshed-pgweb-bookmarks', { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({ databases: [PG] }));
  // A pgweb that only says how it was started.
  fs.mkdirSync(path.join(repoDir, 'bin'));
  fs.writeFileSync(path.join(repoDir, 'bin/pgweb'), '#!/bin/sh\necho "$@" > "$PGWEB_SAID"\n', { mode: 0o755 });
  // runSession's order: the check (which asks whether the environment names a database), the console's answer, the
  // env files, then the viewers.
  const run = (env, { consoleMade = false } = {}) => {
    const said = path.join(repoDir, `pgweb-${Math.random().toString(16).slice(2)}`);
    const out = spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
      'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
      fn('usesVariable'), fn('requireDatabases'), fn('useDatabaseFrom'), fn('readProjectFrom'), fn('writeEnvFiles'), fn('startDbViewers'),
      'requireDatabases',
      consoleMade ? 'useDatabaseFrom \'{"database":{"user":"woodshed_mia","password":"secret","name":"woodshed_mia"}}\'' : ':',
      'writeEnvFiles', 'startDbViewers',
      'for _ in $(seq 50); do [ -s "$PGWEB_SAID" ] && break; sleep 0.1; done',
      'echo "viewers=[${DB_VIEWERS-unset}]"',
    ].join('\n')], {
      encoding: 'utf8', cwd: repoDir,
      env: { PATH: `${path.join(repoDir, 'bin')}:${process.env.PATH}`, SHARED_DIR, REPO_DIR: repoDir, SESSION_ID: '0a1b2c3d', SESSION_KIND: 'private', PGWEB_SAID: said, ...env },
    });
    return { ...out, pgweb: fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim() : null };
  };
  // A host that runs each session's own databases, or the docker launcher: no console answer, the login in the environment.
  const given = run({ PGHOST: 'postgres', PGUSER: 'woodshed__ab12cd34', PGPASSWORD: 'secret', PGDATABASE: 'woodshed__ab12cd34' });
  assert.equal(given.status, 0, given.stdout + given.stderr);
  assert.match(given.stdout, /Database viewers started \(db: from the environment, started: postgres\)/);
  assert.match(given.stdout, /viewers=\[postgres\]/, 'what statusd is told runs');
  assert.match(given.pgweb, /--prefix=pg\/0a1b2c3d\/ --lock-session/, 'on its one database: nothing made it a restore copy');
  assert.doesNotMatch(given.stdout + given.pgweb, /secret/);
  // The console's own: a private session's also opens its owner's restore copy, by bookmark.
  const made = run({ PGHOST: 'pg' }, { consoleMade: true });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.match(made.stdout, /Database viewers started \(db: woodshed_mia, started: postgres\)/);
  assert.match(made.stdout, /viewers=\[postgres\]/);
  assert.match(made.pgweb, /--bookmarks-only --bookmark=your-database/);
  // An engine the installation hosts, but no database of the session's own: nothing to open.
  const none = run({ PGHOST: 'pg' });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.doesNotMatch(none.stdout, /Database viewers started/);
  assert.match(none.stdout, /viewers=\[\]/, 'said to statusd as none, not left unsaid');
  assert.equal(none.pgweb, null);
});

// A console with no db-admin (a hosted pool, or a project with no Postgres or Mongo) makes no databases, but a session
// started from GitHub still runs on its starter's plan when the console says so: it asks /settings for that alone.
function sharedWithoutDatabases(t, { answer, env = {}, project = {} }) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-nodb-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject(project));
  const calls = path.join(repoDir, 'calls');
  return spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
    // The console's answer, as consoleCall gives it: the status on stdout, the body in the file.
    // It says it reads a plan alone: the console answers a 404 to anything that does not.
    `consoleCall() { echo "$1" >> ${calls}; case " $* " in *" -H X-Woodshed-Plan-Only: 1 "*) ;; *) echo "no plan-only header: $*" >&2; exit 1 ;; esac; printf '%s' '${answer.body}' > "$2"; printf '%s' '${answer.status}'; }`,
    `SETTINGS_ANSWER=${repoDir}/settings.json`, "PLAN_ONLY_HEADER='X-Woodshed-Plan-Only: 1'",
    fn('useDatabaseFrom'), fn('fetchStarterPlan'), fn('fetchSessionDatabases'), 'fetchSessionDatabases',
    'echo "db=${WOODSHED_DB_NAME:-none} plan=${STARTER_PLAN:-none} calls=$(cat ' + calls + ' 2>/dev/null | tr "\\n" " ")"',
    `test ! -e ${repoDir}/settings.json && echo "answer removed"`,
  ].join('\n')], { encoding: 'utf8', env: { PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, WOODSHED_CONSOLE_URL: 'http://console:7691', SESSION_TOKEN: 't', ...env } });
}

test('a shared session in an installation that hosts no database engine asks the console only for its plan', (t) => {
  const team = sharedWithoutDatabases(t, { answer: { status: 404, body: '{"error":"no databases"}' } });
  assert.equal(team.status, 0, team.stdout + team.stderr);
  assert.match(team.stdout, /No databases to fetch \(the installation hosts no database engine/);
  assert.match(team.stdout, /db=none plan=none calls=\/settings \n/, 'one call, and a 404 is the team key');
  assert.match(team.stdout, /answer removed/);

  const plan = sharedWithoutDatabases(t, { answer: { status: 200, body: '{"plan":"allen"}' } });
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.match(plan.stdout, /Runs on the starter's Claude plan \(plan: allen\)/);
  assert.match(plan.stdout, /db=none plan=allen calls=\/settings \n/);
  assert.match(plan.stdout, /answer removed/);
});

test('a shared session whose environment names its databases still asks the console for its plan', (t) => {
  const given = sharedWithoutDatabases(t, { answer: { status: 200, body: '{"plan":"allen"}' }, env: { PGHOST: 'pg', PGPASSWORD: 'x' }, project: { databases: [PG] } });
  assert.equal(given.status, 0, given.stdout + given.stderr);
  assert.doesNotMatch(given.stdout, /No databases to fetch/);
  assert.match(given.stdout, /db=none plan=allen calls=\/settings \n/);
});

test('a hosted engine but a console that makes no databases: the plan alone keeps the environment\'s', (t) => {
  const hosted = sharedWithoutDatabases(t, { answer: { status: 200, body: '{"plan":"allen"}' }, env: { PGHOST: 'pg' }, project: { databases: [PG] } });
  assert.equal(hosted.status, 0, hosted.stdout + hosted.stderr);
  assert.match(hosted.stdout, /WARNING: the console made no databases for this session, using the environment's/);
  assert.match(hosted.stdout, /Runs on the starter's Claude plan \(plan: allen\)/);
  assert.match(hosted.stdout, /db=none plan=allen calls=\/settings \n/);
});

// The db-admin task's `seed` and `migrate`: every database's commands, in the list's order, each in its dir, with the
// variables db-admin gave (seedEnv) and no console.
test('the template commands run each database\'s migrate, then its seed for a new template, in the list\'s order', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-template-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.mkdirSync(path.join(repoDir, 'api'));
  const out = path.join(repoDir, 'ran');
  const record = (what) => `echo "${what} in $(basename "$PWD") $PGDATABASE \${MONGODB_URI:-}" >> ${out}`;
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({ databases: [
    { ...PG, dir: 'api', migrate: record('pg migrate'), seed: record('pg seed') },
    { ...MONGO, dir: 'api', seed: record('mongo seed') },
  ] }));
  const run = (mode) => {
    fs.rmSync(out, { force: true });
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
      'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
      fn('usesVariable'), fn('startRedisIfUsed'), fn('requireDatabases'), fn('readProjectFrom'), fn('writeEnvFiles'), fn('runTemplateCommands').replaceAll('/tmp/', `${repoDir}/`),
      `runTemplateCommands ${mode}`,
    ].join('\n')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, PGHOST: 'pg', PGUSER: 'woodshed__seed', PGPASSWORD: 'x', PGDATABASE: 'next', MONGODB_URI: 'mongodb://m/next' },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return fs.readFileSync(out, 'utf8').trim().split('\n');
  };
  assert.deepEqual(run('seed'), ['pg migrate in api next mongodb://m/next', 'pg seed in api next mongodb://m/next', 'mongo seed in api next mongodb://m/next']);
  assert.deepEqual(run('migrate'), ['pg migrate in api next mongodb://m/next']);
});

// The db-admin task's `migrate <login>` and `migrate-session <id>` (entrypoint.sh migrate-own): the same migrate
// commands, on the owner's databases the variables name, and a log that never speaks of a template or a swap.
test('migrate-own runs each database\'s migrate on the owner\'s databases, never a seed, and stops at one that fails', (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-migrate-own-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.mkdirSync(path.join(repoDir, 'api'));
  const out = path.join(repoDir, 'ran');
  const record = (what) => `echo "${what} as $PGUSER on $PGDATABASE \${MONGODB_URI:-}" >> ${out}`;
  const run = (databases) => {
    fs.rmSync(out, { force: true });
    fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({ databases }));
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
      'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
      fn('usesVariable'), fn('startRedisIfUsed'), fn('requireDatabases'), fn('readProjectFrom'), fn('writeEnvFiles'), fn('runTemplateCommands').replaceAll('/tmp/', `${repoDir}/`),
      'runTemplateCommands migrate own',
    ].join('\n')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir, PGHOST: 'pg', PGUSER: 'woodshed__0a1b2c3d', PGPASSWORD: 'x', PGDATABASE: 'woodshed__0a1b2c3d', MONGODB_URI: 'mongodb://m/woodshed__0a1b2c3d' },
    });
    return { ...result, ran: fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n') : [] };
  };
  const both = run([
    { ...PG, dir: 'api', migrate: record('pg migrate'), seed: record('pg seed') },
    { ...MONGO, dir: 'api', migrate: record('mongo migrate'), seed: record('mongo seed') },
  ]);
  assert.equal(both.status, 0, both.stdout + both.stderr);
  assert.deepEqual(both.ran, [
    'pg migrate as woodshed__0a1b2c3d on woodshed__0a1b2c3d mongodb://m/woodshed__0a1b2c3d',
    'mongo migrate as woodshed__0a1b2c3d on woodshed__0a1b2c3d mongodb://m/woodshed__0a1b2c3d',
  ]);
  assert.match(both.stdout, /Owner's databases migrated \(database: woodshed__0a1b2c3d, commands: 2\)/);
  assert.doesNotMatch(both.stdout, /Templates ready for the swap/);
  const failed = run([
    { ...PG, dir: 'api', migrate: 'echo "relation users already exists" >&2; exit 3', seed: record('pg seed') },
    { ...MONGO, dir: 'api', migrate: record('mongo migrate'), seed: record('mongo seed') },
  ]);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /ERROR: `echo "relation users already exists" >&2; exit 3` failed in api \(postgres\)/);
  assert.deepEqual(failed.ran, [], 'the next database is not migrated after one fails');
  assert.doesNotMatch(failed.stdout, /migrated|ready for the swap/);
});

// dbAdmin.mjs's seedWith, but for the path: the repo settings it read for the databases' env files, in a file, and
// the entrypoint's `seed` writing the env files from them, with the environment seedEnv gives it.
const SEED_ENV_FILES = [
  { path: 'api/.env', secret: 'api-env', overrides: ['DATABASE_URL={{PG_URL}}'] },
  { path: 'web/.env.local', defaults: ['PUBLIC_MODE=dev'], overrides: [] },
];

async function seedEnvFilesWritten(t, { secretValues, project = 'app', envFiles = SEED_ENV_FILES, keys = ['api-env', 'web-env-local'] }) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-seed-env-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repoDir, '.woodshed'));
  fs.writeFileSync(path.join(repoDir, '.woodshed/project.yaml'), fixtureProject({
    envFiles, databases: [{ ...PG, dir: '.', migrate: null, seed: 'true', envFiles: keys }],
  }));
  const flags = { 'secret-prefix': 'p/', 'pg-host': 'pg', 'pg-root-user': 'root', 'pg-ca': 'none', repo: repoDir, ...(project && { project }) };
  const found = await seedEnvFiles({ flags, project: loadProject(repoDir), secrets: { get: async (name) => secretValues[name] ?? null } });
  const settingsFile = found.settings && path.join(repoDir, 'settings.json');
  if (settingsFile) fs.writeFileSync(settingsFile, JSON.stringify(found.settings), { mode: 0o600 });
  const env = seedEnv({ flags, env: {}, databases: [PG], user: 'woodshed__seed', name: 'next', password: 'ab', settingsFile });
  const result = spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', 'databases() { node "$SHARED_DIR/databases/index.mjs" "$@"; }',
    fn('usesVariable'), fn('startRedisIfUsed'), fn('requireDatabases'), fn('readProjectFrom'), fn('writeEnvFiles'), fn('runTemplateCommands').replaceAll('/tmp/', `${repoDir}/`),
    'runTemplateCommands seed',
  ].join('\n')], { encoding: 'utf8', env: { ...env, PATH: process.env.PATH, SHARED_DIR, REPO_DIR: repoDir } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const file = (name) => (fs.existsSync(path.join(repoDir, name)) ? fs.readFileSync(path.join(repoDir, name), 'utf8') : null);
  return { log: result.stdout, api: file('api/.env'), web: file('web/.env.local'), worker: file('worker/.env'), read: found.read };
}

const SEED_URL = 'DATABASE_URL=postgres://woodshed__seed:ab@pg:5432/next?sslmode=disable';

test('the seed writes its env files from the default project\'s repo settings, after the repo\'s defaults', async (t) => {
  const seeded = await seedEnvFilesWritten(t, { secretValues: {
    'p/repos/app/env/api-env': 'API_KEY=new\n', 'p/repos/app/env/web-env-local': 'PUBLIC_MODE=qa\n', 'p/api-env': 'API_KEY=old\n',
  } });
  assert.equal(seeded.api, `API_KEY=new\n\n\n# Woodshed overrides\n${SEED_URL}\n`);
  assert.equal(seeded.web, '# From the repo (.woodshed/project.yaml)\nPUBLIC_MODE=dev\n\n# From this installation\nPUBLIC_MODE=qa\n\n\n# Woodshed overrides\n\n');
  assert.match(seeded.log, /Env files written \(api\/\.env \(layers: installation session, installation: 12 bytes, replaced by the session: none\), web\/\.env\.local \(layers: repo installation, defaults: 1, installation: 15 bytes,/);
  assert.doesNotMatch(seeded.log, /legacy|API_KEY|qa/, 'keys and sizes only, and no legacy warning');
  assert.match(seeded.log, /Templates ready for the swap \(mode: seed, commands: 1\)/);
});

test('the seed writes an env file with no repo settings value from the repo alone, whatever old secret the store holds', async (t) => {
  const seeded = await seedEnvFilesWritten(t, { secretValues: { 'p/api-env': 'API_KEY=old\n' } });
  assert.equal(seeded.api, `\n\n# Woodshed overrides\n${SEED_URL}\n`);
  assert.equal(seeded.web, '# From the repo (.woodshed/project.yaml)\nPUBLIC_MODE=dev\n\n# Woodshed overrides\n\n');
  assert.doesNotMatch(seeded.log, /WARNING|legacy/);
  assert.match(seeded.log, /api\/\.env \(layers: session, installation: 0 bytes,/);
  assert.deepEqual(seeded.read, [{ key: 'api-env', paths: ['api/.env'], from: 'none' }, { key: 'web-env-local', paths: ['web/.env.local'], from: 'none' }]);
});

test('the seed writes a key two env files name to both, each with its own lines', async (t) => {
  const envFiles = [{ path: 'api/.env', secret: 'app-env', overrides: ['DATABASE_URL={{PG_URL}}'] }, { path: 'worker/.env', secret: 'app-env', overrides: ['ROLE=worker'] }];
  const seeded = await seedEnvFilesWritten(t, { secretValues: { 'p/repos/app/env/app-env': 'API_KEY=new\n' }, envFiles, keys: ['app-env'] });
  assert.equal(seeded.api, `API_KEY=new\n\n\n# Woodshed overrides\n${SEED_URL}\n`);
  assert.equal(seeded.worker, 'API_KEY=new\n\n\n# Woodshed overrides\nROLE=worker\n');
  assert.match(seeded.log, /Env files written \(api\/\.env, worker\/\.env from app-env \(installation: 12 bytes; api\/\.env layers: installation session, replaced by the session: none; worker\/\.env layers: installation session, replaced by the session: none\)\)/);
  assert.deepEqual(seeded.read, [{ key: 'app-env', paths: ['api/.env', 'worker/.env'], from: 'repo settings' }]);
});

test('a seed with no --project writes the env files from the repo alone, in the log line from before repo settings', async (t) => {
  const values = { 'p/api-env': 'API_KEY=old\n', 'p/repos/app/env/api-env': 'API_KEY=new\n' };
  const bare = await seedEnvFilesWritten(t, { secretValues: values, project: null });
  assert.equal(bare.api, `\n\n# Woodshed overrides\n${SEED_URL}\n`);
  assert.match(bare.log, /Env files written \(api\/\.env \(base: 0 bytes\), web\/\.env\.local \(base: 0 bytes, defaults: 1\)\)/, 'the line from before repo settings');
  const empty = await seedEnvFilesWritten(t, { secretValues: { 'p/api-env': 'API_KEY=old\n' } });
  assert.deepEqual([empty.api, empty.web], [bare.api, bare.web], 'repo settings with no value give the same bytes');
});

test('a Codex session starts codex with the picked flags, and the rules go in codex\'s own AGENTS.override.md', () => {
  const flags = execFileSync('bash', ['-c', `${fn('codexFlags')}\ncodexFlags`], {
    encoding: 'utf8', env: { PATH: process.env.PATH, PERMISSION_MODE: 'plan', MODEL: 'gpt-5.5', EFFORT: 'high' },
  });
  assert.equal(flags, ' --sandbox read-only --ask-for-approval on-request --model gpt-5.5 -c model_reasoning_effort=\\"high\\"');
  assert.ok(ENTRYPOINT.indexOf('  writeRules\n  case "${AGENT:-claude}" in\n    codex)\n      configureCodex\n') > 0, 'the rules are written before codex is configured');
  assert.ok(ENTRYPOINT.indexOf('  pullSettings\n') < ENTRYPOINT.indexOf('    codex)\n      configureCodex\n'), 'the owner\'s synced config is there before codex is configured');
});

// configureCodex as the entrypoint has it, in a codex home of the test's own, after a pull wrote `pulled` into it.
function configureCodex({ pulled = {}, linkedInstructions = false, agent = 'codex' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-codex-'));
  const codexHome = path.join(tmp, 'codex');
  fs.mkdirSync(codexHome);
  for (const [name, text] of Object.entries(pulled)) fs.writeFileSync(path.join(codexHome, name), text);
  if (linkedInstructions) fs.symlinkSync('auth.json', path.join(codexHome, 'AGENTS.md'));
  fs.writeFileSync(path.join(tmp, 'woodshed-rules.md'), '# Woodshed rules\n\nOpen a pull request.\n');
  const script = ['set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { echo "ERROR: $*"; exit 1; }',
    fn('configureCodex').replaceAll('/tmp/', `${tmp}/`), 'configureCodex'].join('\n');
  try {
    const out = execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp, SESSION_DIR, SHARED_DIR, REPO_DIR: '/work/app', CODEX_HOME_DIR: codexHome, AGENT: agent } });
    const read = (name) => (fs.existsSync(path.join(codexHome, name)) ? fs.readFileSync(path.join(codexHome, name), 'utf8') : null);
    return { out, config: read('config.toml'), agents: read('AGENTS.md'), override: read('AGENTS.override.md') };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a Codex session trusts its checkout in the owner\'s own config.toml, and the rules come before the owner\'s AGENTS.md', () => {
  const fresh = configureCodex();
  assert.equal(fresh.config, '[projects."/work/app"]\ntrust_level = "trusted"\n', 'a first session: its checkout alone');
  assert.equal(fresh.override, '# Woodshed rules\n\nOpen a pull request.\n');
  assert.equal(fresh.agents, null, 'AGENTS.md is the owner\'s alone, and they have none');

  const owner = configureCodex({ pulled: { 'config.toml': 'model = "gpt-5.5"\n\n[tui]\nnotifications = true\n', 'AGENTS.md': 'Use pnpm.\n' } });
  assert.equal(owner.config, 'model = "gpt-5.5"\n\n[tui]\nnotifications = true\n\n[projects."/work/app"]\ntrust_level = "trusted"\n', 'the owner\'s settings stay, with the checkout trusted');
  assert.equal(owner.agents, 'Use pnpm.\n', 'the synced file is left as it is');
  assert.equal(owner.override, '# Woodshed rules\n\nOpen a pull request.\n\n\n# Your own instructions, from ~/.codex/AGENTS.md\n\nUse pnpm.\n', 'codex reads this in place of AGENTS.md: the rules, then theirs');
});

test('extra agents in Grok Build and OpenCode sessions skip branch startup configuration', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-extra-agent-flags-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mcp = path.join(tmp, 'mcp.json');
  fs.writeFileSync(mcp, '{}');
  const script = ['set -euo pipefail', 'tainted() { return 1; }', fn('claudeFlags'), fn('extraClaudeFlags'),
    'extraClaudeFlags > "$FLAGS_FILE"'].join('\n');
  for (const agent of ['grok', 'opencode', 'claude', 'codex']) {
    const flagsFile = path.join(tmp, 'flags');
    execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH, SESSION_DIR, AGENT: agent, MCP_CONFIG: mcp, FLAGS_FILE: flagsFile } });
    const flags = fs.readFileSync(flagsFile, 'utf8');
    assert.match(flags, /--settings .*claudeHooks\.json/);
    if (agent === 'claude' || agent === 'codex') {
      assert.ok(flags.includes('--mcp-config ' + mcp));
      assert.doesNotMatch(flags, /--setting-sources|--strict-mcp-config/);
      continue;
    }
    assert.match(flags, /--setting-sources user --strict-mcp-config --disable-slash-commands/);
    assert.doesNotMatch(flags, / --mcp-config/);
    const owner = configureCodex({ agent, pulled: { 'config.toml': 'model = "gpt-5.5"\n\n[projects."/work/app"]\ntrust_level = "trusted"\n' } });
    const config = readToml(owner.config).filter((statement) => statement.kind === 'kv');
    assert.deepEqual(config.map((statement) => [pathOf(statement), statement.value]), [
      [['model'], '"gpt-5.5"'],
      [['projects', '/work/app', 'trust_level'], '"untrusted"'],
    ]);
  }
});

test('Codex startup does not copy a linked sign-in into the model instructions', () => {
  const owner = configureCodex({ pulled: { 'auth.json': '{"access_token":"dummy-sign-in"}' }, linkedInstructions: true });
  assert.equal(owner.override === '# Woodshed rules\n\nOpen a pull request.\n', true, 'only Woodshed rules reach the instructions');
});

// installSyncedPlugins with a stand-in claude that records each call, in a home of the test's own whose start pulled
// `synced` (the state file settingsSync.mjs writes).
function installSyncedPlugins({ kind = 'private', synced = {}, installed = null, known = null, offered = null, settings = null, failMarketplace = false }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-synced-plugins-'));
  const sessionDir = path.join(tmp, 'session');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(sessionDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  for (const name of ['syncedPlugins.mjs', 'defaultPlugins.mjs', 'settingsSync.mjs', 'missingPlugins.mjs']) {
    fs.copyFileSync(path.join(SESSION_DIR, name), path.join(sessionDir, name));
  }
  // Beside it, in the image's layout: ../shared/.
  fs.cpSync(SHARED_DIR, path.join(tmp, 'shared'), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'bin', 'claude'),
    `#!/bin/bash\necho "$*" >> ${tmp}/calls\n${failMarketplace ? '[ "$2" = marketplace ] && { echo "repo not found" >&2; exit 1; }\n' : ''}exit 0\n`, { mode: 0o755 });
  // The tests' macOS has no `timeout`: the image's coreutils one runs the command.
  fs.writeFileSync(path.join(sessionDir, 'bin', 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
  const state = path.join(tmp, 'woodshed-settings-sync.json');
  fs.writeFileSync(state, JSON.stringify({ version: 3, synced }));
  if (installed) fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
  if (known) fs.writeFileSync(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify(known));
  if (offered) fs.writeFileSync(path.join(home, '.claude', 'woodshed-default-plugins.json'), JSON.stringify(offered));
  if (settings) fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings));
  const script = ['set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'tainted() { return 1; }',
    fn('installSyncedPlugins').replace('"$SESSION_DIR/syncedPlugins.mjs" "$HOME" "$offered"', `"$SESSION_DIR/syncedPlugins.mjs" "$HOME" "$offered" ${state}`),
    'installSyncedPlugins', 'echo "start goes on"'].join('\n');
  try {
    const out = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${sessionDir}/bin:${process.env.PATH}`, HOME: home, SESSION_DIR: sessionDir, REPO_DIR: tmp, ...(kind ? { SESSION_KIND: kind } : {}) },
    });
    const calls = fs.existsSync(path.join(tmp, 'calls')) ? fs.readFileSync(path.join(tmp, 'calls'), 'utf8') : '';
    const offeredFile = path.join(home, '.claude', 'woodshed-default-plugins.json');
    assert.match(out, /start goes on\n$/, 'the start goes on under set -e');
    return { out: out.replace(/start goes on\n$/, ''), calls, offered: fs.existsSync(offeredFile) ? JSON.parse(fs.readFileSync(offeredFile, 'utf8')) : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const PLUGIN = (name) => `.claude/plugins/installed_plugins.json#plugins/${name}`;

test('a private session installs the plugins its owner has elsewhere, adding a marketplace claude does not know first, once each', () => {
  const synced = {
    [PLUGIN('review@acme-tools')]: JSON.stringify({ marketplace: { source: 'github', repo: 'acme/claude-tools' } }),
    [PLUGIN('pr-review-toolkit@claude-plugins-official')]: JSON.stringify({ marketplace: { source: 'github', repo: 'anthropics/claude-plugins-official' } }),
    [PLUGIN('notes@laptop-only')]: JSON.stringify({ marketplace: { source: 'directory', path: '/Users/mia/plugins' } }),
    [PLUGIN('off@acme-tools')]: JSON.stringify({ marketplace: { source: 'github', repo: 'acme/claude-tools' } }),
    '.claude/settings.json': Buffer.from('{}').toString('base64'),
  };
  const run = installSyncedPlugins({ synced, settings: { enabledPlugins: { 'off@acme-tools': false } } });
  assert.equal(run.calls, [
    'plugin marketplace add acme/claude-tools',
    'plugin install --scope user review@acme-tools',
    'plugin marketplace add anthropics/claude-plugins-official',
    'plugin install --scope user pr-review-toolkit@claude-plugins-official',
  ].map((l) => `${l}\n`).join(''), 'each marketplace this home has not is added first, the official one too; one turned off is not installed');
  assert.match(run.out, /WARNING: a plugin from your other sessions was not installed \(plugin: notes@laptop-only, why: its marketplace is a folder/);
  assert.match(run.out, /Plugins from your other sessions installed \(installed: 2, failed: 0, skipped: 1\)/);
  assert.deepEqual(run.offered, ['review@acme-tools', 'pr-review-toolkit@claude-plugins-official']);

  const again = installSyncedPlugins({ synced, offered: run.offered, settings: { enabledPlugins: { 'off@acme-tools': false } } });
  assert.equal(again.calls.includes('install --scope user review@acme-tools'), false, 'one offered before, kept or uninstalled since, is not installed again');

  const failed = installSyncedPlugins({ synced: { [PLUGIN('review@acme-tools')]: synced[PLUGIN('review@acme-tools')] }, failMarketplace: true });
  assert.match(failed.out, /WARNING: a plugin's marketplace could not be added \(plugin: review@acme-tools, error: repo not found\)/);
  assert.equal(failed.offered, null, 'tried again at the next start');
  assert.deepEqual(installSyncedPlugins({ kind: '', synced }), { out: '', calls: '', offered: null }, 'a shared session gets none');
});

// writeOwnDotfiles as fetchOwnerSettings calls it, in a home holding the image's own files.
function writeOwnDotfiles(files) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-dotfiles-'));
  fs.writeFileSync(path.join(home, '.gitconfig'), '[credential]\n\thelper = "!f() { echo; }; f"\n');
  fs.writeFileSync(path.join(home, '.bashrc'), '# the image\'s\nif [ -f ~/.bash_aliases ]; then\n    . ~/.bash_aliases\nfi\n');
  const script = ['set -euo pipefail', fn('writeOwnDotfiles'), 'owned=tmux-conf', 'writeOwnDotfiles "$1"', 'echo "owned: $owned"'].join('\n');
  try {
    const out = execFileSync('bash', ['-c', script, 'bash', JSON.stringify({ files })], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
    const read = (name) => (fs.existsSync(path.join(home, name)) ? fs.readFileSync(path.join(home, name), 'utf8') : null);
    return { out, gitconfig: read('.gitconfig'), inputrc: read('.inputrc'), aliases: read('.bash_aliases'), bashrc: read('.bashrc') };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('a private session writes its owner\'s own dotfile lines after the image\'s, and none it was not given', () => {
  const run = writeOwnDotfiles({ 'tmux-conf': null, gitconfig: '[alias]\n\tco = checkout\n', inputrc: 'set editing-mode vi\n', 'bash-aliases': "alias ll='ls -la'\n" });
  assert.equal(run.out, 'owned: tmux-conf, gitconfig, inputrc, bash-aliases\n');
  assert.equal(run.gitconfig, '[credential]\n\thelper = "!f() { echo; }; f"\n\n# Your own lines, from My settings\n[alias]\n\tco = checkout\n', 'after the start\'s credential helper, which they cannot touch');
  assert.equal(run.inputrc, '$include /etc/inputrc\n\n# Your own lines, from My settings\nset editing-mode vi\n', 'readline\'s own defaults first');
  assert.equal(run.aliases, "# Your own aliases, from My settings\nalias ll='ls -la'\n");
  assert.equal(run.bashrc.match(/bash_aliases/g).length, 2, 'the image\'s .bashrc reads them already: nothing added');

  assert.equal(writeOwnDotfiles({ inputrc: '$include /etc/inputrc\nset bell-style none\n' }).inputrc, '\n# Your own lines, from My settings\n$include /etc/inputrc\nset bell-style none\n',
    'the system\'s once, where theirs already reads it');
  const none = writeOwnDotfiles({ 'tmux-conf': null, gitconfig: null, inputrc: null, 'bash-aliases': null });
  assert.deepEqual([none.out, none.inputrc, none.aliases], ['owned: tmux-conf\n', null, null], 'a console from before them, or nothing saved');
  assert.ok(fn('fetchOwnerSettings').includes('writeOwnDotfiles "$answer"'));
});


// useProjectRepo as the entrypoint has it, with GitHub swapped for a folder of bare repos and the credential helper
// for a no-op, in a HOME of its own. With no `imageOrigin`, the image has no checkout (session/Dockerfile, REPO empty).
function useProjectRepo({ projectRepo, imageOrigin }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-project-repo-'));
  const remotes = path.join(tmp, 'remotes');
  const git = (args, cwd = tmp) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1' } });
  for (const name of ['acme/app', 'acme/tools']) {
    const seed = path.join(tmp, 'seed', name);
    fs.mkdirSync(seed, { recursive: true });
    git(['init', '-q', '-b', 'main'], seed);
    fs.writeFileSync(path.join(seed, 'README.md'), `${name}\n`);
    git(['add', '.'], seed);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], seed);
    git(['clone', '-q', '--bare', seed, path.join(remotes, `${name}.git`)]);
  }
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  const imageDir = path.join(work, imageOrigin ? 'app' : '.no-checkout');
  if (imageOrigin) {
    git(['clone', '-q', path.join(remotes, 'acme/app.git'), imageDir]);
    git(['remote', 'set-url', 'origin', `https://github.com/${imageOrigin}.git`], imageDir);
  } else fs.mkdirSync(imageDir);
  const script = [
    'set -euo pipefail',
    'log() { echo "[woodshed] $*"; }',
    'die() { log "ERROR: $*"; exit 1; }',
    'configureGitCredentials() { log "credentials"; }',
    // The default project's env files' secrets, as project.mjs names them from the image's checkout.
    'project() { [ "$1" = secret-vars ] && [ "$REPO_DIR" = "$IMAGE_DIR" ] && echo API_ENV; }',
    fn('useProjectRepo').replace('"https://github.com/$PROJECT_REPO.git"', `"${remotes}/$PROJECT_REPO.git"`),
    fn('withholdInstallationSecrets'),
    'useProjectRepo',
    'echo "secrets: npm=${NPM_TOKEN:-unset} api=${API_ENV:-unset} other=${OTHER_VAR:-unset}"',
    'echo "session link: ${SESSION_URL:-unset}"',
    'echo "REPO_DIR=$REPO_DIR"',
    'git -C "$REPO_DIR" log -1 --format=%s',
    'cat "$REPO_DIR/README.md"',
  ].join('\n');
  try {
    const run = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', REPO_DIR: imageDir, IMAGE_DIR: imageDir,
        WOODSHED_INSTALL_SECRETS: 'NPM_TOKEN', NPM_TOKEN: 'npm-s3cret', API_ENV: 'api-s3cret', OTHER_VAR: 'kept',
        SESSION_URL: 'https://console.example/s/0a1b2c3d',
        ...(projectRepo ? { PROJECT_REPO: projectRepo } : {}),
      },
    });
    return { ...run, work };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a session on another project clones its repo next to the image\'s checkout and works there', () => {
  const run = useProjectRepo({ projectRepo: 'acme/tools', imageOrigin: 'acme/app' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Cloning the project's repo \(repo: acme\/tools, image: acme\/app\)/);
  assert.match(run.stdout, new RegExp(`REPO_DIR=${run.work}/tools\\n`));
  assert.match(run.stdout, /acme\/tools\n$/, 'the project\'s own files');
  assert.match(run.stdout, /Installation secrets withheld \(another project\) \(variables: NPM_TOKEN API_ENV\)/);
  assert.match(run.stdout, /secrets: npm=unset api=unset other=kept/, 'the installation\'s install and env file secrets are gone');
  assert.doesNotMatch(run.stdout, /s3cret/, 'no value is ever printed');
  assert.match(run.stdout, /session link: https:\/\/console\.example\/s\/0a1b2c3d/, 'the project file decides the link, in writeRules');
});

test('a session on the image\'s own repo, or with no project named, keeps the image\'s checkout', () => {
  for (const projectRepo of [null, 'ACME/App']) {
    const run = useProjectRepo({ projectRepo, imageOrigin: 'acme/app' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`REPO_DIR=${run.work}/app\\n`), String(projectRepo));
    assert.doesNotMatch(run.stdout, /Cloning|withheld/);
    assert.match(run.stdout, /secrets: npm=npm-s3cret api=api-s3cret/, 'the default project keeps them, as before');
    assert.match(run.stdout, /session link: https:\/\/console\.example\/s\/0a1b2c3d/, 'and links the session from its pull requests');
  }
});

test('an image with no checkout clones the session\'s repo, the default project\'s too, and keeps the secrets it was handed', () => {
  const run = useProjectRepo({ projectRepo: 'acme/app', imageOrigin: null });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Cloning the project's repo \(repo: acme\/app, image: none\)/);
  assert.match(run.stdout, new RegExp(`REPO_DIR=${run.work}/app\\n`), 'at /work/<name>, beside the empty folder');
  assert.match(run.stdout, /acme\/app\n$/);
  assert.doesNotMatch(run.stdout, /withheld/, 'no image repo for them to belong to instead');
  assert.match(run.stdout, /secrets: npm=npm-s3cret api=api-s3cret other=kept/);

  const none = useProjectRepo({ projectRepo: null, imageOrigin: null });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /ERROR: the session image has no checkout and the console named no repo \(PROJECT_REPO\)/);
});

test('a project whose repo has the image\'s folder name is cloned beside it, not over it', () => {
  const run = useProjectRepo({ projectRepo: 'acme/app', imageOrigin: 'other/app' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, new RegExp(`REPO_DIR=${run.work}/app-project\\n`));
});

// checkoutBranch as the entrypoint has it, on a clone of a repo with or without a submodule, as an image's checkout is:
// cloned with no submodule fetched. Local remotes stand in for GitHub; file:// submodules need git's leave to clone.
function checkoutWithSubmodule({ withSubmodule }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-submodule-'));
  const env = {
    PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
  };
  const git = (args, cwd = tmp) => execFileSync('git', args, { cwd, encoding: 'utf8', env });
  const commit = (cwd, message) => git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message], cwd);
  const lib = path.join(tmp, 'lib');
  fs.mkdirSync(lib);
  git(['init', '-q', '-b', 'main'], lib);
  fs.writeFileSync(path.join(lib, 'shared.mjs'), 'export const x = 1;\n');
  git(['add', '.'], lib);
  commit(lib, 'lib');
  const app = path.join(tmp, 'app');
  fs.mkdirSync(app);
  git(['init', '-q', '-b', 'main'], app);
  fs.writeFileSync(path.join(app, 'README.md'), 'app\n');
  if (withSubmodule) git(['submodule', 'add', '-q', lib, 'woodshed'], app);
  git(['add', '.'], app);
  commit(app, 'app');
  const remote = path.join(tmp, 'app.git');
  git(['clone', '-q', '--bare', app, remote]);
  const checkout = path.join(tmp, 'work');
  git(['clone', '-q', remote, checkout]);
  const script = [
    'set -euo pipefail',
    'log() { echo "[woodshed] $*"; }',
    fn('updateSubmodules'),
    fn('checkoutBranch'),
    'checkoutBranch',
    'ls woodshed 2>/dev/null || echo "no woodshed"',
  ].join('\n');
  try {
    return spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...env, REPO_DIR: checkout, BRANCH: 'woodshed/task-1', DEFAULT_BRANCH: 'main' } });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a checkout with a submodule gets it at the commit\'s pin, and one without is left as before', () => {
  const withIt = checkoutWithSubmodule({ withSubmodule: true });
  assert.equal(withIt.status, 0, withIt.stderr);
  assert.match(withIt.stdout, /Submodules checked out/);
  assert.match(withIt.stdout, /shared\.mjs/, 'the submodule\'s files are there');

  const without = checkoutWithSubmodule({ withSubmodule: false });
  assert.equal(without.status, 0, without.stderr);
  assert.doesNotMatch(without.stdout, /Submodules/);
  assert.match(without.stdout, /no woodshed/);
});

test('writeOwnFiles writes the owner\'s files git ignores, logs what it skipped, and deletes the JSON', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-own-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q']);
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env*\n');
  const json = path.join(dir, 'own-files.json');
  fs.writeFileSync(json, JSON.stringify({ 'app/.env.production': 'NOTION_TOKEN=x\n', 'notes.txt': 'not ignored' }));
  const script = ['set -euo pipefail', 'log() { echo "[woodshed] $*"; }', `SESSION_DIR=${SESSION_DIR}`, `REPO_DIR=${repo}`, `OWN_FILES_JSON=${json}`, fn('writeOwnFiles'), 'writeOwnFiles'].join('\n');
  const out = execFileSync('bash', ['-c', script], { encoding: 'utf8' });
  assert.equal(out, '[woodshed] WARNING: some of the owner\'s own files were not written (written: app/.env.production, skipped: notes.txt (git does not ignore it))\n');
  assert.equal(fs.readFileSync(path.join(repo, 'app/.env.production'), 'utf8'), 'NOTION_TOKEN=x\n');
  assert.equal(fs.existsSync(path.join(repo, 'notes.txt')), false);
  assert.equal(fs.existsSync(json), false);
  assert.equal(execFileSync('bash', ['-c', script], { encoding: 'utf8' }), '', 'nothing to write without the JSON');
});

// The entrypoint's choice of the agent's terminal and what it types there, with stand-in hc and tmux that record each
// call: the owner's pick on My settings (OWNER_TERMINAL, from the /settings answer) in a private coding session, tmux
// for anything else.
function agentTerminalRun({ terminal = null, kind = 'private', mode = '', hc = 'ok', hcScript = null, env = {}, body }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-terminal-'));
  const repo = path.join(tmp, 'repo');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(bin);
  const calls = path.join(tmp, 'calls');
  const record = (name, fails) => `#!/bin/bash\necho "${name} $*" >> ${calls}\n${fails ? 'echo "hc: the core did not start" >&2; exit 1\n' : ''}[ "$1" != --version ] || echo "hc 0.1.21"\n`;
  if (hc !== 'none') fs.writeFileSync(path.join(bin, 'hc'), hcScript ? `#!/bin/bash\necho "hc $*" >> ${calls}\nT=${tmp}\n${hcScript}` : record('hc', hc === 'fails'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'tmux'), record('tmux', false), { mode: 0o755 });
  // node by itself, never its folder: in a session image /usr/local/bin holds the real hc beside it, which `hc: 'none'`
  // would find, and run.
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const script = [
    'set -euo pipefail',
    'log() { echo "[woodshed] $*"; }',
    fn('agentTerminal'),
    `AGENT_TERMINAL_WAIT=${tmp}/woodshed-agent-terminal.json`,
    // The test's own wait, in place of the entrypoint's constant.
    'HERDR_PARENT_WAIT_SECONDS=${TEST_WAIT_SECONDS:-300}',
    fn('startHerdr').replaceAll('/tmp/', `${tmp}/`),
    fn('awaitAgentTerminal').replaceAll('/tmp/', `${tmp}/`),
    fn('agentRun'),
    body,
  ].join('\n');
  try {
    const out = execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmp, REPO_DIR: repo, SESSION_MODE: mode, SESSION_KIND: kind, ...(terminal ? { OWNER_TERMINAL: terminal } : {}), ...env },
    });
    return { out, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '', config: fs.existsSync(path.join(tmp, '.config/herdr-core/config.toml')) ? fs.readFileSync(path.join(tmp, '.config/herdr-core/config.toml'), 'utf8') : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('the agent runs in Herdr only in a private session whose owner picked it, and in tmux everywhere else', () => {
  assert.equal(agentTerminalRun({ body: 'agentTerminal' }).out.trim(), 'tmux', 'an owner who picked nothing, or a console from before the setting');
  assert.equal(agentTerminalRun({ terminal: 'tmux', body: 'agentTerminal' }).out.trim(), 'tmux');
  assert.equal(agentTerminalRun({ terminal: 'herdr', body: 'agentTerminal' }).out.trim(), 'herdr');
  assert.equal(agentTerminalRun({ terminal: 'herdr', kind: '', body: 'agentTerminal' }).out.trim(), 'tmux', 'a shared session');
  for (const mode of ['ask', 'qa', 'review']) {
    assert.equal(agentTerminalRun({ terminal: 'herdr', mode, body: 'agentTerminal' }).out.trim(), 'tmux', mode);
  }
});

test('a review that Grok Build or OpenCode reviews in still runs review.sh in tmux, and never the agent on a sign-in of its own', () => {
  const start = fn('startAgent').replaceAll('/tmp/', '$HOME/');
  for (const agents of ['claude grok', 'grok opencode']) {
    const { calls } = agentTerminalRun({ mode: 'review', kind: '', env: { REVIEW_AGENTS: agents, SESSION_DIR: '/opt/woodshed/session', WOODSHED_TERMINAL: 'tmux' }, body: `${start}\nstartAgent` });
    assert.equal(calls, 'tmux send-keys -t claude SESSION_DIR=/opt/woodshed/session bash /opt/woodshed/session/review.sh Enter\n', agents);
  }
  // A review session gets nobody's sign-in: the console's proxy adds the author's to its calls (reviewAgentProxy.mjs).
  assert.doesNotMatch(fn('startAgent'), /configureGrok|configureOpencode|agentAuth/);
});

test('the owner\'s terminal comes from the /settings answer, read where the other own settings are', () => {
  const fetch = fn('fetchOwnerSettings');
  assert.match(fetch, /OWNER_TERMINAL=\$\(jq -r '\.terminal \/\/ empty' <<< "\$answer"\)/);
  assert.match(fetch, /terminal: \$\{OWNER_TERMINAL:-tmux\}/);
});

test('in Herdr, the agent\'s terminal is a kept shell named claude in the checkout, and its command goes in through hc', () => {
  const { out, calls, config } = agentTerminalRun({ terminal: 'herdr', body: 'startHerdr && WOODSHED_TERMINAL=herdr agentRun "claude --resume x"' });
  assert.match(out, /Herdr started \(version: 0\.1\.21, terminal: claude\)/);
  assert.match(calls, /^hc server start$/m);
  assert.match(calls, /^hc run --bg --no-parent --keep --name claude --cwd \S+\/repo$/m);
  assert.match(calls, /^hc send claude claude --resume x$/m);
  assert.doesNotMatch(calls, /^tmux/m);
  assert.equal(config, 'notes = false\nshell = ["/bin/bash", "-l"]\n', 'hc types nothing into the agent on its own, and its shell is tmux\'s');
});

test('a core that does not start, or no hc at all, leaves the agent in tmux, saying why', () => {
  const failed = agentTerminalRun({ terminal: 'herdr', hc: 'fails', body: 'startHerdr || echo "in tmux"' });
  assert.match(failed.out, /WARNING: Herdr did not start, the agent runs in tmux \(hc: the core did not start\)/);
  assert.match(failed.out, /in tmux/);
  const none = agentTerminalRun({ terminal: 'herdr', hc: 'none', body: 'startHerdr || echo "in tmux"' });
  assert.match(none.out, /WARNING: no hc in this image, the agent runs in tmux/);
  const tmux = agentTerminalRun({ body: 'WOODSHED_TERMINAL=tmux agentRun "claude"' });
  assert.equal(tmux.calls, 'tmux send-keys -t claude claude Enter\n', 'tmux as it always was');
});

test('a session whose terminal its owner\'s Herdr makes runs in Herdr whatever My settings says, but only a private coding one', () => {
  const parent = { WOODSHED_HERDR_PARENT: '1' };
  assert.equal(agentTerminalRun({ env: parent, body: 'agentTerminal' }).out.trim(), 'herdr', 'an owner who picked nothing');
  assert.equal(agentTerminalRun({ terminal: 'tmux', env: parent, body: 'agentTerminal' }).out.trim(), 'herdr', 'nor tmux: the start asked for Herdr');
  assert.equal(agentTerminalRun({ kind: '', env: parent, body: 'agentTerminal' }).out.trim(), 'tmux', 'a shared session');
  for (const mode of ['ask', 'qa', 'review']) assert.equal(agentTerminalRun({ env: parent, mode, body: 'agentTerminal' }).out.trim(), 'tmux', mode);
});

// hc as the session's core answers about the agent's terminal: there once `made` exists (the owner's Herdr made it, or
// the session's own run), with the parent the owner's side gave it.
const WAITING_HC = `case "$1" in
  --version) echo "hc 0.1.21" ;;
  get) [ -f "$T/made" ] || { echo '{"error":{"kind":"not_found"}}'; exit 3; }; cat "$T/made" ;;
  run) [ -n "\${RUN_TAKEN:-}" ] && { echo '{"parent":"core1/t4","die_with_parent":false}' > "$T/made"; echo '{"error":{"kind":"name_taken"}}'; exit 1; }
       echo '{"parent":null,"die_with_parent":false}' > "$T/made" ;;
esac
`;

test('with a parent, the session starts Herdr but leaves the agent\'s terminal to it, saying where and for how long', () => {
  const { out, calls } = agentTerminalRun({ hcScript: WAITING_HC, env: { WOODSHED_HERDR_PARENT: '1' }, body: 'startHerdr && cat "$AGENT_TERMINAL_WAIT"' });
  assert.match(calls, /^hc server start$/m);
  assert.doesNotMatch(calls, /^hc run/m, 'no terminal of its own: hc gives one its parent only as it starts');
  assert.match(out, /Herdr started \(version: 0\.1\.21, terminal: claude, made by: its parent, waits up to: 300s\)/);
  const wait = JSON.parse(out.slice(out.indexOf('{')));
  assert.equal(wait.terminal, 'claude');
  assert.match(wait.cwd, /\/repo$/, 'the checkout, where its own terminal would be');
  assert.equal(wait.waitSeconds, 300);
});

test('the agent is typed into the terminal its parent made, once it is there, and the wait file goes', () => {
  const body = 'startHerdr; (sleep 1; echo \'{"parent":"core1/t4","die_with_parent":false}\' > "$HOME/made") & awaitAgentTerminal && WOODSHED_TERMINAL=herdr agentRun "claude go"; [ -f "$AGENT_TERMINAL_WAIT" ] && echo "still waiting" || true';
  const { out, calls } = agentTerminalRun({ hcScript: WAITING_HC, env: { WOODSHED_HERDR_PARENT: '1' }, body });
  assert.match(out, /Agent's terminal made by its parent \(parent: core1\/t4, outlives it: yes, waited: \d+s\)/);
  assert.doesNotMatch(out, /still waiting/);
  assert.doesNotMatch(calls, /^hc run/m);
  assert.match(calls, /^hc send claude claude go$/m, 'typed as into the session\'s own terminal');
});

test('with no parent in time, the session makes the terminal itself, with none, and the agent starts all the same', () => {
  const env = { WOODSHED_HERDR_PARENT: '1', TEST_WAIT_SECONDS: '1' };
  const body = 'startHerdr; awaitAgentTerminal && WOODSHED_TERMINAL=herdr agentRun "claude go"; [ -f "$AGENT_TERMINAL_WAIT" ] && echo "still waiting" || true';
  const alone = agentTerminalRun({ hcScript: WAITING_HC, env, body });
  assert.match(alone.out, /WARNING: no parent made the agent's terminal \(waited: 1s, started: with no parent\)/);
  assert.match(alone.calls, /^hc run --bg --no-parent --keep --name claude --cwd \S+\/repo$/m, 'the terminal startHerdr makes without a parent');
  assert.match(alone.calls, /^hc send claude claude go$/m);
  assert.doesNotMatch(alone.out, /still waiting/, 'a late `session herdr --parent` finds no wait');
  // The owner's side made it while the session's own run was on its way: theirs is the agent's.
  const raced = agentTerminalRun({ hcScript: WAITING_HC, env: { ...env, RUN_TAKEN: '1' }, body });
  assert.match(raced.out, /Agent's terminal made by its parent \(parent: core1\/t4/);
  assert.match(raced.calls, /^hc send claude claude go$/m);
});

test('startClaude types the agent at once, or once its parent made its terminal, in the background past statusd\'s start', () => {
  const start = fn('startClaude');
  assert.match(start, /if \[ -f "\$AGENT_TERMINAL_WAIT" \]; then\n\s+\( \{ awaitAgentTerminal && startAgent; \} & \)\n\s+else\n\s+startAgent\n\s+fi/,
    'handed to the init: the shell becomes statusd, which reaps nothing');
  assert.match(ENTRYPOINT, /^HERDR_PARENT_WAIT_SECONDS=300$/m, 'a constant: no per-session variable for the ECS launcher to drop');
});

test('while the agent\'s terminal is not there yet, the TUI tab says so and attaches once it is', () => {
  assert.match(fn('startClaude'), /\[ ! -f "\$AGENT_TERMINAL_WAIT" \] \|\| attach=\$TUI_WAIT_THEN_ATTACH/);
  const line = /^TUI_WAIT_THEN_ATTACH=(.*)$/m.exec(ENTRYPOINT)[1];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-tui-wait-'));
  try {
    // hc that has the terminal once `made` exists, and records the attach.
    fs.writeFileSync(path.join(tmp, 'hc'), `#!/bin/bash\ncase "$1" in get) [ -f ${tmp}/made ] ;; attach) echo "attached to $2" ;; esac\n`, { mode: 0o755 });
    const script = `TUI_WAIT_THEN_ATTACH=${line}\n(sleep 1; touch ${tmp}/made) &\nbash -c "$TUI_WAIT_THEN_ATTACH"`;
    const out = execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${tmp}:/usr/bin:/bin` } });
    assert.match(out, /^Waiting for your Herdr to make the agent's terminal \(woodshed session new --herdr --parent\)\.\.\.\r\nattached to claude\n$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Grok Build and OpenCode: their flags for each mode, and their own files, from the owner's own sign-in.
const agentFlags = (name, env) => execFileSync('bash', ['-c', `${fn(name)}\n${name}`], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, ...env }) });

test('each agent gets its own flags for the mode, model and effort New session picked', () => {
  assert.equal(agentFlags('grokFlags', {}), ' --no-alt-screen --no-auto-update --always-approve');
  assert.equal(agentFlags('grokFlags', { PERMISSION_MODE: 'plan', MODEL: 'grok-build', EFFORT: 'high' }), ' --no-alt-screen --no-auto-update --permission-mode plan --model grok-build --effort high');
  assert.equal(agentFlags('grokFlags', { PERMISSION_MODE: 'default' }), ' --no-alt-screen --no-auto-update');
  assert.equal(agentFlags('opencodeFlags', {}), ' --auto');
  assert.equal(agentFlags('opencodeFlags', { PERMISSION_MODE: 'plan', MODEL: 'anthropic/claude-sonnet-4-5' }), ' --agent plan --model anthropic/claude-sonnet-4-5');
  assert.equal(agentFlags('opencodeFlags', { PERMISSION_MODE: 'default' }), '');
  const command = (agent) => execFileSync('bash', ['-c', [fn('codexFlags'), fn('grokFlags'), fn('opencodeFlags'), fn('agentCommand'), fn('promptFlag'), 'printf "%s|%s" "$(agentCommand)" "$(promptFlag)"'].join('\n')],
    { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, AGENT: agent, SESSION_DIR: '/opt/woodshed/session' }) });
  assert.equal(command('grok'), '/opt/woodshed/session/bin/grok --no-alt-screen --no-auto-update --always-approve|');
  assert.equal(command('opencode'), '/opt/woodshed/session/bin/opencode --auto| --prompt');
  assert.ok(fn('startAgent').includes('agentRun "$(agentCommand)$(promptFlag) \\"\\$(cat /tmp/woodshed-prompt.md)\\""'), 'the prompt after the agent\'s own flag for it');
});

// One agent's configure function as the entrypoint has it, in a home of the test's own, given `auth` as its sign-in.
function configureAgent(name, auth, env = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-agent-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.config', 'woodshed'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'woodshed', 'agent-auth'), auth, { mode: 0o600 });
  fs.writeFileSync(path.join(tmp, 'woodshed-rules.md'), '# Woodshed rules\n');
  const vars = ['OWN_AGENT_AUTH_FILE=$HOME/.config/woodshed/agent-auth', 'GROK_HOME_DIR=$HOME/.grok',
    'OPENCODE_DATA_DIR=$HOME/.local/share/opencode', 'OPENCODE_CONFIG_DIR=$HOME/.config/opencode'];
  const script = ['set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { echo "ERROR: $*"; exit 1; }', ...vars,
    fn('ownAgentAuthIsKey'), fn('agentDir'),
    name === 'configureGrok'
      ? `WOODSHED_RULES_FILE="${tmp}/woodshed-rules.md"; . "${SESSION_DIR}/grokSetup.sh"`
      : `WOODSHED_RULES_FILE="${tmp}/woodshed-rules.md"; . "${SESSION_DIR}/opencodeSetup.sh"
${fn(name)}`,
    name].join('\n');
  const read = (file) => (fs.existsSync(path.join(home, file)) ? fs.readFileSync(path.join(home, file), 'utf8') : null);
  const mode = (file) => fs.statSync(path.join(home, file)).mode & 0o777;
  try {
    const out = execFileSync('bash', ['-c', script], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, HOME: home, SESSION_DIR: '/opt/woodshed/session', REPO_DIR: '/work/app', ...env }) });
    return { out, read, mode };
  } catch (err) {
    return { out: String(err.stdout), failed: true, read, mode };
  } finally {
    setImmediate(() => fs.rmSync(tmp, { recursive: true, force: true }));
  }
}

test('Grok Build: a login as its own auth.json, a key left to the wrapper; its config, trust, rules and hooks', () => {
  const login = '{"https://auth.x.ai::b1a00492":{"key":"access","refresh_token":"r"}}';
  const g = configureAgent('configureGrok', login);
  assert.equal(g.read('.grok/auth.json'), login);
  assert.equal(g.mode('.grok/auth.json'), 0o600);
  assert.match(g.read('.grok/config.toml'), /\[cli\]\nauto_update = false/);
  assert.match(g.read('.grok/config.toml'), /\[compat\.claude\]\nmcps = false\nhooks = false/);
  assert.match(g.read('.grok/trusted_folders.toml'), /^\[folders\."\/work\/app"\]\ntrusted = true\ndecided_at = \d+\n$/);
  assert.equal(g.read('.grok/rules/woodshed.md'), '# Woodshed rules\n');
  assert.equal(g.read('.grok/hooks/woodshed.json'), null, 'its hooks are the image\'s policy\'s, the only ones grok runs');
  assert.match(g.out, /own Grok Build login/);
  assert.doesNotMatch(g.read('.grok/config.toml'), /preferred_method/, 'a login is grok\'s own way in');
  const key = configureAgent('configureGrok', 'xai-abc');
  assert.equal(key.read('.grok/auth.json'), null, 'a key is never written into grok\'s home');
  // Without it grok opens its browser sign-in whatever XAI_API_KEY holds.
  assert.match(key.read('.grok/config.toml'), /\[auth\]\npreferred_method = "api_key"\n$/);
  assert.match(key.out, /own xAI key/);
});

test('OpenCode: its auth.json, its config with the effort as each agent\'s variant, and the rules', () => {
  const auth = '{"anthropic":{"type":"api","key":"sk-ant-x"}}';
  const o = configureAgent('configureOpencode', auth, { EFFORT: 'high' });
  assert.equal(o.read('.local/share/opencode/auth.json'), auth);
  assert.equal(o.mode('.local/share/opencode/auth.json'), 0o600);
  assert.deepEqual(JSON.parse(o.read('.config/opencode/opencode.json')), {
    $schema: 'https://opencode.ai/config.json', autoupdate: false, share: 'disabled', agent: { build: { variant: 'high' }, plan: { variant: 'high' } },
  });
  assert.equal(o.read('.config/opencode/AGENTS.md'), '# Woodshed rules\n');
  assert.match(o.out, /providers: anthropic/);
  assert.equal(JSON.parse(configureAgent('configureOpencode', auth).read('.config/opencode/opencode.json')).agent, undefined);
  assert.equal(configureAgent('configureOpencode', 'sk-ant-x').failed, true, 'a bare key is not its auth.json');
});

test('OpenCode: each mode\'s permission rules mean what Claude Code\'s mode does, and auto writes none', () => {
  const auth = '{"anthropic":{"type":"api","key":"sk-ant-x"}}';
  const config = (env) => JSON.parse(configureAgent('configureOpencode', auth, env).read('.config/opencode/opencode.json'));
  const asks = { edit: 'ask', bash: 'ask', webfetch: 'ask' };
  // Its own policy allows edits and commands: default holds both to asking.
  assert.deepEqual(config({ PERMISSION_MODE: 'default' }).permission, asks);
  assert.equal(config({ PERMISSION_MODE: 'default' }).agent, undefined);
  assert.deepEqual(config({ PERMISSION_MODE: 'acceptEdits' }).permission, { edit: 'allow', bash: 'ask', webfetch: 'ask' });
  // plan: the plan agent's own rules come after the global ones in OpenCode, so its edit deny holds and a command asks;
  // the build agent, if the person switches to it, asks for both.
  const plan = config({ PERMISSION_MODE: 'plan', EFFORT: 'high' });
  assert.deepEqual(plan.permission, asks);
  assert.deepEqual(plan.agent, { build: { variant: 'high' }, plan: { variant: 'high', permission: { edit: 'deny', bash: 'ask' } } }, 'the effort kept beside the rules');
  for (const env of [{ PERMISSION_MODE: 'auto' }, {}]) {
    const auto = config(env);
    assert.equal(auto.permission, undefined, '--auto answers every ask itself');
    assert.equal(auto.agent, undefined);
  }
  // acceptEdits is its build agent under those rules: no flag of its own.
  assert.equal(agentFlags('opencodeFlags', { PERMISSION_MODE: 'acceptEdits' }), '');
});

test('Grok Build: not started where a rules file it reads by itself points outside the checkout', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-grok-repo-'));
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-grok-elsewhere-'));
  t.after(() => { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); });
  const secret = path.join(elsewhere, 'auth.json');
  fs.writeFileSync(secret, '{"key":"secret"}');
  const start = () => configureAgent('configureGrok', 'xai-abc', { REPO_DIR: repo });
  const reset = () => { for (const f of fs.readdirSync(repo)) fs.rmSync(path.join(repo, f), { recursive: true, force: true }); };

  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'rules\n');
  fs.symlinkSync('CLAUDE.md', path.join(repo, 'AGENTS.md'));
  assert.equal(start().failed, undefined, 'a link inside the checkout is the repo\'s own choice');

  for (const [what, make] of [
    ['AGENTS.md', () => fs.symlinkSync(secret, path.join(repo, 'AGENTS.md'))],
    ['.claude/CLAUDE.md', () => { fs.mkdirSync(path.join(repo, '.claude')); fs.symlinkSync(secret, path.join(repo, '.claude', 'CLAUDE.md')); }],
    ['.grok/rules', () => { fs.mkdirSync(path.join(repo, '.grok')); fs.symlinkSync(elsewhere, path.join(repo, '.grok', 'rules')); }],
    ['.claude/rules/deep/r.md', () => { fs.mkdirSync(path.join(repo, '.claude', 'rules', 'deep'), { recursive: true }); fs.symlinkSync(secret, path.join(repo, '.claude', 'rules', 'deep', 'r.md')); }],
    ['.cursor', () => fs.symlinkSync(elsewhere, path.join(repo, '.cursor'))],
  ]) {
    reset();
    make();
    const g = start();
    assert.equal(g.failed, true, what);
    assert.match(g.out, new RegExp(`ERROR: the repo's ${what.replaceAll('.', '\\.')} points outside the checkout`), what);
    assert.equal(g.read('.grok/config.toml'), null, `${what}: nothing written for grok`);
  }
});

test('OpenCode: the repo\'s AGENTS.md, or its CLAUDE.md, is copied after the rules, never through a symlink', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-oc-repo-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const auth = '{"anthropic":{"type":"api","key":"sk-ant-x"}}';
  const start = () => configureAgent('configureOpencode', auth, { REPO_DIR: repo });
  const none = start();
  assert.equal(none.read('.config/opencode/AGENTS.md'), '# Woodshed rules\n', 'none to copy');
  assert.equal(JSON.parse(none.read('.config/opencode/opencode.json')).instructions, undefined, 'never a path opencode reads again');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'Claude rules\n');
  assert.equal(start().read('.config/opencode/AGENTS.md'), "# Woodshed rules\n\n\n# The repo's own CLAUDE.md\n\nClaude rules\n");
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'Agent rules\n');
  assert.equal(start().read('.config/opencode/AGENTS.md'), "# Woodshed rules\n\n\n# The repo's own AGENTS.md\n\nAgent rules\n", 'AGENTS.md first, as opencode reads them');
  // A branch's AGENTS.md pointing at a credential: never followed, nor CLAUDE.md taken in its place.
  const secret = path.join(repo, 'auth.json');
  fs.writeFileSync(secret, '{"anthropic":{"key":"sk-ant-secret"}}');
  fs.rmSync(path.join(repo, 'AGENTS.md'));
  fs.symlinkSync(secret, path.join(repo, 'AGENTS.md'));
  const linked = start();
  assert.equal(linked.read('.config/opencode/AGENTS.md'), '# Woodshed rules\n');
  assert.match(linked.out, /WARNING: the repo's AGENTS\.md is a symlink, so OpenCode does not get it/);
});

test('an own-sign-in agent\'s start stops without its sign-in, and keeps the copy it was given', () => {
  const settings = fn('fetchOwnerSettings');
  assert.match(settings, /grok \| opencode\)/);
  assert.match(settings, /\[ -n "\$token" \] \|\| die "the console sent no sign-in for \$\{AGENT\}: save yours on My settings"/);
  assert.match(settings, /\(umask 077 && printf '%s' "\$token" > "\$OWN_AGENT_AUTH_FILE"\)/);
  assert.match(fn('configureMcp'), /\[ "\$\{AGENT:-claude\}" = claude \]/, 'MCP servers only for claude');
});

test('the rules and setup files are never read through a link out of the checkout, which could name a sign-in', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-rules-link-'));
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'project-rules-elsewhere-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); });
  // An inert sentinel where a sign-in would be.
  const sentinel = path.join(elsewhere, 'agent-auth');
  fs.writeFileSync(sentinel, 'SENTINEL-NOT-A-SECRET');
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), fixtureProject({ rules: 'docs/rules.md', setup: 'docs/setup.md' }));
  const cli = (field) => {
    try {
      return { out: execFileSync('node', [path.join(SHARED_DIR, 'project.mjs'), 'file', field], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: isolatedEnv({ PATH: process.env.PATH, REPO_DIR: dir }) }) };
    } catch (err) {
      return { out: err.stdout, err: err.stderr, failed: true };
    }
  };

  // A link inside the checkout is the repo's own choice.
  fs.writeFileSync(path.join(dir, 'RULES.md'), 'Our rules\n');
  fs.symlinkSync('../RULES.md', path.join(dir, 'docs/rules.md'));
  fs.writeFileSync(path.join(dir, 'docs/setup.md'), 'Our setup\n');
  assert.deepEqual([cli('rules').out, cli('setup').out], ['Our rules\n', 'Our setup\n']);

  for (const field of ['rules', 'setup']) {
    fs.rmSync(path.join(dir, `docs/${field}.md`));
    fs.symlinkSync(sentinel, path.join(dir, `docs/${field}.md`));
    const read = cli(field);
    assert.equal(read.failed, true, field);
    assert.match(read.err, new RegExp(`docs/${field}\\.md is a link to a file outside the checkout, which is never read`));
    assert.doesNotMatch(`${read.out}${read.err}`, /SENTINEL/, `${field}: the sentinel is never printed`);
  }
  // A folder on the path that links out is the same.
  fs.rmSync(path.join(dir, 'docs'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(dir, 'docs'));
  fs.writeFileSync(path.join(elsewhere, 'rules.md'), 'SENTINEL-NOT-A-SECRET');
  assert.equal(cli('rules').failed, true);
});

test('the start token leaves the environment for a file only its user reads, before anything starts', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'start-token-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, 'woodshed-start-token');
  const script = (token) => [
    'set -euo pipefail', 'log() { :; }',
    `START_TOKEN_FILE=${file}`, fn('keepStartToken').replace(/^START_TOKEN_FILE=.*$/m, ''),
    'keepStartToken', 'env | grep -c "^WOODSHED_START_TOKEN=" || true', 'bash -c \'echo "child: ${WOODSHED_START_TOKEN:-none}"\'',
  ].join('\n');
  const run = (token) => spawnSync('bash', ['-c', script(token)], { encoding: 'utf8', env: { PATH: process.env.PATH, ...(token ? { WOODSHED_START_TOKEN: token } : {}) } });
  const given = run('wst_abc');
  assert.equal(given.status, 0, given.stderr);
  assert.equal(given.stdout, '0\nchild: none\n', 'nothing started after it inherits the token, statusd and the app included');
  assert.equal(fs.readFileSync(file, 'utf8'), 'wst_abc');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const none = run(null);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(fs.existsSync(file), false, 'a run with no token leaves none from an earlier one');
});

// The TUI tab's ttyd runs woodshed-attach with the URL's `arg` (--url-arg): an agent started beside the session's own
// (agents.mjs) by its tmux session, anything else the session's own, as WOODSHED_TUI_ATTACH says.
test('the TUI tab attaches to the agent the page names, and to the session\'s own otherwise', () => {
  assert.match(fn('startClaude'), /WOODSHED_TUI_ATTACH=\$attach ttyd --writable --url-arg .*"\$SESSION_DIR\/bin\/woodshed-attach"/s);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-attach-'));
  try {
    // tmux that has only agent-2, and says what it would attach to.
    fs.writeFileSync(path.join(tmp, 'tmux'), '#!/bin/bash\ncase "$1" in has-session) [ "$3" = =agent-2 ] ;; attach) echo "tmux attach $3" ;; esac\n', { mode: 0o755 });
    const attach = (...args) => execFileSync(path.join(SESSION_DIR, 'bin', 'woodshed-attach'), args, {
      encoding: 'utf8', env: { PATH: `${tmp}:/usr/bin:/bin`, WOODSHED_TUI_ATTACH: 'echo own agent' }, timeout: 5000,
    });
    assert.equal(attach('agent-2'), 'tmux attach =agent-2\n');
    assert.equal(attach(), 'own agent\n');
    for (const bad of ['agent-1', 'claude', 'agent-2; reboot', '../agent-2']) assert.equal(attach(bad), 'own agent\n', bad);
    // In Herdr, the agent's Herdr terminal of that name.
    fs.writeFileSync(path.join(tmp, 'hc'), '#!/bin/bash\ncase "$1" in get) [ "$4" = agent-3 ] ;; attach) echo "hc attach $2" ;; esac\n', { mode: 0o755 });
    const inHerdr = (...args) => execFileSync(path.join(SESSION_DIR, 'bin', 'woodshed-attach'), args, {
      encoding: 'utf8', env: { PATH: `${tmp}:/usr/bin:/bin`, WOODSHED_TUI_ATTACH: 'echo own agent', WOODSHED_TERMINAL: 'herdr', WOODSHED_HC_BIN: path.join(tmp, 'hc') }, timeout: 5000,
    });
    assert.equal(inHerdr('agent-3'), 'hc attach agent-3\n');
    assert.equal(inHerdr(), 'own agent\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Antigravity CLI (`agy`): its flags for each mode, its command and first message, the credential the entrypoint chooses, and
// what the other agents beside it are given. Its files are session/antigravitySetup.test.mjs's.
test('agy\'s flags are its own mode, the run\'s settings file and the uploads folder, then the model and effort', () => {
  const flags = (env) => execFileSync('bash', ['-c', [fn('antigravityFlags'), 'ANTIGRAVITY_RUN_SETTINGS=/tmp/woodshed-agy-settings.json', 'antigravityFlags'].join('\n')],
    { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, ...env }) });
  const base = ' --settings /tmp/woodshed-agy-settings.json --add-dir /tmp/uploads';
  assert.equal(flags({}), `${base} --dangerously-skip-permissions`);
  assert.equal(flags({ PERMISSION_MODE: 'acceptEdits' }), `${base} --mode accept-edits`);
  assert.equal(flags({ PERMISSION_MODE: 'plan', MODEL: 'gemini-3.1-pro-low', EFFORT: 'high' }), `${base} --mode plan --model gemini-3.1-pro-low --effort high`);
  assert.equal(flags({ PERMISSION_MODE: 'default', UPLOADS_DIR: '/data/uploads' }), ' --settings /tmp/woodshed-agy-settings.json --add-dir /data/uploads');
  // The same flags session/agents.mjs types for an agy beside another agent: one meaning for each mode.
  const command = execFileSync('bash', ['-c', [fn('antigravityFlags'), fn('agentCommand'), fn('promptFlag'), 'ANTIGRAVITY_RUN_SETTINGS=/tmp/s.json', 'printf "%s|%s" "$(agentCommand)" "$(promptFlag)"'].join('\n')],
    { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, AGENT: 'antigravity', SESSION_DIR: '/opt/woodshed/session', PERMISSION_MODE: 'plan' }) });
  assert.equal(command, '/opt/woodshed/session/bin/agy --settings /tmp/s.json --add-dir /tmp/uploads --mode plan| -i');
});

test('agy runs on the owner\'s own login only in a private session that was handed one, and otherwise on the team\'s key', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-agy-choose-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const authFile = path.join(tmp, 'agent-auth');
  const chosen = (env, login) => {
    fs.rmSync(authFile, { force: true });
    if (login !== undefined) fs.writeFileSync(authFile, login);
    // configureAntigravity and the file that writes its run settings are stood in for: they are the setup file's tests'.
    return execFileSync('bash', ['-c', ['set -euo pipefail', `OWN_AGENT_AUTH_FILE=${authFile}`, 'configureAntigravity() { echo "configure $1"; }', 'writeAntigravityRunSettings() { echo "settings $1"; }',
      fn('configureAntigravityPane'), 'configureAntigravityPane; echo "auth=$WOODSHED_AGY_AUTH"'].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, ...env }) });
  };
  assert.equal(chosen({ SESSION_KIND: 'private' }, '{"token":"x"}'), 'configure own\nsettings own\nauth=own\n');
  assert.equal(chosen({ SESSION_KIND: 'private' }), 'configure key\nsettings key\nauth=key\n', 'none saved: the team\'s key');
  assert.equal(chosen({ SESSION_KIND: 'private' }, ''), 'configure key\nsettings key\nauth=key\n', 'an empty file is none');
  assert.equal(chosen({ SESSION_KIND: 'shared' }, '{"token":"x"}'), 'configure key\nsettings key\nauth=key\n', 'a login is a private session\'s alone');
  assert.match(ENTRYPOINT, /^ {4}antigravity\) configureAntigravityPane ;;$/m);
  assert.match(ENTRYPOINT, /^ {4}antigravity\) antigravityFlags > \/tmp\/woodshed-antigravity-flags ;;$/m);
});

test('an Antigravity CLI session without a sign-in is not refused: its sign-in is the owner\'s to give, the team\'s key stands in', () => {
  const settings = fn('fetchOwnerSettings');
  const branch = /\n {4}antigravity\)([\s\S]*?)\n {6};;/.exec(settings)?.[1];
  assert.ok(branch, 'its own case');
  assert.doesNotMatch(branch, /\bdie\b/);
  assert.match(branch, /if \[ -n "\$token" \]; then/);
  assert.match(branch, /\(umask 077 && printf '%s' "\$token" > "\$OWN_AGENT_AUTH_FILE"\)/);
  assert.doesNotMatch(settings.split('grok | opencode)')[1].split(';;')[0], /antigravity/, 'grok and opencode still need theirs');
});

test('an Antigravity CLI on its owner\'s login runs none of the branch\'s installs by itself, and on the team\'s key runs them', (t) => {
  const repo = depsRepo(t);
  fs.writeFileSync(path.join(repo.repoDir, 'api/deps.lock'), 'v2');
  const own = refreshDeps(repo, { AGENT: 'antigravity', WOODSHED_AGY_AUTH: 'own' });
  assert.equal(own.runs, 0);
  assert.match(own.status, /^skipped: this Antigravity CLI session runs none of the branch's installs by itself/);
  const team = depsRepo(t);
  fs.writeFileSync(path.join(team.repoDir, 'api/deps.lock'), 'v2');
  const key = refreshDeps(team, { AGENT: 'antigravity', WOODSHED_AGY_AUTH: 'key' });
  assert.deepEqual([key.status, key.runs], ['ready\n', 1]);
});

test('the agents beside an Antigravity CLI skip branch startup configuration only where it holds the owner\'s own login', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-agy-extra-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mcp = path.join(tmp, 'mcp.json');
  fs.writeFileSync(mcp, '{}');
  const authFile = path.join(tmp, 'agent-auth');
  const claudeBeside = (login) => {
    fs.rmSync(authFile, { force: true });
    if (login) fs.writeFileSync(authFile, login);
    const script = ['set -euo pipefail', 'tainted() { return 1; }', `OWN_AGENT_AUTH_FILE=${authFile}`, fn('claudeFlags'), fn('extraClaudeFlags'), 'extraClaudeFlags'].join('\n');
    return execFileSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, SESSION_DIR, AGENT: 'antigravity', MCP_CONFIG: mcp } });
  };
  assert.match(claudeBeside('{"token":"x"}'), /--setting-sources user --strict-mcp-config --disable-slash-commands/);
  assert.doesNotMatch(claudeBeside('{"token":"x"}'), / --mcp-config/);
  assert.doesNotMatch(claudeBeside(''), /--setting-sources|--strict-mcp-config/);
  assert.match(claudeBeside(''), /--mcp-config/);
  // A Codex beside it likewise leaves the branch\'s configuration untrusted where there is a login to read.
  assert.match(fn('configureCodex'), /antigravity\) \[ ! -s "\$OWN_AGENT_AUTH_FILE" \] \|\| trust=untrust ;;/);
});

// The prompts a team (or a private session's owner) replaced: fetchPrompts writes each to the prompts folder for
// promptText and shared/prompts.mjs's readPrompt, and a start never runs on the built-in text when the console failed.
function promptsStart(t, { answer, built = 'built-in rules' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-prompts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'prompt.md'), built);
  const result = spawnSync('bash', ['-c', [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    `consoleCall() { printf '%s' '${answer.body.replaceAll("'", "'\\''")}' > "$2"; printf '%s' '${answer.status}'; }`,
    `SESSION_DIR=${dir}`, `PROMPTS_DIR=${dir}/prompts`, `export WOODSHED_PROMPTS_DIR=$PROMPTS_DIR`,
    fn('fetchPrompts'), fn('promptText'), 'fetchPrompts', 'echo "rules=$(promptText session-rules prompt.md)"',
    `ls ${dir}/prompts 2>/dev/null | tr "\\n" " " || true`,
  ].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, WOODSHED_CONSOLE_URL: 'http://console:7691' }) });
  return { ...result, dir };
}

test('fetchPrompts writes the replaced prompts, which promptText reads before the built-in file', (t) => {
  const answer = { status: 200, body: JSON.stringify({ prompts: { 'session-rules': 'Team rules for {{BRANCH}}\n\nSecond paragraph.', 'ask-rules': 'Ask rules' }, sources: { 'session-rules': 'personal', 'ask-rules': 'team' } }) };
  const run = promptsStart(t, { answer });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Prompts fetched \(replaced: session-rules: personal, ask-rules: team\)/);
  assert.match(run.stdout, /rules=Team rules for \{\{BRANCH\}\}\n\nSecond paragraph\./);
  assert.doesNotMatch(run.stdout, /built-in rules/);
  assert.equal(fs.readFileSync(path.join(run.dir, 'prompts', 'ask-rules.txt'), 'utf8'), 'Ask rules');
  assert.equal(fs.statSync(path.join(run.dir, 'prompts')).mode & 0o777, 0o700);
});

test('fetchPrompts with nothing replaced, or a console from before the route, leaves the built-in text', (t) => {
  const none = promptsStart(t, { answer: { status: 200, body: '{"prompts":{},"sources":{}}' } });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.match(none.stdout, /Prompts fetched \(replaced: none\)/);
  assert.match(none.stdout, /rules=built-in rules/);
  const old = promptsStart(t, { answer: { status: 404, body: '{"error":"not found"}' } });
  assert.equal(old.status, 0, old.stdout + old.stderr);
  assert.match(old.stdout, /Prompts not offered by the console, every prompt is the built-in/);
  assert.match(old.stdout, /rules=built-in rules/);
});

test('fetchPrompts stops the start when the console fails, and refuses a name that is no prompt\'s id', (t) => {
  const down = promptsStart(t, { answer: { status: 503, body: '{"error":"try again"}' } });
  assert.notEqual(down.status, 0);
  assert.match(down.stdout, /ERROR: could not get the prompts from the console \(status 503\): try again/);
  const evil = promptsStart(t, { answer: { status: 200, body: JSON.stringify({ prompts: { '../../etc/x': 'x' }, sources: {} }) } });
  assert.notEqual(evil.status, 0);
  assert.match(evil.stdout, /ERROR: the console named a prompt that is no prompt's id/);
});

test('a coding session\'s rules are the replaced text with its placeholders filled in, then the project\'s rules, and not the built-in', () => {
  const { rules } = writePrompt({ attachments: false, rulesOverride: 'TEAM RULES: branch {{BRANCH}} off {{DEFAULT_BRANCH}} for {{STARTED_BY}}.\n' });
  assert.match(rules, /^TEAM RULES: branch woodshed\/x off main for octocat\./);
  assert.match(rules, /Run `make check` before every push\./, 'the repo\'s own rules still follow');
  assert.doesNotMatch(rules, /You are running in a Woodshed session/);
  assert.doesNotMatch(rules, /\{\{[A-Z_]+\}\}/, 'nothing is left unfilled');
});

test('a Slack question\'s system prompt is the replaced text with its placeholders filled in, and the built-in without one', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-ask-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo], { env: isolatedEnv({ PATH: process.env.PATH }) });
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git'], { env: isolatedEnv({ PATH: process.env.PATH }) });
  const run = (override) => {
    const prompts = path.join(dir, 'prompts');
    fs.rmSync(prompts, { recursive: true, force: true });
    fs.mkdirSync(prompts);
    if (override !== null) fs.writeFileSync(path.join(prompts, 'ask-rules.txt'), override);
    fs.rmSync(path.join(dir, 'woodshed-rules.md'), { force: true });
    execFileSync('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }', 'resumable() { return 0; }',
      `PROMPTS_DIR=${prompts}`, fn('promptText'), fn('writeAskPrompt').replaceAll('/tmp/', `${dir}/`), 'writeAskPrompt',
    ].join('\n')], { encoding: 'utf8', env: isolatedEnv({ PATH: process.env.PATH, SESSION_DIR, REPO_DIR: repo, DEFAULT_BRANCH: 'main', PROMPT: 'q', ASKED_BY: 'sam' }) });
    return fs.readFileSync(path.join(dir, 'woodshed-rules.md'), 'utf8');
  };
  const replaced = run('TEAM ASK: {{REPO}} on {{DEFAULT_BRANCH}}, answer with {{ANSWER}}, issue with {{ISSUE}}, url {{REPO_URL}}.\n');
  assert.match(replaced, /^TEAM ASK: acme\/app on main, answer with .*\/answer\.sh, issue with .*\/issue\.sh, url https:\/\/github\.com\/acme\/app\.$/m);
  assert.doesNotMatch(replaced, /You are running in a Woodshed ask session/);
  assert.doesNotMatch(replaced, /\{\{[A-Z_]+\}\}/);
  assert.match(run(null), /You are running in a Woodshed ask session/, 'with nothing replaced it is the built-in');
});

test('claude opens on the settings with the production ask rule when the session has a production server, and on claudeHooks.json otherwise', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-ask-flags-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mcp = path.join(tmp, 'mcp.json');
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(mcp, '{}');
  const flags = (env) => execFileSync('bash', ['-c', ['set -euo pipefail', 'tainted() { return 1; }', fn('claudeFlags'), 'claudeFlags'].join('\n')],
    { encoding: 'utf8', env: { PATH: process.env.PATH, SESSION_DIR, MCP_CONFIG: mcp, CLAUDE_SETTINGS: settings, ...env } });
  assert.match(flags({}), /--settings \S*claudeHooks\.json/, 'no production server, so no settings file');
  fs.writeFileSync(settings, '{}');
  assert.ok(flags({}).includes(`--settings ${settings}`));
  assert.doesNotMatch(flags({}), /claudeHooks\.json/);
  assert.match(flags({ MCP_CONFIG: '' }), /claudeHooks\.json/, 'agents that get no MCP servers keep the plain settings');
});

test('a session offered a production MCP server is told it exists, that it is the only way to production, and to ask for /mcp', () => {
  const prod = [{ name: 'woodshed-prod-mcp', production: true }, { name: 'docs', production: false }];
  const { rules } = writePrompt({ attachments: false, mcp: prod });
  assert.match(rules, /production MCP server: `woodshed-prod-mcp`\. It is on in `\/mcp`, with its tools listed/);
  assert.doesNotMatch(rules, /`docs`/, 'an ordinary server is not named');
  assert.match(rules, /Production data is reached only through it/);
  assert.match(rules, /repo's own MCP servers .* local or development data only/s);
  assert.match(rules, /Never ask for or use cloud or production database credentials/);
  assert.match(rules, /approving locks the session down\s+for good: no internet and no other MCP servers/);
  assert.doesNotMatch(rules, /\{\{/);
  const two = writePrompt({ attachments: false, mcp: [...prod, { name: 'other-prod', production: true }] }).rules;
  assert.match(two, /: `woodshed-prod-mcp` and `other-prod`\./);
});

test('a session with no production server, a tainted one, or an agent other than claude gets no production note', () => {
  const prod = [{ name: 'woodshed-prod-mcp', production: true }];
  for (const args of [{}, { mcp: [{ name: 'docs', production: false }] }, { mcp: prod, tainted: true }, { mcp: prod, agent: 'codex' }]) {
    assert.doesNotMatch(writePrompt({ attachments: false, ...args }).rules, /## Production data/, JSON.stringify(args));
  }
});
