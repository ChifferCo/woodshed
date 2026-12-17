// The cap on a person's paused private sessions (fleet.mjs, refuseAtPausedCap; sessions.mjs, pausedPrivate): each keeps
// its saved Claude home until its owner removes it, so at Console settings' number a new one is refused.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFleet } from './fleet.mjs';
import { liveConfig } from './consoleSettings.mjs';
import { pausedPrivate } from './sessions.mjs';

function setup({ settings = {} } = {}) {
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id) { return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2, shellPort: 3 }; },
    async taskState() { return { alive: true }; },
    async stop() {},
  };
  const store = { state: { sessions: [], github: null, settings }, save() {} };
  const config = liveConfig({
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 100,
  }, store);
  const fleet = createFleet({ config, store, launcher, github: {}, now: () => Date.parse('2026-12-17T12:00:00.000Z'), statusd: async () => ({ state: 'done' }) });
  // `n` of the owner's sessions, stopped as given: by default paused by themselves (no stoppedBy).
  const make = (n, fields = {}, owner = 'joel') => Array.from({ length: n }, (_, i) => {
    const s = { id: `${owner.slice(0, 2)}${String(store.state.sessions.length).padStart(6, '0')}`, owner, kind: 'task', title: `t${i}`, status: 'stopped', stopReason: 'idle for 1 hour', stoppedAt: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z`, createdAt: '2026-12-01T09:00:00.000Z', ...fields };
    store.state.sessions.push(s);
    return s;
  });
  const start = (owner = 'joel', extra = {}) => fleet.startPrivate({ owner, prompt: 'do it', name: 'x', ...extra });
  return { fleet, store, make, start };
}

const quietly = (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
};

test('a person at 20 paused sessions is refused a new one, saying where to remove them, and one under it starts', async (t) => {
  quietly(t);
  const { make, start } = setup();
  make(19);
  const session = await start();
  assert.equal(session.owner, 'joel', 'at 19 it starts');
  make(1);
  await assert.rejects(start(), (err) => err.shown && err.pausedCap === true && err.message === 'you have 20 paused sessions, and this console keeps 20: remove some on New session first');
});

test('only sessions that paused by themselves count: not one a person stopped, a running one, someone else\'s, a tainted one or one made shared', async (t) => {
  quietly(t);
  const { make, start, store } = setup();
  make(19);
  make(5, { stoppedBy: 'joel', stopReason: 'stopped from the console' });
  make(2, { status: 'running', stoppedAt: null, stopReason: null });
  make(30, {}, 'ana');
  make(1, { taintedAt: '2026-12-01T10:00:00.000Z' });
  make(1, { sharedAs: 'ffff0000' });
  assert.equal(pausedPrivate(store.state.sessions, 'joel').length, 19);
  await start();
  make(1, { status: 'failed', stopReason: 'did not start in time' });
  assert.equal(pausedPrivate(store.state.sessions, 'joel').length, 20, 'a start that failed keeps its home too');
  await assert.rejects(start(), /you have 20 paused sessions/);
});

test('paused sessions are listed newest first', () => {
  const { make, store } = setup();
  make(3);
  const listed = pausedPrivate(store.state.sessions, 'joel').map((s) => s.stoppedAt);
  assert.deepEqual(listed, [...listed].sort().reverse());
});

test('an orchestrator\'s start is not held back by the cap', async (t) => {
  quietly(t);
  const { make, start } = setup();
  make(20);
  const session = await start('joel', { orchestrator: true });
  assert.equal(session.orchestrator, true);
});

test('Console settings\' number is the cap, and unlimited holds nothing back', async (t) => {
  quietly(t);
  const low = setup({ settings: { maxPausedPerPerson: 2 } });
  low.make(2);
  await assert.rejects(low.start(), /you have 2 paused sessions, and this console keeps 2/);
  const none = setup({ settings: { maxPausedPerPerson: 0 } });
  none.make(500);
  assert.ok(await none.start());
});

test('a removal from the paused list is refused for one resumed since, which keeps running', async (t) => {
  quietly(t);
  const { fleet, make, store } = setup();
  const [paused, resumed] = make(2);
  resumed.status = 'running';
  await assert.rejects(fleet.removePrivateSession({ owner: 'joel', id: resumed.id, onlyPaused: true }), /no longer paused/);
  assert.equal(resumed.status, 'running');
  assert.ok(store.state.sessions.includes(resumed));
  await fleet.removePrivateSession({ owner: 'joel', id: paused.id, onlyPaused: true });
  assert.ok(!store.state.sessions.includes(paused));
});
