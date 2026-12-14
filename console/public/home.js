// Home's pane (/home), beside the rail: what needs the person, at a glance, kept current as the list changes. A summary
// grouped as Needs you, Needs a fix, Ready to merge and In progress (home.cjs, summarize), and on the right the Live
// column: one line per change, newest first (home.cjs, changes), written down here as the lists come in, so it holds
// what happened while the page was open, wherever in the console it was. Nothing here calls a model.
//
// Under the summary, the person's orchestrator (console/orchestrator.mjs): its status on the head (GET
// /api/my/orchestrator), with Resume when it is stopped, and its conversation, which is its own Chat (chat.js) in Home's
// column: what is sent there goes to it, as from its page. Off, Home says where to turn it on and holds no conversation.
//
// A row acts on its own session, straight from here and never through the orchestrator: Open; on a stopped one that can
// start again, Resume (the rail's own button, handed in by session.js as `resume`); a Needs you row whose session runs
// has an Answer box, and a Needs a fix row Tell it to fix, which sends it fixed words (home.cjs, fixMessage). Both
// send as the session's own message box does (POST /api/sessions/<id>/send), with its checks and its outcomes.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const Home = window.WoodshedHome;
  // The most lines the Live column keeps: it is what happened while the page was open, not a history.
  const MAX_LINES = 200;
  // A line this new is tinted, so what just happened stands out from the rest.
  const FRESH_MS = 60_000;
  // How long a row that changed group says where it came from.
  const MOVED_MS = 2 * 60_000;
  // The tint and the marks are redrawn this often while Home shows, so they go when their time is up.
  const TICK_MS = 10_000;

  // The orchestrator's status is read again this often while Home shows, as My settings reads its Right now.
  const ORCH_MS = 30_000;
  // Tell it to fix shows `fixing…` until the row leaves Needs a fix, or this long, after which it can be told again.
  const FIXING_MS = 20 * 60_000;
  // The same draft as the session's own Chat and message box: an answer begun here is in its box on its page.
  const DRAFT_KEY = (id) => `woodshed-draft:${id}`;
  const MY_SETTINGS = '/settings#my-orchestrator';

  function readDraft(id) {
    try {
      return window.sessionStorage.getItem(DRAFT_KEY(id)) || '';
    } catch {
      return '';
    }
  }
  function keepDraft(id, text) {
    try {
      if (text) window.sessionStorage.setItem(DRAFT_KEY(id), text);
      else window.sessionStorage.removeItem(DRAFT_KEY(id));
    } catch {
      // A private window keeps the draft for this page only.
    }
  }

  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  // A group's name in a moved row's mark: In progress's without its `· nothing for you yet`.
  const groupName = (key) => Home.TITLES[key].split(' ·')[0];

  /**
   * @param {{resume?: (s: object, opts: {small: boolean}) => Element|null, navigate?: (href: string) => void,
   *   refresh?: () => void, orchestratorChanged?: () => void}} [opts]  session.js's: `resume`, the rail's own Resume
   *   button for a session that can start again, or null (`small` for a compact In progress row), so it does on Home
   *   what it does on the rail; a move within the page; a new read of the list (after the orchestrator's Resume); and a
   *   redraw of the rail, whose Home entry carries the orchestrator's mark (orchestratorMark), once its status is read
   */
  function createHome({ resume = () => null, navigate = (href) => { window.location.href = href; }, refresh = () => {}, orchestratorChanged = () => {} } = {}) {
    const lines = [];
    let groups = null;
    const moved = new Map();
    let last = null;
    let timer = 0;
    // Each Live line's element, kept once drawn: a new line is put in above them, never the list drawn again, so a
    // screen reader reads out only the new line, not the whole column at every tick.
    const drawn = new Map();
    // What the summary showed last: it is drawn again only when that changes, so the keyboard's place on an Open or a
    // name is not lost at every tick and every list.
    let shownKey = null;
    // Whether the groups compared with came from the list kept from the last visit.
    let baseKept = false;

    const live = h('ol', { class: 'home-lines', 'aria-live': 'polite' });
    const quiet = h('p', { class: 'home-quiet' }, 'Nothing has changed since this page opened. A line shows here each time one of your sessions moves.');
    const summary = h('div', { class: 'home-summary' });
    const count = h('span', { class: 'home-count' });
    // The orchestrator: its status on the head, and under the summary its conversation, or a line saying why there is
    // none. Hidden until GET /api/my/orchestrator answers, and for good on a console that has none.
    const orchLine = h('p', { class: 'home-orch', hidden: true });
    const talkNote = h('p', { class: 'home-talk-note', hidden: true });
    const talk = h('section', { class: 'home-talk', 'aria-label': 'Your orchestrator', hidden: true }, talkNote);
    const el = h('div', { class: 'home-page', hidden: true },
      h('section', { class: 'home-main', 'aria-labelledby': 'home-title' },
        h('a', { class: 'home-back', href: '/' }, '‹ Sessions'),
        h('div', { class: 'home-head' }, h('h1', { class: 'title', id: 'home-title' }, 'Home'), count, orchLine),
        summary,
        talk),
      h('aside', { class: 'home-live', 'aria-label': 'Live' },
        h('h2', { class: 'home-live-head' }, 'Live'),
        quiet,
        live));

    /**
     * Writes down what moved between the list the page had and the one it has now. Called on every new list, whether
     * Home shows or not, so the Live column has what happened while another page was open.
     */
    function note(before, after, opts) {
      const at = Date.now();
      const found = Home.changes(before, after, { W, ...opts });
      // Newest first, and the lines of one list in the order they were found.
      lines.unshift(...found.map((line) => ({ ...line, at })));
      lines.splice(MAX_LINES);
      if (found.length && !el.hidden) drawLines();
    }

    function chips(row) {
      return row.prs.map(({ url, pr, runs }) => W.prChip({ prUrl: url, pr, runs, branch: row.s.branch, repo: row.s.repo }, { asLink: true }));
    }

    function movedMark(id) {
      const mark = moved.get(id);
      if (!mark || Date.now() - mark.at >= MOVED_MS) return null;
      return h('span', { class: 'home-moved' }, `moved from ${groupName(mark.from)} · ${clock(mark.at)}`);
    }

    // ---- Acting from a row: each goes to the row's own session, as its message box sends.

    // Each Needs you row's Answer box, kept across redraws by session, so what is typed in it is never lost to one.
    const answerBoxes = new Map();
    // The sessions with a message on its way from here: one session's send never holds another's.
    const sending = new Set();
    // The Needs a fix rows told to fix, by session: {at, url}, until the row leaves the group or FIXING_MS passes.
    const fixing = new Map();

    /**
     * Sends a message to a session from Home, as messageBox.js does, and says how it went.
     * @returns {Promise<boolean>}  whether it is out of the box: sent, held or maybe in (chatThread.cjs, boxSendOutcome)
     */
    async function sendTo(s, text) {
      const agent = W.agentOf(s);
      let outcome;
      try {
        const answer = await W.postJson(`/api/sessions/${s.id}/send`, { text }, { signal: AbortSignal.timeout(window.WoodshedChatThread.sendTimeoutMs(text)) });
        outcome = window.WoodshedChatThread.boxSendOutcome({ answer, agent });
      } catch (err) {
        outcome = window.WoodshedChatThread.boxSendOutcome({ err, agent });
      }
      W.shell?.toast(outcome.toast === 'Sent' ? `Sent to ${s.title}` : outcome.toast, { ms: outcome.toast === 'Sent' ? undefined : 6000 });
      return outcome.clear;
    }

    function answerBox(s, { screen }) {
      let box = answerBoxes.get(s.id);
      if (!box) {
        const id = s.id;
        const label = `Answer ${s.title}`;
        const field = h('textarea', {
          class: 'field home-answer-field', rows: '1', placeholder: `Answer ${W.agentOf(s)}`, 'aria-label': label,
          oninput: () => { keepDraft(id, field.value); W.fitField?.(field, 160); },
          onkeydown: (e) => {
            // Enter sends and Shift+Enter makes a new line, as in Chat; a phone's Return is a new line.
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing || window.matchMedia('(max-width: 720px)').matches) return;
            e.preventDefault();
            send();
          },
        });
        const button = h('button', { type: 'button', class: 'btn btn-sm btn-plain home-answer-send', onclick: () => send() }, 'Send');
        const note = h('p', { class: 'home-answer-note', hidden: true });
        async function send() {
          const text = window.WoodshedChatThread.typeable(field.value.trim());
          if (!text || sending.has(id)) return;
          const session = box.session;
          sending.add(id);
          button.disabled = true;
          field.value = '';
          keepDraft(id, '');
          const clear = await sendTo(session, text);
          // A refusal that typed nothing gives the words back, before anything written since, as the message box does.
          if (!clear) {
            field.value = field.value.trim() ? `${text}\n\n${field.value}` : text;
            keepDraft(id, field.value);
          }
          sending.delete(id);
          button.disabled = false;
          refresh();
        }
        field.value = readDraft(id);
        box = { el: h('div', { class: 'home-answer' }, h('div', { class: 'home-answer-line' }, field, button), note), field, note, session: s };
        answerBoxes.set(id, box);
      }
      box.session = s;
      // A choice or an approval on its screen is answered there: a message sent now waits until it is.
      box.note.hidden = !screen;
      box.note.textContent = screen ? 'It shows a choice on its screen: Open it to pick one. A message sent here goes in after that.' : '';
      return box.el;
    }

    function fixButton(row) {
      const s = row.s;
      const entry = row.prs[0];
      const telling = fixing.get(s.id);
      if (telling && Date.now() - telling.at < FIXING_MS) return h('span', { class: 'home-fixing', role: 'status' }, 'fixing…');
      const number = entry && W.prNumber(entry.url, s.repo);
      const label = number?.startsWith('#') ? `PR ${number}` : number;
      const text = entry && window.WoodshedHome.fixMessage(entry, label);
      if (!text || s.status !== 'running') return null;
      const button = h('button', {
        type: 'button', class: 'btn btn-plain home-fix', title: text, 'aria-label': `Tell ${s.title} to fix ${label}`,
        onclick: async () => {
          if (sending.has(s.id)) return;
          sending.add(s.id);
          button.disabled = true;
          const clear = await sendTo(s, text);
          sending.delete(s.id);
          if (clear) fixing.set(s.id, { at: Date.now(), url: entry.url });
          else button.disabled = false;
          shownKey = null;
          if (last) update({ data: last });
          refresh();
        },
      }, 'Tell it to fix');
      return button;
    }

    // A row's names: its session's, then each other session that shares its pull request, a link each.
    function titlesOf(row) {
      return [h('a', { class: 'home-row-title', href: `/s/${row.s.id}` }, row.s.title),
        ...(row.also ?? []).flatMap((o) => [h('span', { class: 'home-row-and', 'aria-hidden': 'true' }, '·'), h('a', { class: 'home-row-title', href: `/s/${o.id}` }, o.title)])];
    }

    // `5 of 6 sessions`: how many of a group's sessions are in this section, against the rail's count of them.
    function groupCount(group) {
      return group && h('span', { class: 'home-group-count' }, `${group.shown} of ${group.total} ${group.total === 1 ? 'session' : 'sessions'}`);
    }

    function rowOf(row, key, group = null) {
      const mark = movedMark(row.s.id);
      const href = `/s/${row.s.id}`;
      const cls = `home-row${key === 'progress' ? ' is-compact' : ''}${mark ? ' is-moved' : ''}`;
      if (key === 'progress') {
        return h('li', { class: cls, 'data-session': row.s.id },
          chips(row),
          titlesOf(row),
          groupCount(group),
          h('span', { class: 'home-row-text' }, row.text),
          mark,
          resume(row.s, { small: true }));
      }
      const answering = key === 'needs' ? Home.canAnswer(row.s, W) : null;
      return h('li', { class: `${cls}${answering ? ' is-answer' : ''}`, 'data-session': row.s.id },
        h('div', { class: 'home-row-body' },
          h('div', { class: 'home-row-top' }, chips(row), titlesOf(row), groupCount(group)),
          h('p', { class: 'home-row-text', title: row.text }, row.text),
          mark),
        h('div', { class: 'home-actions' },
          resume(row.s, { small: false }),
          key === 'fix' && fixButton(row),
          h('a', { class: 'btn btn-plain home-open', href, 'aria-label': `Open ${row.s.title}` }, 'Open')),
        answering && answerBox(row.s, answering));
    }

    // A session no row of the section is for, with rows of its under it: its name, a link to it, and its count.
    function headOf(s, group) {
      return h('li', { class: 'home-row is-head', 'data-session': s.id },
        h('a', { class: 'home-row-title', href: `/s/${s.id}` }, s.title),
        groupCount(group));
    }

    // A node of the section's tree (home.cjs, treeOf): its row or head, then its rows under it, indented as the rail's.
    function nodeOf(node, key) {
      const s = node.row?.s ?? node.head;
      const self = node.row ? rowOf(node.row, key, node.group) : headOf(node.head, node.group);
      if (!node.kids.length) return self;
      return [self, h('li', { class: 'home-kids' },
        h('ol', { class: 'home-rows home-sub', 'aria-label': `Started from ${s.title}` }, node.kids.map((k) => nodeOf(k, key))))];
    }

    // The tree's shape, for the key below: who is under whom, and who shares a row.
    const shapeOf = (nodes) => nodes.map((n) => [n.row ? [n.row.s.id, ...n.row.also.map((o) => [o.id, o.title])] : ['head', n.head.id, n.head.title], n.group, shapeOf(n.kids)]);

    // Everything the summary shows, as one string, to tell whether it changed since it was drawn.
    function summaryKey(sum) {
      const now = Date.now();
      return JSON.stringify([sum.total, sum.counts, sum.orchestratorAsks, sum.sections.map((section) => [section.key, shapeOf(section.tree ?? []), section.rows.map((row) => [
        row.s.id, row.s.title, row.text, row.s.status, row.s.state, fixing.has(row.s.id), row.prs.map(({ url, pr, runs }) => [url, pr, runs]),
        moved.has(row.s.id) && now - moved.get(row.s.id).at < MOVED_MS ? moved.get(row.s.id) : null])])]);
    }

    function drawSummary(sum) {
      const key = summaryKey(sum);
      if (key === shownKey) return;
      shownKey = key;
      // The keyboard's place, an Open, a name or an Answer box, is put back on the same session's, where it still is: an
      // Answer box is the same element, so where its caret was too. Read before any row is built: building one moves its
      // Answer box into the new row, out of the page, which takes the focus with it.
      const focused = typeof document !== 'undefined' && summary.contains?.(document.activeElement) ? document.activeElement : null;
      const place = focused && { id: focused.closest?.('[data-session]')?.dataset.session, cls: focused.className, caret: [focused.selectionStart, focused.selectionEnd] };
      const badge = Home.badge(sum);
      count.className = `home-count${badge ? ` is-${badge.tone}` : ''}`;
      count.textContent = badge?.text ?? '';
      if (!sum.total) {
        summary.replaceChildren(h('div', { class: 'home-first' },
          h('p', { class: 'home-first-lead' }, 'Home keeps track of your sessions, so you don’t have to open each one.'),
          h('ol', { class: 'home-first-steps' },
            h('li', null, h('b', null, 'What needs you comes first.'), ' A session asking you something, a pull request ready to merge, a check that fails.'),
            h('li', null, h('b', null, 'The rest waits below.'), ' Drafts and sessions at work, a line each.'),
            h('li', null, h('b', null, 'Live says what just moved.'), ' A line for each change, newest first, without opening a session.')),
          h('p', { class: 'home-first-start' }, h('a', { class: 'btn btn-plain', href: '/?new=1' }, 'New session'), ' Your first session shows here once it starts.')));
        return;
      }
      const parts = [];
      if (!sum.counts.needs && !sum.orchestratorAsks && !sum.counts.fix && !sum.counts.ready) {
        const working = sum.counts.progress;
        parts.push(h('div', { class: 'home-clear' },
          h('p', { class: 'home-clear-head' }, h('span', { class: 'home-ok', 'aria-hidden': 'true' }, '✓'), ' Nothing needs you'),
          h('p', { class: 'home-clear-sub' }, `${working ? `${working === 1 ? 'One session is' : `${working} sessions are`} at work.` : 'None of your sessions is at work.'} This page changes as soon as one needs you.`)));
      }
      if (sum.sections.length) {
        parts.push(h('div', { class: 'home-card' }, sum.sections.map((section) => h('section', { class: `home-group is-${section.key}` },
          h('h2', { class: 'home-group-head' }, h('span', null, section.title), h('span', { class: 'count' }, section.rows.length)),
          h('ol', { class: 'home-rows' }, (section.tree ?? section.rows.map((row) => ({ row, kids: [] }))).map((node) => nodeOf(node, section.key)))))));
      }
      summary.replaceChildren(...parts);
      // A box whose row left Needs you is forgotten, its draft kept for its session's own box.
      const shown = new Set(sum.sections.find((x) => x.key === 'needs')?.rows.map((row) => row.s.id) ?? []);
      for (const id of answerBoxes.keys()) if (!shown.has(id)) answerBoxes.delete(id);
      if (place?.id) {
        const again = summary.querySelector(`[data-session="${place.id}"] [class="${place.cls}"]`);
        again?.focus();
        if (again && typeof place.caret[0] === 'number') again.setSelectionRange?.(...place.caret);
      }
    }

    function lineOf(line) {
      return h('li', { class: 'home-line' },
        h('time', { class: 'home-line-at', datetime: new Date(line.at).toISOString() }, clock(line.at)),
        h('span', { class: 'home-line-body' },
          h('a', { class: 'home-line-who', href: `/s/${line.id}` }, line.title), ' ',
          h('span', { class: `home-line-what${line.tone ? ` is-${line.tone}` : ''}` }, line.text)));
    }

    function drawLines() {
      const now = Date.now();
      quiet.hidden = lines.length > 0;
      const kept = new Set(lines);
      for (const [line, li] of drawn) {
        if (kept.has(line)) continue;
        li.remove();
        drawn.delete(line);
      }
      // The lines not drawn yet are the newest, at the top: put in above the rest, in their order.
      const fresh = lines.filter((line) => !drawn.has(line));
      for (const line of [...fresh].reverse()) {
        const li = lineOf(line);
        drawn.set(line, li);
        live.prepend(li);
      }
      for (const [line, li] of drawn) li.classList.toggle('is-fresh', now - line.at < FRESH_MS);
    }

    /**
     * Takes the list the page has now, and draws it while Home shows. Called on every list, shown or not: it keeps each
     * row's group between lists, so a row that moved group while another page was open is marked too.
     * @param {{data: object, summary?: object, kept?: boolean}} args  `summary`: home.cjs's for this list, when the page
     *   has it already; `kept`: the list is the one kept from the last visit (session.js readLast), so what changed
     *   between it and the next is no move to mark, as the Live column says nothing of it either
     */
    function update({ data, summary = null, kept = false }) {
      const sum = summary ?? Home.summarize(data.sessions, { W, login: data.login, onePerson: data.onePerson === true });
      const sameList = data === last;
      last = data;
      const { now, moved: found } = Home.moves(baseKept && !sameList ? null : groups, sum);
      if (!sameList) baseKept = kept;
      groups = now;
      for (const move of found) moved.set(move.id, { from: move.from, at: Date.now() });
      // Told to fix: done telling once its row left Needs a fix, or once the wait is up and it can be told again.
      for (const [id, telling] of fixing) if (now.get(id) !== 'fix' || Date.now() - telling.at >= FIXING_MS) fixing.delete(id);
      orchSession = orchestratorOf(data);
      // Its session moved on the list (started, stopped, began or ended a turn): its status is read again, shown or not,
      // so the head and the rail's mark follow without waiting for the next half minute.
      const asked = orchSession ? `${orchSession.id}|${orchSession.status}|${orchSession.state}` : '';
      if (asked !== orchAsked) {
        const first = orchAsked === null;
        orchAsked = asked;
        if (!first) readOrchestrator();
      }
      drawOrchestrator();
      // A mark whose time is up, or whose session left Home, is forgotten.
      for (const [id, mark] of moved) if (!now.has(id) || Date.now() - mark.at >= MOVED_MS) moved.delete(id);
      if (el.hidden) return;
      drawSummary(sum);
      drawLines();
    }

    // ---- The orchestrator.

    // GET /api/my/orchestrator's answer ({settings, now}); `none` on a console that has no orchestrator.
    let orch = null;
    let orchTimer = 0;
    // The person's orchestrator on the list, and what of it was last asked about: a change there reads the status again,
    // so the head follows a Stop or a Resume without waiting for the next half minute.
    let orchSession = null;
    let orchAsked = null;
    let resuming = false;
    let orchLineKey = null;
    let chat = null;

    /** @returns {object|null}  the person's newest orchestrator on the list, as the console's schedule picks it */
    function orchestratorOf(data) {
      const theirs = (data.sessions ?? []).filter((x) => x.orchestrator && x.owner && W.sameLogin(x.owner, data.login));
      return theirs.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0] ?? null;
    }

    async function readOrchestrator() {
      clearTimeout(orchTimer);
      try {
        const res = await fetch('/api/my/orchestrator', { headers: { 'x-woodshed': '1' } });
        if (res.status === 404) orch = { none: true };
        else if (res.ok) orch = await res.json();
      } catch {
        // Kept as it was: the next read may answer.
      }
      orchestratorChanged();
      if (!el.hidden) {
        drawOrchestrator();
        orchTimer = setTimeout(readOrchestrator, ORCH_MS);
      }
    }

    /** @returns {{word: string, tone: string}|null}  the rail's Home entry's mark for the orchestrator (home.cjs) */
    function orchestratorMark() {
      if (!orch || orch.none || orch.settings?.on !== true) return null;
      return Home.orchestratorMark(orch.now, orchSession);
    }

    function resumeButton(s) {
      const button = h('button', {
        type: 'button', class: 'btn btn-plain btn-sm home-orch-resume', disabled: resuming || null,
        onclick: async () => {
          resuming = true;
          button.disabled = true;
          try {
            await W.postJson(`/api/my/sessions/${s.id}/resume`, {});
            W.shell?.toast('Resuming your orchestrator');
          } catch (err) {
            W.shell?.toast(`Could not resume: ${err.message}`, { ms: 6000 });
          } finally {
            resuming = false;
            // Drawn afresh, so a Resume that failed can be pressed again.
            orchLineKey = null;
            refresh();
            readOrchestrator();
          }
        },
      }, 'Resume');
      return button;
    }

    // Under a stopped orchestrator's kept conversation, in its box's place: Resume is on the head.
    function endedFoot(s) {
      const word = W.isPaused(s) || !s.stoppedBy ? 'Paused' : 'Stopped';
      return [h('span', { class: 'chat-ended-text' }, h('b', null, s.status === 'failed' ? 'Did not start' : word), ' · Read-only. Resume it to write to it.')];
    }

    function chatOf() {
      if (!chat) {
        chat = W.createChat({
          openTerminal: () => orchSession && navigate(`/s/${orchSession.id}?tab=tui`),
          openDiff: () => orchSession && navigate(`/s/${orchSession.id}?tab=diff`),
          ended: endedFoot,
          placeholder: () => 'Ask about your sessions, answer for you, start one…',
          focusOnShow: false,
        });
        // One conversation on a page with more: not a tab's panel.
        chat.el.removeAttribute('role');
        chat.el.classList.add('home-chat');
        talk.append(chat.el);
      }
      return chat;
    }

    function drawOrchestrator() {
      if (el.hidden || !orch) return;
      if (orch.none) {
        orchLine.hidden = true;
        talk.hidden = true;
        chat?.show(null);
        return;
      }
      const on = orch.settings?.on === true;
      const s = orchSession;
      // The schedule's word (orchestrator.mjs statusOf), read again below whenever its session moves on the list.
      const words = Home.orchestratorWords(on ? orch.now : null);
      const resumable = on && s && W.canResumePrivate(s) && !['running', 'starting'].includes(orch.now?.state);
      orchLine.hidden = false;
      // Drawn again only when it changed, so the keyboard keeps its place on the link or Resume between lists.
      // Its own page's tabs, which Home does not show: its rail card is gone, and /s/<its id> alone opens Home.
      const tabs = s ? [['chat', 'Chat'], ...(s.status === 'running' ? [['tui', 'TUI'], ['terminal', 'Terminal']] : [])] : [];
      const lineKey = JSON.stringify([words, resumable && s.id, s?.id, tabs.length]);
      if (lineKey !== orchLineKey) {
        orchLineKey = lineKey;
        orchLine.replaceChildren('Your orchestrator · ',
          h('a', { class: `home-orch-word${words.tone ? ` is-${words.tone}` : ''}`, href: MY_SETTINGS, title: 'Its settings, in My settings' }, words.text),
          ...(resumable ? [resumeButton(s)] : []),
          ...(on && tabs.length ? [h('span', { class: 'home-orch-tabs' }, ' · Open its ', tabs.flatMap(([tab, label], i) => [
            i ? ' · ' : '', h('a', { href: `/s/${s.id}?tab=${tab}`, 'aria-label': `Open your orchestrator's ${label}` }, label)]))] : []));
      }
      talk.hidden = false;
      if (!on) {
        chat?.show(null);
        talkNote.hidden = false;
        talkNote.replaceChildren('Turn on the orchestrator in ', h('a', { href: MY_SETTINGS }, 'My settings'), ' to talk to your sessions from here.');
        return;
      }
      // Its conversation while it runs, and the one it kept once stopped, read-only (as its page shows it).
      const showsChat = s && (s.status === 'running' || (Boolean(s.conversationSavedAt) && !s.taintedAt && !W.isLive(s)));
      if (showsChat) {
        talkNote.hidden = true;
        chatOf().show(s);
        return;
      }
      chat?.show(null);
      talkNote.hidden = false;
      const state = orch.now?.state;
      talkNote.textContent = W.isLive(s ?? {}) || state === 'starting' ? 'Your orchestrator is starting. Its conversation shows here once it runs.'
        : state === 'outside' ? 'Your orchestrator starts when your working hours begin. Its conversation shows here then.'
          : state === 'failed' ? `Your orchestrator did not start: ${orch.now.why}`
            : state === 'refused' ? `Your orchestrator was not started: ${orch.now.why}`
              : s ? 'Resume your orchestrator to talk to it here.' : 'Your orchestrator has not started yet.';
    }

    function show(on) {
      if (el.hidden === !on) return;
      el.hidden = !on;
      clearInterval(timer);
      clearTimeout(orchTimer);
      timer = on ? setInterval(() => { if (last) update({ data: last }); }, TICK_MS) : 0;
      if (!on) chat?.show(null);
      if (on) readOrchestrator();
      if (on && last) update({ data: last });
    }

    // Read once now, shown or not: the rail's Home entry carries its mark on every page.
    readOrchestrator();

    return { el, note, update, show, orchestratorMark };
  }

  W.createHome = createHome;
})();
