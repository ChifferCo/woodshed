import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolatedEnv } from './isolatedEnv.mjs';

import { buildCodebaseMap, extractImports } from '../shared/review/codebaseMap.mjs';

const AUTHOR = ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false'];

function makeTempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-cmap-test-'));
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: isolatedEnv() });
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  execFileSync('git', [...AUTHOR, '-C', dir, 'add', '-A'], { env: isolatedEnv() });
  execFileSync('git', [...AUTHOR, '-C', dir, 'commit', '-q', '-m', 'init'], { env: isolatedEnv() });
  return dir;
}

test('extractImports parses JS/TS, Python, Go, Rust, CSS and shell local imports', () => {
  const js = extractImports('src/a.mjs', `
    import './setup.mjs';
    import { x } from './b.mjs';
    export * from '../shared/c';
    const d = require('./d.cjs');
    // import { ignored } from './commented.mjs';
    import pkg from 'node:fs';
  `);
  assert.deepEqual(js.sort(), ['../shared/c', './b.mjs', './d.cjs', './setup.mjs']);

  const py = extractImports('pkg/a.py', `
    from .helper import run
    import pkg.db as db
  `);
  assert.ok(py.includes('py:.helper'));
  assert.ok(py.includes('py:pkg.db'));

  const rs = extractImports('src/lib.rs', `
    pub mod router;
    use crate::store::Item;
  `);
  assert.ok(rs.includes('rs-mod:router'));
  assert.ok(rs.includes('rs-use:crate::store::Item'));
});

test('buildCodebaseMap scans whole repo, promotes src/* modules, extracts cross-module edges and overlays diff (including deleted files)', async (t) => {
  const cfgRel = ['..', '..', 'config', 'webhooks.json'].join('/');
  const dir = makeTempRepo({
    '.gitignore': 'ignored.mjs\n',
    'README.md': '# Repo\n',
    'config/webhooks.json': '{ "timeoutMs": 5000 }\n',
    'src/api/server.mjs': "import { deliver } from '../webhooks/deliver.mjs';\nexport const run = () => deliver();\n",
    'src/webhooks/deliver.mjs': `import cfg from '${cfgRel}' with { type: 'json' };\nimport { retry } from './retry.mjs';\nexport function deliver() { return [cfg, retry()]; }\n`,
    'src/webhooks/retry.mjs': 'export function retry() { return 1; }\n',
    'src/db/pool.mjs': 'export const pool = {};\n',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Ignored file must not appear on the map.
  fs.writeFileSync(path.join(dir, 'ignored.mjs'), 'export const nope = 1;\n');

  const diffFiles = [
    { path: 'src/webhooks/deliver.mjs', status: 'modified', additions: 14, deletions: 3, hunks: [{}, {}] },
    { path: 'src/webhooks/retry.mjs', status: 'added', additions: 20, deletions: 0, hunks: [{}] },
    { path: 'src/webhooks/old.mjs', status: 'deleted', additions: 0, deletions: 18, hunks: [{}] },
  ];

  const map = await buildCodebaseMap({ rootDir: dir, diffFiles });
  const modIds = map.modules.map((m) => m.id).sort();
  assert.deepEqual(modIds, ['(root)', 'config', 'src/api', 'src/db', 'src/webhooks']);
  assert.equal(map.changedFiles, 3);
  assert.equal(map.truncated, false);

  const webhooks = map.modules.find((m) => m.id === 'src/webhooks');
  assert.equal(webhooks.changedCount, 3);
  assert.equal(webhooks.addedCount, 1);
  assert.equal(webhooks.modifiedCount, 1);
  assert.equal(webhooks.deletedCount, 1);
  assert.equal(webhooks.additions, 34);
  assert.equal(webhooks.deletions, 21);
  assert.ok(webhooks.files.some((f) => f.path === 'src/webhooks/old.mjs' && f.status === 'deleted'));

  // Ignored file excluded.
  const allPaths = map.modules.flatMap((m) => m.files.map((f) => f.path));
  assert.equal(allPaths.includes('ignored.mjs'), false);

  // Module-to-module edges: src/api -> src/webhooks and src/webhooks -> config.
  const edgePairs = map.moduleEdges.map((e) => `${e.from}->${e.to}:${e.touchesChange}`);
  assert.ok(edgePairs.includes('src/api->src/webhooks:true'), edgePairs.join(', '));
  assert.ok(edgePairs.includes('src/webhooks->config:true'), edgePairs.join(', '));

  // File-to-file edge within src/webhooks too.
  assert.ok(map.fileEdges.some((e) => e.from === 'src/webhooks/deliver.mjs' && e.to === 'src/webhooks/retry.mjs'));

  // Every module gets a human-readable summary.
  for (const m of map.modules) assert.equal(typeof m.summary, 'string');
  const cfg = map.modules.find((m) => m.id === 'config');
  assert.match(cfg.summary, /Configuration files/);
});

test('buildCodebaseMap extracts module summaries from README.md and entrypoint comments', async (t) => {
  const dir = makeTempRepo({
    'session/README.md': '# The session image\n\nOne image holds everything a session needs except the databases.\n',
    'session/entrypoint.sh': '#!/bin/sh\necho hi\n',
    'worker/index.mjs': '// Runs background webhook jobs with retries.\nexport function start() {}\n',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const map = await buildCodebaseMap({ rootDir: dir, diffFiles: [] });
  const session = map.modules.find((m) => m.id === 'session');
  const worker = map.modules.find((m) => m.id === 'worker');
  assert.match(session.summary, /The session image/);
  assert.match(session.summary, /everything a session needs/);
  assert.equal(worker.summary, 'Runs background webhook jobs with retries.');
});

test('buildCodebaseMap refuses symlinks and symlinked parent directories outside the worktree', async (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-cmap-outside-'));
  const sentinel = 'OUTSIDE_WORKTREE_SENTINEL_948271';
  fs.writeFileSync(path.join(outside, 'secret.md'), `# Private\n\n${sentinel}\n`, 'utf8');
  fs.writeFileSync(path.join(outside, 'README.md'), `# Escaped dir\n\n${sentinel}\n`, 'utf8');

  const dir = makeTempRepo({
    'docs/guide.md': '# Guide\n',
    'src/ok/README.md': '# Webhooks\n\nDelivers signed webhook events safely.\n',
    'src/ok/index.mjs': 'export const ok = true;\n',
  });
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  // Tracked symlinked README pointing outside the checkout.
  fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'docs', 'README.md'));
  // Tracked symlinked parent directory pointing outside the checkout.
  fs.symlinkSync(outside, path.join(dir, 'linked'));
  execFileSync('git', [...AUTHOR, '-C', dir, 'add', 'docs/README.md', 'linked'], { env: isolatedEnv() });
  execFileSync('git', [...AUTHOR, '-C', dir, 'commit', '-q', '-m', 'add symlinks'], { env: isolatedEnv() });

  const map = await buildCodebaseMap({
    rootDir: dir,
    diffFiles: [
      { path: 'docs/README.md', status: 'added', additions: 1, deletions: 0, hunks: [{}] },
      { path: 'linked/README.md', status: 'modified', additions: 1, deletions: 0, hunks: [{}] },
    ],
  });

  const serialized = JSON.stringify(map);
  assert.equal(serialized.includes(sentinel), false, 'outside-worktree symlink text must never appear in map output');

  const okMod = map.modules.find((m) => m.id === 'src/ok');
  assert.ok(okMod);
  assert.match(okMod.summary, /Delivers signed webhook events safely/);
});

test('buildCodebaseMap preserves every changed file when diff exceeds maxFiles', async (t) => {
  const dir = makeTempRepo({
    'src/a.mjs': 'export const a = 1;\n',
    'src/b.mjs': 'export const b = 2;\n',
    'src/c.mjs': 'export const c = 3;\n',
    'src/d.mjs': 'export const d = 4;\n',
    'src/u1.mjs': 'export const u1 = 1;\n',
    'src/u2.mjs': 'export const u2 = 2;\n',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const diffFiles = [
    { path: 'src/a.mjs', status: 'modified', additions: 2, deletions: 1, hunks: [{}] },
    { path: 'src/b.mjs', status: 'modified', additions: 2, deletions: 1, hunks: [{}] },
    { path: 'src/c.mjs', status: 'modified', additions: 2, deletions: 1, hunks: [{}] },
    { path: 'src/d.mjs', status: 'modified', additions: 2, deletions: 1, hunks: [{}] },
  ];

  const map = await buildCodebaseMap({ rootDir: dir, diffFiles, maxFiles: 3 });
  const paths = map.modules.flatMap((m) => m.files.map((f) => f.path)).sort();
  assert.equal(map.truncated, true);
  assert.deepEqual(paths, ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs']);
});

test('buildCodebaseMap splits a folder holding most of the repo level after level, most-changed first', async (t) => {
  const files = {};
  const add = (dir, n) => { for (let i = 0; i < n; i++) files[`${dir}/f${i}.mjs`] = `export const v${i} = ${i};\n`; };
  add('server/src/components/jobs/queue/main', 20);
  add('server/src/components/jobs/queue/other', 20);
  add('server/src/components/jobs/handlers/email', 12);
  add('server/src/components/billing', 30);
  add('server/src/api', 25);
  add('server/src/utils/tiny', 2);
  add('server/src', 3);
  add('server/testing', 10);
  add('worker/models', 4);
  const dir = makeTempRepo(files);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const diffFiles = [0, 1, 2].map((i) => ({
    path: `server/src/components/jobs/queue/main/f${i}.mjs`, status: 'modified', additions: 3, deletions: 1, hunks: [{}],
  }));
  const map = await buildCodebaseMap({ rootDir: dir, diffFiles });
  const modIds = map.modules.map((m) => m.id).sort();
  assert.deepEqual(modIds, [
    'server/src',
    'server/src/api',
    'server/src/components/billing',
    'server/src/components/jobs/handlers/email',
    'server/src/components/jobs/queue/main',
    'server/src/components/jobs/queue/other',
    'server/testing',
    'worker/models',
  ]);
  const main = map.modules.find((m) => m.id === 'server/src/components/jobs/queue/main');
  assert.equal(main.changedCount, 3);
  assert.equal(main.group, 'server');
  // A two-file leaf folder stays folded into its parent.
  const src = map.modules.find((m) => m.id === 'server/src');
  assert.ok(src.files.some((f) => f.name === 'utils/tiny/f0.mjs'), src.files.map((f) => f.name).join(', '));
});

test('buildCodebaseMap keeps to its module budget on a wide repo', async () => {
  const { pickModuleDirs } = await import('../shared/review/codebaseMap.mjs');
  const entries = [];
  for (let a = 0; a < 12; a++) {
    for (let b = 0; b < 12; b++) {
      for (let i = 0; i < 5; i++) entries.push({ path: `top${a}/sub${b}/f${i}.mjs`, changed: a === 3 && i === 0 });
    }
  }
  const modules = new Set(pickModuleDirs(entries, 20).values());
  assert.equal(modules.size, 20);
  // The changed folder gets split before the others.
  assert.ok([...modules].filter((m) => m.startsWith('top3/')).length >= 8, [...modules].join(', '));
});

test('pickModuleDirs splits the change\'s folder before unchanged ones that sort first, and collapses a one-file pass-through', async () => {
  const { pickModuleDirs } = await import('../shared/review/codebaseMap.mjs');
  const entries = [];
  for (let a = 0; a < 40; a++) for (let i = 0; i < 5; i++) entries.push({ path: `lib/m${String(a).padStart(2, '0')}/f${i}.mjs`, changed: false });
  for (const name of ['api', 'auth', 'db']) entries.push({ path: `src/${name}/a.mjs`, changed: false });
  for (let i = 0; i < 3; i++) entries.push({ path: `src/webhooks/f${i}.mjs`, changed: true });
  entries.push({ path: 'worker/models/deep/one.mjs', changed: false });
  const modules = new Set(pickModuleDirs(entries).values());
  assert.ok(modules.has('src/webhooks'), [...modules].join(', '));
  assert.ok(modules.size <= 32, String(modules.size));
  assert.ok(modules.has('worker/models/deep'), [...modules].join(', '));
});
