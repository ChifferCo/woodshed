// Which pull requests a card's ↻ Prepare review context prepares the Review of (public/common.js, greenPulls): the green ones, open on the
// session's own repo with every check passed and no changes requested, while it runs. Opening each Review starts its analysis and Q&A
// (session/reviewShed/host.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

const url = (n, repo = 'acme/api') => `https://github.com/${repo}/pull/${n}`;
const green = { state: 'open', checks: { pass: 3, fail: 0, pending: 0, total: 3 } };
const session = (prs, more = {}) => ({ id: 'a1a1a1a1', repo: 'acme/api', owner: 'allen', status: 'running', state: 'done', prs, ...more });

test('offers each open pull request whose checks all passed, and none that fails, runs, has no checks, has changes requested or is not open', () => {
  const W = common();
  const s = session([
    { url: url(1), pr: green },
    { url: url(2), pr: { state: 'open', checks: { pass: 2, fail: 1, pending: 0, total: 3 } } },
    { url: url(3), pr: { state: 'open', checks: { pass: 2, fail: 0, pending: 1, total: 3 } } },
    { url: url(4), pr: { state: 'open', checks: null, review: 'approved' } },
    { url: url(5), pr: { ...green, state: 'draft' } },
    { url: url(6), pr: null },
    { url: url(7, 'acme/other'), pr: green },
    { url: url(8), pr: { ...green, review: 'approved' } },
    { url: url(9), pr: { ...green, review: 'changes' } },
  ]);
  assert.deepEqual([...W.greenPulls(s)], [1, 8]);
});

test('a session that is not running, or not one to read from outside, is offered nothing', () => {
  const W = common();
  const prs = [{ url: url(1), pr: green }];
  assert.deepEqual([...W.greenPulls(session(prs, { state: 'working' }))], [1], 'a working session may be prepared too');
  for (const more of [{ status: 'stopped' }, { trigger: 'review' }, { kind: 'ask' }, { taintedAt: '2026-12-01T00:00:00Z' }, { orchestrator: true }]) {
    assert.deepEqual([...W.greenPulls(session(prs, more))], [], JSON.stringify(more));
  }
});

test('a console that sends only prUrl and pr is read the same', () => {
  const W = common();
  assert.deepEqual([...W.greenPulls({ id: 'a1a1a1a1', repo: 'Acme/API', status: 'running', prUrl: url(9), pr: green })], [9]);
});
