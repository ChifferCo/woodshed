import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFleet } from './fleet.mjs';
import { createMcpServers, mcpSettings, serverEligibility } from './mcpServers.mjs';
import { createRepoLockdown } from './repoLockdown.mjs';
import { LOCK_MESSAGE } from './lockdownMessages.mjs';

const PROD = mcpSettings({ WOODSHED_PROD_MCP_URL: 'https://prod-mcp.test/mcp', WOODSHED_PROD_MCP_PEOPLE: 'joel', WOODSHED_PROD_MCP_REPOS: 'o/r' }, 'https://console.test');

function setup({ levels = ['sealed'], failLock = null, minimum = null, prod = false } = {}) {
  const calls = { lockDowns: [], statusd: [], started: [], stopped: [] };
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { calls.started.push({ id, env }); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2, shellPort: 3 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop(ref) { calls.stopped.push(ref); },
    ...(levels ? { lockdownLevels: levels } : {}),
    lockDown: async (ref, opts) => {
      calls.lockDowns.push({ ref, ...opts });
      if (failLock) throw new Error(failLock);
      return { host: '127.0.0.1', termPort: 11, statusPort: 12, shellPort: 13, locked: true };
    },
  };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 5,
    limits: { idleMs: 100 * 3_600_000, lifetimeMs: 100 * 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: { WOODSHED_CONSOLE_URL: 'http://host.docker.internal:7691' }, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 5,
  };
  const store = { state: { sessions: [], github: null }, save() {} };
  const repoLockdown = createRepoLockdown({ store, offered: () => ['sealed'] });
  if (minimum) repoLockdown.set({ project: 'r', minimum, by: 'ana' });
  const egress = { sessionUrl: 'http://host.docker.internal:7693', caPem: async () => 'CA' };
  const mcpServers = createMcpServers({ store, settings: prod ? PROD : mcpSettings({}, 'https://console.test'), lockdown: () => ({ available: true }) });
  const fleet = createFleet({
    config, store, launcher, github: {}, mcpServers, egress, repoLockdown, appShares: { clearSession() {} },
    statusd: async (session, method, path, opts) => { calls.statusd.push({ id: session.id, method, path, body: opts?.body ?? null }); return {}; },
  });
  return { fleet, store, calls, repoLockdown };
}

const start = (fleet, opts = {}) => fleet.createSession({ kind: 'task', number: null, title: 't', startedBy: 'joel', trigger: 'my-woodshed', prompt: 'p', owner: 'joel', ...opts });
const quietly = (t) => { t.mock.method(console, 'log', () => {}); t.mock.method(console, 'warn', () => {}); };

test('a session that asks for a lockdown starts open with the lockdown to come, and is locked once it runs, without a taint', async (t) => {
  quietly(t);
  const { fleet, calls } = setup();
  const session = await start(fleet, { lockdown: 'sealed' });
  assert.equal(session.lockAfterSetup, 'sealed');
  const env = calls.started[0].env;
  assert.equal(env.WOODSHED_LOCK_AFTER_SETUP, 'sealed');
  assert.equal(env.WOODSHED_LOCKED, undefined, 'it starts open: its setup needs the network');
  assert.equal(env.WOODSHED_TAINTED, undefined);
  assert.equal(calls.lockDowns.length, 0, 'not before it runs');
  session.status = 'running';
  await fleet.tick();
  assert.equal(calls.lockDowns.length, 1);
  assert.equal(session.lockLevel, 'sealed');
  assert.ok(session.lockedAt);
  assert.equal(session.lockAfterSetup, null);
  assert.equal(session.taintedAt, undefined, 'a chosen lockdown is not a taint');
  // None of production data's rules: its own databases, its own Claude home and its removal follow a taint alone.
  assert.equal(session.ownDatabases, undefined);
  assert.equal(session.mayUseProduction, undefined);
  const told = calls.statusd.find((c) => c.path === '/lockdown');
  assert.ok(told, 'its statusd is told, which reopens claude with the prompt held back');
  assert.equal(told.body.message, LOCK_MESSAGE);
  assert.equal(calls.statusd.some((c) => c.path === '/taint'), false);
  assert.ok(session.lockNoticedAt);
  assert.equal(fleet.isLocked(session), true);
  assert.equal(fleet.isTainting(session), false, 'what follows a taint alone does not follow it');
});

test('the repo\'s minimum applies to every session on it, a person may be stricter and never looser', async (t) => {
  quietly(t);
  const { fleet, calls } = setup({ minimum: 'sealed' });
  const plain = await start(fleet);
  assert.equal(plain.lockAfterSetup, 'sealed', 'nothing asked: the minimum');
  await assert.rejects(start(fleet, { lockdown: 'open' }), /requires sessions to be locked down to at least sealed/);
  const shared = await fleet.createSession({ kind: 'issue', number: 7, title: 'i', startedBy: 'joel', trigger: 'label', prompt: 'p' });
  assert.equal(shared.lockAfterSetup, 'sealed', 'a shared session too');
  const question = await fleet.createSession({ kind: 'ask', number: null, title: 'q', startedBy: 'slack:U1', trigger: 'slack', prompt: 'why?', slack: { channel: 'C1', threadTs: '1.1', user: 'U1', name: 'Ana' } });
  assert.equal(question.lockAfterSetup, undefined, 'a question from Slack is the console\'s own (not covered yet)');
  assert.equal(calls.started.length, 3);
});

test('a lockdown this console or this agent cannot give refuses the start, never starts open instead', async (t) => {
  quietly(t);
  const none = setup({ levels: null, minimum: null });
  await assert.rejects(start(none.fleet, { lockdown: 'sealed' }), /cannot lock a session down to sealed/);
  assert.equal(none.calls.started.length, 0);
  const { fleet, calls, store } = setup();
  store.state.repoLockdown = { r: 'sealed' };
  await assert.rejects(start(fleet, { options: { agent: 'codex' } }), /Claude sessions only so far/);
  await assert.rejects(start(fleet, { lockdown: 'limited' }), /cannot lock a session down to limited/);
  assert.equal(calls.started.length, 0);
});

test('levels only tighten: Lock down on a locked session changes nothing, and asking for open is refused', async (t) => {
  quietly(t);
  const { fleet, calls } = setup();
  const session = await start(fleet);
  session.status = 'running';
  await fleet.lockDown(session, { level: 'sealed', by: 'joel' });
  assert.equal(session.lockedBy, 'joel');
  const at = session.lockedAt;
  await fleet.lockDown(session, { level: 'sealed', by: 'joel' });
  assert.equal(calls.lockDowns.length, 1);
  assert.equal(session.lockedAt, at);
  await assert.rejects(fleet.lockDown(session, { level: 'open' }), /cannot lock a session down to open/);
  assert.equal(session.lockLevel, 'sealed');
  assert.equal(session.taintedAt, undefined);
});

test('a running session locked from its page: only a running one, and a failed lockdown leaves it as it was', async (t) => {
  quietly(t);
  const failing = setup({ failLock: 'no route' });
  const session = await start(failing.fleet);
  await assert.rejects(failing.fleet.lockDown(session, { level: 'sealed' }), /not running/);
  session.status = 'running';
  await assert.rejects(failing.fleet.lockDown(session, { level: 'sealed' }), /could not be locked down: no route/);
  assert.equal(session.lockedAt, undefined);
  assert.equal(failing.fleet.isLocked(session), false);
});

test('a session whose lockdown at the start keeps failing is stopped, never left open with its task', async (t) => {
  quietly(t);
  const { fleet, calls } = setup({ failLock: 'no route' });
  const session = await start(fleet, { lockdown: 'sealed' });
  session.status = 'running';
  for (let i = 0; i < 3; i++) await fleet.tick();
  assert.equal(calls.lockDowns.length, 3);
  assert.notEqual(session.status, 'running');
  assert.match(session.error, /could not be locked down/);
});

test('production data on a locked session taints it over the lockdown: sealed already, the network untouched twice', async (t) => {
  quietly(t);
  const { fleet, calls } = setup({ prod: true });
  const session = await start(fleet);
  session.status = 'running';
  session.mayUseProduction = true;
  await fleet.lockDown(session, { level: 'sealed', by: 'joel' });
  const at = session.lockedAt;
  await fleet.taint(session, { why: 'test' });
  assert.ok(session.taintedAt);
  assert.equal(session.lockLevel, 'sealed');
  assert.equal(session.lockedAt, at, 'it keeps when its lockdown began');
  assert.equal(calls.lockDowns.length, 1, 'the launcher had nothing more to do');
  assert.equal(fleet.isTainting(session), true);
});

test('MCP servers in a lockdown: the admin\'s allowed ones at the sealed level, none else, and a taint keeps to production servers', () => {
  const docs = { name: 'docs', url: 'https://docs.test', production: false, shared: false, people: '*', repos: '*', auth: 'none', allowedAt: 'sealed' };
  const other = { ...docs, name: 'other', allowedAt: null };
  const prod = { ...docs, name: 'orders', production: true, allowedAt: null };
  const open = { owner: 'joel', options: {} };
  const locked = { ...open, lockedAt: 'x', lockLevel: 'sealed' };
  const tainted = { ...locked, taintedAt: 'x' };
  assert.equal(serverEligibility(other, open, 'o/r').ok, true);
  assert.equal(serverEligibility(docs, locked, 'o/r').ok, true);
  assert.equal(serverEligibility(other, locked, 'o/r').ok, false, 'not allowed at this level');
  assert.equal(serverEligibility(prod, locked, 'o/r').ok, true);
  assert.equal(serverEligibility(docs, tainted, 'o/r').ok, false, 'a taint never gains an ordinary server an admin allowed');
  assert.equal(serverEligibility(prod, tainted, 'o/r').ok, true);
});
