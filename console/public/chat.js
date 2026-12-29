// The Chat tab: a running session's conversation as a chat, in place of the agent's terminal. The thread is read from
// the agent's own record of the conversation (claude's transcript, codex's rollout, the other agents' own), through the session's statusd
// (GET /api/sessions/<id>/transcript), and drawn as messages: the person's on the right, the agent's replies as text,
// and each run of tool calls between them as one work log that folds open (chatThread.cjs). The composer under it
// types a message into the live agent (POST …/send, as the phone's message box does), with files from the picker or
// dropped or pasted, and Stop sends it Esc (POST …/interrupt). The agent still runs in its terminal, which stays on the
// TUI tab. claude's questions (AskUserQuestion) are answered here: an option picked for each (several, where it takes
// several), or an answer of the person's own typed in the row under them, then Send answers (POST …/answer), which the
// session types into the picker once its pane shows that same question. An approval the
// pane shows (claude's permission dialog, codex's and the other agents' approvals; GET …/prompt) is on the Needs you line with Approve and
// Deny, under the same check; claude's plan approval too, as Approve plan and Keep planning, its plan shown whole in the
// thread. Anything else it asks there shows as Needs you, with a button to the TUI tab. A read of the thread that has
// not answered in 30 s is given up and asked again, and while the thread may be behind the agent the line over the
// composer says so (Not up to date), so Chat never goes quiet while the agent goes on in its terminal. The code
// each turn changed shows under its last work log that edited a file, from the edits' diffs the record carries.
// session.js makes the Chat tab the one a running session opens on.
// An agent started beside the session's own (session/agents.mjs) has a Chat of its own: session.js shows it a view of
// the session whose `id` is that agent's (`<session>~agent-2~<its start>`, which keys its drafts, bubbles and folds), whose state and
// message ids are the agent's, and whose `apiBase` is its routes (/api/sessions/<id>/agents/agent-2), with `uploadBase`
// the session's own, where files land.
(function () {
  'use strict';
  const W = window.Woodshed;
  const T = window.WoodshedChatThread;
  // `@` a session in the box (mentions.cjs): the list, the chips and the reference they are sent as.
  const M = window.WoodshedMentions;
  const { h } = W;
  // How often the thread is read while the agent works or a message waits to show, and otherwise. A read of a record
  // that has not changed is a stat in the session (`since`).
  const FAST_MS = 1500;
  const SLOW_MS = 5000;
  const LIMIT = 300;
  // The conversations last shown, kept in the page as read, so coming back to one draws it at once and its next read
  // asks only whether it changed since (as many as the terminals kept loaded, session.js's MAX_TERMINALS).
  const KEPT = 8;
  const MAX_FILES = 8;
  const MAX_FILE_MB = 25;
  // How long a first Esc in the composer waits for the second that stops the agent's turn.
  const ESC_ARMED_MS = 2000;
  // A box typed in this recently is being written in: a new question leaves the focus there.
  const TYPING_MS = 2000;
  const SEND_TIMEOUT_MS = 20_000;
  // A message from another session folds past this, to a few lines and Show all.
  const FOLD_CHARS = 700;
  const FOLD_LINES = 10;
  // A read of the thread, or of what the pane asks, that has not answered in this long is given up and asked again: a
  // connection that went dead under it (a laptop waking, a phone changing networks, a console far from the person)
  // otherwise leaves the read waiting for good, and every read after it behind it.
  const READ_TIMEOUT_MS = 30_000;
  // A thread not read for this long, while the session runs, says so over the composer.
  const STALE_MS = 15_000;
  // Within this of the foot, the thread follows what comes in; scrolled further up, it stays where it was put.
  const STICK_PX = 120;
  // The same draft as the phone's message box (messageBox.js): a draft moves with the person between the two.
  const DRAFT_KEY = (id) => `woodshed-draft:${id}`;
  const ICONS = {
    attach: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    mic: W.dictation?.MIC_ICON ?? '',
  };
  // A tile's page (W.embeddedPane) is never a phone's, however narrow the tile.
  const narrow = W.embeddedPane ? { matches: false } : window.matchMedia('(max-width: 720px)');
  // A tile without the focus reads its conversation this many times less often: the person is in another one.
  const UNFOCUSED_TILE_SLOWER = 3;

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

  function icon(name, attrs) {
    const button = h('button', { type: 'button', ...attrs });
    button.innerHTML = ICONS[name];
    return button;
  }

  // ---- Markdown, from chatThread.cjs's tree, as DOM nodes.

  function inlineNodes(tokens) {
    return tokens.map((t) => {
      if (t.t === 'code') return h('code', null, t.v);
      if (t.t === 'b') return h('strong', null, t.in ? inlineNodes(t.in) : t.v);
      if (t.t === 'i') return h('em', null, t.in ? inlineNodes(t.in) : t.v);
      if (t.t === 'a') return h('a', { href: t.href, target: '_blank', rel: 'noopener noreferrer' }, t.v);
      return t.v;
    });
  }

  // A file posted to a session's upload route, with what has been sent as it goes: fetch says nothing of an upload's
  // progress, XMLHttpRequest's `upload.onprogress` does. The same headers and body as the fetch it replaced.
  // Resolves to {ok, body}: ok false with no body for a network failure.
  function sendFile(url, file, progress) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('x-woodshed', '1');
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total) progress(Math.min(1, e.loaded / e.total)); };
      xhr.onload = () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText); } catch { body = null; }
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, body });
      };
      xhr.onerror = () => resolve({ ok: false, body: null });
      xhr.onabort = xhr.onerror;
      xhr.send(file);
    });
  }

  // To the clipboard, said in a toast either way. A browser with no clipboard (an insecure page) refuses as one that
  // says no does.
  function copyText(text) {
    const done = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));
    return done.then(() => W.shell.toast('Copied'), () => W.shell.toast('Not copied: the browser refused'));
  }

  // The code blocks a person turned to wrap, by their text: a block is drawn anew with its reply (a redraw, another
  // conversation and back), and stays as it was left. Text alike in two blocks wraps both, which is no harm.
  const wrapped = new Set();
  const WRAPS_KEPT = 200;

  function codeBlock(block) {
    const copy = h('button', { type: 'button', class: 'chat-copy', title: 'Copy the code', onclick: () => copyText(block.text) }, 'Copy');
    const on = wrapped.has(block.text);
    const cls = (wrap) => `chat-code${wrap ? ' is-wrapped' : ''}`;
    const box = h('div', { class: cls(on) });
    const wrap = h('button', {
      type: 'button', class: 'chat-copy chat-wrap', title: 'Wrap long lines', 'aria-pressed': String(on),
      onclick: () => {
        // From this block's own state: another block of the same text may have changed the set since it was drawn.
        const next = wrap.getAttribute('aria-pressed') !== 'true';
        if (next) {
          wrapped.add(block.text);
          if (wrapped.size > WRAPS_KEPT) wrapped.delete(wrapped.values().next().value);
        } else wrapped.delete(block.text);
        box.className = cls(next);
        wrap.setAttribute('aria-pressed', String(next));
      },
    }, 'Wrap');
    box.append(
      h('div', { class: 'chat-code-head' }, h('span', { class: 'chat-code-lang' }, block.lang || 'text'), wrap, copy),
      h('pre', null, h('code', null, block.text)));
    return box;
  }

  // From the text, or from blocks already read (a list's nested ones).
  function markdownNodes(text) {
    return (typeof text === 'string' ? T.markdown(text) : text).map((b) => {
      if (b.type === 'p') return h('p', null, inlineNodes(b.inline));
      if (b.type === 'h') return h(`h${Math.min(6, b.level + 2)}`, { class: 'chat-h' }, inlineNodes(b.inline));
      if (b.type === 'code') return codeBlock(b);
      if (b.type === 'ul' || b.type === 'ol') return h(b.type, b.start !== undefined ? { start: String(b.start) } : null, b.items.map((item, n) => h('li', null, inlineNodes(item), b.nested?.[n] ? markdownNodes(b.nested[n]) : null)));
      if (b.type === 'quote') return h('blockquote', null, inlineNodes(b.inline));
      if (b.type === 'hr') return h('hr');
      if (b.type === 'table') {
        return h('div', { class: 'chat-table' }, h('table', null,
          h('thead', null, h('tr', null, b.head.map((c) => h('th', null, inlineNodes(c))))),
          h('tbody', null, b.rows.map((row) => h('tr', null, row.map((c) => h('td', null, inlineNodes(c))))))));
      }
      return null;
    });
  }

  // ended(s): what the foot shows in place of the composer for a session that is not running, whose Chat reads the
  // conversation it kept at its last save (shared/savedConversation.mjs): how it ended and its Resume.
  // A Chat that is not a session page's own (Home's, of the person's orchestrator: home.js) says what its box is for
  // (`placeholder(agent)`), and leaves the focus where it is when it shows (`focusOnShow: false`): the page it is on
  // has more than the conversation.
  // `marks()`: lines the page draws among the messages, in time order, which are no part of the conversation and are
  // never sent to the agent (Home's, of what moved among the person's sessions): {at: ms, key, build: () => Element}
  // each. `redraw()` draws them again once they changed. `marksRun(run, {toggled})`, when given, draws each run of marks
  // between two items itself, as {sig, build} specs: Home folds the routine ones (home.js, activityOf), and calls
  // `toggled(opening)` when the person opens or closes one, as a work log does, so the chat stops following its foot.
  function createChat({ openTerminal, openDiff, ended: endedFoot = () => null, placeholder = (agent) => `Message ${agent}`, focusOnShow = true, marks = () => [], marksRun = null }) {
    let session = null;
    // The last answer for the shown session: { id, agent, entries, partial, writtenAt }.
    let record = null;
    // Each conversation's last answer, by keyOf.
    const kept = T.keptRecords(KEPT);
    // Whether `record` is as the session's record stands now: false for a kept copy until its first read answers.
    let current = false;
    // Load earlier messages (chatThread.cjs, withEarlier): the read back on its way, {id, before}, and why the last one
    // failed. What it loaded is in `record` alone, never in `kept`: a switch to another conversation drops it.
    let earlierRead = null;
    let earlierError = null;
    // A session's own conversation by its id and start: a Resume's is another, and an agent's id already holds its start.
    const keyOf = (s) => `${s.id}~${s.startedAt ?? ''}`;
    let readError = null;
    // When the shown conversation was last read (an answer, changed or not), and when the read on its way began.
    let readAt = 0;
    let readingSince = 0;
    // The read on its way, to give up on when the page comes back into view: it began before, on a connection that
    // may not be there any more.
    let inflight = null;
    let timer = null;
    let ticker = null;
    let wasWorking = false;
    // When the console last said the agent was not working: the record can say a turn runs only if written after it.
    let settledAt = 0;
    // How stale the console's state can be: it reads each session every few seconds.
    const STATE_LAG_MS = 15_000;
    // Per session: messages sent from here that the record does not hold yet, and the files of the message being written.
    const pending = new Map();
    const files = new Map();
    const sending = new Set();
    // The work logs a person opened or closed, by session and key, so a redraw keeps them as they were left. An item's
    // key is what it is, never its place in the read (chatThread.cjs, itemKeys), so these, the tool rows, the diffs and
    // the question cards' picks below stay on their items when old entries drop off the front of a long record.
    const folds = new Map();
    // Per question card (session and key): the option picked for each question (its index, or 'own'; a multi-select
    // question's, the indexes turned on), what was typed as an answer of the person's own for each, and where its answer
    // stands: {state: 'sending'|'sent'|'refused', error?}.
    const picks = new Map();
    const owns = new Map();
    const answers = new Map();
    // What the pane asks while the session needs the person (GET …/prompt): null until it is read for this turn at Needs
    // you, then {id, prompt} (prompt null when the pane shows nothing the page can answer). An approval's answer on its
    // way, and the one answered from here while the console still says Needs you: {id, decision, prompt}.
    let prompt = null;
    let approval = null;
    let answered = null;
    // On a phone, the approval whose details were folded away (its session and prompt key), until it is answered from
    // here or another prompt is shown: the next prompt opens unfolded.
    let foldedApproval = null;
    // The folded details' id, this Chat's own (Home has two Chats on one page), for the fold's aria-controls.
    const approvalId = `chat-approval-${Math.random().toString(36).slice(2, 10)}`;
    // The fold last drawn: the line is drawn anew each second, and the focus on the fold moves to its new one.
    let foldButton = null;
    // A window widened past a phone's, or narrowed to one: the fold and the queued line follow at once.
    narrow.addEventListener?.('change', () => { if (session) { drawStatus(); drawHint(); } });
    let promptReading = false;
    // The read of what the pane asks on its way, to give up on as the thread's read is (inflight).
    let promptInflight = null;
    let recognition = null;
    // Follow the foot while the reader has not scrolled up from it: layout changes (mobile keyboard, browser bars,
    // status/composer growth, webfont swap) keep the thread pinned rather than pushing it up out of STICK_PX.
    let following = true;
    let lastScrollTop = 0;
    let updating = false;
    let pendingDetailsCheck = false;
    let threadSigs = [];
    // Something was drawn in the thread while the reader was up it, for the jump button to say so.
    let unseen = false;
    // What the status region last said, by its key, so each change is said once; and whether the next state is the one
    // a conversation was just shown in, which is not said.
    let toldKey = null;
    let quietUntilTold = false;
    // The agent's last reply in the record read, so only a new one is said.
    let lastReply = null;
    // The reader's day the thread was last drawn on: its day lines say Today and Yesterday by it, so a thread left open
    // past midnight is drawn again (the ticker), even when no read brings anything new.
    let drawnDay = null;

    // A log, but not live: it is drawn again as the agent works, and a screen reader would read its tail again on each
    // read. What changed is said once, in `told` (tell below): a reply, the agent working, what it needs.
    const thread = h('div', { class: 'chat-col chat-thread', role: 'log', 'aria-live': 'off', 'aria-label': 'Conversation' });
    const told = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
    const scroller = h('div', { class: 'chat-scroll' }, thread);
    const status = h('div', { class: 'chat-status' });
    // Over the status: the thread is not up to date, and why. Never silent: the TUI tab is the way to follow meanwhile.
    const notice = h('div', { class: 'chat-stale', role: 'status' });
    // Over the composer while the reader is up the thread: back to its foot, and whether anything came in meanwhile.
    const jumpWord = h('span', null, 'Jump to latest');
    const jump = h('button', { type: 'button', class: 'chat-jump', hidden: true, onclick: () => jumpToFoot() },
      h('span', { class: 'chat-jump-dot', 'aria-hidden': 'true', hidden: true }), jumpWord);
    const chips = h('div', { class: 'chat-chips', hidden: true });
    const field = h('textarea', {
      class: 'chat-field', rows: '1', placeholder: 'Message claude', 'aria-label': 'Message claude', enterkeyhint: 'enter',
      oninput: changed, onchange: changed, oncompositionend: changed, onkeydown: keydown, onpaste: pasted,
    });
    const picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { attach([...picker.files]); picker.value = ''; } });
    const attachButton = icon('attach', { class: 'chat-icon', title: 'Add a file or a picture', 'aria-label': 'Add a file or a picture', onclick: () => picker.click() });
    const micButton = icon('mic', { class: 'chat-icon', title: 'Dictate', 'aria-label': 'Dictate', hidden: !W.dictation?.available, onclick: () => (recognition ? recognition.stop() : listen()) });
    const stopButton = icon('stop', { class: 'chat-stop', title: 'Stop the agent\'s turn (Esc twice here, or Esc in its terminal)', 'aria-label': 'Stop', onclick: interrupt });
    const sendButton = icon('send', { class: 'chat-send', title: 'Send', 'aria-label': 'Send', onclick: send });
    // The agent's name, for a box whose words do not name it (Home's orchestrator's): elsewhere `Message claude` says it.
    const agentName = h('span', { class: 'chat-agent', hidden: true });
    const hint = h('span', { class: 'chat-hint' });
    // A phone's hint, which has no room in the tools' row: under the composer while the agent works, that a message sent
    // now waits for its turn to end. Hidden otherwise, so it takes no room.
    const queued = h('p', { class: 'chat-queued', hidden: true });
    // The chips of the sessions `@` picked are drawn on a copy of the box's text under it (fieldMarks), the box's own
    // text then clear over them, so a chip sits in the message where it was put and the caret still moves through it.
    const fieldMarks = h('div', { class: 'chat-field-marks', 'aria-hidden': 'true' });
    field.addEventListener('scroll', () => { fieldMarks.scrollTop = field.scrollTop; });
    field.addEventListener('blur', () => setTimeout(hideMentions, 150));
    // Enter's hint shows while the box has the focus, where the keys are.
    let fieldFocused = false;
    // Until when a first Esc waits for its second (escPressed).
    let escArmedUntil = 0;
    // When the box's text last changed by the person's hand: a question that opens then leaves the focus with it
    // (focusNewQuestion). Sending empties it without counting.
    let lastKeyAt = 0;
    // The open question card last drawn, the one that last took the focus, and whether this conversation's first read
    // has been drawn (its open question is not a new one).
    let liveCard = null;
    let focusedAsk = null;
    let askSeen = false;
    // The hint alone: drawing the composer again would replace a file chip's × under a click that blurred the box.
    field.addEventListener('focus', () => { fieldFocused = true; drawHint(); });
    field.addEventListener('blur', () => { fieldFocused = false; drawHint(); });
    field.addEventListener('click', drawMentions);
    // The caret moved by a key that types nothing (←, →, Home, End, a page key): the list follows it, or closes.
    field.addEventListener('keyup', (e) => { if (/^(Arrow(Left|Right)|Home|End|Page(Up|Down))$/.test(e.key)) drawMentions(); });
    // The selection, drawn in the copy under the box while it holds a chip.
    if (typeof document !== 'undefined') document.addEventListener?.('selectionchange', () => { if (document.activeElement === field && pickedHere().length) drawMarks(); });
    field.addEventListener('blur', () => { if (pickedHere().length) drawMarks(); });
    // Its id is this Chat's own: Home has two Chats on one page.
    const mentionMenu = h('div', { class: 'mention-menu', id: `mention-${Math.random().toString(36).slice(2, 10)}`, role: 'listbox', 'aria-label': 'Your sessions', hidden: true });
    const mentionLive = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-controls', mentionMenu.id);
    field.setAttribute('aria-expanded', 'false');
    // Over the composer while a file is dragged over it: what letting go does. A drag of text or a link shows nothing.
    // Enters of a drag with files into the composer or its children, not yet left (ondragleave).
    let dragDepth = 0;
    const dropLabel = h('div', { class: 'chat-drop', 'aria-hidden': 'true', hidden: true }, 'Drop to attach');
    const composer = h('div', {
      class: 'chat-composer',
      ondragenter: (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; dropTarget(true); } },
      ondragover: (e) => { if (hasFiles(e)) { e.preventDefault(); dropTarget(true); } },
      // Only when the drag leaves the composer: moving over the box or a button in it is a leave of the one before.
      // Safari gives no relatedTarget on a dragleave, so the enters and leaves are counted too: a leave into a child
      // follows that child's enter, and the composer is left only once every enter has had its leave.
      ondragleave: (e) => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0 && !composer.contains(e.relatedTarget)) dropTarget(false);
      },
      ondrop: dropped,
    }, dropLabel, mentionMenu, mentionLive, chips, h('div', { class: 'chat-field-wrap' }, fieldMarks, field),
      h('div', { class: 'chat-tools' }, agentName, hint, h('span', { class: 'chat-grow' }), attachButton, micButton, stopButton, sendButton), picker);
    // A drag that ends anywhere (dropped elsewhere, or Esc) takes the drop target off.
    if (typeof document !== 'undefined') {
      document.addEventListener?.('dragend', () => dropTarget(false));
      document.addEventListener?.('drop', () => dropTarget(false));
    }
    const el = h('div', { class: 'pane-view is-chat', role: 'tabpanel', hidden: true },
      scroller, h('div', { class: 'chat-foot' }, h('div', { class: 'chat-col chat-foot-col' }, jump, notice, status, composer, queued)), told);

    const mine = () => files.get(session?.id) ?? [];
    // Where the shown conversation's calls go: the session's own, or an agent's beside it.
    const apiOf = (s) => s.apiBase ?? `/api/sessions/${s.id}`;
    const uploadsOf = (s) => s.uploadBase ?? `/api/sessions/${s.id}`;
    const pendingOf = (id) => pending.get(id) ?? [];
    const agent = () => W.agentOf(session);
    // Working: as the console last read the agent, or as its record says, whichever knew first.
    // The record ends on a question the agent asked and has no answer to yet.
    const asking = () => {
      const last = T.items(ownRecord()?.entries ?? []).pop();
      return last?.kind === 'ask' && !last.answered && !last.declined;
    };
    const ownRecord = () => (record?.id === session?.id ? record : null);
    // Not running: the conversation the console kept at its last save, read once, with nothing to send to.
    const ended = () => Boolean(session) && session.status !== 'running';
    // A record that ends on claude's open question is a turn waiting on the person, whatever its hooks said last.
    const working = () => !ended() && !T.endedByStop(ownRecord()) && !asking()
      && (session?.state === 'working' || (session?.state !== 'needs-you' && T.midTurn(ownRecord(), settledAt)));

    function pinToFoot() {
      updating = true;
      try {
        scroller.scrollTop = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
      } finally {
        updating = false;
      }
    }

    function resolveDetailsToggle() {
      if (!pendingDetailsCheck) return;
      pendingDetailsCheck = false;
      if (!session || el.hidden) return;
      if (!nearFoot()) following = false;
      lastScrollTop = scroller.scrollTop;
      // What was opened pushed the foot away: Jump to latest shows now, not at the next scroll or read.
      drawJump();
    }

    function keepAtFoot() {
      resolveDetailsToggle();
      if (session && following && !el.hidden) pinToFoot();
      drawJump();
    }

    // Shown while the reader is further up than STICK_PX: a reader just over the foot sees it already.
    function drawJump() {
      if (following) unseen = false;
      const show = Boolean(session) && !following && !nearFoot();
      jump.hidden = !show;
      if (!show) return;
      jump.firstChild.hidden = !unseen;
      jumpWord.textContent = unseen ? 'New messages below' : 'Jump to latest';
    }

    function jumpToFoot() {
      following = true;
      unseen = false;
      pinToFoot();
      drawJump();
    }

    // Said to a screen reader through the status region. Emptied first, so the same words said again (a second turn's
    // Working) are read again.
    // Each thing said is numbered: one put in after a newer one, or after a switch to another conversation, is dropped.
    let spoken = 0;
    function speak(words) {
      const mine = ++spoken;
      told.textContent = '';
      setTimeout(() => { if (mine === spoken) told.textContent = words; }, 50);
    }

    // The status line's state, said once each time it changes, by its key (renderStatus draws it every second). The
    // state a conversation is shown in is not said, whatever the last one's was: the person opened it, and its page says
    // it. Only what changes after is.
    function tell(key, words) {
      if (key === toldKey) return;
      toldKey = key;
      if (quietUntilTold) {
        quietUntilTold = false;
        return;
      }
      if (words) speak(words);
    }

    // The agent's last reply in a record, to tell a new one from one already said. One still being written
    // (session/liveText.mjs) is said once, when the record holds it.
    function lastReplyOf(rec) {
      const reply = T.items((rec?.entries ?? []).filter((e) => !e.unfiled)).findLast((item) => item.kind === 'assistant');
      return reply ? `${reply.at ?? ''}|${reply.text}` : '';
    }

    function onScroll() {
      if (updating || !session || el.hidden) return;
      const top = scroller.scrollTop;
      const atFoot = scroller.scrollHeight - top - scroller.clientHeight < 8;
      // Any move up by the reader stops following, however close to the foot: a phone's finger moves a few pixels at a
      // time, and a poll or the browser's bar showing while it was still within STICK_PX pulled it back down. Viewport
      // and foot changes leave scrollTop alone, and the bounce at the very foot ends at it, so neither counts.
      if (top < lastScrollTop - 1 && !atFoot) following = false;
      // Following comes back only at the foot itself. Near it is where a phone's reader reads the last answer, moving
      // down it: following again there let the next resize or poll pull them the rest of the way down.
      else if (atFoot) following = true;
      lastScrollTop = top;
      drawJump();
    }
    scroller.addEventListener('scroll', onScroll, { passive: true });
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(keepAtFoot).observe(scroller);
    }
    document.fonts?.ready?.then(keepAtFoot);
    document.fonts?.addEventListener?.('loadingdone', keepAtFoot);

    function toggledDetails(opening) {
      // Closing one can bring the foot back within reach: Jump to latest follows, once the closed log is laid out (a
      // work log's own <details> closes only after its summary's click).
      if (!opening) {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(drawJump);
        else setTimeout(drawJump, 0);
        return;
      }
      // Opening a long work log or diff pushes the foot away so the reader can inspect it; stop following if it did.
      pendingDetailsCheck = true;
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resolveDetailsToggle);
      else setTimeout(resolveDetailsToggle, 0);
    }

    function changed() {
      if (!session) return;
      lastKeyAt = Date.now();
      keepDraft(session.id, field.value);
      M.keepPicks(storage(), session.id, field.value, pickedHere());
      fit();
      drawComposer();
      mentionActive = 0;
      drawMentions();
    }

    // ---- `@` a session (mentions.cjs): its list over the box, and its chips in it.
    // Per session: every session picked into its box since its last send, as mentions.cjs's candidates. One whose chip
    // was taken off stays known here, so the browser's undo that puts the chip's text back puts the chip back too; only
    // those still in the box are kept with the draft and sent.
    const picked = new Map();
    let mentionMatches = [];
    let mentionActive = 0;
    let announced = '';
    const pickedHere = () => picked.get(session?.id) ?? [];
    const storage = () => { try { return window.sessionStorage; } catch { return null; } };

    // The copy under the box: its text, each chip marked, and the box's selection drawn here too, since the box's own
    // text is clear while it holds a chip (a browser paints no selection over clear text). Its right edge follows the
    // box's scrollbar, so both wrap their lines alike.
    function drawMarks() {
      const text = field.value;
      const found = M.ranges(text, pickedHere());
      const selecting = typeof document !== 'undefined' && document.activeElement === field && field.selectionStart !== field.selectionEnd;
      const [selStart, selEnd] = selecting ? [field.selectionStart, field.selectionEnd] : [0, 0];
      const cuts = [...new Set([0, text.length, selStart, selEnd, ...found.flatMap((r) => [r.start, r.end])])].filter((n) => n >= 0 && n <= text.length).sort((x, y) => x - y);
      const nodes = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        const [from, to] = [cuts[i], cuts[i + 1]];
        if (from === to) continue;
        let node = text.slice(from, to);
        if (from >= selStart && to <= selEnd && selEnd > selStart) node = h('span', { class: 'chat-field-sel' }, node);
        const chip = found.find((r) => from >= r.start && to <= r.end);
        if (chip) {
          const cls = `chat-mention-mark${from === chip.start ? ' is-first' : ''}${to === chip.end ? ' is-last' : ''}`;
          node = h('mark', { class: cls }, node);
        }
        nodes.push(node);
      }
      // A last newline takes a line in a box, and none in a div without something after it.
      nodes.push('​');
      fieldMarks.replaceChildren(...nodes);
      field.classList.toggle('has-mentions', found.length > 0);
      fieldMarks.hidden = !found.length;
      if (found.length) fieldMarks.style.right = `${Math.max(0, field.offsetWidth - field.clientWidth)}px`;
      fieldMarks.scrollTop = field.scrollTop;
    }

    // What a screen reader is told, once each: how many sessions match, a pick, a chip taken off.
    function announce(words) {
      if (words === announced) return;
      announced = words;
      mentionLive.textContent = words;
    }

    function hideMentions() {
      if (!mentionMenu.hidden) announce('');
      mentionMenu.hidden = true;
      mentionMatches = [];
      field.setAttribute('aria-expanded', 'false');
      field.removeAttribute('aria-activedescendant');
    }

    const optionId = (c) => `${mentionMenu.id}-${c.id}`;

    function drawMentions() {
      drawMarks();
      const caret = field.selectionStart;
      const typed = caret === field.selectionEnd ? M.query(field.value.slice(0, caret)) : null;
      // A shared session's box offers none: `@` there is a word, as before.
      if (typed === null || !session || !M.offered(W.mentionData?.() ?? null, W, session)) return hideMentions();
      // An `@` that begins a chip already there (just picked, or the caret put back into one) opens nothing.
      const at = caret - typed.length - 1;
      if (M.ranges(field.value, pickedHere()).some((r) => r.start === at)) return hideMentions();
      const inBox = M.kept(field.value, pickedHere());
      const all = M.candidates(W.mentionData?.() ?? null, W, session).filter((c) => !inBox.some((p) => p.id === c.id));
      mentionMatches = M.matching(all, typed);
      mentionActive = Math.min(mentionActive, Math.max(0, mentionMatches.length - 1));
      // Nothing matches what follows a space: that `@` was not a mention, and the list goes.
      if (!mentionMatches.length && /\s/.test(typed)) return hideMentions();
      const rows = mentionMatches.map((c, i) => h('div', {
        class: 'mention-row', role: 'option', id: optionId(c), 'aria-selected': String(i === mentionActive),
        'aria-label': [c.title, c.state.word, c.pr && `pull request ${c.pr}`, `session ${c.id}`].filter(Boolean).join(', '),
        onmousedown: (e) => { e.preventDefault(); pickMention(c); },
        onmousemove: () => { if (mentionActive !== i) { mentionActive = i; drawMentions(); } },
      },
      h('span', { class: 'mention-name' }, c.title),
      h('span', { class: `status is-${c.state.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'word' }, c.state.word)),
      h('span', { class: 'mention-id' }, c.id),
      h('span', { class: 'mention-pr' }, c.pr ?? '')));
      const empty = all.length ? `No session of yours matches “${typed}”.` : 'You have no other running session.';
      // replaceChildren writes a null as the text "null": only what is drawn goes in.
      mentionMenu.replaceChildren(...[
        h('div', { class: 'mention-head', 'aria-hidden': 'true' }, h('b', null, 'Mention a session'), h('span', null, typed ? `“${typed}”` : 'Yours, needs you first')),
        ...(rows.length ? rows : [h('p', { class: 'mention-note', role: 'presentation' }, empty)]),
        narrow.matches || !rows.length ? null : h('p', { class: 'mention-keys', 'aria-hidden': 'true' }, '↑↓ to move · Enter to pick · Esc to close'),
      ].filter(Boolean));
      mentionMenu.hidden = false;
      field.setAttribute('aria-expanded', 'true');
      const active = mentionMatches[mentionActive];
      if (active) field.setAttribute('aria-activedescendant', optionId(active));
      else field.removeAttribute('aria-activedescendant');
      announce(rows.length ? `${rows.length} ${rows.length === 1 ? 'session matches' : 'sessions match'}. Up and down to move, Enter to pick.` : empty);
      mentionMenu.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    }

    // Replaces [start, end) of the box as typing would, so the browser's undo and redo take it back; where the browser
    // will not, it is set, and undo does not reach it.
    function edit(start, end, text) {
      field.focus();
      field.setSelectionRange(start, end);
      const typed = typeof document !== 'undefined' && typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
      if (typed) return;
      field.value = field.value.slice(0, start) + text + field.value.slice(end);
      field.setSelectionRange(start + text.length, start + text.length);
      changed();
    }

    function pickMention(c) {
      const caret = field.selectionStart;
      const typed = M.query(field.value.slice(0, caret));
      if (typed === null) return;
      picked.set(session.id, [...pickedHere().filter((p) => p.id !== c.id), c]);
      edit(caret - typed.length - 1, caret, `${M.token(c)} `);
      hideMentions();
      announce(`Added ${M.token(c)}`);
    }

    // The list's keys, then Backspace and Delete taking a chip off whole. True when the key was one of these.
    function mentionKey(e) {
      // A list left open as the caret moved off its `@` word is closed first, and the key does what it would.
      if (!mentionMenu.hidden && (field.selectionStart !== field.selectionEnd || M.query(field.value.slice(0, field.selectionStart)) === null)) hideMentions();
      if (!mentionMenu.hidden && mentionMatches.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          mentionActive = (mentionActive + (e.key === 'ArrowDown' ? 1 : -1) + mentionMatches.length) % mentionMatches.length;
          drawMentions();
          return true;
        }
        // Shift+Tab moves the focus back, as anywhere: it picks nothing.
        if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
          pickMention(mentionMatches[mentionActive]);
          return true;
        }
      }
      if (!mentionMenu.hidden && e.key === 'Escape') {
        hideMentions();
        return true;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && field.selectionStart === field.selectionEnd && pickedHere().length) {
        const r = (e.key === 'Backspace' ? M.chipBefore : M.chipAfter)(field.value, field.selectionStart, pickedHere());
        if (!r) return false;
        edit(r.start, r.end, '');
        announce(`Removed ${M.token(r.c)}`);
        return true;
      }
      return false;
    }

    function fit() {
      // Keep the thread pinned to the foot while following; otherwise keep the reader's place as the box grows.
      const stick = following || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 8;
      updating = true;
      try {
        W.fitField(field, 240, [scroller]);
        if (stick) {
          following = true;
          scroller.scrollTop = scroller.scrollHeight;
        }
        lastScrollTop = scroller.scrollTop;
      } finally {
        updating = false;
      }
    }

    // Enter sends and Shift+Enter makes a new line, on a keyboard; a phone's Return is a new line, and its Send sends.
    function keydown(e) {
      if (!e.isComposing && mentionKey(e)) return e.preventDefault();
      if (e.key === 'Escape' && !e.isComposing) return escPressed(e);
      if (e.key === 'ArrowUp' && !e.isComposing && recall()) return e.preventDefault();
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || narrow.matches) return;
      e.preventDefault();
      send();
    }

    // ↑ in an empty box, the caret at its start, puts back the person's last message to this conversation, as a
    // terminal's history does: the last one still waiting, else the last of theirs in the record. It sends nothing. Not
    // on a phone, whose keyboard has no ↑; the mention list's own ↑ came first (mentionKey).
    function recall() {
      if (narrow.matches || field.value || field.selectionStart !== 0) return false;
      const waiting = pendingOf(session?.id).at(-1)?.text;
      const last = waiting ?? T.items(ownRecord()?.entries ?? []).findLast((item) => item.kind === 'user' && !T.sessionMessage(item.text))?.text;
      if (!last) return false;
      field.value = last;
      field.setSelectionRange?.(last.length, last.length);
      changed();
      return true;
    }

    // Esc stops the agent's turn, as in its terminal, but only with a second press within ESC_ARMED_MS: the first says
    // so on the hint line, so one stray Esc never stops a turn. Not while the agent is not working.
    function escPressed(e) {
      if (!working()) return;
      e.preventDefault();
      // A held Esc repeats its keydown: that is one press, never the second.
      if (e.repeat) return;
      const now = Date.now();
      if (escArmedUntil > now) {
        escArmedUntil = 0;
        drawHint();
        interrupt();
        return;
      }
      escArmedUntil = now + ESC_ARMED_MS;
      const id = session.id;
      drawHint();
      speak(`Press Esc again to stop ${agent()}`);
      setTimeout(() => { if (id === session?.id) drawHint(); }, ESC_ARMED_MS + 50);
    }

    function pasted(e) {
      const list = [...(e.clipboardData?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      attach(list);
    }

    function dropped(e) {
      dropTarget(false);
      const list = [...(e.dataTransfer?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      attach(list);
    }

    // A drag that carries files (from the computer or another page's): never text or a link.
    function hasFiles(e) {
      return [...(e.dataTransfer?.types ?? [])].includes('Files');
    }

    function dropTarget(on) {
      if (!on) dragDepth = 0;
      dropLabel.hidden = !on;
      composer.classList.toggle('is-drop', on);
    }

    function drawComposer() {
      if (!session) return;
      const id = session.id;
      chips.replaceChildren(...mine().map((f) => chip(id, f)));
      chips.hidden = !mine().length;
      const busy = working();
      stopButton.hidden = !busy;
      sendButton.disabled = Boolean(T.notReady({ text: field.value, files: mine(), sending: sending.has(id) }));
      micButton.classList.toggle('is-live', Boolean(recognition));
      drawHint();
      keepAtFoot();
    }

    function drawHint() {
      if (!session) return;
      const armed = escArmedUntil > Date.now() && working();
      hint.textContent = armed ? `Press Esc again to stop ${agent()}` : narrow.matches ? '' : working() ? `Sent when ${agent()} ends this turn` : fieldFocused ? 'Enter to send · Shift+Enter for a new line' : '';
      const waits = narrow.matches && working();
      queued.hidden = !waits;
      queued.textContent = waits ? `Waits for ${agent()}'s turn to end` : '';
    }

    // A file waiting to go: its name, and while it uploads the percent sent and a thin bar along its foot. One that did not
    // go up stays, its words in `bad` and why in its title, with Retry (the same file again) and ×.
    function chip(id, f) {
      const pct = Math.round((f.progress ?? 0) * 100);
      // The state apart from the name, which alone is cut short: a long name keeps its percent or `not added` in view.
      const state = f.busy ? `${pct}%` : f.failed ? '· not added' : null;
      const take = h('button', { type: 'button', 'aria-label': `Take off ${f.name}`, onclick: () => { files.set(id, (files.get(id) ?? []).filter((x) => x !== f)); drawComposer(); } }, '×');
      const retry = f.failed && h('button', { type: 'button', class: 'chat-chip-retry', 'aria-label': `Retry ${f.name}`, onclick: () => upload(id, f) }, 'Retry');
      const node = h('span', { class: `chat-chip${f.busy ? ' is-busy' : ''}${f.failed ? ' is-failed' : ''}`, title: f.failed ? `Not added: ${f.failed}` : null },
        h('span', { class: 'chat-chip-name' }, f.name), state && h('span', { class: 'chat-chip-state' }, state), retry, take,
        f.busy && h('span', { class: 'chat-chip-bar', 'aria-hidden': 'true', style: `width: ${pct}%` }));
      f.node = node;
      return node;
    }

    // The percent sent, set on the chip in place: drawing the composer at each step would take a × from under a click.
    function drawProgress(id, f) {
      if (id !== session?.id || !f.node) return;
      const pct = Math.round(f.progress * 100);
      const bar = [...f.node.children].find((c) => c.className === 'chat-chip-bar');
      if (bar) bar.style.width = `${pct}%`;
      const state = [...f.node.children].find((c) => c.className === 'chat-chip-state');
      if (state) state.textContent = `${pct}%`;
    }

    async function attach(list) {
      const id = session?.id;
      if (!id) return;
      const uploads = uploadsOf(session);
      if (mine().length + list.length > MAX_FILES) return W.shell.toast(`At most ${MAX_FILES} files in one message`);
      const big = list.find((f) => f.size > MAX_FILE_MB * 1024 * 1024);
      if (big) return W.shell.toast(`${big.name || 'That file'} is over ${MAX_FILE_MB} MB`);
      await Promise.all(list.map((file) => {
        const entry = { name: file.name || `picture.${(file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '')}`, path: null, file, uploads };
        files.set(id, [...(files.get(id) ?? []), entry]);
        return upload(id, entry);
      }));
    }

    // One file up to the session, its chip following: busy with the percent sent, then its path, or failed with why.
    async function upload(id, entry) {
      // Already on its way (a double-click on Retry): one upload of it at a time.
      if (entry.busy) return;
      Object.assign(entry, { busy: true, failed: null, progress: 0 });
      if (id === session?.id) drawComposer();
      const url = `${entry.uploads}/upload?${new URLSearchParams({ name: entry.name, pane: 'none' })}`;
      const { ok, body } = await sendFile(url, entry.file, (done) => { entry.progress = done; drawProgress(id, entry); });
      // Taken off meanwhile: nothing to put back.
      if (!(files.get(id) ?? []).includes(entry)) return;
      if (!ok || !body?.path) {
        Object.assign(entry, { busy: false, failed: body?.error || 'the upload failed' });
        if (id === session?.id) speak(`${entry.name} not added: ${entry.failed}. Retry is on its chip`);
      } else Object.assign(entry, { path: body.path, busy: false });
      if (id === session?.id) drawComposer();
    }

    function listen() {
      const id = session.id;
      const live = W.dictation.dictate(field, {
        heard: () => {},
        // The chips' copy under the box follows the words too: with a chip in it, the box's own text is clear.
        changed: () => { keepDraft(id, field.value); M.keepPicks(storage(), id, field.value, pickedHere()); drawMarks(); fit(); drawComposer(); },
        ended: () => { if (recognition === live) recognition = null; drawComposer(); },
      });
      recognition = live;
      drawComposer();
    }

    async function send() {
      const id = session?.id;
      if (!id || sending.has(id)) return;
      const api = apiOf(session);
      // Enter calls this past Send's disabled button: a file still uploading keeps the draft as it is.
      const uploading = mine().find((f) => f.busy);
      if (uploading) return W.shell.toast(T.notReady({ text: field.value, files: mine(), sending: false }));
      if (recognition) {
        const words = recognition.abort() ?? '';
        recognition = null;
        if (words) field.value = `${field.value.replace(/\s*$/, '')} ${words}`.trimStart();
      }
      const paths = mine().filter((f) => f.path).map((f) => f.path);
      // A file that did not go up is left out of the message, and said so as it goes: not "sent", which the console may
      // still refuse.
      const left = mine().filter((f) => f.failed);
      // As statusd will type it (no control characters), so the bubble is the message the agent's record will hold.
      // Each `@` chip goes as its reference (mentions.cjs): name, link, id and pull request, never its conversation.
      const sentPicks = M.kept(field.value, pickedHere());
      const text = T.typeable([M.expand(field.value.trim(), sentPicks, location.origin), ...paths].filter(Boolean).join('\n'));
      if (!text) return;
      // What goes back in the box if the console refuses it: the chips, not their references.
      const asTyped = T.typeable([field.value.trim(), ...paths].filter(Boolean).join('\n'));
      sending.add(id);
      // `after`: the last message of the person's in the record now, by the session's clock; only a later one can be
      // this one arriving. Unknown while the record was never read.
      // `id`: the page's own, which the console gives back once it sends a message it held.
      // From a kept copy not read again yet, `stale`: the same words sent from elsewhere since must also be recent to
      // read as this one (chatThread.cjs, stillPending).
      const sent = { id: crypto.randomUUID(), text, sentAt: Date.now(), state: 'sending', ...(record?.id === id && { after: T.lastUserAt(record.entries), ...(!current && { stale: true }) }) };
      pending.set(id, [...pendingOf(id), sent]);
      field.value = '';
      keepDraft(id, '');
      // A file that did not go up stays in the box with its Retry, to go with the next message (or this one again, if
      // the console refuses it and puts it back).
      if (left.length) files.set(id, left);
      else files.delete(id);
      if (left.length) W.shell.toast(`Left out of the message: ${left.map((f) => f.name).join(', ')}, which did not upload`, { ms: 6000 });
      picked.delete(id);
      M.keepPicks(storage(), id, '', []);
      hideMentions();
      drawMarks();
      fit();
      drawComposer();
      drawThread(true);
      try {
        const answer = await W.postJson(`${api}/send`, { text, id: sent.id }, { signal: AbortSignal.timeout(T.sendTimeoutMs(text)) });
        // Held by the console while the agent is busy: nothing has reached it yet, and the bubble says so until the
        // agent's record holds it.
        // An answer that could not be read (postJson gives {}) says neither: it waits as a held one does, never let go
        // before the record or the console says what became of it.
        sent.state = answer?.ok !== true ? 'unconfirmed' : answer.held ? 'held' : answer.unknown ? 'unknown' : 'sent';
        if (answer?.unknown) sent.deliveredAt = Date.now();
      } catch (err) {
        // No answer from the console (none in time, the connection lost, a reply cut off or not the console's): it may
        // have gone in, so it is not put back to send again, which could type it twice. The bubble says so, for the
        // agent's record to settle.
        // Unconfirmed: if the console holds it, the next read of the session says so, and it waits as held (reconcile).
        if (!T.consoleRefused(err)) {
          sent.state = 'unconfirmed';
          W.shell.toast('No answer: it may have gone in, or wait to. Check the thread before sending it again', { ms: 6000 });
          return;
        }
        // Back in the box, to send again, unless it is in the agent's box already (a prompt came up as it went in):
        // sending it again would type it twice.
        pending.set(id, pendingOf(id).filter((p) => p !== sent));
        if (!err.typed) {
          // The session the person moved to meanwhile keeps its own box: the text goes to its session's draft, which
          // comes back with it.
          // Before any newer draft the person began meanwhile, a blank line between, so neither is lost.
          const withDraft = (draft) => (draft.trim() ? `${asTyped}\n\n${draft}` : asTyped);
          const back = (known) => [...sentPicks, ...known.filter((c) => !sentPicks.some((p) => p.id === c.id))];
          if (id === session?.id) {
            field.value = withDraft(field.value);
            keepDraft(id, field.value);
            picked.set(id, back(pickedHere()));
            M.keepPicks(storage(), id, field.value, pickedHere());
            drawMarks();
            fit();
          } else {
            const draft = withDraft(readDraft(id));
            keepDraft(id, draft);
            const known = back([...M.readPicks(storage(), id), ...(picked.get(id) ?? [])]);
            picked.set(id, known);
            M.keepPicks(storage(), id, draft, known);
          }
        }
        W.shell.toast(`Not sent: ${err.message}`, { ms: 6000 });
      } finally {
        sending.delete(id);
        if (id === session?.id) {
          drawComposer();
          drawThread(false);
          schedule(0);
        }
      }
    }

    async function interrupt() {
      const id = session?.id;
      if (!id) return;
      stopButton.disabled = true;
      try {
        await W.postJson(`${apiOf(session)}/interrupt`, {});
        W.shell.toast(`Stopping ${agent()}'s turn`);
      } catch (err) {
        W.shell.toast(`Not stopped: ${err.message}`, { ms: 6000 });
      } finally {
        stopButton.disabled = false;
        schedule(0);
      }
    }

    // ---- The thread.

    function nearFoot() {
      return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < STICK_PX;
    }

    function foldOf(key, fallback) {
      const k = `${session.id}:${key}`;
      return folds.has(k) ? folds.get(k) : fallback;
    }

    function workLog(item, live) {
      const open = foldOf(item.key, live);
      // Each call is cut to a line; a click on it opens it to its whole text, wrapped, and is kept as the log's fold is.
      // The row takes the click, so its text can still be selected and copied: a drag that ends with text selected in it
      // opens nothing. The tool's name is the row's button, for the keyboard (Enter or Space reach the row as a click).
      const rows = item.tools.map((tool, n) => {
        const key = `${session.id}:${item.key}:tool:${n}`;
        const wide = folds.get(key) === true;
        const cls = (on) => `chat-tool${tool.error ? ' is-failed' : ''}${on ? ' is-open' : ''}`;
        // The same each time the log is drawn, and unique on a page with two Chats (Home's): the mention list's id is
        // this Chat's own, and the rest is the log's key (chatThread.cjs, itemKeys), made safe for an id, and the row's
        // place in the log.
        const textId = `${mentionMenu.id}-tool-${encodeURIComponent(item.key)}-${n}`;
        const button = h('button', {
          type: 'button', class: 'chat-tool-name', 'aria-expanded': String(wide), 'aria-describedby': textId,
        }, tool.tool);
        const row = h('li', {
          class: cls(wide), title: tool.text || null,
          onclick: (e) => {
            // A mouse's click that ends a drag over the text is a selection, not a toggle. A key's (Enter or Space on the
            // name, whose click has no count) always toggles, whatever is selected.
            const selected = e?.detail !== 0 && typeof window.getSelection === 'function' ? window.getSelection() : null;
            if (selected && !selected.isCollapsed && row.contains(selected.anchorNode)) return;
            const opening = folds.get(key) !== true;
            folds.set(key, opening);
            row.className = cls(opening);
            button.setAttribute('aria-expanded', String(opening));
            toggledDetails(opening);
          },
        },
        button,
        h('span', { class: 'chat-tool-text', id: textId }, tool.text || ''),
        tool.error && h('span', { class: 'chat-tool-failed' }, 'failed'));
        return row;
      });
      // A click is the person's choice, kept across redraws; the open the page sets while the log is live is not.
      const details = h('details', { class: `chat-work${live ? ' is-live' : ''}`, open: open || null },
        h('summary', { onclick: () => { const opening = !details.open; folds.set(`${session.id}:${item.key}`, opening); toggledDetails(opening); } },
          h('span', { class: 'chat-caret', 'aria-hidden': 'true' }, '▸'),
          live && h('span', { class: 'spin', 'aria-hidden': 'true' }),
          h('span', { class: 'chat-work-what' }, T.workSummary(item.tools)),
          item.failed > 0 && h('span', { class: 'chat-work-failed' }, `${item.failed} failed`)),
        h('ul', null, rows));
      return details;
    }

    // What a turn changed (chatThread.cjs turnChanges), under its last work log that edited a file: a line with the
    // files and counts, open while the turn runs and folded once it is over, then a row a file, each folding open to
    // its edits' hunks, drawn in the Diff tab's own classes (rv-file, rv-diff). The record holds what the agent's edit
    // tools changed, never what a command did: a turn that ran one says so, and the Diff tab has the whole branch.
    const STATUS = { add: 'new', delete: 'deleted', rewrite: 'rewritten' };
    function diffLines(hunks) {
      return hunks.flatMap((hunk) => [
        h('span', { class: 'rv-line hunk' }, hunk.head || '@@'),
        ...hunk.lines.map((line) => h('span', { class: `rv-line ${line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : ''}` }, line || ' ')),
      ]);
    }

    function changedFile(f, changes) {
      const key = `${session.id}:diff:${changes.turn}:${f.path}`;
      const slash = f.path.lastIndexOf('/');
      const hunks = f.edits.flatMap((e) => e.hunks);
      const notes = [
        f.edits.some((e) => e.all) && 'Replaced every occurrence in the file.',
        f.edits.some((e) => e.rewrite) && 'Rewrote the whole file: its old lines are not in the record, the Diff tab has them.',
        f.op === 'delete' && !hunks.length && 'Deleted the file.',
        f.cut && 'Cut here to keep the chat light: the Diff tab has the whole change.',
      ].filter(Boolean);
      const details = h('details', { class: 'rv-file chat-diff-file', open: folds.get(key) || null },
        h('summary', { onclick: () => { const opening = !details.open; folds.set(key, opening); toggledDetails(opening); } },
          h('span', { class: 'rv-path', title: f.to ? `${f.path} → ${f.to}` : f.path },
            slash >= 0 && h('span', { class: 'rv-dir' }, f.path.slice(0, slash + 1)), h('b', null, f.path.slice(slash + 1)),
            f.to && h('span', { class: 'rv-dir' }, ` → ${f.to}`)),
          STATUS[f.op] && h('span', { class: `rv-status is-${f.op === 'add' ? 'added' : f.op === 'delete' ? 'removed' : 'modified'}` }, STATUS[f.op]),
          h('span', { class: 'rv-counts' }, h('span', { class: 'rv-add' }, `+${f.add}`), ' ', h('span', { class: 'rv-del' }, `−${f.del}`))),
        hunks.length > 0 && h('pre', { class: 'rv-diff' }, diffLines(hunks)),
        notes.map((note) => h('p', { class: 'rv-note-line' }, note)));
      return details;
    }

    function turnDiff(changes, live) {
      const key = `${session.id}:diff:${changes.turn}`;
      const n = changes.files.length;
      const details = h('details', { class: `chat-diff${live ? ' is-live' : ''}`, open: (folds.has(key) ? folds.get(key) : live) || null },
        h('summary', { onclick: () => { const opening = !details.open; folds.set(key, opening); toggledDetails(opening); } },
          h('span', { class: 'chat-caret', 'aria-hidden': 'true' }, '▸'),
          live && h('span', { class: 'spin', 'aria-hidden': 'true' }),
          h('span', { class: 'chat-diff-what' }, live ? `Changing ${n} file${n === 1 ? '' : 's'}` : `Changed ${n} file${n === 1 ? '' : 's'}`),
          h('span', { class: 'rv-counts' }, h('span', { class: 'rv-add' }, `+${changes.add}`), ' ', h('span', { class: 'rv-del' }, `−${changes.del}`))),
        h('div', { class: 'chat-diff-files' }, changes.files.map((f) => changedFile(f, changes))),
        h('p', { class: 'chat-diff-foot' },
          changes.commands ? 'Commands may have changed files too: see the ' : 'This turn\'s edits. The whole branch is on the ',
          h('button', { type: 'button', class: 'chat-link', onclick: openDiff }, 'Diff tab'), '.'));
      return details;
    }

    // claude's plan (plan mode's ExitPlanMode), whole: its approval is on the Needs you line under the thread.
    function planCard(item, said) {
      return h('div', { class: 'chat-ask chat-plan' },
        h('div', { class: 'chat-ask-head' }, h('b', null, `${agent()}'s plan`), h('span', { class: 'chat-ask-state' }, said)),
        h('div', { class: 'chat-said' }, markdownNodes(item.text)),
        item.cut && h('p', { class: 'chat-ask-note' }, 'Cut here to keep the chat light: the TUI tab has the whole plan.'));
    }

    function invalidateAsk(key) {
      const prefix = `ask:${key}:`;
      for (let i = 0; i < threadSigs.length; i++) {
        if (threadSigs[i].startsWith(prefix)) threadSigs[i] = '';
      }
    }

    // A message another session of the person's typed in (chatThread.cjs, sessionMessage): drawn as that session's,
    // never as the person's bubble, with its name as a link to it, folded when long. A long one was typed short, the
    // whole saved in a file the agent reads: the card says so, and where the person reads it (the sender's own Chat).
    function fromSession(from) {
      const link = h('a', { class: 'chat-from-name', href: `/s/${from.id}` }, from.title || `session ${from.id}`);
      const body = h('div', { class: 'chat-from-body chat-said' }, markdownNodes(from.body));
      const long = from.body.length > FOLD_CHARS || from.body.split('\n').length > FOLD_LINES;
      const card = h('div', { class: `chat-from${long ? ' is-folded' : ''}`, role: 'note', 'aria-label': `Message from ${from.title || `session ${from.id}`}` },
        h('div', { class: 'chat-from-head' },
          h('span', { class: 'chat-from-who' }, 'From ', link),
          h('span', { class: 'chat-from-rel' }, from.relation)),
        body);
      if (long) {
        const more = h('button', { type: 'button', class: 'chat-from-more', 'aria-expanded': 'false' }, 'Show all');
        more.addEventListener('click', () => {
          const folded = card.classList.toggle('is-folded');
          more.textContent = folded ? 'Show all' : 'Show less';
          more.setAttribute('aria-expanded', String(!folded));
        });
        card.append(more);
      }
      if (from.savedChars) {
        card.append(h('p', { class: 'chat-from-note' },
          `The whole message, ${from.savedChars.toLocaleString()} characters, went to ${agent()} as a file in this session: `,
          h('code', {}, from.savedPath), '. ', h('a', { href: `/s/${from.id}` }, 'Open the sending session'), '.'));
      }
      card.append(h('p', { class: 'chat-from-note' }, `Typed in by that session, not by you: ${agent()} answers it there.`));
      return card;
    }

    // What the agent asked, with its options. The open one takes the person's picks (one a question, or several where
    // it takes several) or an answer of their own typed in the row under them, as claude's Type something takes it, and
    // Send answers has the session type them into the agent's picker.
    function askCard(item, open) {
      const key = `${session.id}:${item.key}`;
      const sent = answers.get(key);
      const live = open && T.canAnswer(item) && sent?.state !== 'sending' && sent?.state !== 'sent';
      const chosen = picks.get(key) ?? [];
      const typed = owns.get(key) ?? [];
      const said = item.answered ? 'Answered' : item.declined || ended() ? 'Not answered'
        : sent?.state === 'sending' ? 'Sending your answers…' : sent?.state === 'sent' ? `Sent, waiting for ${agent()}` : 'Waiting for your answer';
      const several = item.questions.length > 1;
      const anyMulti = item.questions.some((q) => q.multiSelect);
      // Read from the maps each time, not from this drawing's copy: typing changes them without drawing the card again.
      const isOn = (q, qi, oi) => {
        const now = picks.get(key) ?? [];
        return q.multiSelect ? (now[qi] ?? []).includes(oi) : now[qi] === oi;
      };
      const ownOn = (q, qi) => (q.multiSelect ? Boolean(T.ownText((owns.get(key) ?? [])[qi])) : (picks.get(key) ?? [])[qi] === 'own');
      const refreshed = () => {
        if (answers.get(key)?.state === 'refused') answers.delete(key);
      };
      // A click or its number's key: set in place (sync), so the focus stays where it is and the next key picks again.
      // A refusal shown under the options goes with the new pick, which draws the card again.
      const pick = (q, qi, oi) => {
        const next = [...(picks.get(key) ?? [])];
        if (q.multiSelect) {
          const on = next[qi] ?? [];
          next[qi] = on.includes(oi) ? on.filter((n) => n !== oi) : [...on, oi];
        } else next[qi] = oi;
        picks.set(key, next);
        const wasRefused = answers.get(key)?.state === 'refused';
        refreshed();
        if (wasRefused) drawThread(false);
        else sync();
        return isOn(q, qi, oi);
      };
      // Typing marks the own row picked (turned on, for a multi-select one) without drawing the card again, which would
      // take the field from under the person's fingers: the rows and Send are set in place (sync below).
      const rows = [];
      // Each question's own-answer field, and its group of options, for the number keys (digit below).
      const ownFields = [];
      const groups = [];
      let send = null;
      let note = null;
      const noteText = (body) => (body ? `${agent()} gets ${several ? 'them' : 'it'} in its terminal`
        : anyMulti ? (several ? 'Answer each question: pick options or type your own' : 'Pick any, or type your own')
          : several ? 'Pick one for each question, or type your own' : 'Pick one, or type your own');
      const sync = () => {
        const body = T.answerBody(item, picks.get(key) ?? [], owns.get(key) ?? []);
        for (const { q, qi, oi, row, mark } of rows) {
          const on = oi === 'own' ? ownOn(q, qi) : isOn(q, qi, oi);
          row.setAttribute('aria-pressed', on ? 'true' : 'false');
          mark.hidden = !on;
        }
        if (send) send.disabled = !body;
        if (note) note.firstChild.textContent = noteText(body);
        // The DOM was updated in place without drawThread: invalidate its cached signature so a pick back to the prior option redraws it.
        invalidateAsk(key);
      };
      const optionRow = (q, qi, oi, label) => {
        const mark = h('span', { class: 'chat-opt-mark', 'aria-hidden': 'true', hidden: !isOn(q, qi, oi) }, '✓');
        const row = h('button', {
          type: 'button', class: 'chat-opt', 'aria-pressed': isOn(q, qi, oi) ? 'true' : 'false', 'data-keep': `opt:${key}:${qi}:${oi}`, onclick: () => pick(q, qi, oi),
        }, h('span', { class: 'chat-opt-n' }, `${oi + 1}.`),
        h('span', { class: 'chat-opt-label' }, label, q.descriptions?.[oi] && h('span', { class: 'chat-opt-desc' }, q.descriptions[oi])), mark);
        rows.push({ q, qi, oi, row, mark });
        return row;
      };
      const ownRow = (q, qi) => {
        const mark = h('span', { class: 'chat-opt-mark', 'aria-hidden': 'true', hidden: !ownOn(q, qi) }, '✓');
        const input = h('input', {
          type: 'text', class: 'chat-opt-own-field', maxlength: '1000', enterkeyhint: 'send', autocomplete: 'off',
          placeholder: 'Type your own answer', 'aria-label': `Your own answer to: ${q.question}`, 'data-keep': `own:${key}:${qi}`,
          oninput: (e) => {
            const nextTyped = [...(owns.get(key) ?? [])];
            nextTyped[qi] = e.target.value;
            owns.set(key, nextTyped);
            if (!q.multiSelect && T.ownText(e.target.value)) {
              const next = [...(picks.get(key) ?? [])];
              next[qi] = 'own';
              picks.set(key, next);
            }
            refreshed();
            sync();
          },
          onfocus: () => {
            if (q.multiSelect || !T.ownText(input.value)) return;
            const next = [...(picks.get(key) ?? [])];
            next[qi] = 'own';
            picks.set(key, next);
            sync();
          },
          onkeydown: (e) => {
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            if (T.answerBody(item, picks.get(key) ?? [], owns.get(key) ?? [])) sendAnswers(item, key);
          },
        });
        input.value = typed[qi] ?? '';
        ownFields[qi] = input;
        const row = h('div', { class: 'chat-opt chat-opt-own', 'aria-pressed': ownOn(q, qi) ? 'true' : 'false', onclick: () => input.focus() },
          h('span', { class: 'chat-opt-n' }, `${q.options.length + 1}.`), input, mark);
        rows.push({ q, qi, oi: 'own', row, mark });
        return row;
      };
      const optionList = (q, qi) => {
        if (!live) {
          const own = sent && T.ownText(typed[qi]) && ownOn(q, qi) && h('li', { class: 'is-picked' }, T.ownText(typed[qi]));
          return (q.options.length > 0 || own) && h('ol', null, ...q.options.map((o, oi) => h('li', { class: sent && isOn(q, qi, oi) ? 'is-picked' : null }, o)), own);
        }
        const group = h('div', { class: 'chat-opts', role: 'group', 'aria-label': q.multiSelect ? `${q.question} (pick any)` : q.question },
          ...q.options.map((o, oi) => optionRow(q, qi, oi, o)), ownRow(q, qi));
        groups[qi] = group;
        return group;
      };
      const body = T.answerBody(item, chosen, typed);
      const agentTab = (text) => h('button', { type: 'button', class: 'chat-link', onclick: openTerminal }, text);
      let foot = null;
      if (live) {
        send = h('button', { type: 'button', class: 'btn btn-sm btn-plain chat-ask-send', disabled: !body, onclick: () => sendAnswers(item, key) }, several ? 'Send answers' : 'Send answer');
        note = h('span', { class: 'chat-ask-note' }, noteText(body), ' · or answer in the ', agentTab('TUI tab'));
        // The number keys, on a keyboard: each option's, and the own answer's row last.
        const most = Math.max(...item.questions.map((q) => q.options.length + 1));
        foot = h('div', { class: 'chat-ask-foot' }, send, note, !narrow.matches && h('span', { class: 'chat-ask-keys', 'aria-hidden': 'true' }, `1–${most} to pick`));
      }
      // A digit while the card or a button in it has the focus picks that option of the question the focus is in (else
      // the first not answered yet), as a click does: a multi-select's turns on or off. The own answer's number goes to
      // its field. In that field, as in the composer, a digit is text.
      const hasAnswer = (q, qi) => {
        const p = (picks.get(key) ?? [])[qi];
        return q.multiSelect ? Boolean(p?.length) || Boolean(T.ownText((owns.get(key) ?? [])[qi])) : p !== undefined && p !== null;
      };
      const digit = (e) => {
        if (!/^[1-9]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        if (ownFields.includes(e.target)) return;
        const inGroup = groups.findIndex((g) => g?.contains(e.target));
        const unanswered = item.questions.findIndex((q, qi) => !hasAnswer(q, qi));
        const qi = inGroup !== -1 ? inGroup : Math.max(0, unanswered);
        const q = item.questions[qi];
        const n = Number(e.key);
        if (n <= q.options.length) {
          e.preventDefault();
          speak(pick(q, qi, n - 1) ? `Picked ${n}` : `Took off ${n}`);
        } else if (n === q.options.length + 1 && ownFields[qi]) {
          e.preventDefault();
          ownFields[qi].focus();
        }
      };
      const refused = sent?.state === 'refused' && !item.answered && !item.declined
        && h('p', { class: 'chat-ask-error', role: 'alert' }, `Not answered: ${sent.error}. `, agentTab('Answer in the TUI tab'));
      const card = h('div', live ? {
        class: 'chat-ask is-open', role: 'group', 'aria-label': `${agent()} asks`, tabindex: '-1', 'data-keep': `ask:${key}`, onkeydown: digit,
      } : { class: 'chat-ask' },
        h('div', { class: 'chat-ask-head' }, h('b', null, `${agent()} asks`), h('span', { class: 'chat-ask-state' }, said)),
        // The question as claude wrote it, markdown and all: a plan put to the person is paragraphs, lists and code.
        ...item.questions.map((q, qi) => h('div', { class: 'chat-ask-q' },
          h('div', { class: 'chat-said chat-ask-text' }, markdownNodes(q.question)),
          q.multiSelect && h('p', { class: 'chat-ask-many' }, 'Pick any'), optionList(q, qi))),
        refused, foot);
      if (live) liveCard = { key, node: card };
      return card;
    }

    async function sendAnswers(item, key) {
      const id = session?.id;
      const body = T.answerBody(item, picks.get(key) ?? [], owns.get(key) ?? []);
      if (!id || !body) return;
      const api = apiOf(session);
      answers.set(key, { state: 'sending' });
      drawThread(false);
      try {
        await W.postJson(`${api}/answer`, body, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        answers.set(key, { state: 'sent' });
      } catch (err) {
        answers.set(key, { state: 'refused', error: err.name === 'TimeoutError' ? `no answer in ${SEND_TIMEOUT_MS / 1000} s` : err.message });
      } finally {
        if (id === session?.id) {
          drawThread(false);
          schedule(0);
        }
      }
    }

    async function answerApproval(decision) {
      const id = session?.id;
      const shown = prompt?.id === id ? prompt.prompt : null;
      if (!shown || approval?.busy) return;
      // Asked here, before the line is drawn again: its buttons are drawn anew as the answer goes (Approving…), which
      // takes the focus from the one pressed.
      const fromButton = status.contains(document.activeElement);
      approval = { busy: decision, error: null };
      drawStatus();
      try {
        await W.postJson(`${apiOf(session)}/answer`, { kind: 'approval', decision, key: shown.key }, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        approval = null;
        foldedApproval = null;
        answered = { id, decision, prompt: JSON.stringify(shown) };
        // The buttons go with the answer: the focus that was on one goes to the box, not to the page's top.
        // Wherever the Chat is, Home's included: `focusOnShow` is about showing a conversation, not answering one.
        if (fromButton && id === session?.id) setTimeout(() => field.focus({ preventScroll: true }), 0);
        prompt = { id, prompt: null };
        W.shell.toast(decision === 'approve' ? `Approved: ${agent()} carries on`
          : shown.plan ? `${agent()} keeps planning: say what to change below` : `Denied: ${agent()} was told no`);
      } catch (err) {
        approval = { busy: null, error: err.name === 'TimeoutError' ? `no answer in ${SEND_TIMEOUT_MS / 1000} s` : err.message };
      } finally {
        if (id === session?.id) {
          drawStatus();
          schedule(0);
        }
      }
    }

    function messageSpecs() {
      const specs = [];
      // A running session's says why over the composer (Not up to date, with the TUI tab), and goes on reading.
      if (readError && !record && ended()) {
        const text = `Nothing to show: ${readError}.`;
        return [{ sig: `err:${text}`, build: () => h('p', { class: 'chat-empty' }, text) }];
      }
      if (!record) return [{ sig: 'loading', build: () => h('p', { class: 'chat-empty' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Reading the conversation…') }];
      const waiting = T.stillPending(pendingOf(session.id), record.entries);
      pending.set(session.id, waiting);
      const list = T.items(record.entries);
      if (record.partial) specs.push(earlierSpec());
      const who = agent();
      const isEnded = ended();
      if (!list.length && !waiting.length && isEnded) specs.push({ sig: 'empty:ended', build: () => h('p', { class: 'chat-empty' }, 'No messages were saved from this session.') });
      else if (!list.length && !waiting.length && record.writtenAt === null && (session.state === 'working' || session.state === 'needs-you')) {
        // The agent is at work, and Chat has no record of it: say so, rather than an empty thread.
        specs.push({
          sig: `norecord:${who}`,
          build: () => h('div', { class: 'chat-empty' },
            h('b', null, `${who} is at work, and Chat cannot read its conversation yet`),
            h('span', null, 'This conversation continues in the ', h('button', { type: 'button', class: 'chat-link', onclick: openTerminal }, 'TUI tab'),
              ': Chat shows it here once the agent\'s record of it is there.')),
        });
      } else if (!list.length && !waiting.length) {
        specs.push({
          sig: `empty:${who}`,
          build: () => h('div', { class: 'chat-empty' },
            h('b', null, `No messages with ${who} yet`),
            h('span', null, 'Write one below. What it does shows here as it works; its terminal is on the TUI tab.')),
        });
      }
      const live = working();
      const lastAsk = list.findLastIndex((item) => item.kind === 'ask');
      const changes = T.turnChanges(list);
      // The turn still running: everything after the person's last message.
      const lastTurn = list.findLastIndex((item) => item.kind === 'user');
      // The page's marks, each before the first item written after it, and the rest after the last.
      const shownMarks = [...marks()].sort((a, b) => a.at - b.at);
      let nextMark = 0;
      const marksUntil = (at) => {
        const run = [];
        while (nextMark < shownMarks.length && shownMarks[nextMark].at <= at) run.push(shownMarks[nextMark++]);
        if (run.length && marksRun) specs.push(...marksRun(run, { toggled: toggledDetails }));
        else for (const mark of run) specs.push({ sig: `m:${mark.key}`, build: mark.build });
      };
      // When each item was written: a line where the thread moves on a day, or after a pause of over half an hour. Its
      // sig is its time and its words, which change only at midnight, so a redraw keeps it as it keeps the rest.
      let prevAt = null;
      const now = Date.now();
      drawnDay = new Date(now).toDateString();
      list.forEach((item, i) => {
        const at = Date.parse(item.at ?? '');
        if (!Number.isNaN(at)) marksUntil(at);
        if (T.needsDivider(prevAt, at)) {
          const words = T.dayLabel(at, now);
          specs.push({ sig: `t:${at}:${words}`, build: () => h('p', { class: 'chat-note chat-day' }, h('span', null, words)) });
        }
        if (!Number.isNaN(at)) prevAt = at;
        const from = item.kind === 'user' ? T.sessionMessage(item.text) : null;
        if (from) specs.push({ sig: `f:${item.text}`, build: () => fromSession(from) });
        else if (item.kind === 'user') specs.push({ sig: `u:${item.at ?? ''}:${item.text}`, build: () => h('div', { class: 'chat-user' }, h('div', { class: 'chat-bubble' }, bubbleText(item.text)), itemFoot(item, 'your message')) });
        else if (item.kind === 'assistant') specs.push({ sig: `a:${item.at ?? ''}:${item.text}`, build: () => h('div', { class: 'chat-reply' }, h('div', { class: 'chat-said' }, markdownNodes(item.text)), itemFoot(item, `${who}'s reply`)) });
        else if (item.kind === 'note') specs.push({ sig: `n:${item.text}`, build: () => h('p', { class: 'chat-note' }, item.text) });
        else if (item.kind === 'plan') {
          const said = item.answered ? 'Approved' : item.declined || isEnded ? 'Not approved' : 'Waiting for your approval';
          specs.push({ sig: `plan:${item.key}:${said}:${who}:${item.text}`, build: () => planCard(item, said) });
        }
        else if (item.kind === 'ask') {
          const open = !isEnded && i === lastAsk && i === list.length - 1;
          const key = `${session.id}:${item.key}`;
          const sig = `ask:${key}:${open}:${item.answered}:${item.declined}:${isEnded}:${who}:${JSON.stringify([item.questions, picks.get(key) ?? null, owns.get(key) ?? null, answers.get(key) ?? null])}`;
          specs.push({ sig, build: () => askCard(item, open) });
        } else {
          const liveWork = live && i === list.length - 1;
          const sig = `w:${session.id}:${item.key}:${liveWork}:${item.failed}:${item.tools.map((t) => `${t.tool}\0${t.text || ''}\0${t.error ? 1 : 0}`).join('\x01')}`;
          specs.push({ sig, build: () => workLog(item, liveWork) });
          if (changes.has(item.key)) {
            const ch = changes.get(item.key);
            const liveDiff = live && i > lastTurn;
            specs.push({ sig: `d:${session.id}:${ch.turn}:${liveDiff}:${JSON.stringify(ch)}`, build: () => turnDiff(ch, liveDiff) });
          }
        }
      });
      marksUntil(Infinity);
      for (const p of waiting) {
        specs.push({
          sig: `p:${p.id ?? ''}:${p.state}:${who}:${p.text}`,
          build: () => h('div', { class: 'chat-user is-pending' },
            h('div', { class: 'chat-bubble' }, bubbleText(p.text)),
            pendingFoot(p, who)),
        });
      }
      return specs;
    }

    // Over the thread's first entry while older ones are left out: the note, and while the session's statusd can read
    // back (chatThread.cjs, canLoadEarlier), Load earlier messages. A stopped session's copy kept no more than it shows.
    function earlierSpec() {
      const can = T.canLoadEarlier(record, ended());
      const loading = earlierRead?.id === session.id;
      const words = `Older messages are left out: this shows the newest of a long conversation.${record.saved ? ' Earlier messages were not kept.' : ''}`;
      return {
        sig: `partial:${can}:${loading}:${record.saved ? 'saved' : ''}:${can ? earlierError ?? '' : ''}`,
        build: () => h('div', { class: 'chat-earlier' },
          h('p', { class: 'chat-note' }, words),
          can ? h('button', { type: 'button', class: 'btn btn-sm btn-plain', 'data-keep': 'earlier', disabled: loading, onclick: loadEarlier },
            loading ? 'Loading earlier messages…' : 'Load earlier messages') : null,
          can && earlierError ? h('p', { class: 'chat-note chat-earlier-error' }, `Not loaded: ${earlierError}.`) : null),
      };
    }

    // Load earlier messages: the entries before the thread's first, put before it with the reader's place kept, and
    // said through the status region. From the click on, each read of the newest is joined to what is shown
    // (keepsEarlier), so none drops the entries this read ends at while it is on its way.
    async function loadEarlier() {
      if (!session || earlierRead || !T.canLoadEarlier(record, ended())) return;
      const id = session.id;
      const before = record.entries[0].id;
      record = { ...record, keepsEarlier: true };
      earlierRead = { id, before };
      earlierError = null;
      // Only the top changes, here and in each redraw below: nothing new below, the reader's place kept.
      drawThread(false, { keepPlace: true });
      let answer = null;
      let failed = null;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), READ_TIMEOUT_MS);
      try {
        answer = await W.getJson(`${apiOf(session)}/transcript?before=${encodeURIComponent(before)}&limit=${LIMIT}`, { signal: controller.signal });
      } catch (err) {
        failed = T.readFailure(err, READ_TIMEOUT_MS).error ?? 'try again';
      } finally {
        clearTimeout(timeout);
      }
      // Another conversation shown meanwhile: it dropped this one's read (show).
      if (earlierRead?.id !== id || earlierRead.before !== before || session?.id !== id) return;
      earlierRead = null;
      if (failed) earlierError = failed;
      else if (answer?.earlier !== true || answer.earlierKept === false) {
        // A statusd from before `before`, which answered the newest entries instead, or a copy that kept no more: the
        // note stays, with no button.
        record = { ...record, noEarlier: true };
      } else if (!answer.entries?.length && answer.partial) {
        // Nothing found in as far as one read goes back, with more before it (a long stretch the record shows nothing
        // of): another click would read the same, so the button goes.
        record = { ...record, noEarlier: true };
        drawThread(false, { keepPlace: true });
        speak('No earlier messages could be read');
        return;
      } else if (record.entries[0]?.id === before) {
        const { record: next, added } = T.withEarlier(record, answer);
        record = next;
        drawThread(false, { keepPlace: true });
        speak(added ? `Loaded ${added} earlier message${added === 1 ? '' : 's'}` : 'No earlier messages');
        return;
      }
      drawThread(false, { keepPlace: true });
    }

    // Under a reply or a bubble: when it was written, and Copy for its text as the record holds it (Markdown and all).
    // Shown on hover and on the focus (Copy is its tab stop), always on a phone.
    function itemFoot(item, what) {
      const at = Date.parse(item.at ?? '');
      const time = Number.isNaN(at) ? null : h('time', { class: 'chat-time', datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString() }, T.clockTime(at));
      const copy = h('button', { type: 'button', class: 'chat-copy chat-copy-item', title: `Copy ${what}`, 'aria-label': `Copy ${what}`, onclick: () => copyText(item.text) }, 'Copy');
      return h('div', { class: 'chat-item-foot' }, time, copy);
    }

    // A waiting message's short tag, and Why?, which opens the whole sentence (pendingLabel). It stays open as the
    // bubble is drawn again, by the message's id.
    function pendingFoot(p, who) {
      const { tag, why } = T.pendingTag(p.state, who);
      if (!why) return h('span', { class: 'chat-sent' }, tag);
      const key = `${session.id}:why:${p.id ?? p.text}`;
      const open = folds.get(key) === true;
      const textId = `${mentionMenu.id}-why-${String(p.id ?? p.sentAt ?? '').replace(/[^\w-]/g, '')}`;
      const text = h('p', { class: 'chat-why-text', id: textId, hidden: !open }, why);
      const button = h('button', {
        type: 'button', class: 'chat-why', 'aria-expanded': String(open), 'aria-controls': textId,
        onclick: () => {
          const opening = folds.get(key) !== true;
          folds.set(key, opening);
          text.hidden = !opening;
          button.setAttribute('aria-expanded', String(opening));
          toggledDetails(opening);
        },
      }, 'Why?');
      return h('div', { class: 'chat-pending-foot' }, h('span', { class: 'chat-sent' }, tag, ' · ', button), text);
    }

    // The person's words, each `@` reference in them drawn as the chip it was sent from, a link to that session.
    function bubbleText(text) {
      return M.parts(text).map((p) => (typeof p === 'string' ? p : h('a', {
        class: 'chat-mention', href: `/s/${p.id}`, title: `Session ${p.id}${p.pr ? ` · PR ${p.pr}` : ''}`,
      }, `@${p.title}`)));
    }

    // keepPlace: entries were put before the thread's first (loadEarlier). What was on screen stays where it was: as far
    // from the foot as before, since nothing came after it.
    function drawThread(follow, { keepPlace = false } = {}) {
      if (!session) return;
      if (follow) {
        pendingDetailsCheck = false;
        following = true;
      } else {
        resolveDetailsToggle();
      }
      // Following alone says it (onScroll keeps it): a reader who moved up a little is reading, not at the foot.
      const stick = following && !keepPlace;
      const top = scroller.scrollTop;
      const fromFoot = scroller.scrollHeight - top;
      const specs = messageSpecs();
      let same = 0;
      while (same < threadSigs.length && same < specs.length && threadSigs[same] === specs[same].sig) same++;
      const changed = same !== threadSigs.length || same !== specs.length;
      updating = true;
      try {
        if (changed) {
          // A field of the thread's being typed in (an own answer) is drawn again with the rest: the new one takes the
          // focus and the caret back, so a read that lands mid-word takes nothing from under the person's fingers.
          const typing = document.activeElement?.dataset?.keep && thread.contains(document.activeElement) ? document.activeElement : null;
          const caret = typing && [typing.selectionStart, typing.selectionEnd];
          // Keep unchanged leading nodes in place so polling does not collapse scrollHeight to 0 and jolt iOS scroll.
          if (same > 0 && thread.children.length === threadSigs.length && typeof thread.lastChild?.remove === 'function') {
            while (thread.children.length > same) thread.lastChild.remove();
            if (same < specs.length) thread.append(...specs.slice(same).map((s) => s.build()));
          } else {
            thread.replaceChildren(...specs.map((s) => s.build()));
          }
          threadSigs = specs.map((s) => s.sig);
          if (typing && !typing.isConnected) {
            const again = [...thread.querySelectorAll('[data-keep]')].find((n) => n.dataset.keep === typing.dataset.keep);
            if (again) {
              again.focus({ preventScroll: true });
              if (typeof caret[0] === 'number' && typeof again.setSelectionRange === 'function') again.setSelectionRange(caret[0], caret[1]);
            }
          }
        }
        // Size the foot before pinning so a newly shown Working or Needs you bar does not push the foot up after.
        renderStatus();
        if (stick) scroller.scrollTop = scroller.scrollHeight;
        else if (keepPlace) scroller.scrollTop = scroller.scrollHeight - fromFoot;
        else if (changed && scroller.scrollTop !== top) scroller.scrollTop = top;
        lastScrollTop = scroller.scrollTop;
        // What was put above is not new below.
        if (changed && !stick && !keepPlace && threadSigs.length) unseen = true;
      } finally {
        updating = false;
      }
      drawJump();
      focusNewQuestion();
    }

    // A question that opens while the conversation is shown takes the focus, for its number keys, unless the person is
    // writing: the box holds text, or was typed in a moment ago. Never from somewhere else on the page, and not on a
    // phone, which has no number keys to pick with. The one open when the conversation was first read is not new.
    function focusNewQuestion() {
      const node = liveCard?.node;
      const key = node && thread.contains(node) ? liveCard.key : null;
      if (!askSeen) {
        if (!ownRecord()) return;
        askSeen = true;
        focusedAsk = key;
        return;
      }
      if (!key || key === focusedAsk) return;
      // Typed in a moment ago with nothing in the box: asked again at the next draw, once the typing has stopped.
      if (!field.value.trim() && Date.now() - lastKeyAt < TYPING_MS) return;
      focusedAsk = key;
      if (narrow.matches || el.hidden || field.value.trim()) return;
      const active = document.activeElement;
      if (active && active !== document.body && !el.contains(active)) return;
      // Already in the card (its own answer's field, put there before this read): the focus stays where it is.
      if (node.contains(active)) return;
      node.focus({ preventScroll: true });
    }

    // Over the composer: what the agent is doing, as a word. Yellow only when it waits on the person.
    function renderNotice() {
      const text = staleText();
      notice.replaceChildren(...(text ? [
        h('span', { class: 'chat-needs-text' }, h('b', null, 'Not up to date'), ` · ${text}`),
        h('button', { type: 'button', class: 'btn btn-sm btn-plain', onclick: openTerminal }, 'TUI tab'),
      ] : []));
    }

    // Why the thread may be behind the agent, or null while it is current: a read that failed, or one that has not
    // answered for a while. A stopped session's copy is read once, and is what it is.
    // A first look whose read has not answered says so too, with the TUI tab beside it, rather than a spinner alone.
    function staleText(now = Date.now()) {
      if (!session || ended()) return null;
      const since = readAt ? ` since ${new Date(readAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : !record ? ' yet' : '';
      if (readError) return `not read${since}: ${readError}. Trying again; the TUI tab shows ${agent()} live`;
      if (readingSince && now - readingSince > STALE_MS) return `not read${since}: the session is slow to answer. Still trying; the TUI tab shows ${agent()} live`;
      return null;
    }

    function renderStatus() {
      if (!session) return;
      renderNotice();
      if (ended()) {
        status.className = 'chat-status is-ended';
        status.replaceChildren(...[endedFoot(session, ownRecord())].flat().filter(Boolean));
        tell('ended', '');
        return;
      }
      const state = session.state;
      // Answered from here: the agent has it, and the console's state follows a few seconds later.
      if (state === 'needs-you' && !asking() && answered?.id === session.id) {
        status.className = 'chat-status';
        status.replaceChildren(h('span', null, h('b', null, answered.decision === 'approve' ? 'Approved' : 'Denied'), ` · waiting for ${agent()}`));
        tell(`answered:${answered.decision}`, answered.decision === 'approve' ? 'Approved' : 'Denied');
        return;
      }
      if (state === 'needs-you' || asking()) {
        status.className = 'chat-status is-needs';
        // Not read yet: the pane is being asked what it shows, which takes one call; the TUI tab's words wait for its answer.
        // A plan approval is answered from the plan in the thread: until the record is read, it is still being read (a
        // record that cannot be read leaves it to the TUI tab, below).
        // A copy kept from an earlier look (not `current` yet) may not hold the plan either.
        if (!asking() && (prompt?.id !== session.id || (prompt.prompt?.plan && (!ownRecord() || !current) && !readError))) {
          status.replaceChildren(h('span', null, h('b', null, 'Needs you'), ` · Reading what ${agent()} asks…`));
          return;
        }
        let shown = !asking() && prompt.prompt?.kind === 'approval' ? prompt.prompt : null;
        // A plan the thread does not show whole (cut, or not in the record read) is answered where it can be read.
        // Nor one shown from a copy kept from an earlier look that could not be read again since: the plan may be another.
        if (shown?.plan && (!current || !T.planShownWhole(T.items(ownRecord()?.entries ?? [])))) shown = { ...shown, complete: false };
        if (shown) {
          const { asks, lines } = T.approvalText(shown);
          const busy = approval?.busy;
          // claude's plan: what it asks is the plan in the thread, and Deny keeps it planning.
          const [approveWord, denyWord] = shown.plan ? ['Approve plan', 'Keep planning'] : ['Approve', 'Deny'];
          const asked = /[.?!]$/.test(asks) ? asks : `${asks}.`;
          tell(`approval:${shown.key ?? asks}`, shown.complete === false
            ? `Needs you: ${agent()} asks: ${asked} Too long to show here: answer it in the TUI tab`
            : `Needs you: ${agent()} asks: ${asked} ${approveWord} or ${denyWord}, below the conversation`);
          status.classList.add('is-approval');
          // A phone folds what is asked away (the keyboard up, a long command), keeping Needs you and the buttons: for
          // this prompt alone, by its key.
          const foldKey = `${session.id}\n${shown.key ?? JSON.stringify(shown)}`;
          const foldable = narrow.matches && lines.length > 0;
          // Another prompt opens unfolded. Not a state that moves and comes back: the same prompt, read again after a
          // poll that said working, stays as the person left it.
          if (foldedApproval !== null && foldedApproval !== foldKey) foldedApproval = null;
          const folded = foldable && foldedApproval === foldKey;
          // The line is drawn anew as it goes: the focus on the fold stays on the fold.
          const foldFocused = foldable && foldButton !== null && document.activeElement === foldButton;
          const fold = foldable && h('button', {
            type: 'button', class: 'chat-fold', 'aria-expanded': String(!folded), 'aria-controls': approvalId,
            onclick: () => { foldedApproval = folded ? null : foldKey; drawStatus(); },
          }, folded ? 'Show details' : 'Hide details');
          status.replaceChildren(...[
            h('span', { class: 'chat-needs-text' }, h('b', null, 'Needs you'), ` · ${agent()} asks: ${asks}`),
            fold,
            lines.length > 0 && h('pre', { class: 'chat-approval', id: approvalId, hidden: folded }, lines.join('\n')),
            approval?.error && h('p', { class: 'chat-needs-error', role: 'alert' }, `Not answered: ${approval.error}. Answer in the TUI tab.`),
            // Too long to show in full: the person answers it where they can read all of it.
            shown.complete === false && h('p', { class: 'chat-needs-error' }, 'Too long to show here in full: read and answer it in the TUI tab.'),
            shown.complete === false
              ? h('span', { class: 'chat-needs-actions' }, h('button', { type: 'button', class: 'btn btn-sm chat-answer', onclick: openTerminal }, 'Answer in the TUI tab'))
              : h('span', { class: 'chat-needs-actions' },
                h('button', { type: 'button', class: 'btn btn-sm btn-plain', onclick: openTerminal }, 'TUI tab'),
                h('button', { type: 'button', class: 'btn btn-sm btn-plain', disabled: Boolean(busy), title: shown.plan ? `Esc: ${agent()} keeps planning, and you say what to change below` : shown.deny, onclick: () => answerApproval('deny') }, busy === 'deny' ? 'Sending…' : denyWord),
                h('button', { type: 'button', class: 'btn btn-sm chat-answer', disabled: Boolean(busy), title: shown.approve, onclick: () => answerApproval('approve') }, busy === 'approve' ? 'Approving…' : approveWord)),
          ].filter(Boolean));
          foldButton = fold || null;
          if (foldFocused) fold.focus({ preventScroll: true });
          return;
        }
        const open = asking() && T.canAnswer(T.items(ownRecord()?.entries ?? []).pop());
        tell(`needs:${asking() ? (open ? 'open' : 'asking') : 'pane'}`, open ? `Needs you: ${agent()} asks a question in the conversation, with options to pick`
          : asking() ? `Needs you: ${agent()} asks a question, answered in the TUI tab` : `Needs you: ${agent()} is asking something it shows in its terminal, on the TUI tab`);
        status.replaceChildren(
          h('span', null, h('b', null, 'Needs you'), open ? ` · ${agent()} asks above: pick your answers there`
            : asking() ? ` · ${agent()} asks above; it takes the answer in its terminal` : ` · ${agent()} is asking something it shows in its terminal`),
          h('button', { type: 'button', class: 'btn btn-sm chat-answer', onclick: openTerminal }, open ? 'TUI tab' : 'Answer in the TUI tab'));
        return;
      }
      if (working()) {
        const since = T.turnSince(record?.entries ?? [], pendingOf(session.id));
        status.className = 'chat-status is-working';
        tell('working', `${agent()} is working`);
        // Its newest tool call, cut to a line. The status region is told `working` once a turn, not each call.
        const doing = T.doingNow(T.items(ownRecord()?.entries ?? []));
        status.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }),
          h('b', null, 'Working'), ...(since ? [h('span', { class: 'chat-clock' }, T.elapsed(since))] : []),
          ...(doing ? [h('span', { class: 'chat-doing', title: doing }, `· ${doing}`)] : []));
        return;
      }
      if (state !== 'done' && state !== 'starting' && state) {
        status.className = 'chat-status';
        status.replaceChildren(h('span', null, h('b', null, `${W.agentTitle(session)} exited`), ' · the TUI tab shows its terminal'));
        tell('exited', `${W.agentTitle(session)} exited`);
        return;
      }
      // Text waits in the agent's box, unsent: a draft in the TUI tab, or a message a prompt cut off. Messages from here
      // wait behind it.
      if (session?.boxText) {
        status.className = 'chat-status';
        status.replaceChildren(
          h('span', null, h('b', null, 'Not sent'), ` · text waits in ${agent()}'s box: send or clear it in the TUI tab, and messages from here follow`),
          h('button', { type: 'button', class: 'btn btn-sm btn-plain', onclick: openTerminal }, 'TUI tab'));
        tell('box', `Not sent: text waits in ${agent()}'s box`);
        return;
      }
      status.className = 'chat-status';
      status.replaceChildren();
      tell('idle', '');
    }

    function drawStatus() {
      renderStatus();
      keepAtFoot();
    }

    // While the session needs the person and the record holds no question of claude's: what its pane asks, read from
    // the screen, so an approval shows on the Needs you line with its own buttons. Read at once when the state turns
    // Needs you (show), not after the thread's read, and again with each read of the thread while it stays so. Never
    // while the agent works.
    // Gives up the read of what the pane asks on its way, and frees the place for the next at once: the page came back
    // into view, or shows another conversation, whose read must not wait behind it.
    function giveUpPrompt(why) {
      const controller = promptInflight;
      if (!controller) return;
      promptInflight = null;
      promptReading = false;
      controller.abort(new DOMException(why, 'AbortError'));
    }

    async function readPrompt(id) {
      if (id !== session?.id || ended()) return;
      if (session.state !== 'needs-you' || asking()) {
        if (prompt) {
          prompt = null;
          approval = null;
          drawStatus();
        }
        return;
      }
      if (promptReading) return;
      promptReading = true;
      let read = null;
      let aborted = false;
      const controller = new AbortController();
      promptInflight = controller;
      try {
        const timeout = setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), READ_TIMEOUT_MS);
        try {
          read = await W.getJson(`${apiOf(session)}/prompt`, { signal: controller.signal });
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        // A console or session from before /prompt, or one that did not answer: the line gets its button to the TUI tab.
        // One the page gave up on itself (it came back into view, or shows another conversation) says nothing: the
        // next read, at once, asks again.
        if (err?.name === 'AbortError') aborted = true;
      } finally {
        // Only the newest read's own end: one given up on for a newer (giveUpPrompt) leaves the newer one's mark alone.
        if (promptInflight === controller) {
          promptReading = false;
          promptInflight = null;
        }
      }
      if (aborted || id !== session?.id || session.state !== 'needs-you') return;
      const was = prompt?.id === id ? JSON.stringify(prompt.prompt) : undefined;
      let next = read?.prompt ?? null;
      // The prompt just answered, still on the screen as the keys land: it is not asked again.
      if (next && answered?.id === id && JSON.stringify(next) === answered.prompt) next = null;
      else if (next) answered = null;
      prompt = { id, prompt: next };
      if (JSON.stringify(next) !== was) {
        if (!approval?.busy) approval = null;
        drawStatus();
      }
    }

    // One read at a time; one asked for meanwhile, for this session or the next one shown, runs when it ends.
    const read = T.oneAtATime(async () => {
      if (!session) return;
      const id = session.id;
      let again = false;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), READ_TIMEOUT_MS);
      inflight = controller;
      readingSince = Date.now();
      try {
        const since = record?.id === id && record.writtenAt ? `&since=${record.writtenAt}` : '';
        const answer = await W.getJson(`${apiOf(session)}/transcript?limit=${LIMIT}${since}`, { signal: controller.signal });
        if (id !== session?.id) return;
        const wasCurrent = current;
        readError = null;
        readAt = Date.now();
        current = true;
        if (answer.unchanged && record?.id === id) {
          // A copy kept from an earlier look, found current: what waited on it (a plan approval's buttons) shows now.
          if (!wasCurrent) drawStatus();
          // A stopped session's copy is the record the page already has: only when it was kept is new.
          if (answer.savedAt && record.savedAt !== answer.savedAt) {
            record = { ...record, savedAt: answer.savedAt };
            drawStatus();
          }
          // A question held back while the box was typed in takes the focus once the typing stops.
          focusNewQuestion();
          return;
        }
        // The copy kept for a later look is the read alone; the thread joins it to what was loaded earlier.
        const newest = { id, ...answer };
        kept.keep(keyOf(session), newest);
        record = T.withNewest(record?.id === id ? record : null, newest);
        // A reply written since the last read of this conversation, said once: never the ones already there when it
        // was first read, or kept from an earlier look.
        const reply = lastReplyOf(record);
        if (wasCurrent && reply && reply !== lastReply) speak(`${agent()} replied`);
        lastReply = reply;
        drawThread(false);
        // The record can end the turn (an interrupt) before the console's state says so: Stop goes with it.
        drawComposer();
      } catch (err) {
        if (id !== session?.id) return;
        const failure = T.readFailure(err, READ_TIMEOUT_MS);
        // Given up on, for taking too long or for the page coming back into view: the next read goes at once, on a fresh
        // connection.
        again = failure.again;
        if (failure.error) readError = failure.error;
        if (!record) drawThread(false);
        else drawStatus();
      } finally {
        clearTimeout(timeout);
        if (inflight === controller) inflight = null;
        readingSince = 0;
        await readPrompt(id);
        if (id === session?.id) schedule(again ? 0 : undefined);
      }
    });

    function schedule(ms) {
      clearTimeout(timer);
      // A stopped session's conversation changes only with its next run, which shows it afresh: it is read once, and
      // again only when asked (the page coming back into view).
      if (!session || (ended() && ms === undefined)) return;
      const busy = working() || pendingOf(session.id).length > 0;
      const slower = W.tileUnfocused?.() ? UNFOCUSED_TILE_SLOWER : 1;
      timer = setTimeout(() => (document.hidden ? schedule() : read()), ms ?? (busy ? FAST_MS : SLOW_MS) * slower);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && session) {
        keepAtFoot();
        // A read begun before the page was hidden may hang on a connection that went while it was: it is given up, and
        // its end reads again at once.
        // The read of what the pane asks too: the thread's read waits on it as it ends.
        giveUpPrompt('the page came back');
        // Asked for itself, not by the timer: a read still ending (waiting on the pane's) would set the timer again
        // as it ends. One under way runs again as soon as it ends (oneAtATime).
        if (inflight) inflight.abort(new DOMException('the page came back', 'AbortError'));
        else read();
      }
    });
    // A tile given the focus reads at once, and at the focused pace from there (session.js).
    window.addEventListener?.('woodshed:tile-focus', () => { if (session) schedule(0); });

    /**
     * @param {object|null} s  the session whose Chat tab shows, or null when it is not shown: a running one, or one that
     *   ended with a conversation kept (session.js, viewOf), shown read-only
     */
    function show(s) {
      el.hidden = !s;
      if (!s) {
        // Not shown: nothing it said, or was about to, stays in its status region.
        spoken++;
        told.textContent = '';
        if (recognition) recognition.abort();
        recognition = null;
        session = null;
        clearTimeout(timer);
        clearInterval(ticker);
        ticker = null;
        return;
      }
      // Each second: the working clock moves, and a turn the record says ended (or began) redraws its work log.
      ticker ??= setInterval(() => {
        if (!session) return;
        const now = working();
        if (now !== wasWorking) {
          wasWorking = now;
          drawThread(false);
          drawComposer();
        } else if (drawnDay && drawnDay !== new Date().toDateString()) drawThread(false);
        else if (now || Boolean(staleText()) !== notice.hasChildNodes()) drawStatus();
      }, 1000);
      const moved = s.id !== session?.id;
      const was = session?.state;
      const wasBox = session?.boxText === true;
      const wasEnded = ended();
      session = s;
      composer.hidden = ended();
      // A message of the page's left in the agent's box unsent, as the console says: its bubble says so, and goes once
      // the box is empty again.
      // What the console says of the messages it held, each by the page's id: sent, or sitting in the agent's box.
      const reconciled = T.reconcile(pendingOf(s.id), s);
      const boxMoved = reconciled.changed;
      if (boxMoved) pending.set(s.id, reconciled.pending);
      if (moved) {
        prompt = null;
        approval = null;
        // The last conversation's read of its pane, given up before this one's starts below: never this one's own.
        giveUpPrompt('another conversation is shown');
      }
      // A new Needs you: what the pane asks is read now, beside the thread, so an approval's buttons come with it.
      if (s.state === 'needs-you' && (moved || was !== 'needs-you')) {
        prompt = null;
        approval = null;
        answered = null;
        readPrompt(s.id);
      } else if (s.state !== 'needs-you') answered = null;
      if (moved) settledAt = s.state === 'working' ? 0 : Date.now() - STATE_LAG_MS;
      else if (was !== s.state && s.state !== 'working') settledAt = Date.now();
      if (moved) {
        if (recognition) recognition.abort();
        recognition = null;
        // A read of the last one still on its way would hold this one's back.
        if (inflight) inflight.abort(new DOMException('another conversation is shown', 'AbortError'));
        // The conversation as it was last read, drawn now: the read below only asks whether it changed since.
        record = kept.get(keyOf(s)) ?? null;
        if (record) kept.keep(keyOf(s), record);
        // What the last one loaded earlier, or was loading, is not this one's.
        earlierRead = null;
        earlierError = null;
        // The copy's last reply is the one already shown: a first read that answers unchanged must not leave it unknown,
        // or the next read that adds anything would say it again.
        lastReply = record ? lastReplyOf(record) : null;
        current = false;
        readError = null;
        readAt = 0;
        threadSigs = [];
        pendingDetailsCheck = false;
        following = true;
        unseen = false;
        escArmedUntil = 0;
        // The question open when a conversation is shown is not a new one: only one that opens after takes the focus.
        focusedAsk = null;
        askSeen = false;
        dropTarget(false);
        toldKey = null;
        quietUntilTold = true;
        // What the last conversation said, or was about to, is not this one's: a screen reader browsing the region
        // would find it there.
        spoken++;
        told.textContent = '';
        const label = placeholder(agent());
        field.placeholder = label;
        field.setAttribute('aria-label', label);
        agentName.textContent = agent();
        agentName.hidden = label.toLowerCase().includes(agent().toLowerCase());
        field.value = readDraft(s.id);
        // The picks kept with its draft, from this box before a reload or from another box.
        const known = new Map([...M.readPicks(storage(), s.id), ...(picked.get(s.id) ?? [])].map((c) => [c.id, c]));
        picked.set(s.id, [...known.values()]);
        hideMentions();
        drawMarks();
        drawComposer();
        fit();
        drawThread(true);
        schedule(0);
        // Not while the double tap's mode moves through the sessions (session.js, movingByKey): the field is not the keys' place.
        if (focusOnShow && !narrow.matches && !ended()) setTimeout(() => { if (session?.id === s.id && !el.hidden && !W.movingByKey?.()) field.focus({ preventScroll: true }); }, 0);
      } else if (wasEnded !== ended()) {
        // Stopped while shown, or the record of a stopped one running again: read as the other kind now.
        drawThread(false);
        drawComposer();
        schedule(0);
      } else if (was !== s.state) {
        // The state moved (a turn ended, or started): the live work log and the status line follow, and the thread is
        // read at once, so a reply lands as the turn ends rather than a slow tick later.
        drawThread(false);
        drawComposer();
        schedule(0);
      } else if (wasBox !== (s.boxText === true) || boxMoved) {
        // Text came to wait in the agent's box, or left it: the status line says so, and the bubble of a message of the
        // page's in it.
        drawStatus();
        if (boxMoved) drawThread(false);
      }
    }

    return { el, show, focus: () => field.focus(), redraw: () => drawThread(false) };
  }

  W.createChat = createChat;
})();
