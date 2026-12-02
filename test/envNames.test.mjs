// The settings' names (shared/envNames.mjs): each is read by its WOODSHED_ name alone. The names they had before the
// project was called Woodshed are no longer read, and nothing in the repo names one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../console/config.mjs';
import { providerName } from '../providers/console.mjs';
import { SETTINGS, currentName, envValue } from '../shared/envNames.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// The prefix the settings had before the rename. Only the tests that it is ignored name it: this file and install.sh's.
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

test('a console given the old names alone runs as if none were set, and says nothing of them', (t) => {
  const warned = [];
  t.mock.method(console, 'warn', (...args) => warned.push(args));
  const old = loadConfig(named(oldName), { readGhToken: false });
  assert.deepEqual(old, loadConfig({}, { readGhToken: false }));
  assert.notDeepEqual(old, loadConfig(named(currentName), { readGhToken: false }), 'the current names do set them');
  assert.notEqual(providerName(named(oldName)), 'aws');
  for (const name of SETTINGS) assert.equal(envValue({ [oldName(name)]: 'x' }, name), undefined, oldName(name));
  assert.deepEqual(warned, []);
});

test('with both names set, the current one is the one read', () => {
  const config = loadConfig({ ...named(currentName), [oldName('MAX_SESSIONS')]: '99' }, { readGhToken: false });
  assert.equal(config.maxRunning, 7);
});

test('nothing in the repo names a setting by its old prefix', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const ignoredHere = new Set([path.relative(ROOT, import.meta.filename), 'test/install.test.mjs']);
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
