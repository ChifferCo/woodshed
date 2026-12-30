// What a session's status says, and which group it sits in: the word and its dot, whether it waits on its person, what
// Mine and Everyone list, in which zone, and which session sits under which. Plain functions over a session as GET
// /api/sessions gives it, with no page around them, so every client that lists sessions says the same of one.
//
// One file for the pages (a script that sets `WoodshedSessionStatus`, which common.js takes as its own) and for anything
// that imports it (required), as logins.cjs is.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./logins.cjs'), require('../../shared/agents.cjs'));
  else root.WoodshedSessionStatus = factory(root.WoodshedLogins, root.WoodshedAgents);
})(typeof globalThis === 'undefined' ? this : globalThis, function (logins, agents) {
  'use strict';

  function isLive(s) {
    return s.status === 'queued' || s.status === 'starting' || s.status === 'running' || s.status === 'stopping';
  }

  // The console's own stops (sessions.mjs, stopReason): at the idle or lifetime limit a private session is paused,
  // waiting for its owner to resume it; one that never came up has failed. Anything else, a person's stop included,
  // is stopped.
  const PAUSE_REASON_RE = /^(idle|ran) for /;
  const START_TIMEOUT_REASON = 'did not start in time';

  /** @returns {boolean}  a private session the console paused at the idle or lifetime limit */
  function isPaused(s) {
    return Boolean(s.owner) && s.status === 'stopped' && !s.stoppedBy && PAUSE_REASON_RE.test(s.stopReason ?? '');
  }

  // What the dot and the word say. A running session takes its word from claude's pane. A shared session done with
  // its turn while its pull request waits for the review and the suite is in review; a stopped one that is kept is
  // paused, finished once its pull request is in Slack, or merged (or closed) once that pull request is. A running one that
  // is done with its turn while a background shell waits on a job (a CI poll, a deploy, a test run) is waiting on a job, and
  // counts as busy.
  function displayStatus(s) {
    // Out of memory, or not answering (memoryNotice.mjs): it needs its person whatever its agent last showed. A
    // session only near its limit has no word of its own: its meter says it.
    if (s.status === 'running' && typeof s.memory?.word === 'string') return { key: 'needs-you', word: s.memory.word };
    if (!isLive(s) && s.memory?.kind === 'container') return { key: 'failed', word: s.memory.word || 'out of memory' };
    if (s.status === 'running') {
      if (s.state === 'needs-you') return { key: 'needs-you', word: 'needs you' };
      // Done with its turn on a question it asked the session that started it (woodshed-session reply --question), which
      // waits for an answer: its person's, passed on by that session.
      if (s.state === 'done' && s.askedAt) return { key: 'needs-you', word: 'asked a question' };
      if (s.state === 'working') return { key: 'working', word: 'working' };
      // Done with its turn on a question its last message leaves with its person ("Shall I start sessions to fix the flaky tests?"):
      // asking its person, not finished.
      if (s.state === 'done' && s.asks) return { key: 'needs-you', word: 'asked a question' };
      if (s.state === 'done' && s.slackWaiting) return { key: 'review', word: 'in review' };
      // Done with its turn, but a background shell that waits on a job still runs (a test run, a CI poll, a deploy): it
      // needs nobody yet, with a pull request or without.
      if (s.state === 'done' && s.shells > 0) return { key: 'job', word: 'waiting on a job' };
      if (s.state === 'done') return { key: 'done', word: 'done' };
      if (s.state === 'starting') return { key: 'starting', word: 'starting' };
      return { key: 'idle', word: `${agents.agentOfSession(s)} exited` };
    }
    if (!isLive(s) && s.kept && !s.owner) {
      if (s.prClosedAt) return { key: 'merged', word: s.prMerged ? 'merged' : 'closed' };
      if (s.status === 'failed') return { key: 'failed', word: 'failed' };
      if (s.slackPostedAt) return { key: 'finished', word: 'finished' };
      return { key: 'paused', word: s.stoppedBy ? 'stopped' : 'paused' };
    }
    if (s.status === 'queued' && s.owner) return { key: 'queued', word: 'waiting' };
    if (s.status === 'failed' || (s.owner && s.stopReason === START_TIMEOUT_REASON)) return { key: 'failed', word: 'failed' };
    if (isPaused(s)) return { key: 'paused', word: 'paused' };
    if (s.cleanedAt) return { key: 'stopped', word: 'deleted' };
    return { key: s.status, word: s.status };
  }

  /** @returns {boolean}  a stopped shared session that still has its conversation and databases */
  function isResumable(s) {
    return !s.owner && Boolean(s.kept) && !isLive(s);
  }

  // A shared session's group on the rail and the Shared page's tab: working, waiting for input (asked something,
  // done with its turn, or paused when idle), stopped by someone on the console, finished, merged, and ended once
  // nothing of it is kept. A session someone stopped waits on no one, so it leaves Waiting for input, and so does a
  // paused question from Slack: it has answered, and a follow-up comes from the thread.
  const GROUPS = [
    { key: 'working', title: 'Working' },
    { key: 'waiting', title: 'Waiting for input' },
    { key: 'stopped', title: 'Stopped' },
    { key: 'finished', title: 'Finished' },
    { key: 'merged', title: 'Merged' },
    { key: 'ended', title: 'Ended' },
  ];
  const WAITING_KEYS = new Set(['needs-you', 'done', 'idle', 'review', 'paused', 'failed']);

  function group(s) {
    const { key } = displayStatus(s);
    if (isLive(s)) return WAITING_KEYS.has(key) ? 'waiting' : 'working';
    if (!isResumable(s) || s.kind === 'ask') return 'ended';
    if (key === 'merged') return 'merged';
    if (key === 'finished') return 'finished';
    if (s.stoppedBy) return 'stopped';
    return 'waiting';
  }

  /** @returns {boolean}  a question asked of the bot in Slack (asks.mjs) */
  function isQuestion(s) {
    return s.kind === 'ask';
  }

  /** @returns {string|null}  who asked a question, as the console opens it to them: `openTo`, or for one made before
   *  it was kept, the asker its plan recorded (sessions.mjs, canSee) */
  function askerOf(s) {
    return s.openTo === undefined ? s.askerLogin ?? null : s.openTo;
  }

  /**
   * What the rail's Mine lists: your own private sessions, and the shared ones you started (a label or a /woodshed
   * comment, which run on your Claude plan when your switch is on) or that are assigned to you.
   * @returns {boolean}
   */
  function inMine(s, login) {
    if (s.owner) return logins.sameLogin(s.owner, login);
    // A question you asked the bot in Slack: yours alone to open (sessions.mjs, canSee), so it sits with your own.
    if (isQuestion(s)) return Boolean(login) && logins.sameLogin(askerOf(s), login);
    return Boolean(login) && (logins.sameLogin(s.assignee, login) || logins.sameLogin(s.startedBy, login));
  }

  /** @returns {boolean}  a session waiting on its person, live or stopped: done with its turn, asking something, or paused; Mine splits these into Needs you and Idle (mineZone) */
  function needsYou(s) {
    if (isLive(s)) return WAITING_KEYS.has(displayStatus(s).key);
    return isPaused(s) || (!s.owner && group(s) === 'waiting');
  }

  // A live session done with its turn and waiting for the next message: in review, done, or its agent exited.
  const IDLE_KEYS = new Set(['done', 'review', 'idle']);

  /**
   * The zone a session sits in on Mine. Needs you is only for one that asks its person something: a question or an
   * approval on its screen, live or paused on it. Running is one at work: working, starting, waiting on a job or in
   * line. Idle is one done with its turn: live and waiting for the next message, or paused by the console at its idle
   * or lifetime limit, which asks nothing either and only waits for Resume. A stopped one that neither asks nor paused
   * at a limit (a kept shared session that failed, or one the console stopped for another reason) is Stopped, with its
   * Resume as before. Finished is as before.
   * @returns {'needs'|'running'|'idle'|'finished'|'stopped'}
   */
  function mineZone(s) {
    if (isLive(s)) {
      const { key } = displayStatus(s);
      return key === 'needs-you' ? 'needs' : IDLE_KEYS.has(key) ? 'idle' : 'running';
    }
    if (!needsYou(s)) return group(s) === 'finished' ? 'finished' : 'stopped';
    // Stopped mid-question: the state it stopped in is kept with it (askedAt is not: the fleet clears it on a stop).
    // A failed one asks nothing it can still answer, whatever was on its screen.
    if (displayStatus(s).key === 'failed') return 'stopped';
    // A copy of this rule is the command line's (shared/sessionFilter.mjs, pausedAsking): change both.
    if (s.state === 'needs-you' || (s.state === 'done' && s.asks)) return 'needs';
    return PAUSE_REASON_RE.test(s.stopReason ?? '') ? 'idle' : 'stopped';
  }

  /**
   * Whether a session in a group asks its person for something: a question or an approval on its screen, live or
   * paused on it, as Mine's Needs you counts it (mineZone). Narrower than needsYou, which counts a session that is done
   * (waiting for the next message, or paused at a limit) too: a finished piece of a group's work is not a call for the
   * person.
   * @returns {boolean}
   */
  function asksPerson(s) {
    return mineZone(s) === 'needs';
  }

  /**
   * A session the console started to review or QA a pull request (pullRequests.review or .qa with runner: woodshed), or
   * one a GitHub Actions workflow asked for (workflowSessions). It runs by itself and stops when it reports, so nobody
   * takes it: the rail keeps these in a zone of their own, folded.
   * @returns {boolean}
   */
  function isPullCheck(s) {
    return s.trigger === 'review' || s.trigger === 'qa' || s.trigger === 'workflow';
  }

  /** @returns {boolean}  what the rail's Everyone lists: every shared session, but not a question `login` asked, which is on their Mine alone */
  function inEveryone(s, login) {
    return !s.owner && !(isQuestion(s) && inMine(s, login));
  }

  /** @returns {boolean}  a shared session nobody has, that still has something to do: Unassigned on Everyone */
  function isUnassigned(s) {
    return !s.owner && !isQuestion(s) && !isPullCheck(s) && !s.assignee && !['ended', 'merged', 'finished'].includes(group(s));
  }

  /**
   * The sessions the rail lists, its counts included: every one but a review or QA run that ended before the last
   * ended run of its kind on its pull request, whose card holds the result. An earlier run is a commit since moved on.
   * @param {object[]} sessions
   * @returns {object[]}  in the order given
   */
  function latestPullChecks(sessions) {
    const last = new Map();
    for (const s of sessions) {
      if (!isPullCheck(s) || isLive(s)) continue;
      // A workflow's run is on no pull request: the last of each workflow is the one kept.
      const key = `${s.project ?? ''}#${s.number}#${s.trigger}#${s.workflow?.file ?? ''}`;
      const kept = last.get(key);
      if (!kept || Date.parse(s.createdAt) >= Date.parse(kept.createdAt)) last.set(key, s);
    }
    const shown = new Set(last.values());
    return sessions.filter((s) => !isPullCheck(s) || isLive(s) || shown.has(s));
  }

  /**
   * The rail's groups (session.js): a session started as a piece of another's work (`startedFrom`, not `startedApart`)
   * nests under it while both are live and on the same list, the same person's. Once either stops, they are each on
   * their own again: a live session never hides in a folded Stopped zone, and a stopped piece goes to the zone its
   * status puts it in (Stopped, Finished, Idle or Needs you) rather than sitting under a running one.
   * @param {object[]} listed  the sessions the rail shows
   * @returns {{top: object[], kids: Map<string, object[]>, parentOf: Map<string, object>}}  `top` the sessions in no
   *   group, `kids` each group's sessions by its session's id (those asking their person first, asksPerson, then the
   *   newest), `parentOf` the group each nested one is in
   */
  function railGroups(listed) {
    const byId = new Map(listed.map((s) => [s.id, s]));
    const parentOf = new Map();
    for (const s of listed) {
      const parent = s.startedFrom && !s.startedApart ? byId.get(s.startedFrom) : null;
      if (parent && parent.id !== s.id && parent.owner && parent.owner === s.owner && isLive(parent) && isLive(s)) parentOf.set(s.id, parent);
    }
    // A loop (two sessions each started from the other, which the console never makes) nests none of its sessions:
    // all of them are found before any is taken out, so the last one is not left nested under the first.
    const inLoop = [];
    for (const id of parentOf.keys()) {
      const seen = new Set([id]);
      for (let p = parentOf.get(id); p; p = parentOf.get(p.id)) {
        if (p.id === id) {
          inLoop.push(id);
          break;
        }
        if (seen.has(p.id)) break;
        seen.add(p.id);
      }
    }
    for (const id of inLoop) parentOf.delete(id);
    const kids = new Map();
    for (const s of listed) {
      const parent = parentOf.get(s.id);
      if (parent) kids.set(parent.id, [...(kids.get(parent.id) ?? []), s]);
    }
    const order = (s) => (asksPerson(s) ? 0 : 1);
    for (const list of kids.values()) {
      list.sort((a, b) => order(a) - order(b) || String(b.createdAt).localeCompare(String(a.createdAt)));
    }
    return { top: listed.filter((s) => !parentOf.has(s.id)), kids, parentOf };
  }

  /** @returns {{count: number, needs: number}}  how many sessions are in a group, all the way down, and how many need their person */
  function groupCounts(id, kids) {
    let count = 0;
    let needs = 0;
    for (const s of kids.get(id) ?? []) {
      const below = groupCounts(s.id, kids);
      count += 1 + below.count;
      needs += (asksPerson(s) ? 1 : 0) + below.needs;
    }
    return { count, needs };
  }

  function span(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `${min} min`;
    const hours = Math.round(min / 60);
    return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
  }

  return { displayStatus, isLive, isPaused, isResumable, GROUPS, group, isQuestion, askerOf, inMine, inEveryone, needsYou, mineZone, asksPerson, isPullCheck, isUnassigned, latestPullChecks, railGroups, groupCounts, span, PAUSE_REASON_RE };
});
