#!/usr/bin/env node
// agentsInImage.mjs's copy for a person's orchestrator (console/orchestrator.mjs): a private claude session marked
// `orchestrator` has its whole start run in the real session image with the environment ECS would give it (the fleet
// builds its env, the ECS launcher's allowlist filters it, the task definition's variables are added), and the console's
// real session API answers it from here with a stand-in owner: a dummy Claude token (claude opens and is never asked
// anything that needs it), no databases, no Claude home. Once claude is up it checks:
//   - the start wrote its rules (`Rules written`), and /tmp/woodshed-rules.md holds the orchestrator's own section
//     (session/orchestrator.md), which only a session given WOODSHED_ORCHESTRATOR=1 gets
//   - the stop's checkpoint, asked of statusd as the console's stop asks it (POST /checkpoint), pushes nothing:
//     statusd says so with `mode: 'orchestrator'`, and the session's branch is not on the remote
// and prints PASSED or FAILED with the container's log.
//
//   node woodshed/providers/aws/bin/orchestratorInImage.mjs <image>
//
// The checkout's session/ and shared/ are copied over the image's, to try a start change before the image is built.
// Needs Docker. The container runs the repo's code, so it is handed no GitHub credential of yours: its session API hands
// out a placeholder, git fetches a public repo without one, and a push would be refused for want of one. That refusal
// would show as a failed push in statusd's line, never as `pushes nothing`. REPO names the image's repo (owner/name);
// IN_IMAGE_CONSOLE_HOST the address the container reaches this computer at (default host.docker.internal: from a
// container beside it, its own address on their network); IN_IMAGE_CONTAINER the container's name.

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
import { envValue } from '../../../shared/envNames.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const [IMAGE] = process.argv.slice(2);
if (!IMAGE) {
  console.error('usage: orchestratorInImage.mjs <image>');
  process.exit(2);
}
const PORT = 7697;
const CONTAINER = process.env.IN_IMAGE_CONTAINER || 'woodshed-orchestrator-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const WOODSHED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REPO = envValue(process.env, 'REPO') || 'octocat/Hello-World';
const OWNER = 'in-image';
// The heading session/orchestrator.md opens with: what the rules file must hold.
const RULES_HEADING = '## This session is your person\'s orchestrator';

async function orchestratorEnv() {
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
  // As the schedule starts one (orchestrator.mjs, through New session's own start): a private task session, marked.
  const session = await fleet.createSession({
    kind: 'task', number: null, title: 'Orchestrator', startedBy: OWNER, trigger: 'my-woodshed', owner: OWNER, orchestrator: true,
    prompt: 'Say hello, then stop.', options: { agent: 'claude', model: '', effort: '', permissionMode: 'auto' },
  });
  return { fleet, session, overrides: sessionOverrides(started[0]) };
}

function serve(fleet) {
  const ghToken = process.env.IN_IMAGE_GH_TOKEN || 'in-image-no-github-token';
  const handle = createSessionApi({
    fleet,
    tokens: { token: async () => ({ token: ghToken, expiresAt: Date.now() + 3_600_000 }) },
    userSettings: {
      claudeToken: async () => 'in-image-dummy-token',
      codexAuth: async () => null,
      ownFiles: async () => ({}),
      gitIdentity: () => ({ name: null, email: null }),
      terminal: () => 'tmux',
    },
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const logOf = () => execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Run inside the container with its own environment: statusd's checkpoint, as the console's stop asks for it.
const CHECKPOINT = `
const res = await fetch('http://127.0.0.1:7682/checkpoint', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.SESSION_TOKEN, 'content-type': 'application/json' }, body: '{}' });
console.log(JSON.stringify({ status: res.status, body: await res.json() }));
`;

const { fleet, session, overrides } = await orchestratorEnv();
const passed = overrides.map((o) => o.name);
console.log('orchestratorInImage: passed to the task', passed.join(' '));
if (!passed.includes('WOODSHED_ORCHESTRATOR')) {
  console.log('--- FAILED: the ECS launcher\'s allowlist dropped WOODSHED_ORCHESTRATOR');
  process.exit(1);
}
const server = await serve(fleet);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-in-image-'));
const envFile = path.join(dir, 'task.env');
const taskEnv = { ...taskDefinitionEnv({ port: PORT }), WOODSHED_CONSOLE_URL: `http://${HOST}:${PORT}` };
if (!overrides.some((o) => o.name === 'PROJECT_REPO')) overrides.push({ name: 'PROJECT_REPO', value: REPO });
const lines = [...Object.entries(taskEnv).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)];
fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
let printed = 0;
const printNew = () => {
  const log = logOf();
  process.stdout.write(log.slice(printed));
  printed = log.length;
  return log;
};
try {
  try { docker('rm', '-f', CONTAINER); } catch { /* none to remove */ }
  // --init: ECS's init as PID 1 (ecs.tf, initProcessEnabled), which reaps what the start hands it.
  docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
  fs.rmSync(dir, { recursive: true });
  // The checkout's session and shared code over the image's: the start as this branch would ship it.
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
  // statusd listens once the start hands over to it.
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  log = printNew();
  const rules = docker('exec', CONTAINER, 'cat', '/tmp/woodshed-rules.md');
  const heading = rules.lastIndexOf(RULES_HEADING);
  console.log(`--- /tmp/woodshed-rules.md: ${rules.length} bytes, the orchestrator's section ${heading >= 0 ? `at byte ${heading}` : 'missing'}`);
  // The session's checkout: the image's own (its WORKDIR, where `docker exec` starts), or, in an image built with no
  // repo, the clone its start made and logged (entrypoint.sh, useProjectRepo).
  const cloned = /Project repo cloned \(dir: ([^,)]+)/.exec(log)?.[1] ?? null;
  const inRepo = cloned ? ['-w', cloned] : [];
  const branch = docker('exec', ...inRepo, CONTAINER, 'git', 'branch', '--show-current').trim();
  // Not execFileSync: the session API here answers the session while the checkpoint runs (its home save).
  const checkpoint = (await promisify(execFile)('docker', ['exec', CONTAINER, 'node', '--input-type=module', '-e', CHECKPOINT], { encoding: 'utf8' })).stdout.trim();
  console.log(`--- statusd's checkpoint\n${checkpoint}`);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  log = printNew();
  // The branch is the session's own, made at start: it is on the remote only if something pushed it.
  const remote = docker('exec', ...inRepo, CONTAINER, 'git', 'ls-remote', '--heads', 'origin', branch).trim();
  console.log(`--- the session's branch ${branch} on the remote: ${remote ? 'there' : 'not there'}`);
  const answer = JSON.parse(checkpoint.split('\n').at(-1));
  const ok = /Rules written/.test(log) && /Claude started/.test(log)
    && heading >= 0 && /statusd: a session that changes no branch pushes nothing \{ mode: 'orchestrator' \}/.test(log)
    && !/checkpoint pushed/.test(log) && answer.status === 200 && answer.body?.committed === false && branch.startsWith('woodshed/') && !remote;
  console.log(ok ? '--- PASSED: the orchestrator started with its own rules, and its stop pushed nothing'
    : '--- FAILED: see above');
  process.exitCode = ok ? 0 : 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  try { docker('rm', '-f', CONTAINER); } catch { /* already gone */ }
  server.close();
}
