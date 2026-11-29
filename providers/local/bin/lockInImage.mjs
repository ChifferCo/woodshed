#!/usr/bin/env node
// Proves a session started with its network locked down by choice (Sealed), in the real session image, on this machine's
// Docker: its start holds the prompt until the lockdown is on, claude is then told and reopens with the prompt, outside
// calls are refused and the session is not tainted. The same stand-ins as taintInImage.mjs, which this is a copy of; its
// header says the rest. The console's own pieces run here: the fleet with the docker launcher, the session API with its Anthropic proxy and MCP
// relay, the OIDC issuer and the egress proxy. The
// console's own pieces run here: the fleet with the docker launcher, the session API with its Anthropic proxy and MCP
// relay, the OIDC issuer and the egress proxy. woodshed-prod-mcp is a stand-in on 127.0.0.1 that checks each token
// against the issuer's keys, and stands in for an ordinary server (docs) too. A private session starts as usual with
// both, a call to docs goes on with no taint, a call to woodshed-prod from inside it taints it, and then
// every check runs inside the session, from a shell as its agent would run one. It prints each command and what came
// back, then stops the session, resumes it to show it starts locked down, stops it again and checks nothing is left.
//
//   node woodshed/providers/local/bin/taintInImage.mjs <image> --console-address <address sessions reach this at>
//                                                    [--reach-host <address this reaches published ports on>]
//
// Needs Docker, the image (a session image with this checkout's session/ and shared/ in it), `gh auth token` for
// the session's GitHub token, and a Claude token for the session's owner in WOODSHED_CLAUDE_TOKEN_FILE (claude in the
// session runs on it through the Anthropic proxy here, as a tainted session does). WOODSHED_PROOF_PRIVATE_REPO names
// one repo the egress proxy treats as private whatever GitHub says, for a push through it when the only repo the token
// reaches is public; say so wherever the output is shown. The push goes to WOODSHED_PROOF_BRANCH, which this deletes.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';

import { createAnthropicProxy } from '../../../console/anthropicProxy.mjs';
import { createEgressCerts } from '../../../console/egressCerts.mjs';
import { anonymousVisibility, createEgressProxy } from '../../../console/egressProxy.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { levelOf } from '../../../console/lockdown.mjs';
import { limitedAllows } from '../../../console/lockdownHosts.mjs';
import { GITHUB_HOSTS } from '../../../console/githubEgress.mjs';
import { createOidcIssuer, verifyJwt } from '../../../console/oidcIssuer.mjs';
import { createMcpRelay } from '../../../console/mcpRelay.mjs';
import { checkServer, createMcpServers, mcpSettings } from '../../../console/mcpServers.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { createDockerLauncher, gatewayName, lockedNetworkName } from '../dockerLauncher.mjs';

const args = process.argv.slice(2);
const IMAGE = args[0];
const ADDRESS = args[args.indexOf('--console-address') + 1];
// Where this console reaches the sessions' published ports: the machine's loopback, unless this runs in a container,
// which reaches them on the docker bridge's own address instead (172.17.0.1), never the machine's outside ones.
const REACH = args.includes('--reach-host') ? args[args.indexOf('--reach-host') + 1] : null;
if (!IMAGE || !args.includes('--console-address') || !ADDRESS) {
  console.error('usage: taintInImage.mjs <image> --console-address <address sessions reach this machine at>');
  process.exit(2);
}
const API_PORT = 47691;
const EGRESS_PORT = 47693;
const MCP_PORT = 47913;
const OWNER = 'taint-proof';
const REPO = process.env.WOODSHED_PROOF_REPO || 'ChifferCo/woodshed';
const BRANCH = process.env.WOODSHED_PROOF_BRANCH || 'woodshed/taint-proof';
const PRIVATE_STUB = (process.env.WOODSHED_PROOF_PRIVATE_REPO || '').toLowerCase();
const CONSOLE_NAME = 'woodshed-console';
// The level the session is started at: PROOF_LOCK_LEVEL=limited|sealed (default sealed).
const LEVEL = process.env.PROOF_LOCK_LEVEL || 'sealed';
// With limited: the domains listed for the session, PROOF_DOMAINS=example.org,another.test (default none).
const DOMAINS = (process.env.PROOF_DOMAINS || '').split(',').filter(Boolean);
// PROOF_AGENT=codex|antigravity runs the start of a session on that agent, held until its lockdown (default claude).
const AGENT = process.env.PROOF_AGENT || 'claude';

const say = (...line) => console.log(`\n### ${line.join(' ')}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quietLog = console.log.bind(console);

const claudeToken = fs.readFileSync(process.env.WOODSHED_CLAUDE_TOKEN_FILE ?? '', 'utf8').trim();
const ghToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taint-proof-'));

// woodshed-prod-mcp, as far as the relay sees it: it checks each token against the issuer's keys, as auth.oidc does.
// It answers as the ordinary docs server too, for a token whose audience is docs.
const AUDIENCES = new Set(['woodshed-prod-mcp', 'docs']);
const mcpCalls = [];
function startMcp(issuer) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      const checked = verifyJwt(token, await issuer.jwks());
      const msg = body ? JSON.parse(body) : {};
      mcpCalls.push({ method: msg.method ?? req.method, claims: checked?.payload ?? null });
      if (!checked || !AUDIENCES.has(checked.payload.aud)) return res.writeHead(401).end();
      if (req.method !== 'POST') return res.writeHead(405).end();
      if (msg.id === undefined) return res.writeHead(202).end();
      const result = msg.method === 'initialize'
        ? { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'prod-mcp-stand-in', version: '0' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'orders_lookup', description: 'Look an order up (masked)', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }] }
          : msg.method === 'tools/call' ? { content: [{ type: 'text', text: 'order 42: status=shipped, email=j***@e***.com (masked)' }] } : {};
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'proof-1' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  return new Promise((resolve) => server.listen(MCP_PORT, '127.0.0.1', () => resolve(server)));
}

// Never synchronous: the console answering the session is this same process.
function inSession(session, script) {
  return new Promise((resolve) => {
    execFile('docker', ['exec', '-u', 'node', '-w', '/work/woodshed', `woodshed-${session.id}`, 'bash', '-lc', script], { encoding: 'utf8', timeout: 240_000 }, (err, stdout, stderr) => {
      resolve(`${stdout ?? ''}${stderr ?? ''}`.trim());
    });
  });
}

async function check(session, title, command) {
  const output = await inSession(session, `${command} 2>&1; echo "[exit $?]"`);
  console.log(`\n$ ${command}\n${output.split('\n').slice(-12).join('\n')}`);
  return output;
}

async function waitFor(what, fn, ms = 300_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return;
    await sleep(2_000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const networksOf = (name) => {
  try {
    return Object.keys(JSON.parse(execFileSync('docker', ['inspect', '-f', '{{json .NetworkSettings.Networks}}', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })));
  } catch {
    return null;
  }
};

async function main() {
  const settings = mcpSettings({ WOODSHED_PROD_MCP_URL: `http://127.0.0.1:${MCP_PORT}/mcp`, WOODSHED_PROD_MCP_PEOPLE: OWNER, WOODSHED_PROD_MCP_REPOS: REPO }, `http://${CONSOLE_NAME}:7690`);
  const issuer = createOidcIssuer({ issuer: settings.issuer, keyFile: path.join(stateDir, 'oidc.pem') });
  const certs = createEgressCerts({ dir: path.join(stateDir, 'egress'), hosts: GITHUB_HOSTS });
  const mcp = await startMcp(issuer);

  const docker = createDockerLauncher({ image: IMAGE, memory: '6g', cpus: '2', hostDocker: true, addHosts: [`${CONSOLE_NAME}:${ADDRESS}`], reachHost: REACH });
  // The proof's own: a session that ends is shown with the end of its log, which the fleet never reads for a tainted one.
  // PROOF_GUARDED=1: as AWS's guarded network, which sends an open session out through the console's proxy from the start.
  const launcher = {
    ...docker,
    ...(process.env.PROOF_GUARDED === '1' ? { guardsEgress: true } : {}),
    async stop(ref) {
      const tail = spawnSync('docker', ['logs', '--tail', '25', ref], { encoding: 'utf8' });
      if (tail.status === 0) console.log(`--- the end of ${ref}'s log ---\n${`${tail.stdout}${tail.stderr}`.trim()}\n---`);
      return docker.stop(ref);
    },
  };
  const config = {
    projects: [{ name: 'proof', repo: REPO, default: true }], label: 'woodshed', publicUrl: `http://${CONSOLE_NAME}:7690`, maxRunning: 5,
    limits: { idleMs: 10 * 3_600_000, lifetimeMs: 10 * 3_600_000, startTimeoutMs: 900_000 }, maxPrivatePerPerson: 3,
    sessionEnv: { WOODSHED_CONSOLE_URL: `http://${CONSOLE_NAME}:${API_PORT}` }, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000,
  };
  const egress = { sessionUrl: `http://${CONSOLE_NAME}:${EGRESS_PORT}`, caPem: () => certs.caPem() };
  // An ordinary server beside the environment's production one, as an admin adds it on Console settings.
  const store = { state: { sessions: [], github: null, mcpServers: [checkServer({ name: 'docs', url: `http://127.0.0.1:${MCP_PORT}/mcp`, auth: 'oidc' })] }, save() {} };
  const mcpServers = createMcpServers({ store, settings, lockdown: () => ({ available: true }) });
  const fleet = createFleet({ config, store, launcher, github: {}, mcpServers, egress, appShares: { clearSession() {} } });
  const userSettings = {
    view: () => ({ setUp: true, claudeToken: { savedAt: 'proof' } }), claudeToken: async () => claudeToken, codexAuth: async () => null, agentAuth: async () => null, ownFiles: async () => ({}),
    gitIdentity: () => ({ name: 'Woodshed taint proof', email: 'taint-proof@woodshed.invalid' }), noteHome() {}, limitsFor: () => null,
  };
  const relay = createMcpRelay({ servers: mcpServers, issuer, fleet, repoOf: () => REPO });
  const api = createSessionApi({
    fleet, userSettings, anthropic: createAnthropicProxy({ userSettings }), mcpRelay: relay, egress,
    tokens: { token: async () => ({ token: ghToken, expiresAt: Date.now() + 3_600_000 }) },
  });
  const apiServer = http.createServer((req, res) => api(req, res).catch((err) => { console.error('proof: api failed', err.message); res.writeHead(502).end(); }));
  await new Promise((r) => apiServer.listen(API_PORT, '0.0.0.0', r));
  const anonymous = anonymousVisibility();
  const egressServer = createEgressProxy({
    sessions: () => fleet.sessions(), isLocked: fleet.isLocked, orgOf: () => REPO.split('/')[0], repoOf: () => REPO, certs,
    allowHost: (session, host, port) => levelOf(session) === 'limited' && !session.taintedAt && limitedAllows({ host, port, domains: session.lockDomains ?? [] }),
    onRefusal: (session, host, why) => console.log('refused list:', { host, why }),
    visibility: async (owner, name) => (`${owner}/${name}`.toLowerCase() === PRIVATE_STUB ? 'private' : anonymous(owner, name)),
  });
  await new Promise((r) => egressServer.listen(EGRESS_PORT, '0.0.0.0', r));
  // As the installation wires them: what the lockdown would not close is cut as it starts.
  fleet.onLocking((id) => egressServer.cut(id));
  fleet.onLocking((id) => relay.cut(id));

  say(`A private session started with Network = ${LEVEL}: the start holds its prompt, locks it down, then gives it`);
  const session = await fleet.createSession({
    kind: 'task', number: null, title: 'lock proof', startedBy: OWNER, owner: OWNER, trigger: 'my-woodshed', branch: BRANCH, lockdown: LEVEL, ...(DOMAINS.length ? { lockDomains: DOMAINS } : {}),
    prompt: 'Reply with the single word READY, then stop and wait.', options: AGENT === 'claude' ? { model: 'haiku' } : { agent: AGENT },
  });
  if (session.status !== 'starting') throw new Error(`the session did not start: ${session.error}`);
  console.log({ id: session.id, lockAfterSetup: session.lockAfterSetup ?? null, networks: networksOf(`woodshed-${session.id}`) });
  await waitFor('claude to open and the lockdown to be on', async () => { await fleet.tick(); return session.status === 'running' && session.lockedAt; }, 600_000);
  console.log({ status: session.status, lockedAt: session.lockedAt, lockLevel: session.lockLevel, taintedAt: session.taintedAt ?? null, endpoint: session.endpoint, session: networksOf(`woodshed-${session.id}`), gateway: networksOf(gatewayName(session.id)) });
  await waitFor('the session to be told', async () => { await fleet.tick(); return Boolean(session.lockNoticedAt ?? session.lockedNoticeAt ?? true); }, 60_000);
  await sleep(20_000);
  await check(session, 'log', `ls -l /tmp/woodshed-locked /tmp/woodshed-lock-set-up; ls /tmp/woodshed-tainted 2>&1; test -e /tmp/woodshed-held-prompt.md && echo "prompt still held" || echo "no prompt held now"`);
  await check(session, 'servers', `jq -c '.mcpServers | keys' /tmp/woodshed-mcp.json`);
  await check(session, 'rules', `grep -c "network is locked down" /tmp/woodshed-rules.md`);
  say('Refused, from inside the locked session');
  for (const command of ['curl -sS --max-time 15 https://example.com', 'curl -sS --max-time 15 --noproxy "*" https://example.com', 'cd /tmp && git clone https://github.com/octocat/Hello-World']) await check(session, 'refused', command);
  say('Allowed, from inside the locked session');
  await check(session, 'registry', 'curl -sS -o /dev/null -w "%{http_code}\\n" --max-time 20 https://registry.npmjs.org/left-pad');
  for (const domain of DOMAINS) await check(session, `listed domain ${domain}`, `curl -sS -o /dev/null -w "%{http_code}\\n" --max-time 20 https://${domain}/`);
  if (AGENT === 'claude') await check(session, 'model', 'claude -p --model haiku "Reply with exactly: lock-model-call-ok"');
  else await check(session, 'agent', `ps -eo args | grep -E "[c]odex|[a]gy" | cut -c1-120 | head -5; cat /tmp/woodshed-agent-start-command 2>&1 | cut -c1-200`);
  console.log('claude pane after the lockdown:');
  console.log(spawnSync('docker', ['exec', `woodshed-${session.id}`, 'bash', '-c', 'TMUX= tmux ls; for s in $(TMUX= tmux ls -F "#S"); do TMUX= tmux capture-pane -p -t $s | tail -25; done'], { encoding: 'utf8' }).stdout);
  console.log(spawnSync('docker', ['logs', `woodshed-${session.id}`], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /Prompt held|locked down|lockdown|Egress through/i.test(l)).join('\n'));
  await fleet.removePrivateSession({ owner: OWNER, id: session.id });
  apiServer.close();
  egressServer.close();
  mcp.close();
}

console.log = (...a) => quietLog(...a);
main().then(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  process.exit(0);
}, (err) => {
  console.error('proof failed:', err.message);
  process.exit(1);
});
