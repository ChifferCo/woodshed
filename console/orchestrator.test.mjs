import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkOrchestrator, createOrchestrators, hoursAt, ORCHESTRATOR_DEFAULTS, planFor, statusOf, zonedTime } from './orchestrator.mjs';
import { createUserSettings } from './userSettings.mjs';
import { createFleet } from './fleet.mjs';
import { sessionsToStart } from './sessions.mjs';

const at = (iso) => Date.parse(iso);
const iso = (ms) => new Date(ms).toISOString();
const LISBON = { ...ORCHESTRATOR_DEFAULTS, on: true, timeZone: 'Europe/Lisbon' };

test('the orchestrator is off until its person turns it on, with Mon–Fri 09:00–18:00 and drafts kept for it', () => {
  assert.equal(ORCHESTRATOR_DEFAULTS.on, false);
  const saved = checkOrchestrator({});
  assert.deepEqual(saved, { ...ORCHESTRATOR_DEFAULTS, days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
  assert.equal(saved.when, 'hours');
  assert.equal(saved.outside, 'wake');
  assert.equal(saved.answering, 'draft');
});

test('a change keeps what it does not name, and every value is one of its choices', () => {
  const on = checkOrchestrator({ on: true, timeZone: 'America/New_York' });
  const later = checkOrchestrator({ days: ['sun', 'mon'], from: '07:30' }, on);
  assert.equal(later.on, true);
  assert.equal(later.timeZone, 'America/New_York');
  assert.deepEqual(later.days, ['mon', 'sun'], 'kept in the week\'s order');
  assert.equal(later.from, '07:30');
  assert.equal(later.to, '18:00');
  assert.equal(checkOrchestrator({ answering: 'send', outside: 'off', when: 'needed' }, on).answering, 'send');
  const refused = (values, message, current) => assert.throws(() => checkOrchestrator(values, current), { shown: true, message });
  refused({ on: 'yes' }, 'on must be true or false');
  refused({ when: 'always' }, 'when must be one of hours, needed');
  refused({ outside: 'maybe' }, 'outside must be one of wake, off');
  refused({ answering: 'auto' }, 'answering must be one of draft, send');
  refused({ days: ['monday'] }, /days must be a list/);
  refused({ from: '9:00' }, 'From must be a time such as 09:00');
  refused({ to: '24:00' }, 'To must be a time such as 09:00');
  refused({ timeZone: 'Mars/Olympus' }, /not a time zone/);
  refused({ from: '18:00' }, 'From and To must differ');
  refused({ on: true }, 'pick a time zone for your working hours');
  refused({ colour: 'red' }, 'colour is not an orchestrator setting');
  // Only when needed reads no hours, so it needs no zone.
  assert.equal(checkOrchestrator({ on: true, when: 'needed' }).on, true);
});

test('working hours are read in their own time zone', () => {
  // Wednesday 2026-12-09. Lisbon is on UTC in winter, New York five hours behind, Kolkata five and a half ahead.
  const lisbon = hoursAt(LISBON, at('2026-12-09T10:00:00Z'));
  assert.deepEqual(lisbon, { inHours: true, start: at('2026-12-09T09:00:00Z'), end: at('2026-12-09T18:00:00Z'), nextStart: at('2026-12-10T09:00:00Z') });
  const ny = { ...LISBON, timeZone: 'America/New_York' };
  assert.equal(hoursAt(ny, at('2026-12-09T10:00:00Z')).inHours, false, '05:00 in New York');
  assert.equal(hoursAt(ny, at('2026-12-09T10:00:00Z')).nextStart, at('2026-12-09T14:00:00Z'));
  assert.equal(hoursAt(ny, at('2026-12-09T22:59:00Z')).inHours, true, '17:59 in New York');
  assert.equal(hoursAt(ny, at('2026-12-09T23:00:00Z')).inHours, false, '18:00 in New York: the end is not in the hours');
  const kolkata = hoursAt({ ...LISBON, timeZone: 'Asia/Kolkata' }, at('2026-12-09T04:00:00Z'));
  assert.deepEqual([kolkata.inHours, kolkata.start, kolkata.end], [true, at('2026-12-09T03:30:00Z'), at('2026-12-09T12:30:00Z')]);
});

test('a day of the week counts in the zone\'s own date, not UTC\'s', () => {
  // Friday 23:30 in Los Angeles is Saturday in UTC: an overnight stretch from Friday is still on there.
  const la = { ...LISBON, timeZone: 'America/Los_Angeles', from: '22:00', to: '02:00', days: ['fri'] };
  const friNight = hoursAt(la, at('2026-12-12T07:30:00Z'));
  assert.deepEqual([friNight.inHours, friNight.start, friNight.end], [true, at('2026-12-12T06:00:00Z'), at('2026-12-12T10:00:00Z')]);
  // Saturday at noon in Lisbon is off on Mon–Fri, and the next start is Monday's.
  const saturday = hoursAt(LISBON, at('2026-12-12T12:00:00Z'));
  assert.equal(saturday.inHours, false);
  assert.equal(saturday.nextStart, at('2026-12-14T09:00:00Z'));
  // No day picked: never in hours, and nothing to start.
  assert.deepEqual(hoursAt({ ...LISBON, days: [] }, at('2026-12-09T10:00:00Z')), { inHours: false, start: null, end: null, nextStart: null });
});

test('hours follow the clock across a change of summer time', () => {
  const ny = { ...LISBON, timeZone: 'America/New_York', days: ['sat', 'sun', 'mon'] };
  // 2026-03-08: New York goes from UTC-5 to UTC-4 at 02:00.
  assert.equal(hoursAt(ny, at('2026-03-07T15:00:00Z')).start, at('2026-03-07T14:00:00Z'), 'Saturday 09:00 is 14:00 UTC');
  assert.equal(hoursAt(ny, at('2026-03-08T15:00:00Z')).start, at('2026-03-08T13:00:00Z'), 'Sunday 09:00 is 13:00 UTC');
  // A time the change skips lands just after it, and one read twice (2026-11-01, 01:30) is the earlier.
  assert.equal(zonedTime({ year: 2026, month: 3, day: 8 }, 150, 'America/New_York'), at('2026-03-08T07:30:00Z'));
  assert.equal(zonedTime({ year: 2026, month: 11, day: 1 }, 90, 'America/New_York'), at('2026-11-01T05:30:00Z'));
});

const running = (fields = {}) => ({ id: 'a1b2c3d4', owner: 'joel', orchestrator: true, status: 'running', state: 'done', pendingMessages: [], ...fields });

test('with the setting off, or only when needed, the schedule starts nothing', () => {
  const now = at('2026-12-09T10:00:00Z');
  assert.deepEqual(planFor({ settings: { ...LISBON, on: false }, session: null, now }), { do: null });
  assert.deepEqual(planFor({ settings: { ...LISBON, on: false }, session: running({ status: 'stopped' }), now }), { do: null });
  assert.deepEqual(planFor({ settings: { ...LISBON, when: 'needed' }, session: null, now }), { do: null });
  // Off while it ran for its hours: it is let go to its person's limits, not stopped.
  assert.deepEqual(planFor({ settings: { ...LISBON, on: false }, session: running({ scheduledUntil: '2026-12-09T18:00:00.000Z' }), now }),
    { do: 'release', why: 'its working hours were turned off' });
});

test('in the hours it is started, resumed or held; out of them it stops once its turn is over', () => {
  const now = at('2026-12-09T10:00:00Z');
  const end = at('2026-12-09T18:00:00Z');
  const stretch = at('2026-12-09T09:00:00Z');
  assert.deepEqual(planFor({ settings: LISBON, session: null, now }), { do: 'start', until: end, stretch });
  // Yesterday's, stopped at the end of its hours: resumed, its conversation and all.
  const yesterday = running({ status: 'stopped', stoppedBy: 'joel', orchestratorStretch: '2026-12-08T09:00:00.000Z' });
  assert.deepEqual(planFor({ settings: LISBON, session: yesterday, now }), { do: 'resume', until: end, stretch });
  // Running already, resumed by hand: held to the end of the hours.
  assert.deepEqual(planFor({ settings: LISBON, session: running(), now }), { do: 'hold', until: end, stretch });
  assert.deepEqual(planFor({ settings: LISBON, session: running({ scheduledUntil: iso(end) }), now }), { do: null });
  // The end of the hours: working, it waits; with a message going in, it waits; at its prompt, it stops.
  const after = at('2026-12-09T18:00:00Z');
  const held = { scheduledUntil: iso(end) };
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...held, state: 'working' }), now: after }), { do: 'wait' });
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...held, pendingMessages: ['hi'] }), now: after }), { do: 'wait' });
  assert.equal(planFor({ settings: LISBON, session: running({ ...held, state: 'working' }), now: at('2026-12-09T22:00:00Z') }).do, 'stop', 'a turn 4 hours on is stuck');
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...held, state: 'needs-you' }), now: after }), { do: 'stop', why: 'its working hours ended' });
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...held, state: 'done' }), now: after }), { do: 'stop', why: 'its working hours ended' });
  // Stopped meanwhile: nothing to hold.
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...held, status: 'stopped' }), now: after }), { do: 'release' });
});

test('a stop in the hours is not undone until the next, but a container that ended by itself starts again', () => {
  const now = at('2026-12-09T10:00:00Z');
  const today = { orchestratorStretch: '2026-12-09T09:00:00.000Z' };
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...today, status: 'stopped', stoppedBy: 'joel' }), now }), { do: null }, 'its person stopped it');
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...today, status: 'failed' }), now }), { do: null }, 'a failed start would fail again');
  assert.equal(planFor({ settings: LISBON, session: running({ ...today, status: 'stopped', stoppedBy: null }), now }).why, 'it stopped by itself');
  assert.deepEqual(planFor({ settings: LISBON, session: running({ ...today, status: 'stopped', orchestratorRestarts: 3 }), now }), { do: null }, 'at most three times');
  // A refused start waits ten minutes before it is asked again.
  assert.deepEqual(planFor({ settings: LISBON, session: null, now, refusedAt: now - 60_000 }), { do: null });
  assert.equal(planFor({ settings: LISBON, session: null, now, refusedAt: now - 11 * 60_000 }).do, 'start');
});

test('Right now says what it is doing in words', () => {
  const now = at('2026-12-09T10:00:00Z');
  assert.deepEqual(statusOf({ settings: { ...LISBON, on: false }, session: null, now }), { state: 'off', sessionId: null });
  assert.deepEqual(statusOf({ settings: LISBON, session: running({ scheduledUntil: '2026-12-09T18:00:00.000Z' }), now }), { state: 'running', until: '18:00', sessionId: 'a1b2c3d4' });
  assert.equal(statusOf({ settings: LISBON, session: running({ scheduledUntil: '2026-12-09T09:59:00.000Z' }), now }).finishing, true);
  assert.deepEqual(statusOf({ settings: LISBON, session: null, now: at('2026-12-12T12:00:00Z') }), { state: 'outside', next: at('2026-12-14T09:00:00Z'), sessionId: null });
  assert.deepEqual(statusOf({ settings: LISBON, session: null, now, refused: 'save your Claude token on My settings first' }),
    { state: 'refused', why: 'save your Claude token on My settings first', sessionId: null });
  assert.deepEqual(statusOf({ settings: LISBON, session: running({ status: 'failed', error: 'no room\nmore' }), now }), { state: 'failed', why: 'no room', sessionId: 'a1b2c3d4' });
  const long = statusOf({ settings: LISBON, session: running({ status: 'failed', error: `the launcher said ${'word '.repeat(60)}` }), now }).why;
  assert.ok(long.length <= 161 && long.endsWith('word…'), 'a long reason is cut at a word');
  assert.equal(statusOf({ settings: { ...LISBON, when: 'needed' }, session: null, now }).state, 'paused');
});

test('the setting is kept with the person\'s record, and only those who turned it on are scheduled', () => {
  const store = { state: {}, save() {} };
  const settings = createUserSettings({ store, secrets: null });
  assert.equal(settings.orchestrator('Joel').on, false);
  assert.deepEqual(settings.orchestratorLogins(), []);
  settings.setOrchestrator('Joel', { on: true, timeZone: 'Europe/Lisbon', answering: 'send' });
  assert.deepEqual(settings.orchestrator('joel'), { ...LISBON, days: ['mon', 'tue', 'wed', 'thu', 'fri'], answering: 'send' });
  assert.equal(store.state.people.joel.orchestrator.login, 'Joel', 'the spelling the schedule starts sessions by');
  assert.deepEqual(settings.orchestratorLogins(), ['Joel']);
  assert.throws(() => settings.setOrchestrator('Joel', { from: 'noon' }), { shown: true });
  assert.equal(settings.orchestrator('joel').from, '09:00', 'a refused change keeps what was saved');
  settings.setOrchestrator('Joel', { on: false });
  assert.deepEqual(settings.orchestratorLogins(), []);
  assert.equal(settings.orchestrator('joel').answering, 'send', 'turned off, the rest is kept for next time');
});

test('an orchestrator takes no place in its person\'s line, and waits on none', () => {
  const sessions = [
    { id: '1', owner: 'joel', status: 'running' },
    { id: '2', owner: 'joel', status: 'queued', queuedAt: '2026-12-09T10:00:00Z', createdAt: '2026-12-09T10:00:00Z' },
    { id: '3', owner: 'joel', status: 'queued', orchestrator: true, queuedAt: '2026-12-09T10:01:00Z', createdAt: '2026-12-09T10:01:00Z' },
  ];
  assert.deepEqual(sessionsToStart(sessions, { maxRunning: 5, maxPrivate: 1 }).map((s) => s.id), ['3']);
});

// The real fleet and the schedule on a clock the test moves, with a launcher and statusd that stand in for a session.
function scheduleOnClock(start, { allowed = () => true, mcpServers = null } = {}) {
  let clock = at(start);
  const now = () => clock;
  const agent = { state: 'done' };
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    started: [],
    stopped: [],
    async start(id, env) { this.started.push({ id, env }); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async find(id) { return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async taskStates(refs) { return new Map(refs.map((ref) => [ref, { alive: !this.stopped.includes(ref) }])); },
    async isAlive(ref) { return !this.stopped.includes(ref); },
    async logTail() { return ''; },
    async stop(ref) { this.stopped.push(ref); },
  };
  const statusd = async (session, method, path) => {
    if (path === '/status') return { state: agent.state, safeSend: true, agentOnlySend: true };
    return { ok: true, committed: false, head: 'abc' };
  };
  const store = { state: { sessions: [], github: null }, save() {} };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 5, maxPrivatePerPerson: 1,
    limits: { idleMs: 3_600_000, lifetimeMs: 2 * 3_600_000, startTimeoutMs: 900_000 }, sessionEnv: {}, ghToken: 'gh', pollMs: 30_000, fallbackPollMs: 300_000,
  };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets: null, now });
  const fleet = createFleet({ config, store, launcher, github: { defaultBranch: async () => 'main' }, statusd, userSettings, mcpServers, now, later: () => {} });
  const orchestrators = createOrchestrators({
    fleet, userSettings, now, allowed,
    // New session's and Resume's own checks are server.mjs's: here, the fleet's start and resume alone.
    start: async (login) => ({ status: 201, body: await fleet.startPrivate({ owner: login, prompt: 'p', name: 'Orchestrator', orchestrator: true }) }),
    resume: async (login, id) => ({ status: 201, body: await fleet.resumePrivate({ owner: login, id }) }),
  });
  return { fleet, orchestrators, userSettings, launcher, agent, set: (when) => { clock = at(when); } };
}

test('the schedule starts the orchestrator in its hours, holds it past its idle pause, and stops it only after its turn', async () => {
  const run = scheduleOnClock('2026-12-09T08:58:00Z');
  const { fleet, orchestrators, userSettings, launcher, agent } = run;
  userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon', from: '09:00', to: '18:00' });
  await orchestrators.tick();
  assert.equal(fleet.sessions().length, 0, 'nothing before the hours');

  run.set('2026-12-09T09:00:00Z');
  await orchestrators.tick();
  const [session] = fleet.sessions();
  assert.equal(session.orchestrator, true);
  assert.equal(session.title, 'Orchestrator');
  assert.equal(session.scheduledUntil, '2026-12-09T18:00:00.000Z');
  await fleet.checkStarting();
  await fleet.tick();
  assert.equal(session.status, 'running');
  assert.equal(launcher.started[0].env.WOODSHED_ORCHESTRATOR, '1');
  assert.equal(fleet.pauseOf(session), null, 'no pause shown in its hours');

  // Hours past its idle pause (1 h) and its lifetime (2 h): still running.
  for (const hour of [11, 13, 15, 17]) {
    run.set(`2026-12-09T${hour}:30:00Z`);
    await fleet.tick();
    await orchestrators.tick();
  }
  assert.equal(session.status, 'running');

  // 18:00 with a turn going on: it waits, and the fleet's own limits do not stop it either.
  agent.state = 'working';
  await fleet.tick();
  run.set('2026-12-09T18:00:30Z');
  await orchestrators.tick();
  await fleet.tick();
  assert.equal(session.status, 'running', 'never stopped in the middle of a turn');
  run.set('2026-12-09T18:05:00Z');
  await fleet.tick();
  await orchestrators.tick();
  assert.equal(session.status, 'running');

  // The turn ends: the next tick stops it, as its person would.
  agent.state = 'done';
  await fleet.tick();
  await orchestrators.tick();
  assert.equal(session.status, 'stopped');
  assert.equal(session.stopReason, 'its working hours ended');
  assert.equal(session.stoppedBy, 'joel');
  assert.equal(session.scheduledUntil, null);

  // The next morning the same session is resumed, its conversation with it.
  run.set('2026-12-10T09:00:10Z');
  await orchestrators.tick();
  assert.equal(fleet.sessions().length, 1);
  assert.ok(['queued', 'starting', 'running'].includes(session.status));
  assert.equal(session.scheduledUntil, '2026-12-10T18:00:00.000Z');
});

test('the orchestrator is never tainted, and gets no production MCP server', async () => {
  const run = scheduleOnClock('2026-12-09T10:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon' });
  await run.orchestrators.tick();
  const [session] = run.fleet.sessions();
  await run.fleet.checkStarting();
  await assert.rejects(run.fleet.taint(session, { why: 'test' }), { shown: true, message: /never uses production data/ });
  assert.equal(session.taintedAt, undefined);
  assert.equal(run.launcher.started[0].env.WOODSHED_PROD_MCP, undefined);
});

test('the orchestrator gets an ordinary MCP server but never a production one', async () => {
  const mcpServers = { forSession: () => [{ name: 'docs', production: false }, { name: 'woodshed-prod-mcp', production: true }] };
  const run = scheduleOnClock('2026-12-09T10:00:00Z', { mcpServers });
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon' });
  await run.orchestrators.tick();
  await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  await run.fleet.checkStarting();
  const [orchestrator, other] = run.launcher.started.map(({ env }) => env);
  assert.deepEqual(JSON.parse(orchestrator.WOODSHED_MCP_SERVERS), [{ name: 'docs', production: false }]);
  assert.equal(orchestrator.WOODSHED_PROD_MCP, undefined);
  assert.deepEqual(JSON.parse(other.WOODSHED_MCP_SERVERS).map((x) => x.name), ['docs', 'woodshed-prod-mcp'], 'any other session of theirs still gets it');
  assert.equal(other.WOODSHED_PROD_MCP, '1');
});

test('someone no longer a member gets no orchestrator started, and one running is let go to their limits', async () => {
  let member = false;
  const run = scheduleOnClock('2026-12-09T10:00:00Z', { allowed: () => member });
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon' });
  await run.orchestrators.tick();
  assert.equal(run.fleet.sessions().length, 0, 'their setting outlives their removal, and starts nothing');
  member = true;
  await run.orchestrators.tick();
  const [session] = run.fleet.sessions();
  assert.equal(session.scheduledUntil, '2026-12-09T18:00:00.000Z');
  member = false;
  await run.orchestrators.tick();
  assert.equal(session.scheduledUntil, null);
});

test('a hand-off keeps the orchestrator: the new session is it, with its hours, and the old one is ordinary', async () => {
  const run = scheduleOnClock('2026-12-09T10:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon' });
  await run.orchestrators.tick();
  const [from] = run.fleet.sessions();
  await run.fleet.checkStarting();
  await run.fleet.tick();
  assert.equal(from.status, 'running');
  const next = await run.fleet.handOffPrivate({ owner: 'joel', id: from.id, conversation: false, agent: 'codex' });
  assert.equal(next.orchestrator, true);
  assert.equal(next.scheduledUntil, '2026-12-09T18:00:00.000Z');
  assert.equal(from.orchestrator, null);
  assert.equal(run.orchestrators.sessionOf('joel').id, next.id);
  await run.orchestrators.tick();
  assert.equal(run.fleet.sessions().filter((s) => s.orchestrator).length, 1, 'no second one started');
});
