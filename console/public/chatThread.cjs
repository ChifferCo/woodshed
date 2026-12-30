// The Chat tab's reading of a conversation (chat.js): the entries statusd reads from the agent's own record of it
// (session/sessionTranscript.mjs) made into what the thread shows. A person's messages and the agent's replies stay
// as they are; a run of tool calls between them becomes one work log, summed up in a line ("Ran 3 commands, edited 2
// files"). The agent's text is Markdown, read here into a small tree that chat.js builds with DOM calls, never as
// HTML: a reply can quote anything, a page's markup included. One file for chat.js (a script that sets
// `WoodshedChatThread`) and its test.
(function (root, factory) {
  const thread = factory();
  if (typeof module === 'object' && module.exports) module.exports = thread;
  else root.WoodshedChatThread = thread;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  // ---- Markdown, the part agents write: paragraphs, headings, lists, quotes, fenced code, tables and the inline marks.

  const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
  // `code`, **bold**, *em* or _em_, [text](url), and a bare http(s) link, whichever comes first.
  const INLINE = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\n]+?)\*(?!\w)|(?<![\w_])_([^_\n]+?)_(?![\w_])|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

  // Bold or emphasis, with what it holds read again when that is more than text: a link or code inside **…** is one
  // (`in`), as agents often write a bold link.
  function emphasis(t, v) {
    const inner = inline(v);
    return inner.length === 1 && inner[0].t === 'text' ? { t, v } : { t, v, in: inner };
  }

  /** @returns {{t: 'text'|'code'|'b'|'i'|'a', v: string, href?: string, in?: object[]}[]} */
  function inline(text) {
    const out = [];
    let last = 0;
    for (const m of String(text).matchAll(INLINE)) {
      if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) });
      if (m[1] !== undefined) out.push({ t: 'code', v: m[1] });
      else if (m[2] !== undefined || m[3] !== undefined) out.push(emphasis('b', m[2] ?? m[3]));
      else if (m[4] !== undefined || m[5] !== undefined) out.push(emphasis('i', m[4] ?? m[5]));
      else if (m[6] !== undefined) out.push(SAFE_LINK.test(m[7]) ? { t: 'a', v: m[6], href: m[7] } : { t: 'text', v: m[0] });
      else out.push({ t: 'a', v: m[8], href: m[8] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
    return out;
  }

  const FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+.-]*)/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const BULLET = /^(\s*)[-*+]\s+(.*)$/;
  const NUMBERED = /^(\s*)\d{1,3}[.)]\s+(.*)$/;
  const QUOTE = /^\s{0,3}>\s?(.*)$/;
  const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  const TABLE_ROW = /^\s*\|.*\|\s*$/;
  const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  // A row's cells, split at each pipe that is not escaped (`\|`, as GFM writes one in a cell) nor inside a code span,
  // which models often leave unescaped (`a | b`).
  function cells(line) {
    const row = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1');
    const out = [];
    let cell = '';
    let tick = 0;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '\\' && row[i + 1] === '|') {
        cell += '|';
        i++;
      } else if (ch === '`') {
        let n = 1;
        while (row[i + n] === '`') n++;
        if (!tick) tick = n;
        else if (tick === n) tick = 0;
        cell += row.slice(i, i + n);
        i += n - 1;
      } else if (ch === '|' && !tick) {
        out.push(cell);
        cell = '';
      } else cell += ch;
    }
    out.push(cell);
    return out.map((c) => inline(c.trim()));
  }

  /**
   * @returns {object[]}  blocks: {type: 'p'|'h'|'quote', inline, level?}, {type: 'code', lang, text},
   *   {type: 'ul'|'ol', items: inline[], start?: number (an 'ol' that does not start at 1),
   *     nested?: (blocks|null)[] (what is indented under each item, when any item has some)},
   *   {type: 'table', head: inline[], rows: inline[][]}, {type: 'hr'}
   */
  function markdown(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let para = [];
    const endPara = () => {
      if (para.length) blocks.push({ type: 'p', inline: inline(para.join('\n')) });
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = FENCE.exec(line);
      if (fence) {
        endPara();
        const body = [];
        // An unclosed fence runs to the end: a reply cut mid-code still shows as code.
        for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) body.push(lines[i]);
        blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
        continue;
      }
      if (!line.trim()) {
        endPara();
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) {
        endPara();
        blocks.push({ type: 'h', level: heading[1].length, inline: inline(heading[2]) });
        continue;
      }
      if (RULE.test(line)) {
        endPara();
        blocks.push({ type: 'hr' });
        continue;
      }
      if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
        endPara();
        const head = cells(line);
        const rows = [];
        for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
        i--;
        blocks.push({ type: 'table', head, rows });
        continue;
      }
      const list = BULLET.exec(line) ? 'ul' : NUMBERED.exec(line) ? 'ol' : null;
      if (list) {
        endPara();
        const re = list === 'ul' ? BULLET : NUMBERED;
        const items = [];
        // The lines indented under each item past its own marker: a list nested in it, read as markdown of its own.
        const under = [];
        const indent = re.exec(line)[1].length;
        for (; i < lines.length; i++) {
          const item = re.exec(lines[i]);
          const deeper = /^\s*/.exec(lines[i])[0].length >= indent + 2;
          if (!lines[i].trim()) {
            // A blank line inside an item: the list goes on when the next line is indented under it and nests a list
            // there, or carries on one already nested.
            let n = i + 1;
            while (n < lines.length && !lines[n].trim()) n++;
            const next = lines[n] ?? '';
            const under2 = /^\s*/.exec(next)[0].length >= indent + 2;
            if (items.length && under2 && (under.at(-1).length || BULLET.test(next) || NUMBERED.test(next))) {
              if (under.at(-1).length) under.at(-1).push('');
              continue;
            }
            break;
          }
          if (item && !deeper) {
            items.push(item[2]);
            under.push([]);
          } else if (items.length && deeper && (under.at(-1).length || BULLET.test(lines[i]) || NUMBERED.test(lines[i]))) {
            under.at(-1).push(lines[i].slice(indent + 2));
          } else if (items.length && /^\s{2,}\S/.test(lines[i])) items[items.length - 1] += `\n${lines[i].trim()}`; // a wrapped item's next line
          else break;
        }
        i--;
        // A numbered list keeps the number it started at, as the agent wrote it: a plan's steps 3 to 5 stay 3 to 5.
        const start = list === 'ol' ? Number(/\d+/.exec(line)[0]) : 1;
        const nested = under.map((u) => (u.length ? markdown(u.join('\n')) : null));
        blocks.push({ type: list, items: items.map(inline), ...(start !== 1 && { start }), ...(nested.some(Boolean) && { nested }) });
        continue;
      }
      const quote = QUOTE.exec(line);
      if (quote) {
        endPara();
        const body = [];
        for (; i < lines.length && QUOTE.test(lines[i]); i++) body.push(QUOTE.exec(lines[i])[1]);
        i--;
        blocks.push({ type: 'quote', inline: inline(body.join('\n')) });
        continue;
      }
      para.push(line);
    }
    endPara();
    return blocks;
  }

  // ---- The thread.

  // A compaction (session/sessionTranscript.mjs, the `compacted` event): the agent goes on, from a summary of what came
  // before.
  const COMPACTED = 'Conversation compacted: the agent carries on from a summary of what came before';

  // What claude writes in the person's turn when Esc cut the agent's short, and statusd writes for codex's turn_aborted
  // (session/sessionTranscript.mjs).
  const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

  // Each tool, by what it did, for the work log's line. claude's names and codex's; Grok Build's ACP kinds (execute, edit,
  // read, search, fetch, delete, move); OpenCode's tools (bash, edit, write, patch, read, glob, grep, list, webfetch, task,
  // todowrite).
  const KINDS = [
    ['command', /^(Bash|BashOutput|KillShell|shell|exec_command|local_shell|unified_exec|write_stdin|execute)$/i],
    ['edit', /^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|patch|multiedit|delete|move)$/i],
    ['read', /^(Read|view_image|NotebookRead)$/i],
    ['search', /^(Grep|Glob|LS|ToolSearch|list|search)$/i],
    ['web', /^(WebFetch|WebSearch|web_search|fetch|websearch)$/i],
    ['agent', /^(Task|Agent)$/i],
    ['plan', /^(TodoWrite|update_plan|ExitPlanMode|todoread|plan)$/i],
  ];
  const PHRASES = {
    command: (n) => `ran ${n} command${n === 1 ? '' : 's'}`,
    edit: (n) => `edited ${n} file${n === 1 ? '' : 's'}`,
    read: (n) => `read ${n} file${n === 1 ? '' : 's'}`,
    search: (n) => `searched ${n} time${n === 1 ? '' : 's'}`,
    web: (n) => `looked up ${n} page${n === 1 ? '' : 's'}`,
    agent: (n) => `started ${n} agent${n === 1 ? '' : 's'}`,
    plan: (n) => `updated the plan${n === 1 ? '' : ` ${n} times`}`,
    tool: (n) => `used ${n} other tool${n === 1 ? '' : 's'}`,
  };

  /** @returns {string}  'command', 'edit', … or 'tool' */
  function toolKind(name) {
    return KINDS.find(([, re]) => re.test(String(name)))?.[0] ?? 'tool';
  }

  /** @returns {string}  "Ran 3 commands, edited 2 files", in the order each kind first came */
  function workSummary(tools) {
    const counts = new Map();
    for (const tool of tools) {
      const kind = toolKind(tool.tool);
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    const said = [...counts].map(([kind, n]) => PHRASES[kind](n)).join(', ');
    return said ? said[0].toUpperCase() + said.slice(1) : '';
  }

  // A message another session of the person's typed in (console/sessionStarts.mjs, typedMessage): a head saying who
  // sent it and how to answer, its page's link on a line of its own, then the message, or for a long one its start and
  // the file the console saved all of it in.
  const FROM_SESSION = /^\[Message from session ([0-9a-f]{8}) "(.*?)", (which started this session|which this session started|another session of your person's)\. Answer it with: [^\n]*\]\n(?:Its page: \S+\n)?\n([\s\S]*)$/;
  const SAVED_WHOLE = /\n\n\(The whole message, (\d+) characters, is in (\S+): read all of it before you answer\.\)\s*$/;
  const RELATIONS = {
    'which started this session': 'started this session',
    'which this session started': 'started by this session',
    'another session of your person\'s': 'another session of yours',
  };

  /**
   * @returns {{id: string, title: string, relation: string, body: string, savedChars: number|null, savedPath: string|null}|null}
   *   a message typed in from another session, read back: who sent it (`relation` in the person's words), what it said
   *   (for a long one its start, `savedChars`, the length of the whole, and `savedPath`, the file in this session that
   *   holds it, which the agent reads); null for anything else
   */
  function sessionMessage(text) {
    const m = FROM_SESSION.exec(String(text ?? '').replace(/\r\n?/g, '\n'));
    if (!m) return null;
    const saved = SAVED_WHOLE.exec(m[4]);
    return {
      id: m[1], title: m[2], relation: RELATIONS[m[3]],
      body: (saved ? m[4].slice(0, saved.index) : m[4]).trim(),
      savedChars: saved ? Number(saved[1]) : null,
      savedPath: saved ? saved[2] : null,
    };
  }

  /**
   * What keys a thread's items (items()): what each is, never where it sits in the read. The read is the newest entries
   * of the record (session/sessionTranscript.mjs, MAX_ENTRIES), so once a conversation is longer every new entry drops
   * one from the front and every place moves; a key made of the entry itself stays on its item, and so do the person's
   * folds, picks and answers kept by it (chat.js). A fresh one for each read; each key is a string:
   *   `id:<id>` for an entry the record names,
   *   else `<at>:<kind>:<n>`, n its order among the items of that kind written at the same time,
   *   else, with no time, `i:<index>:<kind>`, its place in the read: the one key that moves with it.
   * @returns {(entry: {at?: string|null, id?: string|number|null}, kind: string, index: number) => string}
   */
  function itemKeys() {
    const seen = new Map();
    return (entry, kind, index) => {
      if (entry.id !== undefined && entry.id !== null && entry.id !== '') return `id:${entry.id}`;
      if (typeof entry.at !== 'string' || !entry.at) return `i:${index}:${kind}`;
      const same = `${entry.at}:${kind}`;
      const n = seen.get(same) ?? 0;
      seen.set(same, n + 1);
      return `${same}:${n}`;
    };
  }

  /**
   * The entries as the thread shows them.
   * @param {{role: string, text: string, tool?: string, error?: boolean, at: string|null}[]} entries
   * @returns {object[]}  {kind: 'user'|'assistant'|'thinking'|'note', key, text, at}, {kind: 'ask', key, questions, …},
   *   {kind: 'plan', key, text, answered, declined, at} and {kind: 'work', key, tools, failed, at}. Each key is
   *   itemKeys()'s, a string: a work log's is its first tool entry's, which stays put as entries come after it
   */
  function items(entries) {
    const out = [];
    const keyOf = itemKeys();
    entries.forEach((entry, index) => {
      if (entry.role === 'tool' && entry.questions) {
        out.push({ kind: 'ask', key: keyOf(entry, 'ask', index), questions: entry.questions, answered: !!entry.answered, declined: !!entry.error, at: entry.at });
      } else if (entry.role === 'tool' && typeof entry.plan === 'string') {
        // claude's plan, for the person to approve: shown whole, apart from the work around it.
        out.push({ kind: 'plan', key: keyOf(entry, 'plan', index), text: entry.plan, cut: entry.planCut === true, answered: !!entry.answered, declined: !!entry.error, at: entry.at });
      } else if (entry.role === 'event') {
        if (entry.event === 'thinking') out.push({ kind: 'thinking', key: keyOf(entry, 'thinking', index), text: entry.text, at: entry.at });
        else if (entry.event === 'compacted') out.push({ kind: 'note', key: keyOf(entry, 'note', index), text: COMPACTED, at: entry.at });
      } else if (entry.role === 'tool') {
        const last = out[out.length - 1];
        if (last?.kind === 'work') {
          last.tools.push(entry);
          if (entry.error) last.failed++;
          last.until = entry.at;
        } else out.push({ kind: 'work', key: keyOf(entry, 'work', index), tools: [entry], failed: entry.error ? 1 : 0, at: entry.at, until: entry.at });
      } else if (entry.role === 'user' && INTERRUPTED.test(entry.text.trim())) {
        // codex's interrupt note names the command when the turn ended at its approval, refused.
        out.push({ kind: 'note', key: keyOf(entry, 'note', index), text: entry.denied ? `Denied: ${entry.denied}` : 'Interrupted', at: entry.at });
      } else if (entry.role === 'user' || entry.role === 'assistant') {
        out.push({ kind: entry.role, key: keyOf(entry, entry.role, index), text: entry.text, at: entry.at });
      }
    });
    return out;
  }

  /**
   * The code each turn changed, from its edits' diffs (session/transcriptDiff.mjs). A turn is a message from the person
   * and everything after it up to their next one. Its files are listed once each, in the order it first touched them,
   * with every edit of that file in order and the counts summed; the list shows under the turn's last work log that
   * edited a file, which is where `key` points.
   * @param {object[]} list  items()'s answer
   * @returns {Map<string, {key: string, turn: string, files: object[], add: number, del: number, commands: boolean, cut: boolean}>}
   *   by the work log's key it shows under (items()'s, a string). turn: the key of the turn's first work log, which stays put as the turn
   *   goes on. files: {path, op: 'edit'|'add'|'delete'|'rewrite', to?, add, del, cut, edits: [{hunks, all?, cut?}]}.
   *   commands: the turn ran commands, which can change files the record does not show
   */
  function turnChanges(list) {
    const out = new Map();
    let turn = null;
    const close = () => {
      if (turn?.files.size) {
        const files = [...turn.files.values()];
        out.set(turn.key, {
          key: turn.key, turn: turn.first, files, commands: turn.commands,
          add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0), cut: files.some((f) => f.cut),
        });
      }
      turn = null;
    };
    for (const item of list) {
      if (item.kind === 'user') close();
      if (item.kind !== 'work') continue;
      turn ??= { files: new Map(), commands: false, key: null, first: item.key };
      for (const tool of item.tools) {
        if (toolKind(tool.tool) === 'command') turn.commands = true;
        for (const d of Array.isArray(tool.diffs) ? tool.diffs : []) {
          if (!d || typeof d.path !== 'string') continue;
          turn.key = item.key;
          let file = turn.files.get(d.path);
          if (!file) turn.files.set(d.path, file = { path: d.path, op: d.op, add: 0, del: 0, cut: false, edits: [] });
          // A file the turn made stays new however often it is edited after; one it deleted, or wrote whole, says so.
          else if (d.op === 'delete') file.op = 'delete';
          else if (d.op !== 'edit' && file.op !== 'add') file.op = 'rewrite';
          if (d.to) file.to = d.to;
          file.add += Number(d.add) || 0;
          file.del += Number(d.del) || 0;
          if (d.cut) file.cut = true;
          file.edits.push({ hunks: Array.isArray(d.hunks) ? d.hunks : [], ...(d.all && { all: true }), ...(d.cut && { cut: true }), ...(d.op === 'rewrite' && { rewrite: true }) });
        }
      }
    }
    close();
    return out;
  }

  const squash = (text) => String(text).replace(/\s+/g, ' ').trim();
  // How long a sent message is shown as sent before it is let go, when the record never shows it: an agent that
  // exited, or a message it took as a command.
  const PENDING_MS = 10 * 60_000;

  /**
   * The messages sent from the page that the agent's record does not hold yet, to show after the thread. One shows
   * up as a person's entry written no earlier than a little before it was sent, starting with its text (the record
   * can add to it, such as an attached file's path).
   * @param {{text: string, sentAt: number}[]} pending
   * @param {{role: string, text: string, at: string|null}[]} entries
   */
  /** A message as statusd types it (session/statusd.mjs, typeableText): CRLF made newlines, other control characters out. */
  function typeable(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  }

  // The record's text of a person's message against one sent from the page: the same, whitespace aside. Never a longer
  // one that starts the same, which a message submitted in the TUI tab can be. Only an entry the record cut short (past
  // its 8000 characters, marked …) is matched by its start.
  function sameMessage(recorded, want) {
    const got = squash(typeable(recorded));
    const pasted = got.match(/^<pasted_content id="[a-f0-9]+">/i)?.[0];
    // Claude can wrap the whole message when it receives a multiline paste from the terminal.
    const wrapped = pasted && `${pasted} ${want} </pasted_content>`;
    if (got === want || got === wrapped) return true;
    if (recorded.length !== 8001 || !recorded.endsWith('…')) return false;
    const prefix = got.slice(0, -1);
    return want.startsWith(prefix) || !!wrapped?.startsWith(prefix);
  }

  // Held by the console, or one whose answer was lost (`unconfirmed`, which may be held): neither goes by the clock, nor
  // by a message in the record that reads the same (the person may have typed the same words in the TUI tab). Only the
  // console says what became of it, by its id (reconcile): sent (`deliveredIds`), then the record settles it as any sent
  // one; or, for an unconfirmed one, not held on two reads of the session after the send, so it went in or never arrived.
  function waiting(p) {
    return p.state === 'held' || p.state === 'unconfirmed';
  }

  function stillPending(pending, entries, now = Date.now()) {
    const used = new Set();
    // The entry that settled a message is no later message's: each after it must be matched by an entry after that one,
    // on this read and the next (its `after` moves on), so one entry never settles two identical messages.
    let settledAt = null;
    const left = [];
    for (const p of pending) {
      // On the bubble itself, which the page keeps and its send() goes on updating: never a copy.
      if (settledAt && (p.after == null || Date.parse(p.after) < Date.parse(settledAt))) p.after = settledAt;
      // One the console holds waits as long as the agent's turn runs: it is let go only once the record holds it.
      // A sent one is let go ten minutes after it went in: its send, or the console's sending it later.
      // One with no id the console cannot name, so the record settles it, though never by the clock.
      if (waiting(p) && p.id) {
        left.push(p);
        continue;
      }
      // Never typed (the console said so): the same words in the record are someone else's, typed in the TUI tab. It goes
      // by the clock alone.
      if (p.state === 'refused') {
        if (now - (p.deliveredAt ?? p.sentAt) <= PENDING_MS) left.push(p);
        continue;
      }
      if (!waiting(p) && p.state !== 'in-box' && now - (p.deliveredAt ?? p.sentAt) > PENDING_MS) continue;
      const want = squash(typeable(p.text));
      // After the last message of the person's the record held when this one was sent (`after`, the session's own
      // clock): an earlier prompt that starts the same is never taken for it. A message from before `after` was kept
      // falls back on the page's clock, with room for the two clocks to differ. One sent while the record was a copy
      // kept from earlier (`stale`), not read again yet, needs both: the same words may have reached the session since.
      const byClock = (e) => !e.at || Date.parse(e.at) >= p.sentAt - 30_000;
      const byRecord = (e) => !!e.at && (p.after === null || Date.parse(e.at) > Date.parse(p.after));
      const later = (e) => (p.after === undefined ? byClock(e) : byRecord(e) && (!p.stale || byClock(e)));
      const found = entries.findIndex((e, i) => !used.has(i) && e.role === 'user' && later(e) && sameMessage(e.text, want));
      if (found === -1) {
        left.push(p);
        continue;
      }
      used.add(found);
      const at = entries[found].at;
      if (at && (!settledAt || Date.parse(at) > Date.parse(settledAt))) settledAt = at;
    }
    return left;
  }


  /** @returns {string}  "8s", "2m 05s", "1h 03m" */
  function elapsed(fromMs, now = Date.now()) {
    const s = Math.max(0, Math.floor((now - fromMs) / 1000));
    if (s < 60) return `${s}s`;
    const pad = (n) => String(n).padStart(2, '0');
    if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
    return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
  }

  /** @returns {number|null}  when the turn now running began: the newest message the person sent */
  function turnStart(entries) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].role === 'user' && entries[i].at) return Date.parse(entries[i].at);
    }
    return null;
  }

  /**
   * When the turn the Working clock counts began: the newest message the record holds, or one sent from here since that
   * the record does not hold yet (a read behind, or one that stalled), unless the console only holds it behind the turn
   * now running.
   * @param {{role: string, at: string|null}[]} entries
   * @param {{sentAt: number, state: string}[]} pending
   * @returns {number|null}
   */
  function turnSince(entries, pending) {
    const recorded = turnStart(entries);
    const sent = pending.filter((p) => p.state === 'sending' || p.state === 'sent' || p.state === 'unknown').map((p) => p.sentAt);
    const newest = sent.length ? Math.max(...sent) : null;
    if (newest !== null && (recorded === null || newest > recorded)) return newest;
    return recorded ?? (pending[0]?.sentAt ?? null);
  }

  // A turn whose record moved this recently, and ends on what the person said, a tool's call or thinking, is still running: the
  // console reads the agent's state every few seconds, the record says it sooner. One left like that for longer is an
  // agent that stopped mid-turn, which the console's state says.
  const MID_TURN_MS = 90_000;

  /**
   * @param {{entries: {role: string, text?: string}[], writtenAt: number|null}|null} record  the last answer
   * @param {number} settledAt  when the console last said the agent was not working: a record no newer than that is
   *   one it already read as over, a turn stopped by Esc among them
   * @returns {boolean}  whether the record says the agent is in the middle of a turn
   */
  function midTurn(record, settledAt = 0, now = Date.now()) {
    const last = record?.entries?.[record.entries.length - 1];
    if (!last || !record.writtenAt || record.writtenAt <= settledAt || now - record.writtenAt > MID_TURN_MS) return false;
    if (last.role === 'user' && INTERRUPTED.test(String(last.text ?? '').trim())) return false;
    // A slash command the person typed (`/compact`, `/model`), as the record marks it: claude runs it itself, and one
    // that does start a turn (a skill) says so through the console's state. A compaction is no turn of its own either.
    if (last.role === 'user' && last.command === true) return false;
    // Its thinking comes before a tool call or a reply, never at a turn's end.
    return last.role === 'user' || last.role === 'tool' || last.event === 'thinking';
  }

  /**
   * @returns {boolean}  whether the record ends on claude's note of an Esc: the turn is over, whatever the console's
   *   state still says until its next read of the agent (a few seconds after a Stop)
   */
  function endedByStop(record) {
    const last = record?.entries?.[record.entries.length - 1];
    return !!last && last.role === 'user' && INTERRUPTED.test(String(last.text ?? '').trim());
  }

  // ---- Answering from the page: claude's AskUserQuestion, and an approval the pane shows.

  /**
   * @param {{kind: 'ask', questions: {question: string, options: string[], multiSelect?: boolean}[], answered: boolean,
   *   declined: boolean}} item
   * @returns {boolean}  whether the page can answer it: still open, with options to pick (several, for a multi-select
   *   question), or an answer of the person's own
   */
  function canAnswer(item) {
    return !!item && item.kind === 'ask' && !item.answered && !item.declined && item.questions.every((q) => q.options.length > 0);
  }

  // The most an answer of the person's own holds (session/statusd.mjs, MAX_ANSWER_TEXT).
  const OWN_MAX = 1000;

  /**
   * An answer of the person's own, as it is typed into the agent's picker: one line, since an Enter there answers.
   * @param {string|undefined} text
   * @returns {string}  '' when there is nothing to send
   */
  function ownText(text) {
    return String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, OWN_MAX);
  }

  /**
   * POST /answer's body for the person's picks, once each question has an answer.
   * @param {{questions: {question: string, options: string[], multiSelect?: boolean}[]}} item
   * @param {(number|'own'|number[]|null|undefined)[]} picks  each question's: the index of the option picked, or 'own'
   *   for the person's own text; a multi-select question's, the indexes turned on
   * @param {(string|undefined)[]} [owns]  each question's own text, as typed
   * @returns {object|null}  null while a question has no answer
   */
  function answerBody(item, picks, owns = []) {
    const questions = item.questions.map((q, i) => {
      const base = { question: q.question, options: q.options, ...(Array.isArray(q.descriptions) && { descriptions: q.descriptions }) };
      const text = ownText(owns[i]);
      const index = (n) => Number.isInteger(n) && n >= 0 && n < q.options.length;
      if (q.multiSelect) {
        const on = Array.isArray(picks[i]) ? [...new Set(picks[i])].filter(index).sort((a, b) => a - b) : [];
        return on.length || text ? { ...base, multiSelect: true, picks: on, ...(text && { text }) } : null;
      }
      if (picks[i] === 'own') return text ? { ...base, text } : null;
      return index(picks[i]) ? { ...base, pick: picks[i] } : null;
    });
    return questions.every(Boolean) ? { kind: 'question', questions } : null;
  }

  /**
   * What the Needs you line says of an approval the pane shows (GET /prompt).
   * @param {{what: string|null, title: string, detail: string[]}} prompt
   * @returns {{asks: string, lines: string[]}}  asks: the agent's own question; lines: what it would run or change
   */
  function approvalText(prompt) {
    // The reason goes last, with the lines it wrapped onto: up to the command (`$ `) or the next `Label:` line.
    const detail = prompt.detail ?? [];
    const at = detail.findIndex((l) => /^Reason:/i.test(l));
    let end = at + 1;
    while (at !== -1 && end < detail.length && detail[end].trim() && !/^\$ /.test(detail[end]) && !/^[A-Z][\w ]{0,20}:/.test(detail[end])) end++;
    const reason = at === -1 ? null : detail.slice(at, end).map((l) => l.trim()).join(' ');
    // Every line, as drawn, indentation and blank lines kept: an approval the page answers is one it shows whole
    // (panePrompt.mjs, `complete`). One blank where the reason stood, none at either end.
    const lines = (at === -1 ? detail : [...detail.slice(0, at), ...detail.slice(end)])
      .filter((l, i, all) => l.trim() || (i > 0 && i < all.length - 1 && all[i - 1].trim()));
    return { asks: prompt.what ? `${prompt.what}: ${prompt.title}` : prompt.title, lines: reason ? [...lines, reason] : lines };
  }

  /**
   * The conversations a Chat tab keeps as last read, so coming back to one draws it at once: at most `max`, and the one
   * shown longest ago goes first.
   * @param {number} max
   * @returns {{get: (key: string) => object|undefined, keep: (key: string, record: object) => void, keys: () => string[]}}
   *   `keep` also makes it the one shown last
   */
  function keptRecords(max) {
    const kept = new Map();
    return {
      get: (key) => kept.get(key),
      keep(key, record) {
        kept.delete(key);
        kept.set(key, record);
        while (kept.size > max) kept.delete(kept.keys().next().value);
      },
      keys: () => [...kept.keys()],
    };
  }

  /**
   * Load earlier messages. A read of the newest entries is at most the newest 300 of the agent's record
   * (session/sessionTranscript.mjs); `…/transcript?before=<the first entry's id>` reads the ones before it. What was
   * loaded stays in the thread while the conversation is shown: each later read of the newest is joined to it by id.
   */

  /**
   * Whether the thread can go earlier: a running session's read that left older entries out, from a statusd whose entries
   * have ids (one from before them has none, and would ignore `before`), and none of its reads back said it cannot. A
   * stopped session's kept copy holds no more than it shows (shared/savedConversation.mjs).
   * @param {{partial?: boolean, saved?: boolean, entries?: {id?: string}[], noEarlier?: boolean}|null} record
   * @param {boolean} ended  the session is not running, and its Chat shows the copy it kept
   */
  function canLoadEarlier(record, ended) {
    const first = record?.entries?.[0];
    return Boolean(record?.partial) && !ended && !record.saved && !record.noEarlier && typeof first?.id === 'string' && first.id !== '';
  }

  /**
   * The thread after a read of the newest entries: the read, joined to what was loaded before it once the person loaded
   * earlier messages (`keepsEarlier`), by the read's first entry, found by its id among what is shown. The entries
   * shown before that one stay: those loaded, and those that dropped off the front of the newest read since. A read that
   * holds the whole record (not partial), or whose first entry is not among them (another conversation, or the record
   * moved on past all that was shown while the page was away), is shown as it came, and what was loaded is dropped.
   * @param {object|null} shown  the record the thread shows, or null
   * @param {{entries: object[], partial: boolean}} read  the newest entries, as the read answered them
   */
  function withNewest(shown, read) {
    if (!shown?.keepsEarlier || !read.partial || !read.entries.length) return read;
    const first = read.entries[0];
    if (typeof first.id !== 'string' || !first.id) return read;
    const at = shown.entries.findIndex((e) => e.id === first.id && e.role === first.role && e.at === first.at);
    if (at === -1) return read;
    return { ...read, entries: [...shown.entries.slice(0, at), ...read.entries], partial: shown.partial, keepsEarlier: true, noEarlier: shown.noEarlier };
  }

  /**
   * The thread after a read back from its first entry: the entries read put before it, partial while more remain.
   * @param {object} shown  the record the thread shows
   * @param {{entries: object[], partial: boolean}} read  `before`'s answer
   * @returns {{record: object, added: number}}
   */
  function withEarlier(shown, read) {
    const have = new Set(shown.entries.map((e) => e.id));
    const added = read.entries.filter((e) => typeof e.id === 'string' && e.id && !have.has(e.id));
    return { record: { ...shown, entries: [...added, ...shown.entries], partial: Boolean(read.partial), keepsEarlier: true }, added: added.length };
  }

  /**
   * Whether the plan an approval asks about is in the thread whole: the newest plan in the record, still open, and not
   * cut. Otherwise its approval is left to the TUI tab, as one too long to show is: the person approves only what they
   * read.
   * @param {object[]} list  items()'s answer
   */
  function planShownWhole(list) {
    const plan = list.findLast((item) => item.kind === 'plan');
    return Boolean(plan) && !plan.cut && !plan.answered && !plan.declined;
  }

  /**
   * What a read of the thread that threw says to the person, and whether to read again at once.
   * @param {Error} err  getJson's: the console's refusal, a network failure, or an abort (the read's own timeout, a
   *   TimeoutError; the page coming back into view, an AbortError)
   * @param {number} timeoutMs
   * @returns {{error: string|null, again: boolean}}  error null: nothing to say, the next read settles it
   */
  function readFailure(err, timeoutMs) {
    if (err?.name === 'TimeoutError') return { error: `no answer in ${Math.round(timeoutMs / 1000)} s`, again: true };
    if (err?.name === 'AbortError') return { error: null, again: true };
    // fetch's own words for a connection that failed say nothing to a person ("Failed to fetch", "Load failed").
    if (err instanceof TypeError || !err?.message) return { error: 'the console could not be reached', again: false };
    return { error: err.message, again: false };
  }

  /**
   * One run at a time: a call while one runs is kept, and run once that one ends, whatever it was about. The Chat tab's
   * reads go through it: a read asked for session B while A's is on its way runs when A's ends, rather than being
   * dropped with A's answer, which left B on "Reading the conversation…".
   * @param {() => Promise<void>} run
   * @returns {() => Promise<void>}
   */
  function oneAtATime(run) {
    let busy = false;
    let queued = false;
    return async function request() {
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      try {
        await run();
      } finally {
        busy = false;
        if (queued) {
          queued = false;
          request();
        }
      }
    };
  }

  /**
   * Why a message cannot go yet, or null: a file still uploading would be left out, and dropped with the draft. Send's
   * button and Enter both ask it, since Enter calls send itself and a disabled button does not stop it.
   * @param {{text: string, files: {name: string, path: string|null, busy?: boolean}[], sending: boolean}} draft
   * @returns {string|null}
   */
  function notReady({ text, files, sending }) {
    if (sending) return 'sending';
    const busy = files.find((f) => f.busy);
    if (busy) return `${busy.name} is still uploading: it goes with the message once it is up`;
    if (!String(text ?? '').trim() && !files.some((f) => f.path)) return 'nothing to send';
    return null;
  }

  /**
   * What a message sent from the page says under it until the agent's record holds it.
   * @param {'sending'|'sent'|'held'|'unconfirmed'|'maybe'|'unknown'|'refused'|'in-box'} state  unconfirmed: answered, but not
   *   readably, so held or sent is not known  held: the console keeps it while the agent is busy, nothing has reached it
   */
  function pendingLabel(state, agent) {
    if (state === 'sending') return 'Sending…';
    if (state === 'in-box') return `In ${agent}'s box, not sent: send or clear it in the TUI tab`;
    if (state === 'refused') return `Not sent: this session runs a Woodshed that cannot send safely. Type it in the TUI tab`;
    if (state === 'unknown') return `No answer in time: it may have gone in. Check ${agent}'s reply before sending it again`;
    if (state === 'maybe') return `Not known whether it went in: check ${agent}'s reply before sending it again`;
    if (state === 'unconfirmed') return `Sent, with no word back on whether it went in or waits: watch for ${agent}'s reply`;
    if (state === 'held') return `Not sent yet: it goes in when ${agent} is back at its prompt`;
    return `Sent, waiting for ${agent}`;
  }

  /**
   * A short tag for a message sent from the page that the record does not hold yet, and the whole sentence behind it
   * (pendingLabel), for its Why? to open. `why` is null where the tag says it all.
   * @returns {{tag: string, why: string|null}}
   */
  function pendingTag(state, agent) {
    const why = pendingLabel(state, agent);
    if (state === 'sending' || !state) return { tag: 'Sending…', why: null };
    if (state === 'sent') return { tag: why, why: null };
    if (state === 'held') return { tag: 'Held · goes in after this turn', why };
    if (state === 'in-box') return { tag: `In ${agent}'s box`, why };
    if (state === 'refused') return { tag: 'Not sent', why };
    return { tag: 'Not confirmed', why };
  }

  // Two items further apart than this have a line between them saying when the later one was written.
  const DIVIDER_GAP_MS = 30 * 60_000;
  const DAY_MS = 86_400_000;
  const dayOf = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

  /** @returns {string}  the time of day, in the reader's own clock: "09:12" */
  function clockTime(ms) {
    return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  /** @returns {string}  "Today · 09:12", "Yesterday · 18:40", "Mon, 21 Dec · 09:12" (with the year when not this one's) */
  function dayLabel(ms, now = Date.now()) {
    const days = Math.round((dayOf(now) - dayOf(ms)) / DAY_MS);
    const time = clockTime(ms);
    if (days === 0) return `Today · ${time}`;
    if (days === 1) return `Yesterday · ${time}`;
    const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
    const date = new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(!sameYear && { year: 'numeric' }) });
    return `${date} · ${time}`;
  }

  /**
   * Whether a line goes before an item written at `ms`, after one written at `prevMs` (null for the first): before
   * the first, and wherever two are more than half an hour apart or on two days.
   */
  function needsDivider(prevMs, ms) {
    if (!Number.isFinite(ms)) return false;
    if (!Number.isFinite(prevMs)) return true;
    return ms - prevMs > DIVIDER_GAP_MS || dayOf(ms) !== dayOf(prevMs);
  }

  const DOING = {
    command: 'running', edit: 'editing', read: 'reading', search: 'searching', web: 'looking up', agent: 'running an agent:', plan: 'updating the plan',
  };

  /**
   * What the turn still running is doing, for the Working line: its newest tool call, as the work log reads it, cut to
   * its first line ("running node --test …"). Null when the turn's last item is no work log (it is writing a reply).
   * @param {object[]} list  items()
   * @returns {string|null}
   */
  function doingNow(list) {
    const last = list[list.length - 1];
    if (last?.kind !== 'work') return null;
    const tool = last.tools[last.tools.length - 1];
    const kind = toolKind(tool.tool);
    const text = String(tool.text ?? '').trim();
    const line = text.split('\n')[0];
    const what = line.length > 160 ? `${line.slice(0, 160)}…` : line !== text ? `${line} …` : line;
    if (kind === 'plan') return DOING.plan;
    const verb = DOING[kind] ?? tool.tool;
    return what ? `${verb} ${what}` : verb;
  }

  /**
   * How long the page waits on a send: longer than the console waits on statusd typing it (console/fleet.mjs,
   * sendTimeoutMs), since statusd types a long claude message a run at a time.
   */
  function sendTimeoutMs(text) {
    const steps = Math.ceil(text.length / 50) + text.split('\n').length;
    return 15_000 + steps * 60;
  }


  /** @returns {string|null}  when the last message of the person's in the record was written, by the session's clock */
  function lastUserAt(entries) {
    for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {
      if (entries[i].role === 'user' && entries[i].at) return entries[i].at;
    }
    return null;
  }


  /**
   * The page's own bubbles against what the console says of the messages it held, each by the page's id for it: one in
   * `deliveredIds` has gone in (sent from now, kept with its send time); the one `leftInBox` names sits in the agent's box
   * unsent; one that sat there is let go once the box is empty again (sent from the TUI tab, which the record shows, or
   * cleared). Only a positive word on a bubble's own id moves it, which an older read of the session never holds.
   * Changed on the bubbles themselves.
   * @param {{id?: string, state: string}[]} pending
   * @param {{deliveredIds?: string[], leftInBox?: {id: string|null}|null, unknownIds?: string[], heldIds?: string[]}} session  heldIds: the messages the console holds now  refusedIds: held ones the session could not take safely, never typed  unknownIds: held ones
   *   whose send got no answer in time, which may have gone in
   * @returns {{pending: object[], changed: boolean}}
   */
  function reconcile(pending, session = {}, now = Date.now()) {
    const { deliveredIds = [], leftInBox = null, unknownIds = [], refusedIds = [], heldIds = [] } = session;
    let changed = false;
    const left = [];
    for (const p of pending) {
      const listed = Boolean(p.id) && heldIds.includes(p.id);
      // An answer lost on the way, or a read that came late, for a message the console holds: held, then, and waiting
      // for its turn.
      if (listed && (p.state === 'unconfirmed' || p.state === 'sent' || p.state === 'maybe')) {
        p.state = 'held';
        delete p.deliveredAt;
        changed = true;
      }
      if (listed) p.unlistedReads = 0;
      else if (waiting(p) && p.id && session.heldIds && p.lastRead !== session) {
        // Not held, on a read of the session (each a new object): the first may have been asked for before the console
        // took the send, the second was asked for after the first arrived, so after it. Not held then: sent, or never
        // arrived, whether or not `deliveredIds` (the last 20) still names it; the record settles it, or ten minutes do.
        p.lastRead = session;
        p.unlistedReads = (p.unlistedReads ?? 0) + 1;
        if (p.unlistedReads >= 2 && ![deliveredIds, unknownIds, refusedIds].some((ids) => ids.includes(p.id)) && leftInBox?.id !== p.id) {
          // The console let go of it, and none of its lists (the last 20 of each) names it: it went in, or was refused or
          // never arrived, which is not known. Said so, and settled by the record if it went in.
          p.state = 'maybe';
          p.deliveredAt = now;
          changed = true;
        }
      }
      if (p.id && leftInBox?.id === p.id) {
        if (p.state !== 'in-box') {
          p.state = 'in-box';
          changed = true;
        }
      } else if (p.state === 'in-box') {
        changed = true;
        continue;
      } else if (waiting(p) && p.id && deliveredIds.includes(p.id)) {
        p.state = 'sent';
        p.deliveredAt = now;
        changed = true;
      } else if (waiting(p) && p.id && unknownIds.includes(p.id)) {
        // The console's send got no answer in time: it may have gone in, and is not sent again. The bubble says so, and
        // goes when the record shows it, or ten minutes on.
        p.state = 'unknown';
        p.deliveredAt = now;
        changed = true;
      } else if (waiting(p) && p.id && refusedIds.includes(p.id)) {
        // The session came back on a statusd that types blind: never typed. The bubble says so, for ten minutes.
        p.state = 'refused';
        p.deliveredAt = now;
        changed = true;
      }
      left.push(p);
    }
    return { pending: left, changed };
  }

  /**
   * Whether a failed send was the console's own refusal, given with its reason, and so typed nothing (unless `typed`).
   * Anything else (no answer in time, the connection lost, a proxy's page, a reply cut off) may have come after it went in.
   * @param {{name?: string, status?: number, answered?: boolean}} err  as common.js's postJson throws it
   */
  function consoleRefused(err) {
    return err?.name !== 'TimeoutError' && err?.name !== 'AbortError' && typeof err?.status === 'number' && err.answered === true;
  }

  /**
   * What the phone's message box (messageBox.js) does with a send's outcome: whether its draft goes, and what it says.
   * The draft stays only when nothing reached the agent for sure (the console's own refusal); anything that may have gone
   * in leaves it, so a second Send cannot type it twice.
   * @param {{answer?: object|null, err?: object|null, agent: string}} outcome
   * @returns {{clear: boolean, toast: string}}
   */
  function boxSendOutcome({ answer = null, err = null, agent }) {
    if (err) {
      if (consoleRefused(err) && !err.typed) return { clear: false, toast: `Not sent: ${err.message}` };
      if (err.typed) return { clear: true, toast: `Not sent: ${err.message}` };
      return { clear: true, toast: `No answer: it may have gone in. Check ${agent}'s screen before sending it again` };
    }
    if (answer?.ok !== true) return { clear: true, toast: `Sent, with no word back on whether it went in or waits: watch ${agent}'s screen` };
    if (answer.held) return { clear: true, toast: `Not sent yet: it goes in when ${agent} is back at its prompt` };
    if (answer.unknown) return { clear: true, toast: `No answer in time: it may have gone in. Check ${agent}'s screen before sending it again` };
    return { clear: true, toast: 'Sent' };
  }

  return { itemKeys, canLoadEarlier, withNewest, withEarlier, pendingTag, clockTime, dayLabel, needsDivider, doingNow, sessionMessage, turnSince, planShownWhole, readFailure, boxSendOutcome, consoleRefused, reconcile, typeable, lastUserAt, sendTimeoutMs, pendingLabel, notReady, keptRecords, oneAtATime, markdown, inline, items, toolKind, workSummary, turnChanges, stillPending, elapsed, turnStart, midTurn, endedByStop, canAnswer, answerBody, ownText, approvalText };
});
