import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createFleet } from './fleet.mjs';
import { createMcpServers, mcpSettings, serverEligibility } from './mcpServers.mjs';
import { LOCK_MESSAGE } from './lockdownMessages.mjs';

const PROD = mcpSettings({ WOODSHED_PROD_MCP_URL: 'https://prod-mcp.test/mcp', WOODSHED_PROD_MCP_PEOPLE: 'joel', WOODSHED_PROD_MCP_REPOS: 'o/r' }, 'https://console.test');

function setup({ levels = ['limited', 'sealed'], failLock = null, prod = false, userSettings = null } = {}) {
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
  const egress = { sessionUrl: 'http://host.docker.internal:7693', caPem: async () => 'CA' };
  const mcpServers = createMcpServers({ store, settings: prod ? PROD : mcpSettings({}, 'https://console.test'), lockdown: () => ({ available: true }) });
  const fleet = createFleet({
    config, store, launcher, github: {}, mcpServers, egress, userSettings, appShares: { clearSession() {} },
    statusd: async (session, method, path, opts) => { calls.statusd.push({ id: session.id, method, path, body: opts?.body ?? null }); return {}; },
  });
  return { fleet, store, calls };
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

test('a lockdown is the person\'s choice for that session alone: nothing asked starts open, and a question from Slack is never locked', async (t) => {
  quietly(t);
  const { fleet, calls } = setup();
  const plain = await start(fleet);
  assert.equal(plain.lockAfterSetup, undefined, 'nothing asked: open, as today');
  const shared = await fleet.createSession({ kind: 'issue', number: 7, title: 'i', startedBy: 'joel', trigger: 'label', prompt: 'p' });
  assert.equal(shared.lockAfterSetup, undefined);
  const question = await fleet.createSession({ kind: 'ask', number: null, title: 'q', startedBy: 'slack:U1', trigger: 'slack', prompt: 'why?', slack: { channel: 'C1', threadTs: '1.1', user: 'U1', name: 'Ana' } });
  const asked = await fleet.createSession({ kind: 'ask', number: null, title: 'q2', startedBy: 'slack:U1', trigger: 'slack', prompt: 'why?', lockdown: 'sealed', slack: { channel: 'C1', threadTs: '1.2', user: 'U1', name: 'Ana' } });
  assert.equal(question.lockAfterSetup, undefined);
  assert.equal(asked.lockAfterSetup, undefined, 'a question is the console\'s own (not covered yet)');
  assert.equal(calls.started.length, 4);
});

test('domains belong to limited alone, are checked when given, and are kept on the session', async (t) => {
  quietly(t);
  const { fleet, calls } = setup();
  const limited = await start(fleet, { lockdown: 'limited', lockDomains: ['Registry.Corp.test', '*.internal.test'] });
  assert.equal(limited.lockAfterSetup, 'limited');
  assert.deepEqual(limited.lockDomains, ['registry.corp.test', '*.internal.test']);
  await assert.rejects(start(fleet, { lockdown: 'sealed', lockDomains: ['a.test'] }), /domains are for the limited level alone/);
  await assert.rejects(start(fleet, { lockdown: 'limited', lockDomains: ['10.0.0.1'] }), /not a host name/);
  await assert.rejects(start(fleet, { lockdown: 'limited', lockDomains: ['*.github.com'] }), /GitHub/);
  const bare = await start(fleet, { lockdown: 'limited' });
  assert.deepEqual(bare.lockDomains, [], 'limited with none listed: the package registries alone');
  limited.status = 'running';
  await fleet.tick();
  assert.equal(limited.lockLevel, 'limited');
  assert.deepEqual(limited.lockDomains, ['registry.corp.test', '*.internal.test']);
  const told = calls.statusd.find((c) => c.path === '/lockdown' && c.id === limited.id);
  assert.match(told.body.message, /registry\.corp\.test/, 'the session is told which domains it has');
});

test('a limited session may be given fewer domains and never more; sealed drops them', async (t) => {
  quietly(t);
  const { fleet } = setup();
  const session = await start(fleet, { lockdown: 'limited', lockDomains: ['a.test', 'b.test'] });
  session.status = 'running';
  await fleet.tick();
  await assert.rejects(fleet.lockDown(session, { level: 'limited', domains: ['a.test', 'c.test'] }), /fewer domains, never more/);
  await assert.rejects(fleet.lockDown(session, { level: 'limited', domains: ['a.test', 'b.test', 'c.test'] }), /fewer domains, never more/);
  assert.deepEqual(session.lockDomains, ['a.test', 'b.test']);
  await fleet.lockDown(session, { level: 'limited', domains: ['a.test'] });
  assert.deepEqual(session.lockDomains, ['a.test']);
  await fleet.lockDown(session, { level: 'sealed' });
  assert.equal(session.lockLevel, 'sealed');
  assert.deepEqual(session.lockDomains, []);
});

test('a lockdown this console or this agent cannot give refuses the start, never starts open instead', async (t) => {
  quietly(t);
  const none = setup({ levels: null });
  await assert.rejects(start(none.fleet, { lockdown: 'sealed' }), /cannot lock a session down to sealed/);
  assert.equal(none.calls.started.length, 0);
  const { fleet, calls } = setup();
  await assert.rejects(start(fleet, { lockdown: 'sealed', options: { agent: 'grok' } }), /Grok Build session: Grok Build calls its provider directly/);
  await assert.rejects(start(fleet, { lockdown: 'sealed', options: { agent: 'opencode' } }), /OpenCode/);
  await assert.rejects(start(fleet, { lockdown: 'airtight' }), /cannot lock a session down to airtight/);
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

test('MCP servers in a lockdown: none but production ones, whatever level, by choice or by taint', () => {
  const docs = { name: 'docs', url: 'https://docs.test', production: false, shared: false, people: '*', repos: '*', auth: 'none' };
  const prod = { ...docs, name: 'orders', production: true };
  const open = { owner: 'joel', options: {} };
  const locked = { ...open, lockedAt: 'x', lockLevel: 'limited' };
  const tainted = { ...locked, taintedAt: 'x' };
  assert.equal(serverEligibility(docs, open, 'o/r').ok, true);
  assert.equal(serverEligibility(docs, locked, 'o/r').ok, false, 'an ordinary server is not let through a lockdown');
  assert.equal(serverEligibility(prod, locked, 'o/r').ok, true);
  assert.equal(serverEligibility(docs, tainted, 'o/r').ok, false);
  assert.equal(serverEligibility(prod, tainted, 'o/r').ok, true);
});

test('limited: chosen like sealed, its level reaches the session and its notice, and it can be tightened to sealed but not back', async (t) => {
  quietly(t);
  const { fleet, calls } = setup();
  const session = await start(fleet, { lockdown: 'limited' });
  assert.equal(session.lockAfterSetup, 'limited');
  session.status = 'running';
  await fleet.tick();
  assert.equal(session.lockLevel, 'limited');
  assert.equal(session.taintedAt, undefined);
  const first = calls.statusd.find((c) => c.path === '/lockdown');
  assert.equal(first.body.level, 'limited');
  assert.match(first.body.message, /"limited"/);
  assert.match(first.body.message, /no other domain/);
  // A resumed one starts with its level, locked, with no notice owed.
  assert.equal(calls.started.length, 1);
  // Tighten: the network is isolated already, so the launcher is not asked again; its statusd is told once more.
  await fleet.lockDown(session, { level: 'sealed', by: 'joel' });
  assert.equal(session.lockLevel, 'sealed');
  assert.equal(calls.lockDowns.length, 1, 'the launcher had nothing more to do');
  await fleet.tick();
  const told = calls.statusd.filter((c) => c.path === '/lockdown');
  assert.deepEqual(told.map((c) => c.body.level), ['limited', 'sealed']);
  // Never back.
  await fleet.lockDown(session, { level: 'limited', by: 'joel' });
  assert.equal(session.lockLevel, 'sealed');
});

test('what a lockdown refused a session is kept on it: each host once with a count, the newest 50, and only while locked', async (t) => {
  quietly(t);
  const { fleet } = setup();
  const session = await start(fleet);
  session.status = 'running';
  fleet.noteRefused(session, 'example.com', 'not GitHub');
  assert.equal(session.refused, undefined, 'an open session keeps no list');
  await fleet.lockDown(session, { level: 'sealed', by: 'joel' });
  fleet.noteRefused(session, 'example.com', 'not GitHub');
  fleet.noteRefused(session, 'example.com', 'not GitHub');
  fleet.noteRefused(session, 'example.org', 'not GitHub');
  assert.deepEqual(session.refused.map((r) => [r.host, r.why, r.count]), [['example.org', 'not GitHub', 1], ['example.com', 'not GitHub', 2]]);
  for (let i = 0; i < 60; i++) fleet.noteRefused(session, `h${i}.test`, 'x');
  assert.equal(session.refused.length, 50);
});

test('on a launcher that guards egress (AWS), a session with a lockdown to come starts with the proxy in its environment, and one without does not', async (t) => {
  quietly(t);
  // A fleet on a launcher that sends a guarded session through the console's proxy from the start.
  const store = { state: { sessions: [], github: null }, save() {} };
  const started = [];
  const launcher = {
    kind: 'ecs', guardsEgress: true, lockdownLevels: ['limited', 'sealed'], lockdownAtStartOnly: true, refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '10.0.0.1', termPort: 1, statusPort: 2, shellPort: 3, guarded: true }; },
    async taskState() { return { alive: true }; }, async logTail() { return ''; }, async stop() {}, async lockDown() { return { locked: true }; },
  };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 5,
    limits: { idleMs: 100 * 3_600_000, lifetimeMs: 100 * 3_600_000, startTimeoutMs: 900_000 }, sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 5,
  };
  const aws = createFleet({ config, store, launcher, github: {}, egress: { sessionUrl: 'http://10.0.0.9:7693', caPem: async () => 'CA' }, statusd: async () => ({}) });
  await start(aws, { lockdown: 'sealed' });
  await start(aws);
  assert.equal(started[0].WOODSHED_EGRESS_PROXY, 'http://10.0.0.9:7693', 'through the proxy from the start, until it is locked');
  assert.equal(started[0].WOODSHED_LOCK_AFTER_SETUP, 'sealed');
  assert.equal(started[0].WOODSHED_LOCKED, undefined);
  assert.equal(started[1].WOODSHED_EGRESS_PROXY, undefined, 'a session with no lockdown is as before');
  assert.deepEqual(aws.lockdownLevels(), ['limited', 'sealed']);
});

test('other agents: Codex and Antigravity on the team credential can be given a lockdown, on their owner\'s own sign-in they cannot, and a running one is not locked', async (t) => {
  quietly(t);
  const signIns = { codexAuth: { set: false }, agentAuth: { antigravity: { set: false } } };
  const { fleet, calls } = setup({ userSettings: { view: () => signIns } });
  for (const agent of ['codex', 'antigravity']) {
    const session = await start(fleet, { lockdown: 'sealed', options: { agent } });
    assert.equal(session.lockAfterSetup, 'sealed', agent);
    session.status = 'running';
    await fleet.tick();
    assert.equal(session.lockLevel, 'sealed', `${agent}: locked once its setup is done`);
    assert.equal(calls.statusd.filter((c) => c.path === '/lockdown' && c.id === session.id).length, 1, 'statusd starts the agent with the notice and its prompt');
  }
  signIns.codexAuth.set = true;
  signIns.agentAuth.antigravity.set = true;
  await assert.rejects(start(fleet, { lockdown: 'sealed', options: { agent: 'codex' } }), /own Codex sign-in.*directly/);
  await assert.rejects(start(fleet, { lockdown: 'limited', options: { agent: 'antigravity' } }), /own Google login/);
  signIns.codexAuth.set = false;
  signIns.agentAuth.antigravity.set = false;
  // Not once running: the agent picks the lockdown's proxy settings up only as it starts.
  const running = await start(fleet, { options: { agent: 'codex' } });
  running.status = 'running';
  await assert.rejects(fleet.lockDown(running, { level: 'sealed', by: 'joel' }), /cannot be locked down: it picks up the lockdown only as it starts/);
  assert.equal(running.lockedAt, undefined);
  // And a session that was handed its owner's own sign-in is refused too, whatever My settings says now.
  const own = await start(fleet, { options: { agent: 'codex' } });
  own.status = 'running';
  own.credentialsGiven = { codex: true };
  await assert.rejects(fleet.lockDown(own, { level: 'sealed', by: 'joel' }), /own Codex sign-in/);
});
