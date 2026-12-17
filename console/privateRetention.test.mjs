import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFleet } from './fleet.mjs';

const DAY = 86_400_000;

// A console whose stopped private sessions are kept by the Retention numbers' defaults (3, 14 and 7 days), and whose
// GitHub says each pull request is in `pulls`.
function setup({ pulls = {}, retention } = {}) {
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  const removed = [];
  const read = [];
  const homes = { async remove(name) { removed.push(name); }, async get() { return null; } };
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id) { return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2, shellPort: 3 }; },
    async taskState() { return { alive: true }; },
    async stop() {},
  };
  const github = {
    async pull(number) { read.push(number); return pulls[number] ?? { state: 'open' }; },
  };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 5,
    limits: { idleMs: 100 * 3_600_000, lifetimeMs: 100 * 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 50,
    ...(retention ? { retention } : {}),
  };
  const store = { state: { sessions: [], github: null }, saves: 0, save() { this.saves += 1; } };
  const fleet = createFleet({
    config, store, launcher, github, now: () => clock, homes,
    statusd: async (session, method, path) => (path === '/status' ? { state: 'done' } : {}),
  });
  const stopped = async (fields = {}) => {
    const session = await fleet.createSession({ kind: 'task', number: null, title: 't', startedBy: 'joel', trigger: 'my-woodshed', prompt: 'p', owner: 'joel' });
    Object.assign(session, { status: 'stopped', stoppedAt: new Date(clock).toISOString(), stopReason: 'stopped from the console', stoppedBy: 'joel', ...fields });
    return session;
  };
  return { fleet, store, removed, read, stopped, advance: (ms) => { clock += ms; } };
}

const quietly = (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
};

test('a private session that paused by itself is kept, and one stopped after it paused counts from its person\'s stop', async (t) => {
  quietly(t);
  const { fleet, store, removed, stopped, advance } = setup();
  const paused = await stopped({ stopReason: 'idle for 1 hour', stoppedBy: null });
  const later = await stopped({ stopReason: 'idle for 1 hour', stoppedBy: null });
  advance(30 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(paused), 'its person has not said they are done with it');
  assert.equal(paused.deletesAt, undefined);
  await fleet.stop(later, 'stopped from the console', { by: 'joel' });
  advance(6 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(later), 'stopped 6 days ago, though it paused 36 days ago');
  advance(DAY + 60_000);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(later));
  assert.ok(store.state.sessions.includes(paused));
  assert.deepEqual(removed, [`joel/sessions/${later.id}`]);
});

test('a private session its person stopped, with no pull request, is removed with its home 7 days after the stop', async (t) => {
  quietly(t);
  const { fleet, store, removed, stopped, advance } = setup();
  const session = await stopped();
  advance(6 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(session), 'kept for its Resume until then');
  assert.equal(session.deletesAt, '2026-12-08T10:00:00.000Z', 'its deletion date is set from its stop');
  advance(DAY + 60_000);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(session));
  assert.deepEqual(removed, [`joel/sessions/${session.id}`]);
});

test('a stopped private session whose pull request stays open is kept 14 days, and one whose pull request merged 3 days after', async (t) => {
  quietly(t);
  const { fleet, store, stopped, advance } = setup({ pulls: { 8: { state: 'closed', merged_at: '2026-12-01T10:00:00.000Z', closed_at: '2026-12-01T10:00:00.000Z' } } });
  const open = await stopped({ prUrl: 'https://github.com/o/r/pull/7' });
  const merged = await stopped({ prUrl: 'https://github.com/o/r/pull/8' });
  advance(3 * DAY + 60_000);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(merged), 'gone 3 days after its pull request merged');
  assert.ok(store.state.sessions.includes(open));
  advance(10 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(open), 'an open pull request keeps it 14 days');
  advance(DAY);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(open));
});

test('a pull request a private session opened on another repo is never read, and counts as still open', async (t) => {
  quietly(t);
  const { fleet, store, read, stopped, advance } = setup();
  const session = await stopped({ prUrl: 'https://github.com/elsewhere/x/pull/3' });
  advance(8 * DAY);
  await fleet.tick();
  assert.deepEqual(read, [], 'its number is another repo\'s: the project\'s client would read the wrong one');
  assert.ok(store.state.sessions.includes(session));
});

test('a running private session is never removed, and a resume counts its time again from its next stop', async (t) => {
  quietly(t);
  const { fleet, store, stopped, advance } = setup();
  const running = await stopped({ status: 'running', stoppedAt: null });
  const resumed = await stopped();
  advance(6 * DAY);
  await fleet.tick();
  assert.ok(resumed.deletesAt);
  await fleet.resumePrivate({ owner: 'joel', id: resumed.id });
  assert.equal(resumed.deletesAt, null);
  Object.assign(resumed, { status: 'stopped', stoppedAt: new Date(Date.parse('2026-12-07T10:00:00.000Z')).toISOString(), stoppedBy: 'joel' });
  Object.assign(running, { status: 'running' });
  advance(2 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(resumed), 'stopped 2 days ago, not 8');
  assert.ok(store.state.sessions.includes(running));
});

test('the Retention numbers set on Console settings are the ones a private session goes by', async (t) => {
  quietly(t);
  const { fleet, store, stopped, advance } = setup({ retention: { withoutPrMs: 2 * DAY } });
  const session = await stopped();
  advance(2 * DAY + 60_000);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(session));
});

test('an orchestrator its schedule stopped with its owner\'s name is kept for good', async (t) => {
  quietly(t);
  const { fleet, store, removed, stopped, advance } = setup();
  const orchestrator = await stopped({ orchestrator: true, stopReason: 'its working hours ended' });
  advance(30 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(orchestrator));
  assert.deepEqual(removed, []);
});

test('one resumed after its pull request merged counts the merge\'s 3 days from its next stop, not from the merge', async (t) => {
  quietly(t);
  const { fleet, store, stopped, advance } = setup({ pulls: { 8: { state: 'closed', merged_at: '2026-11-20T10:00:00.000Z', closed_at: '2026-11-20T10:00:00.000Z' } } });
  const session = await stopped({ prUrl: 'https://github.com/o/r/pull/8' });
  await fleet.tick();
  assert.ok(store.state.sessions.includes(session), 'stopped just now, though its pull request merged 11 days ago');
  advance(2 * DAY);
  await fleet.tick();
  assert.ok(store.state.sessions.includes(session));
  advance(DAY + 60_000);
  await fleet.tick();
  assert.ok(!store.state.sessions.includes(session));
});
