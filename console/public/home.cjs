// Home (/home): what needs the person, worked out from the session list the page already has, with no model call. Two
// things live here, both plain functions over the list as GET /api/sessions and its live stream give it:
//
// - summarize: the person's sessions sorted into Needs you, Needs a fix, Ready to merge and In progress, each session
//   once, in the first of those that holds it. The rail's Home entry counts the same summary.
// - changes: what moved between two lists, as one line each for Home's Live column (asks you something, checks passed,
//   opened draft PR #26700). The console keeps no log of them: the page writes them down as the lists come in.
// - What a person does from a row (canAnswer, fixMessage), and the words for their orchestrator's state (orchestratorWords),
//   whose conversation Home holds under the summary.
//
// One file for the page (a script that sets `WoodshedHome`) and the tests (required), as openPulls.cjs is. It reads
// sessions through common.js's helpers (the `W` passed in), so a status means here what it means on the rail.
(function (root, factory) {
  const home = factory();
  if (typeof module === 'object' && module.exports) module.exports = home;
  else root.WoodshedHome = home;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  // Home's groups, in the order the page shows them, the most urgent first. A session sits in the first that holds it.
  const SECTIONS = [
    { key: 'needs', title: 'Needs you' },
    { key: 'fix', title: 'Needs a fix' },
    { key: 'ready', title: 'Ready to merge' },
    { key: 'progress', title: 'In progress · nothing for you yet' },
  ];
  const TITLES = Object.fromEntries(SECTIONS.map((s) => [s.key, s.title]));

  /**
   * @returns {object[]}  the sessions Home is about: the person's own, as Mine lists them, without review and QA runs, nor
   *   their orchestrator (console/orchestrator.mjs), whose conversation Home holds itself: a row and Live lines for it
   *   would say again what it says there
   */
  function mine(sessions, { W, login, onePerson = false }) {
    return (sessions ?? []).filter((s) => !W.isPullCheck(s) && !s.orchestrator && (onePerson || W.inMine(s, login)));
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /** What a pull request's checks say, as a phrase: `46 checks passed`, `2 of 46 checks failing`. */
  function checksText(checks) {
    if (!checks?.total) return null;
    if (checks.fail) return `${checks.fail} of ${plural(checks.total, 'check', 'checks')} failing`;
    if (checks.pending) return `${checks.pass} of ${plural(checks.total, 'check', 'checks')} passed, ${checks.pending} running`;
    return `${plural(checks.total, 'check', 'checks')} passed`;
  }

  /**
   * Where one pull request stands, for Home: `fix` (a check fails, or changes were asked for), `ready` (approved, its
   * checks passed and nothing of Woodshed's still at work on it), or `progress`; with the line that says why.
   * @param {{pr: object|null, runs?: string[]}} entry  one of common.js shownPrs's
   * @returns {{key: 'fix'|'ready'|'progress', text: string}|null}  null for a merged or closed one
   */
  function prStanding({ pr, runs }, W) {
    if (!pr) return { key: 'progress', text: 'State not read from GitHub yet' };
    if (pr.state === 'merged' || pr.state === 'closed') return null;
    const checks = checksText(pr.checks);
    if (pr.state === 'draft') return { key: 'progress', text: ['Draft', checks].filter(Boolean).join(', ') };
    const running = W.runsWord(runs);
    const level = W.prMarkLevel(pr, Boolean(running));
    if (level === 'fail' || level === 'changes') {
      return { key: 'fix', text: [pr.review === 'changes' && 'Changes requested', pr.checks?.fail && checks].filter(Boolean).join(', ') };
    }
    if (pr.state === 'queued') return { key: 'progress', text: pr.queuePosition ? `In the merge queue, position ${pr.queuePosition}` : 'In the merge queue' };
    if (pr.review === 'approved' && !running && !pr.checks?.pending) return { key: 'ready', text: `Approved, ${checks ?? 'no checks'}` };
    const review = { approved: 'Approved', pending: 'Awaiting review' }[pr.review] ?? 'Open';
    return { key: 'progress', text: [review, running?.tip, checks].filter(Boolean).join(', ') };
  }

  const RANK = { fix: 0, ready: 1, progress: 2 };

  /**
   * One session's place on Home, or null when it has nothing to show there (stopped with no open pull request, or done
   * with its turn and waiting for the next message, which the rail's Idle already says).
   * @returns {{key: string, text: string, prs: object[]}|null}  `prs`: the shownPrs entries its row shows as chips
   */
  function placeOf(s, W) {
    const standings = W.shownPrs(s).map((entry) => ({ entry, standing: prStanding(entry, W) })).filter((x) => x.standing);
    const prs = standings.map((x) => x.entry);
    if (W.asksPerson(s)) {
      // What it waits on is its last message: the question, or what it said before the approval it asks for. One the
      // console paused on it says so, since Resume comes before the answer.
      // Out of memory or not answering says that, not what its agent said before it.
      const said = (s.memory?.word ? s.memory.said : s.lastMessage?.text)?.replace(/\s+/g, ' ').trim();
      const asked = W.displayStatus(s).word === 'asked a question';
      const text = !W.isLive(s) ? `Paused on its question${said ? `: ${said}` : '. Resume it to answer.'}`
        : said || (asked ? 'Asked the session that started it a question.' : 'Asks you something on its screen.');
      return { key: 'needs', text, prs };
    }
    // The most urgent of its pull requests decides; the row says that one.
    const first = [...standings].sort((a, b) => RANK[a.standing.key] - RANK[b.standing.key])[0];
    if (first && first.standing.key !== 'progress') return { key: first.standing.key, text: first.standing.text, prs: [first.entry] };
    if (first) return { key: 'progress', text: first.standing.text, prs };
    if (W.mineZone(s) !== 'running') return null;
    const { word } = W.displayStatus(s);
    return { key: 'progress', text: `${word.charAt(0).toUpperCase()}${word.slice(1)}, no pull request yet`, prs: [] };
  }

  /**
   * @param {object[]} sessions  the whole list
   * @param {{W: object, login: string|null, onePerson?: boolean}} opts  `onePerson`: every session is the person's
   * @returns {{total: number, sections: {key: string, title: string, rows: {s: object, text: string, prs: object[]}[]}[],
   *   counts: {needs: number, fix: number, ready: number, progress: number}, orchestratorAsks: boolean}}  `total`: how
   *   many sessions are the person's at all, so a first visit can be told from a quiet one; `sections` leaves out an
   *   empty one; `orchestratorAsks`: their running orchestrator asks them something
   */
  function summarize(sessions, opts) {
    const { W } = opts;
    const own = mine(sessions, opts);
    const rows = Object.fromEntries(SECTIONS.map((x) => [x.key, []]));
    for (const s of own) {
      const place = placeOf(s, W);
      if (place) rows[place.key].push({ s, text: place.text, prs: place.prs });
    }
    // Live first in Needs you: one paused on a question waits for Resume before it can be answered.
    rows.needs.sort((a, b) => Number(W.isLive(b.s)) - Number(W.isLive(a.s)));
    // The person's orchestrator asking them something is no row (its question is its conversation's latest message),
    // but it needs them all the same: Home's word counts it.
    const orchestratorAsks = (sessions ?? []).some((s) => s.orchestrator && (opts.onePerson || W.inMine(s, opts.login)) && W.asksPerson(s) && W.isLive(s));
    return {
      total: own.length,
      orchestratorAsks,
      sections: SECTIONS.filter((x) => rows[x.key].length).map((x) => ({ ...x, rows: rows[x.key] })),
      counts: Object.fromEntries(SECTIONS.map((x) => [x.key, rows[x.key].length])),
    };
  }

  /**
   * The rail entry's word for a summary: what needs the person, else what is theirs to merge or fix, else all clear.
   * Nothing for someone with no sessions yet.
   * @returns {{text: string, tone: 'wait'|'done'|'bad'}|null}
   */
  function badge(summary) {
    const { ready, fix } = summary.counts;
    const needs = summary.counts.needs + (summary.orchestratorAsks ? 1 : 0);
    if (needs) return { text: `${needs} ${needs === 1 ? 'needs' : 'need'} you`, tone: 'wait' };
    if (ready) return { text: `${ready} to merge`, tone: 'done' };
    if (fix) return { text: `${fix} to fix`, tone: 'bad' };
    return summary.total ? { text: 'all clear', tone: 'done' } : null;
  }

  // A status word's change, as the Live column says it. A change to any other word is not news on its own: a session
  // going from working to waiting on a job, say.
  const STATUS_LINES = {
    done: { text: 'done with its turn' },
    failed: { text: 'failed', tone: 'bad' },
    paused: { text: 'paused' },
    stopped: { text: 'stopped' },
    review: { text: 'in review' },
    starting: { text: 'starting' },
  };

  /** @returns {{text: string, tone?: string}|null}  what a session's status moving from one word to another says */
  function statusLine(before, after, W) {
    const was = W.displayStatus(before);
    const now = W.displayStatus(after);
    if (was.key === now.key) return null;
    if (now.key === 'needs-you') return { text: now.word === 'asked a question' ? 'asked a question' : 'asks you something', tone: 'wait' };
    if (now.key === 'working') return was.key === 'starting' ? { text: 'started working' } : { text: 'working again' };
    return STATUS_LINES[now.key] ?? null;
  }

  /** @returns {{text: string, tone?: string}[]}  what changed on one pull request between two reads of it */
  function prLines(before, after, label) {
    // Until both reads have it there is nothing to compare: the first read is no change.
    if (!before || !after) return [];
    const out = [];
    if (before.state !== after.state) {
      const line = {
        open: before.state === 'draft' ? { text: `marked ${label} ready for review` } : { text: `reopened ${label}` },
        draft: { text: `turned ${label} back into a draft` },
        queued: { text: `${label} entered the merge queue` },
        merged: { text: `${label} merged`, tone: 'done' },
        closed: { text: `${label} closed without merging` },
      }[after.state];
      if (line) out.push(line);
      if (after.state === 'merged' || after.state === 'closed') return out;
    }
    if (before.review !== after.review) {
      if (after.review === 'approved') out.push({ text: `${label} approved`, tone: 'done' });
      if (after.review === 'changes') out.push({ text: `changes requested on ${label}`, tone: 'bad' });
    }
    const was = before.checks;
    const now = after.checks;
    if (now?.fail && !was?.fail) out.push({ text: `${label}: ${checksText(now)}`, tone: 'bad' });
    else if (now?.total && !now.fail && !now.pending && (was?.fail || was?.pending)) out.push({ text: `${label}: ${checksText(now)}`, tone: 'done' });
    return out;
  }

  // Every pull request of a session's, as the list gives them: `prs`, or a console from before it only `prUrl` and `pr`.
  const allPrs = (s) => (s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, pr: s.pr ?? null }] : []);

  /**
   * What changed between two lists for the person, one line each, in the order they were found.
   * @param {object[]|null} before  the list the page had
   * @param {object[]} after  the list it has now
   * @param {{W: object, login: string|null, onePerson?: boolean}} opts
   * @returns {{id: string, title: string, text: string, tone: string|null}[]}
   */
  function changes(before, after, opts) {
    if (!before) return [];
    const { W } = opts;
    const old = new Map(mine(before, opts).map((s) => [s.id, s]));
    const out = [];
    const say = (s, line) => out.push({ id: s.id, title: s.title, text: line.text, tone: line.tone ?? null });
    for (const s of mine(after, opts)) {
      const was = old.get(s.id);
      if (!was) {
        // A session that came onto the list: one just started, or one handed to the person.
        if (W.isLive(s)) say(s, { text: 'started' });
        continue;
      }
      const status = statusLine(was, s, W);
      if (status) say(s, status);
      if (was.head && s.head && was.head !== s.head) say(s, { text: 'pushed to its branch' });
      const oldPrs = new Map(allPrs(was).map((p) => [p.url, p.pr]));
      for (const { url, pr } of allPrs(s)) {
        const number = W.prNumber(url, s.repo);
        // Another repo's names its repo, which is label enough, as the chip does.
        const label = number?.startsWith('#') ? `PR ${number}` : number;
        if (!oldPrs.has(url)) {
          say(s, { text: pr?.state === 'draft' ? `opened draft ${label}` : `opened ${label}` });
          continue;
        }
        for (const line of prLines(oldPrs.get(url), pr, label)) say(s, line);
      }
    }
    return out;
  }

  /**
   * Which rows changed group since the last summary, for the mark a moved row carries a while.
   * @param {Map<string, string>|null} before  each session's group key, as the last summary had it
   * @param {object} summary
   * @returns {{now: Map<string, string>, moved: {id: string, from: string, to: string}[]}}
   */
  function moves(before, summary) {
    const now = new Map();
    for (const section of summary.sections) for (const row of section.rows) now.set(row.s.id, section.key);
    const moved = [];
    if (before) for (const [id, key] of now) if (before.has(id) && before.get(id) !== key) moved.push({ id, from: before.get(id), to: key });
    return { now, moved };
  }

  /**
   * Whether a Needs you row gets an Answer box: its session runs, so a message reaches it as its own message box sends
   * one (POST /api/sessions/<id>/send). One paused on its question is resumed first, on its page.
   * @returns {{screen: boolean}|null}  `screen`: what it waits on is on its screen (a choice or an approval), which a
   *   message does not answer: the console holds one until that is dealt with on its page
   */
  function canAnswer(s, W) {
    if (s.status !== 'running' || !W.asksPerson(s)) return null;
    return { screen: s.state === 'needs-you' };
  }

  /**
   * What Tell it to fix sends a Needs a fix row's session: what is wrong with its pull request, and where to read why.
   * Fixed words, no model: the session works out the fix itself.
   * @param {{url: string, pr: object|null}} entry  the row's pull request (shownPrs's)
   * @param {string} label  how the page names it: `PR #26340`, or another repo's `acme/api#12`
   * @returns {string|null}  null when it has nothing to fix
   */
  function fixMessage({ url, pr }, label) {
    const changes = pr?.review === 'changes';
    const failing = pr?.checks?.fail > 0;
    if (!changes && !failing) return null;
    const what = [changes && 'changes were requested on it', failing && checksText(pr.checks)].filter(Boolean).join(', and ');
    const read = [changes && `the review (gh pr view ${url} --comments)`, failing && `the failed checks (gh pr checks ${url}, then the failed runs' logs)`].filter(Boolean).join(' and ');
    return `${label} needs a fix: ${what}. Read ${read}, fix it on this branch, and push.`;
  }

  /**
   * The words for the person's orchestrator on Home's head, from GET /api/my/orchestrator's `now` (orchestrator.mjs
   * statusOf), as My settings' Right now says them.
   * @param {{state: string, until?: string, finishing?: boolean}|null} now
   * @returns {{text: string, tone: 'work'|'bad'|'warn'|null}}
   */
  function orchestratorWords(now) {
    const state = now?.state ?? 'off';
    if (state === 'running') {
      if (now.finishing) return { text: 'Running · finishing its turn', tone: 'work' };
      return { text: now.until ? `Running · until ${now.until}, your working hours` : 'Running', tone: 'work' };
    }
    return {
      starting: { text: 'Starting', tone: 'work' },
      outside: { text: 'Outside your hours', tone: null },
      paused: { text: 'Paused', tone: null },
      failed: { text: 'Did not start', tone: 'bad' },
      refused: { text: 'Not started', tone: 'warn' },
    }[state] ?? { text: 'Off', tone: null };
  }

  /**
   * The mark beside Home's rail entry for the person's orchestrator: a dot and a word, or nothing while it is off.
   * @param {{state: string}|null} now  GET /api/my/orchestrator's `now`, null for none (off, or no orchestrator here)
   * @param {object|null} s  its session on the list, whose state says whether it works this moment
   * @returns {{word: string, tone: 'work'|'done'|'ring'}|null}  `work` slate, `done` green, `ring` an empty dot
   */
  function orchestratorMark(now, s) {
    const state = now?.state ?? 'off';
    if (state === 'running') return s?.status === 'running' && s.state === 'working' ? { word: 'working', tone: 'work' } : { word: 'running', tone: 'done' };
    if (state === 'starting') return { word: 'starting', tone: 'work' };
    if (state === 'outside') return { word: 'outside hours', tone: 'ring' };
    if (state === 'paused') return { word: 'paused', tone: 'ring' };
    if (state === 'failed' || state === 'refused') return { word: 'not started', tone: 'ring' };
    return null;
  }

  /** @returns {boolean}  whether a session has a card on the rail: a person's orchestrator has none, Home stands for it */
  function onRail(s) {
    return !s.orchestrator;
  }

  /**
   * Whether /s/<id> opens Home instead: the person's own orchestrator, unless the address asks for one of its tabs (the
   * Chat · TUI · Terminal links on Home's head, and Chat's Answer in the TUI tab).
   * @param {object|null} s  the session the address names
   * @param {{W: object, login: string|null, tab: string|null}} opts  `tab`: the address's ?tab
   */
  function opensHome(s, { W, login, tab }) {
    return Boolean(s?.orchestrator && s.owner && W.sameLogin(s.owner, login) && !tab);
  }

  return { SECTIONS, TITLES, summarize, badge, changes, moves, checksText, prStanding, canAnswer, fixMessage, orchestratorWords, orchestratorMark, onRail, opensHome };
});
