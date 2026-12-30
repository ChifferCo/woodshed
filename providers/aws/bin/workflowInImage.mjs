#!/usr/bin/env node
// A GitHub Actions workflow's session, end to end in the real session image: the example caller's own shell step
// (docs/examples/post-deploy-qa.yml) calls the console's real endpoint (console/workflowRuns.mjs), the fleet builds the
// session's env, the ECS launcher's allowlist filters it, and the container runs session/workflow.sh, whose report the
// real session API takes and the step writes to its job summary. This checkout's session/ and shared/ are copied over
// the image's.
//
// Stand-ins, all on this computer: GitHub's OIDC signing key and token endpoint (a key made for the run), the step's
// `gh`, and Anthropic, behind the console's real proxy, which has claude write the report with a Bash command and then
// say it is done. No GitHub or Anthropic credential of yours is used.
//
//   node providers/aws/bin/workflowInImage.mjs <image> [maxUsd]
//
// With a maxUsd of 0.01 the stand-in's first turn costs more than that, and the run must end at its budget with no
// result. REPO names the image's repo (owner/name, public); PROMPT_FILE a file on its default branch to run as the
// prompt; IN_IMAGE_CONSOLE_HOST the address the container reaches this computer at (default host.docker.internal).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { ACTIONS_ISSUER, createActionsVerifier } from '../../../console/actionsOidc.mjs';
import { createAnthropicProxy } from '../../../console/anthropicProxy.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { jwkOf, signJwt } from '../../../console/oidcIssuer.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { createWorkflowRuns } from '../../../console/workflowRuns.mjs';
import { envValue } from '../../../shared/envNames.mjs';
import { parseProject } from '../../../shared/project.mjs';

const [IMAGE, MAX_USD = '5'] = process.argv.slice(2);
if (!IMAGE || !(Number(MAX_USD) > 0)) {
  console.error('usage: workflowInImage.mjs <image> [maxUsd]');
  process.exit(2);
}
const OVER_BUDGET = Number(MAX_USD) < 1;
const PORT = 7698;
const CONTAINER = 'woodshed-workflow-in-image';
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const WOODSHED = path.resolve(import.meta.dirname, '../../..');
const REPO = envValue(process.env, 'REPO') || 'ChifferCo/woodshed';
const PUBLIC_URL = `http://127.0.0.1:${PORT}`;
const WORKFLOW = '.github/workflows/post-deploy-qa.yml';
const REF = `${REPO}/${WORKFLOW}@refs/heads/main`;
const PROJECT = parseProject({
  version: 1, workflowSessions: [{ workflow: WORKFLOW, events: ['workflow_run'], prompt: process.env.PROMPT_FILE || '.woodshed/rules.md', maxUsd: Number(MAX_USD) }],
});

// Anthropic: a first turn that writes the report and the conclusion, echoing the input claude was given, then an end.
const modelCalls = [];
function standInAnthropic() {
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (!req.url.split('?')[0].endsWith('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
        return;
      }
      const body = JSON.parse(raw);
      const said = JSON.stringify(body.messages);
      const hasBash = body.tools?.some((t) => t.name === 'Bash');
      const acted = said.includes('"tool_result"');
      const input = /```json\\n(.*?)\\n```/.exec(said)?.[1]?.replaceAll('\\"', '"') ?? 'none';
      modelCalls.push({ model: body.model, teamKey: req.headers['x-api-key'] === 'sk-ant-in-image-stand-in', input, promptHasFooter: said.includes('A GitHub Actions workflow of this repo started you') });
      const command = `printf 'Tested the deploy. Input: %s\\n\\nThe cart total is wrong.\\n' '${input}' > .workflow/report.md && echo failure > .workflow/conclusion`;
      const block = hasBash && !acted ? { type: 'tool_use', id: `toolu_${n += 1}`, name: 'Bash', input: {} } : { type: 'text', text: '' };
      const usage = { input_tokens: OVER_BUDGET ? 1_000_000 : 100, output_tokens: 1 };
      const events = [
        ['message_start', { message: { id: `msg_${n += 1}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } }],
        ['content_block_start', { index: 0, content_block: block }],
        ['content_block_delta', { index: 0, delta: block.type === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify({ command }) } : { type: 'text_delta', text: 'Done.' } }],
        ['content_block_stop', { index: 0 }],
        ['message_delta', { delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
        ['message_stop', {}],
      ];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// GitHub's OIDC: a key of this run's, its JWKS to the verifier, and a token to the step's curl.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = jwkOf(publicKey);
const verify = createActionsVerifier({ fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }) });
const oidcToken = (audience) => {
  const seconds = Math.floor(Date.now() / 1000);
  return signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: jwk.kid },
    payload: {
      iss: ACTIONS_ISSUER, aud: audience, repository: REPO, job_workflow_ref: REF, workflow_ref: REF, event_name: 'workflow_run',
      actor: 'someone', run_id: '1001', jti: crypto.randomUUID(), nbf: seconds - 10, exp: seconds + 300,
    },
    privateKey,
  });
};

const anthropic = await standInAnthropic();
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
  repo: REPO, label: 'woodshed', publicUrl: PUBLIC_URL, maxRunning: 5,
  limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
  sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
};
const store = { state: { sessions: [], github: null }, save() {} };
const fleet = createFleet({ config, store, launcher, github: {}, statusd: async () => ({}), teamKey: async () => 'sk-ant-in-image-stand-in' });
const workflowRuns = createWorkflowRuns({
  config, store, fleet, projects: () => [{ name: REPO.split('/')[1], repo: REPO, default: true }], verify,
  workflowsOf: async () => PROJECT.workflowSessions, defaultBranchOf: async () => 'main', consoleLinksOf: async () => true,
});
const sessionApi = createSessionApi({
  fleet,
  tokens: { token: async () => { throw new Error('a workflow run must get the read-only token'); } },
  askTokens: { token: async () => ({ token: 'in-image-no-github-token', expiresAt: Date.now() + 3_600_000 }) },
  anthropic: createAnthropicProxy({ teamKey: 'sk-ant-in-image-stand-in', upstream: `http://127.0.0.1:${anthropic.address().port}` }),
});
const server = http.createServer((req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  if (url.pathname === '/_oidc') return res.end(JSON.stringify({ value: oidcToken(url.searchParams.get('audience')) }));
  if (workflowRuns.isPath(url.pathname)) return workflowRuns.handle(req, res, url.pathname);
  return sessionApi(req, res);
});
await new Promise((resolve) => server.listen(PORT, '0.0.0.0', resolve));

// The example's `run:` block, as a runner would run it.
function exampleStep() {
  const lines = fs.readFileSync(path.join(WOODSHED, 'docs/examples/post-deploy-qa.yml'), 'utf8').split('\n');
  const from = lines.findIndex((l) => l.trim() === 'run: |') + 1;
  return lines.slice(from).map((l) => l.slice(10)).join('\n');
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-in-image-'));
try {
  // GitHub as the step reads it: an earlier deploy at `def5678`, and two commits since, a pull request each.
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
case "$2" in
  */actions/workflows/*) echo def5678 ;;
  */compare/def5678...abc1234) printf '1111111\\nabc1234\\n' ;;
  */commits/1111111/pulls) echo 101 ;;
  */commits/abc1234/pulls) echo 102 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const summary = path.join(dir, 'summary.md');
  const step = spawn('bash', ['-c', exampleStep()], {
    cwd: dir,
    env: {
      PATH: `${dir}:${process.env.PATH}`, WOODSHED_URL: PUBLIC_URL, COMMIT: 'abc1234', GITHUB_REPOSITORY: REPO, GITHUB_STEP_SUMMARY: summary,
      ACTIONS_ID_TOKEN_REQUEST_URL: `${PUBLIC_URL}/_oidc?x=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'in-image', POLL_SECONDS: '5',
      DEPLOY_WORKFLOW: '9', DEPLOY_NUMBER: '7', DEPLOY_BRANCH: 'main',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  step.stdout.on('data', (c) => { said += c; });
  step.stderr.on('data', (c) => { said += c; });
  const ended = new Promise((resolve) => step.on('exit', resolve));
  const deadline = Date.now() + 20 * 60_000;
  while (!started.length && step.exitCode === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  if (!started.length) throw new Error(`no session was started: ${said}`);
  const overrides = sessionOverrides(started[0]);
  console.log('workflowInImage: passed to the task', overrides.map((o) => o.name).join(' '));
  const envFile = path.join(dir, 'task.env');
  fs.writeFileSync(envFile, [`WOODSHED_CONSOLE_URL=http://${HOST}:${PORT}`, ...overrides.map((o) => `${o.name}=${o.value}`)].join('\n'), { mode: 0o600 });
  try { docker('rm', '-f', CONTAINER); } catch { /* none */ }
  docker('create', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
  for (const folder of ['session', 'shared']) docker('cp', `${path.join(WOODSHED, folder)}/.`, `${CONTAINER}:/opt/woodshed/${folder}`);
  docker('start', CONTAINER);
  const timer = setTimeout(() => step.kill(), 15 * 60_000);
  const code = await ended;
  clearTimeout(timer);
  console.log(`\n--- container log\n${docker('logs', CONTAINER)}`);
  console.log(`--- claude's pane\n${docker('exec', CONTAINER, 'tmux', 'capture-pane', '-p', '-S', '-60', '-t', 'claude')}`);
  console.log(`--- stand-in Anthropic: ${JSON.stringify(modelCalls)}`);
  console.log(`--- the example step (exit ${code})\n${said}`);
  const report = fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '';
  console.log(`--- its job summary\n${report}`);
  const session = store.state.sessions[0];
  console.log(`--- the session: ${JSON.stringify({ status: session.status, stopReason: session.stopReason, startedBy: session.startedBy, plan: session.plan ?? null, conclusion: session.workflow.conclusion, costUsd: session.workflow.costUsd })}`);
  const passed = OVER_BUDGET
    ? code === 1 && report.includes('## Woodshed: error') && report.includes('cost budget')
    : code === 1 && report.includes('## Woodshed: failure') && report.includes('The cart total is wrong.') && report.includes('"pullRequests":[101,102]');
  console.log(passed ? 'PASSED' : 'FAILED');
  process.exitCode = passed ? 0 : 1;
} finally {
  try { docker('rm', '-f', CONTAINER); } catch { /* never made */ }
  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
  anthropic.close();
}
