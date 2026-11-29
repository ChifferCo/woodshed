#!/usr/bin/env node
// reviewInImage.mjs's copy for a review whose only reviewer is Antigravity CLI, on the team's Gemini key. The whole entrypoint
// runs in the real session image with the environment ECS would give it (the fleet builds the review's env, the ECS
// launcher's allowlist filters it, the task definition's variables are added), and the console's real session API, with its
// real Gemini proxy (geminiProxy.mjs) holding a made-up team key, answers it from here. The proxy sends each call to a
// recording stand-in for Google on this computer, never to Google, which has agy write the review's files with write_file.
// The review's report is kept here, never sent to GitHub. Passes when the review started in review mode, every call
// reached the proxy with the session's token alone, Google saw only the team key and no Authorization header, agy took a model
// turn and wrote its verdict, the report names antigravity, and no key is anywhere in the session:
//
//   node woodshed/providers/aws/bin/antigravityReviewInImage.mjs <image> [pull request number]
//
// Needs Docker, and `gh` on this computer to read the pull request's branch and commit. As reviewInImage.mjs, the container is
// handed no GitHub credential: a stand-in `gh` checks the pull request out from the public repo's pull ref by git alone
// (IN_IMAGE_GH_TOKEN, REPO and IN_IMAGE_CONSOLE_HOST are as there). This checkout's session/ and shared/ replace the image's,
// for a change no image has yet.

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
const CONTAINER = 'woodshed-antigravity-review-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const REPO = envValue(process.env, 'REPO') || 'ChifferCo/woodshed';
const AUTHOR = 'in-image';
const TEAM_KEY = 'AIzaMadeUpReviewInImageNotARealKey0123456';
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
      googleCalls.push({ url: req.url.split('?')[0], teamKey: req.headers['x-goog-api-key'] === TEAM_KEY, authorization: Boolean(req.headers.authorization) });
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
    review: { base: pull.baseRefName, sha: pull.headRefOid, heading: '## Claude review', author: null, check: null, commentId: null, agents: ['antigravity'] },
  });
  return { fleet, overrides: sessionOverrides(started[0]) };
}

const proxyCalls = [];
const reports = [];
function serve(fleet, googleUrl) {
  const userSettings = {
    claudeToken: async () => null, ownFiles: async () => ({}), gitIdentity: () => ({ name: null, email: null }), terminal: () => 'tmux',
  };
  const gemini = createGeminiProxy({ teamKey: TEAM_KEY, upstream: googleUrl });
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
  const env = docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', 'tmux show-environment -t claude; cat /proc/1/environ | tr "\\0" "\\n"');
  const leaked = env.includes(TEAM_KEY) || docker('exec', '-u', 'node', CONTAINER, 'bash', '-c', `grep -rlF '${TEAM_KEY}' /home/node /tmp /work 2>/dev/null || true`).trim() !== '';
  const report = reports[0] ? JSON.parse(reports[0]) : null;
  console.log('--- calls the console\'s proxy got', JSON.stringify(proxyCalls));
  console.log('--- calls the stand-in for Google got (whether they carried the team key, and an Authorization header)', JSON.stringify(googleCalls));
  console.log('--- the report', JSON.stringify({ conclusion: report?.conclusion, agents: report?.agents, summary: report?.summary }));
  const turns = googleCalls.filter((c) => c.url.endsWith(':streamGenerateContent'));
  const checks = {
    'the review started in review mode': /Review of pull request/.test(logOf() + pane),
    'antigravity started in review mode': /Antigravity CLI reviews on the team's Gemini key/.test(pane),
    'every call reached the console\'s proxy with the session\'s token alone': proxyCalls.length > 0 && proxyCalls.every((c) => c.sessionToken),
    'Google saw only the team key and no Authorization header': googleCalls.length > 0 && googleCalls.every((c) => c.teamKey && !c.authorization),
    'agy took a model turn, and a second after its tool calls': turns.length >= 2,
    'the report names antigravity alone, with its verdict': report?.agents?.length === 1 && report.agents[0] === 'antigravity' && report.conclusion === 'APPROVE',
    'the team key is nowhere in the session': !leaked,
    'the review reported': reports.length === 1,
  };
  for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? '--- PASSED: Antigravity CLI reviews on the team key, which only the console\'s proxy holds' : '--- FAILED (the log and pane above say why)');
  process.exitCode = ok ? 0 : 1;
  console.log(`docker rm -f ${CONTAINER} when done`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
  google.close();
}
