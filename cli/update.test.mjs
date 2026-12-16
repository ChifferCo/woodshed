import { isolatedEnv } from '../test/isolatedEnv.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { installation, mayCheck, startCheck, update } from './update.mjs';
import { main } from './woodshed.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const DAY = 24 * 60 * 60 * 1000;

// A local stand-in for where the installer got the CLI: its manifest and its tarballs, and what was asked of it.
async function releaseServer(t) {
  const files = new Map();
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const body = files.get(req.url);
    if (body === undefined) return res.writeHead(404).end();
    if (body === 'hang') return;
    res.writeHead(200).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { files, asked, base, manifest: `${base}/cli-latest.json` };
}

// A release as npm pack makes one: package/cli/woodshed.mjs, executable, saying which it is.
function tarball(dir, label) {
  const src = fs.mkdtempSync(path.join(dir, 'src-'));
  fs.mkdirSync(path.join(src, 'package/cli'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package/cli/woodshed.mjs'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(label)})\n`, { mode: 0o755 });
  const file = path.join(dir, `${label}.tgz`);
  execFileSync('tar', ['-czf', file, '-C', src, 'package']);
  return fs.readFileSync(file);
}

// The layout the installer leaves: releases/<sha256>/ with its install.json, and current pointing at it.
function installed(t, manifest, bytes) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prefix = path.join(home, 'cli');
  const digest = sha(bytes);
  const release = path.join(prefix, 'releases', digest);
  fs.mkdirSync(release, { recursive: true });
  execFileSync('tar', ['-xzf', '-', '-C', release, '--strip-components=1'], { input: bytes });
  fs.writeFileSync(path.join(release, 'install.json'), JSON.stringify({ sha256: digest, manifest }));
  fs.symlinkSync(release, path.join(prefix, 'current'));
  return { home, prefix, root: release, digest };
}

const failWith = (message, { status = 'error' } = {}) => Object.assign(new Error(message), { status });

test('only a CLI the installer put in place knows where to update from', (t) => {
  assert.equal(installation(), null, 'a checkout has no install.json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const one = installed(t, 'https://example.com/cli-latest.json', tarball(dir, 'one'));
  assert.deepEqual(installation(one.root), { prefix: one.prefix, release: one.root, sha256: one.digest, manifest: 'https://example.com/cli-latest.json' });
  const plain = installed(t, 'http://example.com/cli-latest.json', tarball(dir, 'two'));
  assert.equal(installation(plain.root), null, 'a manifest in the clear could hand over any release');
});

test('a run is checked only for a person at a terminal, never into --json, CI or update itself', () => {
  const run = { json: false, command: 'status', env: {}, isTerminal: true };
  assert.equal(mayCheck(run), true);
  assert.equal(mayCheck({ ...run, json: true }), false);
  assert.equal(mayCheck({ ...run, isTerminal: false }), false);
  assert.equal(mayCheck({ ...run, env: { CI: 'true' } }), false);
  assert.equal(mayCheck({ ...run, env: { WOODSHED_NO_UPDATE_CHECK: '1' } }), false);
  assert.equal(mayCheck({ ...run, command: 'update' }), false);
  assert.equal(mayCheck({ ...run, command: 'tunnel' }), false);
});

test('the check asks at most once a day, says a newer release is out once a day, and nothing when it is current', async (t) => {
  const site = await releaseServer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = tarball(dir, 'old');
  const here = installed(t, site.manifest, old);
  const newer = sha(tarball(dir, 'new'));
  let clock = Date.parse('2026-12-16T09:00:00Z');
  const now = () => clock;

  site.files.set('/cli-latest.json', JSON.stringify({ sha256: here.digest, url: `cli-releases/${here.digest}.tgz` }));
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'the latest already');
  assert.equal(site.asked.length, 1);

  site.files.set('/cli-latest.json', JSON.stringify({ sha256: newer, url: `cli-releases/${newer}.tgz` }));
  clock += 60_000;
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'asked already today');
  assert.equal(site.asked.length, 1);

  clock += DAY;
  assert.equal(await startCheck({ root: here.root, now }).notice(),
    `A newer woodshed CLI is out (you have ${here.digest.slice(0, 12)}, latest ${newer.slice(0, 12)}). Run woodshed update.`);
  assert.equal(site.asked.length, 2);
  clock += 60_000;
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'told already today');
  clock += DAY;
  assert.match(await startCheck({ root: here.root, now }).notice(), /A newer woodshed CLI is out/);
  assert.equal(site.asked.length, 3);
});

test('a check that fails, or hangs past its time, says nothing and is tried again only the next day', async (t) => {
  const site = await releaseServer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const here = installed(t, site.manifest, tarball(dir, 'old'));
  let clock = Date.parse('2026-12-16T09:00:00Z');
  const now = () => clock;

  site.files.set('/cli-latest.json', 'hang');
  const started = Date.now();
  assert.equal(await startCheck({ root: here.root, now, timeoutMs: 200 }).notice(), null);
  assert.ok(Date.now() - started < 2000, 'bounded by its timeout');
  site.files.set('/cli-latest.json', JSON.stringify({ sha256: 'f'.repeat(64), url: 'x.tgz' }));
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'not asked again the same day');
  assert.equal(site.asked.length, 1);

  clock += DAY;
  site.files.set('/cli-latest.json', '{"sha256": "not hex", "url": "x.tgz"}');
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'a manifest that does not read');
  clock += DAY;
  site.files.set('/cli-latest.json', JSON.stringify({ sha256: 'f'.repeat(64), url: 'http://example.com/x.tgz' }));
  assert.equal(await startCheck({ root: here.root, now }).notice(), null, 'a release in the clear is no release');
});

test('update installs the newer release as the installer does, and refuses one that fails its checksum', async (t) => {
  const site = await releaseServer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const here = installed(t, site.manifest, tarball(dir, 'old'));
  const next = tarball(dir, 'new');
  const digest = sha(next);
  site.files.set('/cli-latest.json', JSON.stringify({ sha256: digest, url: `cli-releases/${digest}.tgz` }));
  const run = () => spawnSync(process.execPath, [path.join(here.prefix, 'current/cli/woodshed.mjs')], { encoding: 'utf8' }).stdout.trim();
  assert.equal(run(), 'old');

  site.files.set(`/cli-releases/${digest}.tgz`, Buffer.concat([next, Buffer.from('tampered')]));
  await assert.rejects(update({ root: here.root, fail: failWith }), { status: 'checksum' });
  assert.equal(run(), 'old', 'a failed check changes nothing');
  assert.deepEqual(fs.readdirSync(here.prefix).filter((n) => n.startsWith('.install-')), [], 'its download is cleaned up');

  site.files.set(`/cli-releases/${digest}.tgz`, next);
  let told = null;
  const done = await update({ root: here.root, fail: failWith, onDownload: (host) => { told = host; } });
  assert.deepEqual(done, { status: 'updated', from: here.digest, to: digest, host: new URL(site.base).host });
  assert.equal(told, new URL(site.base).host);
  assert.equal(run(), 'new');
  assert.equal(fs.realpathSync(path.join(here.prefix, 'current')), path.join(here.prefix, 'releases', digest));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(here.prefix, 'current/install.json'), 'utf8')), { sha256: digest, manifest: site.manifest },
    'the new release updates from the same place');
  assert.ok(fs.existsSync(path.join(here.root, 'cli/woodshed.mjs')), 'the old release stays, for a command running from it');

  // The process that ran the update still runs from the old release: it reads what current is now.
  assert.equal((await update({ root: here.root, fail: failWith })).status, 'up-to-date');
  await assert.rejects(update({ fail: failWith }), { status: 'not-installed' });
});

test('woodshed update says old → new, and --json is one line with no notice', async (t) => {
  const site = await releaseServer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const here = installed(t, site.manifest, tarball(dir, 'old'));
  const next = tarball(dir, 'new');
  const digest = sha(next);
  site.files.set('/cli-latest.json', JSON.stringify({ sha256: digest, url: `${site.base}/cli-releases/${digest}.tgz` }));
  site.files.set(`/cli-releases/${digest}.tgz`, next);
  const io = () => {
    const out = { text: '', write: (s) => { out.text += s; } };
    return out;
  };

  let stdout = io();
  let stderr = io();
  assert.equal(await main(['update', '--json'], { stdout, stderr, env: isolatedEnv(), root: here.root }), 0);
  assert.deepEqual(stdout.text.trim().split('\n').map((l) => JSON.parse(l)), [{ event: 'updated', from: here.digest, to: digest }]);
  assert.equal(stderr.text, '');

  stdout = io();
  assert.equal(await main(['update'], { stdout, stderr: io(), env: isolatedEnv(), root: here.root }), 0);
  assert.equal(stdout.text, `The woodshed CLI is up to date (${digest.slice(0, 12)}).\n`);

  const fresh = installed(t, site.manifest, tarball(dir, 'older'));
  stdout = io();
  assert.equal(await main(['update'], { stdout, stderr: io(), env: isolatedEnv(), root: fresh.root }), 0);
  assert.equal(stdout.text, `Downloading the latest from ${new URL(site.base).host}… checksum ok\n✓ Updated ${fresh.digest.slice(0, 12)} → ${digest.slice(0, 12)}\n`);

  stdout = io();
  stderr = io();
  assert.equal(await main(['update', '--json'], { stdout, stderr, env: isolatedEnv() }), 3, 'from a checkout');
  assert.equal(JSON.parse(stdout.text).status, 'not-installed');
});
