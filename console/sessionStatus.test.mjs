// The status rules (public/sessionStatus.cjs) as the pages have them: common.js hands on that file's own functions, so
// the rail and any other client that imports the file cannot come to differ. The rules themselves are tested through
// the pages (railStatus, railMine, railGroups).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const status = require('./public/sessionStatus.cjs');

test('common.js hands on the shared rules, and keeps none of its own', () => {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: status, WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const source = fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, { window, console, document: { addEventListener() {}, createElement: () => ({}) }, matchMedia: () => ({}), fetch: () => new Promise(() => {}) });
  for (const name of ['displayStatus', 'isLive', 'isPaused', 'isResumable', 'GROUPS', 'group', 'isQuestion', 'askerOf', 'inMine', 'needsYou', 'mineZone', 'isPullCheck', 'latestPullChecks']) {
    assert.equal(window.Woodshed[name], status[name], name);
  }
});

test('an agent that exited is named: another one than claude by its own name', () => {
  assert.equal(status.displayStatus({ status: 'running', state: 'not-running' }).word, 'claude exited');
  assert.equal(status.displayStatus({ status: 'running', state: 'not-running', options: { agent: 'codex' } }).word, 'codex exited');
});

test('a workflow\'s run is kept apart as a review or QA run is, the last ended of each workflow', () => {
  const run = (id, file, createdAt, status_ = 'stopped') => ({ id, project: 'p', number: null, trigger: 'workflow', status: status_, createdAt, workflow: { file } });
  const runs = [run('a', 'qa.yml', '2026-12-01T00:00:00Z'), run('b', 'qa.yml', '2026-12-02T00:00:00Z'), run('c', 'nightly.yml', '2026-12-01T00:00:00Z'), run('d', 'qa.yml', '2026-12-03T00:00:00Z', 'running')];
  assert.ok(runs.every(status.isPullCheck));
  assert.deepEqual(status.latestPullChecks(runs).map((s) => s.id), ['b', 'c', 'd']);
});
