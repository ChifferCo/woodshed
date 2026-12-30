// The relay as a session starts it (start.sh), keeps it (run.sh) and points claude at it (address.sh, through
// session/bin/claude), with a stand-in claude and nothing sent to Anthropic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { isolatedEnv } from '../../test/isolatedEnv.mjs';

const SESSION_DIR = path.join(import.meta.dirname, '..');
const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-chat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => { server.close(resolve); });
  return port;
}
const relays = (port) => {
  try {
    return execFileSync('pgrep', ['-f', `relay.mjs ${port} `], { encoding: 'utf8', env: isolatedEnv() }).trim().split('\n').map(Number);
  } catch {
    return [];
  }
};
const until = async (is) => {
  for (let i = 0; i < 100; i++) {
    if (await is()) return true;
    await sleep(100);
  }
  return false;
};
const answers = (port) => new Promise((resolve) => {
  const probe = net.connect(port, '127.0.0.1', () => { probe.destroy(); resolve(true); }).on('error', () => resolve(false));
});

// start.sh as the entrypoint sources it, under its own shell options; the relay is stopped before the shell ends.
async function start(t, env, port) {
  const dir = tmp(t);
  port ??= await freePort();
  const script = `set -euo pipefail
log() { echo "[woodshed] $*"; }
. "$SESSION_DIR/liveChat/start.sh"
echo "port=\${WOODSHED_LIVE_CHAT_PORT:-} dir=\${WOODSHED_LIVE_CHAT_DIR:-}"
[ -z "\${WOODSHED_LIVE_CHAT_PORT:-}" ] || tr '\\0' '\\n' < "/proc/$(pgrep -f "relay.mjs $LIVE_CHAT_PORT ")/environ" | cut -d= -f1 | sort | tr '\\n' ' '
for job in $(jobs -p); do kill "$job" 2>/dev/null || true; done
wait || true`;
  const { stdout } = await run('bash', ['-c', script], { env: isolatedEnv({
    PATH: process.env.PATH, HOME: dir, SESSION_DIR, LIVE_CHAT_PORT: String(port), LIVE_CHAT_DIR: path.join(dir, 'live'), SESSION_TOKEN: 'made-up',
    OWNER_LIVE_CHAT: 'true', WOODSHED_CLAUDE_AUTH: 'own', ...env,
  }) });
  return { out: stdout, port, dir };
}

test('the relay starts for an owner who turned it on, with none of the session\'s environment', async (t) => {
  const { out, port, dir } = await start(t, {});
  assert.match(out, new RegExp(`Live Chat started \\(port: ${port}\\)`));
  assert.match(out, new RegExp(`port=${port} dir=${dir}/live`));
  assert.doesNotMatch(out, /SESSION_TOKEN|WOODSHED_/m);
  assert.equal(fs.statSync(path.join(dir, 'live')).mode & 0o777, 0o700);
  assert.ok(await until(() => relays(port).length === 0), 'stopping it leaves no relay');
});

test('it is left out with the setting off, for another agent or kind of session, and where the calls go through the console', async (t) => {
  for (const env of [{ OWNER_LIVE_CHAT: '' }, { OWNER_LIVE_CHAT: 'false' }, { AGENT: 'codex' }, { SESSION_MODE: 'ask' }]) {
    assert.equal((await start(t, env)).out, 'port= dir=\n', JSON.stringify(env));
  }
  for (const env of [{ WOODSHED_CLAUDE_AUTH: 'plan' }, { WOODSHED_CLAUDE_AUTH: 'key' }, { WOODSHED_EGRESS_PROXY: 'http://console:1' }, { HTTPS_PROXY: 'http://proxy:1' }, { http_proxy: 'http://proxy:1' }]) {
    assert.match((await start(t, env)).out, /Live Chat left off: .*\nport= dir=\n$/, JSON.stringify(env));
  }
});

test('a relay that does not start leaves claude calling Anthropic directly', async (t) => {
  const bin = tmp(t);
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { out } = await start(t, { PATH: `${bin}:${process.env.PATH}`, LIVE_CHAT_WAIT: '5' });
  assert.match(out, /WARNING: Live Chat did not start[^\n]*\nport= dir=\n$/);
});

test('a port another program holds is never taken for the relay\'s, which claude would send its token to', async (t) => {
  const other = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const { out } = await start(t, { LIVE_CHAT_WAIT: '15' }, other.address().port);
  assert.match(out, /WARNING: Live Chat did not start[^\n]*\nport= dir=\n$/);
});

test('a relay that is killed is started again on the same port, and none is left once run.sh is stopped', async (t) => {
  const port = await freePort();
  const keeper = spawn('bash', [path.join(SESSION_DIR, 'liveChat', 'run.sh'), String(port), tmp(t)], { stdio: 'ignore', env: isolatedEnv({ PATH: process.env.PATH }) });
  t.after(() => keeper.kill());
  assert.ok(await until(() => answers(port)));
  const [first] = relays(port);
  process.kill(first, 'SIGKILL');
  assert.ok(await until(async () => relays(port).length === 1 && relays(port)[0] !== first && await answers(port)));
  keeper.kill();
  await once(keeper, 'exit');
  assert.ok(await until(() => relays(port).length === 0));
});

test('claude goes through the relay only while it answers, and never on a login, which Remote Control needs', async (t) => {
  const relay = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const dir = tmp(t);
  const real = path.join(dir, 'claude');
  fs.writeFileSync(real, '#!/bin/bash\necho "own ${ANTHROPIC_BASE_URL:-none} ${CLAUDE_CODE_OAUTH_TOKEN:-none}"\n[ -z "${CLAUDE_ENV_FILE:-}" ] || . "$CLAUDE_ENV_FILE"\necho "children ${ANTHROPIC_BASE_URL:-none}"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'token'), 'made-up');
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, WOODSHED_REAL_CLAUDE: real, WOODSHED_TAINT_MARKER: path.join(dir, 'tainted'), WOODSHED_CONSOLE_URL: 'http://console', SESSION_TOKEN: 'session',
    WOODSHED_CLAUDE_AUTH: 'own', WOODSHED_CLAUDE_TOKEN_FILE: path.join(dir, 'token'), WOODSHED_LIVE_CHAT_PORT: String(relay.address().port),
  };
  const claude = async () => (await run(path.join(SESSION_DIR, 'bin', 'claude'), [], { env: isolatedEnv(env) })).stdout;
  assert.equal(await claude(), `own http://127.0.0.1:${env.WOODSHED_LIVE_CHAT_PORT} made-up\nchildren none\n`);
  // Production data seen since: through the console alone, which reads each call.
  fs.writeFileSync(path.join(dir, 'tainted'), '');
  assert.match(await claude(), /^own http:\/\/console\/anthropic session\n/);
  fs.rmSync(path.join(dir, 'tainted'));
  fs.mkdirSync(path.join(dir, '.claude'));
  const login = path.join(dir, '.claude', '.credentials.json');
  fs.writeFileSync(login, '{"claudeAiOauth":{}}');
  assert.match(await claude(), /^own none none\n/);
  fs.rmSync(login);
  await new Promise((resolve) => { relay.close(resolve); });
  assert.match(await claude(), /^own none made-up\n/, 'one that is gone is left out');
});
