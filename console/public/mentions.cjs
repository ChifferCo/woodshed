// `@` a session of the person's in Chat's message box (chat.js).
//
// Typing `@` at the start of the box or after a space opens a list of the person's own sessions, the ones
// `woodshed-session list --all` gives a session of theirs: their private sessions that run or are on their way to,
// never a stopped one (a message to it would resume it), never the orchestrator, never the session the box is in. A
// pick puts `@<its name>` in the box, drawn as a chip, and Backspace at its end takes it off whole. The picks are kept
// with the draft (readPicks, keepPicks), so the box's other places (the phone's message box, Home's Answer) send them
// too. On Send each chip becomes a plain reference the agent can act on, with no conversation pasted in:
//
//   @[Todos: Slack](https://<console>/s/ed39e251) (session ed39e251, PR #565)
//
// and the person's bubble draws that reference as the chip again (parts). session/prompt.md and orchestrator.md tell
// the agent what it is.
//
// One file for the page (a script that sets `WoodshedMentions`) and the tests (required), as home.cjs is. It reads
// sessions through common.js's helpers (the `W` passed in), so a status means here what it means on the rail.
(function (root, factory) {
  const mentions = factory();
  if (typeof module === 'object' && module.exports) module.exports = mentions;
  else root.WoodshedMentions = mentions;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  // The list's words, in the order it shows them: what needs the person first.
  const STATES = [
    { key: 'needs-you', word: 'needs you' },
    { key: 'working', word: 'working' },
    { key: 'done', word: 'done' },
  ];
  // What the list offers: a session that runs, or waits in line or starts to. One stopping or stopped is left out.
  const LISTED = new Set(['queued', 'starting', 'running']);
  const RANK = new Map(STATES.map((s, i) => [s.key, i]));
  const MAX_ROWS = 50;
  const ID_RE = /^[0-9a-f]{8}$/;

  /**
   * The word for a listed session, from common.js's own (displayStatus): needs you, working or done once it runs,
   * waiting or starting before.
   * @returns {{key: string, word: string}}
   */
  function stateOf(s, W) {
    const { key } = W.displayStatus(s);
    if (key === 'needs-you') return STATES[0];
    // Waiting in line or starting: on its way to working, said as it is.
    if (key === 'queued' || s.status === 'queued') return { key: 'starting', word: 'waiting', rank: 1 };
    if (key === 'starting' || s.status !== 'running') return { key: 'starting', word: 'starting', rank: 1 };
    if (key === 'working') return STATES[1];
    return STATES[2];
  }

  /** Whether the box offers the list at all: it is one of the person's own private sessions. */
  function offered(data, W, box) {
    return Boolean(data?.login && box?.owner && W.sameLogin(box.owner, data.login));
  }

  /**
   * The sessions the list offers: the person's own private ones (`owner` is them) that are not stopped or stopping,
   * not the orchestrator and not the session the box is in, needs you first, then working and waiting, then done, the
   * latest first in each. None at all in a box that is not one of the person's own private sessions (a shared one's
   * Chat, which teammates read): their private sessions' names stay out of it.
   * @param {{sessions?: object[], login?: string}|null} data  the page's session list (GET /api/sessions)
   * @param {{id: string, owner?: string|null}|null} box  the session the box is in (an agent beside one: `<id>~agent-N~…`)
   * @returns {{id: string, title: string, state: {key: string, word: string}, pr: string|null, prUrl: string|null}[]}
   */
  function candidates(data, W, box = null) {
    const login = data?.login;
    if (!offered(data, W, box)) return [];
    const except = String(box.id).split('~')[0];
    const when = (s) => Date.parse(s.lastActiveAt ?? s.stoppedAt ?? s.startedAt ?? s.createdAt ?? '') || 0;
    return (data.sessions ?? [])
      .filter((s) => s.owner && W.sameLogin(s.owner, login) && LISTED.has(s.status) && !s.orchestrator && s.id !== except && ID_RE.test(s.id))
      .map((s) => ({ s, state: stateOf(s, W), at: when(s) }))
      .sort((a, b) => (a.state.rank ?? RANK.get(a.state.key)) - (b.state.rank ?? RANK.get(b.state.key)) || b.at - a.at)
      .map(({ s, state }) => ({ id: s.id, title: titleOf(s), state, pr: s.prUrl ? W.prNumber(s.prUrl, s.repo) : null, prUrl: s.prUrl ?? null }));
  }

  /** A session's name as a chip and a reference can carry it: one line, no brackets. */
  function titleOf(s) {
    return String(s.title || s.id).replace(/\s+/g, ' ').replace(/[[\]]/g, '').trim().slice(0, 80) || s.id;
  }

  /**
   * What is typed after `@` up to the caret, when the `@` begins a word: '' just after it, null when there is none.
   * A name has spaces, so the query may too, up to a line's end.
   * @param {string} before  the box's text up to the caret
   */
  function query(before) {
    const m = /(?:^|\s)@([^\n@]{0,40})$/.exec(before);
    return m ? m[1] : null;
  }

  /** The candidates whose name or id holds every word typed, case aside. */
  function matching(list, typed) {
    const words = String(typed ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter((c) => words.every((w) => c.title.toLowerCase().includes(w) || c.id.startsWith(w))).slice(0, MAX_ROWS);
  }

  /** The chip's text in the box. */
  function token(c) {
    return `@${c.title}`;
  }

  /**
   * Where each picked session's chip is in the box: [start, end) ranges, in order, never overlapping. A chip's text
   * edited away is no chip any more.
   * @param {string} text
   * @param {{title: string}[]} picked
   */
  function ranges(text, picked) {
    const found = [];
    // The longest first, so `@Fix login page` is one chip and not `@Fix login` with text after it.
    for (const c of [...picked].sort((a, b) => token(b).length - token(a).length)) {
      const t = token(c);
      for (let at = text.indexOf(t); at !== -1; at = text.indexOf(t, at + 1)) {
        const end = at + t.length;
        if (found.some((r) => at < r.end && end > r.start)) continue;
        found.push({ start: at, end, c });
      }
    }
    return found.sort((a, b) => a.start - b.start);
  }

  /** The chip Backspace at the caret takes off whole: the one it ends at or is inside. */
  function chipBefore(text, caret, picked) {
    return ranges(text, picked).find((r) => caret > r.start && caret <= r.end) ?? null;
  }

  /** The chip Delete at the caret takes off whole: the one it begins at or is inside. */
  function chipAfter(text, caret, picked) {
    return ranges(text, picked).find((r) => caret >= r.start && caret < r.end) ?? null;
  }

  /** The picks still in the box. */
  function kept(text, picked) {
    const there = new Set(ranges(text, picked).map((r) => r.c.id));
    return picked.filter((c) => there.has(c.id));
  }

  /**
   * The reference a chip is sent as: its name, link, id and pull request, for the agent to read or message it
   * (`woodshed-session read <id>`, `send <id>`).
   * @param {string} origin  the console's, such as `https://woodshed.example.com`
   */
  function reference(c, origin) {
    return `@[${c.title}](${origin}/s/${c.id}) (session ${c.id}${c.pr ? `, PR ${c.pr}` : ''})`;
  }

  /** The box's text as it is sent: each chip its reference. */
  function expand(text, picked, origin) {
    let out = '';
    let at = 0;
    for (const r of ranges(text, picked)) {
      out += text.slice(at, r.start) + reference(r.c, origin);
      at = r.end;
    }
    return out + text.slice(at);
  }

  const REF_RE = /@\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+\/s\/([0-9a-f]{8}))\) \(session \3(?:, PR ([^)\n]{1,60}))?\)/g;

  /**
   * A sent message as text and references, for its bubble to draw each reference as the chip it was.
   * @returns {(string|{title: string, url: string, id: string, pr: string|null})[]}
   */
  function parts(text) {
    const out = [];
    let at = 0;
    for (const m of String(text).matchAll(REF_RE)) {
      if (m.index > at) out.push(text.slice(at, m.index));
      out.push({ title: m[1], url: m[2], id: m[3], pr: m[4] ?? null });
      at = m.index + m[0].length;
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
  }

  // The picks of a draft, kept beside it (chat.js's, messageBox.js's and Home's Answer boxes share `woodshed-draft:<id>`),
  // so a reload, another session and back, or another box sends them as references too.
  const PICKS_KEY = (id) => `woodshed-draft-mentions:${id}`;

  /** The picks kept with a session's draft. @param {Storage} storage */
  function readPicks(storage, id) {
    try {
      const list = JSON.parse(storage?.getItem(PICKS_KEY(id)) || '[]');
      return Array.isArray(list) ? list.filter((c) => ID_RE.test(c?.id) && typeof c.title === 'string' && c.title) : [];
    } catch {
      return [];
    }
  }

  /** Keeps the picks still in `text` with the draft, or none. */
  function keepPicks(storage, id, text, picked) {
    try {
      const list = kept(text, picked).map(({ id: sid, title, pr }) => ({ id: sid, title, pr: pr ?? null }));
      if (list.length) storage?.setItem(PICKS_KEY(id), JSON.stringify(list));
      else storage?.removeItem(PICKS_KEY(id));
    } catch {
      // A private window keeps them for this page only.
    }
  }

  /** A draft's text as it is sent from any box: each chip kept with it, its reference. */
  function expandDraft(storage, id, text, origin) {
    return expand(text, readPicks(storage, id), origin);
  }

  return { offered, readPicks, keepPicks, expandDraft, STATES, stateOf, candidates, query, matching, token, ranges, chipBefore, chipAfter, kept, reference, expand, parts };
});
