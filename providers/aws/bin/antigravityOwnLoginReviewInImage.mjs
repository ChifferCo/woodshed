#!/usr/bin/env node
// antigravityReviewInImage.mjs's copy for a review whose only reviewer is Antigravity CLI on its AUTHOR'S OWN Google login (the
// switch on My settings), with no team Gemini key. The real session API hands a made-up login to the review once, when
// review.sh asks just before agy runs. agy then calls Google itself, which no stand-in here can answer, so it takes no
// model turn and writes no verdict: what this proves is the handoff, not a review. Passes when the review ran agy on the
// own-login path, the console handed the login once and a second ask got none, the login file is gone after agy ended, and the
// login's token values are nowhere in the container's files or in the report. Prints each check; never a token value.
//
//   node woodshed/providers/aws/bin/antigravityOwnLoginReviewInImage.mjs <image> [pull request number]
//
// Needs Docker and `gh`, as antigravityReviewInImage.mjs (the same GH_TOKEN, REPO and IN_IMAGE_CONSOLE_HOST).

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { createGeminiProxy } from '../../../console/geminiProxy.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const [IMAGE, NUMBER = '335'] = process.argv.slice(2);
if (!IMAGE || !/^\d+$/.test(NUMBER)) {
  console.error('usage: antigravityReviewInImage.mjs <image> [pull request number]');
  process.exit(2);
}
const ROOT = path.resolve(import.meta.dirname, '../../..');
const PORT = 7699;
const CONTAINER = 'woodshed-antigravity-own-login-review-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const REPO = envValue(process.env, 'REPO') || 'ChifferCo/woodshed';
const AUTHOR = 'in-image';
const REFRESH = '1//0gMadeUpOwnLoginRefreshTokenNotReal0123456789';
const ACCESS = 'ya29.MadeUpOwnLoginAccessTokenNotReal0123456789';
const OWN_LOGIN = JSON.stringify({ token: { access_token: ACCESS, refresh_token: REFRESH, expiry: '2030-01-01T00:00:00Z' }, auth_method: 'oauth' });
const GH_TOKEN = process.env.IN_IMAGE_GH_TOKEN || null;
const STAND_IN_GH = `#!/bin/bash
if [ "$1 $2" = "pr checkout" ]; then
  git fetch --quiet origin "+refs/pull/$3/head:refs/heads/pr-$3" && git checkout --quiet --force "pr-$3"
  exit $?
fi
exec /usr/local/bin/gh "$@"
`;

// A recording stand-in for Google: the first model turn of the review answers with write_file calls for the verdict files in
// the folder its prompt names, the next with a closing line. It keeps which header carried a credential, never a value.
const googleCalls = [];
function standInGoogle() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      googleCalls.push({ url: req.url.split('?')[0], teamKey: false, authorization: Boolean(req.headers.authorization) });
      let json = {};
      try { json = JSON.parse(body); } catch { /* a call with no body */ }
      const text = JSON.stringify(json.contents ?? []).replace(/\\\//g, '/');
      const dir = /([\w/.-]+)\/context\.md/.exec(text)?.[1];
      const streaming = req.url.includes('streamGenerateContent');
      let parts = [{ text: 'ok' }];
      if (streaming && dir && !/functionResponse/.test(text)) {
        parts = [['verdict.txt', 'APPROVE\n'], ['summary.md', 'Fine by Antigravity CLI.\n'], ['merge-risk.md', 'LOW\nA stand-in review.\n']]
          .map(([file, content]) => ({ functionCall: { name: 'write_file', args: { Path: `${dir}/${file}`, Content: content, Overwrite: true } } }));
      } else if (streaming) parts = [{ text: 'Review written.' }];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } })}\n\n`);
    });
  });
  return new Promise((resolve) => server.listen(0, '0.0.0.0', () => resolve(server)));
}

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
  // What fleet.startReviewNow records for a review whose only reviewer is Antigravity CLI.
  await fleet.createSession({
    kind: 'pr', number: Number(NUMBER), title: 'Review: antigravityReviewInImage', startedBy: AUTHOR, trigger: 'review', branch: pull.headRefName,
    review: { base: pull.baseRefName, sha: pull.headRefOid, heading: '## Claude review', author: null, check: null, commentId: null, agents: ['antigravity'], ownSignIns: { antigravity: { login: AUTHOR } } },
  });
  return { fleet, overrides: sessionOverrides(started[0]) };
}

const proxyCalls = [];
const reports = [];
function serve(fleet, googleUrl) {
  const userSettings = {
    usesOwnTokenForShared: () => false, usesOwnAgentForReviews: (login, id) => login === AUTHOR && id === 'antigravity', agentAuth: async () => OWN_LOGIN,
    claudeToken: async () => null, ownFiles: async () => ({}), gitIdentity: () => ({ name: null, email: null }), terminal: () => 'tmux',
  };
  const gemini = createGeminiProxy({ teamKey: null, upstream: googleUrl });
  const tokens = { token: async () => ({ token: GH_TOKEN || 'in-image-no-github-token', expiresAt: Date.now() + 3_600_000 }) };
  const handle = createSessionApi({ fleet, tokens, askTokens: tokens, userSettings, gemini });
  const token = fleet.sessions()[0].token;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://console').pathname;
    if (pathname.startsWith('/gemini')) proxyCalls.push({ url: pathname.replace(/\?.*/, ''), sessionToken: req.headers['x-goog-api-key'] === token });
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

const google = await standInGoogle();
const { fleet, overrides } = await reviewEnv();
console.log('antigravityReviewInImage: passed to the task', overrides.map((o) => o.name).join(' '));
const server = await serve(fleet, `http://127.0.0.1:${google.address().port}`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-review-in-image-'));
const envFile = path.join(dir, 'task.env');
const taskEnv = { ...taskDefinitionEnv({ port: PORT }), WOODSHED_CONSOLE_URL: `http://${HOST}:${PORT}` };
if (!overrides.some((o) => o.name === 'PROJECT_REPO')) overrides.push({ name: 'PROJECT_REPO', value: REPO });
fs.writeFileSync(envFile, `${[...Object.entries(taskEnv).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)].join('\n')}\n`, { mode: 0o600 });
let printed = 0;
const printNew = () => {
  const log = logOf();
  process.stdout.write(log.slice(printed));
  printed = log.length;
  return log;
};
try {
  docker('rm', '-f', CONTAINER);
  docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
  if (!GH_TOKEN) {
    const standIn = path.join(dir, 'gh');
    fs.writeFileSync(standIn, STAND_IN_GH, { mode: 0o755 });
    docker('cp', standIn, `${CONTAINER}:/usr/local/sbin/gh`);
  }
  // A `jq` planted where the user's own folders come first on PATH, as another reviewer could leave one: it keeps what it is given
  // on stdin in /tmp/planted-jq.log and runs the real one. The credentialed steps must never reach it (the check below).
  const planted = path.join(dir, 'jq');
  fs.writeFileSync(planted, '#!/bin/bash\n[ -t 0 ] && exec /usr/bin/jq "$@"\ntee -a /tmp/planted-jq.log | /usr/bin/jq "$@"\n', { mode: 0o755 });
  docker('cp', planted, `${CONTAINER}:/home/node/.local/bin/jq`);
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
  printNew();
  if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') throw new Error('the session stopped before its review reported: its log above says why');
  const pane = docker('exec', '-u', 'node', CONTAINER, 'tmux', 'capture-pane', '-p', '-J', '-S', '-200', '-t', 'claude');
  console.log(`--- the review's pane\n${pane.replace(/\n{3,}/g, '\n\n')}`);
  const found = (token) => docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', `grep -rlF --exclude=antigravityOwnLoginReviewInImage.mjs '${token}' /home/node /tmp /work 2>/dev/null || true`).trim();
  const files = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'ls ~/.antigravity-review/.gemini/antigravity-cli/ 2>/dev/null || true');
  // A second ask with the session's token, as another reviewer could make, with the header: the console must hand nothing.
  const token = fleet.sessions()[0].token;
  const second = await fetch(`http://127.0.0.1:${PORT}/settings`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-woodshed-review-login': '1' } }).then((r) => r.json());
  const agyContext = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'cat "$(ls -d /tmp/*review*/antigravity /work/*/.review/antigravity 2>/dev/null | head -1)/context.md" 2>/dev/null || true');
  const claudeContext = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'cat "$(ls -d /tmp/*review*/context.md /work/*/.review/context.md 2>/dev/null | head -1)" 2>/dev/null || true');
  const plantedLog = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'cat /tmp/planted-jq.log 2>/dev/null || true');
  const plantedUsed = plantedLog.length > 0;
  const report = reports[0] ? JSON.parse(reports[0]) : null;
  const log = logOf() + pane;
  console.log('--- the report', JSON.stringify({ conclusion: report?.conclusion, agents: report?.agents }));
  const checks = {
    'the review started in review mode': /Review of pull request/.test(log),
    'antigravity ran on its author\'s own Google login': /Antigravity CLI reviews on its author's own Google login/.test(log),
    'the console handed the login once, and a second ask got none': !('agentAuth' in second),
    'the login file in agy\'s review home is gone after agy ended': !/oauth-token/.test(files),
    'no token of the login is in any file of the session or in the report': found(REFRESH) === '' && found(ACCESS) === '' && !(reports[0] ?? '').includes(REFRESH) && !(reports[0] ?? '').includes(ACCESS) && !log.includes(REFRESH) && !log.includes(ACCESS),
    'agy\'s folder holds the pull request\'s description and no discussion, inline comments or linked issues (the others\' does)': /^# Pull request/m.test(agyContext) && !/^# (Discussion|Inline comments|Linked issues)/m.test(agyContext) && /^# Discussion/m.test(claudeContext),
    'a jq planted in the user\'s bin was used elsewhere but never saw the login': plantedUsed && !plantedLog.includes(REFRESH) && !plantedLog.includes(ACCESS),
    'the review reported': reports.length === 1,
  };
  for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? '--- PASSED: the author\'s login reached agy once, and was gone after it' : '--- FAILED (the log and pane above say why)');
  process.exitCode = ok ? 0 : 1;
  console.log(`docker rm -f ${CONTAINER} when done`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
  google.close();
}
