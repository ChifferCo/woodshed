// A person's orchestrator: one private session of theirs that follows their other sessions (woodshed-session list,
// read, wait, send, new), tells them only what needs them, and does what they ask. It is an ordinary private session
// (its conversation kept across stops, its Chat tab, Resume, hand-off), marked `orchestrator` by the fleet, which
// gives it its own rules (session/orchestrator.md), never a production MCP server, and never lets it be tainted.
//
// Off until its person turns it on, on My settings. On, it runs either in working hours or only when needed:
//
//   working hours   always running on the chosen days between From and To, in a time zone. During them the fleet never
//                   pauses it for being idle nor stops it at its lifetime (`scheduledUntil`, fleet.holdForHours). At the
//                   end it is stopped once its turn is over, never while it works (a turn still going 4 hours on is
//                   stuck, and stopped all the same); the hold lasts until then. Outside them, `outside` says whether
//                   it is woken when something needs its person (`wake`) or stays off (`off`)
//   only when needed  it is woken when something needs its person, and its person may resume it any time
//
// Woken (orchestratorWake.mjs): when one of its person's private sessions starts to ask them something, fails or stops
// mid-work, or one of their pull requests turns ready to merge or to a failing check or changes asked for, and it is
// not running, the console gathers what happened for WAKE_BATCH_MS, then resumes it (or starts it, if it never ran)
// and types one note into it with what happened. A running one is sent nothing: it follows the sessions itself. A
// woken one runs on its person's own idle pause, as any of their sessions does: the schedule holds it only in hours.
//
// Not built: `answering`. Whether it sends the answers it drafts to its person's sessions (`send`) or leaves them for
// its person to send (`draft`, the default) is kept, and its rules say to draft.
//
// The schedule (createOrchestrators) runs on the console's tick. In working hours it starts the person's orchestrator, or
// resumes it, once per stretch of hours: one its person stopped, or one that failed to start, is left until the next,
// and one that stopped by itself (its container ended) is started again, a few times at most. A start the console
// refuses (no Claude token yet, databases not made) is tried again after a while, and its reason is shown on My settings.
// A wake the console refuses is shown there the same way, and not asked again until something else needs its person
// after REFUSED_RETRY_MS.

import logins from './public/logins.cjs';
import { createWakeGatherer, wakeAllowed, wakeNote, WAKE_BATCH_MS } from './orchestratorWake.mjs';

const { loginKey } = logins;

export const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const WHEN = Object.freeze(['hours', 'needed']);
export const OUTSIDE = Object.freeze(['wake', 'off']);
export const ANSWERING = Object.freeze(['draft', 'send']);
export const ORCHESTRATOR_DEFAULTS = Object.freeze({
  on: false, when: 'hours', days: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']), from: '09:00', to: '18:00', timeZone: null,
  outside: 'wake', answering: 'draft',
});
// Its title on the rail, and the name it starts with: no Haiku naming for a session that does one job.
export const ORCHESTRATOR_TITLE = 'Orchestrator';
// What it is told at its first start. Its rules (session/orchestrator.md) say the rest.
export const ORCHESTRATOR_PROMPT = 'You are my orchestrator. Look at my sessions now, and tell me in a few lines what needs me, if anything. Then wait for me, or for something that needs me.';
// A container that ended by itself in the hours is started again, at most this many times in one stretch of them.
const RESTARTS_PER_STRETCH = 3;
// A start the console refused is asked again after this; a wake, only for something that needs its person after it.
const REFUSED_RETRY_MS = 10 * 60_000;
// Days are looked at this far ahead for the next start: a week and the overnight stretch before it.
const LOOK_AHEAD_DAYS = 8;
const DAY_MS = 86_400_000;
// A turn still going this long after the hours ended is stopped all the same.
const STUCK_TURN_MS = 4 * 3_600_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// A reason's first line, cut at a word to fit the row.
const WHY_CHARS = 160;
function shortWhy(text) {
  const line = String(text).split('\n')[0].trim();
  if (line.length <= WHY_CHARS) return line;
  return `${line.slice(0, WHY_CHARS).replace(/[\s,;:]+\S*$/, '')}…`;
}

function shown(message) {
  return Object.assign(new Error(message), { shown: true, status: 400 });
}

/** @returns {boolean}  whether Intl knows the zone, such as Europe/Lisbon or UTC */
export function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * A change to a person's orchestrator, over what they had: only the keys given change.
 * @param {object} values  any of on, when, days, from, to, timeZone, outside, answering
 * @param {object} [current]  what is saved now
 * @returns {object}  the whole settings to keep
 * @throws {Error}  shown on the page, for a value out of its choices
 */
export function checkOrchestrator(values, current = ORCHESTRATOR_DEFAULTS) {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) throw shown('the orchestrator settings must be an object');
  const next = { ...ORCHESTRATOR_DEFAULTS, ...current };
  const known = new Set(Object.keys(ORCHESTRATOR_DEFAULTS));
  const unknown = Object.keys(values).find((key) => !known.has(key));
  if (unknown) throw shown(`${unknown.slice(0, 40)} is not an orchestrator setting`);
  if ('on' in values) {
    if (typeof values.on !== 'boolean') throw shown('on must be true or false');
    next.on = values.on;
  }
  const pick = (key, choices) => {
    if (!(key in values)) return;
    if (!choices.includes(values[key])) throw shown(`${key} must be one of ${choices.join(', ')}`);
    next[key] = values[key];
  };
  pick('when', WHEN);
  pick('outside', OUTSIDE);
  pick('answering', ANSWERING);
  if ('days' in values) {
    if (!Array.isArray(values.days) || values.days.some((d) => !DAYS.includes(d))) throw shown(`days must be a list of ${DAYS.join(', ')}`);
    next.days = DAYS.filter((d) => values.days.includes(d));
  }
  for (const key of ['from', 'to']) {
    if (!(key in values)) continue;
    if (typeof values[key] !== 'string' || !TIME_RE.test(values[key])) throw shown(`${key === 'from' ? 'From' : 'To'} must be a time such as 09:00`);
    next[key] = values[key];
  }
  if ('timeZone' in values) {
    if (!isTimeZone(values.timeZone)) throw shown('that is not a time zone this console knows, such as Europe/Lisbon');
    next.timeZone = values.timeZone;
  }
  if (next.from === next.to) throw shown('From and To must differ');
  // Hours need a zone to be read in: the page sends the browser's with the first change.
  if (next.on && next.when === 'hours' && !next.timeZone) throw shown('pick a time zone for your working hours');
  return next;
}

const minutesOf = (time) => {
  const [, h, m] = TIME_RE.exec(time);
  return Number(h) * 60 + Number(m);
};

// A zone's wall clock at an instant: its date, and how far it is ahead of UTC.
function wallClock(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(ms).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), offsetMs: asUtc - Math.floor(ms / 1000) * 1000 };
}

/**
 * The instant a zone's wall clock reads `minutes` past midnight on a date. A time read twice (the night the clocks go
 * back) is the earlier; a time skipped (02:30 the night they go forward) is read with the offset before, which lands it
 * just after the change.
 */
export function zonedTime({ year, month, day }, minutes, timeZone) {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  // The zone's offset a day either side: a change of summer time is between them, if there is one.
  const before = wallClock(wall - DAY_MS, timeZone).offsetMs;
  const after = wallClock(wall + DAY_MS, timeZone).offsetMs;
  const fits = [wall - before, wall - after].filter((at) => at + wallClock(at, timeZone).offsetMs === wall).sort((a, b) => a - b);
  return fits[0] ?? wall - before;
}

/**
 * Where an instant is in a person's working hours.
 * @param {{days: string[], from: string, to: string, timeZone: string}} settings  To before From is an overnight
 *   stretch, which belongs to the day it starts on
 * @param {number} now  epoch ms
 * @returns {{inHours: boolean, start: number|null, end: number|null, nextStart: number|null}}  start and end of the
 *   stretch it is in; nextStart, the next one's start after now (null with no day picked)
 */
export function hoursAt(settings, now) {
  const { days, from, to, timeZone } = settings;
  const fromMin = minutesOf(from);
  const toMin = minutesOf(to);
  const overnight = toMin <= fromMin;
  const today = wallClock(now, timeZone);
  let current = null;
  let nextStart = null;
  // From yesterday, whose overnight stretch may still be on.
  for (let k = -1; k <= LOOK_AHEAD_DAYS; k += 1) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + k));
    const day = DAYS[(date.getUTCDay() + 6) % 7];
    if (!days.includes(day)) continue;
    const ymd = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const start = zonedTime(ymd, fromMin, timeZone);
    const endDate = overnight ? new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + 1)) : date;
    const end = zonedTime({ year: endDate.getUTCFullYear(), month: endDate.getUTCMonth() + 1, day: endDate.getUTCDate() }, toMin, timeZone);
    if (!current && start <= now && now < end) current = { start, end };
    if (start > now && nextStart === null) nextStart = start;
  }
  return { inHours: Boolean(current), start: current?.start ?? null, end: current?.end ?? null, nextStart };
}

/** @returns {boolean}  whether the schedule keeps it running: its working hours are on and set */
export function runsOnHours(settings) {
  return Boolean(settings?.on && settings.when === 'hours' && settings.timeZone && settings.days?.length);
}

/**
 * What the schedule does with one person's orchestrator now. Pure, for the tests: createOrchestrators carries it out.
 * @param {{settings: object, session: object|null, now: number, refusedAt?: number|null}} args  session: their newest
 *   orchestrator still on the list
 * @returns {{do: 'start'|'resume'|'hold'|'stop'|'release'|'wait'|null, until?: number, stretch?: number, why?: string}}
 *   hold: keep it running until `until`; release: back on its person's limits; wait: its turn is not over
 */
export function planFor({ settings, session, now, refusedAt = null }) {
  const active = session && ['queued', 'starting', 'running', 'stopping'].includes(session.status);
  const held = session && session.scheduledUntil ? Date.parse(session.scheduledUntil) : null;
  const hours = runsOnHours(settings) ? hoursAt(settings, now) : null;
  if (hours?.inHours) {
    if (active) return held === hours.end ? { do: null } : { do: 'hold', until: hours.end, stretch: hours.start };
    if (refusedAt !== null && now - refusedAt < REFUSED_RETRY_MS) return { do: null };
    if (!session) return { do: 'start', until: hours.end, stretch: hours.start };
    const sameStretch = session.orchestratorStretch && Date.parse(session.orchestratorStretch) === hours.start;
    if (!sameStretch) return { do: 'resume', until: hours.end, stretch: hours.start };
    // It ran in this stretch and stopped. Its person's Stop, a stop at the end of a stretch before (stoppedBy), and a
    // failed start are not undone until the next stretch: a failed start would fail again.
    if (session.status === 'failed' || session.stoppedBy) return { do: null };
    if ((session.orchestratorRestarts ?? 0) >= RESTARTS_PER_STRETCH) return { do: null };
    return { do: 'resume', until: hours.end, stretch: hours.start, why: 'it stopped by itself' };
  }
  if (!held) return { do: null };
  if (!active) return { do: 'release' };
  // Turned off, or hours no longer set: it runs on as any of their sessions, on their limits.
  if (!runsOnHours(settings)) return { do: 'release', why: 'its working hours were turned off' };
  if (now < held) return { do: null };
  // The stretch is over: stopped once its turn is, never while it works or has a message going in.
  const busy = session.status === 'stopping' || (session.status === 'running' && (session.state === 'working' || session.pendingMessages?.length));
  if (!busy) return { do: 'stop', why: 'its working hours ended' };
  // A turn this long past the end is stuck, not working: it would otherwise run all night on its person's plan.
  if (session.status === 'running' && now - held >= STUCK_TURN_MS) return { do: 'stop', why: 'its working hours ended, and its turn ran on 4 hours past them' };
  return { do: 'wait' };
}

/**
 * What My settings' Right now row says.
 * @returns {{state: 'off'|'running'|'starting'|'failed'|'outside'|'paused'|'refused', until?: string, finishing?: boolean,
 *   next?: number|null, why?: string, wake?: boolean, sessionId: string|null}}  wake: a refusal or failure of a wake, which
 *   the next thing that needs its person tries again
 */
export function statusOf({ settings, session, now, refused = null }) {
  const sessionId = session?.id ?? null;
  if (!settings.on) return { state: 'off', sessionId };
  const hours = runsOnHours(settings) ? hoursAt(settings, now) : null;
  const status = session?.status;
  if (status === 'running') {
    const held = session.scheduledUntil ? Date.parse(session.scheduledUntil) : null;
    if (held && now >= held) return { state: 'running', finishing: true, sessionId };
    return { state: 'running', ...(held && hours?.inHours ? { until: settings.to } : {}), sessionId };
  }
  if (['queued', 'starting'].includes(status)) return { state: 'starting', sessionId };
  // A start that failed in these hours is left until the next (planFor): its reason is the session's. Outside them, one
  // a wake started is tried again at the next wake.
  const wakes = wakeAllowed(settings, hours);
  if (status === 'failed' && (hours?.inHours || wakes)) return { state: 'failed', why: shortWhy(session.error ?? 'it did not start'), ...(hours?.inHours ? {} : { wake: true }), sessionId };
  if (refused && (hours?.inHours || wakes)) return { state: 'refused', why: refused, ...(hours?.inHours ? {} : { wake: true }), sessionId };
  if (settings.when === 'needed') return { state: 'paused', sessionId };
  if (hours && !hours.inHours) return { state: 'outside', next: hours.nextStart, sessionId };
  return { state: 'paused', sessionId };
}

/**
 * @param {{fleet: object, userSettings: object, start: (login: string, opts?: {note?: string}) => Promise<{status: number, body: object}>,
 *   resume: (login: string, id: string) => Promise<{status: number, body: object}>, allowed?: (login: string) => boolean,
 *   prView?: (url: string) => object|null, now?: () => number, wakeBatchMs?: number}} deps
 *   start and resume are New session's and Resume's own, with their checks (server.mjs startMine, resumeMine); a start
 *   for a wake gives the note, which follows its first prompt. `allowed` says whether the person may still use the
 *   console (a member): their setting outlives their removal from People, and neither they nor an admin could see or
 *   stop a private session started for them after it. `prView` is the pull request chips' read (prChips.mjs view)
 */
export function createOrchestrators({ fleet, userSettings, start, resume, allowed = () => true, prView = () => null, now = Date.now, wakeBatchMs = WAKE_BATCH_MS }) {
  // By login key: when a start was last refused, and why, so it is not asked again every tick.
  const refused = new Map();
  // What of each person's needs them, looked at on every tick, and the changes gathered for a wake.
  const gatherer = createWakeGatherer({ fleet, prView, now, batchMs: wakeBatchMs });
  // Logins whose things the gatherer remembers: forgotten once their orchestrator is off.
  const watched = new Set();
  // Once per stretch, by session: that it waits for its turn to end.
  const waitLogged = new Set();
  let ticking = false;

  /** @returns {object|null}  the person's newest orchestrator on the list */
  function sessionOf(login) {
    const theirs = fleet.sessions().filter((s) => s.orchestrator && s.owner && loginKey(s.owner) === loginKey(login));
    return theirs.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0] ?? null;
  }

  function status(login) {
    const settings = userSettings.orchestrator(login);
    const no = refused.get(loginKey(login));
    return statusOf({ settings, session: sessionOf(login), now: now(), refused: no?.why ?? null });
  }

  async function carryOut(login, plan, session) {
    const key = loginKey(login);
    const stretch = plan.stretch ? new Date(plan.stretch).toISOString() : null;
    const until = plan.until ? new Date(plan.until).toISOString() : null;
    if (plan.do === 'start' || plan.do === 'resume') {
      const answer = plan.do === 'start' ? await start(login) : await resume(login, session.id);
      if (answer.status >= 300) {
        const why = String(answer.body?.error ?? 'the console refused it');
        if (refused.get(key)?.why !== why) console.log('orchestrator: not started', { login, why });
        refused.set(key, { at: now(), why });
        return;
      }
      refused.delete(key);
      const started = fleet.find(answer.body.id);
      if (!started) return;
      const restarts = plan.why ? (started.orchestratorRestarts ?? 0) + 1 : 0;
      fleet.holdForHours(started, until, { stretch, restarts });
      console.log(plan.do === 'start' ? 'orchestrator: started for working hours' : 'orchestrator: resumed for working hours', { login, id: started.id, until, ...(plan.why ? { why: plan.why, restarts } : {}) });
      return;
    }
    if (plan.do === 'hold') {
      fleet.holdForHours(session, until, { stretch });
      console.log('orchestrator: held running for working hours', { login, id: session.id, until });
      return;
    }
    if (plan.do === 'release') {
      fleet.holdForHours(session, null);
      waitLogged.delete(session.id);
      if (plan.why) console.log('orchestrator: back on its person\'s session limits', { login, id: session.id, why: plan.why });
      return;
    }
    if (plan.do === 'wait') {
      if (!waitLogged.has(session.id)) console.log('orchestrator: working hours ended, stopping once its turn is over', { login, id: session.id });
      waitLogged.add(session.id);
      return;
    }
    if (plan.do === 'stop') {
      waitLogged.delete(session.id);
      // Released first: the stop below takes a while (its checkpoint), and the next tick must not stop it again.
      fleet.holdForHours(session, null);
      console.log('orchestrator: stopping, its working hours ended', { login, id: session.id, state: session.state ?? null, why: plan.why });
      // By its person, so it waits on nobody (Stopped, not Needs you), and the next stretch resumes it.
      await fleet.stop(session, plan.why, { by: session.owner });
    }
  }

  const ACTIVE = new Set(['queued', 'starting', 'running', 'stopping']);
  // By login key: the last note sent to a woken orchestrator, and what it said, while it may still be held for it.
  const heldNotes = new Map();
  const saidKey = (e) => `${e.what}:${e.id}:${e.number ?? ''}`;

  /**
   * One look at what needs the person, and a wake once what changed has been gathered long enough: their orchestrator
   * resumed (or started, if it never ran) with one note of it. Nothing while it runs, or while the setting allows none.
   */
  async function wake(login) {
    const key = loginKey(login);
    const settings = userSettings.orchestrator(login);
    const hours = runsOnHours(settings) ? hoursAt(settings, now()) : null;
    const session = sessionOf(login);
    const running = Boolean(session && ACTIVE.has(session.status));
    const wakes = wakeAllowed(settings, hours) && !running;
    gatherer.look(login, { wakes });
    // It runs again (its hours began, or its person resumed it), or a wake is not allowed now: it sees for itself.
    if (!wakes) {
      if (gatherer.drop(login)) console.log('orchestrator: not woken, it runs or its setting wakes it no more', { login, running });
      return;
    }
    const events = gatherer.due(login);
    if (!events) return;
    const last = refused.get(key);
    if (last && now() - last.at < REFUSED_RETRY_MS) {
      console.log('orchestrator: not woken, its last start was refused', { login, why: last.why, events: events.length });
      return;
    }
    // A note from a wake whose start failed is still held for it, and goes in at its next start: what it says already is
    // not said twice.
    const held = new Set((session?.pendingMessages ?? []).map((m) => (typeof m === 'string' ? m : m?.text)));
    const told = heldNotes.get(key);
    const already = told && held.has(told.text) ? told.said : new Set();
    const fresh = events.filter((e) => !already.has(saidKey(e)));
    const note = fresh.length ? wakeNote(fresh, { started: !session }) : null;
    // What it is about, without the titles: a session that has seen production data is named by its id alone.
    const about = events.map((e) => ({ what: e.what, id: e.id, ...(e.number ? { number: e.number } : {}) }));
    const answer = session ? await resume(login, session.id) : await start(login, { note: note ?? wakeNote(events, { started: true }) });
    if (answer.status >= 300) {
      const why = String(answer.body?.error ?? 'the console refused it');
      console.log('orchestrator: not woken, the console refused its start', { login, why, events: about });
      refused.set(key, { at: now(), why });
      return;
    }
    refused.delete(key);
    const woken = fleet.find(answer.body.id);
    // A new one has the note after its first prompt; a resumed one gets it typed in once it is at its prompt.
    if (session && woken && note) {
      await fleet.send(woken, note);
      heldNotes.set(key, { text: note, said: new Set([...already, ...fresh.map(saidKey)]) });
    }
    console.log(session ? 'orchestrator: resumed, something needs its person' : 'orchestrator: started, something needs its person', { login, id: answer.body.id, events: about });
  }

  /** One look at every person with an orchestrator on, and every orchestrator the schedule holds. */
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const people = new Map(userSettings.orchestratorLogins().map((login) => [loginKey(login), login]));
      for (const s of fleet.sessions()) if (s.orchestrator && s.scheduledUntil && s.owner && !people.has(loginKey(s.owner))) people.set(loginKey(s.owner), s.owner);
      for (const login of people.values()) {
        try {
          const session = sessionOf(login);
          // Someone no longer on People: nothing is started for them, and one running goes back on their limits.
          if (!allowed(login)) {
            if (session?.scheduledUntil) await carryOut(login, { do: 'release', why: 'its person is no longer a member' }, session);
            continue;
          }
          const plan = planFor({ settings: userSettings.orchestrator(login), session, now: now(), refusedAt: refused.get(loginKey(login))?.at ?? null });
          if (plan.do) await carryOut(login, plan, session);
        } catch (err) {
          console.error('orchestrator: schedule check failed', { login, message: String(err?.message ?? err).split('\n')[0] });
        }
      }
      // Waking, for everyone whose orchestrator is on and who may still use the console.
      const on = new Set();
      for (const login of userSettings.orchestratorLogins()) {
        if (!allowed(login)) continue;
        on.add(loginKey(login));
        watched.add(loginKey(login));
        try {
          await wake(login);
        } catch (err) {
          console.error('orchestrator: wake check failed', { login, message: String(err?.message ?? err).split('\n')[0] });
        }
      }
      for (const key of [...watched]) {
        if (on.has(key)) continue;
        gatherer.forget(key);
        watched.delete(key);
      }
    } finally {
      ticking = false;
    }
  }

  /** Turned off or changed on My settings: a refusal is asked again at the next tick. */
  function changed(login) {
    refused.delete(loginKey(login));
  }

  return { tick, status, sessionOf, changed };
}
