// The settings' names (shared/envNames.mjs): each is read by its WOODSHED_ name alone. The names they had before the
// project was called Woodshed are no longer read: a console given one refuses to start, and nothing else names one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../console/config.mjs';
import { providerName } from '../providers/console.mjs';
import { SETTINGS, currentName, envValue, retiredNames } from '../shared/envNames.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// The prefix the settings had before the rename. Only what refuses it (shared/envNames.mjs, install.sh) and its tests name it.
const OLD_PREFIX = 'WOODSHED_CLOUD_';

// An AWS console's settings, as the base box's compose file gives them, and a few more.
const AWS_CONSOLE = {
  HOST: '127.0.0.1', PUBLIC_URL: 'https://woodshed.example', APP_DOMAIN: 'woodshed.example', HOSTS: '203.0.113.9',
  REQUIRE_SIGN_IN: '1', STATE_DIR: '/var/lib/woodshed', REPO: 'acme/app',
  PROJECTS: '[{"name":"app","repo":"acme/app","default":true},{"name":"web","repo":"acme/web"}]',
  DB_ENV_SECRETS: 'app-env', INSTALL_SECRETS: 'registry-token=REGISTRY_TOKEN', MAX_SESSIONS: '7',
  CONSOLE_NAME: 'Acme Woodshed', ACTIONS_WORKFLOWS: 'Deploy=deploy.yml', HOMES_BUCKET: 'homes', GITHUB_APP_ID: '12',
  GITHUB_APP_INSTALLATION_ID: '34', SESSION_API_HOST: '10.0.0.5', LAUNCHER: 'ecs', ECS_CLUSTER: 'c', ECS_TASK_DEFINITION: 't',
  ECS_SUBNETS: 'a,b', ECS_SECURITY_GROUP: 'sg', ECS_LOG_GROUP: 'lg', DATABASES: 'postgres,mongo',
  ECS_DB_ADMIN_TASK_DEFINITION: 'db', TUNNEL_POSTGRES: 'rds:5432', TUNNEL_MONGO: '10.0.0.5:27017', IDLE_HOURS: '2',
  LIFETIME_HOURS: '4', POLL_SECONDS: '60', FALLBACK_POLL_SECONDS: '600', LABEL: 'shed', TLS_ASK_PORT: '7699',
};
const named = (rename) => Object.fromEntries(Object.entries(AWS_CONSOLE).map(([name, value]) => [rename(name), value]));
const oldName = (name) => OLD_PREFIX + name;

test('a console given the old names refuses to start, naming each and its current name, never a value', (t) => {
  const warned = [];
  t.mock.method(console, 'warn', (...args) => warned.push(args));
  let refused = null;
  try { loadConfig(named(oldName), { readGhToken: false }); } catch (err) { refused = err; }
  assert.ok(refused, 'the old names alone do not start a console');
  for (const name of Object.keys(AWS_CONSOLE)) assert.ok(refused.message.includes(`${oldName(name)} is ${currentName(name)}`), oldName(name));
  assert.doesNotMatch(refused.message, /acme|registry-token|10\.0\.0\.5|203\.0\.113/, 'names only, never a value');
  assert.match(refused.message, /no longer read/);
  assert.notEqual(providerName(named(oldName)), 'aws', 'and nothing reads them meanwhile');
  for (const name of SETTINGS) assert.equal(envValue({ [oldName(name)]: 'x' }, name), undefined, oldName(name));
  assert.deepEqual(warned, []);
});

// What the review of the removal found: a console behind a proxy that required sign-in by the old name alone would
// have started open, its first visitor an admin. It refuses to start instead.
test('a console whose sign-in is set by an old name alone does not start open', () => {
  for (const env of [{ WOODSHED_CLOUD_REQUIRE_SIGN_IN: '1' }, { WOODSHED_CLOUD_TRUSTED_IDENTITY_SECRET: 's3cret-value' }, { WOODSHED_HOST: '127.0.0.1', WOODSHED_REQUIRE_SIGN_IN: '1', WOODSHED_CLOUD_GITHUB_APP_ID: '12' }]) {
    assert.throws(() => loadConfig(env, { readGhToken: false }), (err) => /no longer read/.test(err.message) && !err.message.includes('s3cret-value'), JSON.stringify(Object.keys(env)));
  }
  assert.deepEqual(retiredNames({ WOODSHED_CLOUD_PORT: '1', WOODSHED_PORT: '2', WOODSHED_CLOUD_UNSET: undefined }), ['WOODSHED_CLOUD_PORT']);
});

// What the review found next: Terraform wrote every setting under both names into a base box's compose file until its
// next apply, and a console-only redeploy brings the new image to that file first. Nothing is lost there, since the
// current name is read, so the console starts, says the old names once, and gets what the current names give.
test('a console given both names of each setting, as an older base box compose file gives them, starts as with the current alone', () => {
  const both = loadConfig({ ...named(oldName), ...named(currentName) }, { readGhToken: false });
  assert.deepEqual(both, loadConfig(named(currentName), { readGhToken: false }));
  // An old name whose current one is set is ignored, whatever its value; one whose current name is unset still refuses.
  assert.equal(loadConfig({ ...named(currentName), [oldName('MAX_SESSIONS')]: '99' }, { readGhToken: false }).maxRunning, 7);
  const withoutIdle = named(currentName);
  delete withoutIdle.WOODSHED_IDLE_HOURS;
  assert.throws(() => loadConfig({ ...withoutIdle, WOODSHED_CLOUD_IDLE_HOURS: '9', WOODSHED_CLOUD_REQUIRE_SIGN_IN: '1' }, { readGhToken: false }),
    (err) => err.message.includes('WOODSHED_CLOUD_IDLE_HOURS is WOODSHED_IDLE_HOURS') && !err.message.includes('REQUIRE_SIGN_IN is'));
});

// The base box's compose file as origin/main's Terraform wrote it, rendered, as the console reads it.
test('the compose file the previous Terraform wrote starts the console', () => {
  let stack;
  try { stack = execFileSync('git', ['show', 'origin/main:providers/aws/terraform/baseBoxStack.sh.tftpl'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return; }
  const loop = /\n%\{ for prefix in \["WOODSHED_", "WOODSHED_CLOUD_"\] ~\}\n([^]*?)\n%\{ endfor ~\}\n/.exec(stack);
  if (!loop) return; // origin/main no longer has the loop once this has merged
  const env = {};
  for (const prefix of ['WOODSHED_', 'WOODSHED_CLOUD_']) {
    for (const line of loop[1].split('\n')) {
      const m = /^ {6}- (?:\$\{jsonencode\(")?(?:\$\{prefix\}([A-Z0-9_]+)|\$\{prefix == "WOODSHED_" \? "([A-Z0-9_]+)" : "([A-Z0-9_]+)"\})=/.exec(line);
      if (!m) continue;
      const key = m[1] ? prefix + m[1] : (prefix === 'WOODSHED_' ? m[2] : m[3]);
      env[key] = 'x';
    }
  }
  const values = { ...env };
  for (const key of Object.keys(values)) values[key] = { WOODSHED_PORT: '7690', WOODSHED_MAX_SESSIONS: '3', WOODSHED_CLOUD_PORT: '7690', WOODSHED_CLOUD_MAX_SESSIONS: '3' }[key] ?? AWS_CONSOLE[key.replace(/^WOODSHED_(CLOUD_)?/, '').replace('INSTALL_SECRET_PAIRS', 'INSTALL_SECRETS')] ?? '';
  assert.ok(Object.keys(values).some((k) => k.startsWith(OLD_PREFIX)), 'the old file has the old names');
  assert.doesNotThrow(() => loadConfig(values, { readGhToken: false }));
});

test('with the current names alone a console starts as it did', () => {
  const config = loadConfig(named(currentName), { readGhToken: false });
  assert.equal(config.maxRunning, 7);
  assert.equal(providerName(named(currentName)), 'aws');
});

test('nothing in the repo names a setting by its old prefix', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const ignoredHere = new Set([path.relative(ROOT, import.meta.filename), 'test/install.test.mjs', 'shared/envNames.mjs', 'install.sh']);
  const found = [];
  for (const file of files) {
    if (ignoredHere.has(file) || !fs.existsSync(path.join(ROOT, file))) continue;
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const names = [...text.matchAll(/WOODSHED_CLOUD_[A-Z0-9_]*/g)].map((m) => m[0]);
    if (names.length) found.push(`${file}: ${[...new Set(names)].join(', ')}`);
  }
  assert.deepEqual(found, []);
});

test('every setting the console reads is in the list, by its name without the prefix', () => {
  const sources = execFileSync('git', ['ls-files', '*.mjs'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const read = new Set();
  for (const file of sources) {
    for (const m of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/envValue\([\w.]+, '([A-Z0-9_]+)'\)/g)) read.add(m[1]);
  }
  assert.deepEqual([...read].filter((name) => !SETTINGS.includes(name)), []);
  assert.ok(read.size > 40);
});

test('the base box gives the console each setting once, under its current name', () => {
  const stack = fs.readFileSync(path.join(ROOT, 'providers/aws/terraform/baseBoxStack.sh.tftpl'), 'utf8');
  const block = /\n {2}console:\n[^]*?\n {4}environment:\n([^]*?)\n {4}volumes:/.exec(stack);
  assert.ok(block, 'the console\'s environment');
  const names = block[1].split('\n').flatMap((line) => {
    const m = /^ {6}- (?:\$\{jsonencode\(")?(WOODSHED_[A-Z0-9_]+)=/.exec(line);
    return m ? [m[1]] : [];
  });
  const settings = names.map((n) => SETTINGS.find((name) => currentName(name) === n)).filter(Boolean);
  assert.ok(settings.length > 25);
  assert.equal(new Set(names).size, names.length, 'each once');
  assert.ok(settings.includes('INSTALL_SECRETS') && settings.includes('REPO'));
});
