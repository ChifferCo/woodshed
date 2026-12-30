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
  for (const name of ['displayStatus', 'isLive', 'isPaused', 'isResumable', 'GROUPS', 'group', 'isQuestion', 'askerOf', 'inMine', 'inEveryone', 'needsYou', 'mineZone', 'asksPerson', 'isPullCheck', 'isUnassigned', 'latestPullChecks', 'railGroups', 'groupCounts']) {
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

test('Everyone lists every shared session but a question the person asked in Slack, which is on their Mine', () => {
  const ask = { kind: 'ask', owner: null, startedBy: 'slack:U1', assignee: null, openTo: 'allen' };
  const cases = [
    [{ owner: 'allen' }, false, 'your private session'],
    [{ owner: 'mia' }, false, 'someone else\'s private session'],
    [{ owner: null, assignee: null }, true, 'one nobody has'],
    [{ owner: null, startedBy: 'allen', assignee: 'allen' }, true, 'one you have is on Mine and Everyone alike'],
    [{ owner: null, trigger: 'review' }, true, 'a review the console ran'],
    [ask, false, 'your own question'],
    [{ ...ask, openTo: 'mia' }, true, 'someone else\'s question'],
  ];
  for (const [s, listed, why] of cases) assert.equal(status.inEveryone(s, 'allen'), listed, why);
  assert.equal(status.inEveryone(ask, null), true, 'with nobody signed in, no question is theirs');
});

test('Unassigned is a shared session nobody has with something left to do', () => {
  const shared = { owner: null, assignee: null, kind: 'pr', trigger: 'label', status: 'running', state: 'working' };
  const stopped = { ...shared, status: 'stopped', state: null, kept: true };
  const cases = [
    [shared, true, 'at work'],
    [{ ...shared, assignee: 'mia' }, false, 'someone has it'],
    [{ ...shared, owner: 'mia' }, false, 'private'],
    [{ ...shared, kind: 'ask' }, false, 'a question from Slack'],
    [{ ...shared, trigger: 'qa' }, false, 'a QA run'],
    [{ ...shared, kind: 'task', trigger: 'workflow' }, false, 'a workflow\'s run'],
    [stopped, true, 'paused, and kept to resume'],
    [{ ...stopped, slackPostedAt: '2026-07-01T10:00:00Z' }, false, 'finished: its pull request is in Slack'],
    [{ ...stopped, prClosedAt: '2026-07-01T10:00:00Z', prMerged: true }, false, 'merged'],
    [{ ...stopped, kept: false }, false, 'ended: nothing of it is kept'],
  ];
  for (const [s, unassigned, why] of cases) assert.equal(status.isUnassigned(s), unassigned, why);
});
