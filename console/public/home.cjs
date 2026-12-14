// Home (/home): what needs the person, worked out from the session list the page already has, with no model call. Two
// things live here, both plain functions over the list as GET /api/sessions and its live stream give it:
//
// - summarize: the person's sessions sorted into Needs you, Needs a fix, Ready to merge and In progress, each session
//   once, in the first of those that holds it. The rail's Home entry counts the same summary. In progress and All
//   sessions put their ended sessions apart (folds), for the panel's folded Stopped group.
//   Each section also has a `tree`, its rows as the rail nests them (W.railGroups): under the session they were
//   started from, with sessions that share a pull request made one row.
// - changes: what moved between two lists, as one line each (asks you something, checks passed, opened draft PR
//   #26700), which Home draws as quiet marks in its orchestrator's chat. The console keeps no log of them: the page
//   writes them down as the lists come in.
// - What a person does from a row (canAnswer, fixMessage), and the words for their orchestrator's state (orchestratorWords),
//   whose conversation fills Home's left column.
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
   *   their orchestrator (console/orchestrator.mjs), whose conversation Home holds itself: a row and marks of what moved for it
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
    // Not read from GitHub yet, as a pull request just opened is for a minute: nothing is said of it until GitHub
    // answers, since nothing is known yet (its chip says so on hover).
    if (!pr) return { key: 'progress', text: '' };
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
      // console paused on it says so, and that Resume, which comes before the answer, is in its Chat.
      // Out of memory or not answering says that, not what its agent said before it.
      const said = (s.memory?.word ? s.memory.said : s.lastMessage?.text)?.replace(/\s+/g, ' ').trim();
      const asked = W.displayStatus(s).word === 'asked a question';
      const text = !W.isLive(s) ? `Paused on its question${said ? `: ${said}` : '. Open its chat to resume it and answer.'}`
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

  /**
   * Whether a session goes in the panel's folded Stopped group: it ended (stopped, failed, merged, deleted) and has
   * nothing for the person to act on. A live one never does, nor a paused one, which picks up again by itself when sent
   * a message, nor one in Needs you, Needs a fix or Ready to merge, which are the person's to act on.
   * @param {string|null} key  its place on Home (placeOf), null for none
   */
  function folds(s, key, W) {
    if (W.isLive(s) || key === 'needs' || key === 'fix' || key === 'ready') return false;
    const { key: status, word } = W.displayStatus(s);
    return !(status === 'paused' && word === 'paused');
  }

  /**
   * A tree's top nodes split in two: those that stay in the list, and those that fold into its Stopped group (a row
   * whose sessions all fold). A stopped session never nests nor has a row under it (W.railGroups nests live ones
   * alone), so a node with kids always stays.
   * @returns {{tree: object[], stopped: object[]}}
   */
  function foldTree(tree, keyOf, W) {
    const folded = (node) => Boolean(node.row) && !node.kids.length && [node.row.s, ...node.row.also].every((s) => folds(s, keyOf(s), W));
    return { tree: tree.filter((n) => !folded(n)), stopped: tree.filter(folded) };
  }

  /**
   * @param {object[]} sessions  the whole list
   * @param {{W: object, login: string|null, onePerson?: boolean}} opts  `onePerson`: every session is the person's
   * @returns {{total: number, all: {rows: object[], tree: object[], stopped: object[]}, sections: {key: string, title: string, rows: {s: object, text: string, prs: object[]}[]}[],
   *   counts: {needs: number, fix: number, ready: number, progress: number}, orchestratorAsks: boolean}}  each section
   *   with its `tree` too (treeOf), less the nodes that fold, which are its `stopped` (foldTree)  `total`: how
   *   many sessions are the person's at all, so a first visit can be told from a quiet one; `sections` leaves out an
   *   empty one; `orchestratorAsks`: their running orchestrator asks them something
   */
  function summarize(sessions, opts) {
    const { W } = opts;
    const own = mine(sessions, opts);
    const rows = Object.fromEntries(SECTIONS.map((x) => [x.key, []]));
    const places = new Map(own.map((s) => [s.id, placeOf(s, W)]));
    const keyOf = (s) => places.get(s.id)?.key ?? null;
    for (const s of own) {
      const place = places.get(s.id);
      if (place) rows[place.key].push({ s, text: place.text, prs: place.prs });
    }
    // Live first in Needs you: one paused on a question waits for Resume before it can be answered.
    rows.needs.sort((a, b) => Number(W.isLive(b.s)) - Number(W.isLive(a.s)));
    // The person's orchestrator asking them something is no row (its question is its conversation's latest message),
    // but it needs them all the same: Home's word counts it.
    const orchestratorAsks = (sessions ?? []).some((s) => s.orchestrator && (opts.onePerson || W.inMine(s, opts.login)) && W.asksPerson(s) && W.isLive(s));
    const groups = W.railGroups(own);
    // Every session of the person's, for the panel's All sessions: its place on Home where it has one, else its status
    // word, in the list's order.
    const allRows = own.map((s) => {
      const place = places.get(s.id);
      if (place) return { s, text: place.text, prs: place.prs };
      const { word } = W.displayStatus(s);
      return { s, text: `${word.charAt(0).toUpperCase()}${word.slice(1)}`, prs: W.shownPrs(s) };
    });
    return {
      total: own.length,
      all: { rows: allRows, ...foldTree(treeOf(allRows, 'all', groups, W), keyOf, W) },
      orchestratorAsks,
      // `rows`: a session each, which the counts, the rail's word and the moves are of; `tree`: what the page draws.
      // Only In progress folds: the other three are what the person acts on.
      sections: SECTIONS.filter((x) => rows[x.key].length).map((x) => {
        const tree = treeOf(rows[x.key], x.key, groups, W);
        return { ...x, rows: rows[x.key], ...(x.key === 'progress' ? foldTree(tree, keyOf, W) : { tree, stopped: [] }) };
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

  return { SECTIONS, TITLES, summarize, folds, badge, changes, moves, checksText, prStanding, canAnswer, fixMessage, orchestratorWords, orchestratorMark, onRail, opensHome };
});
