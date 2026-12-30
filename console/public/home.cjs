// Home (/home): what needs the person, worked out from the session list the page already has, with no model call. Two
// things live here, both plain functions over the list as GET /api/sessions and its live stream give it:
//
// - summarize: the person's sessions sorted into Needs you, Ready to merge, Needs a fix and In progress, each session
//   once, in the first of those that holds it. The rail's Home entry counts the same summary, and Home's panel, its
//   Inbox, shows the first three as cards (INBOX): In progress has no cards, and is kept here only so a row that comes
//   into the Inbox from it says where it came from (moves).
//   Each section also has a `tree`, its rows as the rail nests them (W.railGroups): under the session they were
//   started from, with sessions that share a pull request made one row; `cards` is that tree flat, a card a row.
// - changes: what moved between two lists, as one line each (asks you something, checks passed, opened draft PR
//   #26700), which Home draws as quiet marks in its orchestrator's chat. The console keeps no log of them: the page
//   writes them down as the lists come in.
// - listOf: every session of the person's, in the rail's Mine zones, which the panel lists under the Inbox's cards, each
//   row opening its session there; and which of its zones are folded (readListFolds, listFolded, toggleListFold).
// - What a card says and what a person does from it (inboxAddress, ageOf, onIt, canAnswer, fixMessage), and
//   the words for their orchestrator's state (orchestratorWords), whose conversation fills Home's left column.
// - The panel's width, which its divider drags (panelLimits, panelKey), and how the browser keeps it per kind
//   (readPanelWidths, keepPanelWidth).
//
// One file for the page (a script that sets `WoodshedHome`) and the tests (required), as openPulls.cjs is. It reads
// sessions through common.js's helpers (the `W` passed in), so a status means here what it means on the rail.
(function (root, factory) {
  const home = factory();
  if (typeof module === 'object' && module.exports) module.exports = home;
  else root.WoodshedHome = home;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  // Home's groups, in the order the Inbox shows them: a question first, then what is one click from done, then what
  // needs a fix. A session sits in the first that holds it.
  const SECTIONS = [
    { key: 'needs', title: 'Needs you' },
    { key: 'ready', title: 'Ready to merge' },
    { key: 'fix', title: 'Needs a fix' },
    { key: 'progress', title: 'In progress' },
  ];
  const TITLES = Object.fromEntries(SECTIONS.map((s) => [s.key, s.title]));
  // The groups the Inbox shows: what is the person's to act on.
  const INBOX = ['needs', 'ready', 'fix'];
  // How much of a question a card quotes: a few lines' worth, the rest in its chat.
  const QUOTE_MAX = 360;

  /**
   * @returns {object[]}  the sessions Home is about: the person's own, as Mine lists them, without review and QA runs, nor
   *   their orchestrator (console/orchestrator.mjs), whose conversation Home holds itself: a row and marks of what moved for it
   *   would say again what it says there
   */
  function mine(sessions, { W, login, onePerson = false, project = null }) {
    return (sessions ?? []).filter((s) => !W.isPullCheck(s) && !s.orchestrator && (onePerson || W.inMine(s, login))
      && (!project || s.project === project));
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
    // Not read from GitHub yet, as a pull request just opened is for a minute: nothing is said of it until GitHub
    // answers, since nothing is known yet (its chip says so on hover).
    if (!pr) return { key: 'progress', text: '' };
    if (pr.state === 'merged' || pr.state === 'closed') return null;
    const checks = checksText(pr.checks);
    if (pr.state === 'draft') return { key: 'progress', text: ['Draft', checks].filter(Boolean).join(', ') };
    const running = W.runsWord(runs);
    const level = W.prMarkLevel(pr, Boolean(running));
    if (level === 'fail' || level === 'changes') {
      return { key: 'fix', text: [pr.review === 'changes' && 'Changes requested', pr.checks?.fail && checks].filter(Boolean).join(' · ') };
    }
    if (pr.state === 'queued') return { key: 'progress', text: pr.queuePosition ? `In the merge queue, position ${pr.queuePosition}` : 'In the merge queue' };
    if (pr.review === 'approved' && !running && !pr.checks?.pending) return { key: 'ready', text: `Approved · ${checks ?? 'no checks'}` };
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
      // What it waits on is its last message: the question, or what it said before the approval it asks for, which its
      // card quotes. Out of memory or not answering says that, not what its agent said before it.
      const said = (s.memory?.word ? s.memory.said : s.lastMessage?.text)?.replace(/\s+/g, ' ').trim() || null;
      const live = W.isLive(s);
      const asked = W.displayStatus(s).word === 'asked a question';
      // Whom it asked: a session it sent the question to (fleet.mjs noteQuestion), the one that started it or another,
      // such as the orchestrator; or, with none, its person, in its last message.
      const askedWhom = !asked || !s.askedAt ? null : s.askedOf && s.askedOf === s.startedFrom ? 'the session that started it' : 'another session';
      // Its state, the card's line in `wait`: one the console paused on its question says so, since Resume, in its
      // Chat, comes before the answer.
      const state = !live ? 'Paused · asked you a question'
        : s.memory?.word ? `${s.memory.word.charAt(0).toUpperCase()}${s.memory.word.slice(1)}`
          : askedWhom ? `Asked ${askedWhom} a question` : asked || said ? 'Needs you · asked you a question' : 'Needs you · asks you something on its screen';
      const question = said && said.length > QUOTE_MAX ? `${said.slice(0, QUOTE_MAX - 1).trimEnd()}…` : said;
      // With nothing it said to quote: where to answer.
      const text = question || (!live ? 'Open its chat to resume it and answer.' : 'It shows a choice or an approval on its screen: answer it in its chat.');
      return { key: 'needs', text, state, question, prs };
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
   * A section's rows as the rail holds them: each under the session it was started from (W.railGroups, which nests only
   * under a live parent of the same person's), as deep as the rail nests, and sessions that share a pull request made one
   * row. Needs you keeps a row a session, since each asks its own question.
   * @param {{s: object, text: string, prs: object[]}[]} rows  the section's, in its order
   * @param {string} key  the section's
   * @param {{kids: Map, parentOf: Map}} groups  W.railGroups over the person's sessions
   * @returns {{row?: object, head?: object, kids: object[], group?: {shown: number, total: number}}[]}  the top nodes, in
   *   the order their first row came. `row`: a row, with `also`, the other sessions that share its pull request;
   *   `head`: a session that is not in the section itself but has rows under it, a line of its own. `group`, on a node
   *   with rows under it: how many sessions are shown under it, and how many it has on the rail (W.groupCounts)
   */
  function treeOf(rows, key, groups, W) {
    const isAncestor = (a, b) => {
      for (let p = groups.parentOf.get(b.id); p; p = groups.parentOf.get(p.id)) if (p.id === a.id) return true;
      return false;
    };
    // Rows that share a pull request, directly or through another (a session on #1 and #2 joins #1's row and #2's), are
    // one row: each pull request is drawn once.
    let units = [];
    for (const row of rows) {
      const urls = new Set(row.prs.map((p) => p.url));
      const joined = key === 'needs' || !urls.size ? [] : units.filter((u) => u.prs.some((p) => urls.has(p.url)));
      const unit = { ...row, prs: [...row.prs], also: [] };
      for (const u of joined) {
        unit.also.push(u.s, ...u.also);
        for (const p of u.prs) if (!unit.prs.some((q) => q.url === p.url)) unit.prs.push(p);
      }
      // It takes the place of the first it joined, the order the rows came in.
      const at = joined.length ? units.indexOf(joined[0]) : units.length;
      units = units.filter((u) => !joined.includes(u));
      units.splice(Math.min(at, units.length), 0, unit);
      // Led by the topmost of the row's that started another of them, when one did: it is the group's own. Else by the
      // first. (A middle one leading would put the row under its own top one, that is under itself.)
      const all = [unit.s, ...unit.also].sort((a, b) => rows.findIndex((r) => r.s === a) - rows.findIndex((r) => r.s === b));
      const topmost = (a) => !all.some((b) => b !== a && isAncestor(b, a));
      const lead = all.find((a) => topmost(a) && all.some((b) => b !== a && isAncestor(a, b))) ?? all[0];
      Object.assign(unit, { s: lead, text: rows.find((r) => r.s === lead).text, also: all.filter((x) => x !== lead) });
    }
    const nodeOf = new Map();
    for (const u of units) {
      const node = { row: u, kids: [], placed: false };
      for (const s of [u.s, ...u.also]) nodeOf.set(s.id, node);
    }
    const roots = [];
    const place = (node, s) => {
      if (node.placed) return;
      node.placed = true;
      // Up past the row's own sessions: one shared row is never under itself.
      let parent = groups.parentOf.get(s.id);
      while (parent && nodeOf.get(parent.id) === node) parent = groups.parentOf.get(parent.id);
      if (!parent) {
        roots.push(node);
        return;
      }
      let up = nodeOf.get(parent.id);
      if (!up) {
        up = { head: parent, kids: [], placed: false };
        nodeOf.set(parent.id, up);
      }
      up.kids.push(node);
      place(up, parent);
    };
    for (const u of units) place(nodeOf.get(u.s.id), u.s);
    // A node's count is of its own sessions' pieces of work alone: on the rail, every session under any of them, each
    // once; here, those of them under it in this group. A session sharing a row with one of them, but started from none
    // of them, is not theirs to count.
    const sessionsOf = (node) => (node.row ? [node.row.s, ...node.row.also] : [node.head]);
    const descendants = (own) => {
      const found = new Map();
      const walk = (id) => { for (const k of groups.kids.get(id) ?? []) if (!found.has(k.id)) { found.set(k.id, k); walk(k.id); } };
      for (const s of own) walk(s.id);
      for (const s of own) found.delete(s.id);
      return found;
    };
    const under = (node) => node.kids.flatMap((k) => [...(k.row ? sessionsOf(k) : []), ...under(k)]);
    const finish = (node) => {
      const out = { ...(node.row ? { row: node.row } : { head: node.head }), kids: node.kids.map(finish) };
      if (node.kids.length) {
        const theirs = descendants(sessionsOf(node));
        out.group = { shown: new Set(under(node).filter((x) => theirs.has(x.id)).map((x) => x.id)).size, total: theirs.size };
      }
      return out;
    };
    return roots.map(finish);
  }

  /** @returns {object[]}  a section's rows as the Inbox's cards, one a row of its tree, in the tree's order, unnested */
  function cardsOf(tree) {
    return tree.flatMap((node) => [...(node.row ? [node.row] : []), ...cardsOf(node.kids)]);
  }

  /**
   * @param {object[]} sessions  the whole list
   * @param {{W: object, login: string|null, onePerson?: boolean, project?: string|null}} opts  `onePerson`: every
   *   session is the person's; `project`: the rail's project filter, which the Inbox's cards follow (null for all)
   * @returns {{total: number, inbox: number, sections: {key: string, title: string, rows: {s: object, text: string, prs: object[]}[]}[],
   *   counts: {needs: number, fix: number, ready: number, progress: number}, orchestratorAsks: boolean}}  each section
   *   with its `tree` too (treeOf), and `cards`, the tree flat (cardsOf)  `total`: how many sessions are the person's
   *   at all, so a first visit can be told from a quiet one; `inbox`: how many sessions the Inbox holds; `sections`
   *   leaves out an empty one; `orchestratorAsks`: their running orchestrator asks them something
   */
  function summarize(sessions, opts) {
    const { W } = opts;
    const own = mine(sessions, opts);
    const rows = Object.fromEntries(SECTIONS.map((x) => [x.key, []]));
    for (const s of own) {
      const place = placeOf(s, W);
      if (place) rows[place.key].push({ ...place, s });
    }
    // Live first in Needs you: one paused on a question waits for Resume before it can be answered.
    rows.needs.sort((a, b) => Number(W.isLive(b.s)) - Number(W.isLive(a.s)));
    // The person's orchestrator asking them something is no row (its question is its conversation's latest message),
    // but it needs them all the same: Home's word counts it.
    const orchestratorAsks = (sessions ?? []).some((s) => s.orchestrator && (opts.onePerson || W.inMine(s, opts.login)) && W.asksPerson(s) && W.isLive(s));
    const groups = W.railGroups(own);
    return {
      total: own.length,
      inbox: INBOX.reduce((n, key) => n + rows[key].length, 0),
      orchestratorAsks,
      // `rows`: a session each, which the counts, the rail's word and the moves are of; `cards`: what the Inbox draws,
      // a pull request once (treeOf joins the sessions that share one).
      sections: SECTIONS.filter((x) => rows[x.key].length).map((x) => {
        const tree = treeOf(rows[x.key], x.key, groups, W);
        return { ...x, rows: rows[x.key], tree, cards: cardsOf(tree) };
      }),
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

  // A status word's change, as Home's marks say it. A change to any other word is not news on its own: a session
  // going from working to waiting on a job, say.
  // `routine`: the churn of a session at work, which Home's chat folds (foldActivity); the rest always stands alone.
  const STATUS_LINES = {
    done: { text: 'done with its turn', routine: true },
    failed: { text: 'failed', tone: 'bad' },
    paused: { text: 'paused', routine: true },
    stopped: { text: 'stopped' },
    review: { text: 'in review', routine: true },
    starting: { text: 'starting', routine: true },
  };

  /** @returns {{text: string, tone?: string, routine?: boolean}|null}  what a session's status moving from one word to another says */
  function statusLine(before, after, W) {
    const was = W.displayStatus(before);
    const now = W.displayStatus(after);
    if (was.key === now.key) return null;
    if (now.key === 'needs-you') return { text: now.word === 'asked a question' ? 'asked a question' : 'asks you something', tone: 'wait' };
    if (now.key === 'working') return { text: was.key === 'starting' ? 'started working' : 'working again', routine: true };
    return STATUS_LINES[now.key] ?? null;
  }

  /**
   * @returns {{text: string, short: string, tone?: string}[]}  what changed on one pull request between two reads of
   *   it; `short` says it without the pull request's name, for a line that shows its chip
   */
  function prLines(before, after, label) {
    // Until both reads have it there is nothing to compare: the first read is no change.
    if (!before || !after) return [];
    const out = [];
    if (before.state !== after.state) {
      const line = {
        open: before.state === 'draft' ? { text: `marked ${label} ready for review`, short: 'marked ready for review' } : { text: `reopened ${label}`, short: 'reopened' },
        draft: { text: `turned ${label} back into a draft`, short: 'turned back into a draft' },
        queued: { text: `${label} entered the merge queue`, short: 'entered the merge queue' },
        merged: { text: `${label} merged`, short: 'merged', tone: 'done' },
        closed: { text: `${label} closed without merging`, short: 'closed without merging' },
      }[after.state];
      if (line) out.push(line);
      if (after.state === 'merged' || after.state === 'closed') return out;
    }
    if (before.review !== after.review) {
      if (after.review === 'approved') out.push({ text: `${label} approved`, short: 'approved', tone: 'done' });
      if (after.review === 'changes') out.push({ text: `changes requested on ${label}`, short: 'changes requested', tone: 'bad' });
    }
    const was = before.checks;
    const now = after.checks;
    if (now?.fail && !was?.fail) out.push({ text: `${label}: ${checksText(now)}`, short: checksText(now), tone: 'bad' });
    else if (now?.total && !now.fail && !now.pending && (was?.fail || was?.pending)) out.push({ text: `${label}: ${checksText(now)}`, short: checksText(now), tone: 'done' });
    return out;
  }

  // Every pull request of a session's, as the list gives them: `prs`, or a console from before it only `prUrl` and `pr`.
  const allPrs = (s) => (s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, pr: s.pr ?? null }] : []);

  /**
   * What changed between two lists for the person, one line each, in the order they were found.
   * @param {object[]|null} before  the list the page had
   * @param {object[]} after  the list it has now
   * @param {{W: object, login: string|null, onePerson?: boolean}} opts
   * @returns {{id: string, title: string, text: string, tone: string|null, routine: boolean, state: string,
   *   pr: {url: string, pr: object|null}|null, short: string}[]}  `routine`: churn that Home's chat folds
   *   (foldActivity); `state`: the session's status key once it moved, for the line's dot; `pr`: the pull request a
   *   line is about, for its chip, and `short`, what the line says beside that chip
   */
  function changes(before, after, opts) {
    if (!before) return [];
    const { W } = opts;
    const old = new Map(mine(before, opts).map((s) => [s.id, s]));
    const out = [];
    const say = (s, line, pr = null) => out.push({
      id: s.id, title: s.title, text: line.text, tone: line.tone ?? null, routine: line.routine === true,
      state: W.displayStatus(s).key, pr, repo: s.repo ?? null, short: line.short ?? line.text,
    });
    for (const s of mine(after, opts)) {
      const was = old.get(s.id);
      if (!was) {
        // A session that came onto the list: one just started, or one handed to the person.
        if (W.isLive(s)) say(s, { text: 'started', routine: true });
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
          const draft = pr?.state === 'draft';
          say(s, { text: draft ? `opened draft ${label}` : `opened ${label}`, short: draft ? 'opened as a draft' : 'opened' }, { url, pr: pr ?? null });
          continue;
        }
        for (const line of prLines(oldPrs.get(url), pr, label)) say(s, line, { url, pr: pr ?? null });
      }
    }
    return out;
  }

  /**
   * A run of Home's activity lines (changes), as its chat draws them between two messages: each line that is not
   * routine on its own, and each stretch of routine ones between them folded into one, unless it is a single line.
   * @template L
   * @param {(L & {routine: boolean})[]} lines  in time order
   * @returns {({line: L}|{fold: L[]})[]}
   */
  function foldActivity(lines) {
    const parts = [];
    let run = [];
    const flush = () => {
      if (run.length === 1) parts.push({ line: run[0] });
      else if (run.length) parts.push({ fold: run });
      run = [];
    };
    for (const line of lines) {
      if (line.routine) run.push(line);
      else {
        flush();
        parts.push({ line });
      }
    }
    flush();
    return parts;
  }

  /**
   * What a folded stretch's line names: its sessions, once each in the order they first moved, the first `max` of them
   * and how many more, and how many updates it holds.
   * @returns {{shown: {id: string, title: string}[], more: number, updates: number}}
   */
  function foldWords(fold, max = 3) {
    const seen = new Map();
    for (const line of fold) if (!seen.has(line.id)) seen.set(line.id, { id: line.id, title: line.title });
    const all = [...seen.values()];
    return { shown: all.slice(0, max), more: Math.max(0, all.length - max), updates: fold.length };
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

  // The panel's list of every session of the person's, under the Inbox: the rail's Mine zones, in its order, but for
  // Needs you, whose sessions are each a card of the Inbox's right above it (asksPerson is Mine's Needs you). Stopped and
  // Reviews and QA start folded, as on the rail: the rest is what is at work or waits for the next message.
  const LIST_ZONES = [
    { key: 'running', title: 'Running', folded: false },
    { key: 'idle', title: 'Idle', folded: false },
    { key: 'finished', title: 'Finished', folded: false },
    { key: 'stopped', title: 'Stopped', folded: true },
    { key: 'checks', title: 'Reviews and QA', folded: true },
  ];

  /**
   * Every session of the person's as the rail's Mine lists it on Home, in its zones but Needs you, which the Inbox's
   * cards hold: the same filter (inMine, or all of them on a console one person uses), the project the rail is filtered to, and only the latest review or QA run of
   * each pull request. Their orchestrator is in none: Home is it.
   * @param {object[]} sessions  the whole list
   * @param {{W: object, login: string|null, onePerson?: boolean, project?: string|null}} opts  `project`: the rail's
   *   project filter, null for all
   * @returns {{total: number, zones: {key: string, title: string, folded: boolean, sessions: object[]}[], tagged: boolean}}
   *   `zones` leaves out an empty one, `folded` is its default; `tagged`: the list mixes private and shared sessions, so
   *   each row says which it is, as the rail's cards do then
   */
  function listOf(sessions, { W, login, onePerson = false, project = null }) {
    const listed = W.latestPullChecks((sessions ?? []).filter((s) => onRail(s) && (onePerson || W.inMine(s, login))
      && (!project || s.project === project)));
    const checks = listed.filter(W.isPullCheck);
    const work = listed.filter((s) => !W.isPullCheck(s));
    // Live first, then the stopped ones newest first, as the rail orders Needs you and Idle.
    const stoppedLast = (list) => [...list.filter(W.isLive),
      ...list.filter((s) => !W.isLive(s)).sort((a, b) => Date.parse(b.stoppedAt ?? b.createdAt) - Date.parse(a.stoppedAt ?? a.createdAt))];
    const inZone = (key) => work.filter((s) => W.mineZone(s) === key);
    const of = {
      running: inZone('running'), idle: stoppedLast(inZone('idle')),
      finished: inZone('finished'), stopped: inZone('stopped'), checks,
    };
    return {
      total: listed.length - inZone('needs').length,
      zones: LIST_ZONES.filter((z) => of[z.key].length).map((z) => ({ ...z, sessions: of[z.key] })),
      tagged: work.some((s) => W.isPrivate(s)) && work.some((s) => !W.isPrivate(s)),
    };
  }

  /**
   * The list's zones the person folded or opened, as the browser keeps them (one JSON value by login): a zone's key to
   * true (folded) or false (open), anything else dropped, so a zone not in it has its default.
   * @param {string|null} raw  localStorage's value
   * @returns {Record<string, boolean>}
   */
  function readListFolds(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw ?? '{}');
    } catch {
      return {};
    }
    const out = {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const z of LIST_ZONES) if (typeof parsed[z.key] === 'boolean') out[z.key] = parsed[z.key];
    return out;
  }

  /** @returns {boolean}  whether a zone of the list is folded: the person's pick, else its default */
  function listFolded(folds, key) {
    return folds[key] ?? LIST_ZONES.find((z) => z.key === key)?.folded ?? false;
  }

  /**
   * @param {string|null} raw  localStorage's value as it is
   * @param {string} key  the zone toggled
   * @returns {string|null}  the value to keep, with the zone the other way round; null when every zone is at its default
   */
  function toggleListFold(raw, key) {
    const folds = readListFolds(raw);
    const zone = LIST_ZONES.find((z) => z.key === key);
    if (!zone) return Object.keys(folds).length ? JSON.stringify(folds) : null;
    const next = !listFolded(folds, key);
    if (next === zone.folded) delete folds[key];
    else folds[key] = next;
    return Object.keys(folds).length ? JSON.stringify(folds) : null;
  }

  // A session's id as ?session may name it: a plain token, never a path or anything else. The panel only shows a
  // session the list has by that id, so one that is no session's shows the Inbox.
  const ID_RE = /^[\w-]{1,64}$/;

  /**
   * Home's address with a session open in its panel, or with none: ?session=<id>, so a reload or a link shared keeps
   * it. What else the address says (?view=list, the panel as a page) stays.
   * @param {string} search  the address's query, `?view=list` or ``
   * @param {string|null} id  the session to open, null for the Inbox
   * @returns {string}  `/home?session=5747ed01`
   */
  function inboxAddress(search, id) {
    const params = new URLSearchParams(search ?? '');
    if (id) params.set('session', id);
    else params.delete('session');
    const query = params.toString();
    return `/home${query ? `?${query}` : ''}`;
  }

  /** @returns {string|null}  the session Home's address opens in its panel (?session), null for none or a malformed one */
  function openInAddress(search) {
    const id = new URLSearchParams(search ?? '').get('session');
    return id && ID_RE.test(id) ? id : null;
  }

  // The panel's width, which its divider drags. The panel and the chat each keep the least they stay usable at (the
  // panel's cards and a session's head; the chat's composer), as style.css's min-widths say; the panel starts at
  // DEFAULT, which a double-click on the divider puts back. A pane too narrow for both mins is the container query's
  // half and half, with no divider.
  const PANEL_WIDTH = { min: 300, chatMin: 320, default: 520 };
  // What the panel shows, each with a width of its own: a session's chat wants more room than the Inbox's cards.
  const PANEL_KINDS = ['inbox', 'session'];
  // An arrow on the divider moves it by this much of the pane, as a tile divider's moves 5% of its room.
  const PANEL_KEY_STEP = 0.05;

  /**
   * @param {number} pageWidth  Home's pane, chat and panel together, in px
   * @returns {{min: number, max: number}}  the panel's widths that leave both sides usable; max is never under min
   */
  function panelLimits(pageWidth) {
    const max = Math.floor((Number(pageWidth) || 0) - PANEL_WIDTH.chatMin);
    return { min: PANEL_WIDTH.min, max: Math.max(PANEL_WIDTH.min, max) };
  }

  /** @returns {number}  `width` rounded and held to panelLimits(pageWidth) */
  function clampPanel(width, pageWidth) {
    const { min, max } = panelLimits(pageWidth);
    return Math.min(max, Math.max(min, Math.round(Number(width) || PANEL_WIDTH.default)));
  }

  /**
   * The divider's keys, as a window splitter's (WAI-ARIA): ← and → move it, so ← widens the panel on its right; Home
   * gives the panel its least, End its most. Any other key is not the divider's.
   * @param {string} key  the KeyboardEvent's key
   * @param {{width: number, pageWidth: number}} at  the panel's width now and the pane's
   * @returns {number|null}  the panel's new width, or null for a key it does not take
   */
  function panelKey(key, { width, pageWidth }) {
    const { min, max } = panelLimits(pageWidth);
    const step = Math.max(1, Math.round(pageWidth * PANEL_KEY_STEP));
    if (key === 'ArrowLeft') return clampPanel(width + step, pageWidth);
    if (key === 'ArrowRight') return clampPanel(width - step, pageWidth);
    if (key === 'Home') return min;
    if (key === 'End') return max;
    return null;
  }

  /**
   * The widths the person dragged, as the browser keeps them (one JSON value by login): each kind a whole number of px
   * no less than the panel's least, anything else dropped, so a value from elsewhere puts back the default.
   * @param {string|null} raw  localStorage's value
   * @returns {{inbox?: number, session?: number}}
   */
  function readPanelWidths(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw ?? '{}');
    } catch {
      return {};
    }
    const out = {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const kind of PANEL_KINDS) {
      const w = parsed[kind];
      if (Number.isFinite(w) && w >= PANEL_WIDTH.min && w <= 10_000) out[kind] = Math.round(w);
    }
    return out;
  }

  /**
   * @param {string|null} raw  localStorage's value as it is
   * @param {'inbox'|'session'} kind
   * @param {number|null} width  the width to keep, or null for the default (a double-click)
   * @returns {string|null}  the value to keep, null when nothing is left to keep
   */
  function keepPanelWidth(raw, kind, width) {
    const widths = readPanelWidths(raw);
    if (width == null) delete widths[kind];
    else widths[kind] = Math.round(width);
    return Object.keys(widths).length ? JSON.stringify(widths) : null;
  }

  /**
   * When what a card is about last moved, for its age: a question from when it was asked (its last message, or the
   * question a session asked the one that started it), anything else from the session's last message, stop or start.
   * @returns {string|null}  an ISO time
   */
  function ageOf(s, key) {
    if (key === 'needs') return s.lastMessage?.at ?? s.askedAt ?? null;
    return s.lastMessage?.at ?? s.stoppedAt ?? s.startedAt ?? s.createdAt ?? null;
  }

  /**
   * Whether a Needs a fix card's session is on it, as a line: `The session is on it: working`, or what it is doing
   * instead, so the person can tell whether to tell it.
   */
  function onIt(s, W) {
    const { key, word } = W.displayStatus(s);
    return key === 'working' ? `The session is on it: ${word}` : `The session is not on it yet: ${word}`;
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

  return { SECTIONS, TITLES, INBOX, LIST_ZONES, PANEL_WIDTH, summarize, listOf, readListFolds, listFolded, toggleListFold, badge, inboxAddress, openInAddress, panelLimits, clampPanel, panelKey, readPanelWidths, keepPanelWidth, ageOf, onIt, changes, foldActivity, foldWords, moves, checksText, prStanding, canAnswer, fixMessage, orchestratorWords, orchestratorMark, onRail, opensHome };
});
