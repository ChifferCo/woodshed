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
//   only when needed  nothing starts it on a clock: it is woken when something needs its person, or resumed by them
//
// Telling it (the watch below): when something needs its person, the same things its rules tell it to speak about (one
// of their private sessions asks them something, fails, or stops with its work unfinished; one of its pull requests
// becomes ready to merge, or gets a failing check or changes asked for; a session asks the orchestrator itself a
// question with `woodshed-session reply --question`), and it is on, the console types one note into it that says what
// happened. Notes are gathered for WAKE_BATCH_MS first, so a burst is one note. One running gets it held until its turn
// is over (fleet.send holds a message while the agent works or asks), never mid-turn: it may be following other sessions
// and miss this one. One not running is woken for it when its setting lets it be: resumed, or started if it never ran.
// A woken one is not held: it runs on its person's own session limits and pauses as any of theirs. A wake the console
// refuses is shown on My settings, and not asked again for REFUSED_RETRY_MS.
//
// A session's own words reach it only as a message (sessionStarts.mjs): `woodshed-session reply` from one it started, or
// from one its person started themselves (no starter), which the session API sends to their orchestrator while it is on.
// The note carries none of a session's words, and a session that has seen production data sends it nothing: its start
// token, which every message needs, does nothing once it is tainted.
//
// One that is on but has never run has no session to send to: a message for it is held on the session that sent it
// (sessionStarts.mjs, POST /orchestrator/messages), and typed into the first one to run (deliverHeld), whoever starts
// it. A question held so is an `asked` change like any (of UNSTARTED_ORCHESTRATOR), so the watch starts one for it,
// as its When it runs setting lets a wake.
//
// Not built yet: `answering`: whether it sends the answers it drafts to its person's sessions (`send`) or leaves them
// for its person to send (`draft`, the default) is kept, and its rules say to draft.
//
// The schedule (createOrchestrators) runs on the console's tick. In working hours it starts the person's orchestrator, or
// resumes it, once per stretch of hours: one its person stopped, or one that failed to start, is left until the next,
// and one that stopped by itself (its container ended) is started again, a few times at most. A start the console
// refuses (no Claude token yet, databases not made) is tried again after a while, and its reason is shown on My settings.

import logins from './public/logins.cjs';
import { prUrlsOf } from './sessions.mjs';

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
// Whom a question is asked of when it is the person's orchestrator and none has run yet (fleet.noteQuestion's `to`):
// no session id, which is eight hex digits.
export const UNSTARTED_ORCHESTRATOR = 'orchestrator';
// What it is told at its first start. Its rules (session/orchestrator.md) say the rest.
export const ORCHESTRATOR_PROMPT = 'You are my orchestrator. Look at my sessions now, and tell me in a few lines what needs me, if anything. Then wait for me, or for something that needs me.';
// A container that ended by itself in the hours is started again, at most this many times in one stretch of them.
const RESTARTS_PER_STRETCH = 3;
// A start the console refused is asked again after this.
const REFUSED_RETRY_MS = 10 * 60_000;
// Days are looked at this far ahead for the next start: a week and the overnight stretch before it.
const LOOK_AHEAD_DAYS = 8;
const DAY_MS = 86_400_000;
// A turn still going this long after the hours ended is stopped all the same.
const STUCK_TURN_MS = 4 * 3_600_000;
// Things that need its person are gathered this long before it is woken, so a burst of them wakes it once, in one note.
export const WAKE_BATCH_MS = 30_000;
// An orchestrator still stopping is looked at again this many times, a batch apart, before what was gathered is let go.
const STOPPING_TRIES = 10;
// A note names at most this many things; the rest are counted, and `woodshed-session list --all` shows them.
const NOTE_ITEMS = 8;
const NOTE_TITLE_CHARS = 80;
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
 *   next?: number|null, why?: string, sessionId: string|null}}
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
  // A start that failed in these hours is left until the next (planFor), and one a wake made until the next wake: its
  // reason is the session's.
  const wakes = wakeAllowed(settings, now);
  if (status === 'failed' && (hours?.inHours || wakes)) return { state: 'failed', why: shortWhy(session.error ?? 'it did not start'), sessionId };
  if ((hours?.inHours || wakes) && refused) return { state: 'refused', why: refused, sessionId };
  if (settings.when === 'needed') return { state: 'paused', sessionId };
  if (hours && !hours.inHours) return { state: 'outside', next: hours.nextStart, sessionId };
  return { state: 'paused', sessionId };
}

/**
 * Whether something that needs its person may wake their orchestrator now: on, and only when needed, or outside its
 * working hours with `wake`. In its hours the schedule runs it, and one its person stopped there stays stopped.
 * @returns {boolean}
 */
export function wakeAllowed(settings, now) {
  if (!settings?.on) return false;
  if (settings.when === 'needed') return true;
  if (settings.outside !== 'wake') return false;
  return !(runsOnHours(settings) && hoursAt(settings, now).inHours);
}

/**
 * What a pull request asks of its person, as Home sorts it (public/home.cjs, prStanding): `failing` (a check failed),
 * `changes` (changes were asked for), `ready` (approved with no check failing or running), or null for anything else: a
 * draft, one in the merge queue, merged or closed, or still in review. A review or QA run of Woodshed's still going on
 * it, which Home also waits for, is not known here: an approved pull request with its checks passed is ready.
 * @param {object|null} pr  prChips.mjs describePr's
 * @returns {'failing'|'changes'|'ready'|null}
 */
export function prStandingOf(pr) {
  if (!pr || !['open', 'queued'].includes(pr.state)) return null;
  if (pr.checks?.fail) return 'failing';
  if (pr.review === 'changes') return 'changes';
  if (pr.state === 'queued') return null;
  if (pr.review === 'approved' && !pr.checks?.pending) return 'ready';
  return null;
}

const ACTIVE = new Set(['queued', 'starting', 'running', 'stopping']);
// The console's idle pause (sessions.mjs): a session paused for having nothing to do left no work unfinished.
// An orchestrator a held message can be typed into: the fleet holds it until it is at its prompt.
const UP = new Set(['queued', 'starting', 'running']);
const IDLE_PAUSE_RE = /^idle for /;

/**
 * What the watch remembers of one of its person's sessions, to tell what changed.
 * @param {object} session
 * @param {(url: string) => object|null} prView  prChips' view: null for one not read yet
 * @param {object|null} before  the last snapshot, whose pull requests not read now keep their standing
 * @returns {{status: string, state: string|null, ranAs: string|null, prs: Record<string, string|null>, unread: string[],
 *   asked: string|null}}  `asked`: since when it has a question open (fleet.noteQuestion), of anyone
 *   `unread`: pull requests the session already had when the watch first saw it, not read yet: their first read is
 *   where they stand, not a change (a console that just started has read none)
 */
export function snapshotOf(session, prView, before = null) {
  const prs = {};
  const unread = [];
  for (const url of prUrlsOf(session)) {
    const pr = prView(url);
    if (pr) prs[url] = prStandingOf(pr);
    else if (before?.prs && url in before.prs) prs[url] = before.prs[url];
    else if (!before || before.unread?.includes(url)) unread.push(url);
  }
  // The agent's state while it ran: kept across its stop, which clears it, to tell a stop mid-turn from one at rest.
  // A run that starts again forgets the last one's: a stop before this run's agent came up left its work unfinished.
  const ranAs = session.status === 'queued' ? null : session.status === 'running' && session.state ? session.state : before?.ranAs ?? null;
  // By when it was asked: a held question typed into the orchestrator once one runs then names it (fleet.questionReached),
  // the same question still.
  const asked = session.askedAt && session.askedOf ? session.askedAt : null;
  return { status: session.status, state: session.state ?? null, ranAs, prs, unread, asked };
}

/**
 * The things that came to need its person between two snapshots of one session. A session first seen (a console that
 * just started) has no before, and tells of nothing.
 * @param {{orchestratorId?: string|null}} [opts]  its person's orchestrator, which a question asked of it wakes
 * @returns {{kind: 'asks'|'asked'|'failed'|'stopped'|'pr', id: string, title: string, url?: string, standing?: string,
 *   why?: string, of?: string}[]}
 */
export function changesOf(session, before, after, { orchestratorId = null } = {}) {
  if (!before) return [];
  const base = { id: session.id, title: session.title ?? '' };
  const out = [];
  if (after.status === 'running' && after.state === 'needs-you' && before.state !== 'needs-you') out.push({ ...base, kind: 'asks' });
  // A question it asked the orchestrator itself (`reply --question`): its words went in a message, held for the
  // orchestrator's prompt; this only wakes one not running to read it. A question to another session is that one's.
  if (orchestratorId && after.asked && after.asked !== before.asked && session.askedOf === orchestratorId) out.push({ ...base, kind: 'asked', of: orchestratorId });
  if (after.status === 'failed' && before.status !== 'failed') out.push({ ...base, kind: 'failed' });
  // Stopped by the console, mid-turn or with its container gone: not by a person (its own Stop, a hand-off, the end of
  // working hours), nor paused for having nothing to do, nor one that was done or already asking (told of then).
  if (after.status === 'stopped' && ACTIVE.has(before.status) && !session.stoppedBy && !session.handedOffTo
    && !IDLE_PAUSE_RE.test(session.stopReason ?? '') && !['done', 'needs-you'].includes(before.ranAs)) {
    out.push({ ...base, kind: 'stopped', why: session.stopReason ?? null });
  }
  for (const [url, standing] of Object.entries(after.prs)) {
    // One it had when first seen, read now for the first time, is where it stands: nothing changed.
    if (!(url in before.prs) && before.unread?.includes(url)) continue;
    // A pull request it did not have before starts with nothing asked of anyone.
    const was = url in before.prs ? before.prs[url] : null;
    if (standing && standing !== was) out.push({ ...base, kind: 'pr', url, standing });
  }
  return out;
}

const prNumber = (url) => /\/pull\/(\d+)$/.exec(String(url ?? ''))?.[1] ?? '?';

// A title as the note quotes it: one line, its quotes made single, cut to fit.
function quoted(title) {
  const line = String(title || 'A session').replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  return `"${line.length > NOTE_TITLE_CHARS ? `${line.slice(0, NOTE_TITLE_CHARS - 1)}…` : line}"`;
}

/**
 * The note typed into the orchestrator: what happened, one item each, with each session's id for `woodshed-session
 * read`. Only ids, titles, pull request numbers and the console's own stop reasons: nothing a session said or saw, so a
 * session that has seen production data is named and nothing more. Headed `While you were stopped:` for one woken (or
 * starting), `Needs your person:` for one that was running.
 * @param {ReturnType<typeof changesOf>} items
 * @param {{running?: boolean}} [opts]
 * @returns {string}
 */
export function noteFor(items, { running = false } = {}) {
  const said = items.slice(0, NOTE_ITEMS).map((c) => {
    const who = `${quoted(c.title)} (${c.id})`;
    if (c.kind === 'asks') return `${who} asks a question or waits for an approval`;
    if (c.kind === 'asked') return `${who} asked you a question, in its message typed in here`;
    if (c.kind === 'failed') return `${who} did not start`;
    if (c.kind === 'stopped') return `${who} stopped with its work unfinished${c.why ? ` (${c.why})` : ''}`;
    const what = { failing: 'checks failed', changes: 'changes requested', ready: 'ready to merge' }[c.standing];
    return `PR #${prNumber(c.url)} ${what}, from ${who}`;
  });
  const more = items.length - said.length;
  return `[Woodshed] ${running ? 'Needs your person' : 'While you were stopped'}: ${said.join(' · ')}${more > 0 ? ` · and ${more} more` : ''}.`;
}

/**
 * Whether a gathered change still needs its person when the note is written: a question answered, a session resumed
 * or a pull request moved on in the meantime is left out.
 */
export function stillTrue(change, session, prView) {
  if (!session) return false;
  if (change.kind === 'asks') return session.status === 'running' && session.state === 'needs-you';
  if (change.kind === 'asked') return Boolean(session.askedAt) && session.askedOf === change.of;
  if (change.kind === 'failed') return session.status === 'failed';
  if (change.kind === 'stopped') return session.status === 'stopped';
  const pr = prView(change.url);
  return !pr || prStandingOf(pr) === change.standing;
}

/**
 * What a batch does with one person's orchestrator. Pure, for the tests: the watch carries it out.
 * @param {{settings: object, session: object|null, now: number, refusedAt?: number|null}} args
 * @returns {{do: 'start'|'resume'|'send'|'later'|null, running?: boolean, why?: string}}  send: it is running (the note
 *   is held until its turn is over) or starting (until it is at its prompt), at any hour; later: it is stopping, so it is
 *   woken once it has stopped
 */
export function wakePlan({ settings, session, now, refusedAt = null }) {
  if (!settings?.on) return { do: null, why: 'it is off' };
  const status = session?.status;
  // Up already: told, whatever the hours say. Only waking it is the hours' to allow.
  if (status === 'running') return { do: 'send', running: true };
  if (status === 'queued' || status === 'starting') return { do: 'send' };
  if (!wakeAllowed(settings, now)) {
    // In the hours the schedule runs it, whatever `outside` says; out of them only `off` keeps it off.
    const inHours = runsOnHours(settings) && hoursAt(settings, now).inHours;
    return { do: null, why: inHours ? 'it is in its working hours' : 'it stays off outside its hours' };
  }
  if (status === 'stopping') return { do: 'later' };
  if (refusedAt !== null && now - refusedAt < REFUSED_RETRY_MS) return { do: null, why: 'its last start was refused' };
  return { do: session ? 'resume' : 'start' };
}

/**
 * @param {{fleet: object, userSettings: object, start: (login: string) => Promise<{status: number, body: object}>,
 *   resume: (login: string, id: string) => Promise<{status: number, body: object}>, allowed?: (login: string) => boolean,
 *   now?: () => number, prView?: (url: string) => object|null, later?: (fn: Function, ms: number) => void,
 *   batchMs?: number}} deps
 *   start and resume are New session's and Resume's own, with their checks (server.mjs startMine, resumeMine). `allowed`
 *   says whether the person may still use the console (a member): their setting outlives their removal from People, and
 *   neither they nor an admin could see or stop a private session started for them after it. `prView` is the pull
 *   request chips' view (prChips.mjs), for the watch: without it, pull requests wake nothing
 */
export function createOrchestrators({
  fleet, userSettings, start, resume, allowed = () => true, now = Date.now, prView = () => null,
  later = (fn, ms) => setTimeout(fn, ms).unref?.(), batchMs = WAKE_BATCH_MS,
}) {
  // By login key: when a start was last refused, and why, so it is not asked again every tick.
  const refused = new Map();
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

  /** One look at every person with an orchestrator on, and every orchestrator the schedule holds. */
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      watchPulls();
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
    } finally {
      ticking = false;
    }
  }

  /** Turned off or changed on My settings: a refusal is asked again at the next tick. */
  function changed(login) {
    refused.delete(loginKey(login));
  }

  // The watch. By session id: what it was last seen as (snapshotOf). By login key: the changes gathered for the next
  // note, and whether its timer is set.
  const seen = new Map();
  const gathered = new Map();
  // By sender's id: held messages being typed into the orchestrator now (deliverHeld).
  const sending = new Set();

  /** Looks at one session for what changed since it was last seen, and gathers what needs its person. */
  function observe(session, { starting = false } = {}) {
    if (!session) return;
    // Only a person's own private sessions; never their orchestrator, nor a review or QA run of a pull request.
    if (!session.owner || session.orchestrator || session.trigger === 'review' || session.trigger === 'qa') {
      seen.delete(session.id);
      return;
    }
    const before = seen.get(session.id) ?? null;
    const after = snapshotOf(session, prView, before);
    seen.set(session.id, after);
    const of = !after.asked ? null : session.askedOf === UNSTARTED_ORCHESTRATOR ? UNSTARTED_ORCHESTRATOR : sessionOf(session.owner)?.id ?? null;
    // A console that starts sees no change in what was already there, but a question held for an orchestrator that has
    // never run is still waiting for the watch to start one: a restart in its batch's 30 s would otherwise lose it.
    const held = starting && !before && of === UNSTARTED_ORCHESTRATOR && !session.taintedAt ? [{ id: session.id, title: session.title ?? '', kind: 'asked', of }] : [];
    const changes = [...changesOf(session, before, after, { orchestratorId: of }), ...held];
    if (!changes.length) return;
    // Gathered only for someone whose orchestrator is on: the setting is read again when the note is written.
    if (!userSettings.orchestrator(session.owner).on) return;
    const key = loginKey(session.owner);
    const batch = gathered.get(key) ?? { login: session.owner, changes: [], timer: false };
    gathered.set(key, batch);
    for (const change of changes) {
      // The newest of each kind for each session and pull request: a session that asks twice in the batch is one line.
      const same = (c) => c.id === change.id && c.kind === change.kind && c.url === change.url;
      batch.changes = [...batch.changes.filter((c) => !same(c)), change];
    }
    console.log('orchestrator: something needs its person', { login: session.owner, id: session.id, kinds: changes.map((c) => c.standing ?? c.kind).join(',') });
    if (!batch.timer) {
      batch.timer = true;
      later(() => wake(key).catch((err) => console.error('orchestrator: wake failed', { login: batch.login, message: String(err?.message ?? err).split('\n')[0] })), batchMs);
    }
  }

  /** The batch's time is up: the orchestrator is woken with one note, or nothing is done, and the log says why. */
  async function wake(key) {
    const batch = gathered.get(key);
    if (!batch) return;
    const { login } = batch;
    const changes = batch.changes.filter((c) => stillTrue(c, fleet.find(c.id), prView));
    const session = sessionOf(login);
    const plan = allowed(login) ? wakePlan({ settings: userSettings.orchestrator(login), session, now: now(), refusedAt: refused.get(key)?.at ?? null })
      : { do: null, why: 'its person is no longer a member' };
    if (plan.do === 'later' && (batch.tries ?? 0) < STOPPING_TRIES) {
      // Stopping: woken once it has stopped, with all that was gathered meanwhile.
      batch.tries = (batch.tries ?? 0) + 1;
      later(() => wake(key).catch((err) => console.error('orchestrator: wake failed', { login, message: String(err?.message ?? err).split('\n')[0] })), batchMs);
      return;
    }
    gathered.delete(key);
    if (!changes.length) {
      console.log('orchestrator: not woken, nothing still needs its person', { login, gathered: batch.changes.length });
      return;
    }
    if (!plan.do || plan.do === 'later') {
      console.log('orchestrator: not woken', { login, why: plan.why ?? 'it did not finish stopping', changes: changes.length });
      return;
    }
    // A question asked of it is in a message of its own, held for its prompt: one running needs no note to read it.
    const told = plan.running ? changes.filter((c) => c.kind !== 'asked') : changes;
    if (!told.length) {
      console.log('orchestrator: not told, its messages say it already', { login, id: session.id, changes: changes.length });
      return;
    }
    let target = session;
    if (plan.do === 'start' || plan.do === 'resume') {
      const answer = plan.do === 'start' ? await start(login) : await resume(login, session.id);
      if (answer.status >= 300) {
        const why = String(answer.body?.error ?? 'the console refused it');
        console.log('orchestrator: not woken, its start was refused', { login, why });
        refused.set(key, { at: now(), why });
        return;
      }
      refused.delete(key);
      target = fleet.find(answer.body.id);
      if (!target) return;
      // Before the note, which says a question is in its message: the watch below may have typed it in already. One that
      // fails keeps its messages on their senders for the next change, and the note still goes.
      await deliverHeld(target).catch((err) => console.error('orchestrator: held messages not sent', { id: target.id, message: String(err?.message ?? err).split('\n')[0] }));
    }
    // Held by the fleet until its agent is at its prompt, as any message: while it starts, works, or asks its person.
    const outcome = await fleet.send(target, noteFor(told, { running: plan.running }));
    const said = plan.running ? 'orchestrator: told, something needs its person'
      : plan.do === 'send' ? 'orchestrator: told while it starts' : plan.do === 'start' ? 'orchestrator: started, something needs its person' : 'orchestrator: woken, something needs its person';
    console.log(said, { login, id: target.id, changes: told.length, ids: [...new Set(told.map((c) => c.id))].join(','), outcome });
  }

  /**
   * Starts the watch: every change to a session is looked at as it is saved, and the tick looks at every session for
   * its pull requests, whose chips change without the session changing.
   * @returns {() => void}  stops it
   */
  function watch() {
    const delivering = (session) => deliverHeld(session).catch((err) => console.error('orchestrator: held messages not sent', { id: session.id, message: String(err?.message ?? err).split('\n')[0] }));
    for (const session of fleet.sessions()) {
      observe(session, { starting: true });
      delivering(session);
    }
    return fleet.onChange((id) => {
      const session = fleet.find(id);
      if (session) {
        observe(session);
        delivering(session);
      } else seen.delete(id);
    });
  }

  /**
   * Types into an orchestrator that is up (or on its way) the messages its person's sessions held for one while none had
   * run, each from its sender, in the order sent: the fleet holds them until it is at its prompt. Whoever started it (the
   * watch for a question, its hours, its person), it gets them. Each stays on its sender until it went (fleet.send holds
   * or types it), so a console that stops midway loses none; `sending` keeps a change that comes meanwhile from sending
   * the same one again. A sender that has seen production data since sends nothing, and its question no longer waits for
   * the orchestrator to start.
   */
  async function deliverHeld(target) {
    if (!target?.orchestrator || !target.owner || !UP.has(target.status) || !fleet.takeForOrchestrator) return;
    for (const from of fleet.sessions()) {
      if (!from.forOrchestrator?.length || from.orchestrator || !from.owner || loginKey(from.owner) !== loginKey(target.owner)) continue;
      if (sending.has(from.id)) continue;
      if (from.taintedAt) {
        const held = fleet.takeForOrchestrator(from);
        console.log('orchestrator: held messages dropped, the session has seen production data since', { id: from.id, held: held.length });
        if (from.askedOf === UNSTARTED_ORCHESTRATOR) fleet.questionReached?.(from, target.id);
        continue;
      }
      sending.add(from.id);
      try {
        while (from.forOrchestrator?.length) {
          const [m] = from.forOrchestrator;
          const outcome = await fleet.send(target, m.text, m.whole ? { whole: m.whole, fileName: m.fileName } : {});
          fleet.sentForOrchestrator(from, m);
          if (outcome === 'in-box') {
            // A prompt came up as it was typed: it sits in the orchestrator's box unsent, for its person in its TUI tab,
            // as a Chat message would. Not sent, so not noted as sent, and its question not taken as reached; the rest
            // wait for the next change, rather than being typed in behind it.
            console.log('orchestrator: held message left in its box unsent, a prompt came up', { login: target.owner, id: target.id, from: from.id, question: m.question });
            return;
          }
          fleet.noteMessage?.({ from, to: target, text: m.said, question: m.question, unconfirmed: outcome === 'unknown' });
          console.log('orchestrator: held message sent, it runs now', { login: target.owner, id: target.id, from: from.id, question: m.question, outcome });
        }
      } finally {
        sending.delete(from.id);
      }
      if (from.askedOf === UNSTARTED_ORCHESTRATOR) fleet.questionReached?.(from, target.id);
    }
  }

  /** The tick's look at every session's pull requests. */
  function watchPulls() {
    for (const session of fleet.sessions()) {
      if (!prUrlsOf(session).length) continue;
      try {
        observe(session);
      } catch (err) {
        console.error('orchestrator: pull request check failed', { id: session.id, message: String(err?.message ?? err).split('\n')[0] });
      }
    }
  }

  return { tick, status, sessionOf, changed, watch, watchPulls, observe };
}
