// Home's pane (/home), beside the rail: the person's orchestrator (console/orchestrator.mjs) on the left, filling the
// width, and on the right a panel of their sessions, kept current as the list changes. Nothing here calls a model.
//
// The left column is the orchestrator's own Chat (chat.js): its status on the head (GET /api/my/orchestrator), with
// Resume when it is stopped, and its conversation, its box pinned at the foot: what is sent there goes to it, as from
// its page. Off, Home says where to turn it on and holds no conversation. Among its messages, in time order, quiet marks
// of what moved among the person's sessions (home.cjs, changes: `12:03 Fix login asks you something`), what matters on
// its own line and the routine churn folded into one (foldActivity), written down
// here as the lists come in, so they hold what happened while the page was open, wherever in the console it was. The
// page draws them alone: they are never sent to the orchestrator, which a message for each move would wake, and cost.
//
// The panel is the person's Inbox: what needs them, as cards in three groups, Needs you, Ready to merge and Needs a fix
// (home.cjs, summarize), each card saying what to act on and holding the controls to act. Under the cards, every session
// of theirs, in the rail's Mine zones (home.cjs, listOf) and on the project the rail is filtered to: a compact row each,
// one button that opens it in the panel. Stopped and Reviews and QA start folded; the person's folds are kept in this
// browser.
// A card's title or Open chat puts that session's own Chat (the same createChat as its page's Chat tab) in the Inbox's
// place, under one head row: ‹ back to the Inbox, its name, its ⋯ menu, and its pull request, status word and links to
// its page's tabs. Only the Inbox opens one there: the rail navigates on Home as everywhere, a card to its session's
// page (session.js). Which session is open is in the address, /home?session=<id>, so a reload or a shared link keeps
// it. ⤢ opens what the panel shows as a page (the Inbox alone, /home?view=list, or the session's own page), and ▸|
// hides the panel, remembered in this browser for the person. The divider on its left edge (the tiles' own) drags its width, or moves it from the keyboard, and the browser
// keeps the width for the person, one for the Inbox and one for a session's chat, which wants more room; a double-click
// puts back the default. On a narrow pane the two share it half and half with no divider. On a phone the panel is a
// sheet over the chat, opened from its head.
//
// A card acts on its own session, straight from here and never through the orchestrator: Open chat opens its Chat,
// whose head has Resume (the rail's own button, handed in by session.js as `resume`) for a stopped one that can start
// again and shows no conversation (Chat's own foot has it under a kept one); a Needs you card whose session runs has an
// Answer box, and a Needs a fix card Tell it to fix, which sends it fixed words (home.cjs, fixMessage). Both send as the
// session's own message box does (POST /api/sessions/<id>/send), with its checks and its outcomes.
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
  // Whether the person hid the panel, in this browser: by login, so another person's pick on a shared computer is theirs.
  const HIDDEN_KEY = (login) => `woodshed-home-panel-hidden:${login ?? ''}`;
  // Which of the list's zones the person folded or opened (home.cjs, readListFolds), by login as the hidden panel is.
  const FOLDS_KEY = (login) => `woodshed-home-list-folds:${login ?? ''}`;
  // The widths the person dragged the panel to, in this browser, one for the Inbox and one for a session's chat
  // (home.cjs, readPanelWidths): by login, as the hidden panel is.
  const WIDTH_KEY = (login) => `woodshed-home-panel-width:${login ?? ''}`;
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
  function readWidths(login) {
    try {
      return Home.readPanelWidths(window.localStorage.getItem(WIDTH_KEY(login)));
    } catch {
      return {};
    }
  }
  function keepWidth(login, kind, width) {
    try {
      const next = Home.keepPanelWidth(window.localStorage.getItem(WIDTH_KEY(login)), kind, width);
      if (next) window.localStorage.setItem(WIDTH_KEY(login), next);
      else window.localStorage.removeItem(WIDTH_KEY(login));
    } catch {
      // A private window keeps it for this page only.
    }
  }
  function readFolds(login) {
    try {
      return Home.readListFolds(window.localStorage.getItem(FOLDS_KEY(login)));
    } catch {
      return {};
    }
  }
  function toggleFold(login, key) {
    let raw = null;
    try {
      raw = window.localStorage.getItem(FOLDS_KEY(login));
    } catch {
      // Storage blocked: the toggle holds for this page only, below.
    }
    const next = Home.toggleListFold(raw, key);
    try {
      if (next) window.localStorage.setItem(FOLDS_KEY(login), next);
      else window.localStorage.removeItem(FOLDS_KEY(login));
    } catch {
      // A private window keeps it for this page only.
    }
    return Home.readListFolds(next);
  }
  const phone = () => Boolean(window.matchMedia?.(PHONE)?.matches);
  // /home?view=list: the panel's list as a page of its own, with no chat (its ⤢).
  const listPage = () => new URLSearchParams(window.location?.search ?? '').get('view') === 'list';
  // The session the address opens in the panel (?session), or null for the Inbox.
  const openInAddress = () => Home.openInAddress(window.location?.search ?? '');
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
  // A group's name in a moved card's mark.
  const groupName = (key) => Home.TITLES[key];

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
    // What the Inbox showed last: it is drawn again only when that changes, so the keyboard's place on an Open chat, a
    // name or an Answer box is not lost at every tick and every list.
    let shownKey = null;
    // Whether the groups compared with came from the list kept from the last visit.
    let baseKept = false;
    // The panel: whether the person hid it (read once their login is known), and on a phone whether its sheet is open.
    // The session whose Chat it shows is the address's (openInAddress).
    let hidden = null;
    let hiddenFor = undefined;
    let sheet = false;
    let sum = null;
    // The panel's dragged widths, read with `hidden`, and which of them it has now: a session's chat, or the Inbox.
    let widths = {};
    let panelKind = 'inbox';
    // The list under the cards (home.cjs, listOf), the rail's project filter it is drawn on, the zones folded (read with
    // `hidden`), and the zone whose head was just pressed, so the keyboard stays on it once the panel is drawn again.
    let list = null;
    let project = null;
    // The Inbox's summary on the project picked (`sum` when none is), and the whole summary and list, which tell a
    // first visit from a project with nothing on it.
    let panelSum = null;
    let sumAll = null;
    let listAll = null;
    let folds = {};
    let foldPressed = null;
    // Where the Inbox was scrolled when a row opened its session, put back by ‹.
    let listTop = 0;

    const count = h('span', { class: 'home-count' });
    // The orchestrator: its status on the head, and under it its conversation, or a line saying why there is none.
    // Hidden until GET /api/my/orchestrator answers, and for good on a console that has none.
    const orchLine = h('p', { class: 'home-orch', hidden: true });
    const talkNote = h('p', { class: 'home-talk-note', hidden: true });
    // With no conversation to put them in, the marks of what moved are a quiet list of their own under the note.
    const marksList = h('div', { class: 'home-marks', role: 'group', 'aria-label': 'What moved', hidden: true });
    const talk = h('section', { class: 'home-talk', 'aria-label': 'Your orchestrator', hidden: true }, talkNote, marksList);
    // The way to the panel when it is not beside the chat: hidden on a desktop, and always on a phone, its sheet. It
    // carries the Inbox's count.
    const panelCount = h('span', { class: 'home-panel-count' });
    const showPanel = h('button', {
      type: 'button', class: 'btn btn-plain btn-sm home-panel-show', 'aria-label': 'Show your inbox',
      onclick: () => {
        if (phone()) sheet = true;
        else setHidden(false);
        draw();
      },
    }, 'Inbox', panelCount);
    const main = h('section', { class: 'home-main', 'aria-labelledby': 'home-title' },
      h('a', { class: 'home-back', href: '/' }, '‹ Sessions'),
      h('div', { class: 'home-head' }, h('h1', { class: 'title', id: 'home-title' }, 'Home'), count, showPanel, orchLine),
      talk);

    // ---- The panel: the Inbox, its head `Inbox` and its count.
    const inboxCount = h('span', { class: 'home-inbox-count' });
    // ‹ on the bar: on a phone it closes the sheet, and on the Inbox's own page it goes back to Home. Either way no
    // session stays open in the panel: the address says none.
    const barBack = h('button', {
      type: 'button', class: 'home-panel-icon home-panel-close', 'aria-label': 'Back to your orchestrator',
      onclick: () => {
        if (listPage()) return navigate('/home');
        sheet = false;
        if (openInAddress()) navigate(Home.inboxAddress(window.location.search, null));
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
      // With a session open in it, hiding it closes the session too: an open one keeps the panel shown (drawPanel).
      onclick: () => {
        setHidden(true);
        if (openInAddress()) navigate(Home.inboxAddress(window.location.search, null));
        draw();
      },
    }, '▸|');
    const summary = h('div', { class: 'home-summary' });
    const sessHead = h('div', { class: 'home-sess-head' });
    const sessNote = h('p', { class: 'home-talk-note', hidden: true });
    const sessView = h('div', { class: 'home-sess', hidden: true }, sessHead, sessNote);
    const body = h('div', { class: 'home-panel-body' }, summary, sessView);
    // The divider on the panel's left edge: the tiles' own (.tile-split, components/Splitter), dragged with any pointer
    // or moved with the keyboard. Its value is the panel's width in px.
    const split = h('div', {
      class: 'tile-split is-h home-split', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
      'aria-controls': 'home-panel', 'aria-label': 'Resize the panel', title: 'Drag to resize · double-click for the default width',
    });
    const panel = h('aside', { class: 'home-panel', id: 'home-panel', 'aria-labelledby': 'home-inbox-title' },
      split,
      h('div', { class: 'home-panel-bar' },
        barBack,
        h('h2', { class: 'home-inbox-title', id: 'home-inbox-title' }, 'Inbox', inboxCount),
        expand, hide),
      body);
    const el = h('div', { class: 'home-page', hidden: true }, main, panel);

    function setHidden(on) {
      hidden = on;
      keepHidden(last?.login, on);
    }

    // ---- The panel's width: the dragged one of what it shows, or style.css's default. The pane still shrinks it
    // (flex), down to its least, on a window narrower than when it was dragged.
    // What applyWidth last set: the live list draws Home often, and the divider is measured again only when it changed
    // (its limits are measured again at its focus, a key and a drag).
    let applied = null;
    function applyWidth() {
      const w = widths[panelKind];
      if (applied === `${panelKind}:${w}`) return;
      applied = `${panelKind}:${w}`;
      if (w) panel.style.setProperty('--home-panel-w', `${w}px`);
      else panel.style.removeProperty('--home-panel-w');
      syncSplit();
    }
    // The divider's value and limits, as the pane and the panel measure now.
    function syncSplit() {
      const pageWidth = el.getBoundingClientRect().width;
      const { min, max } = Home.panelLimits(pageWidth);
      const now = Math.round(panel.getBoundingClientRect().width) || widths[panelKind] || Home.PANEL_WIDTH.default;
      split.setAttribute('aria-valuemin', String(min));
      split.setAttribute('aria-valuemax', String(max));
      split.setAttribute('aria-valuenow', String(Math.min(max, Math.max(min, now))));
      split.setAttribute('aria-valuetext', `${Math.min(max, Math.max(min, now))} pixels wide`);
    }
    // A width for what the panel shows now: null puts back the default. Kept once the move ends (`keep`), not at each
    // step of a drag.
    function setWidth(width, keep) {
      if (width == null) delete widths[panelKind];
      else widths[panelKind] = width;
      applyWidth();
      if (keep) keepWidth(last?.login, panelKind, width == null ? null : widths[panelKind]);
    }
    split.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      syncSplit();
      split.setPointerCapture?.(e.pointerId);
      const page = el.getBoundingClientRect();
      // Where on the divider it was taken, so the panel's edge does not jump to the pointer.
      const grab = (page.right - e.clientX) - panel.getBoundingClientRect().width;
      // The width is what the panel showed when the drag began: should it change meanwhile (a card's Open chat), the
      // drag ends there, and the other's width is left as it was.
      const kind = panelKind;
      el.classList.add('is-resizing');
      const move = (ev) => {
        if (panelKind !== kind) return up();
        setWidth(Home.clampPanel(page.right - ev.clientX - grab, page.width), false);
      };
      // The drag ends however the pointer lets go: released, cancelled, or its capture lost (the window losing focus),
      // so the pane never stays in a drag with its text unselectable.
      const up = () => {
        split.removeEventListener('pointermove', move);
        split.removeEventListener('pointerup', up);
        split.removeEventListener('pointercancel', up);
        split.removeEventListener('lostpointercapture', up);
        if (!el.classList.contains('is-resizing')) return;
        el.classList.remove('is-resizing');
        if (widths[kind]) keepWidth(last?.login, kind, widths[kind]);
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', up);
      split.addEventListener('pointercancel', up);
      split.addEventListener('lostpointercapture', up);
    });
    split.addEventListener('keydown', (e) => {
      const pageWidth = el.getBoundingClientRect().width;
      const width = Home.panelKey(e.key, { width: panel.getBoundingClientRect().width, pageWidth });
      if (width == null) return;
      e.preventDefault();
      e.stopPropagation();
      setWidth(width, true);
    });
    split.addEventListener('dblclick', () => setWidth(null, true));
    // A pane that changed width since (a window, the rail) changes the divider's limits.
    split.addEventListener('focus', syncSplit);

    // A session's Chat in the panel, and back to the Inbox: a move of the address (session.js draws the page again for
    // it), which the panel then follows.
    function openChat(s) {
      if (!summary.hidden) listTop = body.scrollTop;
      navigate(Home.inboxAddress(window.location?.search ?? '', s.id));
      draw();
    }

    function back() {
      navigate(Home.inboxAddress(window.location?.search ?? '', null));
      shownKey = null;
      draw();
      body.scrollTop = listTop;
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
      // The oldest go, and with them what an open fold kept of them.
      for (const gone of lines.splice(0, Math.max(0, lines.length - MAX_LINES))) openFolds.delete(gone.key);
      if (found.length && !el.hidden) drawMarks();
    }

    // ---- What moved, as the chat draws it between two messages (home.cjs, foldActivity): a line each for what needs
    // the person or concerns a pull request, and each stretch of routine churn folded into one line that opens in place.

    // The folds the person opened, by every line's key in them, so one stays open when its run is drawn again, also once
    // its first line is dropped past MAX_LINES.
    const openFolds = new Set();
    const span = (run) => {
      const from = clock(run[0].at);
      const to = clock(run.at(-1).at);
      return from === to ? from : `${from}–${to}`;
    };

    // A session's name: it opens that session in the panel, as a row does, while it is on the list; else its page.
    function whoLink({ id, title }) {
      return h('a', {
        class: 'home-act-who', href: `/s/${id}`,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
          const s = last?.sessions?.find((x) => x.id === id);
          if (!s) return;
          e.preventDefault();
          openChat(s);
        },
      }, title);
    }

    // A line: the time, the session's state dot, its name, then its pull request's chip and what happened, in its tone.
    function actRow(line) {
      const chip = line.pr && W.prChip({ prUrl: line.pr.url, pr: line.pr.pr, repo: line.repo }, { asLink: true, bare: true });
      return h('div', { class: `home-act-row${line.routine ? '' : ' is-key'}` },
        h('time', { class: 'home-act-at', datetime: new Date(line.at).toISOString() }, clock(line.at)),
        h('span', { class: `home-act-dot is-${line.state}`, 'aria-hidden': 'true' }, h('span', { class: 'dot' })),
        whoLink(line),
        h('span', { class: 'home-act-what' }, chip,
          h('span', { class: `home-mark-what${line.tone ? ` is-${line.tone}` : ''}` }, chip ? line.short : line.text)));
    }

    // A stretch of routine lines: one line naming its sessions, which opens in place to show each. The line and its rows
    // sit on the run's one grid, so every column lines up open or folded; ▸ is its button, and a press anywhere on the
    // line but a session's name opens it too.
    function actFold(fold, toggled) {
      const isOpen = () => fold.some((line) => openFolds.has(line.key));
      const words = Home.foldWords(fold);
      const rows = fold.map(actRow);
      const toggle = h('button', { type: 'button', class: 'home-act-caret', 'aria-label': `Show ${words.updates} updates` }, '▸');
      const set = (open) => {
        for (const line of fold) {
          if (open) openFolds.add(line.key);
          else openFolds.delete(line.key);
        }
        group.classList.toggle('is-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} ${words.updates} updates`);
        for (const row of rows) row.hidden = !open;
      };
      const head = h('div', {
        class: 'home-act-head',
        onclick: (e) => {
          if (e.target?.closest?.('a')) return;
          const opening = !isOpen();
          set(opening);
          // Opening a long fold at the foot moves the foot away: the chat stops following it, as for a work log.
          toggled?.(opening);
        },
      },
      h('time', { class: 'home-act-at' }, span(fold)),
      toggle,
      // The names shorten with an ellipsis in a narrow chat; how many more and how many updates always show.
      h('span', { class: 'home-act-names' },
        h('span', { class: 'home-act-list' }, words.shown.map((x, i) => [i ? ', ' : '', whoLink(x)])),
        h('span', { class: 'home-act-count' }, `${words.more ? ` +${words.more} more` : ''} · ${words.updates} updates`)));
      const group = h('div', { class: 'home-act-fold', role: 'group' }, head, rows);
      set(isOpen());
      return group;
    }

    function activityOf(run, toggled = null) {
      // The grid is inside its container, which is what a narrow chat lays it out by (style.css).
      return h('div', { class: 'home-act' }, h('div', { class: 'home-act-grid' },
        Home.foldActivity(run).map((part) => (part.fold ? actFold(part.fold, toggled) : actRow(part.line)))));
    }

    const marks = () => lines.map((line) => ({ at: line.at, key: line.key, line, build: () => activityOf([line]) }));
    // A run of them between two messages is drawn as one: drawn again when a line joins it.
    const marksRun = (run, { toggled = null } = {}) => [{ sig: `act:${run.map((m) => m.key).join(',')}`, build: () => activityOf(run.map((m) => m.line), toggled) }];

    // The newest mark drawn, and where: drawn again only when a new one came, or they moved between the two.
    let marksDrawn = null;
    function drawMarks() {
      const inChat = Boolean(chat && !chat.el.hidden);
      const key = `${inChat}:${lines.at(-1)?.key ?? ''}:${lines.length}`;
      if (key === marksDrawn) return;
      marksDrawn = key;
      if (inChat) chat.redraw?.();
      marksList.hidden = !lines.length || inChat;
      marksList.replaceChildren(...(marksList.hidden ? [] : [activityOf(lines)]));
    }

    function chips(row) {
      return row.prs.map(({ url, pr, runs }) => W.prChip({ prUrl: url, pr, runs, branch: row.s.branch, repo: row.s.repo }, { asLink: true }));
    }

    function movedMark(id) {
      const mark = moved.get(id);
      if (!mark || Date.now() - mark.at >= MOVED_MS) return null;
      return h('span', { class: 'home-moved' }, `moved from ${groupName(mark.from)} · ${clock(mark.at)}`);
    }

    // ---- Acting from a card: each goes to the card's own session, as its message box sends.

    // Each Needs you card's Answer box, kept across redraws by session, so what is typed in it is never lost to one.
    const answerBoxes = new Map();
    // The sessions with a message on its way from here: one session's send never holds another's.
    const sending = new Set();
    // The Needs a fix cards told to fix, by session: {at, url}, until the card leaves the group or FIXING_MS passes.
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
          // Chips picked in its Chat and kept with the draft go as their references (mentions.cjs).
          const storage = (() => { try { return window.sessionStorage; } catch { return null; } })();
          const typedText = field.value.trim();
          const text = window.WoodshedChatThread.typeable(window.WoodshedMentions?.expandDraft(storage, id, typedText, location.origin) ?? typedText);
          if (!text || sending.has(id)) return;
          const session = box.session;
          sending.add(id);
          button.disabled = true;
          field.value = '';
          keepDraft(id, '');
          const clear = await sendTo(session, text);
          // A refusal that typed nothing gives the words back, before anything written since, as the message box does.
          // The chips' words go back, not their references; the picks stay kept with the draft until it is sent.
          if (!clear) {
            field.value = field.value.trim() ? `${typedText}\n\n${field.value}` : typedText;
            keepDraft(id, field.value);
          } else window.WoodshedMentions?.keepPicks(storage, id, field.value, window.WoodshedMentions.readPicks(storage, id));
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
        type: 'button', class: 'btn btn-plain btn-sm home-fix', title: text, 'aria-label': `Tell ${s.title} to fix ${label}`,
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
    // A card holds controls, so it is not one button as a row of the list was: its title opens the chat, and so does
    // its Open chat.
    function opener(s, cls = 'home-item-title') {
      return h('a', {
        class: cls, href: `/s/${s.id}`, title: `Open the chat of ${s.title}`,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
          e.preventDefault();
          openChat(s);
        },
      }, s.title);
    }

    // A card's names: its session's, then each other session that shares its pull request, each opening its own Chat.
    function titlesOf(row) {
      return [opener(row.s), ...(row.also ?? []).flatMap((o) => [h('span', { class: 'home-row-and', 'aria-hidden': 'true' }, '·'), opener(o)])];
    }

    // How long ago what the card is about moved (home.cjs, ageOf): `12 min ago`.
    function ageText(row, key) {
      const at = Home.ageOf(row.s, key);
      return at ? W.ago(at) : '';
    }

    const openButton = (s) => h('button', {
      type: 'button', class: 'btn btn-plain btn-sm home-open', 'aria-label': `Open the chat of ${s.title}`,
      onclick: () => openChat(s),
    }, 'Open chat');

    // A card: what the person acts on, and the controls to act. Needs you: its state in `wait`, the question quoted,
    // the Answer box where a message reaches it, and Open chat. Ready to merge: its chip, what the review and checks
    // say, Open chat and View on GitHub. Needs a fix: its chip, what failed, whether its session is on it, Open chat
    // and Tell it to fix.
    function cardOf(row, key) {
      const s = row.s;
      const mark = movedMark(s.id);
      const age = ageText(row, key);
      const entry = row.prs[0];
      const top = h('div', { class: 'home-item-top' },
        key !== 'needs' && chips(row),
        h('span', { class: 'home-item-titles' }, titlesOf(row)),
        age && h('span', { class: 'home-item-age' }, age));
      let body = [];
      let actions = [];
      if (key === 'needs') {
        const answering = Home.canAnswer(s, W);
        body = [
          h('p', { class: 'home-item-state' }, row.state),
          row.question ? h('blockquote', { class: 'home-quote', title: row.question }, row.question) : h('p', { class: 'home-item-text' }, row.text),
          answering && answerBox(s, answering),
        ];
        actions = [openButton(s)];
      } else if (key === 'ready') {
        body = [row.text && h('p', { class: 'home-item-meta' }, row.text)];
        actions = [openButton(s), entry && h('a', { class: 'home-item-link', href: entry.url, target: '_blank', rel: 'noopener' }, 'View on GitHub ↗')];
      } else {
        body = [row.text && h('p', { class: 'home-item-meta is-bad' }, row.text), h('p', { class: 'home-item-meta' }, Home.onIt(s, W))];
        actions = [openButton(s), fixButton(row)];
      }
      return h('li', { class: `home-item is-${key}${mark ? ' is-moved' : ''}`, 'data-session': s.id },
        top, ...body, mark, h('div', { class: 'home-actions' }, actions));
    }

    // Everything the Inbox shows, as one string, to tell whether it changed since it was drawn.
    function summaryKey(sm) {
      const now = Date.now();
      return JSON.stringify([sm.total, sumAll?.total, listAll?.total, sm.counts, sm.orchestratorAsks, phone(), inboxOf(sm).map((section) => [section.key, section.cards.map((row) => [
        row.s.id, row.s.title, row.text, row.state, row.question, row.also.map((o) => [o.id, o.title]), row.s.status, row.s.state, W.displayStatus(row.s).word,
        ageText(row, section.key), fixing.has(row.s.id), row.prs.map(({ url, pr, runs }) => [url, pr, runs]),
        moved.has(row.s.id) && now - moved.get(row.s.id).at < MOVED_MS ? moved.get(row.s.id) : null])]), listKey()]);
    }

    // The Inbox's sections: Home's groups that are the person's to act on, in its order, each left out when empty.
    const inboxOf = (sm) => sm.sections.filter((section) => Home.INBOX.includes(section.key));

    // ---- The list under the cards: every session of the person's, in the rail's Mine zones.

    // What the list shows, as one string, to tell whether it changed since it was drawn.
    function listKey() {
      if (!list) return null;
      return [project, list.tagged, list.zones.map((z) => [z.key, Home.listFolded(folds, z.key), z.sessions.map((s) => {
        const st = W.displayStatus(s);
        return [s.id, s.title, st.key, st.word, W.isLive(s), s.owner, s.assignee, s.taintedAt, s.kind,
          W.shownPrs(s).map(({ url, pr, runs }) => [url, pr, runs])];
      })])];
    }

    // A row's ownership tag, where the rail's card shows one (session.js, showOwnerTag): a question or a session that
    // has seen production data always, a shared one that someone has, and Private while the list holds shared ones too.
    function tagOf(s) {
      const shows = W.isQuestion(s) || Boolean(s.taintedAt) || (W.isPrivate(s) ? list.tagged : Boolean(s.assignee));
      return shows ? W.ownerTag(s, { named: !W.sameLogin(s.assignee, last?.login) }) : null;
    }

    // A row: one button, its name's link stretched over the whole of it, whose plain click opens the session in the
    // panel and a modified one its page in a new tab (opener). Its dot, its tag, its status word and its pull request's
    // chip, a link of its own over the row, as the rail's one-line row has them.
    function listRow(s) {
      const st = W.displayStatus(s);
      const live = W.isLive(s);
      return h('li', { class: `home-row is-${st.key}${live ? '' : ' is-stopped'}`, 'data-session': s.id },
        live ? h('span', { class: `status is-${st.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' })) : h('span', { class: `dot ring is-${st.key}`, 'aria-hidden': 'true' }),
        opener(s, 'home-row-title home-row-open'),
        tagOf(s),
        h('span', { class: 'home-row-word' }, `${st.word.charAt(0).toUpperCase()}${st.word.slice(1)}`),
        W.hasPrs(s) ? h('span', { class: 'home-row-prs' }, W.prChips(s, { asLink: true, max: 1, bare: true })) : null);
    }

    // A zone of the list: its head a button that folds and opens it, `Stopped ▸ 14`, as the rail's; while open, its rows.
    function zoneOf(zone) {
      const folded = Home.listFolded(folds, zone.key);
      const n = zone.sessions.length;
      return h('section', { class: `home-zone is-${zone.key}${folded ? ' is-folded' : ''}`, 'aria-label': `${zone.title}, ${n} ${n === 1 ? 'session' : 'sessions'}` },
        h('button', {
          type: 'button', class: 'home-zone-head', 'aria-expanded': String(!folded), 'data-fold': zone.key,
          onclick: () => {
            folds = toggleFold(last?.login, zone.key);
            foldPressed = zone.key;
            shownKey = null;
            draw();
          },
        },
          h('span', { class: `home-zone-dot is-${zone.key}`, 'aria-hidden': 'true' }),
          h('span', null, zone.title),
          h('span', { class: 'caret', 'aria-hidden': 'true' }, folded ? '▸' : '▾'),
          h('span', { class: 'count' }, n)),
        !folded && h('ol', { class: 'home-rows' }, zone.sessions.map(listRow)));
    }

    function listEl() {
      const on = project ? [' · on ', h('b', null, project)] : [];
      return h('section', { class: 'home-list', 'aria-labelledby': 'home-list-title' },
        h('h3', { class: 'home-list-title', id: 'home-list-title' }, 'Your sessions', h('span', { class: 'home-list-on' }, on)),
        list.zones.length ? list.zones.map(zoneOf)
          : h('p', { class: 'home-inbox-foot' }, project ? `No sessions on ${project}.` : 'No sessions yet.'));
    }

    function drawCounts(sm) {
      const n = sm.inbox;
      inboxCount.textContent = n ? String(n) : '';
      inboxCount.hidden = !n;
      inboxCount.className = `home-inbox-count${n ? ' is-wait' : ''}`;
      inboxCount.setAttribute('aria-label', `${n} for you`);
      panelCount.textContent = n ? String(n) : '';
      panelCount.hidden = !n;
      panelCount.className = `home-panel-count${n ? ' is-wait' : ''}`;
      showPanel.setAttribute('aria-label', n ? `Show your inbox, ${n} for you` : 'Show your inbox');
    }

    function drawSummary(sm) {
      const key = summaryKey(sm);
      if (key === shownKey) return;
      shownKey = key;
      // The keyboard's place, an Open chat, a name or an Answer box, is put back on the same session's, where it still
      // is: an Answer box is the same element, so where its caret was too. Read before any card is built: building one
      // moves its Answer box into the new card, out of the page, which takes the focus with it.
      const focused = typeof document !== 'undefined' && summary.contains?.(document.activeElement) ? document.activeElement : null;
      const place = focused && { id: focused.closest?.('[data-session]')?.dataset.session, cls: focused.className, caret: [focused.selectionStart, focused.selectionEnd] };
      // A first visit: no session at all, on any project, a review or QA run on one of their pull requests included
      // (which the summary leaves out, and the list holds).
      if (!sumAll?.total && !listAll?.total) {
        summary.replaceChildren(h('div', { class: 'home-first' },
          h('p', { class: 'home-first-lead' }, 'Home keeps track of your sessions, so you don’t have to open each one.'),
          h('ol', { class: 'home-first-steps' },
            h('li', null, h('b', null, 'What needs you shows here.'), ' A session asking you something, a pull request ready to merge, a check that fails.'),
            h('li', null, h('b', null, 'A session opens its chat here.'), ' Pick one on the left, or open one from here: its own conversation, beside your orchestrator’s.'),
            h('li', null, h('b', null, 'What moved shows in the chat.'), ' A line for each change, among your orchestrator’s messages.')),
          h('p', { class: 'home-first-start' }, h('a', { class: 'btn btn-plain', href: '/?new=1' }, 'New session'), ' Your first session shows here once it starts.')));
        return;
      }
      const sections = inboxOf(sm);
      const parts = [];
      if (!sections.length) {
        parts.push(h('p', { class: 'home-inbox-empty' }, sm.orchestratorAsks
          ? 'Your orchestrator asks you something: its question is the latest message in its chat.'
          : project ? `Nothing needs you on ${project}.` : 'Nothing needs you.'));
      } else {
        for (const section of sections) {
          parts.push(h('section', { class: `home-group is-${section.key}`, 'aria-label': `${section.title}, ${section.rows.length}` },
            h('h3', { class: 'home-group-head' }, h('span', { class: `home-group-dot is-${section.key}`, 'aria-hidden': 'true' }),
              h('span', null, section.title), h('span', { class: 'count' }, section.rows.length)),
            h('ol', { class: 'home-items' }, section.cards.map((row) => cardOf(row, section.key)))));
        }
      }
      parts.push(listEl());
      summary.replaceChildren(...parts);
      // The zone head just pressed keeps the keyboard: the panel was drawn again under it.
      if (foldPressed) {
        summary.querySelector(`[data-fold="${foldPressed}"]`)?.focus();
        foldPressed = null;
      }
      // A box whose card left Needs you is forgotten, its draft kept for its session's own box.
      const shown = new Set(sm.sections.find((x) => x.key === 'needs')?.rows.map((row) => row.s.id) ?? []);
      for (const id of answerBoxes.keys()) if (!shown.has(id)) answerBoxes.delete(id);
      if (place?.id) {
        const again = summary.querySelector(`[data-session="${place.id}"] [class="${place.cls}"]`);
        again?.focus();
        if (again && typeof place.caret[0] === 'number') again.setSelectionRange?.(...place.caret);
      }
    }

    // ---- A session's own Chat in the panel.

    let panelChat = null;
    let sessKey = null;

    function panelChatOf() {
      if (!panelChat) {
        const tabOf = (name) => () => openInAddress() && navigate(`/s/${openInAddress()}?tab=${name}`);
        panelChat = W.createChat({ openTerminal: tabOf('tui'), openReview: tabOf('review'), ended: panelEnded });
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
            h('button', { type: 'button', class: 'home-panel-icon home-sess-back', 'aria-label': 'Back to the inbox', onclick: back }, '‹'),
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

    // The panel as it stands: hidden, the Inbox, or the Chat of the session the address names.
    function drawPanel() {
      if (!sum) return;
      const asPage = listPage();
      if (hiddenFor !== last?.login) {
        hiddenFor = last?.login;
        hidden = readHidden(hiddenFor);
        widths = readWidths(hiddenFor);
        folds = readFolds(hiddenFor);
      }
      const openId = openInAddress();
      // One not on the list (gone, or never the person's to see) shows the Inbox: the address still names it, and the
      // panel follows once the list has it.
      const s = openId ? last?.sessions?.find((x) => x.id === openId) ?? null : null;
      const onPhone = phone();
      // On a phone a session the address opens (a reload, a link) is in the sheet: the panel is where it shows.
      if (onPhone && s && !asPage) sheet = true;
      // A session picked (from the Inbox, or a link) shows in the panel even while the person keeps it hidden: back to
      // the Inbox, it is hidden again, as they left it. An address naming no session on the list leaves it hidden.
      const panelHidden = hidden && !s;
      const away = !asPage && (onPhone ? !sheet : panelHidden);
      el.classList.toggle('is-list-page', asPage);
      el.classList.toggle('is-panel-hidden', !asPage && !onPhone && panelHidden);
      el.classList.toggle('is-sheet', !asPage && onPhone && sheet);
      main.hidden = asPage;
      // The word on Home's head, whatever the panel shows, or whether it shows at all.
      const badge = Home.badge(sum);
      count.className = `home-count${badge ? ` is-${badge.tone}` : ''}`;
      count.textContent = badge?.text ?? '';
      drawCounts(panelSum);
      panelKind = s ? 'session' : 'inbox';
      applyWidth();
      expand.setAttribute('href', s ? `/s/${s.id}` : '/home?view=list');
      expand.hidden = asPage && !s;
      expand.setAttribute('aria-label', s ? `Open ${s.title} as a page` : 'Open the inbox as a page');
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
      } else drawSummary(panelSum);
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
     * @param {{data: object, summary?: object, kept?: boolean, project?: string|null}} args  `summary`: home.cjs's for
     *   this list, when the page has it already; `project`: the project the rail is filtered to (null for all), which
     *   the list under the cards follows, kept when left out; `kept`: the list is the one kept from the last visit (session.js readLast), so what changed
     *   between it and the next is no move to mark, as the chat's marks say nothing of it either
     */
    function update({ data, summary = null, kept = false, project: onProject }) {
      sum = summary ?? Home.summarize(data.sessions, { W, login: data.login, onePerson: data.onePerson === true });
      if (onProject !== undefined) project = onProject;
      const who = { W, login: data.login, onePerson: data.onePerson === true };
      // The Inbox's cards and the list follow the rail's project filter; Home's own word, the moves and the marks are
      // of every session, as the rail's Home entry is.
      panelSum = project ? Home.summarize(data.sessions, { ...who, project }) : sum;
      list = Home.listOf(data.sessions, { ...who, project });
      sumAll = sum;
      listAll = project ? Home.listOf(data.sessions, who) : list;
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
          openReview: () => orchSession && navigate(`/s/${orchSession.id}?tab=review`),
          ended: endedFoot,
          placeholder: () => 'Ask about your sessions, answer for you, start one…',
          focusOnShow: false,
          marks,
          marksRun,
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
