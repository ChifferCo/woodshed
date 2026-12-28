import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.join(import.meta.dirname, 'devConsoleApp.sh');

// On port 0, which the system picks: a port picked here and let go could be another test's server by the time the dev
// console binds it. Start says the port it got, and stop reads it from the script's own file.
function run(home, command, extraEnv = {}) {
  return spawnSync('bash', [SCRIPT, command], {
    encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, DEV_CONSOLE_PORT: '0', SESSION_ID: 'abcd1234', ...extraEnv }, timeout: 60_000,
  });
}

function upAt(started) {
  const port = Number(/up at http:\/\/localhost:(\d+)\/s\/aaaa1111/.exec(started.stdout)?.[1]);
  assert.ok(port > 0, `start said its port: ${started.stdout}`);
  return port;
}

// What statusd's Start app and Stop app run for Woodshed's own app (.woodshed/project.yaml).
test('start leaves the dev console answering under a session app name, with its log written; stop stops it', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-console-app-'));
  t.after(() => {
    run(home, 'stop');
    fs.rmSync(home, { recursive: true, force: true });
  });

  const started = run(home, 'start');
  assert.equal(started.status, 0, started.stderr);
  const port = upAt(started);
  const page = await fetch(`http://127.0.0.1:${port}/s/aaaa1111`, { headers: { host: 'abcd1234.apps.example.com' } });
  assert.equal(page.status, 200);
  // readyGate tells the app was started by this log having something in it.
  assert.ok(fs.statSync(path.join(home, '.cache/woodshed-dev-console/console.log')).size > 0);

  const again = run(home, 'start');
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already answers/);

  const stopped = run(home, 'stop');
  assert.equal(stopped.status, 0, stopped.stderr);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/healthz`));
  assert.match(run(home, 'stop').stdout, /no dev console started/);
});

// Open app and app shares reach this console, which has no sign-in: a real agent on the owner's credentials is never
// behind it, in a private session or with the switches for one set.
test('start never runs a real agent, in a private session or when asked to', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-console-app-'));
  t.after(() => {
    run(home, 'stop');
    fs.rmSync(home, { recursive: true, force: true });
  });
  const started = run(home, 'start', { WOODSHED_CLAUDE_AUTH: 'own', DEV_CONSOLE_REAL_CLAUDE: '1', DEV_CONSOLE_REAL_CODEX: '1' });
  assert.equal(started.status, 0, started.stderr);
  const port = upAt(started);
  // Up means it answers; its list can take a moment longer under load, so it is read again until it parses.
  let list = null;
  for (let i = 0; i < 50 && !list; i++) {
    list = await fetch(`http://127.0.0.1:${port}/api/sessions`).then((r) => r.json()).catch(() => null);
    if (!list) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(list, 'the session list');
  const ids = (list.sessions ?? list).map((s) => s.id);
  assert.ok(ids.includes('aaaa1111'), 'the made-up sessions are there');
  assert.ok(!ids.includes('c1a0dea1') && !ids.includes('c0dea1ed'), 'no real claude or codex');
  assert.doesNotMatch(fs.readFileSync(path.join(home, '.cache/woodshed-dev-console/console.log'), 'utf8'), /real: true/);
});
