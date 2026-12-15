// Waking a person's orchestrator when something needs them (orchestrator.mjs, the watch): what counts, the note, each
// setting, and the real fleet with the batch's timer run by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { changesOf, createOrchestrators, noteFor, ORCHESTRATOR_DEFAULTS, prStandingOf, snapshotOf, statusOf, UNSTARTED_ORCHESTRATOR, wakeAllowed, wakePlan, WAKE_BATCH_MS } from './orchestrator.mjs';
import { createSessionStarts } from './sessionStarts.mjs';
import { run as runCli } from '../session/startSessions.mjs';
import { createUserSettings } from './userSettings.mjs';
import { createFleet } from './fleet.mjs';

const at = (iso) => Date.parse(iso);
// Wednesday 2026-12-09: 10:00 in Lisbon is in the default hours (Mon–Fri 09:00–18:00), 20:00 is not.
const IN_HOURS = at('2026-12-09T10:00:00Z');
const OUT_OF_HOURS = at('2026-12-09T20:00:00Z');
const HOURS = { ...ORCHESTRATOR_DEFAULTS, on: true, timeZone: 'Europe/Lisbon' };
const NEEDED = { ...ORCHESTRATOR_DEFAULTS, on: true, when: 'needed' };
const stopped = { id: 'o1', status: 'stopped', orchestrator: true };

test('a wake is allowed with only when needed, or outside the hours with wake; never in them, with off, or turned off', () => {
  assert.equal(wakeAllowed(NEEDED, IN_HOURS), true);
  assert.equal(wakeAllowed(NEEDED, OUT_OF_HOURS), true);
  assert.equal(wakeAllowed(HOURS, IN_HOURS), false, 'in its hours the schedule runs it');
  assert.equal(wakeAllowed(HOURS, OUT_OF_HOURS), true);
  assert.equal(wakeAllowed({ ...HOURS, outside: 'off' }, OUT_OF_HOURS), false);
  assert.equal(wakeAllowed({ ...HOURS, outside: 'off' }, IN_HOURS), false);
  assert.equal(wakeAllowed({ ...NEEDED, on: false }, OUT_OF_HOURS), false);
  assert.equal(wakeAllowed({ ...HOURS, on: false }, OUT_OF_HOURS), false);
});

test('a wake resumes a stopped orchestrator, starts one that never ran, and leaves one running alone', () => {
  assert.deepEqual(wakePlan({ settings: NEEDED, session: stopped, now: IN_HOURS }), { do: 'resume' });
  assert.deepEqual(wakePlan({ settings: NEEDED, session: { ...stopped, status: 'failed' }, now: IN_HOURS }), { do: 'resume' });
  assert.deepEqual(wakePlan({ settings: NEEDED, session: null, now: IN_HOURS }), { do: 'start' });
  assert.deepEqual(wakePlan({ settings: HOURS, session: stopped, now: OUT_OF_HOURS }), { do: 'resume' });
  assert.equal(wakePlan({ settings: HOURS, session: stopped, now: IN_HOURS }).do, null, 'stopped in its hours by its person: left stopped');
  assert.deepEqual(wakePlan({ settings: { ...HOURS, outside: 'off' }, session: stopped, now: IN_HOURS }), { do: null, why: 'it is in its working hours' },
    'the reason follows the clock, not only the setting');
  assert.deepEqual(wakePlan({ settings: { ...HOURS, outside: 'off' }, session: stopped, now: OUT_OF_HOURS }), { do: null, why: 'it stays off outside its hours' });
  assert.deepEqual(wakePlan({ settings: { ...NEEDED, on: false }, session: stopped, now: IN_HOURS }), { do: null, why: 'it is off' });
  // Up already: told at any hour, whatever waking allows; turned off, never.
  for (const settings of [NEEDED, HOURS, { ...HOURS, outside: 'off' }]) {
    for (const now of [IN_HOURS, OUT_OF_HOURS]) {
      assert.deepEqual(wakePlan({ settings, session: { ...stopped, status: 'running' }, now }), { do: 'send', running: true });
      assert.deepEqual(wakePlan({ settings, session: { ...stopped, status: 'starting' }, now }), { do: 'send' });
    }
  }
  assert.equal(wakePlan({ settings: { ...NEEDED, on: false }, session: { ...stopped, status: 'running' }, now: IN_HOURS }).do, null);
  assert.deepEqual(wakePlan({ settings: NEEDED, session: { ...stopped, status: 'stopping' }, now: IN_HOURS }), { do: 'later' });
  // A refused start is not asked again for ten minutes.
  assert.deepEqual(wakePlan({ settings: NEEDED, session: null, now: IN_HOURS, refusedAt: IN_HOURS - 60_000 }), { do: null, why: 'its last start was refused' });
  assert.equal(wakePlan({ settings: NEEDED, session: null, now: IN_HOURS, refusedAt: IN_HOURS - 11 * 60_000 }).do, 'start');
});

test('what needs the person: a question, a failed start, a stop mid-turn, and a pull request ready or failing', () => {
  const s = (fields) => ({ id: 's1', title: 'Retry Xero sync', owner: 'joel', ...fields });
  const view = () => null;
  const snap = (session, before = null) => snapshotOf(session, view, before);
  const running = snap(s({ status: 'running', state: 'working' }));
  assert.deepEqual(changesOf(s({ status: 'running', state: 'needs-you' }), null, snap(s({ status: 'running', state: 'needs-you' }))), [], 'first seen: nothing changed');
  assert.deepEqual(changesOf(s({ status: 'running', state: 'needs-you' }), running, snap(s({ status: 'running', state: 'needs-you' }), running)).map((c) => c.kind), ['asks']);
  const asking = snap(s({ status: 'running', state: 'needs-you' }), running);
  assert.deepEqual(changesOf(s({ status: 'running', state: 'needs-you' }), asking, asking), [], 'still asking is not asking again');
  const starting = snap(s({ status: 'starting' }));
  assert.deepEqual(changesOf(s({ status: 'failed' }), starting, snap(s({ status: 'failed' }), starting)).map((c) => c.kind), ['failed']);

  const stop = (fields, before = running) => {
    const session = s({ status: 'stopped', state: null, ...fields });
    return changesOf(session, before, snap(session, before)).map((c) => c.kind);
  };
  assert.deepEqual(stop({ stopReason: 'container exited' }), ['stopped']);
  assert.deepEqual(stop({ stopReason: 'ran for 4 h' }), ['stopped'], 'its lifetime ran out mid-turn');
  assert.deepEqual(stop({ stopReason: 'idle for 1 h' }), [], 'an idle pause');
  assert.deepEqual(stop({ stopReason: 'stopped', stoppedBy: 'joel' }), [], 'its person stopped it');
  assert.deepEqual(stop({ stopReason: 'handed off', handedOffTo: 's2' }), [], 'handed off');
  assert.deepEqual(stop({ stopReason: 'ran for 4 h' }, snap(s({ status: 'running', state: 'done' }))), [], 'its turn was done');
  assert.deepEqual(stop({ stopReason: 'did not start in time' }, snap(s({ status: 'queued' }), snap(s({ status: 'running', state: 'done' })))), ['stopped'],
    'a run that never came up, whatever the run before it did');

  const url = 'https://github.com/o/r/pull/26352';
  const pr = (fields) => ({ number: 26352, state: 'open', review: 'pending', checks: { pass: 3, fail: 0, pending: 1, total: 4 }, ...fields });
  assert.equal(prStandingOf(pr({})), null);
  assert.equal(prStandingOf(pr({ checks: { pass: 3, fail: 1, pending: 0, total: 4 } })), 'failing');
  assert.equal(prStandingOf(pr({ review: 'changes' })), 'changes');
  assert.equal(prStandingOf(pr({ review: 'approved', checks: { pass: 4, fail: 0, pending: 0, total: 4 } })), 'ready');
  assert.equal(prStandingOf(pr({ review: 'approved' })), null, 'a check still running');
  assert.equal(prStandingOf(pr({ state: 'draft', checks: { pass: 3, fail: 1, pending: 0, total: 4 } })), null, 'a draft is its session\'s own');
  assert.equal(prStandingOf(pr({ state: 'merged', review: null, checks: null })), null);
  let read = pr({});
  const withPr = s({ status: 'running', state: 'done', prUrl: url });
  const before = snapshotOf(withPr, () => read, snap(s({ status: 'running', state: 'done' })));
  read = pr({ checks: { pass: 3, fail: 1, pending: 0, total: 4 } });
  const after = snapshotOf(withPr, () => read, before);
  assert.deepEqual(changesOf(withPr, before, after), [{ id: 's1', title: 'Retry Xero sync', kind: 'pr', url, standing: 'failing' }]);
  assert.deepEqual(snapshotOf(withPr, () => null, after).prs, { [url]: 'failing' }, 'a chip not read keeps what was read');
});

test('the note is one line of ids and titles, in the shape its rules expect', () => {
  const note = noteFor([
    { kind: 'asks', id: 'a1b2c3d4', title: 'Retry "Xero"\nsync' },
    { kind: 'pr', id: 'e5f6a7b8', title: 'Fix totals', url: 'https://github.com/o/r/pull/26352', standing: 'failing' },
    { kind: 'stopped', id: 'c9d0e1f2', title: 'Migrate', why: 'container exited' },
    { kind: 'failed', id: 'f3a4b5c6', title: '' },
  ]);
  assert.equal(note, '[Woodshed] While you were stopped: "Retry \'Xero\' sync" (a1b2c3d4) asks a question or waits for an approval'
    + ' · PR #26352 checks failed, from "Fix totals" (e5f6a7b8) · "Migrate" (c9d0e1f2) stopped with its work unfinished (container exited)'
    + ' · "A session" (f3a4b5c6) did not start.');
  const many = noteFor(Array.from({ length: 11 }, (_, i) => ({ kind: 'failed', id: `id${i}`, title: `S${i}` })));
  assert.match(many, / · and 3 more\.$/);
  assert.equal(noteFor([{ kind: 'asked', id: 'a1b2c3d4', title: 'Fix the sync', of: 'o1' }], { running: true }),
    '[Woodshed] Needs your person: "Fix the sync" (a1b2c3d4) asked you a question, in its message typed in here.');
});

test('a question asked of the orchestrator itself is a change; one asked of another session is that one\'s', () => {
  const s = (fields) => ({ id: 's1', title: 'Fix the sync', owner: 'joel', status: 'running', state: 'done', ...fields });
  const before = snapshotOf(s({}), () => null);
  const asking = s({ askedAt: '2026-12-09T20:00:00Z', askedOf: 'o1' });
  const after = snapshotOf(asking, () => null, before);
  assert.deepEqual(changesOf(asking, before, after, { orchestratorId: 'o1' }), [{ id: 's1', title: 'Fix the sync', kind: 'asked', of: 'o1' }]);
  assert.deepEqual(changesOf(asking, before, after, { orchestratorId: 'o2' }), [], 'asked of another session');
  assert.deepEqual(changesOf(asking, before, after), [], 'no orchestrator');
  assert.deepEqual(changesOf(asking, after, snapshotOf(asking, () => null, after), { orchestratorId: 'o1' }), [], 'the same question is not asked again');
});

test('Right now shows a refused wake and a failed one with only when needed', () => {
  assert.deepEqual(statusOf({ settings: NEEDED, session: null, now: IN_HOURS, refused: 'save your Claude token on My settings first' }),
    { state: 'refused', why: 'save your Claude token on My settings first', sessionId: null });
  assert.equal(statusOf({ settings: NEEDED, session: { ...stopped, status: 'failed', error: 'no room' }, now: IN_HOURS }).state, 'failed');
  assert.equal(statusOf({ settings: { ...HOURS, outside: 'off' }, session: null, now: OUT_OF_HOURS, refused: 'x' }).state, 'outside', 'nothing is tried outside with off');
});

// The real fleet and the watch, on a clock the test moves; statusd answers each session's state from `states`, and the
// batch's timers wait in `timers` until the test runs them.
function watchOnClock(start, { startAnswer = null, chips = new Map() } = {}) {
  let clock = at(start);
  const now = () => clock;
  const states = new Map();
  const typed = [];
  // Each session's start token, as its container gets it (WOODSHED_START_TOKEN), for its `woodshed-session`.
  const tokens = new Map();
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    stopped: [],
    async start(id, env) {
      if (env.WOODSHED_START_TOKEN) tokens.set(id, env.WOODSHED_START_TOKEN);
      return { ref: `c-${Math.random()}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async find() { return null; },
    async taskState() { return { alive: true }; },
    async taskStates(refs) { return new Map(refs.map((ref) => [ref, { alive: !this.stopped.includes(ref) }])); },
    async isAlive(ref) { return !this.stopped.includes(ref); },
    async logTail() { return ''; },
    async stop(ref) { this.stopped.push(ref); },
  };
  const statusd = async (session, method, path, opts = {}) => {
    if (path === '/status') return { state: states.get(session.id) ?? 'done', safeSend: true, agentOnlySend: true };
    // As statusd: nothing is typed while the agent works or has a prompt of its own on screen.
    if (path === '/send' && ['working', 'needs-you'].includes(states.get(session.id))) throw Object.assign(new Error('busy'), { status: 409, body: { why: states.get(session.id) } });
    if (path === '/send') typed.push({ id: session.id, text: opts.body.text });
    return { ok: true, committed: false, head: 'abc' };
  };
  const store = { state: { sessions: [], github: null }, save() {} };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 9, maxPrivatePerPerson: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000, startTimeoutMs: 900_000 }, sessionEnv: {}, ghToken: 'gh', pollMs: 30_000, fallbackPollMs: 300_000,
  };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets: null, now });
  const fleet = createFleet({ config, store, launcher, github: { defaultBranch: async () => 'main' }, statusd, userSettings, now, later: () => {} });
  const timers = [];
  const calls = { start: 0, resume: 0 };
  const orchestrators = createOrchestrators({
    fleet, userSettings, now, later: (fn, ms) => timers.push({ fn, ms }), prView: (url) => chips.get(url) ?? null,
    start: async (login) => {
      calls.start += 1;
      if (startAnswer) return startAnswer;
      return { status: 201, body: await fleet.startPrivate({ owner: login, prompt: 'p', name: 'Orchestrator', orchestrator: true }) };
    },
    resume: async (login, id) => {
      calls.resume += 1;
      return { status: 201, body: await fleet.resumePrivate({ owner: login, id }) };
    },
  });
  orchestrators.watch();
  // Runs the timers due, as the batch's time running out would.
  const elapse = async () => {
    const due = timers.splice(0);
    for (const t of due) await t.fn();
    return due;
  };
  // Every session read once, as the live check would.
  const read = async () => {
    await fleet.checkStarting();
    await fleet.tick();
  };
  return { fleet, orchestrators, userSettings, states, typed, tokens, timers, calls, elapse, read, set: (when) => { clock = at(when); } };
}

async function stoppedOrchestrator(run) {
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await run.read();
  await run.fleet.stop(o, 'idle for 1 h');
  return o;
}

test('with only when needed, a session that asks its person resumes the stopped orchestrator, with one note', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const o = await stoppedOrchestrator(run);
  assert.equal(o.status, 'stopped');
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Retry the sync', name: 'Retry Xero sync' });
  const b = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Migrate', name: 'Migrate' });
  run.states.set(a.id, 'working');
  run.states.set(b.id, 'working');
  await run.read();
  assert.equal(run.timers.length, 0, 'working sessions need nobody');

  // Both ask within the batch: one wake, one note.
  run.states.set(a.id, 'needs-you');
  await run.read();
  assert.equal(run.timers.length, 1);
  assert.equal(run.timers[0].ms, WAKE_BATCH_MS);
  run.states.set(b.id, 'needs-you');
  await run.read();
  assert.equal(run.timers.length, 1, 'gathered into the batch already waiting');
  assert.equal(o.status, 'stopped', 'nothing until the batch\'s time is up');
  await run.elapse();
  assert.equal(run.calls.resume, 1);
  assert.equal(run.calls.start, 0);
  assert.ok(['queued', 'starting', 'running'].includes(o.status));
  assert.equal(o.scheduledUntil ?? null, null, 'not held: it pauses on its person\'s own limits');
  // Held until it is at its prompt, then typed in.
  await run.read();
  const notes = run.typed.filter((t) => t.id === o.id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, `[Woodshed] While you were stopped: "Retry Xero sync" (${a.id}) asks a question or waits for an approval · "Migrate" (${b.id}) asks a question or waits for an approval.`);
});

test('an orchestrator that never ran is started; one running is told too; its own changes wake nothing', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  run.states.set(a.id, 'working');
  await run.read();
  run.states.set(a.id, 'needs-you');
  await run.read();
  await run.elapse();
  assert.equal(run.calls.start, 1);
  const o = run.orchestrators.sessionOf('joel');
  assert.equal(o.orchestrator, true);
  assert.equal(o.pendingMessages.length, 1, 'the note waits for its prompt');
  await run.read();
  assert.equal(o.status, 'running');
  assert.equal(run.typed.filter((t) => t.id === o.id).length, 1);

  // Running: told as well, with nothing started or resumed.
  run.states.set(a.id, 'working');
  await run.read();
  run.states.set(a.id, 'needs-you');
  await run.read();
  await run.elapse();
  await run.read();
  const told = run.typed.filter((t) => t.id === o.id);
  assert.equal(told.length, 2);
  assert.match(told[1].text, /^\[Woodshed\] Needs your person: ".*" \(\w+\) asks a question or waits for an approval\.$/);
  assert.equal(run.calls.start + run.calls.resume, 1);

  // Its own question, and its own stop, are not something that needs its person.
  run.states.set(o.id, 'needs-you');
  await run.read();
  await run.fleet.stop(o, 'container exited');
  assert.equal(run.timers.length, 0);
});

test('in the hours, or outside them with off, or turned off, nothing is woken', async () => {
  for (const [when, settings] of [['2026-12-09T10:00:00Z', { on: true, timeZone: 'Europe/Lisbon' }], ['2026-12-09T20:00:00Z', { on: true, timeZone: 'Europe/Lisbon', outside: 'off' }], ['2026-12-09T20:00:00Z', { on: false }]]) {
    const run = watchOnClock(when);
    run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
    const o = await stoppedOrchestrator(run);
    run.userSettings.setOrchestrator('joel', { when: 'hours', ...settings });
    const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
    run.states.set(a.id, 'working');
    await run.read();
    run.states.set(a.id, 'needs-you');
    await run.read();
    await run.elapse();
    assert.equal(o.status, 'stopped', JSON.stringify(settings));
    assert.equal(run.calls.resume, 0);
  }
  // Outside the hours with wake, it is.
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const o = await stoppedOrchestrator(run);
  run.userSettings.setOrchestrator('joel', { when: 'hours', timeZone: 'Europe/Lisbon', outside: 'wake' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  run.states.set(a.id, 'working');
  await run.read();
  await run.fleet.stop(a, 'container exited');
  await run.elapse();
  assert.equal(run.calls.resume, 1);
  assert.match(o.pendingMessages[0].text ?? o.pendingMessages[0], /stopped with its work unfinished \(container exited\)/);
});

test('a question answered before the batch is up wakes nothing', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  await stoppedOrchestrator(run);
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  run.states.set(a.id, 'working');
  await run.read();
  run.states.set(a.id, 'needs-you');
  await run.read();
  run.states.set(a.id, 'working');
  await run.read();
  await run.elapse();
  assert.equal(run.calls.resume, 0);
});

test('a refused start is shown, and not asked again at each thing that needs its person', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z', { startAnswer: { status: 400, body: { error: 'save your Claude token on My settings first' } } });
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  const ask = async () => {
    run.states.set(a.id, 'working');
    await run.read();
    run.states.set(a.id, 'needs-you');
    await run.read();
    await run.elapse();
  };
  await ask();
  assert.equal(run.calls.start, 1);
  assert.deepEqual(run.orchestrators.status('joel'), { state: 'refused', why: 'save your Claude token on My settings first', sessionId: null });
  run.set('2026-12-09T20:05:00Z');
  await ask();
  assert.equal(run.calls.start, 1, 'not asked again within ten minutes');
  run.set('2026-12-09T20:15:00Z');
  await ask();
  assert.equal(run.calls.start, 2, 'asked again by the next thing after that');
});

test('pull requests: what a console that just started reads first is where they stand; a change after it wakes', async () => {
  const url = 'https://github.com/o/r/pull/26352';
  const chips = new Map();
  const pr = (fields) => ({ number: 26352, state: 'open', review: 'pending', checks: { pass: 4, fail: 0, pending: 0, total: 4 }, ...fields });
  // A session with a pull request, already on the list when the console starts: its chip is not read yet.
  const run = watchOnClock('2026-12-09T20:00:00Z', { chips });
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const o = await stoppedOrchestrator(run);
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix totals', name: 'Fix totals' });
  await run.read();
  a.prUrl = url;
  const restarted = createOrchestrators({
    fleet: run.fleet, userSettings: run.userSettings, now: () => at('2026-12-09T20:00:00Z'), prView: (u) => chips.get(u) ?? null,
    later: (fn, ms) => run.timers.push({ fn, ms }),
    start: async () => assert.fail('nothing to start'),
    resume: async (login, id) => { run.calls.resume += 1; return { status: 201, body: await run.fleet.resumePrivate({ owner: login, id }) }; },
  });
  restarted.watch();
  // Its first read says it is already approved and green, and another is failing: neither is news.
  chips.set(url, pr({ review: 'approved' }));
  await restarted.tick();
  assert.equal(run.timers.length, 0, 'read for the first time after the start: nothing changed');
  // Then a check fails: that is.
  chips.set(url, pr({ checks: { pass: 3, fail: 1, pending: 0, total: 4 } }));
  await restarted.tick();
  assert.equal(run.timers.length, 1);
  await run.elapse();
  assert.equal(run.calls.resume, 1);
  assert.match(o.pendingMessages[0].text ?? o.pendingMessages[0], new RegExp(`PR #26352 checks failed, from "Fix totals" \\(${a.id}\\)`));
});

test('a pull request opened after the session was first seen wakes on its first read', async () => {
  const url = 'https://github.com/o/r/pull/7';
  const chips = new Map();
  const run = watchOnClock('2026-12-09T20:00:00Z', { chips });
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  await stoppedOrchestrator(run);
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix it' });
  await run.read();
  a.prUrl = url;
  chips.set(url, { number: 7, state: 'open', review: 'changes', checks: null });
  await run.orchestrators.tick();
  assert.equal(run.timers.length, 1);
  await run.elapse();
  assert.equal(run.calls.resume, 1);
});

test('a running orchestrator, in its hours, gets the note held until its turn is over, never mid-turn', async () => {
  const run = watchOnClock('2026-12-09T10:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon' });
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Retry the sync', name: 'Retry Xero sync' });
  run.states.set(o.id, 'working');
  run.states.set(a.id, 'working');
  await run.read();
  assert.equal(o.status, 'running');

  // Moves that need nobody: no batch, nothing typed.
  run.states.set(a.id, 'done');
  await run.read();
  run.states.set(a.id, 'working');
  await run.read();
  assert.equal(run.timers.length, 0);

  run.states.set(a.id, 'needs-you');
  await run.read();
  await run.elapse();
  assert.equal(run.calls.resume + run.calls.start, 0, 'it is up: nothing started');
  assert.equal(run.typed.filter((t) => t.id === o.id).length, 0, 'mid-turn: held');
  assert.equal(o.pendingMessages.length, 1);
  await run.read();
  assert.equal(run.typed.filter((t) => t.id === o.id).length, 0, 'still working: still held');
  run.states.set(o.id, 'done');
  await run.read();
  const told = run.typed.filter((t) => t.id === o.id);
  assert.deepEqual(told.map((t) => t.text), [`[Woodshed] Needs your person: "Retry Xero sync" (${a.id}) asks a question or waits for an approval.`]);
});

test('a question a session asks the stopped orchestrator wakes it; asked of a running one, its message is enough', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const o = await stoppedOrchestrator(run);
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
  await run.read();
  // As sessionStarts does for `reply --question`: the message held for the orchestrator's prompt, the question noted.
  await run.fleet.send(o, '[Message from session …]\n\nMerge now, or after QA?');
  run.fleet.noteQuestion(a, { to: o.id });
  assert.equal(run.timers.length, 1);
  await run.elapse();
  assert.equal(run.calls.resume, 1);
  await run.read();
  const told = run.typed.filter((t) => t.id === o.id).map((t) => t.text);
  assert.deepEqual(told, ['[Message from session …]\n\nMerge now, or after QA?',
    `[Woodshed] While you were stopped: "Fix the sync" (${a.id}) asked you a question, in its message typed in here.`]);

  // Running now: the next question needs no note on top of its message.
  run.states.set(a.id, 'working');
  await run.read();
  run.states.set(a.id, 'done');
  await run.read();
  await run.fleet.send(o, '[Message from session …]\n\nAnd the changelog?');
  run.fleet.noteQuestion(a, { to: o.id });
  await run.elapse();
  await run.read();
  assert.equal(run.typed.filter((t) => t.id === o.id && t.text.startsWith('[Woodshed]')).length, 1, 'no second note');
  assert.equal(run.calls.resume + run.calls.start, 1);
});

test('a tainted session\'s note names its state only, never what its agent said', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Check prod', name: 'Check prod' });
  run.states.set(a.id, 'working');
  await run.read();
  Object.assign(a, { taintedAt: '2026-12-09T20:00:00Z', lastMessage: { role: 'claude', text: 'Customer 42 owes 1,234.56', at: '2026-12-09T20:00:00Z' } });
  run.states.set(a.id, 'needs-you');
  await run.read();
  await run.elapse();
  await run.read();
  const told = run.typed.filter((t) => t.id === o.id).map((t) => t.text);
  assert.deepEqual(told, [`[Woodshed] Needs your person: "Check prod" (${a.id}) asks a question or waits for an approval.`]);
  // Without the session's own id, which is random and may hold a 42 of its own (9c42666f).
  assert.doesNotMatch(told[0].replace(a.id, ''), /42|1,234/);
});

test('an orchestrator on but never run gets a session\'s `reply --question`, and is started for it', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  // The console's session API on the same fleet, as installation.mjs makes it, and the session's own command line.
  const starts = createSessionStarts({
    fleet: run.fleet, config: { publicUrl: 'https://console.test' }, startMine: async () => ({ status: 403, body: {} }),
    orchestratorOf: (login) => (run.userSettings.orchestrator(login).on ? run.orchestrators.sessionOf(login) : null),
    orchestratorOn: (login) => run.userSettings.orchestrator(login).on,
  });
  const server = http.createServer((req, res) => starts.handle(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
    await run.read();
    assert.equal(run.orchestrators.sessionOf('joel'), null, 'it has never run');
    const cli = async (...argv) => {
      const out = [];
      const code = await runCli({
        argv, env: { WOODSHED_CONSOLE_URL: `http://127.0.0.1:${server.address().port}` }, readFile: () => run.tokens.get(a.id),
        stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => out.push(t) },
      });
      return { code, out: out.join('') };
    };

    const asked = await cli('reply', '--question', 'Merge now, or after QA?');
    assert.equal(asked.code, 0, asked.out);
    assert.match(asked.out, /^Held for your person's orchestrator, which has not run yet: it gets it as it starts\. Your question starts it/);
    assert.equal(a.askedOf, UNSTARTED_ORCHESTRATOR, 'the rail shows the session as asking');
    assert.equal(run.timers.length, 1, 'the watch saw the question');

    await run.elapse();
    assert.equal(run.calls.start, 1, 'started for it, as When it runs `needed` lets it be');
    const o = run.orchestrators.sessionOf('joel');
    assert.ok(o && o.orchestrator);
    assert.equal(a.askedOf, o.id, 'the question names it now');
    assert.equal(a.forOrchestrator, null, 'nothing left held');
    await run.read();
    const told = run.typed.filter((t) => t.id === o.id).map((t) => t.text);
    assert.equal(told.length, 2);
    assert.match(told[0], new RegExp(`^\\[Message from session ${a.id} "Fix the sync", another session of your person's\\. Answer it with: woodshed-session send ${a.id} "<answer>"\\]\\nIts page: .*\\n\\nMerge now, or after QA\\?$`));
    assert.equal(told[1], `[Woodshed] While you were stopped: "Fix the sync" (${a.id}) asked you a question, in its message typed in here.`);
    assert.deepEqual(a.messages.map((m) => [m.dir, m.with, m.question, m.text]), [['out', o.id, true, 'Merge now, or after QA?']]);

    // Once it runs, a reply goes to it as to any session.
    const again = await cli('reply', 'And the changelog is done.');
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, new RegExp(`your person's orchestrator \\(session ${o.id}\\)`));
    assert.equal(run.calls.start, 1);
  } finally {
    server.close();
  }
});

test('a message held for an orchestrator that never ran waits for its hours, and goes to the one they start', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  // Working hours with `off` outside them: a question at 20:00 starts nothing.
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon', outside: 'off' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
  await run.read();
  run.fleet.holdForOrchestrator(a, { at: 'x', said: 'Which branch?', text: '[Message from session …]\n\nWhich branch?', whole: null, fileName: null, question: true });
  run.fleet.noteQuestion(a, { to: UNSTARTED_ORCHESTRATOR });
  await run.elapse();
  assert.equal(run.calls.start, 0, 'outside its hours, with off: not started');
  // Paused meanwhile: the question it had open goes, its message stays for the orchestrator.
  await run.fleet.stop(a, 'idle for 1 h');
  assert.equal(a.askedAt, null);
  assert.equal(a.forOrchestrator.length, 1);
  // Its person starts it (or its hours do): it gets the message.
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await run.read();
  await run.read();
  assert.deepEqual(run.typed.filter((t) => t.id === o.id).map((t) => t.text), ['[Message from session …]\n\nWhich branch?']);
  assert.equal(a.forOrchestrator, null);
});

test('a console that restarts while a question waits for an orchestrator that never ran still starts one for it', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
  await run.read();
  run.fleet.holdForOrchestrator(a, { at: 'x', said: 'Which branch?', text: '[Message from session …]\n\nWhich branch?', whole: null, fileName: null, question: true });
  run.fleet.noteQuestion(a, { to: UNSTARTED_ORCHESTRATOR });
  assert.equal(run.timers.length, 1);
  // The console stops before the batch is up: its timer and what it gathered go with it. The next one's watch starts.
  run.timers.length = 0;
  const timers = [];
  const calls = { start: 0 };
  const again = createOrchestrators({
    fleet: run.fleet, userSettings: run.userSettings, now: () => at('2026-12-09T20:00:20Z'), later: (fn, ms) => timers.push({ fn, ms }),
    start: async (login) => {
      calls.start += 1;
      return { status: 201, body: await run.fleet.startPrivate({ owner: login, prompt: 'p', name: 'Orchestrator', orchestrator: true }) };
    },
    resume: async () => ({ status: 500, body: {} }),
  });
  again.watch();
  assert.equal(timers.length, 1, 'the waiting question is gathered again');
  for (const t of timers.splice(0)) await t.fn();
  assert.equal(calls.start, 1);
  // A question already asked of one that runs is not a change at a restart: its message is already in.
  const once = createOrchestrators({ fleet: run.fleet, userSettings: run.userSettings, now: () => at('2026-12-09T20:01:00Z'), later: (fn, ms) => timers.push({ fn, ms }), start: async () => ({ status: 500, body: {} }), resume: async () => ({ status: 500, body: {} }) });
  once.watch();
  assert.equal(timers.length, 0);
});

test('a session that has seen production data since its message was held sends it nothing, and nothing stays held', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon', outside: 'off' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Check prod', name: 'Check prod' });
  await run.read();
  run.fleet.holdForOrchestrator(a, { at: 'x', said: 'Harmless', text: '[Message from session …]\n\nHarmless', whole: null, fileName: null, question: true });
  run.fleet.noteQuestion(a, { to: UNSTARTED_ORCHESTRATOR });
  await run.elapse();
  assert.equal(run.calls.start, 0, 'outside its hours, with off');
  // Locked down afterwards (fleet.taint's record of it), then its person starts their orchestrator.
  a.taintedAt = new Date(at('2026-12-09T20:05:00Z')).toISOString();
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await run.read();
  await run.read();
  assert.deepEqual(run.typed.filter((t) => t.id === o.id), [], 'nothing of it typed in');
  assert.equal(a.forOrchestrator, null, 'and nothing left to send later');
  assert.deepEqual(o.pendingMessages, []);
});

test('a held message stays on its sender until it went: a delivery cut short loses none, and the next sends the rest once', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon', outside: 'off' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
  await run.read();
  for (const said of ['First', 'Second']) run.fleet.holdForOrchestrator(a, { at: 'x', said, text: `[Message from session …]\n\n${said}`, whole: null, fileName: null, question: false });
  // The console goes down as the first is sent: its send never finishes.
  const send = run.fleet.send;
  let cut = true;
  run.fleet.send = (...args) => (cut ? Promise.reject(new Error('the console stopped')) : send(...args));
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(a.forOrchestrator.map((m) => m.said), ['First', 'Second'], 'nothing taken off it that did not go');
  cut = false;
  await run.read();
  await run.read();
  assert.deepEqual(run.typed.filter((t) => t.id === o.id).map((t) => t.text), ['[Message from session …]\n\nFirst', '[Message from session …]\n\nSecond'], 'each once, in order');
  assert.equal(a.forOrchestrator, null);
  assert.equal(a.messages.length, 2);
});

test('a tainted session\'s held question starts nothing at a restart, and no longer waits for the orchestrator once one runs', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Check prod', name: 'Check prod' });
  await run.read();
  run.fleet.holdForOrchestrator(a, { at: 'x', said: 'Harmless', text: '[Message from session …]\n\nHarmless', whole: null, fileName: null, question: true });
  run.fleet.noteQuestion(a, { to: UNSTARTED_ORCHESTRATOR });
  a.taintedAt = new Date(at('2026-12-09T20:00:05Z')).toISOString();
  const timers = [];
  const again = createOrchestrators({ fleet: run.fleet, userSettings: run.userSettings, now: () => at('2026-12-09T20:00:20Z'), later: (fn, ms) => timers.push({ fn, ms }), start: async () => ({ status: 500, body: {} }), resume: async () => ({ status: 500, body: {} }) });
  again.watch();
  assert.equal(timers.length, 0, 'a restart gathers nothing for it');
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await run.read();
  assert.equal(a.forOrchestrator, null, 'dropped');
  assert.equal(a.askedOf, o.id, 'its question names the one that runs: no restart starts one for it');
});

test('a held message a prompt left in the orchestrator\'s box is not taken as sent; the rest go after it', async () => {
  const run = watchOnClock('2026-12-09T20:00:00Z');
  run.userSettings.setOrchestrator('joel', { on: true, timeZone: 'Europe/Lisbon', outside: 'off' });
  const a = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Fix the sync', name: 'Fix the sync' });
  await run.read();
  for (const said of ['Which branch?', 'And the changelog?']) run.fleet.holdForOrchestrator(a, { at: 'x', said, text: `[Message from session …]\n\n${said}`, whole: null, fileName: null, question: true });
  run.fleet.noteQuestion(a, { to: UNSTARTED_ORCHESTRATOR });
  // As fleet.send answers when a prompt came up as the first was typed: it sits in the box, unsent. Then the prompt is gone.
  const send = run.fleet.send;
  let prompts = 1;
  const outcomes = [];
  run.fleet.send = async (...args) => {
    const outcome = prompts-- > 0 ? 'in-box' : await send(...args);
    outcomes.push(outcome);
    return outcome;
  };
  const o = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  await run.read();
  await run.read();
  assert.equal(outcomes[0], 'in-box');
  assert.deepEqual(run.typed.filter((t) => t.id === o.id).map((t) => t.text), ['[Message from session …]\n\nAnd the changelog?'], 'the first is in its box, not typed twice');
  assert.deepEqual(a.messages.map((m) => m.text), ['And the changelog?'], 'only what went is noted as sent');
  assert.equal(a.forOrchestrator, null);
});
