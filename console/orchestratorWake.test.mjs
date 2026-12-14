import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createOrchestrators, ORCHESTRATOR_DEFAULTS, hoursAt } from './orchestrator.mjs';
import { prAttention, sessionAttention, wakeAllowed, wakeNote, WAKE_BATCH_MS } from './orchestratorWake.mjs';
import { createUserSettings } from './userSettings.mjs';
import { createFleet } from './fleet.mjs';

const at = (iso) => Date.parse(iso);
const LISBON = { ...ORCHESTRATOR_DEFAULTS, on: true, timeZone: 'Europe/Lisbon' };

test('a wake is allowed with only when needed, and with working hours only outside them when they say wake', () => {
  const inHours = { inHours: true };
  const outside = { inHours: false };
  assert.equal(wakeAllowed({ ...LISBON, when: 'needed' }, null), true);
  assert.equal(wakeAllowed({ ...LISBON, outside: 'wake' }, outside), true);
  assert.equal(wakeAllowed({ ...LISBON, outside: 'wake' }, inHours), false, 'in the hours the schedule keeps it running');
  assert.equal(wakeAllowed({ ...LISBON, outside: 'off' }, outside), false);
  assert.equal(wakeAllowed({ ...LISBON, outside: 'off' }, inHours), false);
  assert.equal(wakeAllowed({ ...LISBON, on: false, when: 'needed' }, null), false, 'off wakes nothing');
  assert.equal(wakeAllowed({ ...LISBON, on: false }, outside), false);
  // Wednesday 2026-12-09, 20:00 in Lisbon: outside Mon–Fri 09:00–18:00.
  assert.equal(wakeAllowed(LISBON, hoursAt(LISBON, at('2026-12-09T20:00:00Z'))), true);
  assert.equal(wakeAllowed(LISBON, hoursAt(LISBON, at('2026-12-09T10:00:00Z'))), false);
});

test('what of a session needs its person: a question, a failure, a stop mid-work; not a pause after its turn', () => {
  assert.equal(sessionAttention({ status: 'running', state: 'needs-you' }), 'asks');
  assert.equal(sessionAttention({ status: 'running', state: 'done', askedAt: '2026-12-09T10:00:00Z' }), 'asked');
  assert.equal(sessionAttention({ status: 'running', state: 'working' }), '');
  assert.equal(sessionAttention({ status: 'running', state: 'done' }), '');
  assert.equal(sessionAttention({ status: 'failed' }), 'failed');
  assert.equal(sessionAttention({ status: 'stopped', stopReason: 'did not start in time' }), 'failed');
  assert.equal(sessionAttention({ status: 'stopped', state: 'working', stopReason: 'container exited' }), 'unfinished');
  assert.equal(sessionAttention({ status: 'stopped', state: 'working', stopReason: 'ran for 8h', stoppedBy: null }), 'unfinished');
  assert.equal(sessionAttention({ status: 'stopped', state: 'working', stoppedBy: 'joel' }), '', 'its person stopped it');
  assert.equal(sessionAttention({ status: 'stopped', state: 'done', stopReason: 'idle for 1h' }), '');
  assert.equal(sessionAttention({ status: 'stopped', state: 'needs-you', stopReason: 'idle for 1h' }), 'asks', 'paused on its question: still asks');
  assert.equal(sessionAttention({ status: 'stopping', state: 'needs-you' }), undefined, 'between two states');
  assert.equal(sessionAttention({ status: 'queued' }), '');
});

test('what of a pull request needs its person, as Home reads it', () => {
  const pr = (fields) => ({ number: 7, title: 't', state: 'open', review: null, checks: null, queuePosition: null, ...fields });
  assert.equal(prAttention(null), null, 'not read yet');
  assert.equal(prAttention(pr({ checks: { pass: 3, fail: 1, pending: 0, total: 4 } })), 'fail');
  assert.equal(prAttention(pr({ review: 'changes' })), 'changes');
  assert.equal(prAttention(pr({ review: 'approved', checks: { pass: 4, fail: 0, pending: 0, total: 4 } })), 'ready');
  assert.equal(prAttention(pr({ review: 'approved', checks: { pass: 3, fail: 0, pending: 1, total: 4 } })), '', 'checks still running');
  assert.equal(prAttention(pr({ review: 'pending' })), '');
  assert.equal(prAttention(pr({ state: 'draft', checks: { pass: 0, fail: 1, pending: 0, total: 1 } })), '', 'a draft is not theirs yet');
  assert.equal(prAttention(pr({ state: 'merged' })), '');
});

test('the note is one line, decisions first, with each session\'s id and a title that cannot break it', () => {
  const note = wakeNote([
    { what: 'ready', id: 'aaa', title: 'Ship it', number: 12 },
    { what: 'fail', id: 'bbb', title: 'Fix login', number: 26352 },
    { what: 'asks', id: 'ccc', title: 'Retry "Xero"\nsync' },
  ]);
  assert.equal(note, '[Woodshed] While you were stopped: "Retry \'Xero\' sync" (ccc) asks you something · "Fix login" (bbb): PR #26352 checks failed · "Ship it" (aaa): PR #12 is ready to merge.');
  assert.match(wakeNote([{ what: 'failed', id: 'x', title: 'y' }], { started: true }), /^\[Woodshed\] Before you started: "y" \(x\) failed\.$/);
  assert.ok(wakeNote([{ what: 'asks', id: 'x', title: 'z'.repeat(500) }]).length < 160, 'a long title is cut');
});

// The real fleet and the orchestrators on a clock the test moves, with a launcher and statusd that stand in for
// sessions, each session's agent state its own, and what is typed into each kept.
function onClock(start, { settings, startAnswer = null, prs = new Map() } = {}) {
  let clock = at(start);
  const now = () => clock;
  const states = new Map();
  const typed = [];
  const starts = [];
  const resumes = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    started: [],
    stopped: [],
    gone: new Set(),
    failNext: false,
    async start(id, env) {
      if (this.failNext) {
        this.failNext = false;
        throw new Error('no room');
      }
      this.started.push({ id, env }); this.stopped = this.stopped.filter((r) => r !== `c-${id}`); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async find(id) { return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async taskStates(refs) { return new Map(refs.map((ref) => [ref, { alive: !this.stopped.includes(ref) && !this.gone.has(ref) }])); },
    async isAlive(ref) { return !this.stopped.includes(ref) && !this.gone.has(ref); },
    async logTail() { return ''; },
    async stop(ref) { this.stopped.push(ref); },
  };
  const statusd = async (session, method, path, opts = {}) => {
    if (path === '/status') return { state: states.get(session.id) ?? 'done', safeSend: true, agentOnlySend: true };
    if (path === '/send') {
      typed.push({ id: session.id, text: opts.body.text });
      return { ok: true };
    }
    return { ok: true, committed: false, head: 'abc' };
  };
  const store = { state: { sessions: [], github: null }, save() {} };
  const config = {
    projects: [{ name: 'r', repo: 'o/r', default: true }], label: 'woodshed', publicUrl: 'https://console.test', maxRunning: 10, maxPrivatePerPerson: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000, startTimeoutMs: 900_000 }, sessionEnv: {}, ghToken: 'gh', pollMs: 30_000, fallbackPollMs: 300_000,
  };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets: null, now });
  const fleet = createFleet({ config, store, launcher, github: { defaultBranch: async () => 'main' }, statusd, userSettings, now, later: () => {} });
  const orchestrators = createOrchestrators({
    fleet, userSettings, now,
    prView: (url) => prs.get(url) ?? null,
    // New session's and Resume's own checks are server.mjs's: here, the fleet's start and resume alone, or a refusal.
    start: async (login, { note = null } = {}) => {
      starts.push({ login, note });
      if (startAnswer) return startAnswer;
      return { status: 201, body: await fleet.startPrivate({ owner: login, prompt: note ? `p\n\n${note}` : 'p', name: 'Orchestrator', orchestrator: true }) };
    },
    resume: async (login, id) => {
      resumes.push(id);
      if (startAnswer) return startAnswer;
      return { status: 201, body: await fleet.resumePrivate({ owner: login, id }) };
    },
  });
  if (settings) userSettings.setOrchestrator('joel', settings);
  // Starts what is queued and reads every session once, as the console's own loops do.
  async function settle() {
    await fleet.checkStarting();
    await fleet.tick();
  }
  async function session(title, state = 'working') {
    const s = await fleet.startPrivate({ owner: 'joel', prompt: title, name: title });
    states.set(s.id, state);
    await settle();
    return s;
  }
  // An orchestrator that ran once and was paused when idle, as one in `needed` is between wakes.
  async function pausedOrchestrator() {
    const s = await fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
    await settle();
    await fleet.stop(s, 'idle for 1h');
    return s;
  }
  return {
    fleet, orchestrators, userSettings, launcher, states, typed, starts, resumes, settle, session, pausedOrchestrator,
    set: (when) => { clock = at(when); },
    later: (ms) => { clock += ms; },
  };
}

// A session starts asking its person, and the console sees it: the fleet's read, then the orchestrators' look.
async function ask(run, s) {
  run.states.set(s.id, 'needs-you');
  await run.fleet.tick();
  await run.orchestrators.tick();
}

// A tick of the orchestrators once the changes have been gathered for long enough.
async function afterBatch(run) {
  run.later(WAKE_BATCH_MS);
  await run.orchestrators.tick();
}

test('with only when needed, a session that starts asking resumes the paused orchestrator, with the note typed in', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const orchestrator = await run.pausedOrchestrator();
  const sync = await run.session('Retry Xero sync');
  await run.orchestrators.tick();
  assert.equal(orchestrator.status, 'stopped');

  run.states.set(sync.id, 'needs-you');
  await run.fleet.tick();
  await run.orchestrators.tick();
  assert.equal(orchestrator.status, 'stopped', 'gathered first, not woken at once');
  run.later(WAKE_BATCH_MS - 1_000);
  await run.orchestrators.tick();
  assert.equal(orchestrator.status, 'stopped');

  run.later(1_000);
  await run.orchestrators.tick();
  assert.deepEqual(run.resumes, [orchestrator.id], 'resumed, not a second one started');
  assert.equal(run.starts.length, 0);
  assert.equal(orchestrator.scheduledUntil ?? null, null, 'not held: it pauses on its person\'s own idle pause');
  assert.equal(run.typed.length, 0, 'held until it is at its prompt');
  await run.settle();
  assert.equal(orchestrator.status, 'running');
  assert.deepEqual(run.typed, [{ id: orchestrator.id, text: `[Woodshed] While you were stopped: "Retry Xero sync" (${sync.id}) asks you something.` }]);

  // It runs now: the next question is its own to see, and nothing more is typed in.
  const other = await run.session('Other');
  await ask(run, other);
  await afterBatch(run);
  await afterBatch(run);
  assert.equal(run.typed.length, 1);
  assert.equal(run.resumes.length, 1);
});

test('one that never ran is started with the note after its first prompt', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const sync = await run.session('Retry Xero sync');
  await run.orchestrators.tick();
  await ask(run, sync);
  await afterBatch(run);
  assert.equal(run.starts.length, 1);
  assert.equal(run.starts[0].note, `[Woodshed] Before you started: "Retry Xero sync" (${sync.id}) asks you something.`);
  const started = run.orchestrators.sessionOf('joel');
  assert.equal(started.orchestrator, true);
  await run.settle();
  assert.equal(run.typed.length, 0, 'the note was its prompt: nothing typed in again');
});

test('changes in a burst wake it once, with all of them, and what is no longer so by then is left out', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const orchestrator = await run.pausedOrchestrator();
  const asks = await run.session('Asks');
  const answered = await run.session('Answered');
  const dies = await run.session('Dies');
  await run.orchestrators.tick();

  run.states.set(asks.id, 'needs-you');
  run.states.set(answered.id, 'needs-you');
  await run.fleet.tick();
  await run.orchestrators.tick();
  run.later(10_000);
  // Its container ends mid-work, and the other question is answered in the TUI, both within the 30 s.
  run.launcher.gone.add(`c-${dies.id}`);
  run.states.set(answered.id, 'working');
  await run.fleet.tick();
  assert.equal(dies.status, 'stopped');
  await run.orchestrators.tick();
  run.later(WAKE_BATCH_MS - 10_000);
  await run.orchestrators.tick();
  assert.equal(run.resumes.length, 1, 'one wake');
  await run.settle();
  assert.equal(run.typed.length, 1);
  assert.equal(run.typed[0].id, orchestrator.id);
  assert.equal(run.typed[0].text, `[Woodshed] While you were stopped: "Asks" (${asks.id}) asks you something · "Dies" (${dies.id}) stopped with its work unfinished.`);
});

test('a pull request turning to failing checks wakes it, and one already failing at the first look does not', async () => {
  const url = 'https://github.com/o/r/pull/26352';
  const old = 'https://github.com/o/r/pull/1';
  const prs = new Map([[url, { number: 26352, state: 'open', review: 'pending', checks: { pass: 1, fail: 0, pending: 3, total: 4 } }],
    [old, { number: 1, state: 'open', review: null, checks: { pass: 0, fail: 2, pending: 0, total: 2 } }]]);
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' }, prs });
  await run.pausedOrchestrator();
  const s = await run.session('Fix login', 'done');
  s.prUrls = [old, url];
  await run.orchestrators.tick();
  await afterBatch(run);
  assert.equal(run.resumes.length, 0, 'what was so at the first look is no news');

  prs.set(url, { number: 26352, state: 'open', review: 'pending', checks: { pass: 3, fail: 1, pending: 0, total: 4 } });
  await run.orchestrators.tick();
  await afterBatch(run);
  await run.settle();
  assert.equal(run.typed.length, 1);
  assert.equal(run.typed[0].text, `[Woodshed] While you were stopped: "Fix login" (${s.id}): PR #26352 checks failed.`);
});

test('working hours: outside them with wake it is woken; with off, in them, or turned off, nothing wakes it', async () => {
  const cases = [
    // [what, when it happens, settings, woken]
    ['outside, wake', '2026-12-09T20:00:00Z', { ...LISBON, outside: 'wake' }, true],
    ['outside, off', '2026-12-09T20:00:00Z', { ...LISBON, outside: 'off' }, false],
    ['in the hours, stopped by its person', '2026-12-09T10:00:00Z', { ...LISBON, outside: 'wake' }, false],
    ['off', '2026-12-09T20:00:00Z', { ...LISBON, on: false, when: 'needed' }, false],
  ];
  for (const [what, when, settings, woken] of cases) {
    const run = onClock(when, { settings });
    const orchestrator = await run.pausedOrchestrator();
    // In the hours its person stopped it: the schedule leaves it until the next stretch, and so does a wake.
    await run.fleet.stop(orchestrator, 'stopped', { by: 'joel' });
    if (when.includes('T10:')) orchestrator.orchestratorStretch = new Date(at('2026-12-09T09:00:00Z')).toISOString();
    const s = await run.session('Asks');
    await run.orchestrators.tick();
    run.states.set(s.id, 'needs-you');
    await run.fleet.tick();
    await run.orchestrators.tick();
    await afterBatch(run);
    assert.equal(run.resumes.length, woken ? 1 : 0, what);
    assert.equal(run.starts.length, 0, what);
  }
});

test('the orchestrator\'s own changes never wake it', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const orchestrator = await run.fleet.startPrivate({ owner: 'joel', prompt: 'p', name: 'Orchestrator', orchestrator: true });
  run.states.set(orchestrator.id, 'needs-you');
  await run.settle();
  await run.orchestrators.tick();
  // It asks its person something, then is paused on it, and its container ends mid-turn on the next run.
  await run.fleet.stop(orchestrator, 'idle for 1h');
  await run.orchestrators.tick();
  await afterBatch(run);
  assert.equal(run.resumes.length, 0);
  assert.equal(run.starts.length, 0);
});

test('a refused start is shown on My settings and not asked again in a loop', async () => {
  const run = onClock('2026-12-09T20:00:00Z', {
    settings: { on: true, when: 'needed' },
    startAnswer: { status: 409, body: { error: 'save your Claude token on My settings first' } },
  });
  const s = await run.session('Asks');
  await run.orchestrators.tick();
  await ask(run, s);
  await afterBatch(run);
  assert.equal(run.starts.length, 1);
  assert.deepEqual(run.orchestrators.status('joel'), { state: 'refused', why: 'save your Claude token on My settings first', wake: true, sessionId: null });

  // Ticks go on, and nothing is asked again for the same question.
  for (let i = 0; i < 10; i += 1) await afterBatch(run);
  assert.equal(run.starts.length, 1);

  // Something new within 10 minutes of the refusal is not asked either.
  const other = await run.session('Other');
  await run.orchestrators.tick();
  await ask(run, other);
  await afterBatch(run);
  assert.equal(run.starts.length, 1);

  // Past them, the next thing that needs its person tries again.
  run.later(10 * 60_000);
  const third = await run.session('Third');
  await run.orchestrators.tick();
  await ask(run, third);
  await afterBatch(run);
  assert.equal(run.starts.length, 2);
  // A save on My settings clears what Right now says.
  run.orchestrators.changed('joel');
  assert.equal(run.orchestrators.status('joel').state, 'paused');
});

test('turning it on starts from a fresh look: what already needed its person then is not news', async () => {
  const run = onClock('2026-12-09T20:00:00Z');
  await run.pausedOrchestrator();
  const s = await run.session('Asks');
  run.states.set(s.id, 'needs-you');
  await run.fleet.tick();
  await run.orchestrators.tick();
  run.userSettings.setOrchestrator('joel', { on: true, when: 'needed' });
  await run.orchestrators.tick();
  await afterBatch(run);
  assert.equal(run.resumes.length, 0);
});

test('a wake whose start failed keeps its note held, and the next wake says only what it did not', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const orchestrator = await run.pausedOrchestrator();
  const first = await run.session('First');
  const second = await run.session('Second');
  await run.orchestrators.tick();
  run.launcher.failNext = true;
  await ask(run, first);
  await afterBatch(run);
  await run.settle();
  assert.equal(orchestrator.status, 'failed');
  assert.equal(orchestrator.pendingMessages.length, 1, 'its note is held for its next start');

  // The first is answered and asks again, and the second asks too: the first is in the held note already.
  run.states.set(first.id, 'working');
  await run.fleet.tick();
  await run.orchestrators.tick();
  await ask(run, first);
  await ask(run, second);
  await afterBatch(run);
  assert.equal(run.resumes.length, 2);
  await run.settle();
  await run.settle();
  assert.equal(orchestrator.status, 'running');
  assert.deepEqual(run.typed.map((t) => t.text), [
    `[Woodshed] While you were stopped: "First" (${first.id}) asks you something.`,
    `[Woodshed] While you were stopped: "Second" (${second.id}) asks you something.`,
  ]);
});

test('a session started after the first look that fails before the next one still wakes it', async () => {
  const run = onClock('2026-12-09T20:00:00Z', { settings: { on: true, when: 'needed' } });
  const orchestrator = await run.pausedOrchestrator();
  await run.orchestrators.tick();
  run.launcher.failNext = true;
  const broken = await run.fleet.startPrivate({ owner: 'joel', prompt: 'Broken', name: 'Broken' });
  await run.fleet.checkStarting();
  assert.equal(broken.status, 'failed');
  await run.orchestrators.tick();
  await afterBatch(run);
  await run.settle();
  assert.deepEqual(run.typed, [{ id: orchestrator.id, text: `[Woodshed] While you were stopped: "Broken" (${broken.id}) failed.` }]);
});
