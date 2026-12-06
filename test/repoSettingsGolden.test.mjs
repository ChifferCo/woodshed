import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadProject } from '../shared/project.mjs';
import { instructionsText } from '../shared/repoSettings.mjs';
import { parseYaml } from '../shared/yamlLite.mjs';

// Golden files: the env files a session wrote, byte for byte, before env files had defaults or repo settings, for a
// project file of several apps (__fixtures__/repoSettings/multiApp.project.yaml) and project.reference.yaml. A project
// file that uses neither must keep writing exactly these. UPDATE_GOLDEN=1 writes them again from the code as it is: do
// that only for a change that means to change what every session writes, and say so in its pull request.
const WOODSHED = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(import.meta.dirname, '__fixtures__/repoSettings');
const PROJECT_MJS = path.join(WOODSHED, 'shared/project.mjs');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

const REFERENCE = fs.readFileSync(path.join(WOODSHED, 'project.reference.yaml'), 'utf8');

// The reference as a file from before `defaults` was a field: the same, with its env file's defaults taken out.
function withoutDefaults(text) {
  const raw = parseYaml(text);
  for (const file of raw.envFiles) delete file.defaults;
  return JSON.stringify(raw);
}

const PROJECTS = {
  multiApp: fs.readFileSync(path.join(FIXTURES, 'multiApp.project.yaml'), 'utf8'),
  reference: withoutDefaults(REFERENCE),
  sharedSecret: fs.readFileSync(path.join(FIXTURES, 'sharedSecret.project.yaml'), 'utf8'),
};

// What the entrypoint has exported by the time it writes the env files: the databases', a shared service's and the app's.
const SESSION_ENV = {
  PGHOST: '10.0.1.5', PGPASSWORD: 'session-password', PGDATABASE: 'woodshed__0a1b2c3d',
  PG_URL: 'postgres://woodshed__0a1b2c3d:session-password@10.0.1.5:5432/woodshed__0a1b2c3d',
  MONGODB_URI: 'mongodb://10.0.1.6:27017/woodshed__0a1b2c3d', SESSION_APP_URL: 'https://0a1b2c3d.app.example',
};
// The installation's text for each env file, by its key, as the console's repo settings hold it: comments, a blank
// line, a quoted value over several lines, and no newline at the end.
const INSTALLATION = {
  'api-env': '# The api\'s shared values\nAUTH_DOMAIN=example.test\nAUTH_CLIENT_ID=abc123\n\nPRIVATE_KEY="-----BEGIN TEST KEY-----\nnot-a-real-key\n-----END TEST KEY-----"\nPORT=8000',
  'store-env': 'PUBLIC_AUTH_DOMAIN=example.test\nPUBLIC_FEATURE_PREVIEW=false\n',
  'app-env': '# Shared by the api and the worker\nLOG_LEVEL=info\nPORT=8000',
};
const OWN = { 'api-env': 'AUTH_CLIENT_ID=mine\nLOG_LEVEL=debug', 'store-env': 'PUBLIC_FEATURE_PREVIEW=false', 'app-env': 'LOG_LEVEL=debug' };

// The console's repo settings answer, as the session hands it over in REPO_SETTINGS_FILE.
const ANSWER_NONE = { project: 'app', envFiles: {}, instructions: { installation: null, personal: null }, personalFor: null };
function answer({ own }) {
  const keys = [...new Set([...Object.keys(INSTALLATION), ...(own ? Object.keys(OWN) : [])])];
  return {
    ...ANSWER_NONE, personalFor: own ? 'octocat' : null,
    envFiles: Object.fromEntries(keys.map((key) => [key, { installation: INSTALLATION[key] ?? null, personal: own ? OWN[key] ?? null : null }])),
  };
}

// No repo settings at all; the installation's (a shared session); and a private session's, with its owner's lines. The
// golden files were written when the last two came from the env files' Terraform secrets: the files are the same bytes
// from repo settings, though the line printed about them is repo settings' own, so only the files are compared there.
const SCENARIOS = {
  bare: { env: SESSION_ENV, settings: null },
  shared: { env: { ...SESSION_ENV, S3_ENDPOINT: 'http://10.0.1.7:4566' }, settings: answer({ own: false }) },
  private: { env: SESSION_ENV, settings: answer({ own: true }) },
};

const roots = [];
after(() => roots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/**
 * Runs `project.mjs write-env-files` on a checkout holding `text`, and returns what it printed and every file it wrote.
 * With `settings`, the console's repo settings answer, as the session hands it over in REPO_SETTINGS_FILE.
 */
function writeEnvFilesFor(text, env, settings = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-golden-'));
  roots.push(dir);
  fs.mkdirSync(path.join(dir, '.woodshed'));
  fs.writeFileSync(path.join(dir, '.woodshed/project.yaml'), text);
  const file = path.join(dir, 'repo-settings.json');
  if (settings) fs.writeFileSync(file, JSON.stringify(settings));
  const printed = execFileSync('node', [PROJECT_MJS, 'write-env-files'], { encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: dir, ...env, ...(settings && { REPO_SETTINGS_FILE: file }) } });
  // Each file the project file names, in its order: what the line prints, without parsing it.
  const files = loadProject(dir).envFiles.map((f) => f.path);
  return [`printed: ${printed}`, ...files.map((file) => `==> ${file} <==\n${fs.readFileSync(path.join(dir, file), 'utf8')}`)].join('');
}

const filesOf = (written) => written.slice(written.indexOf('==> '));
// The whole output with no repo settings, which UPDATE_GOLDEN=1 may write again; the files alone with them.
function assertGolden(written, golden, settings, message) {
  if (!settings) return assert.equal(written, fs.readFileSync(golden, 'utf8'), message);
  return assert.equal(filesOf(written), filesOf(fs.readFileSync(golden, 'utf8')), message);
}

for (const [name, text] of Object.entries(PROJECTS)) {
  for (const [scenario, { env, settings }] of Object.entries(SCENARIOS)) {
    test(`${name}'s env files, ${scenario}, are written byte for byte as before env files had defaults`, () => {
      const golden = path.join(FIXTURES, `${name}.${scenario}.env.txt`);
      const written = writeEnvFilesFor(text, env, settings);
      if (UPDATE && !settings) fs.writeFileSync(golden, written);
      assertGolden(written, golden, settings);
      assert.doesNotMatch(written, /WARNING/);
    });
  }
}

// `lines` is the deprecated name of `overrides`: a project file written either way writes the same bytes.
function renamed(text, from, to) {
  return text.replace(new RegExp(`^(\\s+)${from}:`, 'gm'), `$1${to}:`).replaceAll(`"${from}":`, `"${to}":`);
}
for (const [name, text] of Object.entries(PROJECTS)) {
  const [from, to] = /^\s+lines:|"lines":/m.test(text) ? ['lines', 'overrides'] : ['overrides', 'lines'];
  test(`${name}'s env files are written byte for byte the same with ${from} renamed ${to}`, () => {
    assert.notEqual(renamed(text, from, to), text, `${name} has ${from} to rename`);
    for (const [scenario, { env, settings }] of Object.entries(SCENARIOS)) {
      assertGolden(writeEnvFilesFor(renamed(text, from, to), env, settings), path.join(FIXTURES, `${name}.${scenario}.env.txt`), settings, scenario);
    }
  });
}

// A session asking a console that keeps no repo settings for the project (every key absent) writes what one with no
// answer at all writes: the repo's defaults and the overrides, nothing else.
for (const [name, text] of Object.entries(PROJECTS)) {
  for (const [scenario, { env }] of Object.entries(SCENARIOS)) {
    test(`${name}'s env files, ${scenario}, are the same from repo settings with nothing in them as with none`, () => {
      const none = writeEnvFilesFor(text, env, { ...ANSWER_NONE, personalFor: scenario === 'private' ? 'octocat' : null });
      assert.equal(filesOf(none), filesOf(writeEnvFilesFor(text, env)));
      assert.doesNotMatch(none, /WARNING/);
    });
  }
}

// With its defaults, the reference's file starts with them, under their own header, and the rest is as before.
for (const [scenario, { env, settings }] of Object.entries(SCENARIOS)) {
  test(`the reference's env file, ${scenario}, starts with its defaults and is otherwise as before`, () => {
    const golden = path.join(FIXTURES, `referenceWithDefaults.${scenario}.env.txt`);
    const written = writeEnvFilesFor(REFERENCE, env, settings);
    if (UPDATE && !settings) fs.writeFileSync(golden, written);
    assertGolden(written, golden, settings);
    const before = fs.readFileSync(path.join(FIXTURES, `reference.${scenario}.env.txt`), 'utf8');
    const defaults = '# From the repo (.woodshed/project.yaml)\nLOG_LEVEL=info\nFEATURE_SEARCH=false';
    const [printed, file] = written.split('==> api/.env <==\n');
    const [printedBefore, fileBefore] = before.split('==> api/.env <==\n');
    if (!settings) assert.equal(printed, printedBefore.replace(' bytes', ' bytes, defaults: 2'), 'the log line counts them');
    else assert.match(printed, /defaults: 2/, 'the log line counts them');
    assert.equal(file, fileBefore.startsWith('\n\n') ? `${defaults}${fileBefore}` : `${defaults}\n\n# From this installation\n${fileBefore}`);
  });
}

// The rules: the entrypoint's own writeRules, run on the project of several apps, is what a session gets with no repo
// settings, and instructionsText with none of them gives it back byte for byte.
const ENTRYPOINT = fs.readFileSync(path.join(WOODSHED, 'session/entrypoint.sh'), 'utf8');

function fn(name) {
  const at = ENTRYPOINT.indexOf(`\n${name}() {`);
  assert.ok(at >= 0, `${name} is in entrypoint.sh`);
  return ENTRYPOINT.slice(at + 1, ENTRYPOINT.indexOf('\n}\n', at) + 2);
}

function writeRules(kind) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-golden-rules-'));
  roots.push(repo);
  fs.mkdirSync(path.join(repo, '.woodshed'));
  fs.writeFileSync(path.join(repo, '.woodshed/project.yaml'), PROJECTS.multiApp);
  for (const file of ['rules.md', 'setup.md']) fs.copyFileSync(path.join(FIXTURES, file), path.join(repo, '.woodshed', file));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-golden-tmp-'));
  roots.push(tmp);
  const script = [
    'set -euo pipefail', 'log() { echo "[woodshed] $*"; }', 'die() { log "ERROR: $*"; exit 1; }',
    'project() { node "$SHARED_DIR/project.mjs" "$@"; }', fn('leaveOutConsoleLinks'), fn('readProjectFrom'), fn('appRules'), fn('planFirstRule'), fn('writeRules').replaceAll('/tmp/', `${tmp}/`), 'writeRules',
  ].join('\n');
  execFileSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, SESSION_DIR: path.join(WOODSHED, 'session'), SHARED_DIR: path.join(WOODSHED, 'shared'), REPO_DIR: repo,
      SESSION_KIND: kind, BRANCH: 'woodshed/fix-export', DEFAULT_BRANCH: 'main', STARTED_BY: 'octocat', SESSION_URL: 'https://console.example/s/0a1b2c3d',
    },
  });
  return fs.readFileSync(path.join(tmp, 'woodshed-rules.md'), 'utf8');
}

for (const kind of ['shared', 'private']) {
  test(`a ${kind} session's rules with no repo settings are byte for byte the entrypoint's`, () => {
    const rules = writeRules(kind);
    assert.match(rules, /Run `make check` before every push/, 'the repo\'s rules are in it');
    assert.match(rules, /several apps/, 'and its apps');
    for (const none of [{}, { installation: '', personal: '' }, { installation: '\n', personal: '  \n' }, { personal: 'Mine.', login: null }]) {
      assert.equal(instructionsText({ rules, repoRules: true, repo: 'acme/app', ...none }), rules, JSON.stringify(none));
    }
    const layered = instructionsText({ rules, repoRules: true, repo: 'acme/app', installation: 'Use pnpm.', personal: 'Answer briefly.', login: 'octocat' });
    assert.ok(layered.startsWith(rules), 'the layers come after everything a session gets today, which is unchanged');
  });
}
