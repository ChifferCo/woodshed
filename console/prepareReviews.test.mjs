// Which sessions Mine's Prepare reviews opens the Review of (public/common.js, reviewsToPrepare): the live ones in the
// Idle zone with a pull request, whose Review starts its analysis and Q&A on opening (session/reviewShed/host.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

const pr = 'https://github.com/acme/api/pull/7';
const idle = (id, more = {}) => ({ id, owner: 'allen', status: 'running', state: 'done', prUrl: pr, ...more });

test('prepares the idle sessions with a pull request, and none that is working, stopped, without one or not to be read', () => {
  const W = common();
  const sessions = [
    idle('a1'),
    idle('a2', { prUrl: null, prUrls: [pr] }),
    idle('b1', { prUrl: null }),
    idle('b2', { state: 'working' }),
    idle('b3', { status: 'stopped', stopReason: 'idle for 3 h' }),
    idle('b4', { trigger: 'review' }),
    idle('b5', { taintedAt: '2026-12-01T00:00:00Z' }),
    idle('b6', { kind: 'ask' }),
    idle('b7', { orchestrator: true }),
  ];
  assert.deepEqual(W.reviewsToPrepare(sessions).map((s) => s.id), ['a1', 'a2']);
});
