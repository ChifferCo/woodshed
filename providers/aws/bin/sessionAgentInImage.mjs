#!/usr/bin/env node
// agentsInImage.mjs's copy for a helper the session's own agent starts (session/prompt.md's plan reviewers): a private
// claude session's whole start runs in the real session image with the environment ECS would give it (the fleet builds
// its env, start token and all, the ECS launcher's allowlist filters it, the task definition's variables are added), and
// the console's real session API answers it from here, with the real routes behind it: sessionStarts.mjs's `/agents` for
// the start token, server.mjs's agentAction (`bySession`), and the Gemini proxy (console/geminiProxy.mjs) with a made-up
// team key in front of a recording stand-in for Google. The owner has a Google login saved (a made-up one), which a helper
// the session asked for must never be sent.
//
// Once claude is up, the session's user runs, inside the container, as the plan rule tells claude to:
//
//   woodshed-session agent new --agent antigravity "<prompt>" --wait
//
// and it checks that the helper started as Antigravity (not claude), on the team key (Google's stand-in saw only calls
// with it and no Authorization header), with no login of the owner's in statusd's start or anywhere in the session, that
// its answer came back to the command, and that `--agent grok` is refused. Prints PASSED or FAILED with the container's
// log.
//
//   node woodshed/providers/aws/bin/sessionAgentInImage.mjs <image>
//
// The checkout's session/ and shared/ are copied over the image's, to try a change before the image is built. Needs
// Docker. The container is handed no GitHub credential of yours (as agentsInImage.mjs). IN_IMAGE_CONSOLE_HOST is the
// address the container reaches this computer at (default host.docker.internal).

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { createSessionStarts } from '../../../console/sessionStarts.mjs';
import { createHandler } from '../../../console/server.mjs';
import { createGeminiProxy } from '../../../console/geminiProxy.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const [IMAGE] = process.argv.slice(2);
if (!IMAGE) {
  console.error('usage: sessionAgentInImage.mjs <image>');
  process.exit(2);
}
const PORT = 7699;
const CONTAINER = 'woodshed-session-agent-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const WOODSHED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TEAM_KEY_VALUE = 'AIza-sessionAgentInImage-not-a-real-team-key';
const GEMINI_ANSWER = 'Hello from the sessionAgentInImage stand-in for Gemini.';
// The owner's saved Google login: made up, and never to reach the session.
const OWNER_LOGIN_MARK = 'ya29.sessionAgentInImage-owner-login-never-sent';
const OWNER_LOGIN = JSON.stringify({ token: { access_token: OWNER_LOGIN_MARK, refresh_token: '1//sessionAgentInImage-refresh' } });

const googleSeen = [];
function standInGoogle() {
  const stand = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      googleSeen.push({ path: req.url.split('?')[0], teamKey: req.headers['x-goog-api-key'] === TEAM_KEY_VALUE, hasAuthorization: Boolean(req.headers.authorization) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: GEMINI_ANSWER }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6, totalTokenCount: 11 } })}\r\n\r\n`);
    });
  });
  return new Promise((resolve) => stand.listen(0, '127.0.0.1', () => resolve(stand)));
}
const google = await standInGoogle();

const config = {
  repo: envValue(process.env, 'REPO') || 'example-org/example-repo', label: 'woodshed', publicUrl: 'https://woodshed.example', maxRunning: 5,
  host: '127.0.0.1', extraHosts: [], launcher: { kind: 'fake' }, localLogin: 'in-image',
  limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
  sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
};

async function privateEnv() {
  const started = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop() {},
  };
  const fleet = createFleet({ config, store: { state: { sessions: [], github: null }, save() {} }, launcher, github: {}, statusd: async () => ({}) });
  const session = await fleet.createSession({
    kind: 'task', number: null, title: 'sessionAgentInImage', startedBy: 'in-image', trigger: 'my-woodshed', owner: 'in-image',
    prompt: 'Say hello, then stop.', options: { agent: 'claude', model: '', effort: '', permissionMode: 'auto' },
  });
  return { fleet, session, overrides: sessionOverrides(started[0]) };
}

// statusd's /agents start bodies, as the console sent them: whether the owner's login was in one.
const statusdStarts = [];
function serve(fleet) {
  const userSettings = {
    claudeToken: async () => 'in-image-dummy-token',
    codexAuth: async () => null,
    agentAuth: async (who, id) => (who === 'in-image' && id === 'antigravity' ? OWNER_LOGIN : null),
    ownFiles: async () => ({}),
    gitIdentity: () => ({ name: null, email: null }),
    terminal: () => 'tmux',
    limitsFor: () => ({}),
  };
  // The page's own handler, for its agentAction: what the start token's /agents goes through on a real console.
  const page = createHandler({ config, fleet, userSettings, geminiTeamKey: async () => TEAM_KEY_VALUE });
  const sessionStarts = createSessionStarts({
    fleet, config, startMine: async () => ({ status: 409, body: { error: 'not in this check' } }),
    agentAction: (req, res, route, login, opts) => {
      if (opts?.body?.agent) statusdStarts.push({ agent: opts.body.agent, bySession: opts.bySession === true });
      return page.agentAction(req, res, route, login, opts);
    },
    allowed: async () => true, canWrite: async () => true,
  });
  const handle = createSessionApi({
    fleet,
    gemini: createGeminiProxy({ teamKey: TEAM_KEY_VALUE, upstream: `http://127.0.0.1:${google.address().port}` }),
    tokens: { token: async () => ({ token: 'in-image-no-github-token', expiresAt: Date.now() + 3_600_000 }) },
    userSettings, sessionStarts,
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

// statusd's own record of what the console sent it, read back from the start body by a stand-in in front of it: the
// session's statusd is reached through this, so the body can be checked for the owner's login on its way in.
const bodiesToStatusd = [];
function statusdTap(statusHostPort) {
  const tap = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'POST' && req.url.split('?')[0] === '/agents') bodiesToStatusd.push(body.toString('utf8'));
      const up = http.request({ host: '127.0.0.1', port: statusHostPort, method: req.method, path: req.url, headers: req.headers }, (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      up.on('error', () => { res.writeHead(502); res.end(); });
      up.end(body);
    });
  });
  return new Promise((resolve) => tap.listen(0, '127.0.0.1', () => resolve(tap)));
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const logOf = () => execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const { fleet, session, overrides } = await privateEnv();
console.log('sessionAgentInImage: passed to the task', overrides.map((o) => o.name).join(' '));
const server = await serve(fleet);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-agent-in-image-'));
const envFile = path.join(dir, 'task.env');
const taskEnv = { ...taskDefinitionEnv({ port: PORT }), WOODSHED_CONSOLE_URL: `http://${HOST}:${PORT}` };
const lines = [...Object.entries(taskEnv).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)];
fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
let printed = 0;
const printNew = () => {
  const log = logOf();
  process.stdout.write(log.slice(printed));
  printed = log.length;
  return log;
};
let tap = null;
try {
  docker('rm', '-f', CONTAINER);
  // --init: ECS's init as PID 1. statusd's port is published on loopback alone, for the console's calls to it.
  docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '-p', '127.0.0.1::7682', '--env-file', envFile, IMAGE, 'session');
  fs.rmSync(dir, { recursive: true });
  docker('cp', `${path.join(WOODSHED, 'session')}/.`, `${CONTAINER}:/opt/woodshed/session/`);
  docker('cp', `${path.join(WOODSHED, 'shared')}/.`, `${CONTAINER}:/opt/woodshed/shared/`);
  docker('start', CONTAINER);
  console.log(`--- container log (session ${session.id})`);
  const until = Date.now() + START_WAIT_MS;
  let log = '';
  while (Date.now() < until && !/Claude started|ERROR/.test(log)) {
    if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    log = printNew();
  }
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  log = printNew();
  // What the fleet learns once the session runs: its address. The console reaches statusd through the tap.
  const statusHostPort = Number(docker('port', CONTAINER, '7682/tcp').trim().split('\n')[0].split(':').at(-1));
  tap = await statusdTap(statusHostPort);
  Object.assign(session, { status: 'running', endpoint: { host: '127.0.0.1', termPort: 1, statusPort: tap.address().port } });

  const user = docker('exec', CONTAINER, 'stat', '-c', '%U', '/tmp/woodshed-start-token').trim();
  const asSession = async (...args) => {
    try {
      const r = await promisify(execFile)('docker', ['exec', '-u', user, CONTAINER, '/opt/woodshed/session/bin/woodshed-session', ...args], { encoding: 'utf8', timeout: 5 * 60_000 });
      return { code: 0, out: `${r.stdout}${r.stderr}`.trim() };
    } catch (err) {
      return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}`.trim() };
    }
  };
  const grok = await asSession('agent', 'new', '--agent', 'grok', 'Say hello, then stop.');
  console.log(`--- woodshed-session agent new --agent grok (exit ${grok.code})\n${grok.out}`);
  const agy = await asSession('agent', 'new', '--agent', 'antigravity', 'Say hello, then stop.', '--wait');
  console.log(`--- woodshed-session agent new --agent antigravity --wait (exit ${agy.code})\n${agy.out}`);
  const listed = await asSession('agent', 'list');
  console.log(`--- woodshed-session agent list\n${listed.out}`);
  const tmux = docker('exec', CONTAINER, 'tmux', 'ls');
  console.log(`--- tmux sessions\n${tmux}`);
  // The owner's login anywhere the session can read: its files and its processes' environments.
  const leaked = docker('exec', CONTAINER, 'sh', '-c', `grep -rlsF '${OWNER_LOGIN_MARK}' /tmp /home /work /root 2>/dev/null; for e in /proc/[0-9]*/environ; do grep -qsF '${OWNER_LOGIN_MARK}' "$e" && echo "$e"; done; true`).trim();
  log = printNew();
  console.log(`--- console's starts through agentAction: ${JSON.stringify(statusdStarts)}`);
  console.log(`--- start bodies sent to statusd: ${bodiesToStatusd.length}, with the owner's login: ${bodiesToStatusd.filter((b) => b.includes(OWNER_LOGIN_MARK)).length}`);
  console.log(`--- the stand-in for Google saw ${googleSeen.length} call(s): ${googleSeen.map((c) => `${c.path} (team key: ${c.teamKey}, authorization header: ${c.hasAuthorization})`).join(', ') || 'none'}`);
  console.log(`--- the owner's login in the session: ${leaked || 'nowhere'}`);
  const checks = {
    grokRefused: grok.code !== 0 && /cannot start Grok/.test(grok.out),
    startedAsAntigravity: /Started agent-\d+: antigravity/.test(agy.out) && agy.code === 0,
    answered: agy.out.includes(GEMINI_ANSWER),
    bySession: statusdStarts.length === 1 && statusdStarts[0].agent === 'antigravity' && statusdStarts[0].bySession,
    teamKeyOnly: googleSeen.length > 0 && googleSeen.every((c) => c.teamKey && !c.hasAuthorization),
    noLoginSent: bodiesToStatusd.length === 1 && !bodiesToStatusd[0].includes(OWNER_LOGIN_MARK) && !leaked,
  };
  console.log(`--- checks ${JSON.stringify(checks)}`);
  const passed = ['grokRefused', 'startedAsAntigravity', 'answered', 'bySession', 'teamKeyOnly', 'noLoginSent'].every((k) => checks[k]);
  console.log(passed ? '--- PASSED: the session\'s own agent started an Antigravity helper through the console\'s start-token route, on the team key with no login of the owner\'s, its answer came back, and Grok was refused'
    : '--- FAILED: see above');
  process.exitCode = passed ? 0 : 1;
  console.log(`docker rm -f ${CONTAINER} when done`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
  google.close();
  tap?.close();
}
