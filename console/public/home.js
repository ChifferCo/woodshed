// Home's pane (/home), beside the rail: the person's orchestrator (console/orchestrator.mjs) on the left, filling the
// width, and on the right a panel of their sessions, kept current as the list changes. Nothing here calls a model.
//
// The left column is the orchestrator's own Chat (chat.js): its status on the head (GET /api/my/orchestrator), with
// Resume when it is stopped, and its conversation, its box pinned at the foot: what is sent there goes to it, as from
// its page. Off, Home says where to turn it on and holds no conversation. Among its messages, in time order, quiet marks
// of what moved among the person's sessions (home.cjs, changes: `12:03 · Fix login asks you something`), written down
// here as the lists come in, so they hold what happened while the page was open, wherever in the console it was. The
// page draws them alone: they are never sent to the orchestrator, which a message for each move would wake, and cost.
//
// The panel has three tabs: Needs you (Home's Needs you, Needs a fix and Ready to merge groups, in that order), In
// progress, and All sessions (the person's own), each group's rows nested as the rail nests them (home.cjs, summarize).
// In progress and All sessions put their ended sessions in a Stopped group at the foot, folded until opened, which is
// remembered in this browser for the person: live and paused ones stay in the list, so the ones at work are not lost
// among the stopped. A row is one button, its name stretched over the whole row: it puts that session's own Chat (the same createChat as its page's Chat tab) in the panel's place, under
// one head row: ‹ back to the list, its name, its ⋯ menu, and its pull request, status word and links to its page's tabs.
// ⤢ opens what the panel shows as a page (the list alone, /home?view=list, or the session's own page), and ▸| hides the
// panel, remembered in this browser for the person. On a phone the panel is a sheet over the chat, opened from its head.
//
// A row acts on its own session, straight from here and never through the orchestrator: the row opens its Chat, whose
// head has Resume (the rail's own button, handed in by session.js as `resume`) for a stopped one that can start again
// and shows no conversation (Chat's own foot has it under a kept one); a Needs you row whose session runs has an Answer box, and a Needs a fix row Tell it to fix, which sends it fixed words (home.cjs, fixMessage). Both
// send as the session's own message box does (POST /api/sessions/<id>/send), with its checks and its outcomes.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const Home = window.WoodshedHome;
  // The most marks of what moved the page keeps: it is what happened while the page was open, not a history.
  const MAX_LINES = 200;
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
  // The panel's tabs, and the groups of Home's each holds, in Home's order.
  const TABS = [
    { key: 'needs', label: 'Needs you', groups: ['needs', 'fix', 'ready'] },
    { key: 'progress', label: 'In progress', groups: ['progress'] },
    // `All` alone on a narrow panel (the tab's `home-tab-more` gives way), so the three tabs show whole.
    { key: 'all', label: 'All', more: ' sessions', groups: [] },
  ];
  // Whether the person hid the panel, in this browser: by login, so another person's pick on a shared computer is theirs.
  const HIDDEN_KEY = (login) => `woodshed-home-panel-hidden:${login ?? ''}`;
  // Whether the person opened the Stopped group, in this browser, by login as the hidden panel is.
  const STOPPED_KEY = (login) => `woodshed-home-stopped-open:${login ?? ''}`;
  const PHONE = '(max-width: 720px)';

  function readHidden(login) {
    try {
      return window.localStorage.getItem(HIDDEN_KEY(login)) === '1';
    } catch {
      return false;
    }
  }
  function keepHidden(login, on) {
    try {
      if (on) window.localStorage.setItem(HIDDEN_KEY(login), '1');
      else window.localStorage.removeItem(HIDDEN_KEY(login));
    } catch {
      // A private window keeps it for this page only.
    }
  }
  function readStoppedOpen(login) {
    try {
      return window.localStorage.getItem(STOPPED_KEY(login)) === '1';
    } catch {
      return false;
    }
  }
  function keepStoppedOpen(login, on) {
    try {
      if (on) window.localStorage.setItem(STOPPED_KEY(login), '1');
      else window.localStorage.removeItem(STOPPED_KEY(login));
    } catch {
      // A private window keeps it for this page only.
    }
  }
  const phone = () => Boolean(window.matchMedia?.(PHONE)?.matches);
  // /home?view=list: the panel's list as a page of its own, with no chat (its ⤢).
  const listPage = () => new URLSearchParams(window.location?.search ?? '').get('view') === 'list';
  // A session whose own Chat can show: running, or stopped with the conversation it kept (session.js, showsSavedChat).
  const chattable = (s) => s.status === 'running'
    || (Boolean(s.conversationSavedAt) && !s.taintedAt && !['queued', 'starting', 'running', 'stopping'].includes(s.status));

  // null when the browser lets the page read none (storage blocked): not an empty draft, which a box would take up.
  function readDraft(id) {
    try {
      return window.sessionStorage.getItem(DRAFT_KEY(id)) || '';
    } catch {
      return null;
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
   *   refresh?: () => void, orchestratorChanged?: () => void, menu?: (button: Element, s: object) => void}} [opts]
   *   session.js's: `resume`, the rail's own Resume button for a session that can start again, or null (`small` for a
   *   compact row), so it does on Home what it does on the rail; a move within the page; a new read of the list (after
   *   the orchestrator's Resume); a redraw of the rail, whose Home entry carries the orchestrator's mark
   *   (orchestratorMark), once its status is read; and the session's ⋯ menu, the rail's own, by the button it opens at
   */
  function createHome({ resume = () => null, navigate = (href) => { window.location.href = href; }, refresh = () => {}, orchestratorChanged = () => {}, menu = () => {} } = {}) {
    const lines = [];
    // How many marks were written down: each one's key, which the chat tells them apart by.
    let marked = 0;
    let groups = null;
    const moved = new Map();
    let last = null;
    let timer = 0;
    // What the panel's list showed last: it is drawn again only when that changes, so the keyboard's place on an Open
    // chat or a name is not lost at every tick and every list.
    let shownKey = null;
    // Whether the groups compared with came from the list kept from the last visit.
    let baseKept = false;
    // The panel: the tab picked, the session whose Chat it shows (or null for the tab's list), whether the person hid
    // it (read once their login is known), and on a phone whether its sheet is open.
    let tab = 'needs';
    let openId = null;
    let hidden = null;
    let hiddenFor = undefined;
    let sheet = false;
    let sum = null;
    // Whether the Stopped group is open (read once the person's login is known), and the group whose head was just
    // pressed, so the keyboard stays on it once the list is drawn again.
    let stoppedOpen = false;
    let stoppedFor = undefined;
    let foldPressed = null;
    // Each Stopped head as last drawn, by its section.
    const foldHeads = new Map();

    const count = h('span', { class: 'home-count' });
    // The orchestrator: its status on the head, and under it its conversation, or a line saying why there is none.
    // Hidden until GET /api/my/orchestrator answers, and for good on a console that has none.
    const orchLine = h('p', { class: 'home-orch', hidden: true });
    const talkNote = h('p', { class: 'home-talk-note', hidden: true });
    // With no conversation to put them in, the marks of what moved are a quiet list of their own under the note.
    const marksList = h('ol', { class: 'home-marks', 'aria-label': 'What moved', hidden: true });
    const talk = h('section', { class: 'home-talk', 'aria-label': 'Your orchestrator', hidden: true }, talkNote, marksList);
    // The way to the panel when it is not beside the chat: hidden on a desktop, and always on a phone, its sheet. It
    // carries the Needs you tab's count.
    const panelCount = h('span', { class: 'home-panel-count' });
    const showPanel = h('button', {
      type: 'button', class: 'btn btn-plain btn-sm home-panel-show', 'aria-label': 'Show your sessions',
      onclick: () => {
        if (phone()) sheet = true;
        else setHidden(false);
        draw();
      },
    }, 'Needs you', panelCount);
    const main = h('section', { class: 'home-main', 'aria-labelledby': 'home-title' },
      h('a', { class: 'home-back', href: '/' }, '‹ Sessions'),
      h('div', { class: 'home-head' }, h('h1', { class: 'title', id: 'home-title' }, 'Home'), count, showPanel, orchLine),
      talk);

    // ---- The panel.
    const tabPills = new Map(TABS.map((t) => [t.key, h('span', { class: 'home-tab-count' })]));
    const tabButtons = new Map(TABS.map((t) => [t.key, h('button', {
      type: 'button', role: 'tab', class: 'home-tab', 'data-tab': t.key,
      onclick: () => pickTab(t.key),
    }, t.label, t.more ? h('span', { class: 'home-tab-more' }, t.more) : null, tabPills.get(t.key))]));
    // ‹ on the bar: on a phone it closes the sheet, and on the list's own page it goes back to Home.
    const barBack = h('button', {
      type: 'button', class: 'home-panel-icon home-panel-close', 'aria-label': 'Back to your orchestrator',
      onclick: () => {
        if (listPage()) return navigate('/home');
        sheet = false;
        draw();
      },
    }, '‹');
    const expand = h('a', {
      class: 'home-panel-icon home-panel-expand', href: '/home?view=list', title: 'Open as a page', 'aria-label': 'Open as a page',
      onclick: (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
        e.preventDefault();
        navigate(expand.getAttribute('href'));
      },
    }, '⤢');
    const hide = h('button', {
      type: 'button', class: 'home-panel-icon home-panel-hide', title: 'Hide the panel', 'aria-label': 'Hide the panel',
      onclick: () => {
        setHidden(true);
        draw();
      },
    }, '▸|');
    const summary = h('div', { class: 'home-summary', role: 'tabpanel' });
    const sessHead = h('div', { class: 'home-sess-head' });
    const sessNote = h('p', { class: 'home-talk-note', hidden: true });
    const sessView = h('div', { class: 'home-sess', hidden: true }, sessHead, sessNote);
    const panel = h('aside', { class: 'home-panel', 'aria-label': 'Your sessions' },
      h('div', { class: 'home-panel-bar' },
        barBack,
        h('div', { class: 'home-tabs', role: 'tablist', 'aria-label': 'Your sessions' }, [...tabButtons.values()]),
        expand, hide),
      h('div', { class: 'home-panel-body' }, summary, sessView));
    const el = h('div', { class: 'home-page', hidden: true }, main, panel);

    function setHidden(on) {
      hidden = on;
      keepHidden(last?.login, on);
    }

    function pickTab(key) {
      tab = key;
      // A tab picked over a session's Chat goes back to the list: the tabs stay for that.
      openId = null;
      shownKey = null;
      draw();
    }

    function openChat(s) {
      openId = s.id;
      draw();
    }

    function back() {
      openId = null;
      shownKey = null;
      draw();
    }

    /**
     * Writes down what moved between the list the page had and the one it has now. Called on every new list, whether
     * Home shows or not, so the marks hold what happened while another page was open. Drawn by the page alone: nothing
     * of them is sent to the orchestrator.
     */
    function note(before, after, opts) {
      const at = Date.now();
      const found = Home.changes(before, after, { W, ...opts });
      lines.push(...found.map((line) => ({ ...line, at, key: String(++marked) })));
      lines.splice(0, Math.max(0, lines.length - MAX_LINES));
      if (found.length && !el.hidden) drawMarks();
    }

    // A mark of what moved: the time, the session's name (a link to it) and what happened, in its tone.
    function markOf(line) {
      return h('p', { class: 'home-mark' },
        h('time', { class: 'home-mark-at', datetime: new Date(line.at).toISOString() }, clock(line.at)), ' · ',
        h('a', { class: 'home-mark-who', href: `/s/${line.id}` }, line.title), ' ',
        h('span', { class: `home-mark-what${line.tone ? ` is-${line.tone}` : ''}` }, line.text));
    }

    const marks = () => lines.map((line) => ({ at: line.at, key: line.key, build: () => markOf(line) }));

    // The newest mark drawn, and where: drawn again only when a new one came, or they moved between the two.
    let marksDrawn = null;
    function drawMarks() {
      const inChat = Boolean(chat && !chat.el.hidden);
      const key = `${inChat}:${lines.at(-1)?.key ?? ''}:${lines.length}`;
      if (key === marksDrawn) return;
      marksDrawn = key;
      if (inChat) chat.redraw?.();
      marksList.hidden = !lines.length || inChat;
      marksList.replaceChildren(...(marksList.hidden ? [] : lines.map((line) => h('li', null, markOf(line)))));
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
        field.value = readDraft(id) ?? '';
        box = { el: h('div', { class: 'home-answer' }, h('div', { class: 'home-answer-line' }, field, button), note), field, note, session: s };
        answerBoxes.set(id, box);
      }
      box.session = s;
      // The draft is the session's, shared with its Chat (in this panel too) and its page's box: what was typed there
      // since this box was made is in it now. Not under the person's own typing here, nor while a send is on its way.
      if (document.activeElement !== box.field && !sending.has(s.id)) {
        const draft = readDraft(s.id);
        // With storage blocked there is no draft to follow: what is in the box stays, as in a private window.
        if (draft !== null && box.field.value !== draft) {
          box.field.value = draft;
          W.fitField?.(box.field, 160);
        }
      }
      // A choice or an approval on its screen is answered there: a message sent now waits until it is.
      box.note.hidden = !screen;
      box.note.textContent = screen ? 'It shows a choice on its screen: pick it in its chat. A message sent here goes in after that.' : '';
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

    // A session's name as a link to its page whose plain click opens its Chat in the panel instead: a click with cmd,
    // ctrl or shift, or the middle button, is the browser's, and opens the page in a new tab or window as any link's.
    // The row's own (`stretch`) covers the whole row (style.css, `home-row-open`), so a click anywhere on it opens it,
    // and Tab and Enter reach it as one stop; the links and buttons inside the row sit over it and keep their own.
    function opener(s, { stretch = false } = {}) {
      return h('a', {
        class: `home-row-title${stretch ? ' home-row-open' : ''}`, href: `/s/${s.id}`, title: `Open the chat of ${s.title}`,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
          e.preventDefault();
          openChat(s);
        },
      }, s.title);
    }

    // A row's names: its session's, then each other session that shares its pull request, each opening its own Chat.
    function titlesOf(row) {
      return [opener(row.s, { stretch: true }),
        ...(row.also ?? []).flatMap((o) => [h('span', { class: 'home-row-and', 'aria-hidden': 'true' }, '·'), opener(o)])];
    }

    // `5 of 6 sessions`: how many of a group's sessions are in this section, against the rail's count of them.
    function groupCount(group) {
      return group && h('span', { class: 'home-group-count' }, `${group.shown} of ${group.total} ${group.total === 1 ? 'session' : 'sessions'}`);
    }

    // A status word as a row says it: `Stopped`, `Failed`, `Merged`.
    const wordOf = (s) => {
      const { word } = W.displayStatus(s);
      return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
    };

    // A row: the whole of it opens its session's Chat. Its one other button is Tell it to fix on Needs a fix, and a
    // Needs you row whose session runs has its Answer box; Resume is in the Chat's head and foot.
    function rowOf(row, key, group = null, { stopped = false } = {}) {
      const mark = movedMark(row.s.id);
      const compact = stopped || key === 'progress' || key === 'all';
      const cls = `home-row${compact ? ' is-compact' : ''}${stopped ? ' is-stopped' : ''}${mark ? ' is-moved' : ''}`;
      if (compact) {
        // A stopped row is quiet, as the rail's stopped card: its status word, not where its pull request stood.
        const text = stopped ? wordOf(row.s) : row.text;
        return h('li', { class: cls, 'data-session': row.s.id },
          chips(row),
          titlesOf(row),
          groupCount(group),
          text && h('span', { class: 'home-row-text' }, text),
          mark);
      }
      const answering = key === 'needs' ? Home.canAnswer(row.s, W) : null;
      const fix = key === 'fix' ? fixButton(row) : null;
      return h('li', { class: `${cls}${answering ? ' is-answer' : ''}`, 'data-session': row.s.id },
        h('div', { class: 'home-row-body' },
          h('div', { class: 'home-row-top' }, chips(row), titlesOf(row), groupCount(group)),
          row.text && h('p', { class: 'home-row-text', title: row.text }, row.text),
          mark),
        fix && h('div', { class: 'home-actions' }, fix),
        answering && answerBox(row.s, answering));
    }

    // A session no row of the section is for, with rows of its under it: its name, which opens its Chat, and its count.
    function headOf(s, group) {
      return h('li', { class: 'home-row is-head', 'data-session': s.id },
        opener(s, { stretch: true }),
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

    // A section's Stopped group, at its foot: its head a button that opens and folds it, `Stopped · 14 ▸`, and while
    // open its rows, quiet. Its count is of sessions, as every count on Home is.
    function stoppedOf(section) {
      const n = section.stopped.reduce((sum, node) => sum + 1 + node.row.also.length, 0);
      const head = h('button', {
        type: 'button', class: 'home-fold-head', 'aria-expanded': String(stoppedOpen), 'data-fold': section.key,
        onclick: () => {
          stoppedOpen = !stoppedOpen;
          keepStoppedOpen(last?.login, stoppedOpen);
          foldPressed = section.key;
          shownKey = null;
          draw();
        },
      }, h('span', null, `Stopped · ${n}`), h('span', { class: 'caret', 'aria-hidden': 'true' }, stoppedOpen ? '▾' : '▸'));
      foldHeads.set(section.key, head);
      return h('section', { class: `home-group home-fold${stoppedOpen ? ' is-open' : ''}`, 'aria-label': `Stopped, ${n} ${n === 1 ? 'session' : 'sessions'}` },
        head,
        stoppedOpen && h('ol', { class: 'home-rows' }, section.stopped.map((node) => rowOf(node.row, section.key, null, { stopped: true }))));
    }

    // The sections a tab shows: Home's groups it holds, or for All sessions every session of the person's as one.
    function sectionsOf(sm, key) {
      if (key === 'all') return sm.all.rows.length ? [{ key: 'all', title: 'All sessions', rows: sm.all.rows, tree: sm.all.tree, stopped: sm.all.stopped }] : [];
      const keys = TABS.find((t) => t.key === key).groups;
      return sm.sections.filter((section) => keys.includes(section.key));
    }
    const tabCount = (sm, key) => (key === 'all' ? sm.all.rows.length : TABS.find((t) => t.key === key).groups.reduce((n, g) => n + sm.counts[g], 0));

    // Everything the list shows, as one string, to tell whether it changed since it was drawn.
    function summaryKey(sm) {
      const now = Date.now();
      return JSON.stringify([tab, stoppedOpen, sm.total, sm.counts, sm.orchestratorAsks, sectionsOf(sm, tab).map((section) => [section.key, shapeOf(section.tree ?? []), shapeOf(section.stopped ?? []), section.rows.map((row) => [
        row.s.id, row.s.title, row.text, row.s.status, row.s.state, chattable(row.s), fixing.has(row.s.id), row.prs.map(({ url, pr, runs }) => [url, pr, runs]),
        moved.has(row.s.id) && now - moved.get(row.s.id).at < MOVED_MS ? moved.get(row.s.id) : null])])]);
    }

    function drawTabs(sm) {
      for (const t of TABS) {
        const button = tabButtons.get(t.key);
        const n = tabCount(sm, t.key);
        button.setAttribute('aria-selected', String(t.key === tab));
        button.classList.toggle('is-on', t.key === tab);
        const pill = tabPills.get(t.key);
        pill.textContent = String(n);
        pill.className = `home-tab-count${t.key === 'needs' && sm.counts.needs ? ' is-wait' : ''}`;
      }
      const needs = tabCount(sm, 'needs');
      panelCount.textContent = needs ? String(needs) : '';
      panelCount.hidden = !needs;
      panelCount.className = `home-panel-count${sm.counts.needs ? ' is-wait' : ''}`;
      showPanel.setAttribute('aria-label', needs ? `Show your sessions, ${needs} for you` : 'Show your sessions');
    }

    function drawSummary(sm) {
      const key = summaryKey(sm);
      if (key === shownKey) return;
      shownKey = key;
      // The keyboard's place, an Open chat, a name or an Answer box, is put back on the same session's, where it still
      // is: an Answer box is the same element, so where its caret was too. Read before any row is built: building one
      // moves its Answer box into the new row, out of the page, which takes the focus with it.
      const focused = typeof document !== 'undefined' && summary.contains?.(document.activeElement) ? document.activeElement : null;
      const place = focused && { id: focused.closest?.('[data-session]')?.dataset.session, cls: focused.className, caret: [focused.selectionStart, focused.selectionEnd] };
      if (!sm.total) {
        summary.replaceChildren(h('div', { class: 'home-first' },
          h('p', { class: 'home-first-lead' }, 'Home keeps track of your sessions, so you don’t have to open each one.'),
          h('ol', { class: 'home-first-steps' },
            h('li', null, h('b', null, 'What needs you comes first.'), ' A session asking you something, a pull request ready to merge, a check that fails.'),
            h('li', null, h('b', null, 'A row opens its chat here.'), ' Its own conversation, beside your orchestrator’s.'),
            h('li', null, h('b', null, 'What moved shows in the chat.'), ' A line for each change, among your orchestrator’s messages.')),
          h('p', { class: 'home-first-start' }, h('a', { class: 'btn btn-plain', href: '/?new=1' }, 'New session'), ' Your first session shows here once it starts.')));
        return;
      }
      const parts = [];
      const sections = sectionsOf(sm, tab);
      if (tab === 'needs' && !sections.length && !sm.orchestratorAsks) {
        const working = sm.counts.progress;
        parts.push(h('div', { class: 'home-clear' },
          h('p', { class: 'home-clear-head' }, h('span', { class: 'home-ok', 'aria-hidden': 'true' }, '✓'), ' Nothing needs you'),
          h('p', { class: 'home-clear-sub' }, `${working ? `${working === 1 ? 'One session is' : `${working} sessions are`} at work.` : 'None of your sessions is at work.'} This tab changes as soon as one needs you.`)));
      } else if (!sections.length) {
        parts.push(h('p', { class: 'home-talk-note' }, tab === 'needs' ? 'Your orchestrator asks you something: its question is the latest message in its chat.'
          : tab === 'progress' ? 'None of your sessions is at work.' : 'You have no sessions.'));
      }
      if (sections.length) {
        parts.push(h('div', { class: 'home-card' }, sections.flatMap((section) => {
          const tree = section.tree ?? section.rows.map((row) => ({ row, kids: [] }));
          // All sessions is one group, which the tab names already, so it has no head; one with every session stopped is
          // its Stopped group alone.
          const head = section.key !== 'all' && h('h2', { class: 'home-group-head' }, h('span', null, section.title), h('span', { class: 'count' }, section.rows.length));
          const list = tree.length ? h('ol', { class: 'home-rows' }, tree.map((node) => nodeOf(node, section.key))) : null;
          return [(head || list) && h('section', { class: `home-group is-${section.key}` }, head, list),
            section.stopped?.length ? stoppedOf(section) : null].filter(Boolean);
        })));
      }
      summary.replaceChildren(...parts);
      // A box whose row left Needs you is forgotten, its draft kept for its session's own box.
      const shown = new Set(sm.sections.find((x) => x.key === 'needs')?.rows.map((row) => row.s.id) ?? []);
      for (const id of answerBoxes.keys()) if (!shown.has(id) || tab !== 'needs') answerBoxes.delete(id);
      if (place?.id) {
        const again = summary.querySelector(`[data-session="${place.id}"] [class="${place.cls}"]`);
        again?.focus();
        if (again && typeof place.caret[0] === 'number') again.setSelectionRange?.(...place.caret);
      }
      // The Stopped head just pressed is a new element: the keyboard goes on from it.
      if (foldPressed) {
        foldHeads.get(foldPressed)?.focus();
        foldPressed = null;
      }
    }

    // ---- A session's own Chat in the panel.

    let panelChat = null;
    let sessKey = null;

    function panelChatOf() {
      if (!panelChat) {
        const tabOf = (name) => () => openId && navigate(`/s/${openId}?tab=${name}`);
        panelChat = W.createChat({ openTerminal: tabOf('tui'), openDiff: tabOf('diff'), ended: panelEnded });
        // One conversation on a page with more: not a tab's panel.
        panelChat.el.removeAttribute('role');
        panelChat.el.classList.add('home-chat', 'home-sess-chat');
        sessView.append(panelChat.el);
      }
      return panelChat;
    }

    // Under a stopped session's kept conversation, in its box's place: how it ended, and its Resume.
    function panelEnded(s) {
      const word = s.status === 'failed' ? 'Failed' : W.isPaused(s) ? 'Paused' : 'Stopped';
      return [h('span', { class: 'chat-ended-text' }, h('b', null, word), ' · Read-only.'),
        h('span', { class: 'chat-needs-actions' }, resume(s, { small: true }))];
    }

    // A link to a tab of the session's own page, moved to within the page.
    function tabLink(s, name, label) {
      const href = `/s/${s.id}?tab=${name}`;
      return h('a', {
        href, 'aria-label': `Open the ${label} of ${s.title}`,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
          e.preventDefault();
          navigate(href);
        },
      }, label);
    }

    // The head over a session's Chat: ‹ back to the list, its name and ⋯; under them its pull request, status word,
    // and its page's other tabs.
    function drawSession(s) {
      const st = W.displayStatus(s);
      const running = s.status === 'running';
      const prs = W.shownPrs(s);
      const tabs = [...(running ? [['tui', 'TUI'], ['terminal', 'Terminal']] : []), ...(running || prs.length ? [['review', 'Review']] : [])];
      const key = JSON.stringify([s.id, s.title, s.status, st, tabs, chattable(s), prs.map(({ url, pr, runs }) => [url, pr, runs])]);
      if (key !== sessKey) {
        sessKey = key;
        const tone = st.key === 'needs-you' ? 'wait' : st.key === 'working' ? 'work' : '';
        sessHead.replaceChildren(
          h('div', { class: 'home-sess-top' },
            h('button', { type: 'button', class: 'home-panel-icon home-sess-back', 'aria-label': 'Back to the list', onclick: back }, '‹'),
            h('a', { class: 'home-sess-title', href: `/s/${s.id}`, title: s.title }, s.title),
            h('button', {
              type: 'button', class: 'home-panel-icon home-sess-menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `More for ${s.title}`,
              'data-session': s.id, 'data-menu-for': `home:${s.id}`,
              onclick: (e) => { e.preventDefault(); e.stopPropagation(); menu(e.currentTarget, s); },
            }, '⋯')),
          h('div', { class: 'home-sess-meta' },
            prs.map(({ url, pr, runs }) => W.prChip({ prUrl: url, pr, runs, branch: s.branch, repo: s.repo }, { asLink: true })),
            h('span', { class: `home-sess-word${tone ? ` is-${tone}` : ''}` }, st.word.charAt(0).toUpperCase() + st.word.slice(1)),
            tabs.length ? h('span', { class: 'home-sess-tabs' }, tabs.flatMap(([name, label], i) => [i ? ' · ' : '', tabLink(s, name, label)])) : null,
            // Resume, for a stopped one that can start again and kept no conversation to show: with one, it is in
            // the Chat's foot, under it.
            !chattable(s) && resume(s, { small: true })));
      }
      const shows = chattable(s);
      sessNote.hidden = shows;
      sessNote.textContent = shows ? '' : 'Its conversation shows here once it runs. Its page says where it stands.';
      if (shows) panelChatOf().show(s);
      else panelChat?.show(null);
    }

    // The panel as it stands: hidden, the tab's list, or a session's Chat.
    function drawPanel() {
      if (!sum) return;
      const asPage = listPage();
      if (hiddenFor !== last?.login) {
        hiddenFor = last?.login;
        hidden = readHidden(hiddenFor);
      }
      if (stoppedFor !== last?.login) {
        stoppedFor = last?.login;
        stoppedOpen = readStoppedOpen(stoppedFor);
        shownKey = null;
      }
      const onPhone = phone();
      const away = !asPage && (onPhone ? !sheet : hidden);
      el.classList.toggle('is-list-page', asPage);
      el.classList.toggle('is-panel-hidden', !asPage && !onPhone && hidden);
      el.classList.toggle('is-sheet', !asPage && onPhone && sheet);
      main.hidden = asPage;
      // The word on Home's head, whatever the panel shows, or whether it shows at all.
      const badge = Home.badge(sum);
      count.className = `home-count${badge ? ` is-${badge.tone}` : ''}`;
      count.textContent = badge?.text ?? '';
      drawTabs(sum);
      const s = openId ? last?.sessions?.find((x) => x.id === openId) : null;
      if (openId && !s) openId = null;
      expand.setAttribute('href', s ? `/s/${s.id}` : '/home?view=list');
      expand.hidden = asPage && !s;
      expand.setAttribute('aria-label', s ? `Open ${s.title} as a page` : 'Open the list as a page');
      if (away || !s) {
        panelChat?.show(null);
        sessView.hidden = true;
        sessKey = null;
      }
      if (away) return;
      summary.hidden = Boolean(s);
      if (s) {
        sessView.hidden = false;
        drawSession(s);
      } else drawSummary(sum);
    }

    // Everything Home draws, from the list it has.
    function draw() {
      if (el.hidden || !last) return;
      drawPanel();
      drawOrchestrator();
    }

    /**
     * Takes the list the page has now, and draws it while Home shows. Called on every list, shown or not: it keeps each
     * row's group between lists, so a row that moved group while another page was open is marked too.
     * @param {{data: object, summary?: object, kept?: boolean}} args  `summary`: home.cjs's for this list, when the page
     *   has it already; `kept`: the list is the one kept from the last visit (session.js readLast), so what changed
     *   between it and the next is no move to mark, as the chat's marks say nothing of it either
     */
    function update({ data, summary = null, kept = false }) {
      sum = summary ?? Home.summarize(data.sessions, { W, login: data.login, onePerson: data.onePerson === true });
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
      // A mark whose time is up, or whose session left Home, is forgotten.
      for (const [id, mark] of moved) if (!now.has(id) || Date.now() - mark.at >= MOVED_MS) moved.delete(id);
      draw();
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
          marks,
        });
        // One conversation on a page with more: not a tab's panel.
        chat.el.removeAttribute('role');
        chat.el.classList.add('home-chat');
        talk.prepend(chat.el);
      }
      return chat;
    }

    function drawOrchestrator() {
      drawTalk();
      if (!el.hidden) drawMarks();
    }

    function drawTalk() {
      if (el.hidden || !orch) return;
      // The list as a page of its own (⤢) hides the conversation: its Chat reads nothing while it is out of sight, and
      // is shown again, read at once, when Home's two columns come back.
      if (listPage()) {
        chat?.show(null);
        return;
      }
      if (orch.none) {
        orchLine.hidden = true;
        chat?.show(null);
        // No conversation: the marks of what moved alone, once there is one.
        talkNote.hidden = true;
        talk.hidden = !lines.length;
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
      // Its Chat is here: its TUI and Terminal while it runs.
      const tabs = s?.status === 'running' ? [['tui', 'TUI'], ['terminal', 'Terminal']] : [];
      const lineKey = JSON.stringify([words, resumable && s.id, s?.id, tabs.length]);
      if (lineKey !== orchLineKey) {
        orchLineKey = lineKey;
        orchLine.replaceChildren('Your orchestrator · ',
          h('a', { class: `home-orch-word${words.tone ? ` is-${words.tone}` : ''}`, href: MY_SETTINGS, title: 'Its settings, in My settings' }, words.text),
          ...(resumable ? [resumeButton(s)] : []),
          ...(on && tabs.length ? [h('span', { class: 'home-orch-tabs' }, tabs.flatMap(([name, label]) => [
            ' · ', h('a', { href: `/s/${s.id}?tab=${name}`, 'aria-label': `Open your orchestrator's ${label}` }, label)]))] : []));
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
      if (!on) {
        chat?.show(null);
        panelChat?.show(null);
        sessKey = null;
        sheet = false;
        marksDrawn = null;
      }
      if (on) readOrchestrator();
      if (on && last) update({ data: last });
    }

    // Read once now, shown or not: the rail's Home entry carries its mark on every page.
    readOrchestrator();

    return { el, note, update, show, orchestratorMark };
  }

  W.createHome = createHome;
})();
