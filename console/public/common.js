// Shared by both pages. Everything is built with DOM calls and textContent:
// titles and messages come from GitHub and from claude, never as HTML.
(function () {
  'use strict';

  const { sameLogin, findLogin, uniqueLogins } = window.WoodshedLogins;
  const { setupSteps, setupDone, stepsAfterSetup } = window.WoodshedSetup;
  const invite = window.WoodshedInvite;

  // What the pages say about where sessions run, in the provider's own words: pageShell's meta tag, from
  // providerWords.mjs. A page without it leaves out the steps only a provider can name.
  const PROVIDER_WORDS = readProviderWords();
  // What this installation calls its console (config.consoleName): pageShell's meta tag, read as text.
  const CONSOLE_NAME = document.querySelector?.('meta[name="woodshed-console-name"]')?.content || 'Woodshed';
  /** @returns {string}  the text with its first letter capitalised, for a provider's words at the start of a sentence */
  function capitalised(text) {
    return String(text).replace(/^./, (c) => c.toUpperCase());
  }
  function readProviderWords() {
    const content = document.querySelector?.('meta[name="woodshed-provider"]')?.content;
    if (!content) return {};
    try {
      return JSON.parse(content).words ?? {};
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      console.warn('provider: words not read', { message: err.message });
      return {};
    }
  }

  // A tile of the session page's tiling (session.js, tileHost.js): a session's page with no rail, `?embed=pane`, in a
  // frame of the console's own page around it, which holds the session list and passes it in. Anything else asking for
  // it (a page opened by itself, or framed by another site, which the console's frame-ancestors refuses) is the page.
  const EMBEDDED = (() => {
    try {
      return new URLSearchParams(location.search).get('embed') === 'pane' && window.parent !== window && window.parent.location.origin === location.origin;
    } catch {
      return false;
    }
  })();
  // Before the page draws: the phone's styles are the window's width, and a narrow tile is no phone (style.css).
  if (EMBEDDED) document.documentElement.classList.add('is-tile');

  // A sign-in that lapsed (its cookie expired, or a sign-out in another tab) turns every call into the console's 401,
  // which pages only showed as an error until a reload. Any call answered so takes the page to sign in again, and
  // back here after. The login page answers its own visitors' 401s.
  let sendingToSignIn = false;
  function toSignIn() {
    // A tile's page leaves it to the page around it, whose own next call is answered the same.
    if (sendingToSignIn || location.pathname === '/login' || EMBEDDED) return;
    sendingToSignIn = true;
    console.log('signIn: the console needs a sign-in again, going to the login page');
    // The sign-in is gone, so what this login kept in the browser tab goes now, and nothing still answering writes it
    // back; the way back is read first, from the history state the cleanup leaves alone.
    const back = location.pathname + backSearch();
    forgetSignedIn();
    location.assign(`/login?next=${encodeURIComponent(back)}`);
  }
  // The address to come back to after signing in, perhaps as someone else: a session page's ?tab is the one its entry
  // arrived with (a link, its history state's linkedTab, session.js), not one the page wrote from what this login
  // picked or remembered since. An entry with no state yet came as it is.
  function backSearch() {
    const params = new URLSearchParams(location.search);
    const state = window.history?.state;
    if (location.pathname.startsWith('/s/') && state) {
      if (state.linkedTab) params.set('tab', state.linkedTab);
      else params.delete('tab');
    }
    const query = params.toString();
    return query ? `?${query}` : '';
  }
  if (typeof window.fetch === 'function') {
    const browserFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      const res = await browserFetch(input, init);
      if (res.status !== 401) return res;
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return res;
      const body = await res.clone().json().catch(() => ({}));
      if (body.error === 'sign in first') toSignIn();
      return res;
    };
  }
  // A page the back button restores from the cache kept the flag, and would never go to sign in again.
  window.addEventListener?.('pageshow', function () { sendingToSignIn = false; });
  // A tab left in the background polls rarely, if at all: coming back to it checks the sign-in at once.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || location.pathname === '/login') return;
    fetch('/api/me', { cache: 'no-store' }).then((r) => r.json()).then((me) => {
      if (me.signIn && !me.login) toSignIn();
    }).catch(() => {});
  });

  // Grows a textarea to its text. Collapsing it to measure shrinks the layout for an instant, which clamps the scroll of
  // everything around it (the chat thread, the page) and leaves it at the bottom after every keystroke: so the scrolls
  // are put back. `also` are scrollers that are not the field's
  // ancestors (the chat thread sits beside the composer, not around it).
  function fitField(field, max, also = []) {
    const spots = [];
    for (let n = field.parentElement; n; n = n.parentElement) if (n.scrollTop) spots.push([n, n.scrollTop]);
    for (const n of also) if (n && n.scrollTop) spots.push([n, n.scrollTop]);
    const page = [window.scrollX, window.scrollY];
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, max)}px`;
    for (const [n, top] of spots) if (n.scrollTop !== top) n.scrollTop = top;
    if (window.scrollY !== page[1]) window.scrollTo(page[0], page[1]);
  }

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  // Each GitHub handle's display name, from whatever the console last answered. The handle stays the key: only
  // what is shown changes, and a handle with no name shows as @handle.
  const names = {};
  function learnNames(body) {
    if (body?.names && typeof body.names === 'object') Object.assign(names, body.names);
    return body;
  }

  /** @returns {string}  the display name, or @handle */
  function personText(login) {
    // A Slack asker (asks.mjs) whose name Slack would not give.
    if (!names[login] && String(login).startsWith('slack:')) return 'someone in Slack';
    if (String(login).startsWith('workflow:')) return `the ${String(login).slice('workflow:'.length)} workflow`;
    return names[login] || `@${login}`;
  }

  /** @returns {Node}  the display name, with the handle on hover */
  function person(login) {
    return h('span', { class: 'person', title: names[login] ? `@${login}` : null }, personText(login));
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
      return { key: 'idle', word: `${agentOf(s)} exited` };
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

  // The console's own stops (sessions.mjs, stopReason): at the idle or lifetime limit a private session is paused,
  // waiting for its owner to resume it; one that never came up has failed. Anything else, a person's stop included,
  // is stopped.
  const PAUSE_REASON_RE = /^(idle|ran) for /;
  const START_TIMEOUT_REASON = 'did not start in time';

  /** @returns {boolean}  a private session the console paused at the idle or lifetime limit */
  function isPaused(s) {
    return Boolean(s.owner) && s.status === 'stopped' && !s.stoppedBy && PAUSE_REASON_RE.test(s.stopReason ?? '');
  }

  // The rail card's line for a stopped private session: since when first, since the card's Resume button leaves
  // little room, then why (`idle 1 h`, `by you`). A failed one's word says enough; its pane says why.
  function privateStopLine(s, me) {
    // A hand-off, or Make shared, says where the work went rather than who stopped it (handoff.mjs, makeShared).
    // A Make shared whose shared session never ran gives the conversation back, which says why it stopped, not who.
    const why = s.sharedAs ? 'made shared' : /^its shared session did not start/.test(s.stopReason ?? '') ? s.stopReason
      : s.handedOffTo && s.stopReason ? s.stopReason : s.stoppedBy ? `by ${s.stoppedBy === me ? 'you' : personText(s.stoppedBy)}`
      : displayStatus(s).key === 'failed' ? null : s.stopReason?.replace(PAUSE_REASON_RE, '$1 ');
    return [ago(s.stoppedAt), why].filter(Boolean).join(' · ');
  }

  /** @returns {number|null}  where a private session waits in its owner's line, from 1, or null when it is not in it */
  function linePlace(s, sessions) {
    if (!s.owner || s.status !== 'queued' || waitsForProvider(s)) return null;
    const line = sessions.filter((o) => o.owner === s.owner && o.status === 'queued' && !waitsForProvider(o)).sort((a, b) => (a.queuedAt ?? a.createdAt).localeCompare(b.queuedAt ?? b.createdAt));
    return line.indexOf(s) + 1 || null;
  }

  // The provider had no room for it, and its next try is not due yet; once it is, it waits in its owner's line again.
  // The server's copy is waitsForRetry in sessions.mjs: change both.
  function waitsForRetry(s) {
    return s.status === 'queued' && Boolean(s.retryAt) && Date.parse(s.retryAt) > Date.now();
  }

  // A queued session whose start the provider had no room for: until its retry is due, and after, while the console
  // has not tried it again (a start clears `error` when it begins, and nothing else queues a session with one). It shows the provider's words and its reason, not the line's.
  function waitsForProvider(s) {
    return s.status === 'queued' && (waitsForRetry(s) || Boolean(s.error));
  }

  // What a wait for room says, for someone who is no engineer: the provider's why and how long, then the console's own
  // line, the same on every provider, that it starts by itself and that room is everyone's, not theirs to fix. The
  // launcher's reason is for an engineer: the page folds it under Technical detail, without the convention's prefix.
  const NO_ROOM_PROMISE = ['It starts by itself:', ' nothing to do on your side. Room is shared by everyone, so it isn\'t about how many sessions you have.'];
  function noRoomWords(s) {
    const words = PROVIDER_WORDS.noRoom ?? {};
    const technical = typeof s.error === 'string' ? s.error.replace(/^Capacity is unavailable:\s*/, '').trim() : '';
    return { title: words.title ?? 'Waiting for room to start', detail: words.detail ?? '', promise: NO_ROOM_PROMISE, technical: technical || null };
  }

  // The reason folded under Technical detail. A wait with steps is drawn again every second for its clock, so whether
  // each session's fold is open is kept here, not in the element, or it would close within a second of opening.
  const techOpen = new Set();
  function techDetail(id, text) {
    return h('details', { class: 'tech-detail', open: techOpen.has(id), ontoggle: (e) => { if (e.target.open) techOpen.add(id); else techOpen.delete(id); } },
      h('summary', null, 'Technical detail'), h('p', { class: 'hint' }, text));
  }

  function ordinal(n) {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10];
    return `${n}${!teen && suffix ? suffix : 'th'}`;
  }

  function lineText(place) {
    return place === 1 ? 'next in line' : `${ordinal(place)} in line`;
  }

  // A session with a Fargate task: what each person's limit counts. The server's copy is SLOT_STATUSES in
  // sessions.mjs: change both.
  function holdsTask(s) {
    return s.status === 'starting' || s.status === 'running' || s.status === 'stopping';
  }

  function isLive(s) {
    return s.status === 'queued' || s.status === 'starting' || s.status === 'running' || s.status === 'stopping';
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

  /** @returns {boolean}  a shared session someone has, and that someone is `login` */
  function assignedTo(s, login) {
    return !s.owner && sameLogin(s.assignee, login);
  }

  /**
   * What the rail's Mine lists: your own private sessions, and the shared ones you started (a label or a /woodshed
   * comment, which run on your Claude plan when your switch is on) or that are assigned to you.
   * @returns {boolean}
   */
  function inMine(s, login) {
    if (s.owner) return sameLogin(s.owner, login);
    // A question you asked the bot in Slack: yours alone to open (sessions.mjs, canSee), so it sits with your own.
    if (isQuestion(s)) return Boolean(login) && sameLogin(askerOf(s), login);
    return Boolean(login) && (sameLogin(s.assignee, login) || sameLogin(s.startedBy, login));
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
   * The pull requests a card offers to prepare the Review of (its ↻ Prepare review context button, session.js): each it shows that is open on
   * the session's own repo with every check passed and no changes requested (its chip's ✓ from its checks), by number,
   * while the session runs. Opening a pull request's Review
   * starts its analysis and Q&A once per container (session/reviewShed/host.mjs), so the button makes that same read, and what it
   * starts goes on in the session after the page moves on. Never on a review or QA run the console started, a question,
   * the orchestrator, or a session that has seen production data, and never one on another repo, which the session has
   * no review of.
   * @param {object} s  the session, with `prs` (or `prUrl` and `pr`) from the console (prChips.mjs)
   * @returns {number[]}
   */
  function greenPulls(s) {
    if (s.status !== 'running' || isPullCheck(s) || s.kind === 'ask' || s.taintedAt || s.orchestrator) return [];
    const own = `https://github.com/${String(s.repo ?? '').toLowerCase()}/pull/`;
    return shownPrs(s).filter(({ url, pr }) => String(url).toLowerCase().startsWith(own)
      && pr?.state === 'open' && pr.checks?.total > 0 && !pr.checks.fail && !pr.checks.pending && pr.review !== 'changes')
      .map(({ url }) => Number(String(url).slice(own.length)))
      .filter((n) => Number.isInteger(n) && n > 0);
  }

  /**
   * A session the console started to review or QA a pull request (pullRequests.review or .qa with runner: woodshed), or
   * one a GitHub Actions workflow asked for (workflowSessions). It runs by itself and stops when it reports, so nobody takes it: the rail keeps these in a zone of their own, folded.
   * @returns {boolean}
   */
  function isPullCheck(s) {
    return s.trigger === 'review' || s.trigger === 'qa' || s.trigger === 'workflow';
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

  /** @returns {boolean}  a shared session nobody has, that still has something to do: Unassigned on Everyone */
  function isUnassigned(s) {
    return !s.owner && s.kind !== 'ask' && !isPullCheck(s) && !s.assignee && !['ended', 'merged', 'finished'].includes(group(s));
  }

  /** @returns {Array}  who started a session, then → who has it when that is someone else; the Shared page */
  function startedLine(s) {
    const gone = s.assignee && !sameLogin(s.assignee, s.startedBy);
    return [person(s.startedBy), gone && [' → ', person(s.assignee)]];
  }

  /**
   * @param {object} s  the session
   * @param {{ named?: boolean }} [o]  named: the Assigned tag shows who has the session, as on Everyone
   * @returns {HTMLElement|null}  the tag after a card's title: Private, or Assigned on a shared session someone has
   */
  function ownerTag(s, { named = false } = {}) {
    // A session that has seen production data is its owner's alone too, and says so first.
    if (s.owner && s.taintedAt) return productionTag(s);
    if (s.owner) return h('span', { class: 'otag is-private', title: 'Only you see this session' }, 'Private');
    // A question is its asker's alone to open here, as Private is, but anyone in its Slack thread types into it: no lock.
    if (isQuestion(s)) return h('span', { class: 'otag is-question', title: 'A question asked of the bot in Slack. Only the person who asked sees it here; anyone in its Slack thread can follow up there.' }, 'Slack');
    if (s.assignee && named) return h('span', { class: 'otag is-assigned is-named', title: `Assigned to @${s.assignee}` }, personText(s.assignee));
    if (s.assignee) return h('span', { class: 'otag is-assigned', title: `Assigned to ${personText(s.assignee)}` }, 'Assigned');
    return null;
  }

  /**
   * The mark of a session that has seen production data (console/mcpRelay.mjs): on its card, in place of Private, and on
   * its pane bar with the longer word.
   * @param {object} s
   * @param {{long?: boolean}} [o]
   */
  function productionTag(s, { long = false } = {}) {
    const title = `Production data since ${new Date(s.taintedAt).toLocaleString()}. Only you see this session; it reaches nothing but the console, its databases and your organization's private repos, for good, and everything it kept is deleted when it is removed.`;
    return h('span', { class: 'otag is-production', title }, long ? 'Production data' : 'Production');
  }

  /**
   * Why sessions cannot start on a repo, and how to fix it (`projectBlockers` in /api/my, databaseGate.mjs). An admin
   * gets the fix's numbered steps with their links; anyone else who to ask, and a message to send them with Copy.
   * @param {{repo: string, reason: string, fix?: {text: string, href?: string, label?: string}[], ask?: {who: string[], text?: string}}} blocker
   * @param {{admin?: boolean, others?: boolean, head?: boolean}} [o]  others: another repo can be picked above;
   *   head: false leaves out the repo and its Needs setup word, where the row around it says them
   */
  function blockerCard(blocker, { admin = isAdmin(), others = false, head = true } = {}) {
    const link = (step) => {
      const away = /^https:/.test(step.href);
      return h('a', { class: 'btn btn-plain btn-sm', href: step.href, ...(away ? { target: '_blank', rel: 'noopener' } : {}) },
        `${step.label || (away ? 'Open' : 'Go there')}${away ? ' \u2197' : ''}`);
    };
    const steps = blocker.fix ?? [];
    const who = blocker.ask?.who ?? [];
    const message = blocker.ask?.text || `${blocker.reason} Could you fix it, so sessions can start on ${blocker.repo}?`;
    let copied = false;
    const copy = h('button', { type: 'button', class: 'btn btn-plain btn-sm' }, 'Copy');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(message);
        copied = true;
      } catch {
        copied = false;
      }
      copy.textContent = copied ? 'Copied' : 'Copy';
    });
    return h('section', { class: 'blocker-card', role: 'status' },
      head && h('div', { class: 'blocker-head' }, h('b', { class: 'mono' }, blocker.repo), h('span', { class: 'pill is-warn' }, 'Needs setup')),
      h('p', { class: 'blocker-reason' }, blocker.reason),
      admin
        ? (steps.length ? h('ol', { class: 'cmd-steps' }, steps.map((step) => h('li', null, h('p', null, step.text), step.href && h('div', { class: 'blocker-link' }, link(step))))) : null)
        : [
          h('p', { class: 'sub' }, 'Only an admin can fix this.', who.length ? [' Ask ', who.map((login, i) => [i ? (i === who.length - 1 ? ' or ' : ', ') : '', h('b', null, `@${login}`)]), '.'] : ' Ask an admin of this console.'),
          h('div', { class: 'blocker-ask' }, h('div', { class: 'value-box' }, message), copy),
        ],
      others && h('p', { class: 'sub' }, 'Pick another repo above to start a session now.'));
  }

  /** The setup card: what is left, with each agent taking you to its sign-in's box on My settings, and Open My settings for databases that did not start. */
  function setupCard(me, { compact = false, steps = setupSteps(me) } = {}) {
    const after = steps.every((step) => step.optional);
    const rows = steps.map((step) => h('div', { class: `setup-step${step.done ? ' is-done' : ''}` },
      h('span', { class: 'setup-check', 'aria-hidden': 'true' }, step.done ? '✓' : ''),
      h('span', { class: 'setup-label' }, step.label, h('small', null, step.hint)),
      step.key === 'repo' ? (isAdmin() ? h('a', { class: 'btn btn-primary btn-sm', href: '/console-settings#card-projects' }, 'Add a repo') : null)
        : step.key === 'github' ? h('a', { class: `btn ${step.optional ? 'btn-plain' : 'btn-primary'} btn-sm`, href: '/setup/github' }, 'Set up')
        : step.key === 'reviewer' ? h('a', { class: 'btn btn-plain btn-sm', href: '/setup/github#reviewer' }, 'Set up')
        // Equal choices, each to its own box on My settings: no agent is the default.
        : step.key === 'token' && !step.done ? h('span', { class: 'setup-choices' },
          window.WoodshedAgents.AGENT_IDS.map((id) => h('a', { class: 'btn btn-plain btn-sm', href: `/settings#${id}`, title: `Sets up ${window.WoodshedAgents.agent(id).product}` }, window.WoodshedAgents.setupGuide(id, 'mac').pays)))
        : step.todo ? h('a', { class: 'btn btn-plain btn-sm', href: '/settings' }, 'Open My settings') : null));
    return h('section', { class: `setup-card${compact ? ' is-compact' : ''}` },
      h('h3', null, after ? 'Finish setting up your Woodshed' : 'Set up your Woodshed'),
      h('p', null, after ? 'Optional: New session works without it.'
        : steps.some((step) => step.optional) ? 'New session needs the steps not marked optional, and nothing else does.' : 'New session needs these, and nothing else does.'),
      rows);
  }

  function span(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `${min} min`;
    const hours = Math.round(min / 60);
    return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
  }

  // Claude still opening, its first prompt queued, is busy too: nothing waits on the person.
  const BUSY_STATES = new Set(['working', 'starting']);

  // A countdown nobody needs all the time: it only shows once the pause is this close.
  const PAUSE_WARN_MS = 15 * 60_000;

  /**
   * @returns {{left: number, why: 'idle'|'lifetime'}|null}  how long until a running session pauses or stops by itself,
   *   from the console's `pause` (its own limits and any Extend in it), else from the page's idle numbers
   */
  function pauseLeft(s, { idleHours, askIdleHours, myIdleHours }) {
    if (s.status !== 'running') return null;
    if (s.pause) {
      // Waiting on claude's work never pauses it; only its lifetime ends a busy session.
      if (s.pause.why === 'idle' && BUSY_STATES.has(s.state)) return null;
      return { left: Date.parse(s.pause.at) - Date.now(), why: s.pause.why };
    }
    if (s.kind === 'ask') idleHours = askIdleHours;
    else if (s.owner && myIdleHours) idleHours = myIdleHours;
    if (BUSY_STATES.has(s.state) || !s.lastActiveAt || !idleHours) return null;
    return { left: Date.parse(s.lastActiveAt) + idleHours * 3_600_000 - Date.now(), why: 'idle' };
  }

  /** @returns {string|null}  `pauses in 9 min` or `stops in 9 min`, for a running session in its last 15 minutes */
  function pausesIn(s, data) {
    const end = pauseLeft(s, data);
    if (!end || end.left > PAUSE_WARN_MS) return null;
    return `${end.why === 'lifetime' ? 'stops' : 'pauses'} in ${span(end.left)}`;
  }

  /**
   * The countdown as the rail's one-line rows say it, after the status word: `12m` or `1h`, with the whole sentence
   * for its tooltip. Null while the pause is not close (pausesIn).
   * @returns {{short: string, full: string}|null}
   */
  function pausesInShort(s, data) {
    const full = pausesIn(s, data);
    if (!full) return null;
    const left = pauseLeft(s, data).left;
    const min = Math.max(1, Math.round(left / 60000));
    return { short: min < 60 ? `${min}m` : `${Math.round(min / 60)}h`, full };
  }

  /**
   * @returns {boolean}  whether the viewer may say when the session pauses and stops: a private session's owner, a shared
   *   one's assignee (the console refuses anyone else), never on a question from Slack
   */
  function ownsLimits(s, data) {
    if (s.kind === 'ask') return false;
    return s.owner ? sameLogin(s.owner, data.login) : sameLogin(s.assignee, data.login);
  }

  /** @returns {boolean}  whether to offer Extend: the viewer's call, and the pause close enough */
  function canExtend(s, data) {
    if (!ownsLimits(s, data)) return false;
    const end = pauseLeft(s, data);
    return Boolean(end) && end.left <= PAUSE_WARN_MS;
  }

  /** Extend: the console puts the session's pause or stop an hour later. */
  async function extendSession(s) {
    try {
      const after = await postJson(`/api/sessions/${s.id}/extend`, {});
      const at = after?.pause && new Date(after.pause.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      notify(at ? `Extended: it ${after.pause.why === 'lifetime' ? 'stops' : 'pauses'} at ${at} at the earliest` : 'Extended');
    } catch (err) {
      notify(`Not extended: ${err.message}`);
    }
  }

  function hoursText(n) {
    return `${n} ${n === 1 ? 'hour' : 'hours'}`;
  }

  /**
   * This session's own pause and stop, in a dialog of the console's own: empty fields go back to what it would run
   * on otherwise (its owner's from My settings, or the console's).
   * @returns {Promise<boolean>}  whether something was saved
   */
  function sessionLimitsDialog(s, { idleHours, lifetimeHours, myIdleHours, myLifetimeHours }) {
    const fallback = {
      idleHours: (s.owner && myIdleHours) || idleHours,
      lifetimeHours: (s.owner && myLifetimeHours) || lifetimeHours,
    };
    return new Promise((resolve) => {
      let saved = false;
      const field = (key, label, attrs) => {
        const input = h('input', { class: 'field mono', type: 'number', inputmode: 'decimal', placeholder: String(fallback[key] ?? ''), ...attrs });
        input.value = s.limits?.[key] ?? '';
        return { input, row: h('label', { class: 'field-label' }, h('span', null, label), input) };
      };
      const idle = field('idleHours', 'Pause it after waiting for input for (hours)', { min: '0.25', max: '24', step: '0.25', id: 'session-limit-idle' });
      const life = field('lifetimeHours', 'Stop it after it has run for (hours)', { min: '1', max: '24', step: '1', id: 'session-limit-lifetime' });
      const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
      const cancel = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel');
      const save = h('button', { type: 'submit', class: 'btn btn-open' }, 'Save');
      const form = h('form', { method: 'dialog' },
        h('p', null, `For this session alone. Empty is what it runs on otherwise: ${fallback.idleHours ? hoursText(fallback.idleHours) : '—'} waiting, ${fallback.lifetimeHours ? hoursText(fallback.lifetimeHours) : '—'} in all. ${s.qa || s.review ? 'A QA or review run is not resumed once it stops.' : 'It tries to push its work first, and Resume picks it up.'}`),
        idle.row, life.row, error,
        h('div', { class: 'dialog-actions' },
          cancel,
          save));
      const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'limits-title' }, h('h2', { id: 'limits-title' }, 'Pause and stop'), form);
      // While a save is on its way the dialog stays: closing it then would say nothing was saved, and the console may
      // still keep the hours.
      let pending = false;
      dialog.addEventListener('cancel', (e) => { if (pending) e.preventDefault(); });
      // A lifetime shorter than the session has run stops it at the console's next check: said once, and a second Save
      // goes ahead.
      let warnedFor = null;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (pending) return;
        const values = { idleHours: idle.input.value || null, lifetimeHours: life.input.value || null };
        const ranMs = s.status === 'running' && s.startedAt ? Date.now() - Date.parse(s.startedAt) : 0;
        // What it would run on after the save: the hours entered, or what an empty field falls back to.
        const lifetime = Number(values.lifetimeHours || fallback.lifetimeHours) || 0;
        const key = String(values.lifetimeHours ?? '');
        // An Extend from this run holds the stop back to its end, as the console has it (sessions.mjs pauseAt).
        const heldTo = Date.parse(s.extendedAt) >= Date.parse(s.startedAt) ? Date.parse(s.extendedUntil) : NaN;
        const held = Number.isFinite(heldTo) && heldTo > Date.now();
        if (lifetime && lifetime * 3_600_000 <= ranMs && warnedFor !== key) {
          warnedFor = key;
          error.textContent = `It has already run for ${span(ranMs)}, past ${hoursText(lifetime)}, so it would stop ${held ? `when its Extend runs out, in ${span(heldTo - Date.now())}` : 'within seconds'}: it tries to push its work first. Save again to ${held ? 'keep these hours' : 'stop it now'}.`;
          error.hidden = false;
          return;
        }
        pending = true;
        save.disabled = true;
        cancel.disabled = true;
        error.hidden = true;
        try {
          await postJson(`/api/sessions/${s.id}/limits`, values);
          saved = true;
          pending = false;
          dialog.close();
        } catch (err) {
          pending = false;
          save.disabled = false;
          cancel.disabled = false;
          error.textContent = err.message;
          error.hidden = false;
        }
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (saved) notify('Saved for this session');
        resolve(saved);
      });
      document.body.append(dialog);
      dialog.showModal();
      idle.input.focus();
    });
  }

  /** @returns {string|null}  `deleted in 2 days`, for a kept session whose end is set */
  function deletedIn(s) {
    return s.deletesAt && isResumable(s) ? `deleted in ${span(Date.parse(s.deletesAt) - Date.now())}` : null;
  }

  function ago(iso) {
    return iso ? `${span(Date.now() - Date.parse(iso))} ago` : '';
  }

  // The rail card's and the Shared card's line for a stopped shared session: what it is, and since when.
  function keptLine(s) {
    const { key } = displayStatus(s);
    if (key === 'merged') return deletedIn(s) || ago(s.prClosedAt);
    if (key === 'finished') return `in Slack ${ago(s.slackPostedAt)}`;
    if (key === 'failed') return 'did not start again';
    return `${s.stoppedBy ? 'stopped' : 'paused'} ${ago(s.stoppedAt)}`;
  }

  async function sharedAction(s, action, body = {}) {
    return postJson(`/api/sessions/${s.id}/${action}`, body);
  }

  // Resume on a stopped shared session: the same session again, on its branch and databases, with its conversation.
  // `quiet`: outlined, where orange is not this view's one primary action (Home).
  function resumeSharedButton(s, { small = false, quiet = false, onDone, message = () => '' }) {
    const button = h('button', {
      type: 'button', class: `btn ${quiet ? 'btn-plain' : 'btn-primary'}${small ? ' btn-sm' : ''}`, title: `Start it again where it was: its branch, databases and ${agentOf(s)}'s conversation`,
      onclick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        button.disabled = true;
        try {
          await sharedAction(s, 'resume', { message: message() });
        } catch (err) {
          window.alert(`Could not resume: ${err.message}`);
        }
        onDone();
      },
    }, 'Resume');
    return button;
  }

  // The questions asked before a stop or a delete, the same from a button and from a card's ⋯ menu.
  function confirmStop(s) {
    if (s.status === 'queued' && s.owner) return window.confirm(`Take "${s.title}" out of the line? Resume puts it back.`);
    return window.confirm(`Stop "${s.title}"? Its work is committed and pushed first.`);
  }
  function confirmDeleteShared(s) {
    return window.confirm(`Delete "${s.title}" now? ${isLive(s) ? 'It is stopped first, its work pushed. ' : ''}Its conversation and databases go, and Resume can no longer pick it up. The branch stays on GitHub.`);
  }

  function deleteSharedButton(s, onDone) {
    const button = h('button', {
      type: 'button', class: 'btn btn-delete',
      onclick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!confirmDeleteShared(s)) return;
        button.disabled = true;
        try {
          await sharedAction(s, 'delete');
        } catch (err) {
          window.alert(`Could not delete: ${err.message}`);
        }
        onDone();
      },
    }, 'Delete now');
    return button;
  }

  function statusBadge(s) {
    const st = displayStatus(s);
    return h('span', { class: `status is-${st.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'word' }, st.word));
  }

  // Whose Claude a shared session runs on, as its last start decided: the team's key, or its starter's own plan.
  // A My Woodshed session always runs on its owner's, so it shows nothing.
  function planChip(s) {
    if (isPrivate(s)) return null;
    if (!s.plan) return h('span', { class: 'plan-chip is-team', title: 'Runs on the team\'s Anthropic key' }, 'Team key');
    return h('span', { class: 'plan-chip', title: `Runs on ${personText(s.plan)}'s own Claude plan (@${s.plan}): they started it with their token switched on` },
      h('span', { class: 'glyph', 'aria-hidden': 'true' }, '◆'), `${personText(s.plan)}'s Claude`);
  }

  function duration(fromIso, toIso) {
    if (!fromIso) return '';
    const ms = (toIso ? Date.parse(toIso) : Date.now()) - Date.parse(fromIso);
    const min = Math.max(0, Math.round(ms / 60000));
    if (min < 60) return `${min}m`;
    return `${Math.floor(min / 60)}h ${min % 60}m`;
  }

  // A session's start, step by step: the machine and the wait for the pull are the console's own steps, from the
  // launcher, and named by the provider, which leaves out one it never reaches. The rest are what its entrypoint
  // reports (START_STEPS in sessions.mjs), and last the console reaching the session once its agent is open: until its
  // launcher answers with the address and statusd answers there, it is still starting. That one is never done here: once
  // it is, the page shows the terminal. A step reported after a later one is done too, as is any step a session started
  // from an older image never reports.
  const PROVIDER_STEPS = PROVIDER_WORDS.startSteps ?? {};
  const START_STEPS = [
    ['machine', ...(PROVIDER_STEPS.machine ?? [])],
    ['pullStarted', ...(PROVIDER_STEPS.pullStarted ?? [])],
    ['container', ...(PROVIDER_STEPS.container ?? [])],
    ['settings', 'Fetching its settings', 'settings'],
    ['home', 'Restoring the Claude home', 'Claude home'],
    ['branch', 'Checking out the branch', 'checkout'],
    ['databases', 'Getting its databases', 'databases'],
    ['env', 'Writing the env files and the prompt', 'env files'],
    ['claude', 'Opening the agent', 'opening the agent'],
    ['connect', 'Connecting to the session', 'connecting'],
  ].filter(([, label]) => label);

  /** @returns {{steps: {key: string, label: string, short: string, state: 'done'|'now'|'next', seconds: number|null}[], current: object|null}} */
  function startProgress(s, nowMs = Date.now()) {
    const at = s.startSteps || {};
    const last = START_STEPS.reduce((found, [key], i) => (at[key] ? i : found), -1);
    let from = Date.parse(s.startedAt);
    // The last step opens the session's own agent, as its id names it: claude, codex, grok or opencode.
    const agent = agentOf(s);
    const steps = START_STEPS.map(([key, l, sh], i) => {
      const [label, short] = key === 'claude' ? [`Opening ${agent}`, `opening ${agent}`] : [l, sh];
      const doneAt = at[key] ? Date.parse(at[key]) : null;
      const state = i <= last ? 'done' : i === last + 1 ? 'now' : 'next';
      const end = state === 'now' ? nowMs : doneAt;
      const seconds = end && from ? Math.max(0, Math.round((end - from) / 1000)) : null;
      if (doneAt) from = Math.max(from, doneAt);
      return { key, label, short, state, seconds: state === 'next' ? null : seconds };
    });
    return { steps, current: steps.find((step) => step.state === 'now') ?? null };
  }

  // A wait for room whose launcher says how it is going (the session's `waitProgress`, from the fleet's checkWaiting),
  // in the start checklist's states. A step's seconds run from when it began to when the next one did, the current
  // one's to now; the wait's clock runs from the first step's start, and stops showing once a step failed.
  const WAIT_STATES = { done: 'done', current: 'now', pending: 'next', failed: 'failed' };

  /** @returns {{steps: {label: string, note: string|null, state: 'done'|'now'|'next'|'failed', seconds: number|null}[], since: string|null}} */
  function waitProgress(s, nowMs = Date.now()) {
    const given = s.waitProgress?.steps ?? [];
    const steps = given.map((step, i) => {
      const state = WAIT_STATES[step.state] ?? 'next';
      const from = step.at ? Date.parse(step.at) : null;
      const next = given.slice(i + 1).find((later) => later.at)?.at;
      const end = state === 'now' ? nowMs : state === 'done' && next ? Date.parse(next) : null;
      const seconds = from && end ? Math.max(0, Math.round((end - from) / 1000)) : null;
      return { label: step.label, note: step.note ?? null, state, seconds };
    });
    const failed = steps.some((step) => step.state === 'failed');
    const since = failed ? null : given.map((step) => step.at).filter(Boolean).sort()[0] ?? null;
    return { steps, since };
  }

  /** @returns {string}  m:ss since the ISO time */
  function clock(fromIso, nowMs = Date.now()) {
    const total = Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  // A private session given no issue or PR works on its branch alone, so it has no reference.
  function ref(s) {
    if (!s.number) return '';
    return s.kind === 'pr' ? `PR #${s.number}` : `#${s.number}`;
  }

  /** @returns {string}  the agent the session runs, its id in shared/agents.cjs: claude unless it was started on another */
  function agentOf(s) {
    return window.WoodshedAgents.agentOfSession(s);
  }

  /** @returns {string}  the agent's short name: Claude, Codex, Grok or OpenCode */
  function agentTitle(s) {
    return window.WoodshedAgents.agent(agentOf(s)).name;
  }

  /** @returns {boolean}  whether the person has saved anything an agent runs on: a Claude token, or a sign-in of any agent */
  function anyAgentSignIn(me) {
    return Boolean(me?.claudeToken?.set || me?.codexAuth?.set || Object.values(me?.agentAuth ?? {}).some((a) => a?.set));
  }

  /** @returns {boolean}  a session started from My Woodshed, which only its owner can see */
  function isPrivate(s) {
    return Boolean(s.owner);
  }

  /** @returns {boolean}  a private session Resume starts again: one that stopped, or failed (its saved home and branch are kept) */
  function canResumePrivate(s) {
    // One made shared goes on as the shared session (fleet.mjs makeShared): it is not resumed.
    return isPrivate(s) && (s.status === 'stopped' || s.status === 'failed') && !s.sharedAs;
  }

  /**
   * Whether the signed-in owner may make this private session shared (fleet.mjs makeShared): their own Claude Code
   * session with a branch and a conversation, running or stopped, never one that saw production data, an orchestrator
   * or one made shared already. The console checks it all again.
   * @returns {boolean}
   */
  function canMakeShared(s, me) {
    return isPrivate(s) && Boolean(me) && sameLogin(s.owner, me) && !s.sharedAs && !s.taintedAt && !s.orchestrator && s.kind !== 'ask'
      && agentOf(s) === 'claude' && Boolean(s.branch) && Boolean(s.claudeSession)
      // A stopped one only when its stop said which conversation it saved (fleet.mjs stopConversation).
      && (s.status === 'running' || (['stopped', 'failed'].includes(s.status) && Boolean(s.stopConversation)));
  }

  function issueUrl(repo, s) {
    return `https://github.com/${repo}/${s.kind === 'pr' ? 'pull' : 'issues'}/${s.number}`;
  }

  /**
   * `#151`, or `woodshed-cloud #151` for one on another repo than the session's `repo` (a pull request claude opened
   * from another clone: session/openedPulls.mjs).
   */
  function prNumber(prUrl, repo = null) {
    if (!prUrl) return null;
    const number = `#${prUrl.split('/').pop()}`;
    const on = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\//.exec(prUrl);
    const own = !repo || prUrl.toLowerCase().startsWith(`https://github.com/${repo.toLowerCase()}/pull/`);
    return own || !on ? number : `${on[1]} ${number}`;
  }

  // The line under a card's title: claude's last message, or what the console knows.
  function lastLine(s) {
    if (s.status === 'failed') return { who: 'console', text: s.error || 'The container did not start.', error: true };
    if (waitsForProvider(s)) return { who: 'console', text: PROVIDER_WORDS.noRoom?.line ?? 'Waiting for room, starts by itself.' };
    if (s.status === 'queued') return { who: 'console', text: s.owner ? 'Waiting in line for one of your slots.' : 'Waiting for a free slot.' };
    if (s.status === 'starting') return { who: 'console', text: 'Starting the container and checking out the branch.' };
    if (s.status === 'stopping') return { who: 'console', text: 'Pushing work in progress, then stopping.' };
    if (s.status === 'stopped' && !s.lastMessage) return { who: 'console', text: `Stopped: ${s.stopReason || 'no reason recorded'}.` };
    if (s.lastMessage) return { who: s.lastMessage.role, text: s.lastMessage.text.replace(/\s+/g, ' ') };
    return null;
  }

  // The console's version of the session page, as its last list said (server.mjs, shellVersion): session.js compares it
  // with the one it was loaded as.
  let servedPage = null;
  async function fetchSessions() {
    const res = await fetch('/api/sessions', { cache: 'no-store' });
    if (!res.ok) throw new Error(`GET /api/sessions answered ${res.status}`);
    servedPage = res.headers.get('x-woodshed-page') || servedPage;
    return sessionsAnswer(await res.json());
  }

  // The session list as the console gave it, by GET /api/sessions or its live stream: names learnt, and each app
  // pressed and not yet answered for shown as pressed.
  function sessionsAnswer(body) {
    return withPendingApps(learnNames(body));
  }

  async function stopSession(id) {
    const res = await fetch(`/api/sessions/${id}/stop`, { method: 'POST', headers: { 'x-woodshed': '1' } });
    if (!res.ok) throw new Error(`stop answered ${res.status}`);
  }

  function stopButton(s, onDone, { label = 'Stop' } = {}) {
    const button = h('button', {
      type: 'button',
      class: 'btn btn-stop',
      onclick: async () => {
        if (!confirmStop(s)) return;
        button.disabled = true;
        try {
          await stopSession(s.id);
        } catch (err) {
          window.alert(`Could not stop the session: ${err.message}`);
        }
        onDone();
      },
    }, label);
    return button;
  }

  /**
   * @returns {string}  the session's app, on its own name: `<id>.<app domain>`, served by this console, so on its
   *   scheme and port (a local console's `http://<id>.localhost:7690/`)
   */
  function appUrl(s, appDomain) {
    // With app ports (WOODSHED_APP_PORTS) the console says which port of its own name each running app is on.
    // One with none yet goes through the console, which lends it one; what follows `next=/` (the editor's path) is kept.
    if (s.appUrl !== undefined) return s.appUrl || `/auth/app?id=${encodeURIComponent(s.id)}&next=/`;
    return `${location.protocol}//${s.id}.${appDomain}${location.port ? `:${location.port}` : ''}/`;
  }

  // `app` picks one of several to start; without it the session starts the default.
  async function appAction(s, action, { app = null } = {}) {
    const res = await fetch(`/api/sessions/${s.id}/app/${action}`, {
      method: 'POST', headers: { 'x-woodshed': '1', ...(app && { 'content-type': 'application/json' }) }, body: app ? JSON.stringify({ app }) : undefined,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `${action} answered ${res.status}`);
    return body;
  }

  function serversTitle(s) {
    const servers = s.appServers;
    if (!servers) return '';
    const word = (up) => (up ? 'up' : 'down');
    // A statusd from an image before it reported the project's ports gives none: the servers are named alone.
    const port = (n) => (n ? ` :${n}` : '');
    return ` Backend${port(servers.backendPort)} ${word(servers.backend)}, frontend${port(servers.frontendPort)} ${word(servers.frontend)}.`;
  }

  // A sentence for the person: the page's toast, or an alert on a page without the shell. `ms` keeps the toast up longer.
  function notify(text, { ms } = {}) {
    const toast = window.Woodshed?.shell?.toast;
    if (toast) toast(text, ms ? { ms } : undefined);
    else window.alert(text);
  }

  // What Start app and Stop app show the moment they are pressed, whichever button, row or menu item was: the word on
  // the control, the app's state until the console answers, and the toast.
  const APP_PRESS = {
    start: { doing: 'Starting…', state: 'starting', verb: 'starting', toast: (name) => `Starting ${name}: one to three minutes` },
    stop: { doing: 'Stopping…', state: 'stopping', verb: 'stopping', toast: (name) => `Stopping ${name}` },
  };
  // One app action at a time for each session, by id: its state shown until the console answers, so a refresh landing
  // meanwhile still says Starting.
  const pendingApps = new Map();

  /** @returns {object}  the sessions answer, with each session whose app action is in flight in its pressed state */
  function withPendingApps(body) {
    for (const s of body?.sessions ?? []) {
      const pending = pendingApps.get(s.id);
      if (pending) s.app = pending.state;
    }
    return body;
  }

  /**
   * Start app or Stop app, as every control runs it: shown at once (the control's own word, the app's state, a toast),
   * then asked of the console. A second press while one waits is told so, never dropped without a word.
   * @param {object} s  the session, whose `app` is set to the pressed state, then to the console's answer
   * @param {'start'|'stop'} action
   * @param {{app?: string|null, label?: string|null, control?: HTMLElement|null, onChange?: () => void, onDone?: () => void}} opts
   *   `app` and `label` pick one of several apps; `control` is the button or row pressed, which says what it is doing;
   *   `onChange` redraws the page with the pressed state; `onDone` runs once the console answered.
   * @returns {Promise<boolean>}  whether the console took it
   */
  async function runAppAction(s, action, { app = null, label = null, control = null, onChange = null, onDone = null } = {}) {
    const press = APP_PRESS[action];
    const name = label ?? 'the app';
    const pending = pendingApps.get(s.id);
    if (pending) {
      notify(`Still ${pending.verb} ${pending.name}: wait for the console to answer`);
      return false;
    }
    const before = s.app;
    pendingApps.set(s.id, { state: press.state, verb: press.verb, name });
    if (control) {
      control.disabled = true;
      control.setAttribute('aria-busy', 'true');
      const words = control.querySelector('b') ?? control;
      words.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), press.doing);
    }
    s.app = press.state;
    notify(press.toast(name));
    onChange?.();
    let ok = false;
    try {
      s.app = (await appAction(s, action, { app })).app || press.state;
      ok = true;
    } catch (err) {
      s.app = before;
      notify(`Could not ${action} ${name}: ${err.message}`, { ms: 6000 });
    } finally {
      pendingApps.delete(s.id);
    }
    onDone?.();
    return ok;
  }

  // The actions a menu row runs, by session id, with the label of the one that runs: one at a time for each session.
  const menuActing = new Map();

  // A scroll event the page made itself by putting the rail's list back at its place after drawing it again (session.js
  // render marks the list `data-restored`). It moves no card, so the ⋯ menu and the hover card stay.
  function isRestoredScroll(e) {
    return Boolean(e?.target?.dataset?.restored);
  }
  // Whether a scroll closes the open ⋯ menu: one that moves its card (the page's or the rail's: `movesCard`), and not a restored one.
  function scrollClosesMenu(e, { menuOpen, movesCard }) {
    return menuOpen && !isRestoredScroll(e) && movesCard(e.target);
  }
  /**
   * One row of the page's ⋯ menu (session.js's card menu, the phone's sheet). With `href` it is a link to a new tab,
   * which a phone opens on a tap as it does any link, where a window.open after the tap is only as good as the browser's
   * reading of the gesture. Otherwise a button that runs `run(row)`: with `working` the menu stays open on the row, which
   * says what it is doing, until `run` is done; without, the menu closes first. A tap while another row's action for the
   * same session runs is told so in a toast, and runs nothing.
   * @param {object} s  the session
   * @param {{label: string, note: string, href?: string, working?: boolean, danger?: boolean, run?: (row: HTMLElement) => any}} a
   * @param {{close: () => void, hold: () => void, done: () => void}} menu  `hold` keeps the menu open, `done` ends that
   * @returns {HTMLElement}
   */
  function menuItem(s, a, { close, hold, done }) {
    const words = [h('b', null, a.label), h('span', null, a.note)];
    if (a.href) {
      return h('a', { role: 'menuitem', class: 'card-menu-item', href: a.href, target: '_blank', rel: 'noopener', onclick: () => close() }, words);
    }
    return h('button', {
      type: 'button', role: 'menuitem', class: `card-menu-item${a.danger ? ' is-danger' : ''}`,
      onclick: async (e) => {
        const row = e.currentTarget;
        if (menuActing.has(s.id)) {
          close();
          notify(`Still busy with ${menuActing.get(s.id)} for this session: wait for it to finish`);
          return;
        }
        if (a.working) hold();
        else close();
        menuActing.set(s.id, a.label);
        try {
          await a.run(row);
        } finally {
          menuActing.delete(s.id);
          if (a.working) done();
        }
      },
    }, words);
  }

  function actionButton(s, { action, label, ariaLabel = null, title, size, onDone, onChange = null, cls = 'btn-plain' }) {
    const button = h('button', {
      type: 'button',
      class: `btn ${cls}${size}`,
      title,
      'aria-label': ariaLabel,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        runAppAction(s, action, { control: button, onChange, onDone });
      },
    }, label);
    return button;
  }

  /** @returns {{name: string, label: string}[]|null}  the apps Start app picks from, when the project has more than one */
  function appChoices(s) {
    return Array.isArray(s.apps) && s.apps.length > 1 ? s.apps : null;
  }

  /** @returns {string|null}  the label of the app that runs, or would run, when there are several */
  function runningAppLabel(s) {
    return appChoices(s)?.find((a) => a.name === s.appName)?.label ?? null;
  }

  // What each app's line in the menu says it will do: one runs at a time.
  function appChoiceNote(s, app) {
    const up = s.app === 'running' || s.app === 'api-down' || s.app === 'frontend-down';
    if (app.name === s.appName) return up ? 'Running now: starts it again' : 'Start it in this session';
    return up ? `Stops ${runningAppLabel(s) ?? 'the running app'} first, then starts this one` : 'Start it in this session';
  }

  /** The apps as menu items: each starts that app, after the one running stops. Its row says Starting… until the console answers. */
  function appChoiceItems(s, onDone, onChange = null) {
    return (appChoices(s) ?? []).map((app) => ({
      group: 'Start app', label: app.label, note: appChoiceNote(s, app), working: true,
      run: (row) => runAppAction(s, 'start', { app: app.name, label: app.label, control: row, onChange, onDone }),
    }));
  }

  // Start app with several apps: a button that opens the page's one menu (session.js's Woodshed.openMenu) with each app's
  // label. A page without that menu starts the default, as one app would.
  function appPickButton(s, { label, ariaLabel = null, title, size, onDone, onChange = null }) {
    const openMenu = window.Woodshed?.openMenu;
    if (!openMenu) return actionButton(s, { action: 'start', label: label.replace(/ ▾$/, ''), ariaLabel, title, size, onDone, onChange });
    const key = `${s.id}:apps`;
    return h('button', {
      type: 'button', class: `btn btn-plain btn-app-pick${size}`, title, 'aria-label': ariaLabel, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-menu-for': key,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu(e.currentTarget, s, { items: appChoiceItems(s, onDone, onChange) });
      },
    }, label);
  }

  function setupAppToast(sent, s) {
    const agent = agentOf(s);
    if (sent === 'queued') return `${agent} will be asked to set up the app when its turn ends`;
    if (sent === 'in-box') return `The ask went into ${agent}'s box but was not sent: a prompt came up. Answer it, then send it from the TUI tab`;
    if (sent === 'unknown') return `No answer from the session: ${agent} may have been asked. Check its screen before asking again`;
    return `Asked ${agent} to set up the app`;
  }

  // Set up app says what it does before it asks the agent: the button's name alone did not, and a phone shows no title.
  function setupAppDialog(s, onDone = () => {}) {
    const agent = agentOf(s);
    const go = h('button', { type: 'button', class: 'btn btn-open' }, 'Set up app');
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'setup-app-title' },
      h('h2', { id: 'setup-app-title' }, 'Set up this repo\'s app?'),
      h('p', null, 'Woodshed does not know how to start this repo\'s app yet, so there is nothing for Start app to run or Open app to open.'),
      h('p', null, `${agent[0].toUpperCase()}${agent.slice(1)} works out how the app runs, writes it to `, h('code', null, '.woodshed/project.yaml'),
        ' on this branch and starts it. Open app then opens it here, and once the file is merged every session gets Start app.'),
      error,
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel'),
        go));
    go.addEventListener('click', async () => {
      go.disabled = true;
      error.hidden = true;
      try {
        const { sent } = await appAction(s, 'setup');
        dialog.close();
        notify(setupAppToast(sent, s));
        onDone();
      } catch (err) {
        // Closed with Esc or Cancel while the call was out: the dialog is gone, so the failure is a toast.
        if (!dialog.open) {
          notify(`Could not set up the app: ${err.message}`, { ms: 6000 });
          return;
        }
        error.replaceChildren(`Could not set up the app: ${err.message}`);
        error.hidden = false;
        go.disabled = false;
      }
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    go.focus();
  }

  /**
   * The app's controls, after the shed's app line: Open app while it runs, Start app otherwise, and Stop app
   * whenever any of it is up or starting. Only a running session has an app. On the rail, the half that is down
   * is in the tooltip and the dot rather than a word, which the card's status line has no room for.
   * @param {object} s  the session
   * @param {{appDomain: string|null, onDone: () => void, onChange?: () => void, small?: boolean}} opts  `onChange` redraws
   *   the page the moment Start app or Stop app is pressed, before the console answers
   * @returns {HTMLElement|null}
   */
  function appButton(s, { appDomain, onDone, onChange = null, small = false }) {
    if (!appDomain || s.status !== 'running') return null;
    const size = small ? ' btn-sm' : '';
    const stop = actionButton(s, {
      action: 'stop', label: small ? '■' : 'Stop app', ariaLabel: small ? 'Stop app' : null, size, onDone, onChange, cls: 'btn-plain btn-app-stop',
      title: `Stop the app's backend and frontend.${serversTitle(s)}`,
    });
    const group = (...children) => h('span', { class: 'app-ctl' }, ...children);
    // With several apps, the one that runs is named on the button that picks another.
    const running = runningAppLabel(s);
    const switcher = () => running && window.Woodshed?.openMenu && appPickButton(s, {
      label: `${running} ▾`, ariaLabel: `${running} runs: start another app`, size, onDone, onChange,
      title: `${running} is the app running. Pick another to start: ${running} stops first.`,
    });
    if (s.app === 'running' || s.app === 'api-down') {
      const down = s.app === 'api-down';
      const open = h('a', {
        class: `btn btn-open${size}`, href: appUrl(s, appDomain), target: '_blank', rel: 'noopener',
        title: down ? `The page loads, but its API is down, so every call under it fails.${serversTitle(s)}` : `${running ? `${running}: ` : ''}${appUrl(s, appDomain)}`,
      }, h('span', { class: `dot app-dot${down ? ' is-bad' : ''}`, 'aria-hidden': 'true' }), small ? 'App ↗' : 'Open app ↗');
      return group(open, down && !small ? h('span', { class: 'app-tag' }, 'API down') : null, switcher(), stop);
    }
    if (s.app === 'starting' || s.app === 'stopping') {
      const starting = s.app === 'starting';
      const busy = h('button', {
        type: 'button', class: `btn btn-plain${size}`, disabled: true,
        title: starting ? `Starting ${running ?? 'the app'}'s backend and frontend; usually one to three minutes` : 'Stopping the backend and the frontend',
      }, h('span', { class: 'spin', 'aria-hidden': 'true' }), starting ? (small ? 'Starting' : `Starting ${running ?? 'app'}…`) : (small ? 'Stopping' : 'Stopping app…'));
      return group(busy, starting ? stop : null);
    }
    // The project file has no app: Start app would have nothing to run, so this asks claude to write one.
    if (s.app === 'none') {
      if (s.kind === 'ask') return null;
      const setup = h('button', {
        type: 'button', class: `btn btn-plain${size}`,
        title: `Woodshed does not know how to start this repo's app yet. Asks ${agentOf(s)} to work it out, save it and start it.`,
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          setupAppDialog(s, onDone);
        },
      }, 'Set up app');
      const ctl = group(setup);
      ctl.dataset.idle = 'true';
      return ctl;
    }
    const halfUp = s.app === 'frontend-down';
    const again = s.app === 'failed';
    const startLabel = halfUp || again ? (small ? 'Start again' : 'Start app again') : 'Start app';
    const startTitle = halfUp ? `The backend is up and the frontend is not: Start app starts the frontend.${serversTitle(s)}`
      : again ? 'The last start failed: /tmp/woodshed-app.log in the terminal says why' : 'Start the app in this session';
    const start = appChoices(s)
      ? appPickButton(s, { label: `${startLabel} ▾`, size, onDone, onChange, title: `Pick which app to start: ${appChoices(s).map((a) => a.label).join(', ')}.${halfUp || again ? ` ${startTitle}` : ''}` })
      : actionButton(s, { action: 'start', size, onDone, onChange, label: startLabel, title: startTitle });
    const ctl = group(start, halfUp && !small ? h('span', { class: 'app-tag' }, 'frontend down') : null, halfUp ? stop : null);
    // Nothing of the app up: the phone's rail hides it, as the shed's does, since starting one is a desk job.
    if (!halfUp) ctl.dataset.idle = 'true';
    return ctl;
  }

  // The shed's PR mark: state, number, and one glyph for what most needs looking at (fail, changes, pending, pass). A
  // pull request in the merge queue says so in words instead of a glyph.
  const PR_STATE_WORD = { open: 'Open', draft: 'Draft', queued: 'In the merge queue', merged: 'Merged', closed: 'Closed without merging' };
  const REVIEW_WORD = { approved: 'approved', changes: 'changes requested', pending: 'awaiting review' };

  function checksWord(checks) {
    if (!checks) return null;
    if (checks.fail) return `${checks.fail} of ${checks.total} checks failing`;
    if (checks.pending) return `${checks.pending} of ${checks.total} checks still running`;
    return `all ${checks.total} checks passing`;
  }

  // Woodshed's own review and QA of a pull request, at work on it now (sessions.mjs woodshedRunsOn): the chip's word,
  // and what its tooltip and the hover card say.
  const RUNS_WORD = { review: 'review', qa: 'QA' };

  /** @returns {{word: string, tip: string}|null}  `review`, `QA` or `review, QA`, and the sentence for it */
  function runsWord(runs) {
    const words = (runs ?? []).map((kind) => RUNS_WORD[kind]).filter(Boolean);
    return words.length ? { word: words.join(', '), tip: `Woodshed ${words.join(' and ')} running` } : null;
  }

  /** `running`: Woodshed's review or QA is at work on it, so passing checks are not the last word yet. */
  function prMarkLevel(pr, running = false) {
    if (pr.checks?.fail) return 'fail';
    if (pr.review === 'changes') return 'changes';
    if (pr.checks?.pending || running) return 'pending';
    if (pr.checks || pr.review === 'approved') return 'pass';
    return null;
  }

  /**
   * @param {object} s  the session, with `pr` from the console (prChips.mjs) or only its prUrl
   * @returns {HTMLElement|null}
   */
  // `bare`: the number alone, as the rail's one-line rows have room for.
  function prChip(s, { asLink = false, bare = false } = {}) {
    const number = prNumber(s.prUrl, s.repo);
    if (!number) return null;
    // Another repo's names its repo, which is label enough: `woodshed-cloud #151`.
    const label = number.startsWith('#') && !bare ? `PR ${number}` : number;
    const pr = s.pr;
    const running = runsWord(s.runs);
    const link = { href: asLink ? s.prUrl : null, target: asLink ? '_blank' : null, rel: asLink ? 'noopener' : null };
    const runningParts = (ring) => running && [h('span', { class: 'prchip-word' }, running.word), ring && h('span', { class: 'prchip-mark is-pending', 'aria-hidden': 'true' })];
    // One the console has not read yet (GitHub failed, or it is not this console's repo) has no state class, so it is
    // grey rather than an open pull request's green: it may be a draft. It still says Woodshed is at work on it.
    if (!pr) {
      const tip = [`${number} · state not read from GitHub yet`, running?.tip, s.branch].filter(Boolean).join('\n');
      return h(asLink ? 'a' : 'span', { class: 'prchip', title: tip, ...link }, label, runningParts(true));
    }
    const queued = pr.state === 'queued';
    const level = queued ? null : prMarkLevel(pr, Boolean(running));
    const glyph = { fail: '✗', changes: '✗', pending: '', pass: '✓' }[level];
    const stateWord = queued && pr.queuePosition ? `${PR_STATE_WORD.queued}, position ${pr.queuePosition}` : PR_STATE_WORD[pr.state];
    const tip = [`${number} ${pr.title}`, [stateWord, checksWord(pr.checks), REVIEW_WORD[pr.review], running?.tip].filter(Boolean).join(' · '), s.branch].filter(Boolean).join('\n');
    // A failing check or changes requested keeps its ✗, which needs the look first: the word still says who is at work.
    return h(asLink ? 'a' : 'span', { class: `prchip is-${pr.state}`, title: tip, ...link },
      label, queued && h('span', { class: 'prchip-word' }, 'queued'), runningParts(false),
      level && h('span', { class: `prchip-mark is-${level}`, 'aria-hidden': 'true' }, glyph));
  }

  /** Whether the session has a pull request to show: its own repo's, or only one claude opened on another. */
  function hasPrs(s) {
    return shownPrs(s).length > 0;
  }

  /**
   * The pull requests a session's card shows, oldest first: each one, but a merged or closed one only while no newer
   * one came after it. The newest always shows, so a session whose last pull request merged keeps its chip. One the
   * console will read and has not yet (`reading`, as just after it starts) waits for it, so a merged one never shows as
   * open and then goes; unless Woodshed's review or QA is at work on it, which its chip says. A console from before the
   * list sends only `prUrl` and `pr`.
   * @returns {{url: string, pr: object|null}[]}
   */
  function shownPrs(s) {
    const all = s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, pr: s.pr ?? null }] : [];
    return all.filter(({ pr, reading, runs }, i) => (i === all.length - 1 || !(pr?.state === 'merged' || pr?.state === 'closed'))
      && !(reading && !pr && !runsWord(runs)));
  }

  /**
   * A chip for each pull request shownPrs gives, the newest `max` of them; the older ones fold into a `+N` chip whose
   * tooltip names each with its state. Details on a stopped session lists them all.
   * @returns {HTMLElement[]}
   */
  function prChips(s, { max = 2, ...opts } = {}) {
    const shown = shownPrs(s);
    const folded = shown.slice(0, Math.max(0, shown.length - max));
    const chips = shown.slice(folded.length).map(({ url, pr, runs }) => prChip({ prUrl: url, pr, runs, branch: s.branch, repo: s.repo }, opts));
    if (!folded.length) return chips;
    const tip = folded.map(({ url, pr }) => [prNumber(url, s.repo), pr?.title, pr && PR_STATE_WORD[pr.state]].filter(Boolean).join(' · ')).join('\n');
    return [h('span', {
      class: 'prchip is-more', title: `${folded.length} more pull request${folded.length === 1 ? '' : 's'}:\n${tip}`,
      'aria-label': `${folded.length} more pull request${folded.length === 1 ? '' : 's'}: ${folded.map(({ url }) => prNumber(url, s.repo)).join(', ')}`,
    }, `+${folded.length}`), ...chips];
  }

  /**
   * Every pull request the session opened, a merged or closed one its chips no longer show too, oldest first: a link
   * each, with its state and title, one to a line.
   */
  function prLines(s) {
    const all = s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, pr: s.pr ?? null }] : [];
    return all.map(({ url, pr }, i) => [i ? h('br') : null,
      h('a', { href: url, target: '_blank', rel: 'noopener' }, prNumber(url, s.repo)),
      pr && ` · ${PR_STATE_WORD[pr.state]}${pr.title ? ` · ${pr.title}` : ''}`]);
  }

  /**
   * What the rail's hover card says about a session (session.js railPeek), as words for the page to draw: the status
   * word with what comes next on its own (when it pauses or stops, or since when it is stopped), the agent's last line,
   * then a row each for its pull requests and their checks, branch, agent, last activity and who has it. Nothing here
   * is new: it is what the card, its chips' tooltips and Details already say, in one place the pointer reaches.
   * @param {object} s  the session, as /api/sessions gives it
   * @param {object} data  the page's data: the console's idle numbers and the viewer's login
   * @param {{project?: string|null, nowMs?: number}} [opts]  the project's name when the rail shows more than one
   * @returns {{title: string, key: string, word: string, next: string|null, last: {who: string|null, text: string, error: boolean}|null,
   *   prs: {number: string, title: string|null, state: string|null, checks: string|null, level: string|null, review: string|null}[],
   *   rows: [string, string][]}}
   */
  /**
   * The sessions of the same person's that started this one, and that this one started (console/sessionStarts.mjs),
   * as the hover card and Details name them. One no longer on the list is named so, never left out.
   * @returns {[string, {id: string|null, title: string}[]][]}  'Started from' and 'Started here', each when it has any
   */
  function startedLinks(s, sessions) {
    const out = [];
    if (s.startedFrom) {
      const from = sessions.find((x) => x.id === s.startedFrom);
      out.push(['Started from', [from ? { id: from.id, title: from.title } : { id: null, title: 'a session no longer on the list' }]]);
    }
    // Make shared (fleet.mjs makeShared): the private session and the shared one it goes on as. Only its owner sees the
    // private one: everyone else reads whose it was.
    if (s.sharedFrom) {
      const from = sessions.find((x) => x.id === s.sharedFrom);
      out.push(['Made shared from', [from ? { id: from.id, title: `${from.title} (private)` } : { id: null, title: `a private session of ${personText(s.startedBy)}` }]]);
    }
    if (s.sharedAs) {
      const to = sessions.find((x) => x.id === s.sharedAs);
      out.push(['Made shared as', [to ? { id: to.id, title: to.title } : { id: null, title: 'a shared session no longer on the list' }]]);
    }
    const here = sessions.filter((x) => x.startedFrom === s.id).map((x) => ({ id: x.id, title: x.title }));
    if (here.length) out.push(['Started here', here]);
    return out;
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
   * The messages between this session and others of its person's (fleet.mjs noteMessage), newest first, for Details.
   * @returns {{at: string, dir: 'in'|'out', other: {id: string|null, title: string}, question: boolean, unconfirmed: boolean, text: string}[]}
   */
  function messageLines(s, sessions, { max = 5 } = {}) {
    return (s.messages ?? []).slice(0, max).map((m) => {
      const other = sessions.find((x) => x.id === m.with);
      return { at: m.at, dir: m.dir, question: Boolean(m.question), unconfirmed: Boolean(m.unconfirmed), text: m.text ?? '',
        other: other ? { id: other.id, title: other.title } : { id: null, title: 'a session no longer on the list' } };
    });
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

  function peekView(s, data, { project = null, nowMs = Date.now() } = {}) {
    const st = displayStatus(s);
    const live = isLive(s);
    const at = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let next = null;
    if (s.status === 'running') {
      const end = pauseLeft(s, data);
      if (end) next = end.left > 0 ? `${end.why === 'lifetime' ? 'stops' : 'pauses'} at ${at(nowMs + end.left)}, in ${span(end.left)}` : `${end.why === 'lifetime' ? 'stops' : 'pauses'} any moment`;
      else if (BUSY_STATES.has(s.state) && s.kind !== 'ask') next = 'never pauses while it works';
    } else if (s.status === 'starting' && s.startedAt) {
      next = startProgress(s).current?.short ?? null;
    } else if (isResumable(s)) {
      next = [keptLine(s), st.key !== 'merged' && deletedIn(s)].filter(Boolean).join(' · ');
    } else if (isPrivate(s) && !live) {
      next = privateStopLine(s, data.login) || null;
    } else if (!live && s.stoppedAt) {
      next = ago(s.stoppedAt);
    }
    const line = lastLine(s);
    const MAX = 280;
    const last = line && {
      who: line.who === 'assistant' ? agentTitle(s) : line.who === 'user' ? 'Asked' : null,
      text: line.text.length > MAX ? `${line.text.slice(0, MAX - 1).trimEnd()}…` : line.text,
      error: Boolean(line.error),
    };
    // Every pull request it opened, a merged or closed one the chips no longer show too, as Details lists them.
    const allPrs = s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, pr: s.pr ?? null }] : [];
    const prs = allPrs.map(({ url, pr, runs }) => ({
      number: prNumber(url, s.repo), title: pr?.title ?? null,
      state: pr ? (pr.state === 'queued' && pr.queuePosition ? `${PR_STATE_WORD.queued}, position ${pr.queuePosition}` : PR_STATE_WORD[pr.state]) : null,
      checks: pr ? checksWord(pr.checks) : null,
      level: pr?.checks ? (pr.checks.fail ? 'fail' : pr.checks.pending ? 'pending' : 'pass') : null,
      review: pr ? REVIEW_WORD[pr.review] ?? null : null,
      // Woodshed's review or QA at work on it now, said whether or not the console has read the pull request.
      running: runsWord(runs)?.tip ?? null,
    }));
    const model = [s.options?.model, s.options?.effort && `${s.options.effort} effort`].filter(Boolean).join(', ');
    const activity = !live ? null
      : s.status === 'running' && s.state === 'working' ? 'Working now'
        : s.lastActiveAt ? ago(s.lastActiveAt) : null;
    const startedBy = isPrivate(s) || s.kind === 'ask' ? null : personText(s.startedBy);
    const rows = [
      ['Project', project],
      // A session started on an issue, or on a pull request it did not open, says which.
      ['Works on', s.number && !(s.kind === 'pr' && prs.some((p) => p.number === `#${s.number}`)) ? ref(s) : null],
      ['Branch', s.branch],
      ['Agent', `${agentTitle(s)}${model ? ` · ${model}` : ''}`],
      // A shared session on its starter's own Claude plan says whose, as the card's `◆ own plan` does: a row has no room.
      ['Runs on', !isPrivate(s) && s.plan ? `${personText(s.plan)}'s own Claude plan` : null],
      ['Last activity', activity],
      ['Started', s.startedAt ? [startedBy, ago(s.startedAt)].filter(Boolean).join(', ') : null],
      ['Assigned to', !isPrivate(s) && s.kind !== 'ask' && !['review', 'qa', 'workflow'].includes(s.trigger) ? (s.assignee ? personText(s.assignee) : 'Nobody') : null],
      ['Production data', s.taintedAt ? `Since ${ago(s.taintedAt)}` : null],
      ...startedLinks(s, data.sessions ?? []).map(([term, list]) => [term, list.map((x) => x.title).join(', ')]),
    ].filter(([, value]) => value);
    return { title: s.title, key: st.key, word: capitalised(st.word), next, last, prs, rows };
  }

  // What the container uses, against what it may: amber past 70% of its memory or 150% CPU, red past 90% or 190%.
  function fmtBytes(bytes) {
    if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
    if (bytes < 10 * 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }

  /** @returns {{text: string, level: ''|'warn'|'hot', tip: string}|null} */
  function usageOf(s) {
    const u = s.status === 'running' ? s.usage : null;
    if (!u || (u.cpuPercent === null && u.memoryBytes === null)) return null;
    const cores = u.cores || 2;
    const memShare = u.memoryBytes !== null && u.memoryLimitBytes ? u.memoryBytes / u.memoryLimitBytes : 0;
    const cpuShare = u.cpuPercent !== null ? u.cpuPercent / 100 / cores : 0;
    const memLevel = memShare >= 0.9 ? 'hot' : memShare >= 0.7 ? 'warn' : '';
    const cpuLevel = cpuShare >= 0.95 ? 'hot' : cpuShare >= 0.75 ? 'warn' : '';
    const level = memLevel === 'hot' || cpuLevel === 'hot' ? 'hot' : memLevel || cpuLevel;
    const cpu = u.cpuPercent === null ? '—' : `${Math.round(u.cpuPercent)}%${cpuLevel ? ' cpu' : ''}`;
    const mem = u.memoryBytes === null ? '—' : fmtBytes(u.memoryBytes);
    const tip = `The session's container: ${cpu} CPU (100% is one of its ${cores} cores busy), ${mem}${u.memoryLimitBytes ? ` of ${fmtBytes(u.memoryLimitBytes)}` : ''} memory, page cache left out.`;
    // What is over the line comes first.
    const parts = memLevel && !cpuLevel ? [mem, cpu] : [cpu, mem];
    const text = `${level ? '⚠ ' : ''}${parts.join(' · ')}`;
    // The pane bar's meter says the CPU alone while all is well, and the whole line once something runs high.
    const short = level ? text : u.cpuPercent !== null ? `CPU ${cpu}` : `Mem ${mem}`;
    return { text, short, level, tip };
  }

  // The badge opens the machine's dialog. The page draws the badge again on each refresh, which refreshes an open dialog.
  function usageBadge(s) {
    if (machineOpen?.id === s.id) machineOpen.draw(s);
    const u = usageOf(s);
    return u && h('button', {
      type: 'button', class: `usage${u.level ? ` is-${u.level}` : ''}`, title: `${u.tip}\nClick for more about the machine`,
      'aria-haspopup': 'dialog', onclick: () => openMachine(s),
    }, u.text);
  }

  // A share of what the session may use, with the badge's lines: amber past `warn`, red past `hot`.
  function machineMeter({ label, value, share, warn, hot, sub, missing }) {
    const known = share !== null && Number.isFinite(share);
    const level = !known ? '' : share >= hot ? 'hot' : share >= warn ? 'warn' : '';
    const pct = known ? Math.min(100, Math.max(0, share * 100)) : 0;
    return h('div', { class: `plan-meter machine-meter${level ? ` is-${level}` : ''}` },
      h('div', { class: 'plan-row' }, h('span', null, label), h('b', null, value ?? '—')),
      h('div', { class: 'plan-bar', role: 'img', 'aria-label': known ? `${label}: ${Math.round(pct)}% of what it may use${level === 'hot' ? ', nearly all of it' : level ? ', running high' : ''}` : `${label}: ${missing}` },
        h('i', { style: `width:${pct.toFixed(1)}%` })),
      h('div', { class: 'plan-sub' }, known ? sub : missing));
  }

  /** What the machine dialog shows for a session: its CPU, memory and disk against their limits, and since when. */
  function machineDetails(s) {
    const u = s.status === 'running' ? s.usage : null;
    if (!u) return [h('p', { class: 'sub' }, 'The session is not running, so its machine reports nothing.')];
    const cores = u.cores || 2;
    const fmt = (b) => (b === null || b === undefined ? null : fmtBytes(b));
    const share = (a, b) => (a !== null && a !== undefined && b ? a / b : null);
    const disk = u.diskTotalBytes ? u.diskTotalBytes - (u.diskUsedBytes ?? 0) : null;
    return [
      machineMeter({
        label: 'CPU', value: u.cpuPercent === null ? null : `${Math.round(u.cpuPercent)}%`, share: share(u.cpuPercent, cores * 100), warn: 0.75, hot: 0.95,
        sub: `of ${cores} core${cores === 1 ? '' : 's'} · 100% is one core busy`, missing: 'Read again in a moment: it takes two readings 2 s apart',
      }),
      machineMeter({
        label: 'Memory', value: u.memoryBytes === null ? null : `${fmt(u.memoryBytes)}${u.memoryLimitBytes ? ` of ${fmt(u.memoryLimitBytes)}` : ''}`,
        share: share(u.memoryBytes, u.memoryLimitBytes), warn: 0.7, hot: 0.9,
        sub: `${u.memoryPeakBytes ? `Peak ${fmt(u.memoryPeakBytes)} since it started, file cache counted · ` : ''}page cache left out`,
        missing: u.memoryBytes === null ? 'Not reported' : 'No memory limit reported',
      }),
      machineMeter({
        label: 'Disk', value: u.diskTotalBytes ? `${fmt(u.diskUsedBytes)} of ${fmt(u.diskTotalBytes)}` : null,
        share: share(u.diskUsedBytes, u.diskTotalBytes), warn: 0.8, hot: 0.95,
        sub: `The checkout's disk · ${fmt(disk)} free`, missing: 'Not reported: the session started from an image before it was',
      }),
      h('dl', { class: 'machine-facts' },
        s.startedAt && [h('dt', null, 'Running for'), h('dd', null, span(Date.now() - Date.parse(s.startedAt)))],
        s.checkedAt && [h('dt', null, 'Read'), h('dd', null, ago(s.checkedAt))]),
      h('p', { class: 'plan-foot machine-foot' },
        'Read from the session\'s container, its cgroup. A bar turns amber when it runs high and red when it is nearly full: ',
        'past its memory, the container is stopped; with no disk left, git and installs fail.'),
    ];
  }

  let machineOpen = null;
  function openMachine(s) {
    const body = h('div', { class: 'machine-body' });
    const draw = (next) => body.replaceChildren(...machineDetails(next));
    const dialog = h('dialog', { class: 'confirm machine', 'aria-labelledby': 'machine-title' },
      h('h2', { id: 'machine-title' }, 'The session\'s machine'),
      h('p', { class: 'sub machine-of' }, s.title),
      body,
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Close')));
    draw(s);
    // A click on the backdrop lands on the dialog itself.
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => {
      if (machineOpen?.dialog === dialog) machineOpen = null;
      dialog.remove();
    });
    machineOpen?.dialog.close();
    machineOpen = { id: s.id, dialog, draw };
    document.body.append(dialog);
    dialog.showModal();
  }

  // Each agent's plan is shared by the owner's private sessions on that agent. Keep readings and counts separate;
  // an untagged reading is from Claude. Either window can be missing.
  const PLAN_WINDOWS = [
    { key: 'fiveHour', short: '5h', label: 'Five-hour session', ms: 5 * 3600_000 },
    { key: 'sevenDay', short: 'wk', label: 'Week, all models', ms: 7 * 86400_000 },
  ];
  const PLAN_STALE_MS = 30 * 60_000;

  function planLevel(used) {
    if (used === null) return '';
    return used >= 100 ? 'out' : used >= 90 ? 'hot' : used >= 70 ? 'warn' : '';
  }

  /**
   * @returns {{asOf: string|null, stale: boolean, running: number,
   *            windows: {key: string, short: string, label: string, usedPercent: number|null, resetsAt: string|null, rolled: boolean, pace: number|null, level: string}[]}|null}
   *   `pace` is how much of the window has gone by, from 0 to 1; a window whose reset has passed reads 0% however old the reading.
   *   `rolled` is that case: a reset the reading named is already past. A window that named no end is not rolled.
   */
  function planUsageOf(s, sessions) {
    if (!isPrivate(s)) return null;
    const agent = agentOf(s);
    const agentSessions = sessions.filter((o) => o.owner === s.owner && agentOf(o) === agent);
    const newest = agentSessions.filter((o) => o.planUsage && (o.planUsage.agent ?? 'claude') === agent).map((o) => o.planUsage)
      .sort((a, b) => (b.asOf ?? '').localeCompare(a.asOf ?? ''))[0];
    if (!newest) return null;
    const now = Date.now();
    const windows = PLAN_WINDOWS.flatMap(({ key, short, label, ms }) => {
      const w = newest[key];
      const reset = w?.resetsAt ? Date.parse(w.resetsAt) : null;
      const rolled = reset !== null && reset <= now;
      const usedPercent = !w ? null : rolled ? 0 : w.usedPercent;
      // Grok Build reports one allowance. A window it did not report is not a limit it has.
      if (agent === 'grok' && usedPercent === null) return [];
      const reportedSpan = typeof w?.spanMs === 'number' && Number.isFinite(w.spanMs) && w.spanMs > 0 ? w.spanMs : null;
      // Grok's tick is the period it named. A seven-day fallback marks a month with no start as empty, then nearly over in its last week.
      const span = reportedSpan ?? ms;
      const pace = reset !== null && !rolled && (agent !== 'grok' || reportedSpan !== null)
        ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : null;
      return [{
        key,
        short: w?.short || short,
        label: w?.label || (agent !== 'claude' && key === 'sevenDay' ? 'Week' : label),
        usedPercent,
        resetsAt: rolled ? null : w?.resetsAt ?? null,
        rolled,
        pace,
        level: planLevel(usedPercent),
      }];
    });
    return {
      agent,
      asOf: newest.asOf,
      stale: Boolean(newest.asOf) && now - Date.parse(newest.asOf) > PLAN_STALE_MS,
      running: agentSessions.filter((o) => o.status === 'running').length,
      windows,
    };
  }

  /** @returns {string}  `3:40 PM` today, `Sat 9:00 AM` later */
  function resetText(iso) {
    const at = new Date(iso);
    const today = at.toDateString() === new Date().toDateString();
    return at.toLocaleString(undefined, today ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }

  // What the pane bar's meter opens: each window with when it resets, how old the reading is, and that it is shared.
  function planUsageDetails(u) {
    const meter = (w) => {
      const caption = w.usedPercent === null ? `${window.WoodshedAgents.agent(u.agent).product} has not reported it yet`
        : w.resetsAt ? `Resets ${resetText(w.resetsAt)} · in ${span(Date.parse(w.resetsAt) - Date.now())}`
        : w.rolled ? 'Reset since the reading' : null;
      return h('div', { class: `plan-meter${w.level ? ` is-${w.level === 'out' ? 'hot' : w.level}` : ''}` },
        h('div', { class: 'plan-row' }, h('span', null, w.label), h('b', null, w.usedPercent === null ? '—' : `${Math.round(w.usedPercent)}%`)),
        h('div', { class: 'plan-bar', role: 'img', 'aria-label': w.usedPercent === null ? `${w.label}: not reported` : `${w.label}: ${Math.round(w.usedPercent)}% used` },
          h('i', { style: `width:${w.usedPercent ?? 0}%` }),
          w.pace !== null && h('span', { class: 'plan-pace', style: `left:${(w.pace * 100).toFixed(1)}%`, title: 'How much of the window has gone by' })),
        caption && h('div', { class: 'plan-sub' }, caption));
    };
    const others = u.running - 1;
    const a = window.WoodshedAgents.agent(u.agent);
    const name = a.name;
    const tickNote = u.windows.some((w) => w.pace !== null) ? 'The tick marks how much of each window has gone by. ' : '';
    return h('div', { class: 'plan-detail' },
      h('div', { class: 'card-menu-group' }, `Your ${name} plan`),
      ...u.windows.map(meter),
      h('p', { class: 'plan-foot' },
        `${a.id === 'claude' ? 'Read from Claude Code after its last answer' : `Last reported by ${a.product}`}${u.asOf ? `, ${ago(u.asOf)}` : ''}. `,
        others > 0 ? `Shared with your ${others} other running private ${name} session${others === 1 ? '' : 's'}. ` : '',
        tickNote,
        a.usageUrl && h('a', { href: a.usageUrl, target: '_blank', rel: 'noopener' }, a.id === 'claude' ? 'claude.ai usage ↗' : `${name} usage ↗`)));
  }

  // Under the avatar, as most apps keep them, and on the settings pages' list: your own settings, and the console's own,
  // which only an admin sees (the console refuses their calls to anyone else).
  const MY_LINKS = [{ href: '/settings', label: 'My settings' }];
  // My settings' groups (mySettings.js), which open under it in the settings list while it is the page shown.
  const MY_GROUPS = [['set-signins', 'Sign-ins'], ['set-sessions', 'Sessions'], ['set-orchestrator', 'Home orchestrator'], ['set-kept', 'Kept for you'], ['repo-settings', 'Repos and files'], ['my-display', 'Display']];
  // Settings comes first and holds the console's own tabs (settingsTabs), so it stays current on each of them. Webhook
  // events is a log, reached from Secrets & webhooks, not an entry: Settings stays current on it too.
  const CONSOLE_LINKS = [
    { href: '/console-settings', label: 'Settings', also: ['/secrets', '/events'] },
  ];
  // How the team uses Woodshed (analytics.js), an admin's page of its own after Settings.
  const ANALYTICS_LINK = { href: '/analytics', label: 'Analytics' };
  const isCurrent = (link, current) => link.href === current || Boolean(link.also?.includes(current));
  // The tabs under Settings' title: the page's own cards, and the secrets. Links, as the rail's Mine | Everyone are.
  const SETTINGS_TABS = [
    { href: '/console-settings', label: 'General' },
    { href: '/secrets', label: 'Secrets & webhooks' },
  ];
  // People is one of Settings' own tabs, on a console of its own and behind a hosting proxy alike, whenever the console
  // has a list of who is in (server.mjs, `people` in /api/me): behind a proxy only when the program hands over its own.
  const PEOPLE_TAB = { href: '/people', label: 'People' };
  const peopleTab = (me) => Boolean(me?.people);
  const ownTabs = (me) => (peopleTab(me) ? [...SETTINGS_TABS, PEOPLE_TAB] : SETTINGS_TABS);
  // Then the tabs of a program embedding the console (server.mjs, settingsTabsOf), its own pages: those are for whoever
  // it gives them to, so someone who is not an admin sees them alone. Until /api/me answers, the console's own.
  function tabsOf(me) {
    const host = me?.settingsTabs ?? [];
    return [...(!me || me.admin || !host.length ? ownTabs(me) : []), ...host];
  }
  // The row on the page shown, filled again once /api/me answers, so a host's tabs join it without the page redrawing.
  let tabRow = null;
  function fillTabs(row, current) {
    row.replaceChildren(...tabsOf(meNow).map((tab) =>
      h('a', { class: 'rail-seg-link', href: tab.href, 'aria-current': tab.href === current ? 'page' : null }, tab.label)));
  }
  function settingsTabs(current) {
    const row = h('nav', { class: 'rail-seg settings-tabs', 'aria-label': 'Settings' });
    row.current = current;
    fillTabs(row, current);
    tabRow = row;
    return row;
  }
  // Settings' tabs again, as links under its entry in the avatar menu and the side list, so its pages are found without
  // opening Settings first. The one open is the page shown (a repo's own settings are General's); Settings itself is then
  // `true`, the set the page is in, not the page.
  function subItems(me, current, cls, extra = {}) {
    return tabsOf(me).map((tab) => h('a', { class: cls, href: tab.href, ...extra, 'aria-current': tab.href === current ? 'page' : null }, tab.label, tab.href === PEOPLE_TAB.href ? waitingOn(tab, me) : null));
  }
  const settingsMark = (link, current) => (!isCurrent(link, current) ? null : link.label === 'Settings' ? 'true' : 'page');
  // A program embedding the console's own entries (server.mjs, menuOf): the person's pages after My settings (`menuYou`),
  // and its sections after the Console group (`menuSections`), where an entry may have pages of its own under it, as
  // Settings has its tabs. Such an entry is the set the page is in on one of those, and the page on its own otherwise.
  const hostEntries = (me) => [...(me?.menuYou ?? []), ...(me?.menuSections ?? []).flatMap((section) => section.items)];
  const entryOpen = (entry, current) => entry.href === current || Boolean(entry.items?.some((sub) => sub.href === current));
  const entryMark = (entry, current) => (entry.items?.some((sub) => sub.href === current) ? 'true' : entry.href === current ? 'page' : null);
  // People is no entry of its own, only Settings' tab. Settings also stays current on that tab and on a host's, and
  // someone who is not an admin, given tabs, has Settings alone, opening the first.
  function consoleLinks(me) {
    const host = me?.settingsTabs ?? [];
    // `icon` keeps Settings' own in the side list when it opens a host's tab.
    const also = [...CONSOLE_LINKS[0].also, ...(peopleTab(me) && me.admin ? [PEOPLE_TAB.href] : []), ...host.map((tab) => tab.href)];
    const settings = { ...CONSOLE_LINKS[0], icon: CONSOLE_LINKS[0].href, also };
    if (!me?.admin) return host.length ? [{ ...settings, href: host[0].href }] : [];
    return [settings, ANALYTICS_LINK];
  }

  // The workflows that build the images and apply the infrastructure, in the installation's repo, as its project file's
  // workflowLinks (or else its WOODSHED_ACTIONS_WORKFLOWS) names them; each has a Run workflow button.
  function workflowLinks(me) {
    if (!me.repo) return [];
    return (me.workflows ?? []).map(({ label, file }) => ({ href: `https://github.com/${me.repo}/actions/workflows/${encodeURIComponent(file)}`, label: `${label} ↗` }));
  }

  // What waits on an admin, so the menu says so wherever you are: someone asking to join, and newer Woodshed commits
  // than the console runs (woodshedUpdate.mjs).
  function waitingOn(link, me) {
    if (link.href === '/people' && me?.asking > 0) return h('span', { class: 'menu-count', title: `${me.asking} asking to join` }, me.asking);
    // Settings holds People's tab, so its count is both: those asking to join and the Woodshed update.
    const asking = peopleTab(me) && me.asking > 0 ? me.asking : 0;
    const updates = me?.updates > 0 ? me.updates : 0;
    if (link.href === '/console-settings' && asking + updates > 0) {
      const title = [asking && `${asking} asking to join`, updates && `Woodshed has ${updates} newer ${updates === 1 ? 'commit' : 'commits'}`].filter(Boolean).join(', ');
      return h('span', { class: 'menu-count', title }, asking + updates);
    }
    return null;
  }

  function dotTitle(me) {
    return [me.asking > 0 && `${me.asking} asking to join`, me.updates > 0 && 'a Woodshed update'].filter(Boolean).join(', ');
  }

  function initials(login) {
    const shown = names[login] || login;
    const parts = String(shown).split(/[-_.\s]+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : String(shown).slice(0, 2)).toUpperCase();
  }

  // The menu under the avatar: who is signed in, the settings pages, and Sign out. Asked once per page
  // load; the same node goes into every render of the nav, so a refresh never closes it.
  const userSlot = h('div', { class: 'nav-user' });
  function userMenu(me, current) {
    const button = h('button', { type: 'button', class: 'user-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, me.login ? initials(me.login) : '··'),
      (me.asking > 0 || me.updates > 0) && h('span', { class: 'asking-dot', title: dotTitle(me) }),
      h('span', { class: 'user-name' }, me.login ? personText(me.login) : 'Not signed in',
        // Under the name, what a program embedding the console says the person is in (server.mjs, menuOf).
        me.menuSubtitle && h('span', { class: 'user-sub' }, me.menuSubtitle)),
      h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾'));
    const item = (link) => h('a', { class: 'menu-item', role: 'menuitem', href: link.href, 'aria-current': settingsMark(link, current) }, link.label, waitingOn(link, me));
    // In the menu Settings' tabs are always under it: the menu is where people look for a page.
    const consoleItem = (link) => (link.label === 'Settings'
      ? [item(link), h('div', { class: 'menu-subs' }, subItems(me, current, 'menu-item menu-sub', { role: 'menuitem' }))]
      : item(link));
    // The program's entries, each with its own pages under it always, as Settings has its tabs.
    const hostItem = (entry) => h('a', { class: 'menu-item', role: 'menuitem', href: entry.href, 'aria-current': entryMark(entry, current) }, entry.label);
    const hostEntry = (entry) => (entry.items?.length
      ? [hostItem(entry), h('div', { class: 'menu-subs' }, entry.items.map((sub) =>
        h('a', { class: 'menu-item menu-sub', role: 'menuitem', href: sub.href, 'aria-current': sub.href === current ? 'page' : null }, sub.label)))]
      : hostItem(entry));
    const yours = [...(me.login ? MY_LINKS.map(item) : []), ...(me.menuYou ?? []).map(hostItem)];
    const note = me.hosted ? null : !me.login && me.available ? h('a', { class: 'nav-off', href: `/login?next=${encodeURIComponent(location.pathname)}` }, 'Sign in with GitHub to turn sign-in on')
      : !me.login && me.supported ? h('a', { class: 'nav-off', href: '/secrets', title: 'Set github-app-client-secret on the Secrets tab to turn it on' }, 'GitHub sign-in is off')
        : null;
    const menu = h('div', { class: 'user-menu', role: 'menu', hidden: true },
      h('div', { class: 'menu-head' }, h('b', null, me.login ? personText(me.login) : CONSOLE_NAME), names[me.login] && h('span', { class: 'menu-handle' }, `@${me.login}`), note),
      // Your own pages first, under your name: My settings, then the program's (Keyboard shortcuts is not here: `?`, the
      // command palette and the settings list's This browser group open it). Then what the program lets you switch
      // between, the console's own pages, and the program's sections.
      yours.length > 0 && [yours, h('div', { class: 'menu-rule', role: 'separator' })],
      menuGroups(me),
      consoleLinks(me).length > 0 && [h('div', { class: 'menu-label' }, 'Console'), consoleLinks(me).map(consoleItem)],
      (me.menuSections ?? []).map((section) => [h('div', { class: 'menu-label' }, section.label), section.items.map(hostEntry)]),
      workflowLinks(me).length > 0 && [h('div', { class: 'menu-label' }, 'GitHub Actions'), workflowLinks(me).map((link) =>
        h('a', { class: 'menu-item', role: 'menuitem', href: link.href, target: '_blank', rel: 'noopener noreferrer' }, link.label))],
      // Signing out drops what the pages kept in this tab (forgetSignedIn). Behind a hosting proxy, only when the program
      // signs people out (server.mjs, signOut).
      me.login && (!me.hosted || me.signOut) && h('form', {
        method: 'post', action: '/auth/sign-out', class: 'menu-form',
        onsubmit: forgetSignedIn,
      },
        h('button', { type: 'submit', class: 'menu-item', role: 'menuitem' }, 'Sign out')));
    function setOpen(open) {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
    button.addEventListener('click', () => setOpen(menu.hidden));
    document.addEventListener('click', (e) => { if (!menu.hidden && !userSlot.contains(e.target)) setOpen(false); });
    userSlot.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || menu.hidden) return;
      setOpen(false);
      button.focus();
    });
    return [button, menu];
  }

  // What a program embedding the console lets you switch between, after your own pages (server.mjs, menuOf): groups,
  // where a choice is checked when it is the one in use and is otherwise a link to choose it. Labels set them apart from
  // the Console group after them. designSystem/components/MenuGroups.
  function menuGroups(me) {
    if (!Array.isArray(me.menuGroups) || !me.menuGroups.length) return null;
    const note = (item) => item.note && h('span', { class: 'menu-note' }, item.note);
    const choice = (item) => (item.current
      ? h('div', { class: 'menu-item menu-choice', role: 'menuitemradio', 'aria-checked': 'true', 'aria-current': 'true' },
        h('span', { class: 'menu-check', 'aria-hidden': 'true' }, '✓'), h('span', { class: 'menu-choice-name' }, item.label), note(item))
      : h('a', { class: 'menu-item menu-choice', role: 'menuitemradio', 'aria-checked': 'false', href: item.href },
        h('span', { class: 'menu-check', 'aria-hidden': 'true' }), h('span', { class: 'menu-choice-name' }, item.label), note(item)));
    const link = (item) => h('a', { class: 'menu-item', role: 'menuitem', href: item.href }, item.label, note(item));
    return me.menuGroups.map((group) => [
      group.label && h('div', { class: 'menu-label' }, group.label),
      group.items.map((item) => (typeof item.current === 'boolean' ? choice(item) : link(item))),
    ]);
  }

  /** @returns {string}  what Shared says with no session to list, on the rail and on / alike */
  function sharedEmptyText(picked) {
    return picked.length ? 'Nobody you picked has a shared session.'
      : 'No shared sessions yet. Label an issue woodshed, or comment /woodshed on an issue or PR.';
  }

  // The rail's head, on the pages that have one, carries the same menu in place of the nav bar. It is one node, so a
  // page uses this or nav(), never both: nav() would move the menu out of the rail.
  function userMenuSlot() {
    return userSlot;
  }

  let navCurrent = null;
  let meNow = null;
  // The settings list's groups that /api/me decides: You (My settings, then a program's pages for you), Console, once it
  // says you are an admin, and a program's sections. One node each, like userSlot, filled again as the page moves.
  const youSlot = h('div', { class: 'side-you' });
  const consoleSlot = h('div', { class: 'side-console' });
  const sectionsSlot = h('div', { class: 'side-sections' });
  function fillSideSlots() {
    const mine = (link) => h('a', { class: 'side-item', href: link.href, 'aria-current': settingsMark(link, navCurrent) },
      h('span', { class: 'side-ico', 'aria-hidden': 'true' }, SETTINGS_ICONS[link.href]), link.label);
    // A program's entry has no icon of its own: one plain ring for all of them. Its own pages open under it on them.
    const hostItem = (entry) => h('a', { class: 'side-item', href: entry.href, 'aria-current': entryMark(entry, navCurrent) },
      h('span', { class: 'side-ico', 'aria-hidden': 'true' }, '○'), entry.label);
    const hostEntry = (entry) => (entry.items?.length && entryOpen(entry, navCurrent)
      ? [hostItem(entry), h('div', { class: 'side-subs' }, entry.items.map((sub) =>
        h('a', { class: 'side-item side-sub', href: sub.href, 'aria-current': sub.href === navCurrent ? 'page' : null }, sub.label)))]
      : hostItem(entry));
    // A place on the page shown: gone to here, without showing the page again. The address may hold a query by then
    // (?repo=, once a repo's row was opened), which settingsLinkClicked would take for another page and draw it anew,
    // shutting every open row.
    const toGroup = (id) => (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || location.pathname !== '/settings') return;
      e.preventDefault();
      history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
      document.getElementById(id)?.scrollIntoView({ block: 'start' });
    };
    const myGroups = navCurrent === '/settings' ? [h('div', { class: 'side-subs' }, MY_GROUPS.map(([id, label]) => h('a', { class: 'side-item side-sub', href: `/settings#${id}`, onclick: toGroup(id) }, label)))] : [];
    youSlot.replaceChildren(h('div', { class: 'side-group' }, 'You'), ...MY_LINKS.map(mine), ...myGroups, ...(meNow?.menuYou ?? []).map(hostItem));
    sectionsSlot.replaceChildren(...(meNow?.menuSections ?? []).flatMap((section) =>
      [h('div', { class: 'side-group' }, section.label), ...section.items.flatMap(hostEntry)]));
    fillConsoleSlot();
  }
  function fillConsoleSlot() {
    const item = (link) => h('a', { class: 'side-item', href: link.href, 'aria-current': settingsMark(link, navCurrent) },
      h('span', { class: 'side-ico', 'aria-hidden': 'true' }, SETTINGS_ICONS[link.icon ?? link.href]), link.label, waitingOn(link, meNow));
    // On one of Settings' own pages its tabs open under it; on the others it stays one entry.
    const entry = (link) => (link.label === 'Settings' && isCurrent(link, navCurrent)
      ? [item(link), h('div', { class: 'side-subs' }, subItems(meNow, navCurrent, 'side-item side-sub'))]
      : item(link));
    const links = consoleLinks(meNow).flatMap(entry);
    consoleSlot.replaceChildren(...(links.length ? [h('div', { class: 'side-group' }, 'Console'), ...links] : []));
  }
  fetch('/api/me', { cache: 'no-store' }).then((r) => r.json()).then(learnNames).then((me) => {
    meNow = me;
    userSlot.replaceChildren(...userMenu(me, navCurrent));
    fillSideSlots();
    if (tabRow) fillTabs(tabRow, tabRow.current);
    // A page drawn before this answer showed the non-admin version of what isAdmin() decides: it draws again.
    window.dispatchEvent(new Event('woodshed:me'));
  }).catch(() => {});

  /** @returns {boolean}  whether the console's own pages are yours to open, once /api/me has answered (`woodshed:me`) */
  function isAdmin() {
    return Boolean(meNow?.admin);
  }

  // The settings pages' left column, in the rail's place: back to the sessions, the avatar menu, and a list of every
  // settings page, as Linear and GitHub keep theirs. Fixed beside the page, which the CSS moves over to make room. One
  // node, like userSlot: each render of each settings page puts the same list back, so moving between them never redraws it.
  const SETTINGS_ICONS = { '/settings': '◉', '/people': '☺', '/secrets': '◇', '/events': '≋', '/console-settings': '⚙', '/analytics': '◔' };
  let sideNav = null;
  function markCurrent(scope, selector) {
    for (const a of scope.querySelectorAll(selector)) {
      // One of Settings' tabs is current on its own page alone.
      if (a.matches('.menu-sub')) {
        if (a.getAttribute('href') === navCurrent) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
        continue;
      }
      const href = a.getAttribute('href');
      const link = [...MY_LINKS, ...consoleLinks(meNow)].find((l) => l.href === href);
      const entry = !link && hostEntries(meNow).find((e) => e.href === href);
      const mark = link ? settingsMark(link, navCurrent) : entry ? entryMark(entry, navCurrent) : null;
      if (mark) a.setAttribute('aria-current', mark);
      else a.removeAttribute('aria-current');
    }
  }
  function nav(current) {
    const moved = current !== navCurrent;
    navCurrent = current;
    if (moved) {
      fillSideSlots();
      // The avatar menu is drawn once /api/me answers; a page shown in place since only moves its current mark.
      markCurrent(userSlot, 'a.menu-item');
    }
    if (!sideNav) {
      sideNav = h('aside', { class: 'settings-side', 'aria-label': 'Settings' },
        h('div', { class: 'side-head' }, h('a', { class: 'side-back', href: '/' }, '‹ ', h('b', null, 'Back to sessions')), userSlot),
        // The settings search (settingsSearch.js), the same box on every settings page, kept between redraws.
        window.Woodshed.settingsSearch?.(),
        h('nav', { class: 'side-list' },
          youSlot,
          consoleSlot,
          sectionsSlot,
          h('div', { class: 'side-group' }, 'This browser'),
          h('button', { type: 'button', class: 'side-item', 'data-keys': 'keys', onclick: () => window.Woodshed.shell?.openKeys() },
            h('span', { class: 'side-ico', 'aria-hidden': 'true' }, '?'), 'Keyboard shortcuts', h('kbd', { class: 'side-hint' }, '?'))));
    }
    return sideNav;
  }

  // The settings pages are one page. Each page's script registers how it starts (settingsPage), the server loads them
  // all on each settings address, and a click on a link to another of them shows it in place: the address changes, the
  // side list stays, and only the page's own part is drawn again, as session.js moves between the rail's pages.
  // `start(app, life)` draws into `app`, a node of its own each time it is shown, so a load still answering for a page
  // left behind draws where nobody sees it; `life` gives it the side list (`life.nav`, never W.nav) and timers and
  // listeners, all of which end when another page is shown.
  const settingsPages = [];
  let shownPage = null;
  function settingsPage(match, start) {
    settingsPages.push({ match, start });
  }
  function settingsPageAt(pathname) {
    return settingsPages.find(({ match }) => (typeof match === 'string' ? match === pathname : match.test(pathname))) ?? null;
  }
  // Which side-list item a settings address is under: a repo's own settings are Settings'.
  function settingsNavFor(pathname) {
    return pathname.startsWith('/console-settings/') ? '/console-settings' : pathname;
  }
  function showSettingsPage() {
    const page = settingsPageAt(location.pathname);
    if (!page) return false;
    shownPage?.stop();
    const ends = [];
    const life = {
      ended: false,
      interval(fn, ms) { const id = setInterval(fn, ms); ends.push(() => clearInterval(id)); return id; },
      timeout(fn, ms) { const id = setTimeout(fn, ms); ends.push(() => clearTimeout(id)); return id; },
      on(target, type, fn) { target.addEventListener(type, fn); ends.push(() => target.removeEventListener(type, fn)); },
      // The side list, for as long as the page is shown. A page left behind can still draw, when a read it made answers
      // late: it gets none then, so it can neither take the list off the page shown nor move its mark back.
      nav: (current) => (life.ended ? null : nav(current)),
    };
    // The side list goes up before the page starts, so a page that draws only once its read answers never leaves the
    // screen empty in between: until it draws, its own part is blank and the list stays where it was.
    const app = h('div', { class: 'settings-view' }, h('div', { class: 'page' }, nav(settingsNavFor(location.pathname))));
    document.getElementById('app').replaceChildren(app);
    shownPage = { pathname: location.pathname, search: location.search, stop: () => { life.ended = true; ends.splice(0).forEach((end) => end()); } };
    // A page that fails to start says so on itself, and the others stay a click away, in place.
    try {
      page.start(app, life);
    } catch (err) {
      console.error('settings page failed to start', err);
      app.replaceChildren(h('div', { class: 'page' }, nav(navCurrent), h('p', { class: 'form-error', role: 'alert' }, `This page could not be drawn: ${err.message}`)));
    }
    // For what follows a page being shown, on load or in place: the search's section named in the address.
    window.dispatchEvent(new Event('woodshed:settings-shown'));
    return true;
  }
  function settingsLinkClicked(e) {
    if (!shownPage || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href]');
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (!settingsPageAt(a.pathname)) return;
    // A link to a place on this same page is the browser's to scroll to.
    if (a.pathname === location.pathname && a.search === location.search && a.hash) return;
    e.preventDefault();
    goToSettings(a.href);
  }
  /** Opens a settings page in place when this is one, and loads it the ordinary way otherwise. */
  function goToSettings(href) {
    const url = new URL(href, location.href);
    if (!shownPage || url.origin !== location.origin || !settingsPageAt(url.pathname)) {
      location.href = url.href;
      return;
    }
    if (url.href !== location.href) history.pushState(null, '', url.href);
    window.scrollTo(0, 0);
    showSettingsPage();
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    // After every script of the page has run, so each settings page has registered.
    document.addEventListener('DOMContentLoaded', () => {
      if (!settingsPageAt(location.pathname)) return;
      document.addEventListener('click', settingsLinkClicked);
      // Back and Forward between settings pages; a page's own replaceState (a filter, a query it consumed) is not one.
      window.addEventListener('popstate', () => {
        if (location.pathname !== shownPage?.pathname || location.search !== shownPage?.search) showSettingsPage();
      });
      // Listening first, so a page that throws as it starts still leaves the others a click away in place.
      showSettingsPage();
    });
  }

  /** @param {{ signal?: AbortSignal }} [opts]  a signal that gives up on the call */
  async function getJson(path, { signal } = {}) {
    const res = await fetch(path, { cache: 'no-store', signal });
    // A body given up on mid-read is no answer: the caller's abort, never an empty one.
    const body = await res.json().catch((err) => {
      if (signal?.aborted) throw signal.reason ?? err;
      return {};
    });
    if (!res.ok) throw Object.assign(new Error(body.error || `GET ${path} answered ${res.status}`), { status: res.status });
    return learnNames(body);
  }

  // Writes carry x-woodshed, which a cross-site form cannot send. The error is the console's own sentence.
  /** @param {{ signal?: AbortSignal }} [opts]  a signal that gives up on the call */
  async function postJson(path, body, { signal } = {}) {
    const res = await fetch(path, {
      method: 'POST', headers: { 'x-woodshed': '1', 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal,
    });
    const answer = await res.json().catch(() => ({}));
    // `answered`: the console's own refusal, with its reason; a refusal with none (a proxy's page, a reply cut off) may
    // have come after the console did the work.
    if (!res.ok) throw Object.assign(new Error(answer.error || `POST ${path} answered ${res.status}`), { status: res.status, answered: typeof answer.error === 'string' }, answer.link && { link: answer.link }, answer.typed === true && { typed: true });
    return answer;
  }

  function when(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  /**
   * An error's message, then the server's `link` (an https page that fixes it, such as the App's install page) opening
   * in a new tab, as the children of a `form-error`.
   * @param {{message: string, link?: {href: string, text?: string}}} err
   */
  function errorParts(err) {
    const href = /^https:\/\//.test(err.link?.href ?? '') ? err.link.href : null;
    return [err.message, ...(href ? [' ', h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, `${err.link.text || 'Open on GitHub'} ↗`)] : [])];
  }

  /**
   * A change the person must confirm by typing `word`: what it is now, what it becomes, and what that affects.
   * @param {{title: string, before?: string, after?: string, rows?: string[][], effect: string, word: string, goLabel: string,
   *          run: () => Promise<void>}} opts  `run` makes the change; its error stays in the dialog (errorParts). `rows`, for several
   *   changes at once, is [what, now, after] for each, in place of `before` and `after`
   */
  function confirmChange({ title, before, after, rows = null, effect, word, goLabel, run }) {
    const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', class: 'field mono' });
    const go = h('button', { type: 'button', class: 'btn btn-open', disabled: true }, goLabel);
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'confirm-title' },
      h('h2', { id: 'confirm-title' }, title),
      rows
        ? h('table', { class: 'confirm-rows' },
          h('thead', null, h('tr', null, h('th', null, 'Setting'), h('th', null, 'Now'), h('th', null, 'After'))),
          h('tbody', null, rows.map(([what, was, next]) => h('tr', null, h('td', null, what), h('td', { class: 'was' }, was), h('td', { class: 'now' }, next)))))
        : h('dl', null, h('dt', null, 'Now'), h('dd', null, before), h('dt', null, 'After'), h('dd', null, after)),
      h('p', { class: 'sub' }, effect),
      h('label', { class: 'field-label' }, h('span', null, 'Type ', h('code', null, word), ' to confirm'), input),
      error,
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel'),
        go));
    input.addEventListener('input', () => { go.disabled = input.value !== word; });
    go.addEventListener('click', async () => {
      if (input.value !== word) return;
      go.disabled = true;
      error.hidden = true;
      try {
        await run();
        dialog.close();
      } catch (err) {
        error.replaceChildren(...errorParts(err));
        error.hidden = false;
        go.disabled = false;
      }
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  }

  /**
   * One line of text from the person, in the console's own dialog: window.prompt is missing where the page runs in the
   * desktop app (Electron has none, and returns nothing), and looks like the browser's rather than the console's.
   * @param {{title: string, label: string, value?: string, goLabel: string, maxLength?: number|null, mono?: boolean}} opts
   *   `maxLength`: a limit on the field, none by default: a field that cuts a paste can keep a shorter text that still
   *   looks right (a URL without its last parameter), so a caller cuts what it keeps itself, after looking at it
   * @returns {Promise<string|null>}  what was typed, trimmed, or null on Cancel, Escape or an empty field
   */
  function askText({ title, label, value = '', goLabel, maxLength = null, mono = false }) {
    return new Promise((resolve) => {
      let answer = null;
      const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...(maxLength ? { maxlength: String(maxLength) } : {}), class: mono ? 'field mono' : 'field' });
      input.value = value;
      const go = h('button', { type: 'submit', class: 'btn btn-open' }, goLabel);
      const form = h('form', { method: 'dialog' },
        h('label', { class: 'field-label' }, h('span', null, label), input),
        h('div', { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel'),
          go));
      const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, title), form);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        answer = input.value.trim() || null;
        dialog.close();
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(answer);
      });
      document.body.append(dialog);
      dialog.showModal();
      input.focus();
      input.select();
    });
  }

  /**
   * One pick from a list, in the console's own dialog, as askText is for a line of text: a dropdown under its label,
   * Cancel, then the one action.
   * @param {{title: string, label: string, options: {value: string, label: string}[], goLabel: string}} opts
   * @returns {Promise<string|null>}  the value picked, or null on Cancel or Escape
   */
  function askChoice({ title, label, options, goLabel }) {
    return new Promise((resolve) => {
      let answer = null;
      const select = h('select', { class: 'field' }, options.map((o) => h('option', { value: o.value }, o.label)));
      const form = h('form', { method: 'dialog' },
        h('label', { class: 'field-label' }, h('span', null, label), select),
        h('div', { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel'),
          h('button', { type: 'submit', class: 'btn btn-open' }, goLabel)));
      const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'choice-title' }, h('h2', { id: 'choice-title' }, title), form);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        answer = select.value || null;
        dialog.close();
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(answer);
      });
      document.body.append(dialog);
      dialog.showModal();
      select.focus();
    });
  }

  // `?by=` holds the logins picked, comma-separated; none is everyone.
  function pickedLogins(search) {
    return (new URLSearchParams(search).get('by') || '').split(',').map((l) => l.trim()).filter(Boolean);
  }

  function byQuery(picked) {
    return picked.length ? `?by=${picked.map(encodeURIComponent).join(',')}` : '';
  }

  /**
   * The rail's People filter, as the People section of its Filter menu (session.js, railFilter): Everyone, then each
   * person with how many sessions they have; several may be picked, and none is everyone. Each row is a button whose
   * pick is `aria-pressed` and marked ✓. Built once and updated in place, so a refresh neither closes the menu nor takes
   * focus off the row someone just picked.
   * @param {(picked: string[]) => void} onChange
   * @returns {{el: HTMLElement, update: (opts: {logins: string[], picked: string[], counts?: Record<string, number>}) => void, shown: () => string[]}}
   */
  function peoplePicker(onChange) {
    const el = h('div', { class: 'filter-rows', role: 'group', 'aria-label': 'People' });
    const rows = new Map();
    let rowsShown = '';
    let picked = [];
    function row(login) {
      const check = h('span', { class: 'menu-check', 'aria-hidden': 'true' });
      const n = h('span', { class: 'n' });
      const button = h('button', {
        type: 'button', class: 'filter-row', 'data-login': login,
        title: login ? `Only ${personText(login)}'s sessions${names[login] ? ` (@${login})` : ''}` : 'Everyone\'s sessions',
        onclick: () => {
          const on = picked.includes(login);
          onChange(login === '' ? [] : on ? picked.filter((l) => l !== login) : [...picked, login]);
        },
      }, check, h('span', { class: 'filter-name' }, login ? personText(login) : 'Everyone'), n);
      return { button, check, n };
    }
    function update({ logins, picked: next, counts = null }) {
      const spelled = uniqueLogins([...logins, ...next, ...Object.keys(counts ?? {})]);
      const canonical = (l) => findLogin(spelled, l);
      picked = uniqueLogins(next.map(canonical));
      if (counts) {
        const merged = { '': counts[''] };
        for (const [l, n] of Object.entries(counts)) if (l) merged[canonical(l)] = (merged[canonical(l)] || 0) + n;
        counts = merged;
      }
      const all = ['', ...spelled.sort((x, y) => personText(x).localeCompare(personText(y)))];
      // Rebuilt when a name arrives too, so a row never keeps showing @handle.
      const shown = all.map((login) => `${login}=${login ? personText(login) : ''}`).join(',');
      if (shown !== rowsShown) {
        rowsShown = shown;
        rows.clear();
        for (const login of all) rows.set(login, row(login));
        el.replaceChildren(...all.map((login) => rows.get(login).button));
      }
      for (const [login, r] of rows) {
        const on = login === '' ? picked.length === 0 : picked.includes(login);
        r.button.setAttribute('aria-pressed', String(on));
        r.check.textContent = on ? '✓' : '';
        r.n.textContent = counts ? String(login === '' ? counts[''] ?? 0 : counts[login] ?? 0) : '';
      }
    }
    // How each one picked is shown, for the Filter button and the line under the head.
    return { el, update, shown: () => picked.map(personText) };
  }

  /**
   * The rail head's one Filter (session.js, railHead): a quiet pill whose menu has a section for each filter the rail
   * has. Project: All projects, then each project with its colour and how many of the sessions the rail shows are on
   * it, where the console has more than one; its swatches are the legend of the cards' edges too. People, on Everyone:
   * the people filter's rows (peoplePicker). The pick in each is marked ✓. Filtered, the pill names what it shows, on
   * slate, so a filtered rail is plain at a glance. With neither section, no pill. Built once and updated in place, so
   * a refresh neither closes the menu nor takes the focus off the row someone is on.
   * @param {{el: HTMLElement, shown: () => string[]}} people  a peoplePicker
   * @param {{onProject: (name: string|null) => void}} opts  called with the project picked, null for All projects
   */
  function railFilter(people, { onProject }) {
    const summary = h('summary', { class: 'filter-sum' });
    const projectRows = h('div', { class: 'filter-rows', role: 'group', 'aria-label': 'Project' });
    const projectSection = h('div', { class: 'filter-section' }, h('div', { class: 'menu-label', 'aria-hidden': 'true' }, 'Project'), projectRows);
    const peopleSection = h('div', { class: 'filter-section' }, h('div', { class: 'menu-label', 'aria-hidden': 'true' }, 'People'), people.el);
    const list = h('div', { class: 'filter-list' }, projectSection, peopleSection);
    const el = h('details', { class: 'rail-filter' }, summary, list);
    const close = () => {
      el.open = false;
      summary.focus();
    };
    document.addEventListener('click', (e) => { if (el.open && !el.contains(e.target)) el.open = false; });
    // Escape closes it, back on the button; the arrows go from row to row through both sections, and down from the
    // button opens it on the pick.
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && el.open) {
        e.preventDefault();
        close();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      // Opened first: a closed menu's rows are not laid out, so none would be found to go to.
      if (!el.open) el.open = true;
      const rows = [...list.querySelectorAll('.filter-row')].filter((r) => r.offsetParent !== null);
      if (!rows.length) return;
      e.preventDefault();
      const at = rows.indexOf(document.activeElement);
      const next = at === -1 ? (e.key === 'ArrowUp' || e.key === 'End' ? rows.length - 1 : Math.max(0, rows.findIndex((r) => r.getAttribute('aria-pressed') === 'true')))
        : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
      rows[next].focus();
    });
    let shown = '';
    // `projects`: the console's, each with its colour, or none where it has one (no Project section); `current`: the
    // one picked, null for All; `listed`: the sessions the rail shows before the project filter, for each project's
    // count; `withPeople`: whether the People section shows (Everyone). Returns what the pill says (railFilterText).
    function update({ projects, current: asked, listed, withPeople }) {
      const withProjects = projects.length > 0;
      projectSection.hidden = !withProjects;
      peopleSection.hidden = !withPeople;
      el.hidden = !withProjects && !withPeople;
      if (el.hidden) el.open = false;
      const picked = projects.find((p) => p.name === asked) ?? null;
      const current = picked?.name ?? null;
      const who = withPeople ? people.shown() : [];
      const text = window.WoodshedProjectColors.railFilterText({ project: picked?.name ?? null, people: who });
      const counts = window.WoodshedProjectColors.countByProject(listed);
      const entries = [{ name: null, label: 'All projects', n: listed.length, color: null },
        ...projects.map((p) => ({ name: p.name, label: p.name, n: counts[p.name] || 0, color: p.color }))];
      const next = JSON.stringify([withProjects, current, entries, text]);
      if (next === shown) return text;
      shown = next;
      const swatch = (color) => h('span', { class: `proj-swatch${color ? ` proj-${color}` : ''}`, 'aria-hidden': 'true' });
      // A count that moved draws the rows again: the row someone is on keeps the focus.
      const active = document.activeElement;
      const focused = active && projectRows.contains(active) ? active.dataset.project : null;
      projectRows.replaceChildren(...(withProjects ? entries : []).map((e) => h('button', {
        type: 'button', class: 'filter-row', 'aria-pressed': String(current === e.name), 'data-project': e.name ?? '',
        title: e.name ? `Only the sessions on ${e.name}` : 'Every project\'s sessions',
        onclick: () => {
          close();
          onProject(e.name);
        },
      }, h('span', { class: 'menu-check', 'aria-hidden': 'true' }, current === e.name ? '✓' : ''), e.name && swatch(e.color),
      h('span', { class: 'filter-name' }, e.label), h('span', { class: 'n' }, e.n))));
      if (focused !== null) projectRows.querySelector(`[data-project="${CSS.escape(focused)}"]`)?.focus();
      summary.className = `filter-sum${text.on ? ' is-on' : ''}`;
      el.classList.toggle('is-on', text.on);
      summary.title = text.title;
      summary.setAttribute('aria-label', text.on ? text.title : 'Filter the rail');
      summary.replaceChildren(...[picked && swatch(picked.color), h('span', { class: 'filter-what' }, text.label),
        h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾')].filter(Boolean));
      return text;
    }
    return { el, summary, update };
  }

  // What a page kept in this browser tab for the person signed in: the rail's snapshot (session.js) and each session's
  // last tab (sessionTabs.cjs). Every Sign out drops it, the menu's and the visitor page's (login.js), so nobody signing
  // in after sees it; from then on the page writes none of it back (signingOut), though a lookup still lands. The
  // sign-in page drops it too, for a sign-in lost elsewhere (another browser tab's Sign out).
  let signedOut = false;
  function signingOut() {
    return signedOut;
  }
  const KEPT_KEYS = ['woodshed-last', 'woodshed-session-tabs', 'woodshed-session-leaving', 'woodshed-new-session-draft'];
  function forgetSignedIn() {
    signedOut = true;
    try {
      for (const key of KEPT_KEYS) window.sessionStorage.removeItem(key);
    } catch {
      // Nothing kept.
    }
    // The browser's notifications (browserNotifications.js), kept for every tab of this browser: the session names in
    // them are the person's, so a Sign out takes them too.
    try {
      for (const key of Object.keys(window.localStorage)) if (key.startsWith('woodshed-notifications:')) window.localStorage.removeItem(key);
    } catch {
      // Nothing kept.
    }
  }
  // What another login kept in this browser tab goes, unread: a sign-in lost to another browser tab's Sign out and
  // replaced by someone else's runs no Sign out here. Every page that knows who is signed in (its woodshed-login meta)
  // does it as it loads, and the sign-in page before it sends someone back (login.js).
  function forgetOtherLogins(login) {
    if (!login) return;
    try {
      for (const key of KEPT_KEYS) {
        let kept = null;
        try {
          kept = JSON.parse(window.sessionStorage.getItem(key) || 'null');
        } catch {
          kept = { login: undefined };
        }
        if (kept && kept.login !== login) window.sessionStorage.removeItem(key);
      }
    } catch {
      // Nothing kept.
    }
  }
  forgetOtherLogins(document.querySelector?.('meta[name="woodshed-login"]')?.content ?? null);

  // A session page's tabs, by their ?tab= name. Chat, the default, has none. `agent` is TUI's name from before it was
  // renamed: an old link, a bookmark or a Needs you button made then still opens it.
  const SESSION_TABS = ['tui', 'terminal', 'review', 'diff', 'applog'];
  const TAB_ALIASES = { agent: 'tui' };
  /** @returns {string}  the tab a ?tab= value opens: one of SESSION_TABS, or 'chat' for none or one it does not know */
  function sessionTab(asked) {
    const name = TAB_ALIASES[asked] ?? asked;
    return SESSION_TABS.includes(name) ? name : 'chat';
  }

  window.Woodshed = {
    fitField, embeddedPane: EMBEDDED,
    invite, sessionTab, forgetSignedIn, forgetOtherLogins, signingOut, providerWords: PROVIDER_WORDS, consoleName: CONSOLE_NAME, capitalised,
    h, person, personText, displayStatus, isLive, holdsTask, linePlace, lineText, waitsForRetry, waitsForProvider, noRoomWords, techDetail, agentOf, agentTitle, isPrivate, canResumePrivate, canMakeShared, statusBadge, planChip, duration, ref, issueUrl, prNumber, lastLine, fetchSessions, servedPage: () => servedPage, sessionsAnswer, stopButton,
    appUrl, appAction, appButton, runAppAction, notify, menuItem, isRestoredScroll, scrollClosesMenu, appChoices, appChoiceItems, runningAppLabel, setupAppToast, setupAppDialog, serversTitle, nav, settingsTabs, settingsPage, goToSettings, isAdmin, consoleLinks: () => consoleLinks(meNow), userMenuSlot, sharedEmptyText, getJson, postJson, when, errorParts, confirmChange, askText, askChoice, pickedLogins, byQuery, peoplePicker, railFilter,
    GROUPS, group, setupSteps, setupDone, stepsAfterSetup, setupCard, anyAgentSignIn, blockerCard, sameLogin, uniqueLogins, startedLine, assignedTo, inMine, isQuestion, askerOf, needsYou, mineZone, greenPulls, isPullCheck, latestPullChecks, isUnassigned, ownerTag, productionTag, isResumable, isPaused, PAUSE_REASON_RE, privateStopLine, pausesIn, pausesInShort, ownsLimits, canExtend, extendSession, hoursText, sessionLimitsDialog, deletedIn, ago, keptLine, resumeSharedButton, deleteSharedButton, sharedAction, stopSession, confirmStop, confirmDeleteShared,
    startProgress, waitProgress, clock, prChip, prChips, prMarkLevel, runsWord, hasPrs, shownPrs, prLines, peekView, startedLinks, messageLines, railGroups, groupCounts, asksPerson, pauseLeft, usageBadge, usageOf, machineDetails, planUsageOf, planUsageDetails, fmtBytes,
  };
})();
