import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isolatedEnv } from '../test/isolatedEnv.mjs';
import { createInstallation } from './installation.mjs';

const WRITES_MS = 700;

async function until(what, done) {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`not in time: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a stopped installation writes no more egress certificate files, so its state folder can be removed', async (t) => {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'installation-stop-'));
  const stateDir = path.join(root, 'state');
  const runs = path.join(root, 'runs');
  // An openssl that takes its time and writes beside its output all the while, first on the PATH.
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'openssl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const out = (flag) => args[args.indexOf(flag) + 1];
fs.appendFileSync(${JSON.stringify(runs)}, 'started ');
const until = Date.now() + ${WRITES_MS};
try {
  for (let i = 0; Date.now() < until; i += 1) fs.writeFileSync(out('-keyout') + '.' + i, '');
  for (const flag of ['-keyout', '-out']) fs.writeFileSync(out(flag), 'made');
} finally {
  fs.appendFileSync(${JSON.stringify(runs)}, 'ended');
}
`, { mode: 0o755 });
  const ownEnv = process.env;
  process.env = { ...isolatedEnv(ownEnv), PATH: `${bin}${path.delimiter}${ownEnv.PATH}` };
  const ran = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8') : '');
  t.after(async () => {
    process.env = ownEnv;
    try {
      if (ran()) await until('the stand-in openssl ended', () => ran().endsWith('ended'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  const installation = await createInstallation({
    config: {
      host: '127.0.0.1', publicUrl: 'https://console.example', extraHosts: [], repo: 'acme/api', projects: [{ name: 'api', repo: 'acme/api', default: true }],
      label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 }, appDomain: 'woodshed.example', launcher: { kind: 'docker' }, localLogin: 'local',
      stateDir, sessionEnv: {}, sessionApi: { host: '127.0.0.1' }, egress: { port: 0, sessionUrl: 'http://127.0.0.1:7693' },
    },
    store: { state: { sessions: [] }, save() {} },
    // A launcher that can lock a session down, which is what has the installation make its certificates.
    provider: { name: 'test', launcher: { lockDown: async () => {} } },
  });
  await until('the stand-in openssl started', ran);

  await installation.stop();
  const atStop = ran();
  fs.rmSync(stateDir, { recursive: true });
  assert.equal(atStop, 'started ended', 'openssl was done when stop returned');
  assert.equal(fs.existsSync(stateDir), false);
  await installation.stop();
});
