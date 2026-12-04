#!/usr/bin/env node
// envSourcesInImage.mjs's copy for a shared session started from the console by the person signed in, which runs on
// that person's own Claude plan (console/fleet.mjs, planFor; startManual's `signedIn`): the console's real fleet starts
// it, its real session API answers the container from here, and the session's whole start runs in the real session
// image, with this checkout's session/ and shared/ copied over the image's. There is no team key, so a start the console
// put on the team key would not have started at all. Prints the console's lines and the container's log as the start
// goes, and passes when the session says it runs on its starter's plan, through the console:
//
//   node woodshed/providers/aws/bin/sharedPlanInImage.mjs <image>
//
// Needs Docker. The session clones REPO (owner/name, default octocat/Hello-World), a public repo, with no GitHub login
// of yours. The saved Claude token is made up, so claude opens and its first call fails: the plan is decided before it.
// IN_IMAGE_CONSOLE_HOST is the address the container reaches this computer at (default host.docker.internal),
// IN_IMAGE_NETWORK the Docker network to put it on, and IN_IMAGE_CONTAINER the container's name. The container is
// removed with a kill, so statusd's stop never pushes.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const [IMAGE] = process.argv.slice(2);
if (!IMAGE) {
  console.error('usage: sharedPlanInImage.mjs <image>');
  process.exit(2);
}
const PORT = 7698;
const CONTAINER = process.env.IN_IMAGE_CONTAINER || 'woodshed-shared-plan-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const NETWORK = process.env.IN_IMAGE_NETWORK || null;
const WOODSHED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REPO = envValue(process.env, 'REPO') || 'octocat/Hello-World';
const STARTER = 'in-image';
// Made up: never a real token. The proxy would add it to claude's calls; Anthropic refuses it.
const TOKEN = 'sk-ant-oat01-in-image-made-up';
// The starter saved a token and left the switch for shared sessions on (userSettings.mjs).
const userSettings = {
  usesOwnTokenForShared: (login) => login === STARTER,
  claudeToken: async (login) => (login === STARTER ? TOKEN : null),
  refresh: async () => {},
  codexAuth: async () => null,
  ownFiles: async () => ({}),
  gitIdentity: () => ({ name: null, email: null }),
  terminal: () => 'tmux',
};

async function consoleStart() {
  const started = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop() {},
  };
  // As in AWS: no GH_TOKEN and no Anthropic key for sessions, and here no team key on the console either.
  const config = {
    repo: REPO, label: 'woodshed', publicUrl: 'https://woodshed.example', maxRunning: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
  };
  const store = { state: { sessions: [], github: null }, save() {} };
  const github = {
    async issue(number) { return { number, title: 'sharedPlanInImage', pull_request: null }; },
    async comment() { return null; },
    async reactToIssue() {},
  };
  const fleet = createFleet({ config, store, launcher, github, userSettings, statusd: async () => ({}), teamKey: async () => null });
  const session = await fleet.startManual({ number: 1, startedBy: STARTER, prompt: 'Say hello, then stop.', signedIn: true });
  console.log('sharedPlanInImage: the console started it', { id: session.id, status: session.status, plan: session.plan, signedIn: session.signedIn });
  if (session.status === 'failed') throw new Error(`the console did not start it: ${session.error}`);
  return { fleet, session, overrides: sessionOverrides(started[0]) };
}

function serve(fleet) {
  const handle = createSessionApi({
    fleet, userSettings,
    tokens: { token: async () => ({ token: process.env.IN_IMAGE_GH_TOKEN || 'in-image-no-github-token', expiresAt: Date.now() + 3_600_000 }) },
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const logOf = () => execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const { fleet, overrides } = await consoleStart();
const server = await serve(fleet);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-plan-in-image-'));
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
  docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', ...(NETWORK ? ['--network', NETWORK] : []), '--env-file', envFile, IMAGE, 'session');
  // This checkout's start over the image's, so a change is tried before the image is built.
  docker('cp', `${path.join(WOODSHED, 'session')}/.`, `${CONTAINER}:/opt/woodshed/session/`);
  docker('cp', `${path.join(WOODSHED, 'shared')}/.`, `${CONTAINER}:/opt/woodshed/shared/`);
  docker('start', CONTAINER);
  console.log(`--- container log (session ${overrides.find((o) => o.name === 'SESSION_ID')?.value})`);
  const until = Date.now() + START_WAIT_MS;
  let log = '';
  while (Date.now() < until && !/Claude started|ERROR/.test(log)) {
    if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    log = printNew();
  }
  log = printNew();
  const ok = /Claude started/.test(log) && log.includes(`Runs on the starter's Claude plan (plan: ${STARTER})`)
    && /claude runs on a Claude plan, through the console/.test(log) && !log.includes(TOKEN);
  console.log(ok ? `--- PASSED: the session started on @${STARTER}'s own Claude plan, through the console, with no team key and the token never in its log`
    : '--- FAILED: the session did not say it runs on its starter\'s plan (the log above says why)');
  process.exitCode = ok ? 0 : 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  try { docker('rm', '-f', CONTAINER); } catch { /* already gone */ }
  server.close();
}
