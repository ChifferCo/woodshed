#!/usr/bin/env node
// reviewInImage.mjs's copy for a review whose reviewer is Antigravity CLI on the pull request author's own Google login
// (console/antigravityLoginProxy.mjs): the whole entrypoint runs in the real session image with the environment ECS would
// give it (the fleet builds the review's env, the ECS launcher's allowlist filters it, the task definition's variables are
// added), and the console's real session API, with its real Antigravity login proxy, answers it from here. The proxy holds
// the login and sends agy's calls to Google, so this spends a little of that login's plan: it needs a real one, a personal
// Google account's `antigravity-oauth-token` (IN_IMAGE_AGY_LOGIN_FILE, default ~/.gemini/antigravity-cli/antigravity-oauth-token),
// and for a login whose access token has ended, agy's OAuth client secret in a file (IN_IMAGE_AGY_CLIENT_SECRET_FILE). Neither
// is ever printed, and neither is handed to the container: it holds the stand-in login and the session's token. The review's
// report is kept here, never sent to GitHub. Passes when the review started with agy on a login, every call reached the
// console's proxy with the session's token alone, agy wrote a verdict, and no part of the login is anywhere in the session:
//
//   node woodshed/providers/aws/bin/antigravityInImage.mjs <image> [pull request number]
//
// The checkout's session/ and shared/ are copied over the image's before it starts, for a change no image has yet. Needs
// Docker, and `gh` on this computer to read the pull request. The container is handed no GitHub credential of yours (as
// reviewInImage.mjs): a stand-in `gh` checks the pull request out by git from the public repo's pull ref.
//
// IN_IMAGE_CONSOLE_HOST is the address the container reaches this computer at (default host.docker.internal).

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { createAntigravityLoginProxy, CLIENT_SECRET_NAME } from '../../../console/antigravityLoginProxy.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const [IMAGE, NUMBER = '482'] = process.argv.slice(2);
if (!IMAGE || !/^\d+$/.test(NUMBER)) {
  console.error('usage: antigravityInImage.mjs <image> [pull request number]');
  process.exit(2);
}
const PORT = 7699;
const CONTAINER = 'woodshed-antigravity-in-image';
const START_WAIT_MS = 15 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const REPO = envValue(process.env, 'REPO') || 'ChifferCo/woodshed';
const AUTHOR = 'in-image';
const LOGIN_FILE = process.env.IN_IMAGE_AGY_LOGIN_FILE || path.join(os.homedir(), '.gemini/antigravity-cli/antigravity-oauth-token');
const SECRET_FILE = process.env.IN_IMAGE_AGY_CLIENT_SECRET_FILE || null;
if (!fs.existsSync(LOGIN_FILE)) {
  console.error(`no Antigravity login at ${LOGIN_FILE}: set IN_IMAGE_AGY_LOGIN_FILE`);
  process.exit(2);
}
const SAVED = fs.readFileSync(LOGIN_FILE, 'utf8');
const PARTS = (() => {
  const t = JSON.parse(SAVED).token ?? {};
  return [t.access_token, t.refresh_token].filter((v) => typeof v === 'string' && v.length > 8);
})();
const SECRET = SECRET_FILE ? fs.readFileSync(SECRET_FILE, 'utf8').trim() : null;
const GH_TOKEN = process.env.IN_IMAGE_GH_TOKEN || null;
const STAND_IN_GH = `#!/bin/bash
if [ "$1 $2" = "pr checkout" ]; then
  git fetch --quiet origin "+refs/pull/$3/head:refs/heads/pr-$3" && git checkout --quiet --force "pr-$3"
  exit $?
fi
exec /usr/local/bin/gh "$@"
`;

async function reviewEnv() {
  const started = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop() {},
  };
  const config = {
    repo: REPO, label: 'woodshed', publicUrl: 'https://woodshed.example', maxRunning: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
  };
  const fleet = createFleet({ config, store: { state: { sessions: [], github: null }, save() {} }, launcher, github: {}, statusd: async () => ({}) });
  const pull = JSON.parse(execFileSync('gh', ['pr', 'view', NUMBER, '-R', REPO, '--json', 'headRefName,headRefOid,baseRefName'], { encoding: 'utf8' }));
  // What fleet.startReviewNow records for a review whose author picked Antigravity CLI on their own Google login.
  await fleet.createSession({
    kind: 'pr', number: Number(NUMBER), title: 'Review: antigravityInImage', startedBy: AUTHOR, trigger: 'review', branch: pull.headRefName,
    review: {
      base: pull.baseRefName, sha: pull.headRefOid, heading: '## Claude review', author: null, check: null, commentId: null,
      agents: ['antigravity'], ownSignIns: { antigravity: { login: AUTHOR } },
    },
  });
  return { fleet, overrides: sessionOverrides(started[0]) };
}

const proxyCalls = [];
const reports = [];
function serve(fleet) {
  const ghToken = GH_TOKEN || 'in-image-no-github-token';
  const userSettings = {
    claudeToken: async () => null,
    ownFiles: async () => ({}),
    gitIdentity: () => ({ name: null, email: null }),
    terminal: () => 'tmux',
    usesOwnAgentForReviews: (login) => login === AUTHOR,
    agentAuth: async (login, id) => (login === AUTHOR && id === 'antigravity' ? SAVED : null),
  };
  const antigravityLogin = createAntigravityLoginProxy({ userSettings, secrets: { read: async (name) => (name === CLIENT_SECRET_NAME ? SECRET : null) } });
  const tokens = { token: async () => ({ token: ghToken, expiresAt: Date.now() + 3_600_000 }) };
  const handle = createSessionApi({ fleet, tokens, askTokens: tokens, userSettings, antigravityLogin });
  const token = fleet.sessions()[0].token;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://console').pathname;
    if (pathname.startsWith('/antigravity/')) proxyCalls.push({ path: pathname.slice(0, 90), sessionToken: req.headers.authorization === `Bearer ${token}` });
    // The verdict is kept here: the real route would submit it on GitHub.
    if (pathname === '/review-report') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { reports.push(body); res.writeHead(204).end(); });
      return;
    }
    handle(req, res);
  });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const logOf = () => execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const { fleet, overrides } = await reviewEnv();
console.log('antigravityInImage: passed to the task', overrides.map((o) => o.name).join(' '));
const server = await serve(fleet);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-in-image-'));
const envFile = path.join(dir, 'task.env');
const taskEnv = { ...taskDefinitionEnv({ port: PORT }), WOODSHED_CONSOLE_URL: `http://${HOST}:${PORT}` };
const passed = new Set(overrides.map((o) => o.name));
if (!passed.has('PROJECT_REPO')) overrides.push({ name: 'PROJECT_REPO', value: REPO });
const lines = [...Object.entries(taskEnv).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)];
fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
let printed = 0;
const printNew = () => {
  const log = logOf();
  process.stdout.write(log.slice(printed));
  printed = log.length;
  return log;
};
const ROOT = path.join(import.meta.dirname, '../../..');
try {
  docker('rm', '-f', CONTAINER);
  docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
  if (!GH_TOKEN) {
    const standIn = path.join(dir, 'gh');
    fs.writeFileSync(standIn, STAND_IN_GH, { mode: 0o755 });
    docker('cp', standIn, `${CONTAINER}:/usr/local/sbin/gh`);
  }
  // This checkout's session/ and shared/ in place of the image's, for a change no image has yet.
  docker('cp', `${ROOT}/session/.`, `${CONTAINER}:/opt/woodshed/session/`);
  docker('cp', `${ROOT}/shared/.`, `${CONTAINER}:/opt/woodshed/shared/`);
  fs.rmSync(dir, { recursive: true });
  docker('start', CONTAINER);
  console.log(`--- container log (review session ${overrides.find((o) => o.name === 'SESSION_ID')?.value} of #${NUMBER})`);
  const until = Date.now() + START_WAIT_MS;
  while (Date.now() < until && !reports.length) {
    if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    printNew();
  }
  const log = printNew();
  // review.sh's own lines (`say`) go to the review's pane, as the other in-image runs read them.
  const pane = docker('exec', '-u', 'node', CONTAINER, 'tmux', 'capture-pane', '-p', '-J', '-S', '-300', '-t', 'claude');
  console.log(`--- the review's pane\n${pane.replace(/\n{3,}/g, '\n\n')}`);
  if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') throw new Error('the session stopped before its review reported: its log above says why');
  // Where the login could be: the session's environment, and every file the review's user can read under its home and /tmp.
  const where = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'cat /proc/1/environ | tr "\\0" "\\n"; tmux show-environment -t claude 2>/dev/null; cat ~/.antigravity-review-own/.gemini/antigravity-cli/antigravity-oauth-token 2>/dev/null; grep -rIl . /tmp /home/node/.antigravity-review-own 2>/dev/null | head -0');
  const leaked = PARTS.some((v) => where.includes(v) || log.includes(v) || pane.includes(v));
  const verdict = reports[0] ? JSON.parse(reports[0]) : null;
  console.log('--- calls the console\'s proxy got', JSON.stringify(proxyCalls));
  console.log('--- the report', verdict ? JSON.stringify({ conclusion: verdict.conclusion, agents: verdict.agents }) : 'none');
  const checks = {
    'the review started in review mode': /Review of pull request/.test(log + pane),
    'the env the ECS launcher passed has REVIEW_ANTIGRAVITY_AUTH': passed.has('REVIEW_ANTIGRAVITY_AUTH'),
    'agy reviewed on its author\'s own Google login': /Antigravity CLI reviews on its author's own Google login/.test(pane),
    'every call reached the console\'s proxy with the session\'s token alone': proxyCalls.length > 0 && proxyCalls.every((c) => c.sessionToken),
    'agy\'s model turn reached the proxy': proxyCalls.some((c) => c.path.includes(':streamGenerateContent')),
    'agy ended without an error': /Antigravity CLI ended \(exit=0\)/.test(pane),
    'agy wrote a verdict': Boolean(verdict?.agents?.includes('antigravity')) && !/Antigravity CLI[^\n]*wrote no verdict/.test(pane),
    'no part of the login is anywhere in the session': !leaked,
    'the review reported': reports.length === 1,
  };
  for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? '--- PASSED: Antigravity CLI reviewed on the author\'s Google login, which only the console holds' : '--- FAILED (the log above says why)');
  process.exitCode = ok ? 0 : 1;
  console.log(`docker rm -f ${CONTAINER} when done`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
}
