#!/usr/bin/env node
// Runs a question from Slack in the real session image, with the environment ECS would give it: the fleet builds the
// session's env, the ECS launcher's allowlist (sessionOverrides) filters it, and the task definition's variables are
// added, with dummy values for its secrets. The console's real session API and Anthropic proxy answer the container,
// on the host. Prints the container's log and the answer it posted, then removes the container.
//
//   node woodshed/providers/aws/bin/askInImage.mjs <image> [question]
//
// Needs Docker, the image (the installation's ECR `<name_prefix>-session` repository, from Terraform's
// `ecr_repositories` output, with `:latest`, after `aws ecr get-login-password | docker login`; or a tag built
// locally), `gh auth token` for a GitHub token, and ANTHROPIC_API_KEY in the environment. Nothing
// reaches Slack. WOODSHED_INSTALL_SECRET_PAIRS, as the console's (`secret=VARIABLE` pairs, from its compose.yml), adds
// the installation's install secrets to the task definition's, with dummy values; without it there are none.
// WOODSHED_REPO names the repo (owner/name), which an image with no checkout clones at start; IN_IMAGE_CONTAINER the
// container's name (default woodshed-ask-in-image). IN_IMAGE_CONSOLE_HOST is the
// address the container reaches this computer at (default host.docker.internal; in a Woodshed session, whose Docker is
// the machine's, this container's own, `hostname -I`).
//
// IN_IMAGE_ASKER_TOKEN_FILE runs the question on its asker's own Claude instead of the team key (fleet.mjs, askPlan):
// the Slack user is linked to the GitHub login `asker`, whose switch is on, and the file holds their Claude token (a
// setup-token, or a Claude home's .credentials.json, whose OAuth access token is read). Only the console's proxy reads
// it; the container gets its session token alone, and the run passes only when its log says it ran on a Claude plan.
// ANTHROPIC_API_KEY is then not needed. With IN_IMAGE_ANTHROPIC=stand-in too, the proxy forwards to a stand-in on this
// computer (modelStandIn.mjs), never Anthropic, which records whether each call came with the asker's token (never
// its value): give a made-up token then. The stand-in answers no real question, so that run passes on its start alone:
// the plan in the log, every call on the asker's token, and no secret left in claude's environment.
//
// IN_IMAGE_PICTURE=<file> adds a picture to the question, as a screenshot posted in its Slack thread is (asks.mjs): the
// console's session API serves it (POST /attachments), and the run passes only when the session fetched it into its
// uploads folder, byte for byte, and its prompt names that path.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { createAnthropicProxy } from '../../../console/anthropicProxy.mjs';
import { sessionOverrides } from '../ecsLauncher.mjs';
import { createAttachments } from '../../../console/attachments.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { installSecrets } from '../../../console/config.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { leakPattern, taskDefinitionEnv } from './askInImageEnv.mjs';
import { modelStandIn } from './modelStandIn.mjs';

const IMAGE = process.argv[2];
if (!IMAGE) {
  console.error('usage: askInImage.mjs <image> [question]: the image is the installation\'s session image (Terraform\'s ecr_repositories output, :latest) or a local tag');
  process.exit(2);
}
const QUESTION = process.argv[3] || 'What happens when someone adds the woodshed label to a pull request?';
const PORT = 7697;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const ASKER_TOKEN_FILE = process.env.IN_IMAGE_ASKER_TOKEN_FILE || null;
const ASKER = 'asker';
const STAND_IN = ASKER_TOKEN_FILE && process.env.IN_IMAGE_ANTHROPIC === 'stand-in'
  ? await modelStandIn((req) => ({ askersToken: req.headers.authorization === `Bearer ${askerToken()}`, apiKey: Boolean(req.headers['x-api-key']) }))
  : null;
const CONTAINER = process.env.IN_IMAGE_CONTAINER || 'woodshed-ask-in-image';
const ANSWER_WAIT_MS = 10 * 60_000;
const PICTURE = process.env.IN_IMAGE_PICTURE || null;
const ATTACHMENTS_DIR = PICTURE ? fs.mkdtempSync(path.join(os.tmpdir(), 'ask-in-image-attachments-')) : null;
const attachments = PICTURE ? createAttachments({ dir: ATTACHMENTS_DIR }) : null;

// As in AWS: the task definition's own variables, its secrets the installation's install secrets.
const INSTALL_SECRETS = installSecrets(process.env);
const TASK_DEFINITION_ENV = taskDefinitionEnv({ installSecrets: INSTALL_SECRETS, port: PORT, host: HOST });

function teamKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  if (ASKER_TOKEN_FILE) return null;
  console.error('set ANTHROPIC_API_KEY (or IN_IMAGE_ASKER_TOKEN_FILE): the console\'s Anthropic proxy answers the container with it');
  process.exit(2);
}

// The asker's token, read from the file at each call and never printed: a Claude home's credentials hold it as JSON.
function askerToken() {
  const text = fs.readFileSync(ASKER_TOKEN_FILE, 'utf8').trim();
  if (!text.startsWith('{')) return text;
  try {
    return JSON.parse(text).claudeAiOauth?.accessToken ?? null;
  } catch {
    // Node's message can quote the file's bytes, a credential's among them: none of it is said.
    throw new Error(`${ASKER_TOKEN_FILE} is not JSON that can be read`);
  }
}

// My settings, as far as the fleet, the session API and the proxy read them, for the one asker.
const userSettings = ASKER_TOKEN_FILE ? {
  usesOwnTokenForShared: (login) => login === ASKER,
  async claudeToken(login) { return login === ASKER ? askerToken() : null; },
  view: (login) => ({ claudeToken: { savedAt: login === ASKER ? 'askInImage' : null } }),
} : null;

async function askEnv() {
  const started = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop() {},
  };
  // As in AWS: no GH_TOKEN and no Anthropic key for sessions.
  const config = {
    repo: envValue(process.env, 'REPO') || 'example-org/example-repo', label: 'woodshed', publicUrl: 'https://woodshed.example', maxRunning: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
  };
  const databases = { available: true, async createForSession() { throw new Error('an ask session must not get databases'); }, async sweep() {} };
  const fleet = createFleet({
    config, store: { state: { sessions: [], github: null }, save() {} }, launcher, github: {}, databases, statusd: async () => ({}),
    userSettings, slackLogin: ASKER_TOKEN_FILE ? (id) => (id === 'U1' ? ASKER : null) : null, teamKey: async () => teamKey(),
  });
  const session = await fleet.createSession({
    kind: 'ask', number: null, title: QUESTION, startedBy: 'slack:U1', trigger: 'slack', prompt: QUESTION,
    slack: { channel: 'C1', threadTs: '1.1', user: 'U1', name: 'askInImage' },
    ...(PICTURE ? { attach: (sessionId) => attachments.put({ sessionId, files: [{ name: path.basename(PICTURE), data: fs.readFileSync(PICTURE) }] }) } : {}),
  });
  if (!started[0]) throw new Error(`the fleet did not start the question: ${session.error}`);
  console.log('askInImage: the question runs on', session.plan ? `@${session.plan}'s Claude plan` : 'the team key');
  return { fleet, overrides: sessionOverrides(started[0]) };
}

function serve(fleet, onAnswer) {
  const ghToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  const handle = createSessionApi({
    fleet,
    tokens: { token: async () => { throw new Error('an ask session must get the read-only token'); } },
    askTokens: { token: async () => ({ token: ghToken, expiresAt: Date.now() + 3_600_000 }) },
    asks: { async answer(_session, text) { onAnswer(text); return true; } },
    userSettings,
    attachments,
    anthropic: createAnthropicProxy({ teamKey: teamKey(), userSettings, ...(STAND_IN ? { upstream: STAND_IN.url } : {}) }),
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const { fleet, overrides } = await askEnv();
console.log('askInImage: passed to the task', overrides.map((o) => o.name).join(' '));
let answer = null;
const server = await serve(fleet, (text) => { answer = text; });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-in-image-'));
const envFile = path.join(dir, 'task.env');
// An image with no checkout clones the repo the console names, as the fleet does for a repo no image holds.
if (!overrides.some((o) => o.name === 'PROJECT_REPO')) overrides.push({ name: 'PROJECT_REPO', value: envValue(process.env, 'REPO') || 'example-org/example-repo' });
const lines = [...Object.entries(TASK_DEFINITION_ENV).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)];
fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
try {
  docker('rm', '-f', CONTAINER);
  docker('run', '-d', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
  fs.rmSync(dir, { recursive: true });
  const until = Date.now() + ANSWER_WAIT_MS;
  // The stand-in posts no answer: its run is over half a minute after claude's first model call.
  let firstCall = null;
  while (!answer && Date.now() < until && docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() === 'true') {
    if (STAND_IN && !firstCall && STAND_IN.calls.some((c) => c.url.includes('/messages'))) firstCall = Date.now();
    if (firstCall && Date.now() - firstCall > 30_000) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  // `docker logs` prints the container's stderr on its own stderr, and the entrypoint's errors go there.
  console.log(`\n--- container log\n${execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })}`);
  // A start that died leaves nothing to look inside.
  const running = docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() === 'true';
  const leaked = running
    ? docker('exec', CONTAINER, 'bash', '-c', `tmux show-environment -g 2>/dev/null | grep -c -E '${leakPattern({ installSecrets: INSTALL_SECRETS })}' || true`).trim()
    : 'unknown, the container exited';
  console.log(`--- secrets left in claude's environment: ${leaked}`);
  console.log(answer ? `--- answer posted (${answer.length} chars)\n${answer}`
    : STAND_IN ? '--- no answer, as expected: the stand-in Anthropic answers no real question'
    : running ? `--- NO ANSWER: open the terminal with \`docker exec -it ${CONTAINER} tmux attach -t claude\``
      : `--- NO ANSWER: the container exited (${docker('inspect', '-f', '{{.State.ExitCode}}', CONTAINER).trim()}); its log is above`);
  // The picture: where the session put it, whether it is the same bytes, and whether the prompt names it.
  let pictureOk = true;
  if (PICTURE && running) {
    const { createHash } = await import('node:crypto');
    const listed = docker('exec', CONTAINER, 'bash', '-c', 'ls /tmp/uploads; echo ---; cat /tmp/woodshed-prompt.md 2>/dev/null || true');
    const [files, prompt] = listed.split('---\n');
    const name = files.split('\n').find((f) => f.endsWith(path.basename(PICTURE).replace(/[^A-Za-z0-9._-]+/g, '-')));
    const inside = name ? docker('exec', CONTAINER, 'sha256sum', `/tmp/uploads/${name}`).split(' ')[0] : null;
    const outside = createHash('sha256').update(fs.readFileSync(PICTURE)).digest('hex');
    const named = Boolean(name) && prompt.includes(`/tmp/uploads/${name}`);
    pictureOk = inside === outside && named;
    console.log(`--- picture: ${name ? `/tmp/uploads/${name}` : 'NOT IN /tmp/uploads'}, ${inside === outside ? 'the same bytes' : 'NOT the same bytes'}, ${named ? 'named in the prompt' : 'NOT named in the prompt'}`);
    console.log(`--- prompt\n${prompt}`);
  } else if (PICTURE) {
    pictureOk = false;
  }
  const onPlan = !ASKER_TOKEN_FILE || /claude runs on a Claude plan, through the console \(plan: asker\)/.test(docker('logs', CONTAINER));
  if (!onPlan) console.log('--- NOT ON THE ASKER\'S PLAN: the log does not say `claude runs on a Claude plan, through the console`');
  if (STAND_IN) {
    const calls = STAND_IN.calls.filter((c) => c.url.includes('/messages'));
    const onAskers = calls.length > 0 && calls.every((c) => c.askersToken && !c.apiKey);
    console.log(`--- stand-in Anthropic: ${calls.length} model calls, ${calls.filter((c) => c.askersToken).length} on the asker's token, ${calls.filter((c) => c.apiKey).length} with an API key`);
    process.exitCode = leaked === '0' && onPlan && onAskers && pictureOk ? 0 : 1;
  } else {
    process.exitCode = answer && leaked === '0' && onPlan && pictureOk ? 0 : 1;
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  if (ATTACHMENTS_DIR) fs.rmSync(ATTACHMENTS_DIR, { recursive: true, force: true });
  if (answer || STAND_IN) docker('rm', '-f', CONTAINER);
  server.close();
  STAND_IN?.server.close();
}
