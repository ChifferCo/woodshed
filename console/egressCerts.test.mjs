import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isolatedEnv } from '../test/isolatedEnv.mjs';
import { createEgressCerts } from './egressCerts.mjs';

const HOSTS = ['github.com', 'api.github.com'];
const ownEnv = process.env;

/**
 * A stand-in openssl that holds each run until `release()`, then writes the files it was asked for, or exits 1 for a run
 * whose arguments name `fails`.
 */
function heldOpenssl(t, { fails = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-certs-'));
  // createEgressCerts runs openssl with this process's environment.
  process.env = isolatedEnv(ownEnv);
  t.after(() => {
    process.env = ownEnv;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const gate = path.join(root, 'go');
  const openssl = path.join(root, 'openssl');
  fs.writeFileSync(openssl, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(gate)})) return;
  clearInterval(timer);
  if (${JSON.stringify(fails)} && args.includes(${JSON.stringify(fails)})) process.exit(1);
  for (const flag of ['-keyout', '-out']) if (args.includes(flag)) fs.writeFileSync(args[args.indexOf(flag) + 1], 'made');
}, 10);
`, { mode: 0o755 });
  const dir = path.join(root, 'egress');
  return { dir, certs: createEgressCerts({ dir, hosts: HOSTS, openssl }), release: () => fs.writeFileSync(gate, '') };
}

/** Whether `promise` is still pending after `ms`. */
async function pending(promise, ms = 150) {
  return Promise.race([promise.then(() => false), new Promise((resolve) => setTimeout(resolve, ms, true))]);
}

test('settled resolves at once when nothing is being made', async (t) => {
  const { certs, dir } = heldOpenssl(t);
  assert.equal(await certs.settled(), undefined);
  assert.equal(fs.existsSync(dir), false, 'and makes nothing itself');
});

test('settled waits for the authority being made', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { certs, dir, release } = heldOpenssl(t);
  const pem = certs.caPem();
  const settled = certs.settled();
  assert.equal(await pending(settled), true);
  release();
  await settled;
  assert.deepEqual(fs.readdirSync(dir).sort(), ['egress-ca.key', 'egress-ca.pem']);
  assert.equal(await pem, 'made');
  await certs.settled();
});

test('settled waits for every leaf being made, one asked for while it waits too', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { certs, dir, release } = heldOpenssl(t);
  const first = certs.leaf('github.com');
  const settled = certs.settled();
  assert.equal(await pending(settled), true);
  const second = certs.leaf('api.github.com');
  release();
  await settled;
  assert.deepEqual(fs.readdirSync(dir).sort(), ['egress-ca.key', 'egress-ca.pem'], 'no leaf file is left');
  assert.deepEqual(await Promise.all([first, second]), [{ key: 'made', cert: 'made' }, { key: 'made', cert: 'made' }]);
});

test('settled does not reject when the authority or a leaf failed, and whoever asked still hears why', async (t) => {
  t.mock.method(console, 'log', () => {});
  const ca = heldOpenssl(t, { fails: '-newkey' });
  const noCa = assert.rejects(ca.certs.caPem(), /certificate authority could not be made/);
  ca.release();
  await ca.certs.settled();
  await noCa;

  const leaf = heldOpenssl(t, { fails: '-CA' });
  const noLeaf = assert.rejects(leaf.certs.leaf('github.com'));
  leaf.release();
  await leaf.certs.settled();
  await noLeaf;
  assert.deepEqual(fs.readdirSync(leaf.dir).sort(), ['egress-ca.key', 'egress-ca.pem']);
});
