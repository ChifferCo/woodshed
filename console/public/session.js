// One session: the rail of every session on the left, and on the right the shed's pane: a bar with Chat, TUI,
// Terminal and Review tabs, what the work is on and the session's buttons, over the conversation as a chat (chat.js),
// the agent's own terminal, a plain shell in the repo, or the review. A terminal iframe is created once and kept across refreshes and tab switches, so neither drops
// what someone is typing, and the last few sessions' agent terminals stay loaded, hidden, so moving back to one is a
// show and not a load (terminalCache.js). On a phone,
// as in the shed, the rail is the sessions page and this page is the pane alone, with a back link and a key bar.
//
// Shared (/all) and My Woodshed (/) are this page too, the rail's two tabs, each a page of its own: /all shows the
// shared sessions (sharedHome.js) where a session's pane would be, and / the launcher (launcher.js). A session's page opens
// on the tab it belongs to. The rail's head carries the avatar menu, so My settings is a click away on every page.
//
// As in the shed, a card can be pinned to the top of its group, yours alone and kept by
// the console, and renamed for everyone who can see it. The palette, shortcuts and settings are shell.js's.
//
// On a desktop the pane may hold up to four sessions as tiles (README.md, "Tiling"): each is this page again in a frame,
// with `?embed=pane` (EMBED), and the page around holds the list, the history and the focus.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const REFRESH_MS = 5000;
  // While the console pushes the list as it changes (openLive), the poll is only its backstop.
  const LIVE_REFRESH_MS = 30_000;
  // A console that refused the stream (one from before it) is asked again this much later.
  const LIVE_RETRY_MS = 60_000;
  // While the open session starts, so its checklist and clock move and the terminal opens as soon as claude does.
  const STARTING_REFRESH_MS = 1000;
  // A tile of this page's tiling (common.js, embeddedPane): this page again, framed by the one around it, with no rail.
  // It draws one session's pane from the list the page around passes in, and asks that page for everything else.
  const EMBED = W.embeddedPane === true;
  const Tiles = window.WoodshedTiles;
  const K = window.WoodshedKeys;
  // A phone's width, where the rail and the pane are pages of their own and a menu is a sheet from the bottom. A tile is
  // never one, however narrow.
  const narrow = EMBED ? { matches: false, addEventListener() {} } : window.matchMedia('(max-width: 720px)');
  // Which page: /, /all or a session's. They are one page, so moving between them changes these, not the document
  // (navigate, below). /?new=1 is New session as a screen of its own on a phone, where / is the list alone.
  let id = null;
  // The mode's moves (moveSession, below) keep focus out of the session they open, and whether the navigate running now is one.
  let movingByKey = false;
  let keyMove = false;
  let onMy = false;
  let onShared = false;
  // Home (/home): what needs the person, beside the rail (home.js). The rail navigates there as everywhere: a session
  // open in Home's panel (/home?session=<id>, from the Inbox) is not the page, so the rail outlines Home, not it.
  let onHome = false;
  let onNew = false;
  let picked = [];
  let tab = 'chat';
  // The tiles the address names (?tiles=, tiles.cjs), or null: the page shows one session, as it always did. The
  // session in the path is the focused tile.
  let tiles = null;
  function readRoute() {
    const { pathname, search } = window.location;
    const params = new URLSearchParams(search);
    id = pathname.startsWith('/s/') ? pathname.split('/').pop() : null;
    onMy = pathname === '/';
    onShared = pathname === '/all';
    onHome = pathname === '/home';
    onNew = onMy && params.get('new') === '1';
    picked = W.pickedLogins(search);
    // Read strictly (tiles.cjs, parse): anything malformed, or tiles without the path's session, is no tiling, and the
    // address loses it. The ids are checked against the list once it is in (pruneTiles).
    tiles = null;
    const tilesText = params.get('tiles');
    if (tilesText !== null) {
      const tree = id && !EMBED ? Tiles.parse(tilesText) : null;
      tiles = tree && Tiles.has(tree, id) && Tiles.leaves(tree).length > 1 ? tree : null;
      params.delete('tiles');
    }
    const tilesFixed = tilesText !== null && (!tiles || Tiles.serialize(tiles) !== tilesText);
    // A phone shows the focused tile alone, on the tab the link gave that tile, as a link's own ?tab would.
    const focusedTab = tiles && narrow.matches ? Tiles.leaves(tiles).find((l) => l.id === id)?.tab : null;
    if (focusedTab && !params.get('tab')) params.set('tab', focusedTab);
    // Chat is the conversation, drawn from the agent's own record of it, and the default; ?tab=tui is the agent's
    // TUI, its live terminal, ?tab=terminal the plain shell, ?tab=review the review, ?tab=diff the plain diff and
    // ?tab=applog the app's logs. A session that is not running has no chat: its page shows the start, or how it
    // ended, as before. ?tab=agent, TUI's old name, still opens it, and the address is put right. ?tab=chat asks for
    // Chat itself. With no tab in the address (the rail's links), a session opens on the tab it was last left on
    // (sessionTabs.cjs). Back and Forward reach an entry that says which tab it showed (its history state, as the
    // default has no ?tab), so it comes back as it was rather than as the memory now says.
    if (params.get('tab') === 'agent') params.set('tab', SessionTabs.known('agent'));
    // Another login's entry asks for the ?tab it arrived with, whatever its address says now: one the page wrote there
    // since was that login's choice. The address is put back to it.
    const state = window.history.state;
    const arrivedWith = SessionTabs.linkedTab(state, params.get('tab'));
    const inAddress = id ? SessionTabs.addressTab(state, pageLogin, params.get('tab')) : params.get('tab');
    const dropped = Boolean(params.get('tab')) && !inAddress;
    if (inAddress) params.set('tab', inAddress);
    else params.delete('tab');
    // This login's own entry shows the tab it showed, over the link its address keeps (sessionTabs.cjs, ask).
    const fromEntry = SessionTabs.entryTab(state, pageLogin);
    const asked = SessionTabs.ask(tabMemory, id, inAddress, fromEntry);
    tab = W.sessionTab(asked);
    landOnReview = !asked;
    defaulted = !asked;
    heldTab = null;
    // An entry that showed a fallback (a link's tab the session could not show) still does after a reload.
    fellBack = Boolean(id && state?.fellBack && state.login === pageLogin && fromEntry === tab);
    // The tiles go last and as they are written: a tree's ( , and : need no escaping in a query.
    const query = [params.toString(), tiles && `tiles=${Tiles.serialize(tiles)}`].filter(Boolean).join('&');
    const address = `${pathname}${query ? `?${query}` : ''}`;
    if (id && asked) markEntry(address, arrivedWith);
    else if (id && dropped) window.history.replaceState({ ...state, login: pageLogin, tab: null, linkedTab: arrivedWith }, '', address);
    else if (tilesFixed) window.history.replaceState(state, '', address);
  }
  // This history entry's address, with the tab it shows in its state (and the ?tab it arrived with, when given).
  function markEntry(address, arrivedWith) {
    const state = { ...SessionTabs.withEntryTab(window.history.state, tab, pageLogin), fellBack };
    if (arrivedWith !== undefined) state.linkedTab = arrivedWith;
    window.history.replaceState(state, '', address);
  }
  // This history entry's state alone, with the tab it keeps for Back and Forward (sessionTabs.cjs, leftOn): written as
  // the page draws a session, so an entry left by Back or Forward keeps it too, not only one left through a link.
  function stampEntry() {
    const drawn = Boolean(id) && currentSession?.id === id;
    const reviewPending = landOnReview && Boolean(currentSession?.reviewOnly);
    const left = SessionTabs.leftOn({ tab, held: heldTab, reviewPending, drawn });
    if (left === null) return;
    if (SessionTabs.entryTab(window.history.state, pageLogin) !== left) {
      window.history.replaceState({ ...SessionTabs.withEntryTab(window.history.state, left, pageLogin), fellBack }, '');
    }
  }
  // The memory keeps the tab a session is left on (a click on a tab, a move to another page, Back or Forward), not the
  // one an address asked for on arrival: a ?tab carried in from elsewhere (a link, the way back through sign-in, perhaps
  // someone else's) shows, and becomes this login's only if they leave the session on it.
  function leftTab() {
    // A tab the page fell back to (a link's tab the session cannot show) was not picked: leaving keeps the memory as is.
    if (fellBack) return null;
    const drawn = Boolean(id) && currentSession?.id === id;
    const reviewPending = landOnReview && Boolean(currentSession?.reviewOnly);
    return SessionTabs.leaving({ tab, held: heldTab, reviewPending, drawn });
  }
  function rememberLeaving() {
    const left = leftTab();
    if (left) tabMemory.remember(id, left);
  }
  // Whether a back-forward cache restore is still checking who is signed in (pageshow): until it says, the page writes
  // nothing to storage and follows no move, Back included, since it may be drawn for someone else.
  let restoring = false;
  // The tab each session was last on, for this browser tab and the login signed in.
  const SessionTabs = window.WoodshedSessionTabs;
  const pageLogin = document.querySelector('meta[name="woodshed-login"]')?.content ?? null;
  const tabMemory = (() => {
    try {
      const memory = SessionTabs.memory(window.sessionStorage, pageLogin, () => !W.signingOut() && !restoring);
      // The tab the last page went away on: the session was left on it, unless this load is a reload of that visit.
      const reloaded = window.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
      const left = SessionTabs.takeLeaving(window.sessionStorage, pageLogin, reloaded);
      if (left) memory.remember(left.id, left.tab);
      return memory;
    } catch {
      return SessionTabs.memory({ getItem: () => null, setItem() {} }, pageLogin);
    }
  })();
  // A tab asked for that the session, as the list before this route's lookup has it, cannot show: tried again once the
  // lookup answers (render).
  let heldTab = null;
  // Whether the tab showing is a fallback the page chose (render), until a tab is picked or the route changes.
  let fellBack = false;
  // Set on each arrival at a page without a tab in its address: a review-only session then opens on its Review.
  let landOnReview = false;
  // Set on the same arrivals, until a tab is picked: the session shows the person's default view (My settings, Display),
  // Chat or TUI, the phone's under 720px and the desktop's above, and follows the width while nothing was picked.
  let defaulted = false;
  const defaultView = () => SessionTabs.defaultView(data?.viewPrefs?.sessionView, narrow.matches);
  // The tabs that show a page of their own rather than a terminal: no key bar and no message box. Chat has a composer
  // of its own.
  const PAGE_TABS = new Set(['chat', 'review', 'diff', 'applog']);
  // The bar's Terminal holds two views, picked under a switch beside the tabs: the shell or the app's logs. ?tab= still
  // names each view. Diff has no tab: Open ▾ opens it (openActions).
  const TAB_GROUPS = { terminal: ['terminal', 'applog'] };
  const SUB_TAB_LABELS = { terminal: 'Shell', applog: 'App log' };
  const groupOf = (key) => Object.keys(TAB_GROUPS).find((g) => TAB_GROUPS[g].includes(key)) ?? key;
  const lastInGroup = { terminal: 'terminal' };
  readRoute();

  let data = null;
  // The list Chat's `@` (chat.js, mentions.cjs) offers the person's sessions from: this page's own.
  W.mentionData = () => data;
  let me = null;
  let pulls = [];
  let loadError = null;
  // The list belongs to the previous page (or this tab's saved snapshot) until this route's lookup answers.
  let routePending = true;
  // Whether this route's list came from a lookup that answered, rather than a snapshot or a failed one (sessionTabs.cjs).
  let routeConfirmed = false;
  let routeVersion = 0;
  const launcher = W.createLauncher({ refresh: () => refresh() });
  const messageBox = W.createMessageBox();
  const chat = W.createChat({ openTerminal: () => setTab('tui'), openDiff: () => openDiff(), ended: chatEndedFoot });

  // A session that ended with its conversation kept (shared/savedConversation.mjs): its Chat shows it, read-only, and
  // nothing is sent until it runs again. Not while it waits, starts or stops: those show their own progress on TUI's
  // place. Never a tainted session's, which keeps none.
  function showsSavedChat(s) {
    return Boolean(s.conversationSavedAt) && !s.taintedAt && !['queued', 'starting', 'running', 'stopping'].includes(s.status);
  }

  // Under a stopped session's kept conversation, in the composer's place: how it ended, when it was kept, and its Resume.
  function chatEndedFoot(s, record) {
    const paused = W.isPaused(s);
    const shared = W.isResumable(s);
    const heading = shared ? W.displayStatus(s).word.replace(/^./, (c) => c.toUpperCase())
      : s.status === 'failed' ? 'Failed' : paused ? 'Paused' : 'Stopped';
    // Why there is no message box, and how old the copy is: the stop's save, or a periodic one before a crash.
    const copy = record?.savedAt ? `Read-only, saved ${W.ago(record.savedAt)}.` : 'Read-only.';
    const fresh = W.isPrivate(s) && W.agentOf(s) !== 'claude' ? `: ${W.agentTitle(s)} keeps no conversation between runs, so Resume starts a new one` : '';
    // A shared session's Resume is on the pane bar already (paneBar), and orange is for the one primary action.
    const resume = W.canResumePrivate(s) ? resumeButton(s, true) : null;
    return [
      h('span', { class: 'chat-ended-text' }, h('b', null, heading), ` · ${copy} ${resume || shared ? `Resume to send ${W.agentOf(s)} a message${fresh}.` : 'It can no longer be sent messages.'}`),
      h('span', { class: 'chat-needs-actions' },
        h('button', { type: 'button', class: 'btn btn-sm btn-plain', onclick: () => setTab('tui') }, 'Details'),
        resume),
    ];
  }

  // ---- The agents started beside a session's own (session/agents.mjs, statusd's /agents). Chat and TUI show the one
  // picked on the pane bar's agent switch, kept per session in this browser tab; the session's own is shown when none is
  // picked, or once the picked one stops. Only the owner of a running private session gets the switch, and only from a
  // session image whose statusd starts them (its status says `agents`).
  const AGENT_PICK_KEY = 'woodshed-agent-pick';
  const agentPicks = (() => {
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(AGENT_PICK_KEY) || '{}');
      return kept && typeof kept === 'object' ? kept : {};
    } catch {
      return {};
    }
  })();
  function keepAgentPick(sessionId, agentId) {
    if (agentId) agentPicks[sessionId] = agentId;
    else delete agentPicks[sessionId];
    try {
      window.sessionStorage.setItem(AGENT_PICK_KEY, JSON.stringify(agentPicks));
    } catch {
      // A private window keeps the pick for this page only.
    }
  }
  // The session reports an agents array when its image supports starting extra agents.
  const canRunAgents = (s) => s?.status === 'running' && Array.isArray(s.agents) && Boolean(s.owner) && s.owner === data?.login;
  // This run's: a Resume starts the session's own agent alone, and the console's last read may still be the run before.
  // One started from this page, until the console's read of the session has it (a read asked for before the start
  // would take it off the switch again for a few seconds).
  const justStarted = new Map();
  function agentsOf(s) {
    if (!canRunAgents(s)) return [];
    const since = Date.parse(s.startedAt ?? '') || 0;
    const listed = s.agents.filter((a) => !a.startedAt || Date.parse(a.startedAt) >= since);
    const fresh = (justStarted.get(s.id) ?? []).filter((a) => Date.now() - a.seenAt < 30_000 && !listed.some((x) => x.id === a.id));
    justStarted.set(s.id, fresh);
    return [...listed, ...fresh];
  }
  function shownAgent(s) {
    const picked = agentPicks[s?.id];
    return picked ? agentsOf(s).find((a) => a.id === picked) ?? null : null;
  }
  // `Claude`, `Codex · gpt-5.5`: the agent (shared/agents.cjs), and its model when one was picked.
  function agentLabel(agent, model) {
    const name = window.WoodshedAgents.isAgent(agent) ? window.WoodshedAgents.agent(agent).name : agent;
    return `${name}${model ? ` · ${model}` : ''}`;
  }
  const AGENT_STATE_WORDS = { starting: 'Starting', working: 'Working', 'needs-you': 'Needs you', done: 'Done', 'not-running': 'Exited' };
  // What Chat shows for the agent picked: the session as Chat reads it, with the agent's id, state and message ids, and
  // its routes (chat.js apiBase).
  function chatView(s) {
    const a = shownAgent(s);
    if (!a) return s;
    return {
      // Its start in the key too: a new agent in a stopped one's place gets none of its drafts, bubbles or folds.
      ...s, id: `${s.id}~${a.id}~${Date.parse(a.startedAt ?? '') || 0}`, options: { ...s.options, agent: a.agent, model: a.model },
      state: a.state, boxText: false, heldIds: a.heldIds, deliveredIds: a.deliveredIds, refusedIds: a.refusedIds, unknownIds: [],
      leftInBox: a.leftInBox, apiBase: `/api/sessions/${s.id}/agents/${a.id}`, uploadBase: `/api/sessions/${s.id}`,
    };
  }
  function pickAgent(s, agentId) {
    keepAgentPick(s.id, agentId);
    render();
  }

  const canStartAgent = (s, list = agentsOf(s)) => !s.taintedAt && canRunAgents(s) && list.length < 3;

  function startAgentItem(s, list) {
    if (!canStartAgent(s, list)) return null;
    return { group: 'Start', label: '+ Another agent', note: 'Choose an agent and model for this checkout', run: () => newAgentDialog(s) };
  }

  // The switch on the pane bar, while Chat or TUI shows: the agent shown, a menu of every agent in the session with its
  // state, + Another agent, and Stop for the one shown when it is not the session's own.
  function agentSwitch(s) {
    if (!canRunAgents(s)) return null;
    const list = agentsOf(s);
    const shown = shownAgent(s);
    const own = { id: null, agent: W.agentOf(s), model: s.options?.model || null, state: s.state };
    const waiting = [own, ...list].filter((a) => a.state === 'needs-you' && a.id !== (shown?.id ?? null)).length;
    const label = [
      h('span', { class: 'pagent-label' }, agentLabel((shown ?? own).agent, (shown ?? own).model)),
      list.length > 0 && h('span', { class: 'pagent-count' }, `${list.length + 1} agents`),
      waiting > 0 && h('span', { class: 'pagent-needs' }, `${waiting} needs you`),
      ' ▾',
    ];
    const row = (a) => ({
      group: 'Agents',
      label: `${(shown?.id ?? null) === a.id ? '✓ ' : ''}${agentLabel(a.agent, a.model)}${a.id ? '' : ' (primary agent)'}`,
      note: [AGENT_STATE_WORDS[a.state] ?? 'Starting', a.id && a.permissionMode && `${a.permissionMode} mode`, a.effort && `${a.effort} effort`].filter(Boolean).join(' · '),
      run: () => pickAgent(s, a.id),
    });
    return barMenuButton(s, {
      key: 'agents', className: `pagent${waiting > 0 ? ' is-needs' : ''}`,
      title: 'Which agent Chat and TUI show: start another beside this one, with the agent and model you pick',
      label,
      open: () => ({
        items: [
          ...[own, ...list].map(row),
          startAgentItem(s, list),
          shown && { group: 'Start', end: true, danger: true, label: `Stop ${agentLabel(shown.agent, shown.model)}`, note: 'Ends this agent: its conversation stays in the session\'s home', run: () => stopAgent(s, shown) },
        ].filter(Boolean),
      }),
    });
  }

  async function stopAgent(s, a) {
    try {
      await W.postJson(`/api/sessions/${s.id}/agents/${a.id}/stop`, {});
      keepAgentPick(s.id, null);
      W.shell.toast(`${agentLabel(a.agent, a.model)} stopped`);
    } catch (err) {
      W.shell.toast(`Not stopped: ${err.message}`, { ms: 6000 });
    }
    refresh();
  }

  // + Another agent: the agent, model, effort and permissions, as New session picks them, and a first message.
  function newAgentDialog(s) {
    const C = W.agentChoices;
    const select = (options) => h('select', { class: 'field' }, options.map(([value, label, title]) => h('option', { value, title }, label)));
    const fill = (el, options) => el.replaceChildren(...options.map(([value, label, title]) => h('option', { value, title }, label)));
    const agent = select(C.AGENTS.filter(([id]) => id !== 'opencode' || W.agentOf(s) === 'opencode'));
    const model = select(C.MODELS);
    const customModel = h('input', { class: 'field', type: 'text', 'aria-label': 'Model', placeholder: 'Default', hidden: true, disabled: true });
    const effort = select(C.EFFORTS);
    const mode = select(C.MODES);
    const prompt = h('textarea', { class: 'field', rows: '3', placeholder: 'Optional: what it should do first. Leave it empty to write to it on the Chat tab.' });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const go = h('button', { type: 'submit', class: 'btn btn-open' }, 'Start agent');
    const cancel = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel');
    let catalog = null;
    const codexModels = () => [['', 'default', 'Codex\u2019s own default'], ...(catalog?.models ?? []).map((m) => [m.slug, m.slug, m.description || m.name])];
    const codexEfforts = () => {
      const picked = catalog?.models.find((m) => m.slug === model.value);
      const efforts = picked ? picked.efforts : [...new Set((catalog?.models ?? []).flatMap((m) => m.efforts))];
      return [['', picked?.defaultEffort ? `default (${picked.defaultEffort})` : 'default'], ...efforts.map((e) => [e, e])];
    };
    function showAgent() {
      const codex = agent.value === 'codex';
      const ownSignIn = window.WoodshedAgents.agent(agent.value).signIn;
      model.hidden = model.disabled = Boolean(ownSignIn);
      customModel.hidden = customModel.disabled = !ownSignIn;
      if (!ownSignIn) fill(model, codex ? codexModels() : C.MODELS);
      fill(effort, codex ? codexEfforts() : ownSignIn ? window.WoodshedAgents.agent(agent.value).efforts.map((value) => [value, value || 'default']) : C.EFFORTS);
      fill(mode, codex ? C.CODEX_MODES : C.MODES);
      if (codex && !catalog) {
        W.getJson('/api/my/codex-models').then((answer) => {
          catalog = answer;
          if (agent.value === 'codex') {
            const was = model.value;
            fill(model, codexModels());
            model.value = was;
            fill(effort, codexEfforts());
          }
        }, () => {});
      }
    }
    agent.addEventListener('change', () => {
      customModel.value = '';
      showAgent();
    });
    model.addEventListener('change', () => { if (agent.value === 'codex') fill(effort, codexEfforts()); });
    // The other agent first: a second opinion is the usual reason to start one.
    agent.value = W.agentOf(s) === 'codex' ? 'claude' : 'codex';
    showAgent();
    const field = (label, control) => h('label', { class: 'field-label' }, h('span', null, label), control);
    const form = h('form', { method: 'dialog', class: 'agent-form' },
      h('p', { class: 'sub' }, 'It works in this session\'s checkout, beside the agents already in it. Use the agent switch in Chat or TUI to choose which agent you see.'),
      h('div', { class: 'agent-grid' }, field('Agent', agent), field('Model', [model, customModel]), field('Effort', effort), field('Permissions', mode)),
      field('First message', prompt),
      error,
      h('div', { class: 'dialog-actions' }, cancel, go));
    const dialog = h('dialog', { class: 'confirm agent-dialog', 'aria-labelledby': 'agent-title' }, h('h2', { id: 'agent-title' }, 'Start another agent'), form);
    let busy = false;
    dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      busy = true;
      go.disabled = true;
      cancel.disabled = true;
      go.textContent = 'Starting…';
      error.hidden = true;
      const pickedModel = window.WoodshedAgents.agent(agent.value).signIn ? customModel.value.trim() : model.value;
      try {
        const answer = await W.postJson(`/api/sessions/${s.id}/agents`, {
          agent: agent.value, model: pickedModel, effort: effort.value, permissionMode: mode.value, prompt: prompt.value.trim(),
        });
        busy = false;
        dialog.close();
        const started = answer?.agent;
        if (started?.id) {
          // Shown as soon as it is in the session's list: until the console reads it, the page adds it itself.
          justStarted.set(s.id, [...(justStarted.get(s.id) ?? []), { ...started, seenAt: Date.now() }]);
          keepAgentPick(s.id, started.id);
        }
        W.shell.toast(`${agentLabel(agent.value, pickedModel)} is starting: it shows on ${tab === 'tui' ? 'TUI' : 'Chat'} as it opens`);
        if (tab === 'chat' || tab === 'tui') render();
        else setTab('chat');
        refresh();
      } catch (err) {
        busy = false;
        error.textContent = `Not started: ${err.message}`;
        error.hidden = false;
        go.disabled = false;
        cancel.disabled = false;
        go.textContent = 'Start agent';
      }
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    agent.focus();
  }
  // Made the first time /all shows, which may be after a move from another of these pages.
  let sharedHome = null;
  // Home, made with the page rather than when it first shows: the marks in its chat write down what moves while any of these
  // pages is open (noteChanges). A tile has none.
  // Its rows' Resume is the rail's, for a stopped private session or a resumable shared one, outlined as Open is. Its
  // rows act on their sessions and its orchestrator's Resume reads the list again; its conversation's links to the
  // orchestrator's TUI or Diff move within the page.
  const home = EMBED ? null : W.createHome({
    resume: (s, { small }) => resumeAction(s, { quiet: true, small }),
    navigate: (href) => navigate(href), refresh: () => refresh(), orchestratorChanged: () => { if (data && !EMBED) renderRail(); },
    // The ⋯ over a session's Chat in Home's panel: the rail card's own menu.
    menu: (button, s) => openCardMenu(button, s),
  });
  // The list Home's marks last compared, and whether it was the one kept from the last visit (readLast), which is no
  // news: what changed since then happened while nobody watched, and would all be stamped now.
  let notedList = null;
  let notedFromLast = false;
  const homeOpts = () => ({ W, login: data.login, onePerson: data.onePerson === true });
  // Home's summary of the list the page has, worked out once per list for the rail's entry and the pane alike.
  let summaryOf = null;
  let summary = null;
  function homeSummary() {
    if (summaryOf !== data) {
      summary = window.WoodshedHome.summarize(data.sessions, homeOpts());
      summaryOf = data;
    }
    return summary;
  }
  function noteChanges() {
    if (!home || data.sessions === notedList) return;
    if (notedList && !notedFromLast) home.note(notedList, data.sessions, homeOpts());
    notedList = data.sessions;
    notedFromLast = fromLast;
  }
  // Home's entry, first on the rail under its head: the count of what needs the person, or all clear, and outlined as
  // the open item while Home shows.
  // The person's orchestrator has no card of its own: its state is a dot and a word beside Home's name.
  function railHome() {
    const badge = window.WoodshedHome.badge(homeSummary());
    const mark = home?.orchestratorMark();
    return h('a', { class: 'rail-home', href: '/home', 'aria-current': onHome ? 'page' : null },
      h('span', { class: 'rail-home-name' }, 'Home'),
      mark && h('span', { class: `rail-home-orch is-${mark.tone}`, title: `Your orchestrator: ${mark.word}` },
        h('span', { class: 'rail-home-dot', 'aria-hidden': 'true' }), h('span', { class: 'rail-home-orch-word' }, mark.word)),
      badge && h('span', { class: `rail-home-count is-${badge.tone}` }, badge.text));
  }

  // Moving between /, /all and a session's page draws the new one in place: the rail, its scroll and the pane's bar stay,
  // and nothing flashes while a new document loads. The address changes as a link's would, and Back returns.
  const SHELL_PATH_RE = /^\/(all|home|s\/[0-9a-f]{8})?$/;
  const SESSION_PATH_RE = /^\/s\/([0-9a-f]{8})$/;
  // `layout`: the move is a new layout of tiles (setLayout), not a session opened in the focused tile.
  function navigate(href, { layout = false } = {}) {
    // Any move but the mode's own (moveTo) lets a session take focus again, so a session opened from the palette or a card
    // focuses its Chat field as before.
    if (!keyMove) movingByKey = false;
    const url = new URL(href, window.location.href);
    // A tile moves nothing itself: another tab of its own session is drawn in place, with no new history entry (a
    // frame's would be the whole window's, between the layouts), and anything else is the page around's to open.
    if (EMBED) {
      if (url.origin === window.location.origin && url.pathname === window.location.pathname) {
        url.searchParams.set('embed', 'pane');
        window.history.replaceState(null, '', url.pathname + url.search);
        moved();
      } else toPageAround({ what: 'navigate', href: url.href });
      return;
    }
    // A session opened as always (a card's click, the palette, Resume, Hand off) opens alone, as it always did, unless
    // it is a tile now, which then takes the focus, or in a group the browser remembers, which then shows again with
    // it focused (tileGroups).
    const opened = SESSION_PATH_RE.exec(url.pathname)?.[1];
    if (!layout && opened && url.origin === window.location.origin && !url.searchParams.has('tiles')) {
      const asked = url.searchParams.get('tab');
      if (tiled() && Tiles.has(tiles, opened)) return focusTileOn(opened, asked);
      const group = canTile() ? Tiles.groupOf(tileGroups(), opened) : null;
      if (group) return setLayout(Tiles.TABS.has(asked) ? Tiles.withTab(group, opened, asked) : group, opened);
    }
    if (url.origin !== window.location.origin || !SHELL_PATH_RE.test(url.pathname)) {
      window.location.href = url.href;
      return;
    }
    // The address keeps a link's ?tab after another tab was picked, so an action asking for that tab (Open the agent,
    // Open the diff, Remote Control's sign-in) can name the very address showing: it still opens that tab, as a new
    // entry, and Back returns to the one picked (sessionTabs.cjs, opensAgain).
    const again = SessionTabs.opensAgain({ sameAddress: url.href === window.location.href, sameSession: url.pathname === window.location.pathname && Boolean(id), asked: url.searchParams.get('tab'), showing: heldTab || tab });
    if (url.href !== window.location.href || again) {
      // The entry left behind keeps the tab it showed, for Back (sessionTabs.cjs, leftOn).
      if (id) stampEntry();
      window.history.pushState(null, '', url.pathname + url.search);
    }
    moved();
  }
  function moved() {
    if (restoring) return;
    rememberLeaving();
    readRoute();
    routeVersion++;
    routePending = true;
    routeConfirmed = false;
    loadError = null;
    closeCardMenu();
    if (onMy) launcher.applyQuery();
    render();
    refresh();
    // For what follows the page's address without drawing it (notificationBell.js).
    window.dispatchEvent(new Event('woodshed:route'));
  }
  // A tile's own entries are replaced, never pushed, so Back and Forward are the page around's.
  if (!EMBED) window.addEventListener('popstate', () => { movingByKey = false; moved(); });
  // Going away altogether (My settings, another page of the console, a reload, closing the browser tab) puts the tab
  // aside for the next shell page, which keeps it unless that was a reload (sessionTabs.cjs, takeLeaving). After a
  // sign-out or an account change nothing is put aside (W.signingOut).
  window.addEventListener('pagehide', (e) => {
    // A tile's tab is the page around's to put aside (its tiles say which).
    if (EMBED) return;
    // Going into the back-forward cache, the whole document is hidden (dialogs under body too, such as Machine), so a
    // restore shows nothing of it until pageshow below has checked who is signed in.
    if (e.persisted) document.documentElement.style.visibility = 'hidden';
    const left = leftTab();
    if (left && !W.signingOut() && !restoring) SessionTabs.stashLeaving(window.sessionStorage, pageLogin, id, left);
  });
  // Back to this page from the browser's back-forward cache runs none of the page's start, and the page is as it was
  // left, drawn for its login: the account may have changed in another browser tab since. It stays hidden until the
  // console says who is signed in. Someone else (or nobody, or no answer): what was kept goes, nothing is written,
  // and the page loads again (a lost sign-in is sent to sign in by common.js). The same login: the tab put aside as
  // the page went away is taken (the visit was left, not reloaded), and the page is shown and refreshed.
  window.addEventListener('pageshow', async (e) => {
    if (!e.persisted || EMBED) return;
    document.documentElement.style.visibility = 'hidden';
    restoring = true;
    const shownAt = window.location.href;
    let who = null;
    try {
      // /api/my names the login whether or not the console has sign-in (/api/me names none without it). No answer in
      // 10 s counts as none: the page loads again rather than stay hidden.
      const answer = W.getJson('/api/my');
      const late = new Promise((resolve, reject) => setTimeout(() => reject(new Error('no answer')), 10_000));
      who = (await Promise.race([answer, late]))?.login ?? null;
    } catch {
      who = undefined;
    }
    if (pageLogin && who !== pageLogin) {
      W.forgetSignedIn();
      window.location.reload();
      return;
    }
    restoring = false;
    try {
      const left = SessionTabs.takeLeaving(window.sessionStorage, pageLogin, false);
      if (left) tabMemory.remember(left.id, left.tab);
    } catch {
      // Storage refused: the memory stays as it was.
    }
    document.documentElement.style.visibility = '';
    // A move made while it checked (Back again) was not followed: follow it now.
    if (window.location.href !== shownAt) moved();
    else refresh();
  });
  // Every link to one of these pages, the rail's, the bar's ‹ and New session's among them. A new tab, a modifier
  // click or a link to anywhere else is the browser's.
  document.addEventListener('click', (e) => {
    // ⌘-click (Ctrl-click off a Mac) on a rail card's name opens it beside the session shown, in a tile, where the page
    // can tile; elsewhere it is the browser's, a new tab.
    if (!e.defaultPrevented && e.button === 0 && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && canTile() && id) {
      const card = e.target.closest?.('.rcard[data-session]');
      if (card && e.target.closest('a.rname')) {
        e.preventDefault();
        openBeside(card.dataset.session);
        return;
      }
    }
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest?.('a[href]');
    if (!link || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href);
    if (url.origin !== window.location.origin || !SHELL_PATH_RE.test(url.pathname)) return;
    e.preventDefault();
    // New session while its screen is already open: say why nothing moves, or put the cursor in the prompt.
    // On a wide screen / shows the same launcher, so that counts as open too.
    if (link.classList.contains('rail-new') && (url.href === window.location.href || (onMy && launcher.el.offsetParent))) return launcher.nudge();
    navigate(url.href);
  });
  W.navigate = navigate;

  // Which tab: My Woodshed's on / and for a private session, Shared otherwise.
  // A session page whose session is not in the list yet (just started, the list not refreshed) keeps the view the
  // rail had, so Mine does not flash to Everyone and back. A shared session assigned to you is on both lists, so it
  // keeps the view it was opened from too.
  let lastRailMine = true;
  // Without sessions from GitHub (People) the console sends no shared session: the rail is Mine alone.
  function sharesShown() {
    return data?.shared !== false;
  }

  // One list, with no Mine and Everyone: no shared session to show, or a console one person uses (server.mjs,
  // onePersonConsole), where every shared session is that person's.
  function oneList() {
    return !sharesShown() || data?.onePerson === true;
  }

  function railMine() {
    if (oneList()) return (lastRailMine = true);
    // Home is about the person's own sessions, Mine's.
    if (onMy || onHome) lastRailMine = true;
    else if (onShared || !id) lastRailMine = false;
    else if (currentSession) lastRailMine = W.isPrivate(currentSession) || myQuestion(currentSession) || (lastRailMine && W.inMine(currentSession, data?.login));
    return lastRailMine;
  }

  function sessionHref(s) {
    return `/s/${s.id}${W.byQuery(picked)}`;
  }

  // Remove, as the shed has it: a stopped private session off the list, with the Claude home it kept for Resume.
  // @returns {Promise<boolean>}  whether it went
  async function removePrivate(s) {
    const stops = W.isLive(s) ? 'It is stopped first, its work pushed. ' : '';
    if (!window.confirm(`Remove “${s.title}”? ${stops}Its saved conversation goes, so Resume cannot reopen it. The branch stays on GitHub.`)) return false;
    try {
      await W.postJson(`/api/my/sessions/${s.id}/remove`, {});
    } catch (err) {
      window.alert(`Could not remove: ${err.message}`);
      return false;
    }
    // Its own page has nothing left to show.
    if (s.id === id) navigate('/');
    else refresh();
    return true;
  }

  function removeButton(s) {
    const button = h('button', {
      type: 'button', class: 'btn btn-quiet', title: 'Take it off the list. Its branch stays on GitHub',
      onclick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        button.disabled = true;
        if (!(await removePrivate(s))) button.disabled = false;
      },
    }, 'Remove');
    return button;
  }

  // A session the person just started again (Resume, Hand off) opens on their default view (My settings, Display), Chat
  // or TUI for this width, as one opened with no tab picked does.
  const openStarted = (sessionId) => navigate(`/s/${sessionId}?tab=${defaultView()}`);

  // Resume on a stopped private session: it opens on its page as it starts again. @returns {Promise<boolean>}
  async function resumePrivate(s, { latestImage = false } = {}) {
    try {
      const next = await W.postJson(`/api/my/sessions/${s.id}/resume`, latestImage ? { latestImage: true } : {});
      openStarted(next.id);
      return true;
    } catch (err) {
      window.alert(`Could not resume: ${err.message}`);
      return false;
    }
  }

  // Hand off (console/handoff.mjs): this running session's work to a new session of yours, on its branch, run by the
  // agent picked here. The console reads its conversation, stops it (its work pushed), and starts the new one with the
  // conversation attached as a file, unless the switch leaves it behind. The page then opens the new session.
  function handOff(s) {
    const { AGENTS, MODELS } = W.agentChoices;
    const from = W.agentOf(s);
    const options = (list) => list.map(([value, label, title]) => h('option', { value, title }, label));
    const agent = h('select', { id: 'handoff-agent', class: 'field' }, options(AGENTS));
    // Another agent is what a hand-off is mostly for; the same one is a fresh start for it.
    agent.value = AGENTS.find(([v]) => v !== from)?.[0] ?? from;
    const model = h('select', { id: 'handoff-model', class: 'field' });
    let codexModels = null;
    // Claude's own list and Codex's catalog; Grok Build and OpenCode start on their own default model, which a session's
    // agent can change itself.
    const fillModels = () => {
      const list = agent.value === 'codex'
        ? [['', 'default', 'Codex\u2019s own default'], ...(codexModels ?? []).map((m) => [m.slug, m.slug, m.description || m.name])]
        : agent.value === 'claude' ? MODELS : [['', 'default', `${window.WoodshedAgents.agent(agent.value).product}\u2019s own default`]];
      const was = model.value;
      model.replaceChildren(...options(list));
      if (list.some(([v]) => v === was)) model.value = was;
    };
    const pickAgent = () => {
      fillModels();
      if (agent.value !== 'codex' || codexModels) return;
      W.getJson('/api/my/codex-models').then((answer) => { codexModels = answer?.models ?? []; fillModels(); }).catch(() => { codexModels = []; });
    };
    agent.addEventListener('change', pickAgent);
    pickAgent();
    let carry = true;
    const carrySub = h('p', { class: 'sub' });
    const carrySwitch = h('button', { type: 'button', class: 'switch-ui', role: 'switch', 'aria-labelledby': 'handoff-carry-label' });
    const carryRow = h('div', { class: 'toggle-row' }, carrySwitch, h('span', { class: 'toggle-label', id: 'handoff-carry-label' }, 'Hand over the conversation'), carrySub);
    const showCarry = () => {
      carrySwitch.setAttribute('aria-checked', String(carry));
      carryRow.classList.toggle('is-off', !carry);
      carrySub.textContent = carry
        ? `On: what was asked, said and run goes as a file the new agent reads first. Tool output stays behind.`
        : 'Off: the new agent starts from the branch and your note alone, a clean start.';
    };
    carrySwitch.addEventListener('click', () => { carry = !carry; showCarry(); });
    showCarry();
    const note = h('textarea', { id: 'handoff-note', class: 'field', rows: '4', maxlength: '4000', placeholder: 'What is left to do, or what to try differently. Optional.' });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const cancel = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel');
    const go = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Hand off');
    const form = h('form', { method: 'dialog' },
      h('p', null, `${W.agentTitle(s)} stops here, its work committed and pushed to `, h('code', null, s.branch), '. A new session of yours carries on from that branch with the agent you pick. Resume still reopens this one.'),
      h('label', { class: 'field-label' }, h('span', null, 'Hand off to'), agent),
      h('label', { class: 'field-label' }, h('span', null, 'Model'), model),
      carryRow,
      h('label', { class: 'field-label' }, h('span', null, 'Note to the new agent'), note),
      error,
      h('div', { class: 'dialog-actions' }, cancel, go));
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'handoff-title' }, h('h2', { id: 'handoff-title' }, 'Hand off to another agent'), form);
    // While the console stops this one and starts the next the dialog stays: closing it would hide where the work went.
    let pending = false;
    dialog.addEventListener('cancel', (e) => { if (pending) e.preventDefault(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (pending) return;
      pending = true;
      go.disabled = true;
      cancel.disabled = true;
      go.textContent = 'Handing off\u2026';
      error.hidden = true;
      try {
        const next = await W.postJson(`/api/my/sessions/${s.id}/handoff`, { agent: agent.value, model: model.value, note: note.value, conversation: carry });
        pending = false;
        dialog.close();
        openStarted(next.id);
      } catch (err) {
        pending = false;
        go.disabled = false;
        cancel.disabled = false;
        go.textContent = 'Hand off';
        error.replaceChildren(...W.errorParts(err));
        error.hidden = false;
        refresh();
      }
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    agent.focus();
  }

  // Make shared (fleet.mjs makeShared): this private session's work and conversation go on in a new shared session on
  // its branch, which every member sees, assigned to its owner. One way: it stops here, and is not resumed again. The
  // dialog says what becomes every member's before anything moves; the page then opens the shared session.
  function makeShared(s) {
    const running = s.status === 'running';
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const cancel = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dialog.close() }, 'Cancel');
    const go = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Make shared');
    // The name it goes out under, shown and editable: one nobody gave is its first prompt's first line.
    const name = h('input', { id: 'make-shared-name', class: 'field', type: 'text', maxlength: '80', required: true, value: s.title || '', autocomplete: 'off' });
    const form = h('form', { method: 'dialog' },
      h('p', null, h('strong', null, 'The whole conversation becomes visible to every member of this console'),
        ', as claude recorded it: everything your own tools and MCP sign-ins returned in it, and every file it read, including what Chat does not show.'),
      h('p', null, running
        ? ['This session stops here, its work committed and pushed to ', h('code', null, s.branch), '. ']
        : ['Its work is on ', h('code', null, s.branch), '. '],
      `It goes on as a shared session on that branch, ${data.assignable ? 'assigned to you' : 'unassigned (People does not let you be assigned sessions)'}, picking the conversation up where it was, on the shared session's Claude. Anyone who can be assigned can then take it or be handed it with Assign.`),
      h('p', { class: 'hint' }, 'Nothing else of yours moves: not your Claude login, memory or settings, your databases, the app or its shares. There is no way back: this session is not resumed again.'),
      h('label', { class: 'field-label' }, h('span', null, 'Name everyone sees'), name),
      error,
      h('div', { class: 'dialog-actions' }, cancel, go));
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'make-shared-title' }, h('h2', { id: 'make-shared-title' }, 'Make this session shared?'), form);
    // While the console stops this one and starts the shared one the dialog stays: closing it would hide where it went.
    let pending = false;
    dialog.addEventListener('cancel', (e) => { if (pending) e.preventDefault(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (pending) return;
      if (!name.value.trim()) {
        name.focus();
        return;
      }
      pending = true;
      go.disabled = true;
      cancel.disabled = true;
      go.textContent = running ? 'Stopping and sharing\u2026' : 'Sharing\u2026';
      error.hidden = true;
      try {
        const next = await W.postJson(`/api/my/sessions/${s.id}/make-shared`, { confirm: true, title: name.value.trim() });
        pending = false;
        dialog.close();
        W.shell.toast(next.assignee && W.sameLogin(next.assignee, data.login) ? 'Made shared: it goes on here, assigned to you' : 'Made shared: it goes on here, unassigned');
        openStarted(next.id);
      } catch (err) {
        pending = false;
        go.disabled = false;
        cancel.disabled = false;
        go.textContent = 'Make shared';
        error.replaceChildren(...W.errorParts(err));
        error.hidden = false;
        refresh();
      }
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  }

  async function resumeFromRow(s, row) {
    row.classList.add('is-busy');
    if (!(await resumePrivate(s))) row.classList.remove('is-busy');
  }

  // What Resume does for a private session: claude picks its conversation up again; the other agents keep none between runs.
  function resumeNote(s) {
    return W.agentOf(s) !== 'claude' ? `Start it again on its branch, in a new ${W.agentTitle(s)} conversation` : 'Start it again on its branch, with claude\'s conversation';
  }

  // Resume, as the shed has it: a stopped private session again, on its branch, with claude's conversation. `quiet`:
  // outlined, where orange is not this view's one primary action (Home).
  function resumeButton(s, small, { quiet = false } = {}) {
    const button = h('button', {
      type: 'button', class: `btn ${quiet ? 'btn-plain' : 'btn-primary'}${small ? ' btn-sm' : ''}`, title: resumeNote(s),
      onclick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        button.disabled = true;
        if (!(await resumePrivate(s))) button.disabled = false;
      },
    }, 'Resume');
    return button;
  }

  // The machine its launcher keeps for a stopped private session, read once for each stop: one made from an older image
  // of its repo than a new session gets resumes on that image, which may no longer start the branch. Resume on the latest
  // image leaves it, with what it held, for a new one; the branch and the conversation go along as on any Resume.
  // A settled answer is read again after a minute, so a newer image pushed while the page stays open shows.
  // What it offers is keptMachine.cjs's: a failed session leads with the latest image, its note beside the failure, in
  // the slot above the buttons, and its Resume steps back to plain; a stopped one keeps the quiet note and button under them.
  const keptMachines = new Map();
  const KEPT_MACHINE_MS = 60_000;
  function keptMachineRow(s, row, resume) {
    const key = `${s.id}@${s.stoppedAt ?? ''}`;
    // Hidden until an offer fills it: an empty one would still take the panel's gap beside the buttons.
    const slot = h('div', { hidden: true });
    const fill = (kept) => {
      // A page whose keptMachine.cjs did not load (a deploy mid-load) offers what it did before #410: Resume alone.
      const offer = window.WoodshedKeptMachine?.offer(s, kept);
      if (!offer) return;
      slot.hidden = false;
      const leads = offer.lead === 'latest';
      const button = h('button', {
        type: 'button', class: `btn ${leads ? 'btn-primary' : 'btn-plain'}`, title: 'Start it on a new machine from its repo\u2019s latest image',
        onclick: async (e) => {
          e.preventDefault();
          // What goes along is what a Resume keeps anywhere but the machine: the branch, and claude's saved conversation.
          // The other agents start a new conversation on any Resume, and what they kept on the machine goes with it.
          const along = W.agentOf(s) === 'claude'
            ? 'The branch goes along, and claude\u2019s conversation when your Claude home saved it.'
            : `The branch goes along. ${W.agentTitle(s)} starts a new conversation, as on any Resume, and what it kept on that machine goes too.`;
          if (!window.confirm(`Resume \u201c${s.title}\u201d on the latest image? The machine it ran on is removed, with its databases and anything else it kept there. ${along}`)) return;
          button.disabled = true;
          if (!(await resumePrivate(s, { latestImage: true }))) button.disabled = false;
        },
      }, 'Resume on the latest image');
      if (leads && row && resume) {
        // Orange stays on one action: the latest image takes the lead, and Resume (that same older image) goes plain.
        resume.className = 'btn btn-plain';
        row.prepend(button);
        slot.replaceChildren(h('p', null, h('strong', null, offer.head), ' ', offer.note));
        return;
      }
      slot.replaceChildren(
        h('p', { class: 'hint' }, offer.note),
        h('div', { class: 'row' }, button));
    };
    // The read itself is kept, so a panel drawn again before it answers fills from the same answer.
    const cached = keptMachines.get(key);
    if (!cached || (cached.settledAt && Date.now() - cached.settledAt > KEPT_MACHINE_MS)) {
      const entry = { settledAt: null };
      entry.read = W.getJson(`/api/my/sessions/${s.id}/machine`).catch(() => null).then((kept) => {
        entry.settledAt = Date.now();
        return kept;
      });
      keptMachines.set(key, entry);
    }
    keptMachines.get(key).read.then(fill);
    return slot;
  }

  // Pins are the console's, per person; a change shows at once and the next refresh confirms it.
  function prefs() {
    return data?.viewPrefs ?? { pinned: [] };
  }

  function isPinned(s) {
    return prefs().pinned.includes(s.id);
  }

  async function setPref(path, body, apply) {
    if (data?.viewPrefs) apply(data.viewPrefs);
    render();
    try {
      data.viewPrefs = await W.postJson(path, body);
    } catch (err) {
      W.shell.toast(`Not saved: ${err.message}`);
    }
    refresh();
  }

  function setPinned(s, on) {
    return setPref(`/api/sessions/${s.id}/pin`, { on }, (p) => {
      p.pinned = on ? [...p.pinned.filter((x) => x !== s.id), s.id] : p.pinned.filter((x) => x !== s.id);
    });
  }

  // Rename in a dialog of the console's own (W.askText), which works on a phone and in the desktop app, where
  // window.prompt does nothing, rather than an editor the refresh would rebuild.
  async function rename(s) {
    // No limit on the field: a pasted title is cut to the 120 characters a name keeps only after its runs of spaces
    // collapse, below, as the browser's prompt did.
    const answer = await W.askText({ title: 'Rename this session', label: 'Name', value: s.title, goLabel: 'Rename' });
    if (answer === null) return;
    const title = answer.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!title || title === s.title) return;
    try {
      await W.postJson(`/api/sessions/${s.id}/rename`, { title });
      W.shell.toast(`Renamed to ${title}`);
    } catch (err) {
      W.shell.toast(`Not renamed: ${err.message}`);
    }
    refresh();
  }

  // New session asks for no name: once the console has named a session (`namedAt`, Haiku's name or the prompt's first
  // line), its page offers a rename under the title for 10 s. A click or focus inside keeps it open until it is saved
  // or closed. Offered once per naming, to a page that saw the session unnamed or opened it within 30 s of the naming.
  const RENAME_OFFER_MS = 10_000;
  const namingSeen = new Map();
  let offer = null;
  function closeRenameOffer() {
    if (!offer) return;
    clearTimeout(offer.timer);
    offer.el.remove();
    offer = null;
  }
  function placeRenameOffer() {
    if (!offer) return;
    const title = slots.head.querySelector('.ptitle');
    const anchor = title?.getClientRects().length ? title : slots.head;
    const r = anchor.getBoundingClientRect();
    // Measured from the left edge, where nothing squeezes it, then placed under the title.
    offer.el.style.left = '8px';
    const width = offer.el.offsetWidth;
    offer.el.style.top = `${Math.round(r.bottom + 6)}px`;
    offer.el.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - width - 8)))}px`;
  }
  function offerRenameOnce(s) {
    if (offer && offer.id !== s?.id) closeRenameOffer();
    if (!s) return;
    if (!s.namedAt) {
      namingSeen.set(s.id, null);
      return;
    }
    const was = namingSeen.get(s.id);
    if (was === s.namedAt) {
      if (offer) {
        if (!offer.editing) offer.name.textContent = s.title;
        offer.ttl?.sync(s);
        placeRenameOffer();
      }
      return;
    }
    namingSeen.set(s.id, s.namedAt);
    if (was !== null && Date.now() - Date.parse(s.namedAt) > 30_000) return;
    showRenameOffer(s);
  }
  function showRenameOffer(s) {
    closeRenameOffer();
    const name = h('b', null, s.title);
    const keep = () => {
      if (!offer || offer.kept) return;
      offer.kept = true;
      clearTimeout(offer.timer);
      el.classList.add('is-kept');
    };
    const edit = () => {
      keep();
      if (offer.editing) return;
      offer.editing = true;
      // The name's field needs the row: the pickers go under it, at any width.
      el.classList.add('is-editing');
      const input = h('input', { class: 'field', value: currentSession?.title ?? s.title, maxlength: '120', 'aria-label': 'Session name', autocomplete: 'off' });
      const save = h('button', { type: 'submit', class: 'btn btn-plain btn-sm' }, 'Save');
      const form = h('form', { class: 'rename-offer-form' }, input, save,
        h('button', { type: 'button', class: 'btn btn-quiet btn-sm', onclick: closeRenameOffer }, 'Cancel'));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = input.value.replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!title) return input.focus();
        if (title === currentSession?.title) return closeRenameOffer();
        save.disabled = true;
        try {
          await W.postJson(`/api/sessions/${s.id}/rename`, { title });
          W.shell.toast(`Renamed to ${title}`);
          closeRenameOffer();
          refresh();
        } catch (err) {
          W.shell.toast(`Not renamed: ${err.message}`, { ms: 6000 });
          save.disabled = false;
        }
      });
      body.replaceChildren(form);
      placeRenameOffer();
      input.focus();
      input.select();
    };
    const body = h('div', { class: 'rename-offer-body', onclick: (e) => { if (!e.target.closest('form')) edit(); } },
      h('span', { class: 'rename-offer-line' }, 'Named ', name),
      h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: edit }, 'Rename'));
    const ttl = limitPicks(s);
    const el = h('div', { class: 'rename-offer', role: 'dialog', 'aria-label': 'Rename this session' },
      body,
      ttl?.el,
      h('button', { type: 'button', class: 'rename-offer-close', 'aria-label': 'Close', title: 'Keep this name', onclick: (e) => { e.stopPropagation(); closeRenameOffer(); } }, '\u00d7'),
      h('span', { class: 'rename-offer-timer', 'aria-hidden': 'true', style: `animation-duration: ${RENAME_OFFER_MS}ms` }));
    el.addEventListener('pointerdown', keep);
    el.addEventListener('focusin', keep);
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeRenameOffer();
    });
    document.body.append(el);
    offer = { id: s.id, el, name, ttl, kept: false, editing: false, timer: setTimeout(closeRenameOffer, RENAME_OFFER_MS) };
    placeRenameOffer();
  }

  // The offer's other questions, while the session is new: how long it waits for input before it pauses, and how long
  // it runs before it stops by itself (its own `idleHours` and `lifetimeHours`, as Pause and stop… sets them). Offered
  // to whoever may change them (W.ownsLimits); each one's first option is what it runs on otherwise, and a pick is saved
  // at once, with the other kept as it is. Each refresh draws them again from the latest copy of the session and the
  // latest settings, while the offer stays open: a change made in Pause and stop… or My settings meanwhile shows here.
  const LIMIT_PICKS = {
    idleHours: [0.25, 0.5, 1, 2, 4],
    lifetimeHours: [1, 2, 4, 8, 12, 24],
  };
  // How far along a clock is as the console counts it (sessions.mjs pauseAt): from its start, whatever claude is doing,
  // and nothing while an Extend from this run still holds the session.
  const clockPast = (x, from) => {
    if (x.status !== 'running' || !from) return 0;
    const held = Date.parse(x.extendedAt) >= Date.parse(x.startedAt) ? Date.parse(x.extendedUntil) : NaN;
    if (Number.isFinite(held) && held > Date.now()) return 0;
    return (Date.now() - Date.parse(from)) / 3_600_000;
  };
  const limitText = (n) => (n < 1 ? `${Math.round(n * 60)} min` : `${n} h`);
  const limitWords = (n) => (n < 1 ? `${Math.round(n * 60)} minutes` : W.hoursText(n));
  function limitPicks(s) {
    if (s.kind === 'ask' || !data || !W.ownsLimits(s, data)) return null;
    let latest = s;
    let pending = false;
    // How far the session already is along each clock: a pick at or under it would pause or stop it within seconds, so
    // those are not offered (Pause and stop… still can).
    const KINDS = {
      idleHours: {
        label: 'Pauses after', aria: 'Pause it after waiting for input for', cls: 'rename-offer-idle-pick',
        fallback: () => (s.owner && data.myIdleHours) || data.idleHours,
        past: (x) => clockPast(x, x.lastActiveAt),
        saved: (n) => `Pauses after ${limitWords(n)} waiting for input`,
        refused: (n) => `it has already waited for input for more than ${limitWords(n)}`,
        title: 'How long it waits for input before it pauses. Resume picks it up where it was.',
      },
      lifetimeHours: {
        label: 'Stops after', aria: 'Stop it after', cls: 'rename-offer-ttl-pick',
        fallback: () => (s.owner && data.myLifetimeHours) || data.lifetimeHours,
        past: (x) => clockPast(x, x.startedAt),
        saved: (n) => `Stops after ${limitWords(n)} of running`,
        refused: (n) => `it has already run past ${limitWords(n)}`,
        title: 'How long it runs before it stops by itself. It tries to push its work first, and Resume picks it up.',
      },
    };
    const selects = {};
    const draw = (key) => {
      const kind = KINDS[key];
      const select = selects[key];
      const own = latest.limits?.[key] ?? null;
      const past = kind.past(latest);
      const fallback = kind.fallback();
      const picks = [...new Set([...LIMIT_PICKS[key], ...(own ? [own] : [])])].sort((a, b) => a - b);
      const option = (value, text, hours) => h('option', { value, disabled: hours <= past && value !== String(own ?? '') }, text);
      select.replaceChildren(
        option('', fallback ? `${limitText(fallback)} (usual)` : 'Usual', fallback || Infinity),
        ...picks.map((n) => option(String(n), limitText(n), n)));
      select.value = own ? String(own) : '';
    };
    const drawAll = () => { for (const key of Object.keys(KINDS)) if (document.activeElement !== selects[key]) draw(key); };
    const labels = Object.entries(KINDS).map(([key, kind]) => {
      const select = selects[key] = h('select', { class: `field ${kind.cls}`, 'aria-label': kind.aria });
      draw(key);
      select.addEventListener('change', async () => {
        const value = select.value ? Number(select.value) : null;
        const effective = value ?? kind.fallback();
        // Checked again now: the offer may have been open long enough for the session to get past the pick.
        if (effective <= kind.past(latest)) {
          W.shell.toast(`Not saved: ${kind.refused(effective)}. Pause and stop… can do it now.`, { ms: 6000 });
          draw(key);
          return;
        }
        for (const other of Object.values(selects)) other.disabled = true;
        pending = true;
        try {
          // The other limit stays as it is now (a key left out would go back to the usual): read from the latest copy
          // of this session, never the offer's first, which may hold one changed since.
          const limits = { idleHours: latest.limits?.idleHours ?? null, lifetimeHours: latest.limits?.lifetimeHours ?? null, [key]: value };
          await W.postJson(`/api/sessions/${s.id}/limits`, limits);
          latest = { ...latest, limits };
          W.shell.toast(kind.saved(effective));
          refresh();
        } catch (err) {
          W.shell.toast(`Not saved: ${err.message}`, { ms: 6000 });
        }
        pending = false;
        for (const other of Object.values(selects)) other.disabled = false;
        draw(key);
      });
      return h('label', { class: 'rename-offer-limit', title: kind.title }, h('span', null, kind.label), select);
    });
    const el = h('div', { class: 'rename-offer-limits' }, ...labels);
    // The latest copy is kept on every refresh; a picker's options are drawn again only when no save is on its way and
    // its list cannot be open.
    const sync = (next) => {
      if (pending) return;
      latest = next;
      drawAll();
    };
    return { el, sync };
  }

  const STAR = 'M5 1.1 L5.99 3.94 L8.99 4 L6.6 5.82 L7.47 8.7 L5 6.98 L2.53 8.7 L3.4 5.82 L1.01 4 L4.01 3.94 Z';
  function starButton(s) {
    const pinned = isPinned(s);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 10 10');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', STAR);
    svg.append(path);
    return h('button', {
      type: 'button', class: 'favstar', 'aria-pressed': String(pinned), 'aria-label': pinned ? 'Unpin this session' : 'Pin this session',
      title: pinned ? 'Pinned to the top of its group. Click to unpin.' : 'Pin to the top of its group. Only you see your pins, on every browser.',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); setPinned(s, !pinned); },
    }, svg);
  }

  // How someone who can be assigned moves a shared session on from its card: take it, hand it over, or unassign it. A
  // review or QA run the console started has nobody to assign: it runs by itself and ends.
  function assignActions(s) {
    if (!data.assignable || W.isPrivate(s) || s.kind === 'ask' || W.isPullCheck(s)) return [];
    const mine = W.sameLogin(s.assignee, data.login);
    const others = data.assignables.filter((l) => !W.sameLogin(l, data.login) && !W.sameLogin(l, s.assignee));
    return [
      !mine && { label: 'Assign to me', note: s.assignee ? `Take it from ${W.personText(s.assignee)}` : 'Nobody has it: take it', run: () => assignTo(s, data.login) },
      others.length && {
        label: 'Hand over…', note: others.length === 1 ? `Give it to ${W.personText(others[0])}` : `Give it to someone else who can be assigned (${others.length})`,
        run: () => handOver(s, others),
      },
      s.assignee && { label: 'Unassign', note: 'Nobody has it; anyone who can be assigned can take it', run: () => assignTo(s, null) },
    ].filter(Boolean);
  }

  // A session that stopped by itself (paused when idle or at its lifetime) waits in Idle, or in Needs you when it paused
  // on a question, until its person resumes it; stopping it again marks it stopped by them, which moves it to Stopped
  // (fleet.stop).
  // The zone Move to Stopped takes a session out of, as the rail shows it now, or null when it is not offered: on Mine,
  // Needs you or Idle (W.mineZone; one Mine already has in Stopped gets none); on Everyone, a shared session's Waiting
  // for input.
  function moveToStoppedFrom(s) {
    if (W.isLive(s) || !W.needsYou(s)) return null;
    if (!railMine()) return 'Waiting for input';
    return { needs: 'Needs you', idle: 'Idle' }[W.mineZone(s)] ?? null;
  }

  async function moveToStopped(s) {
    try {
      await W.stopSession(s.id);
    } catch (err) {
      W.shell.toast(`Not moved: ${err.message}`);
    }
    refresh();
  }

  // The rail's groups (W.railGroups), for one of the person's own private sessions: out of the group it is in, or under
  // another of theirs that runs, as a piece of its work. Never under itself or one in its own group.
  function groupChoices(s) {
    if (!W.isPrivate(s) || !W.sameLogin(s.owner, data.login)) return null;
    const { kids, parentOf } = W.railGroups(data.sessions);
    const inside = new Set([s.id]);
    for (const k of inside) for (const x of kids.get(k) ?? []) inside.add(x.id);
    const parent = parentOf.get(s.id) ?? null;
    const under = data.sessions.filter((x) => W.isPrivate(x) && W.sameLogin(x.owner, data.login) && W.isLive(x) && !inside.has(x.id) && x.id !== parent?.id);
    return { parent, under };
  }

  function groupActions(s) {
    const choices = groupChoices(s);
    if (!choices) return [];
    return [
      choices.parent && { label: 'Move out of its group', note: `Show it on its own, not under “${choices.parent.title}”`, run: () => regroup(s, null) },
      choices.under.length && { label: 'Put under…', note: 'Show it under another of your running sessions, as a piece of its work: that session can follow it', run: () => pickGroup(s, choices.under) },
    ].filter(Boolean);
  }

  async function pickGroup(s, under) {
    const picked = await W.askChoice({
      title: 'Put this session under another', label: 'Under', goLabel: 'Move',
      options: under.map((x) => ({ value: x.id, label: x.title })),
    });
    if (picked) await regroup(s, picked);
  }

  async function regroup(s, under) {
    try {
      await W.postJson(`/api/sessions/${s.id}/group`, { under });
      const to = under && data.sessions.find((x) => x.id === under);
      W.shell.toast(to ? `Moved under ${to.title}` : 'Moved out of its group');
    } catch (err) {
      W.shell.toast(`Not moved: ${err.message}`);
    }
    refresh();
  }

  // A card's ⋯ menu, after the shed's: what can be done to this session, each with what it does. Ending ones last.
  function cardActions(s) {
    const live = W.isLive(s);
    const stoppedPrivate = W.canResumePrivate(s);
    const removable = W.isPrivate(s) && s.status !== 'stopping';
    const deletable = !s.owner && s.status !== 'stopping' && (live || s.kept);
    const gone = !s.owner && !live && !s.kept && s.status !== 'stopping';
    const open = (tabName) => () => { navigate(`/s/${s.id}?tab=${tabName || 'chat'}`); };
    return [
      stoppedPrivate && { label: 'Resume', note: resumeNote(s), run: () => resumePrivate(s) },
      W.isResumable(s) && W.group(s) !== 'merged' && {
        label: 'Resume', note: `Start it again where it was: its branch, databases and ${W.agentOf(s)}'s conversation`,
        run: async () => { await W.sharedAction(s, 'resume', { message: '' }).catch((err) => window.alert(`Could not resume: ${err.message}`)); refresh(); },
      },
      s.branch && { label: 'Review work', note: 'Read what this session did as a review, against the default branch', run: open('review') },
      canTile() && id && s.id !== id && !(tiled() && Tiles.has(tiles, s.id)) && {
        label: 'Open beside', note: 'Show it next to the session open now, in a tile of its own', run: () => openBeside(s.id),
      },
      s.prUrl && { label: `Open PR ${W.prNumber(s.prUrl)} ↗`, note: 'Its pull request on GitHub, in a new tab', href: s.prUrl },
      ...assignActions(s),
      W.isPrivate(s) && W.sameLogin(s.owner, data.login) && s.status === 'running' && !s.taintedAt && s.branch && {
        label: 'Hand off…', note: 'Carry its work on in a new session with another agent, such as Codex or Claude Code', run: () => handOff(s),
      },
      W.canMakeShared(s, data.login) && {
        label: 'Make shared…', note: `Carry its work and conversation on in a shared session everyone sees${data.assignable ? ', assigned to you' : ''}. One way`, run: () => makeShared(s),
      },
      copyIdItem(s),
      { label: 'Rename…', note: 'Give it a new name, the one the rail and its page show', run: () => rename(s) },
      ...groupActions(s),
      live && s.kind !== 'ask' && W.canExtend(s, data) && { label: 'Extend 1 hour', note: `${W.pausesIn(s, data)}: put it off by an hour`, run: async () => { await W.extendSession(s); refresh(); } },
      W.ownsLimits(s, data) && { label: 'Pause and stop…', note: 'How long this session alone waits for input before it pauses, and runs before it stops', run: () => editLimits(s) },
      { label: isPinned(s) ? 'Unpin' : 'Pin', note: 'Keep it at the top of its group. Only you see your pins', run: () => setPinned(s, !isPinned(s)) },
      moveToStoppedFrom(s) && {
        label: 'Move to Stopped', note: `Nothing to do on it now: take it out of ${moveToStoppedFrom(s)}. Resume still picks it up`, end: true,
        run: () => moveToStopped(s),
      },
      live && {
        label: 'Stop session', note: 'Commit and push its work, then stop it. Resume picks it up again', end: true,
        run: async () => {
          if (!W.confirmStop(s)) return;
          await W.stopSession(s.id).catch((err) => window.alert(`Could not stop: ${err.message}`));
          refresh();
        },
      },
      removable && {
        label: 'Remove', note: live ? 'Push its work, stop it and take it off the list, with its saved conversation. The branch stays on GitHub'
          : 'Take it off the list, with its saved conversation. The branch stays on GitHub', end: true, danger: true, run: () => removePrivate(s),
      },
      deletable && {
        label: 'Delete', note: live ? 'Push its work, stop it, and delete its conversation and databases. The branch stays on GitHub'
          : 'Delete its conversation and databases now. The branch stays on GitHub', end: true, danger: true,
        run: async () => {
          if (!W.confirmDeleteShared(s)) return;
          await W.sharedAction(s, 'delete').catch((err) => window.alert(`Could not delete: ${err.message}`));
          refresh();
        },
      },
      gone && {
        label: 'Remove', note: 'Take it off the list, for everyone. Its branch and pull request stay on GitHub', end: true, danger: true,
        run: async () => {
          if (!window.confirm(`Take “${s.title}” off the list for everyone? Its branch and pull request stay on GitHub.`)) return;
          try {
            await W.sharedAction(s, 'remove');
          } catch (err) {
            window.alert(`Could not remove: ${err.message}`);
            return refresh();
          }
          if (s.id === id) navigate('/');
          else refresh();
        },
      },
    ].filter(Boolean);
  }

  // One menu for every card, on the page itself: the rail is rebuilt on each refresh, and the menu stays open through
  // it, following its session by id. A session whose state changed underneath it closes it, since its items would be
  // stale. Each row is common.js's menuItem: a link, or a button that is not run again while an action for its session
  // still runs. The top bar's Details and Data open it too, each under its own key, so one closes as the other opens.
  // `busy` is set while a row says what it is doing (Starting…), which keeps the menu as it is until the row is done.
  // `opened` counts each opening, so a row that ends after its menu was closed and opened again leaves the new one be.
  const cardMenu = { el: h('div', { class: 'card-menu', role: 'menu', tabindex: '-1', hidden: true }), id: null, key: null, state: null, busy: false, opened: 0 };
  document.body.append(cardMenu.el);
  function menuState(s, key) {
    const canStart = key === `${s.id}:phone` && narrow.matches && canStartAgent(s);
    return `${s.status}:${s.kept}:${s.prUrl}:${isPinned(s)}:${s.app}:${s.appName ?? ''}:${s.branch}:${s.assignee ?? ''}:${canStart}`;
  }
  // The card's ⋯, or on a phone's session page the top bar's: whichever of the two shows.
  const menuAnchor = () => (cardMenu.key
    ? [...document.querySelectorAll(`[data-menu-for="${cardMenu.key}"]`)].find((b) => b.offsetParent) ?? null : null);
  function closeCardMenu() {
    menuAnchor()?.setAttribute('aria-expanded', 'false');
    cardMenu.el.hidden = true;
    cardMenu.id = null;
    cardMenu.key = null;
    cardMenu.busy = false;
  }
  function placeCardMenu(button) {
    const box = button.getBoundingClientRect();
    // Below the button, or above it when there is no room, and inside the window either way.
    const { width, height } = cardMenu.el.getBoundingClientRect();
    const top = box.bottom + 6 + height > window.innerHeight ? Math.max(8, box.top - 6 - height) : box.bottom + 6;
    cardMenu.el.style.top = `${top}px`;
    cardMenu.el.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
  }
  // `items` in place of the card's own actions, `extra` ahead of them, and `body` above them. An item's `group` is a
  // heading over it, shown when the menu holds more than one.
  function openCardMenu(button, s, { extra = [], items = null, body = null } = {}) {
    const key = button.dataset.menuFor;
    if (cardMenu.key === key) return closeCardMenu();
    closeCardMenu();
    const opening = ++cardMenu.opened;
    const list = items ?? [...extra, ...cardActions(s)];
    const grouped = new Set(list.map((a) => a.group)).size > 1;
    // A line above the ending actions, between groups, and between the body and the first item.
    const needsSep = (a, i) => (i === 0 ? Boolean(a.end || body) : (a.end && !list[i - 1].end) || a.group !== list[i - 1].group);
    // Which session it is, for the phone's sheet, which covers the row it came from. A desktop's menu sits by its card.
    const head = h('div', { class: 'card-menu-head' }, h('b', null, s.title),
      h('span', null, `${W.displayStatus(s).word} · ${W.isPrivate(s) ? 'only you' : String(s.startedBy).startsWith('workflow:') ? W.personText(s.startedBy) : `@${s.startedBy}`}`));
    cardMenu.el.replaceChildren(head, ...[body].flat().filter(Boolean), ...list.map((a, i) => [
      needsSep(a, i) && h('div', { class: 'card-menu-sep', role: 'separator' }),
      grouped && a.group && a.group !== list[i - 1]?.group && h('div', { class: 'card-menu-group' }, a.group),
      W.menuItem(s, a, {
        close: closeCardMenu,
        hold: () => { cardMenu.busy = true; },
        done: () => { if (cardMenu.opened === opening && !cardMenu.el.hidden) closeCardMenu(); },
      }),
    ]).flat().filter(Boolean));
    cardMenu.el.hidden = false;
    placeCardMenu(button);
    cardMenu.id = s.id;
    cardMenu.key = key;
    cardMenu.state = menuState(s, key);
    button.setAttribute('aria-expanded', 'true');
    // Details with no branch has no item, so the menu itself takes the focus. The menu is one element, so a sheet
    // scrolled the last time it was open opens at its top again, and the focus does not scroll it.
    cardMenu.el.scrollTop = 0;
    (cardMenu.el.querySelector('.card-menu-item') ?? cardMenu.el).focus({ preventScroll: true });
  }
  // After each refresh: the open menu sits on its session's new ⋯, or closes if that session is gone or changed.
  function syncCardMenu() {
    // A row still saying Starting… keeps the menu as it is: its own end closes it.
    if (!cardMenu.id || cardMenu.busy) return;
    const s = data.sessions.find((x) => x.id === cardMenu.id);
    const button = menuAnchor();
    if (!s || !button || menuState(s, cardMenu.key) !== cardMenu.state) return closeCardMenu();
    button.setAttribute('aria-expanded', 'true');
    placeCardMenu(button);
  }
  // Captured, so it runs before the click reaches anything. On a phone the sheet's shade is paint, not an element, and a
  // tap on it would land on the row beneath and open that session: there a tap outside only closes the sheet. On a
  // desktop a click elsewhere closes the menu and still does what it does.
  document.addEventListener('click', (e) => {
    if (cardMenu.el.hidden || cardMenu.el.contains(e.target)) return;
    if (narrow.matches) {
      e.preventDefault();
      e.stopPropagation();
      closeCardMenu();
      return;
    }
    if (!e.target.closest('[data-menu-for]')) closeCardMenu();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !cardMenu.el.hidden) closeCardMenu(); });
  // A resize moves a desktop menu's button out from under it. A phone's sheet sits on the bottom of the screen whatever its
  // button does, and iOS resizes the window as its toolbar shows and hides: it stays, unless the screen stops being a
  // phone's (a turn to a wide landscape), where the sheet would become a menu under a button it was not placed by.
  window.addEventListener('resize', () => { if (!narrow.matches) closeCardMenu(); });
  narrow.addEventListener('change', closeCardMenu);
  // A scroll that moves the card too, the rail's or the page's, which would leave the menu behind. Not the App log's
  // own scroll to its end every 3 s, which moves nothing the menu is anchored to.
  // Not the rail list put back at its place by a refresh (W.scrollClosesMenu): a booting session refreshes every few
  // seconds, and that would close the menu under the pointer. The hover card below clears the flag, so this reads it first.
  document.addEventListener('scroll', (e) => {
    if (W.scrollClosesMenu(e, { menuOpen: !cardMenu.el.hidden, movesCard: (el) => el === document || Boolean(slots.rail?.contains(el)) })) closeCardMenu();
  }, true);

  // `key`: the menu's own, the session's id, or another for a second card of it (the Needs you copy), so each menu stays
  // on the card it opened from.
  function menuButton(s, key = s.id) {
    return h('button', {
      type: 'button', class: 'rmenu', 'aria-haspopup': 'menu', 'aria-expanded': String(cardMenu.key === key), 'data-session': s.id, 'data-menu-for': key,
      'aria-label': `Actions for ${s.title}`, title: 'Actions',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); openCardMenu(e.currentTarget, s); },
    }, '⋯');
  }

  // Pinned first, then as the console lists them.
  function pinnedFirst(list) {
    return [...list.filter(isPinned), ...list.filter((s) => !isPinned(s))];
  }

  // A question you asked in Slack is on Mine, not Everyone: only you open it (W.inMine).
  function myQuestion(s) {
    return W.isQuestion(s) && W.inMine(s, data?.login);
  }

  // Private is told apart only where it sits beside a shared session, so a rail of one's own stays quiet. A question
  // always says Slack: it is neither a private session of yours nor shared work.
  function showOwnerTag(s) {
    if (W.isQuestion(s)) return true;
    // Production data is said on every card that has seen it, whatever else the rail lists.
    if (s.taintedAt) return true;
    if (!W.isPrivate(s)) return Boolean(s.assignee);
    return railMine() && railListing().some((o) => !W.isPrivate(o));
  }

  // Assign, take it, hand over and unassign are for someone who can be assigned; the console checks, the page only offers them.
  async function assignTo(s, to) {
    try {
      await W.postJson(`/api/sessions/${s.id}/assign`, { to });
      W.shell.toast(to ? (W.sameLogin(to, data.login) ? 'It is yours' : `Handed to ${W.personText(to)}`) : 'Unassigned');
    } catch (err) {
      W.shell.toast(`Not assigned: ${err.message}`);
    }
    refresh();
  }

  // Everyone who can be assigned, in one dropdown, rather than a row each in the ⋯ menu, which a team makes long.
  async function handOver(s, logins) {
    const options = logins.map((l) => ({ value: l, label: W.personText(l) === `@${l}` ? `@${l}` : `${W.personText(l)} (@${l})` }))
      .sort((a, b) => a.label.replace(/^@/, '').localeCompare(b.label.replace(/^@/, ''), undefined, { sensitivity: 'base' }));
    const to = await W.askChoice({ title: 'Hand over this session', label: 'To', options, goLabel: 'Hand over' });
    if (to) await assignTo(s, to);
  }

  // Shown in a session's last 15 minutes before it pauses or stops by itself: an hour more, each press.
  function extendButton(s, { bar = false } = {}) {
    const pauses = W.pausesIn(s, data);
    return h('button', {
      // The pane bar's buttons are pbtn type; the rail card's are the console's small plain button.
      type: 'button', class: bar ? 'pbtn pextend' : 'btn btn-plain btn-sm extend-btn',
      title: `${pauses ? `It ${pauses}. ` : ''}Put it off by an hour`,
      onclick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.disabled = true;
        await W.extendSession(s);
        refresh();
      },
    }, bar && pauses ? `${pauses[0].toUpperCase()}${pauses.slice(1)} · Extend` : 'Extend');
  }

  async function editLimits(s) {
    if (await W.sessionLimitsDialog(s, data)) refresh();
  }

  function takeButton(s) {
    return h('button', {
      type: 'button', class: 'btn btn-primary btn-sm', title: 'Nobody has this session: take it',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.disabled = true; assignTo(s, data.login); },
    }, 'Take it');
  }

  // The name on a card's line two, only where the card does not already say it: on Mine a shared session someone else
  // started, on Everyone one nobody has. Everyone names whoever has a session in its Assigned tag instead.
  function cardPerson(s) {
    if (W.isPrivate(s) || myQuestion(s)) return null;
    if (railMine()) return W.sameLogin(s.startedBy, data.login) ? null : ['from ', W.person(s.startedBy)];
    return s.assignee ? null : ['from ', W.person(s.startedBy)];
  }

  // After the shed's rail: a card per session, its issue or PR on the right, a status line, and the app's button.
  // The card is not one link, since it holds a button: the title is the link, and a click anywhere else on the card
  // follows it too.
  // `group`: the sessions started as pieces of this one's work, counted on its card with the toggle that folds them
  // (railGroup). `inGroup`: the session whose group this card also sits in, said on the copy Needs you shows.
  function railCard(s, { group = null, inGroup = null } = {}) {
    if (railRows()) return railRow(s, { group, inGroup });
    const st = W.displayStatus(s);
    const live = W.isLive(s);
    const word = h('b', null, st.word.charAt(0).toUpperCase() + st.word.slice(1));
    const pauses = W.pausesIn(s, data);
    const ownPlan = !W.isPrivate(s) && s.plan && [' · ', h('span', { class: 'plan-mark', title: `Runs on ${W.personText(s.plan)}'s own Claude plan (@${s.plan})` }, '◆ own plan')];
    const starting = s.status === 'starting' && s.startedAt ? W.startProgress(s).current : null;
    const place = W.linePlace(s, data.sessions);
    const who = cardPerson(s);
    // Where the installation has more than one project, the card's left edge is its project's colour, and the name
    // is in the card's tooltip and its link's accessible name, so the colour is never all there is.
    const project = projectsShown() && s.project ? projectList().find((p) => p.name === s.project) ?? { name: s.project, color: null } : null;
    const sub = starting ? [word, ` · ${starting.short} · ${W.clock(s.startedAt)}`]
      : place ? [word, ` · ${W.lineText(place)}`]
      : live ? [word, who && [' · ', who], pauses && [' · ', h('span', { class: 'timer' }, pauses)], ownPlan]
      : W.isResumable(s) ? [word, ` · ${W.keptLine(s)}`, who && [' · ', who]]
        : W.isPrivate(s) ? [word, ` · ${W.privateStopLine(s, data.login)}`]
          : [word, who && [' · ', who]];
    const href = sessionHref(s);
    return h('div', {
      // A session in a tile other than the focused one (the page's own) is outlined as the open one is, more lightly.
      class: `rcard is-${st.key}${live ? '' : ' is-stopped'}${project ? ` has-project${project.color ? ` proj-${project.color}` : ''}` : ''}${inGroup ? ' is-copy' : ''}${s.id !== id && tiled() && Tiles.has(tiles, s.id) ? ' is-tiled' : ''}`,
      'aria-current': s.id === id ? 'true' : null,
      'data-session': s.id,
      // Where the pointer can rest, the hover card says the project and the whole title (railPeek); a tooltip too would
      // show both.
      title: project && !peekable() ? `Project ${project.name}` : null,
      ...tileable(s, href),
    },
      h('div', { class: 'rtop' },
        live ? h('span', { class: `status is-${st.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' })) : h('span', { class: `dot ring is-${st.key}`, 'aria-hidden': 'true' }),
        h('a', { class: 'rname', href, title: peekable() ? null : project ? `${s.title} · project ${project.name}` : s.title, 'aria-label': project ? `${s.title}, project ${project.name}` : null }, s.title),
        // The word Assigned on Mine means yours; a session you started that someone else has names them, as on Everyone.
        showOwnerTag(s) && W.ownerTag(s, { named: !railMine() || !W.sameLogin(s.assignee, data.login) }),
        h('span', { class: 'rmarks' }, starButton(s), menuButton(s, inGroup ? `${s.id}:copy` : s.id))),
      h('div', { class: 'rsub' },
        h('span', { class: 'rsub-text' }, sub),
        W.hasPrs(s) ? W.prChips(s, { asLink: true }) : h('span', { class: `rref${s.kind === 'pr' ? ' is-pr' : ''}` }, W.ref(s)),
        prepButton(s),
        W.isUnassigned(s) && data.assignable && takeButton(s),
        live && W.canExtend(s, data) && extendButton(s),
        resumeAction(s)),
      inGroup && h('div', { class: 'rin' }, 'In ', h('a', { href: sessionHref(inGroup) }, inGroup.title)),
      // The todo it was started from (todos.js): opens the drawer on it.
      s.todo && W.openTodo && h('div', { class: 'rin rtodo' }, 'Todo ', h('a', { href: `?todo=${s.todo.id}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); W.openTodo(s.todo.id); } }, s.todo.title)),
      group && group.count > 0 && groupToggle(s, group));
  }

  // What makes a rail entry open in a tile, a card's and a row's alike, so Rows tiles as Cards does: dragged onto the
  // pane, it opens in a tile there (dragCard); ⌘-click (Ctrl-click) opens it beside the focused tile, and a plain click
  // opens it alone, on Home as on every other page. A click on its link or a button is theirs.
  function tileable(s, href) {
    return {
      draggable: canTile() ? 'true' : null,
      ondragstart: (e) => dragCard(e, s),
      ondragend: () => tileHost.endDrag(),
      onclick: (e) => {
        if (e.target.closest('a, button')) return;
        if ((e.metaKey || e.ctrlKey) && canTile() && id) openBeside(s.id);
        else navigate(href);
      },
    };
  }

  // Resume on a rail card, a row or Home: a stopped private session, or a shared one that can still pick up where it was.
  // `quiet` on Home, whose buttons are never orange.
  function resumeAction(s, { quiet = false, small = true } = {}) {
    return (!W.isLive(s) && W.canResumePrivate(s) && resumeButton(s, small, { quiet }))
      || (W.isResumable(s) && W.group(s) !== 'merged' && W.resumeSharedButton(s, { small, quiet, onDone: refresh }))
      || null;
  }

  // The rail's one-line layout, picked with Cards | Rows at its foot: the dot, the title, the ownership tag, the status
  // word (with the countdown in its last 15 minutes), then the newest pull request (older ones fold into +N), the issue,
  // or Take it or Resume, and the star and ⋯. What a card's line two says besides (who started it, how far its start
  // has got, its place in line, how long a stopped one is kept) is in the hover card, and Extend is in ⋯. A group's
  // toggle and a Needs you copy's `In …` keep a line of their own under the row.
  function railRow(s, { group = null, inGroup = null } = {}) {
    const st = W.displayStatus(s);
    const live = W.isLive(s);
    const timer = live ? W.pausesInShort(s, data) : null;
    const project = projectsShown() && s.project ? projectList().find((p) => p.name === s.project) ?? { name: s.project, color: null } : null;
    const href = sessionHref(s);
    const action = (W.isUnassigned(s) && data.assignable && takeButton(s))
      || resumeAction(s);
    return h('div', {
      class: `rcard is-row is-${st.key}${live ? '' : ' is-stopped'}${project ? ` has-project${project.color ? ` proj-${project.color}` : ''}` : ''}${inGroup ? ' is-copy' : ''}`,
      'aria-current': s.id === id ? 'true' : null,
      'data-session': s.id,
      title: project && !peekable() ? `Project ${project.name}` : null,
      ...tileable(s, href),
    },
      h('div', { class: 'rtop' },
        live ? h('span', { class: `status is-${st.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' })) : h('span', { class: `dot ring is-${st.key}`, 'aria-hidden': 'true' }),
        h('a', { class: 'rname', href, title: peekable() ? null : project ? `${s.title} · project ${project.name}` : s.title, 'aria-label': project ? `${s.title}, project ${project.name}` : null }, s.title),
        showOwnerTag(s) && W.ownerTag(s, { named: !railMine() || !W.sameLogin(s.assignee, data.login) }),
        h('span', { class: 'rword' }, h('b', null, st.word.charAt(0).toUpperCase() + st.word.slice(1)),
          timer && [' ', h('span', { class: 'timer', title: timer.full, 'aria-label': timer.full }, timer.short)]),
        action || (W.hasPrs(s) ? W.prChips(s, { asLink: true, max: 1, bare: true }) : h('span', { class: `rref${s.kind === 'pr' ? ' is-pr' : ''}` }, String(W.ref(s) ?? '').replace(/^PR /, ''))),
        !action && prepButton(s),
        h('span', { class: 'rmarks' }, starButton(s), menuButton(s, inGroup ? `${s.id}:copy` : s.id))),
      inGroup && h('div', { class: 'rin' }, 'In ', h('a', { href: sessionHref(inGroup) }, inGroup.title)),
      // The todo it was started from (todos.js): opens the drawer on it.
      s.todo && W.openTodo && h('div', { class: 'rin rtodo' }, 'Todo ', h('a', { href: `?todo=${s.todo.id}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); W.openTodo(s.todo.id); } }, s.todo.title)),
      group && group.count > 0 && groupToggle(s, group));
  }

  // Cards or rows: each viewer's own pick, kept in their browser when it lets us. A phone keeps its own list whatever
  // the pick, and has no switch; so does a touch screen of any size, since a row leaves to the hover card what the
  // card's line two says, and nothing opens it there (peekable).
  const LAYOUT_KEY = 'woodshed-rail-layout';
  for (const q of [narrow, window.matchMedia('(hover: hover)')]) q.addEventListener('change', () => { if (railLayout === 'rows' && slots.rail) render(); });
  let railLayout = 'cards';
  try {
    if (window.localStorage.getItem(LAYOUT_KEY) === 'rows') railLayout = 'rows';
  } catch {
    // A private window starts on cards.
  }
  function railRows() {
    return railLayout === 'rows' && peekable();
  }
  const LAYOUT_ICONS = {
    cards: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="4.5" rx="1.3"/><rect x="2" y="9" width="12" height="4.5" rx="1.3"/></svg>',
    rows: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>',
  };
  let layoutSwitch = null;
  function setRailLayout(to) {
    if (railLayout === to) return;
    railLayout = to;
    try {
      window.localStorage.setItem(LAYOUT_KEY, to);
    } catch {
      // A private window keeps the choice for this page only.
    }
    for (const b of layoutSwitch?.querySelectorAll('button') ?? []) b.setAttribute('aria-pressed', String(b.dataset.layout === to));
    hidePeek();
    render();
  }
  function railLayoutSwitch() {
    layoutSwitch = h('div', { class: 'rail-layout', role: 'group', 'aria-label': 'Rail layout' },
      [['cards', 'Cards: two lines a session'], ['rows', 'Rows: one line a session']].map(([key, hint]) => {
        const b = h('button', { type: 'button', 'data-layout': key, 'aria-pressed': String(railLayout === key), 'aria-label': hint.split(':')[0], title: hint, onclick: () => setRailLayout(key) });
        b.innerHTML = LAYOUT_ICONS[key];
        return b;
      }));
    return layoutSwitch;
  }

  // ---- groups: the sessions a session started as pieces of its work (W.railGroups) ----
  // Each viewer folds a group in their own browser; a group is open until folded.
  const GROUPS_KEY = 'woodshed-rail-groups';
  const foldedGroups = (() => {
    try {
      return new Set(JSON.parse(window.localStorage.getItem(GROUPS_KEY) || '[]'));
    } catch {
      return new Set();
    }
  })();
  function toggleGroup(sessionId) {
    if (foldedGroups.has(sessionId)) foldedGroups.delete(sessionId);
    else foldedGroups.add(sessionId);
    try {
      window.localStorage.setItem(GROUPS_KEY, JSON.stringify([...foldedGroups]));
    } catch {
      // A private window keeps the choice for this page only.
    }
    render();
  }

  // On the card: how many it started and how many of those need the person, which is also what a folded group shows.
  function groupToggle(s, { count, needs }) {
    const open = !foldedGroups.has(s.id);
    return h('button', {
      type: 'button', class: 'rkids', 'aria-expanded': String(open), 'aria-controls': open ? `group-${s.id}` : null,
      title: open ? 'Fold the sessions it started' : 'Show the sessions it started',
      onclick: () => toggleGroup(s.id),
    },
      h('span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
      `${count} ${count === 1 ? 'session' : 'sessions'}`,
      needs > 0 && h('span', { class: 'rkids-needs' }, ` · ${needs} ${needs === 1 ? 'needs' : 'need'} you`));
  }

  // A card, and under it the sessions of its group, each with its own group, while the group is open.
  function railCardAndGroup(s, groups) {
    if (!groups) return railCard(s);
    const counts = W.groupCounts(s.id, groups.kids);
    const card = railCard(s, { group: counts });
    const kids = groups.kids.get(s.id);
    if (!kids?.length || foldedGroups.has(s.id)) return card;
    return [card, h('div', { class: 'rgroup', id: `group-${s.id}`, role: 'group', 'aria-label': `Started from ${s.title}` },
      kids.map((k) => railCardAndGroup(k, groups)))];
  }

  // ---- the rail's hover card ----
  // Resting the pointer on a card for a moment, or bringing the keyboard's focus to its name, shows what the card has
  // no room for beside it (W.peekView): the status and when it next pauses or stops, the agent's last line, the pull
  // requests and their checks, the branch, the agent, the last activity and who has it. A phone has no hover and its
  // rail is a page of its own, so it gets none. The chips, star, ⋯ and buttons on a card keep their own tooltips: the
  // card hides while the pointer is on one.
  const PEEK_DELAY_MS = 500;
  const hoverable = window.matchMedia('(hover: hover)');
  function peekable() {
    return hoverable.matches && !narrow.matches;
  }
  // `by` is what opened it, the pointer or the keyboard's focus: focus moving elsewhere hides only a card focus opened.
  // `copy`: the card it is beside is the copy Needs you shows of a session in a group, which has the same id.
  const peek = { el: h('div', { class: 'rail-peek', id: 'rail-peek', role: 'tooltip', hidden: true }), id: null, copy: false, timer: null, shown: false, by: null };
  document.body.append(peek.el);

  function peekBody(s) {
    const project = projectsShown() && s.project ? s.project : null;
    const v = W.peekView(s, data, { project });
    return [
      h('div', { class: 'peek-title' }, v.title),
      h('div', { class: `peek-status is-${v.key}` }, h('b', null, v.word), v.next && ` · ${v.next}`),
      v.last && h('p', { class: `peek-last${v.last.error ? ' is-error' : ''}` }, v.last.who && h('span', { class: 'peek-who' }, `${v.last.who}: `), v.last.text),
      v.prs.length > 0 && h('div', { class: 'peek-prs' }, v.prs.map((p) => h('div', { class: 'peek-pr' },
        h('div', { class: 'peek-pr-head' }, h('span', { class: 'peek-num' }, p.number), p.title && h('span', { class: 'peek-pr-title' }, p.title)),
        (p.state || p.checks || p.review || p.running) && h('div', { class: 'peek-pr-sub' },
          [p.state, p.checks && h('span', { class: `peek-checks is-${p.level}` }, p.checks), p.review, p.running && h('span', { class: 'peek-checks is-pending' }, p.running)]
            .filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part])))))),
      v.rows.length > 0 && h('dl', { class: 'peek-rows' }, v.rows.flatMap(([term, value]) => [h('dt', null, term), h('dd', { class: term === 'Branch' ? 'is-mono' : null }, value)])),
    ].filter(Boolean);
  }

  function placePeek(card) {
    const box = card.getBoundingClientRect();
    // Past the rail's edge, not over its border.
    const edge = Math.max(box.right, slots.rail?.getBoundingClientRect().right ?? 0);
    const w = peek.el.offsetWidth;
    const ht = peek.el.offsetHeight;
    // Beside the card, on the pane's side; under it when the window has no room there.
    const right = edge + 8 + w <= window.innerWidth - 8;
    const left = right ? edge + 8 : Math.min(Math.max(8, box.left), window.innerWidth - w - 8);
    const top = right ? Math.min(Math.max(8, box.top), window.innerHeight - ht - 8)
      : (box.bottom + 6 + ht <= window.innerHeight - 8 ? box.bottom + 6 : Math.max(8, box.top - 6 - ht));
    peek.el.style.left = `${left}px`;
    peek.el.style.top = `${top}px`;
  }

  function cardOf(sessionId, copy = false) {
    return slots.railBody?.querySelector(`.rcard[data-session="${CSS.escape(sessionId)}"]${copy ? '.is-copy' : ':not(.is-copy)'}`) ?? null;
  }

  function showPeek() {
    const s = data?.sessions.find((x) => x.id === peek.id);
    const card = peek.id && cardOf(peek.id, peek.copy);
    if (!peekable() || !s || !card || !card.getClientRects().length) return hidePeek();
    peek.el.replaceChildren(...peekBody(s));
    peek.el.hidden = false;
    peek.shown = true;
    card.querySelector('.rname')?.setAttribute('aria-describedby', 'rail-peek');
    placePeek(card);
  }

  function hidePeek() {
    clearTimeout(peek.timer);
    if (peek.id) cardOf(peek.id, peek.copy)?.querySelector('.rname')?.removeAttribute('aria-describedby');
    peek.id = null;
    peek.copy = false;
    peek.by = null;
    peek.shown = false;
    peek.el.hidden = true;
  }

  function peekSoon(sessionId, by, copy = false) {
    if (sessionId === peek.id && copy === peek.copy) return;
    hidePeek();
    peek.id = sessionId;
    peek.copy = copy;
    peek.by = by;
    peek.timer = setTimeout(showPeek, PEEK_DELAY_MS);
  }

  // The rail is drawn again on each refresh, so the card under the pointer is a new element: the open card follows it,
  // with the new data, or goes when the session left the list.
  function syncPeek() {
    if (peek.shown) showPeek();
  }

  // On each move, not only on entering a card: a scroll of the rail hides the card, and the next move over it brings it
  // back.
  document.addEventListener('mousemove', (e) => {
    if (!peekable()) return;
    const card = e.target.closest?.('.rail .rcard');
    // A chip, the star, ⋯ or a button on the card has its own tooltip.
    const control = card && e.target.closest('a:not(.rname), button, .prchip');
    if (card && !control) peekSoon(card.dataset.session, 'pointer', card.classList.contains('is-copy'));
    else if (peek.id) hidePeek();
  });
  // A pointer that leaves a card straight into the terminal, the review or another iframe sends this page no further
  // move, so leaving the card is what hides it there.
  document.addEventListener('mouseout', (e) => {
    if (peek.by !== 'pointer' || !e.target.closest?.('.rail .rcard')) return;
    if (!e.relatedTarget?.closest?.('.rail .rcard')) hidePeek();
  });
  document.addEventListener('focusin', (e) => {
    const name = peekable() && e.target.closest?.('.rail .rcard .rname');
    if (name && name.matches(':focus-visible')) peekSoon(name.closest('.rcard').dataset.session, 'focus', name.closest('.rcard').classList.contains('is-copy'));
    // The redraw giving the project dropdown its focus back is not the person moving on from the card the pointer rests on.
    else if (peek.by === 'focus') hidePeek();
  });
  // A window made phone-wide, or a pointer that can no longer hover, takes the card away.
  narrow.addEventListener('change', hidePeek);
  hoverable.addEventListener('change', hidePeek);
  document.documentElement.addEventListener('mouseleave', hidePeek);
  document.addEventListener('mousedown', hidePeek, true);
  document.addEventListener('keydown', (e) => { if (e.key !== 'Tab' && e.key !== 'Shift') hidePeek(); }, true);
  // The rail's scroll or the page's moves the card; the App log's own scroll to its end does not.
  document.addEventListener('scroll', (e) => {
    if (e.target.dataset?.restored) {
      delete e.target.dataset.restored;
      return;
    }
    if (peek.id && (e.target === document || slots.rail?.contains(e.target))) hidePeek();
  }, true);
  window.addEventListener('blur', hidePeek);

  // Which zones are folded is this viewer's own choice, kept in their browser when it lets us.
  const ZONES_KEY = 'woodshed-rail-zones';
  function readZones() {
    try {
      return JSON.parse(window.localStorage.getItem(ZONES_KEY) || '{}');
    } catch {
      return {};
    }
  }
  const folded = { needs: false, unassigned: false, active: false, stopped: true, merged: true, ended: true, checks: true, ...readZones() };
  function toggleZone(key) {
    folded[key] = !folded[key];
    try {
      window.localStorage.setItem(ZONES_KEY, JSON.stringify(folded));
    } catch {
      // A private window keeps the choice for this page only.
    }
    render();
  }

  // The installation's projects, the default first, each with its colour key. A page kept from before the console sent
  // colours has the names alone.
  function projectList() {
    return (data.projects ?? []).map((p) => (typeof p === 'string' ? { name: p, color: null, default: false } : p));
  }
  function projectsShown() {
    return projectList().length > 1;
  }

  // The project the rail is filtered to, this viewer's own choice, kept in their browser when it lets us. One that
  // names a project the console no longer has is All.
  const PROJECT_KEY = 'woodshed-rail-project';
  let savedProject = null;
  try {
    savedProject = window.localStorage.getItem(PROJECT_KEY);
  } catch {
    // A private window starts on All.
  }
  function railProject() {
    if (!projectsShown()) return null;
    return window.WoodshedProjectColors.railProject({ saved: savedProject, names: projectList().map((p) => p.name) });
  }
  function pickProject(name) {
    savedProject = name;
    try {
      if (name) window.localStorage.setItem(PROJECT_KEY, name);
      else window.localStorage.removeItem(PROJECT_KEY);
    } catch {
      // A private window keeps the choice for this page only.
    }
    render();
  }

  // Under the head while a filter is on: what the rail shows, and the way back to all of it.
  function filterNote() {
    const text = railFrame?.filterText;
    if (!text?.on) return null;
    return h('p', { class: 'rail-filter-note' }, `${text.note} · `, h('button', {
      type: 'button', class: 'btn-link',
      onclick: () => {
        if (railProject()) pickProject(null);
        if (picked.length) railFrame.setPeople([]);
        // The line goes with the filter: the keyboard lands on the Filter, which says it is off.
        railFrame.filter.summary.focus();
      },
    }, text.clear));
  }

  // Each zone's dot: the colour of what is in it, and a ring for what has stopped.
  const ZONE_DOTS = {
    running: 'dot zone-dot is-working', idle: 'dot', working: 'dot zone-dot is-working', waiting: 'dot zone-dot is-waiting', finished: 'dot zone-dot is-finished',
    paused: 'dot ring is-paused', needs: 'dot zone-dot is-waiting', unassigned: 'dot zone-dot is-waiting',
  };

  // ↻ Prepare review context, beside a card's pull request chips: prepares the Review of each of its pull requests
  // that is green (open, every check passed: W.greenPulls), as opening its Review tab does, which starts the review's
  // analysis and Q&A in the session (session/reviewShed/host.mjs), so each is written by the time the person opens it.
  // Nothing opens: the reads are the tab's own, through the console (reviewProxy.mjs), and a session answers the
  // analysis once per container, so a second click only reads. One card at a time or many, each its own click. Kept
  // across renders.
  // `prepped` holds each session prepared by what it was then: its run (startedAt) and its green pull requests, so a
  // resume in a new container, or another pull request going green, offers ↻ again.
  const prep = { busy: new Set(), prepped: new Set() };
  const prepKey = (s, pulls) => `${s.id}|${s.startedAt ?? ''}|${pulls.join(',')}`;

  /** @returns {Promise<string[]>}  what did not start, a line each for the toast; none means every review started */
  async function prepareOne(s, pulls) {
    const read = async (review) => {
      const res = await fetch(`/reviews/${review}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `the console answered ${res.status}`);
      // The session could not make that review (a checkout equal to its base, a pull request GitHub did not give).
      if (body?.ok === false && body.status === 'missing') throw new Error(body.error || 'no review');
      return body;
    };
    const failed = [];
    for (const n of pulls) {
      try {
        const body = await read(`claude-${s.id}-pr${n}`);
        // The pull request checked out is the checkout's review, which the session names instead.
        if (body?.ok === false && body.status === 'checkout') await read(typeof body.review === 'string' ? body.review : `claude-${s.id}`);
      } catch (err) {
        failed.push(`#${n}: ${err.message}`);
      }
    }
    return failed;
  }

  async function prepSession(s, pulls) {
    if (prep.busy.has(s.id)) return;
    prep.busy.add(s.id);
    render();
    const failed = await prepareOne(s, pulls).catch((err) => [err.message]);
    prep.busy.delete(s.id);
    // A session with any review not started keeps its ↻, so it can be tried again.
    if (!failed.length) prep.prepped.add(prepKey(s, pulls));
    else W.shell.toast(`Review context not started, ${s.title || s.id}: ${failed.join('; ')}`, { ms: 8000 });
    render();
  }

  function prepButton(s) {
    const pulls = W.greenPulls(s);
    if (!pulls.length) return null;
    const busy = prep.busy.has(s.id);
    const done = prep.prepped.has(prepKey(s, pulls));
    const which = pulls.map((n) => `#${n}`).join(', ');
    // An icon alone, the rail's own glyphs (no icon set): ↻, turning while it works, then ✓. Its words are its tooltip
    // and its accessible name.
    const tip = done ? `Review context started for ${which}: its analysis and Q&A are being written`
      : busy ? `Preparing review context for ${which}…` : `Prepare review context (${which})`;
    return h('button', {
      type: 'button', class: `btn-prep${busy ? ' is-busy' : ''}${done ? ' is-done' : ''}`, disabled: busy || done,
      title: tip, 'aria-label': tip,
      onclick: () => prepSession(s, pulls),
    }, h('span', { 'aria-hidden': 'true' }, done ? '✓' : '↻'));
  }

  // `card` draws each session: with its group under it on Mine, and as the copy of a nested one on Needs you.
  function zone(key, title, sessions, card = (s) => railCard(s)) {
    if (!sessions.length) return null;
    const open = !folded[key];
    return h('section', { class: `zone is-${key}-zone${open ? '' : ' is-folded'}` },
      h('button', { type: 'button', class: 'zone-head', 'aria-expanded': String(open), onclick: () => toggleZone(key) },
        h('span', { class: ZONE_DOTS[key] || 'dot ring', 'aria-hidden': 'true' }),
        h('span', null, title),
        h('span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
        h('span', { class: 'count' }, sessions.length)),
      open && h('div', { class: 'zone-cards' }, pinnedFirst(sessions).map(card)));
  }

  // One head for both views of the rail: Mine | Everyone, the Filter (W.railFilter: the project, and People while
  // Everyone shows), and New session, all in one row. Built once and kept across renders, so the menu stays open
  // through a refresh.
  let railFrame = null;
  function railHead(logins, listed) {
    if (!railFrame) {
      const setPeople = (next) => {
        picked = next;
        const url = new URL(window.location.href);
        if (picked.length) url.searchParams.set('by', picked.join(','));
        else url.searchParams.delete('by');
        // URLSearchParams would write the commas as %2C. The entry keeps its state: its tab and the ?tab it arrived with.
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search.replace(/%2C/g, ',')}`);
        render();
      };
      const people = W.peoplePicker(setPeople);
      railFrame = {
        people,
        setPeople,
        filter: W.railFilter(people, { onProject: pickProject }),
        filterText: null,
        mine: h('a', { class: 'rail-seg-link', href: '/' }, 'Mine'),
        everyone: h('a', { class: 'rail-seg-link' }, 'Everyone'),
        slots: h('span', { class: 'rail-slots' }),
      };
      railFrame.add = h('a', { class: 'rail-new', href: '/?new=1', 'data-keys': 'new' }, '+ New session', railFrame.slots);
      railFrame.seg = h('div', { class: 'rail-seg', role: 'group', 'aria-label': 'Whose sessions' }, railFrame.mine, railFrame.everyone);
      railFrame.only = h('b', { class: 'rail-only' }, 'My sessions');
      railFrame.el = h('div', { class: 'rail-head' }, railFrame.seg, railFrame.only, railFrame.filter.el, railFrame.add);
    }
    railFrame.seg.hidden = oneList();
    railFrame.only.hidden = !oneList();
    // A switch's own page is marked as the one open only there; on a session's page it is the view the session belongs to.
    railFrame.everyone.setAttribute('href', `/all${W.byQuery(picked)}`);
    railFrame.everyone.setAttribute('aria-current', onShared ? 'page' : !railMine() ? 'true' : 'false');
    railFrame.mine.setAttribute('aria-current', onMy ? 'page' : railMine() ? 'true' : 'false');
    // The people filter belongs to Everyone: each person's shared sessions, as the old Shared page's dropdown showed them.
    if (!railMine()) {
      const shared = data.sessions.filter((s) => !W.isPrivate(s) && !myQuestion(s));
      const counts = { '': shared.length };
      for (const s of shared) if (s.assignee) counts[s.assignee] = (counts[s.assignee] || 0) + 1;
      railFrame.people.update({ logins, picked, counts });
    }
    const projects = projectsShown() ? projectList() : [];
    railFrame.filterText = railFrame.filter.update({ projects, current: railProject(), listed, withPeople: !railMine() });
    slotsOnButton();
    fitRailHead();
    return railFrame.el;
  }

  // The head stays one row: when what it holds is wider than the rail (Mine's slots beside the Filter, or the desktop
  // app's head, which starts after the window's lights), the slots go to New session's tooltip, as on Everyone. Read
  // again whenever the head's width or its contents change; a head not on the page yet reads 0 and waits for its size.
  function fitRailHead() {
    const head = railFrame.el;
    if (!railFrame.fits) {
      railFrame.fits = true;
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitRailHead()).observe(head);
    }
    head.classList.remove('is-tight');
    if (head.clientWidth && head.scrollWidth > head.clientWidth) head.classList.add('is-tight');
  }

  // Mine's slots ride on New session. Everyone's row has no room, so the team's count is in the tooltip.
  function slotsOnButton() {
    const mine = railMine();
    // A limit of null is none: the count alone.
    const of = (n, limit) => (limit == null ? String(n) : `${n}/${limit}`);
    const text = mine ? of(runningMine(), data.maxPrivate) : of(data.running, data.maxRunning);
    const waiting = mine ? waitingMine() : data.queued;
    railFrame.slots.textContent = mine ? text : '';
    railFrame.slots.hidden = !mine;
    railFrame.add.dataset.hint = `New session. ${text} running${waiting ? `, ${waiting} waiting` : ''}.`;
  }

  // The user menu sits at the foot of the rail and opens upward. It is mounted once in layout(), never inside the part
  // each refresh replaces, so the menu keeps its focus through a refresh.
  let railUser = null;
  function railUserFoot() {
    // In the desktop app, its notifications under a bell beside the menu (notificationBell.js); nothing in a browser.
    railUser ??= h('div', { class: 'rail-user' }, W.userMenuSlot(), W.todosButton?.() ?? null, railLayoutSwitch(), W.notificationBell?.({ navigate }) ?? null, railToggle('rail-hide', 'Hide the rail'));
    return railUser;
  }

  // The rail's two buttons for ⌘.: one at its foot hides it, and a strip down the page's left edge, there only while
  // it is hidden, shows it again.
  const RAIL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/></svg>';
  function railToggle(className, label) {
    const btn = h('button', { type: 'button', class: className, 'aria-label': label, 'data-keys': 'rail', 'data-hint': label, onclick: () => toggleRail() });
    btn.innerHTML = RAIL_ICON;
    return btn;
  }

  // Your session on a pull request's branch in its repo, as the shed finds one: a live one first, then a stopped one.
  // A session or row from before projects is on the default project.
  function sessionOnBranch(branch, project) {
    if (!branch) return null;
    const main = projectList().find((p) => p.default)?.name ?? null;
    const on = (x) => (x ?? main) === (project ?? main);
    const mineOn = data.sessions.filter((s) => W.isPrivate(s) && s.branch === branch && on(s.project));
    return mineOn.find(W.isLive) ?? mineOn.find(W.canResumePrivate) ?? null;
  }

  // The shed's third group: your open pull requests on every repo you may start on, and those waiting on your review.
  // Each opens your session on its branch, resumes a stopped one, or starts a new one. The rail's project filter
  // applies to them as to the sessions.
  function pullsZone(onProject) {
    const main = projectList().find((p) => p.default)?.name ?? null;
    const listed = onProject ? pulls.filter((p) => (p.project ?? main) === onProject) : pulls;
    if (!listed.length) return null;
    const open = !folded.pulls;
    const marked = projectsShown();
    // Two lines: the title and its checks' dot, then the repo and number, the checks and how long since it moved, with
    // what to do with it at the end, as a session card has its Resume.
    const checksOf = (p) => {
      const c = p.checks;
      if (!c) return { key: 'none', text: p.draft ? 'draft · no checks' : 'no checks' };
      if (c.fail) return { key: 'fail', text: `${c.fail} failing` };
      if (c.pending) return { key: 'pending', text: `${c.pass}/${c.total} checks` };
      return { key: 'pass', text: 'all green' };
    };
    const row = (p) => {
      const project = p.project ?? main;
      const found = sessionOnBranch(p.branch, project);
      const live = found && W.isLive(found);
      const checks = checksOf(p);
      const color = marked ? projectList().find((x) => x.name === project)?.color : null;
      // Always names its project: with none, New session opens on the person's own default project (Make my default),
      // which need not be the console's, and the number would be looked up on that repo instead.
      const startHref = `/?new=1&on=${encodeURIComponent(`PR #${p.number}`)}${project ? `&project=${encodeURIComponent(project)}` : ''}`;
      const action = live
        ? h('a', { class: 'btn btn-sm btn-open', href: `/s/${found.id}`, title: `${found.title} is on this branch: open it` },
          h('span', { class: 'dot app-dot', 'aria-hidden': 'true' }), 'Open')
        : found
          ? h('button', {
            type: 'button', class: 'btn btn-sm btn-open', title: `${found.title} is on this branch, stopped: resume it`,
            onclick: (e) => resumeFromRow(found, e.currentTarget.closest('.prow')),
          }, 'Resume')
          : h('a', {
            class: 'btn btn-sm btn-plain', href: startHref,
            title: p.why === 'review' ? 'Waiting on your review: start a session on it' : 'Yours: start a session on it',
          }, 'Start');
      const ref = marked ? `${project} #${p.number}` : `#${p.number}`;
      return h('div', { class: `prow${marked ? ` has-project${color ? ` proj-${color}` : ''}` : ''}`, title: marked ? `${project}: ${p.title}` : p.title },
        h('div', { class: 'prow-top' },
          h('span', { class: 'prow-title' }, p.title),
          h('span', { class: `prow-dot is-${checks.key}`, 'aria-hidden': 'true' })),
        h('div', { class: 'prow-sub' },
          h('span', { class: 'prow-text' },
            marked ? [h('span', { class: 'prow-repo' }, project), ` #${p.number}`] : h('span', { class: 'prow-num' }, `#${p.number}`),
            ' · ', h('span', { class: `prow-checks is-${checks.key}` }, checks.text), p.updatedAt && ` · ${W.ago(p.updatedAt)}`),
          action,
          h('a', {
            class: 'prow-gh', href: W.issueUrl(p.repo ?? data.repo, { kind: 'pr', number: p.number }), target: '_blank', rel: 'noopener',
            'aria-label': `${ref} on GitHub`, title: 'Open it on GitHub',
          }, '↗')));
    };
    // Yours, and everything else a person is asked to look at, so no row the header counts goes unshown.
    const group = (mine, label) => {
      const rows = listed.filter((p) => (p.why === 'yours') === mine);
      return rows.length ? [h('div', { class: 'prow-group' }, `${label} · ${rows.length}`), rows.map(row)] : null;
    };
    return h('section', { class: `zone is-pulls-zone${open ? '' : ' is-folded'}` },
      h('button', { type: 'button', class: 'zone-head', 'aria-expanded': String(open), onclick: () => toggleZone('pulls') },
        h('span', null, 'Pull requests'),
        h('span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
        h('span', { class: 'count' }, listed.length)),
      open && h('div', { class: 'zone-cards' }, group(true, 'Yours'), group(false, 'Review requested')));
  }

  // The phone's Shared status chips, on ?status= as the desktop's filter is, though All is theirs when none is named.
  function railStatus() {
    const asked = new URLSearchParams(window.location.search).get('status');
    return asked && (asked === 'all' || W.GROUPS.some((g) => g.key === asked)) ? asked : 'all';
  }
  function setRailStatus(next) {
    const url = new URL(window.location.href);
    url.searchParams.set('status', next);
    // URLSearchParams would write the commas of ?by= as %2C. The entry keeps its state: its tab and the ?tab it arrived with.
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search.replace(/%2C/g, ',')}`);
    render();
  }
  function statusChips(listed, status) {
    const chip = (key, label, n) => h('button', {
      type: 'button', class: 'rail-chip', 'aria-pressed': String(status === key), onclick: () => setRailStatus(key),
    }, label, n !== null && h('span', { class: 'n' }, n));
    return h('div', { class: 'rail-chips', role: 'group', 'aria-label': 'Status' },
      chip('all', 'All', listed.length),
      W.GROUPS.map((g) => {
        const n = listed.filter((s) => W.group(s) === g.key).length;
        return (n || status === g.key) && chip(g.key, g.title, n);
      }));
  }

  // On Mine, the setup card while anything is missing.
  function setupNotice() {
    return me && railMine() && !W.setupDone(me) ? W.setupCard(me, { compact: true }) : null;
  }

  // Mine is your private sessions and the shared ones you started or that are assigned to you (W.inMine); Everyone is
  // every shared session, with the ones nobody has first. A console one person uses has one list: all of them.
  // A person's orchestrator is on no list: Home's entry stands for it (railHome), and Home holds its conversation.
  function railListing() {
    const listed = data.sessions.filter(window.WoodshedHome.onRail);
    if (data.onePerson === true) return listed;
    if (railMine()) return listed.filter((s) => W.inMine(s, data.login));
    return listed.filter((s) => !W.isPrivate(s) && !myQuestion(s) && (picked.length === 0 || picked.some((l) => W.sameLogin(l, s.assignee))));
  }

  function railBody() {
    // An earlier review or QA run on a pull request is left out of the cards and every chip's count alike.
    const all = W.latestPullChecks(railListing());
    const onProject = railProject();
    const listed = onProject ? all.filter((s) => s.project === onProject) : all;
    const emptyText = all.length && onProject ? `No sessions on ${onProject} here.`
      : railMine() ? 'No sessions yet. Start one with New session.' : W.sharedEmptyText(picked);
    const empty = !listed.length && h('p', { class: 'rail-empty' }, emptyText);
    // On a phone the rail is the Shared page, so its status filter is chips above the list; a desktop has the
    // filter in the pane beside it and shows every group.
    const status = !railMine() && narrow.matches ? railStatus() : 'all';
    // Mine (W.mineZone): the sessions asking you something, live first; then the live ones at work; then the idle ones,
    // live and done with their turn first, then those the console paused at a limit, newest first; then the shared
    // ones whose pull request is in Slack, then the rest that stopped.
    // Everyone: what nobody has, then the shed's groups.
    // Reviews and QA the console ran on pull requests come last, in a zone of their own folded until opened.
    const checks = listed.filter(W.isPullCheck);
    const work = listed.filter((s) => !W.isPullCheck(s));
    const unassigned = railMine() ? [] : work.filter(W.isUnassigned);
    // On Mine, a session started as a piece of another's work sits under it while both are live (W.railGroups); one
    // that asks the person something (W.asksPerson) shows on Needs you too, so a folded group never hides it.
    const groups = railMine() ? W.railGroups(work) : null;
    const rest = railMine() ? groups.top : work.filter((s) => !W.isUnassigned(s));
    const inGroups = groups ? [...groups.parentOf.keys()].map((sid) => work.find((s) => s.id === sid)).filter(W.asksPerson) : [];
    const grouped = (s) => railCardAndGroup(s, groups);
    const needsCard = (s) => (groups?.parentOf.has(s.id) ? railCard(s, { inGroup: groups.parentOf.get(s.id) }) : grouped(s));
    const inZone = (key) => rest.filter((s) => W.mineZone(s) === key);
    const stoppedLast = (list) => [...list.filter(W.isLive),
      ...list.filter((s) => !W.isLive(s)).sort((a, b) => Date.parse(b.stoppedAt ?? b.createdAt) - Date.parse(a.stoppedAt ?? a.createdAt))];
    const zones = railMine()
      ? [zone('needs', 'Needs you', [...inGroups, ...stoppedLast(inZone('needs'))], needsCard),
        zone('running', 'Running', inZone('running'), grouped),
        zone('idle', 'Idle', stoppedLast(inZone('idle')), grouped),
        zone('finished', 'Finished', inZone('finished'), grouped),
        zone('stopped', 'Stopped', inZone('stopped'), grouped)]
      : [zone('unassigned', 'Unassigned', unassigned),
        ...W.GROUPS.filter((g) => status === 'all' || g.key === status).map((g) => zone(g.key, g.title, rest.filter((s) => W.group(s) === g.key)))];
    return [
      filterNote(),
      railHome(),
      !railMine() && statusChips(listed, status),
      h('div', { class: 'rail-list' },
        setupNotice(),
        empty,
        zones,
        // A status chip picked on the phone shows the reviews and QA of that status, as its count says.
        zone('checks', 'Reviews and QA', status === 'all' ? checks : checks.filter((s) => W.group(s) === status)),
        railMine() && pullsZone(onProject)),
    ].filter(Boolean);
  }

  function runningMine() {
    return data.sessions.filter((s) => s.owner === data.login && W.holdsTask(s)).length;
  }

  function waitingMine() {
    return data.sessions.filter((s) => s.owner === data.login && s.status === 'queued' && !W.waitsForProvider(s)).length;
  }

  // ⌘. hides the rail, as the shed's; this browser remembers it.
  const RAIL_KEY = 'woodshed-rail-hidden';
  let railHidden = false;
  try {
    railHidden = window.localStorage.getItem(RAIL_KEY) === '1';
  } catch {
    // A private window shows it.
  }
  function toggleRail() {
    railHidden = !railHidden;
    remember(RAIL_KEY, railHidden ? '1' : '0');
    render();
  }

  // What the palette lists and does: every session on the page, and each one's actions after Tab.
  function paletteSessions() {
    if (!data) return [];
    const listed = pinnedFirst(data.sessions);
    return listed.map((s) => ({
      id: s.id, title: s.title, branch: s.branch, live: W.isLive(s), href: sessionHref(s),
      meta: W.isPrivate(s) ? 'only you' : W.displayStatus(s).word,
    }));
  }

  function paletteActions(item) {
    const s = data.sessions.find((x) => x.id === item.id);
    if (!s) return [];
    const open = (tabName) => () => { navigate(`/s/${s.id}?tab=${tabName || 'chat'}`); };
    return [
      { group: 'Session', label: 'Open the chat', run: open('') },
      { group: 'Session', label: 'Open the agent\'s TUI', run: open('tui') },
      s.status === 'running' && s.hasShell && { group: 'Session', label: 'Open the terminal', run: open('terminal') },
      s.status === 'running' && s.hasShell && W.isPrivate(s) && !s.taintedAt && W.agentOf(s) === 'claude' && { group: 'Session', label: 'Sign in for Remote Control', run: () => claudeLogin(s) },
      canShareApp(s) && { group: 'App', label: 'Share the app…', run: () => W.shareApp(s, { onChange: render }) },
      (s.branch || (s.status === 'running' && s.kind !== 'ask')) && { group: 'Session', label: 'Open the review', run: open('review') },
      s.status === 'running' && s.kind !== 'ask' && { group: 'Session', label: 'Open the diff', run: s.id === currentSession?.id && !tiled() ? openDiff : open('diff') },
      { group: 'Session', label: 'Copy its session ID', run: () => copyId(s) },
      { group: 'Session', label: 'Rename it', run: () => rename(s) },
      groupChoices(s)?.parent && { group: 'Session', label: 'Move it out of its group', run: () => regroup(s, null) },
      groupChoices(s)?.under.length && { group: 'Session', label: 'Put it under another session…', run: () => pickGroup(s, groupChoices(s).under) },
      s.status === 'running' && W.canExtend(s, data) && { group: 'Session', label: 'Extend it by an hour', run: async () => { await W.extendSession(s); refresh(); } },
      W.ownsLimits(s, data) && { group: 'Session', label: 'Change when it pauses and stops…', run: () => editLimits(s) },
      { group: 'Session', label: isPinned(s) ? 'Unpin it' : 'Pin it', run: () => setPinned(s, !isPinned(s)) },
      s.prUrl && { group: 'Elsewhere', label: 'Open its pull request ↗', run: () => window.open(s.prUrl, '_blank', 'noopener') },
      moveToStoppedFrom(s) && { group: 'Session', label: 'Move it to Stopped', run: () => moveToStopped(s) },
      (s.status === 'running' || s.status === 'starting' || s.status === 'queued') && {
        group: 'Danger', label: 'Stop it', danger: true,
        run: async () => {
          if (!W.confirmStop(s)) return;
          try {
            await W.postJson(`/api/sessions/${s.id}/stop`, {});
          } catch (err) {
            W.shell.toast(`Not stopped: ${err.message}`);
          }
          refresh();
        },
      },
    ].filter(Boolean);
  }

  // For a menu another module draws a button for, such as Start app's pick of several apps (common.js).
  W.openMenu = openCardMenu;

  // The keys of the double tap's mode that move through the sessions (keys.cjs): J and K go down and up the rail as it is drawn, so a
  // folded zone is skipped as the eye skips it, and N goes to the next session after this one that needs you, in the same
  // order, then any of the rail's folded zones hide. Each cycles round at the end.
  // A session is where its own card is; a copy (one asking its person, in Needs you) counts only when its own card is
  // not drawn, as when its group is folded.
  function railOrder() {
    const cards = slots.railBody ? [...slots.railBody.querySelectorAll('.rcard[data-session]')] : [];
    const own = new Set(cards.filter((c) => !c.classList.contains('is-copy')).map((c) => c.dataset.session));
    const ids = [...new Set(cards.filter((c) => !c.classList.contains('is-copy') || !own.has(c.dataset.session)).map((c) => c.dataset.session))];
    return ids.map((sid) => data?.sessions.find((s) => s.id === sid)).filter(Boolean);
  }
  function after(list, step) {
    if (!list.length) return null;
    const at = list.findIndex((s) => s.id === id);
    if (at < 0) return step > 0 ? list[0] : list[list.length - 1];
    return list[(at + step + list.length) % list.length];
  }
  // As in Herdr, moving is a mode of its own: the session a key opened takes no focus (Chat's field, its terminal), so
  // the next J moves on rather than typing a j. A tab key, or a click anywhere, ends it.
  // A tile without the focus is no place for the keys either: its chat field and terminal take none as they load.
  W.movingByKey = () => movingByKey || (EMBED && !tileFocused);
  document.addEventListener('pointerdown', () => { movingByKey = false; }, true);
  function moveTo(s) {
    movingByKey = true;
    // The field or terminal the focus was in stays on the page for the next session: it must let go of it.
    document.activeElement?.blur?.();
    window.focus();
    keyMove = true;
    // On a phone, Everyone's status chip lives in the address (railStatus): the session opened keeps it, so the next key
    // moves within it still.
    const status = !railMine() && narrow.matches ? railStatus() : 'all';
    const href = sessionHref(s);
    const to = status === 'all' ? href : `${href}${href.includes('?') ? '&' : '?'}status=${encodeURIComponent(status)}`;
    try {
      navigate(to);
    } finally {
      keyMove = false;
    }
  }
  function moveSession(step) {
    const next = after(railOrder(), step);
    if (next && next.id !== id) moveTo(next);
  }
  // The sessions this rail lists (Mine or Everyone, on the project picked), so N never opens one the other rail has:
  // those drawn first, in their order, then the ones in folded zones.
  function nextNeedsYou() {
    const drawn = railOrder();
    const onProject = railProject();
    // As railBody draws it: on a phone, Everyone's status chip leaves out the other statuses (Unassigned stays).
    const status = !railMine() && narrow.matches ? railStatus() : 'all';
    const inStatus = (s) => status === 'all' || W.group(s) === status || (!railMine() && W.isUnassigned(s) && !W.isPullCheck(s));
    const listed = data ? railListing().filter((s) => (!onProject || s.project === onProject) && inStatus(s)) : [];
    const order = [...drawn, ...listed.filter((s) => !drawn.includes(s))];
    // The one shown stays in the list, so the next is the one after it, and it alone is "nothing else".
    const waiting = order.filter((s) => W.needsYou(s) || s.id === id);
    const next = after(waiting, 1);
    if (!next || next.id === id) W.shell.toast('Nothing else needs you');
    else moveTo(next);
  }
  // The pane bar's tabs, by their place on it: a click on the button, so a pair (Terminal, Review) opens the view of it
  // last open, as a click does. `onlyAsk` says whether there is such a tab without pressing it.
  function showTab(n, onlyAsk = false) {
    const button = id ? slots.head?.querySelectorAll('.ptabs .ptab')[n - 1] : null;
    if (onlyAsk || !button) return Boolean(button);
    if (button.disabled) {
      W.shell.toast(button.title || `${button.textContent} is not there now`, { ms: 4000 });
      return true;
    }
    movingByKey = false;
    button.click();
    focusTab();
    return true;
  }
  // Into the tab, as Herdr's terminal mode: the chat's field, or the terminal, takes the keys (never on a phone). A tab
  // key does it, and so does a tile given the focus by the page around it.
  function focusTab() {
    if (narrow.matches) return;
    requestAnimationFrame(() => {
      if (tab === 'chat') chat.focus();
      else if (tab === 'tui' || tab === 'terminal') shownTerminal()?.contentWindow?.term?.focus();
      else {
        // Review is a framed page: the frame takes the keys. Diff and App log are this page's panels: the panel does,
        // so the arrows and Page Down scroll it.
        const frame = tab === 'review' ? slots.review.querySelector('iframe') : null;
        // A stopped session's Review is drawn into the pane itself, with no frame: the pane takes the keys then.
        const panel = frame ? null : ({ diff: slots.diff, applog: slots.applog, review: slots.review })[tab];
        if (frame) frame.focus();
        else if (panel) {
          panel.tabIndex = -1;
          panel.focus({ preventScroll: true });
        }
      }
    });
  }

  // A tile has no rail, palette or moves of its own: its tab keys are its own, and the rest is the page around's
  // (shell.js sends the palette's and the sheets' keys there, and tileKey the tiles').
  W.shell.register(EMBED ? {
    showTab,
    tileKey: (keyId, e, onlyAsk = false) => {
      if (!onlyAsk) toPageAround({ what: 'key', id: keyId, dir: K.tileDir(e) });
      return true;
    },
  } : {
    sessions: paletteSessions, actions: paletteActions, toggleRail, railShown: () => !railHidden, moveSession, nextNeedsYou, showTab, tileKey,
    // The mode ended (Esc, another key, a toast): the session shown may take focus again.
    endMoving: () => { movingByKey = false; },
  });

  // What a phone's top bar puts in its ⋯ ahead of the card's: the app, the databases, and the key bar's switch.
  function paneActions(s) {
    if (s.status !== 'running') return [];
    // The session as the page has it now: a refresh since the menu opened drew a new one, which the pressed state must
    // be on for the bar to show it.
    const current = () => data.sessions.find((x) => x.id === s.id) ?? s;
    const app = (action) => (row) => W.runAppAction(current(), action, { control: row, onChange: render, onDone: refresh });
    const up = s.app === 'running' || s.app === 'api-down';
    const busy = s.app === 'starting' || s.app === 'stopping';
    const none = s.app === 'none';
    // Several apps: one Start item each, which also switches from the one running.
    const choices = data.appDomain && !busy && !none && W.appChoices(s) ? W.appChoiceItems(s, refresh, render).map((a) => ({ ...a, group: 'App', label: `Start ${a.label}` })) : [];
    const running = W.runningAppLabel(s);
    return [
      narrow.matches && startAgentItem(s),
      s.hasShell && W.isPrivate(s) && !s.taintedAt && W.agentOf(s) === 'claude' && {
        group: 'Claude', label: 'Sign in for Remote Control', note: 'Asks claude for /woodshed:remote-control: open the link it shows and paste the code in the chat', run: () => claudeLogin(s),
      },
      data.appDomain && up && {
        group: 'App', label: running ? `Open ${running} ↗` : 'Open app ↗', note: 'The app in this session, in a new tab', href: W.appUrl(s, data.appDomain),
      },
      data.appDomain && none && s.kind !== 'ask' && {
        group: 'App', label: 'Set up app', note: `Woodshed does not know how to start this repo's app yet: ${W.agentOf(s)} works it out, saves it and starts it`,
        run: () => W.setupAppDialog(s, refresh),
      },
      ...choices,
      data.appDomain && !up && !busy && !none && !choices.length && {
        group: 'App', label: s.app === 'failed' || s.app === 'frontend-down' ? 'Start app again' : 'Start app',
        note: 'Start the app in this session: one to three minutes', working: true, run: app('start'),
      },
      data.appDomain && (up || s.app === 'starting' || s.app === 'frontend-down') && { group: 'App', label: 'Stop app', note: 'Stop the app\'s backend and frontend', working: true, run: app('stop') },
      canShareApp(s) && {
        group: 'App', label: 'Share the app…', run: () => W.shareApp(s, { onChange: render }),
        note: W.appSharedWords(W.appShared(s, render)) ? `Shared with ${W.appSharedWords(W.appShared(s, render))}: change who can open the app` : 'Let members, or anyone with a link, open the app',
      },
      ...openActions(s),
      !PAGE_TABS.has(tab) && narrow.matches && {
        label: keyBarShown ? 'Hide the key bar' : 'Show the key bar', note: 'esc, the arrows, tab and ^C above the terminal', run: toggleKeyBar,
      },
    ].filter(Boolean);
  }

  // Only a running My Woodshed session's app is shared, by its owner, and never one that has seen production data. A
  // console that lends each app a port of its own has no app names to share (appPorts.mjs).
  function canShareApp(s) {
    return s.status === 'running' && Boolean(data.appDomain) && !data.appPorts && W.isPrivate(s) && !s.taintedAt;
  }

  // Share, beside the app's button: Shared once members or a live link open the app, saying who in its title.
  function shareButton(s) {
    if (!canShareApp(s)) return null;
    const who = W.appSharedWords(W.appShared(s, render));
    return h('button', {
      type: 'button', class: `pbtn pshare${who ? ' is-shared' : ''}`,
      title: who ? `Shared with ${who}. Change who can open the app` : 'Let the console\'s members, or anyone with a link, open the app. Only the app: the rest stays yours',
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        W.shareApp(s, { onChange: render });
      },
    }, who ? 'Shared' : 'Share');
  }

  // Remote Control needs a login of its own, which woodshed-login makes. claude's /woodshed:remote-control runs it in the
  // conversation; a session from an older image gets it typed at the Terminal tab. The answer says which tab to open.
  async function claudeLogin(s) {
    try {
      const res = await fetch(`/api/sessions/${s.id}/claude-login`, { method: 'POST', headers: { 'x-woodshed': '1' } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `sign in answered ${res.status}`);
      navigate(`/s/${s.id}?tab=${body.where === 'agent' ? 'tui' : 'terminal'}`);
    } catch (err) {
      window.alert(`Could not start the sign-in: ${err.message}`);
    }
  }

  // VS Code on the checkout, on the session's app name, never the console's (console/editorProxy.mjs).
  function editorUrl(s) {
    return `${W.appUrl(s, data.appDomain)}__woodshed/code/`;
  }

  // The session's databases and Redis, each in its viewer: a shared session's own, a private session's owner's. Only
  // the viewers the session runs (its `viewers`, the engines statusd names: the databases the console made it, or the
  // ones its environment gave it), and Redis only when the project uses it (statusd's `redis`). A session from an
  // image before statusd named them runs those of the databases the console makes (data.databases).
  function dataActions(s) {
    if (s.status !== 'running') return [];
    const whose = W.isPrivate(s) ? 'Your own' : 'This session\'s own';
    const href = (path) => `/${path}/${s.id}/`;
    const engines = s.viewers ?? data.databases ?? [];
    return [
      ...(data.viewers ?? []).filter((v) => engines.includes(v.engine)).map((v) => ({ group: 'Data', label: `${v.name} ↗`, note: `${whose} ${v.name} database, in ${v.program}`, href: href(v.route) })),
      s.redis !== false && { group: 'Data', label: 'Redis ↗', note: `${whose} Redis, in redis-commander`, href: href('redis') },
    ].filter(Boolean);
  }

  // What the bar used to spell out beside the name: the branch, who started it and how, how long, whose Claude, and
  // who can see it.
  function sessionDetails(s) {
    // The label of the session's own repo, which its settings may name differently from the default's.
    const label = (s.project && data.projects?.find((p) => p.name === s.project)?.label) || data.label;
    const trigger = s.trigger === 'label' ? `with the ${label} label` : s.trigger === 'comment' ? 'with a /woodshed comment'
      : s.trigger === 'my-woodshed' ? 'from My Woodshed' : s.trigger === 'slack' ? 'with a question in Slack'
        : s.trigger === 'qa' ? 'with the QA label, to test the pull request'
          : s.trigger === 'workflow' || s.trigger === 'workflow-issue' ? 'by a GitHub Actions run' : 'from the console';
    const own = window.WoodshedAgents.agent(W.agentOf(s));
    const claude = own.signIn?.optional ? `Your own ${own.product} sign-in, or the team\'s Gemini key without one` : own.signIn ? `Your own ${own.product} sign-in` : W.agentOf(s) === 'codex' ? 'Your Codex sign-in, or the team\'s OpenAI key without one' : W.isPrivate(s) ? 'Your own Claude plan' : s.plan ? `${W.personText(s.plan)}'s own Claude plan` : 'The team\'s Anthropic key';
    const row = (term, value) => value && [h('dt', null, term), h('dd', null, value)];
    return h('dl', { class: 'card-menu-dl' },
      row('Session ID', h('code', null, s.id)),
      row('Branch', s.branch),
      // One pull request is its chip; more are listed here, since the chips show only the newest.
      s.prs?.length > 1 && row('Pull requests', W.prLines(s)),
      row('Started by', `${W.personText(s.startedBy)}, ${trigger}`),
      row(W.isLive(s) ? 'Running for' : 'Ran for', s.startedAt && W.duration(s.startedAt, s.stoppedAt)),
      row('Runs on', claude),
      s.kind !== 'ask' && s.runsOn && row('Pauses', limitsLine(s)),
      !W.isPrivate(s) && s.kind !== 'ask' && row('Assigned to', assignedLine(s)),
      // A question opens to its asker alone here (sessions.mjs, canSee); its Slack thread is anyone's there.
      row('Visible to', W.isPrivate(s) ? 'Only you'
        : W.isQuestion(s) ? `${myQuestion(s) ? 'Only you' : 'Only the person who asked'} on the console; anyone in its Slack thread follows up there`
          : 'Everyone on the console'),
      W.isPrivate(s) && s.kind !== 'ask' && s.branch && !['pr', 'branch'].includes(inviteTargetOf(s).state)
        && row('Invite', 'Invite shows in the bar once GitHub has the branch: the session pushes when it commits and when it stops'),
      s.taintedAt && row('Production data', `Since ${W.ago(s.taintedAt)}: it reaches only the console, its databases and your organization's private repos, and all it kept is deleted when it is removed`),
      // Each a link: the session it came from, and those it started, which are the same person's own.
      ...W.startedLinks(s, data.sessions).map(([term, list]) => row(term, list.flatMap((x, i) => [
        i ? ', ' : null, x.id ? h('a', { href: sessionHref(x) }, x.title) : x.title,
      ]).filter(Boolean))),
      // What it sent the others of yours and what they sent it, newest first, held ones included as sent: each in full in
      // the receiving session's Chat once typed in, or, for a reply to an open wait, in that waiting command's output.
      s.messages?.length > 0 && row('Messages', h('ul', { class: 'msg-lines' }, W.messageLines(s, data.sessions).map((m) => h('li', null,
        h('span', { class: 'msg-dir' }, m.dir === 'out' ? (m.question ? 'Asked ' : 'To ') : (m.question ? 'Asked by ' : 'From ')),
        m.other.id ? h('a', { href: sessionHref(m.other) }, m.other.title) : m.other.title,
        h('span', { class: 'msg-at' }, ` · ${W.ago(m.at)}`),
        m.unconfirmed && h('span', { class: 'msg-at', title: 'The console did not hear back that it went in' }, ' · may not have arrived'),
        m.text && h('span', { class: 'msg-text' }, m.text))))));
  }

  // When it pauses and stops by itself, and whether those are its own, with the next one while it runs.
  function limitsLine(s) {
    const hours = (n) => `${n} ${n === 1 ? 'hour' : 'hours'}`;
    const own = s.limits && (s.limits.idleHours || s.limits.lifetimeHours) ? ' (this session\'s own)' : '';
    // While the agent works its idle clock keeps moving, so only a stop at its lifetime has a time to give then.
    const busy = s.state === 'working' || s.state === 'starting';
    // An Extend from before a resume counts for nothing, as the console has it (sessions.mjs pauseAt).
    const extended = s.extendedUntil && Date.parse(s.extendedAt) >= Date.parse(s.startedAt) && Date.parse(s.extendedUntil) >= Date.parse(s.pause?.at);
    const next = s.status === 'running' && s.pause && !(busy && s.pause.why === 'idle')
      ? `. Next: ${s.pause.why === 'lifetime' ? 'stops' : 'pauses'} at ${new Date(s.pause.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${extended ? ', extended' : ''}` : '';
    return `After ${hours(s.runsOn.idleHours)} waiting for input, and stops at ${hours(s.runsOn.lifetimeHours)}${own}${next}`;
  }

  // Who has a shared session and how they got it: by the label, a /woodshed comment, taking it, or a hand over.
  function assignedLine(s) {
    if (!s.assignee) return 'Nobody';
    const how = { label: 'by the label', comment: 'by a /woodshed comment', console: 'from the console', shared: 'who made it shared', 'take it': 'took it', 'hand over': `handed over by ${W.personText(s.assignedBy)}` }[s.assignedHow];
    return [W.personText(s.assignee), how, s.assignedAt && W.ago(s.assignedAt)].filter(Boolean).join(', ');
  }

  async function copyWords(text, said) {
    try {
      await navigator.clipboard.writeText(text);
      W.shell.toast(said);
    } catch (err) {
      W.shell.toast(`Not copied: ${err.message}`);
    }
  }

  function copyBranch(s) {
    return { label: 'Copy branch name', note: 'To check it out somewhere else', run: () => copyWords(s.branch, 'Branch name copied') };
  }

  // The id `woodshed session` and `woodshed-session` take, for another session or an outside agent to find this one by.
  const copyId = (s) => copyWords(s.id, `Session ID copied: ${s.id}`);
  function copyIdItem(s) {
    return { label: 'Copy session ID', note: 'To name it to another session, the command line or an agent of yours', run: () => copyId(s) };
  }

  // Invite an engineer: a link that opens New session on this session's PR, or on its branch once GitHub has it. Whether
  // GitHub has the branch is read from the review call, at most every 15 seconds while it has not.
  const inviteChecks = new Map();
  const INVITE_RECHECK_MS = 15_000;
  function inviteCheck(s) {
    const key = `${s.id}:${s.branch}`;
    const known = inviteChecks.get(key);
    if (known?.loading || known?.pushed || (known && Date.now() - known.at < INVITE_RECHECK_MS)) return known;
    const entry = { pushed: known?.pushed ?? null, at: Date.now(), loading: true };
    inviteChecks.set(key, entry);
    W.getJson(`/api/sessions/${s.id}/review`)
      .then((r) => ({ pushed: r.base !== s.branch }))
      .catch((err) => ({ pushed: /^GitHub has no /.test(err.message) ? false : null }))
      .then((result) => {
        const changed = result.pushed !== entry.pushed;
        inviteChecks.set(key, { ...result, at: Date.now(), loading: false });
        if (changed && currentSession?.id === s.id) slots.head?.replaceChildren(paneBar(s, viewOf(s)));
      });
    return entry;
  }

  function inviteTargetOf(s) {
    return W.invite.inviteTarget(s, W.isPrivate(s) && !s.prUrl && s.branch ? inviteCheck(s) : { pushed: null });
  }

  // What Invite links to, or null until there is something to link to: until then Details says why there is none.
  function inviteReady(s) {
    if (!W.isPrivate(s) || s.kind === 'ask' || !s.branch) return null;
    const target = inviteTargetOf(s);
    return target.state === 'pr' || target.state === 'branch' ? target : null;
  }

  async function copyInvite(s, target) {
    try {
      await navigator.clipboard.writeText(W.invite.inviteUrl(window.location.origin, target.on, document.querySelector('meta[name="woodshed-link-query"]')?.content || null, s.project || null));
      W.shell.toast(`Link copied: opens New session on ${target.on}`);
    } catch (err) {
      W.shell.toast(`Not copied: ${err.message}`);
    }
  }

  function inviteButton(s) {
    const target = inviteReady(s);
    return target && h('button', {
      type: 'button', class: 'pbtn pinvite',
      title: `Copies a link that opens New session on ${target.on}, as the engineer's own private session on their own Claude. Yours stays private: the link holds nothing of it`,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        copyInvite(s, target);
      },
    }, 'Invite');
  }

  // Invite as a menu item, for Details and ⋯ when the bar has no room for the button.
  function inviteItem(s) {
    const target = inviteReady(s);
    return target && { label: 'Invite', note: `Copy a link that opens New session on ${target.on}, as the engineer's own private session`, run: () => copyInvite(s, target) };
  }

  // Whether the bar shows an item now: the narrowing rules in style.css hide some.
  function barShows(selector) {
    const el = slots.head?.querySelector(selector);
    return Boolean(el && el.offsetParent !== null);
  }

  // A bar button that opens the page's one menu under its own key.
  // Who sees the session, on the bar beside its status, apart from Share (the app's) and Invite (a link to start one's own):
  // on its owner's private session **Private ▾**, whose menu offers Make shared (one way, so a menu and its confirm, never a
  // switch); on a shared one who has it, whose menu is Assign. A question, a review or a QA run has none.
  function visibilityButton(s) {
    if (s.kind === 'ask' || W.isPullCheck(s)) return null;
    if (W.isPrivate(s)) {
      if (!W.sameLogin(s.owner, data.login)) return null;
      return barMenuButton(s, {
        key: 'visible', label: 'Private ▾', className: 'pvisible',
        title: s.sharedAs ? 'Only you see this session: it was made shared, and goes on in the shared session'
          : 'Only you see this session. Make it shared from here: one way, after a confirm',
        open: () => ({ body: visibilityBody(s), items: visibilityItems(s) }),
      });
    }
    return barMenuButton(s, {
      key: 'visible', label: `${s.assignee ? W.personText(s.assignee) : 'Unassigned'} ▾`, className: 'pvisible',
      title: `Everyone on the console sees this session. ${s.assignee ? `${W.personText(s.assignee)} has it` : 'Nobody has it'}${data.assignable ? ': assign it from here' : ''}`,
      open: () => ({ body: visibilityBody(s), items: visibilityItems(s) }),
    });
  }

  function visibilityBody(s) {
    const row = (term, value) => value && [h('dt', null, term), h('dd', null, value)];
    const sharedAs = s.sharedAs && data.sessions.find((x) => x.id === s.sharedAs);
    return h('dl', { class: 'card-menu-dl' },
      row('Visible to', W.isPrivate(s) ? 'Only you' : 'Everyone on the console'),
      !W.isPrivate(s) && row('Assigned to', assignedLine(s)),
      sharedAs && row('Made shared as', h('a', { href: sessionHref(sharedAs) }, sharedAs.title)),
      W.isPrivate(s) && !s.sharedAs && !W.canMakeShared(s, data.login) && row('Make shared', makeSharedOff(s)));
  }

  function visibilityItems(s) {
    if (!W.isPrivate(s)) return assignActions(s);
    return [W.canMakeShared(s, data.login) && {
      label: 'Make shared…', note: `Its work and conversation go on in a shared session everyone sees${data.assignable ? ', assigned to you' : ''}. One way`, run: () => makeShared(s),
    }].filter(Boolean);
  }

  // Why a private session of its owner's cannot be made shared now, as the console would refuse it (fleet.makeShared).
  function makeSharedOff(s) {
    if (s.taintedAt) return 'Not offered: it has seen production data, and nothing it holds goes to a shared session';
    if (s.orchestrator) return 'Not offered: your orchestrator stays yours';
    if (W.agentOf(s) !== 'claude') return `Not offered yet for ${W.agentTitle(s)} sessions: only Claude Code's conversation can move`;
    if (!s.branch) return 'Offered once it has a branch';
    if (!s.claudeSession) return 'Offered once it has a conversation';
    if (s.status === 'stopped' || s.status === 'failed') return 'Its last stop did not say which conversation it saved: Resume it, then make it shared from there';
    return 'Offered once it runs or has stopped';
  }

  function barMenuButton(s, { key, label, title, open, className = '' }) {
    const menuKey = `${s.id}:${key}`;
    return h('button', {
      type: 'button', class: `pbtn${className ? ` ${className}` : ''}`, 'aria-haspopup': 'menu', 'aria-expanded': String(cardMenu.key === menuKey), 'data-menu-for': menuKey, title,
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); openCardMenu(e.currentTarget, s, open()); },
    }, label);
  }

  // One quiet meter for the owner's plan and the container's CPU and memory: the plan's fullest window and the CPU while
  // all is well, amber or red once one runs high. Both details open under it.
  function meterButton(s, plan) {
    const usage = W.usageOf(s);
    if (!plan && !usage) return null;
    const out = plan?.windows.find((w) => w.level === 'out');
    const used = plan?.windows.filter((w) => w.usedPercent !== null) ?? [];
    const fullest = used.reduce((a, w) => (!a || w.usedPercent > a.usedPercent ? w : a), null);
    // Out at 100%, hot (red) from 90%, warn (amber) from 70%, as the plan's own detail colors its windows.
    const planLevel = !plan ? '' : out ? 'out' : plan.windows.some((w) => w.level === 'hot') ? 'hot' : plan.windows.some((w) => w.level === 'warn') ? 'warn' : '';
    const planText = !plan ? null : out ? 'Plan out' : fullest ? `Plan ${Math.round(fullest.usedPercent)}%` : 'Plan —';
    const level = planLevel === 'out' || planLevel === 'hot' || usage?.level === 'hot' ? 'hot' : planLevel || usage?.level || '';
    const tip = [
      plan && `Your ${window.WoodshedAgents.agent(plan.agent).name} plan: ${used.map((w) => `${w.short} ${Math.round(w.usedPercent)}%`).join(', ') || 'not reported yet'}${out?.resetsAt ? ', out until its reset' : ''}${plan.stale && plan.asOf ? `, read ${W.ago(plan.asOf)}` : ''}`,
      usage?.tip,
      'Click for each window, the machine\'s limits and when they reset',
    ].filter(Boolean).join('\n');
    return barMenuButton(s, {
      key: 'meter', className: `pmeter${level ? ` is-${level}` : ''}`, title: tip,
      label: [
        planText && h('span', { class: `pm-part${planLevel ? ` is-${planLevel === 'warn' ? 'warn' : 'hot'}` : ''}` }, planText),
        planText && usage && h('span', { class: 'pm-sep', 'aria-hidden': 'true' }, '·'),
        usage && h('span', { class: `pm-part${usage.level ? ` is-${usage.level}` : ''}` }, usage.short),
      ],
      open: () => ({ body: meterBody(s), items: [] }),
    });
  }

  // What the meter opens: the plan's windows and the machine's limits. It is drawn again on each refresh while it is
  // open, as the machine's dialog is, so readings taken while someone watches it stay current.
  let meterOpen = null;
  const hasMeter = (s) => s.status === 'running' && Boolean(W.usageOf(s) || W.planUsageOf(s, data.sessions));
  function meterBody(s) {
    const el = h('div', { class: 'pmeter-body' });
    const draw = (now) => {
      // Not while the keyboard is on its link: drawing it again would drop the focus. The next refresh catches up.
      if (el.contains(document.activeElement)) return;
      const plan = W.planUsageOf(now, data.sessions);
      el.replaceChildren(...[
        plan && W.planUsageDetails(plan),
        W.usageOf(now) && h('div', { class: 'pmeter-machine' }, h('div', { class: 'card-menu-group' }, 'The session\'s machine'), ...W.machineDetails(now)),
      ].filter(Boolean));
    };
    draw(s);
    meterOpen = { id: s.id, el, draw };
    return el;
  }

  // Its plain diff, in the pane, and its editor and its databases' viewers, each in a new tab, under one button.
  function openActions(s) {
    return [
      canDiff(s) && (showsBeside(s)
        ? { group: 'Code', label: 'Hide diff', note: 'Close the panel beside the conversation', run: hideDiff }
        : { group: 'Code', label: 'Diff', note: 'Its checkout against the default branch as it is now, as plain git diff', run: openDiff }),
      data.appDomain && s.editor && !s.taintedAt && { group: 'Code', label: 'Editor ↗', note: 'Its checkout in VS Code, in a new tab', href: editorUrl(s) },
      ...dataActions(s),
    ].filter(Boolean);
  }

  // A phone's bar has no app button (its app is in the ⋯ sheet), so an app starting or stopping says so on the state line,
  // as the desktop's Starting… button does: from the tap, before the console answers.
  function phoneAppState(s) {
    if (s.status !== 'running' || !data.appDomain || (s.app !== 'starting' && s.app !== 'stopping')) return null;
    return h('span', { class: 'papp', title: s.app === 'starting' ? 'Usually one to three minutes' : null },
      h('span', { class: 'spin', 'aria-hidden': 'true' }), s.app === 'starting' ? 'app starting' : 'app stopping');
  }

  // After the shed's pane bar: the tabs, the name and how it is doing, what it is on, then the session's buttons. The
  // rest is under Details, and the app's button shows only when the rail card holding it does not.
  // The tab that shows: a session that is not running shows its start or its end where the terminal goes, and the
  // chat comes back once it runs.
  function viewOf(s) {
    return tab === 'chat' && s.status !== 'running' && !showsSavedChat(s) ? 'tui' : tab;
  }

  function paneBar(s, view) {
    const typing = s.status === 'running' && !PAGE_TABS.has(view);
    // A question from Slack reads the default branch: it has no branch, app or databases of its own.
    const tools = s.status === 'running' && s.kind !== 'ask';
    const plan = s.status === 'running' ? W.planUsageOf(s, data.sessions) : null;
    // Why each tab is off, or null when it is on.
    const off = {
      chat: null,
      tui: null,
      terminal: s.status !== 'running' ? 'The shell is there while the session runs'
        : s.hasShell ? null : 'This session started from an image without the Terminal tab: a new session has it',
      applog: tools ? null : s.kind === 'ask' ? 'A question from Slack runs no app' : 'The app\'s logs are there while the session runs',
      review: s.branch || tools ? null : s.kind === 'ask' ? 'A question from Slack changes no code' : 'This session has no branch yet, so there is nothing to review',
    };
    const hints = {
      tui: 'The agent\'s own screen, live: type to it as in its terminal',
      terminal: 'A shell in the session, and its app\'s logs',
      review: 'Its changes, with the agent\'s notes, and what it pushed once it stops',
    };
    // A tab of a group opens the view of it last open, or the other one when that is off.
    const tabButton = (key, label) => {
      const members = TAB_GROUPS[key] ?? [key];
      const on = members.filter((k) => !off[k]);
      const go = on.includes(lastInGroup[key]) ? lastInGroup[key] : on[0];
      return h('button', {
        type: 'button', class: 'ptab', role: 'tab',
        'aria-selected': String(groupOf(view) === key),
        disabled: !go,
        title: (!go ? off[members[0]] : hints[key]) || null,
        onclick: () => setTab(go),
      }, label);
    };
    const group = TAB_GROUPS[groupOf(view)];
    // However the view was reached (a click, a link's ?tab, the tab remembered for the session), its tab reopens it.
    if (group) lastInGroup[groupOf(view)] = view;
    if (meterOpen?.id === s.id && meterOpen.el.isConnected) meterOpen.draw(s);
    const subTabs = group && h('div', { class: 'psubtabs', role: 'tablist', 'aria-label': 'Terminal' },
      group.map((key) => h('button', {
        type: 'button', class: 'psubtab', role: 'tab', 'aria-selected': String(view === key),
        disabled: Boolean(off[key]), title: off[key] || null, onclick: () => setTab(key),
      }, SUB_TAB_LABELS[key])));
    return h('div', { class: 'pane-bar' },
      h('a', { class: 'pback', href: railMine() ? '/' : `/all${W.byQuery(picked)}`, 'aria-label': 'Back to sessions' }, '‹'),
      // A phone's two rows: the name over one line of its state, its PR and its usage, with ⋯ for the rest.
      h('div', { class: 'pphone' },
        h('b', { class: 'pphone-title', title: s.title }, s.title),
        h('span', { class: 'pphone-meta' }, W.statusBadge(s), s.taintedAt && W.productionTag(s), W.pausesIn(s, data) && h('span', { class: 'ptimer' }, W.pausesIn(s, data)), phoneAppState(s), W.hasPrs(s) && W.prChips(s, { asLink: true, max: 1 }), W.usageBadge(s))),
      h('button', {
        type: 'button', class: 'pmore', 'aria-haspopup': 'menu', 'aria-expanded': String(cardMenu.key === `${s.id}:phone`), 'data-menu-for': `${s.id}:phone`,
        'aria-label': `Actions for ${s.title}`, title: 'Actions',
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          openCardMenu(e.currentTarget, s, { body: [h('div', { class: 'card-menu-group' }, 'Details'), sessionDetails(s), hasMeter(s) && meterBody(s)], extra: [inviteItem(s), ...paneActions(s)].filter(Boolean) });
        },
      }, '⋯'),
      typing && h('button', {
        type: 'button', class: 'pkeys', title: 'Show or hide the key bar', 'aria-pressed': String(keyBarShown), onclick: toggleKeyBar,
      }, '⌨'),
      h('div', { class: 'ptabs', role: 'tablist', 'aria-label': 'View' },
        (s.status === 'running' || showsSavedChat(s)) && tabButton('chat', 'Chat'),
        tabButton('tui', 'TUI'),
        tabButton('terminal', 'Terminal'),
        tabButton('review', 'Review')),
      subTabs,
      (view === 'chat' || view === 'tui') && agentSwitch(s),
      h('button', { type: 'button', class: 'ptitle', title: `${s.title}\nClick to rename it`, 'aria-label': `Rename ${s.title}`, onclick: () => rename(s) },
        h('span', { class: 'ptitle-text' }, s.title), h('span', { class: 'prename', 'aria-hidden': 'true' }, '✎')),
      W.statusBadge(s),
      s.taintedAt && W.productionTag(s, { long: true }),
      visibilityButton(s),
      s.number && h('a', { class: 'pref', href: W.issueUrl(s.repo ?? data.repo, s), target: '_blank', rel: 'noopener', title: s.kind === 'pr' ? 'Open the pull request' : 'Open the issue' }, W.ref(s)),
      W.hasPrs(s) && s.kind !== 'pr' && W.prChips(s, { asLink: true }),
      barMenuButton(s, {
        key: 'details', label: 'Details ▾', className: 'pdetails', title: 'Its ID and branch, who started it, how long it has run, whose Claude it runs on and who can see it',
        // What the narrowing rules took off the bar comes here: the meter's readings and Invite.
        open: () => ({
          body: [sessionDetails(s), hasMeter(s) && !barShows('.pmeter') && meterBody(s)],
          items: [copyIdItem(s), s.branch && copyBranch(s), !barShows('.pinvite') && inviteItem(s)].filter(Boolean),
        }),
      }),
      h('div', { class: 'pright' },
        inviteButton(s),
        s.status === 'running' && meterButton(s, plan),
        tools && openActions(s).length > 0 && barMenuButton(s, {
          key: 'open', label: 'Open ▾', className: 'popen', title: 'Its plain diff here, or its checkout in VS Code and its databases and Redis in a viewer, each in a new tab', open: () => ({ items: openActions(s) }),
        }),
        s.status === 'running' && W.canExtend(s, data) && extendButton(s, { bar: true }),
        shareButton(s),
        s.kind !== 'ask' && W.appButton(s, { appDomain: data.appDomain, onDone: refresh, onChange: render, small: true }),
        (s.status === 'queued' || s.status === 'starting' || s.status === 'running') && stopBarButton(s),
        W.isResumable(s) && W.resumeSharedButton(s, { small: true, onDone: refresh })));
  }

  function stopBarButton(s) {
    const button = W.stopButton(s, refresh, { label: 'Stop' });
    button.title = 'Stop the session: it commits and pushes its work first, and Resume picks it up again';
    return button;
  }

  // The phone's key bar, after the shed's: what an on-screen keyboard lacks and claude's TUI needs. Keys go to the
  // terminal frame's xterm as input, which reaches the session without focusing the terminal, so the phone's
  // keyboard stays down. The shed sends them through tmux instead; here the frame is same-origin, so it needs no
  // route. Phone only: the CSS hides the bar and its switch on a wider screen.
  const KEYS = [
    ['esc', '\x1b'], ['↑', null, 'A'], ['↓', null, 'B'],
    ['tab', '\t'], ['⇧tab', '\x1b[Z'], ['⏎', '\r'], ['^C', '\x03'],
  ];
  const TERM_SCALE_KEY = 'woodshed-term-scale';
  const KEY_BAR_KEY = 'woodshed-key-bar';
  const TERM_SCALE_MIN = 0.5;
  const TERM_SCALE_MAX = 1;
  let termScale = 0.7;
  let keyBarShown = true;
  try {
    const saved = parseFloat(window.localStorage.getItem(TERM_SCALE_KEY));
    if (saved >= TERM_SCALE_MIN && saved <= TERM_SCALE_MAX) termScale = saved;
    keyBarShown = window.localStorage.getItem(KEY_BAR_KEY) !== 'off';
  } catch {
    // A private window keeps the defaults.
  }

  function remember(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // As above.
    }
  }

  // The terminal frame the pane shows now, if any.
  function shownTerminal() {
    return (tab === 'terminal' ? shellPool : agentPool).frameOf(currentSession);
  }

  // ⌘F with focus on the page around the terminal (its pane bar, say) finds in the terminal, as it does inside it
  // (terminal.js). Off the TUI and Terminal tabs it is the browser's own find.
  document.addEventListener('keydown', (e) => {
    if (!W.terminal.isFindKey(e) || PAGE_TABS.has(tab)) return;
    const frame = shownTerminal();
    if (!frame || frame.hidden) return;
    e.preventDefault();
    W.terminal.openFind(frame);
  });

  function sendKey(seq, arrow) {
    const frame = shownTerminal();
    const term = frame?.contentWindow?.term;
    if (!term) return;
    // An arrow is ESC O A once the program has asked for application cursor keys, as claude's TUI does.
    const data = arrow ? `\x1b${term.modes?.applicationCursorKeysMode ? 'O' : '['}${arrow}` : seq;
    term.input(data, true);
  }

  function zoom(delta) {
    termScale = Math.min(TERM_SCALE_MAX, Math.max(TERM_SCALE_MIN, Math.round((termScale + delta) * 10) / 10));
    remember(TERM_SCALE_KEY, String(termScale));
    applyTermScale();
    renderKeyBar(currentSession);
  }

  function applyTermScale() {
    slots.body.style.setProperty('--term-scale', String(termScale));
    slots.plain.style.setProperty('--term-scale', String(termScale));
  }

  function toggleKeyBar() {
    keyBarShown = !keyBarShown;
    remember(KEY_BAR_KEY, keyBarShown ? 'on' : 'off');
    render();
  }

  function renderKeyBar(s) {
    const show = Boolean(s) && s.status === 'running' && !PAGE_TABS.has(tab) && keyBarShown;
    slots.keys.hidden = !show;
    if (!show) return slots.keys.replaceChildren();
    const key = (label, onclick, title, disabled) => h('button', { type: 'button', title, disabled, onclick }, label);
    slots.keys.replaceChildren(
      ...KEYS.map(([label, seq, arrow]) => key(label, () => sendKey(seq, arrow))),
      key('find', () => W.terminal.openFind(shownTerminal()), 'Find in the terminal'),
      key('A−', () => zoom(-0.1), 'Smaller type, more columns', termScale <= TERM_SCALE_MIN),
      key('A+', () => zoom(0.1), 'Larger type, fewer columns', termScale >= TERM_SCALE_MAX));
  }

  // The shell's keys, and the shed's terminal (terminal.js): copy out, links, pictures, files and swipe.
  function bindTerminal(frame, sessionId, pane) {
    W.shell.bindFrame(frame);
    W.terminal.bind(frame, { session: sessionId, pane });
  }

  // The terminals kept loaded, by session and start, so a Resume (same id, new container) gets a fresh one. One pool
  // for the TUI tab and one for the Terminal tab's shell: a session's first open pays the load, every later one is
  // free. A frame is only ever mounted visible,
  // never hidden to warm it: with no box to measure, xterm makes ttyd attach tmux at 80x24 and tmux shrinks the
  // window for every other client of the session.
  // A tile keeps its own terminals, and four of them hold four times as many: a tile keeps the one it shows and one more.
  const MAX_TERMINALS = EMBED ? 2 : 8;
  // The console's own terminal page (terminalPage.js), named by hash so the browser keeps it, and a frame loads only its
  // websocket. Unversioned for a page made without the meta, which the browser then asks for again each time.
  const TERMINAL_PAGE = document.querySelector('meta[name="woodshed-terminal-page"]')?.content || '/static/term.html';
  // `arg` names an agent beside the session's own (agent-2 …), which ttyd hands to woodshed-attach from its websocket's
  // query: the page carries it in its fragment and puts it there.
  function terminalSrc(path, id, arg = null) {
    const query = arg ? `?${new URLSearchParams({ arg })}` : '';
    return `${TERMINAL_PAGE}#${path}/${id}${query}`;
  }

  /**
   * @param {{pane: 'agent'|'terminal', root: () => HTMLElement, path: string, label: string, keyOf: (s: object) => string|null}} args
   *   `path` is the ttyd route (`term` or `shell`); `keyOf` is null for a session with nothing to show in this pane
   */
  function createTerminalPool({ pane, root, path, label, keyOf, agentOf = () => null }) {
    const cache = W.createTerminalCache({ max: MAX_TERMINALS });
    const frames = new Map();
    let shown = null;

    function drop(keys) {
      for (const key of keys) {
        frames.get(key)?.remove();
        frames.delete(key);
        if (shown === key) shown = null;
      }
    }

    function mount(s, key) {
      // An agent beside the session's own: ttyd hands `arg` to woodshed-attach, which attaches to its tmux session.
      const agent = agentOf(s);
      const src = terminalSrc(path, s.id, agent?.id);
      const frame = h('iframe', { class: 'term', src, title: `${label} for ${s.title}${agent ? `: ${agentLabel(agent.agent, agent.model)}` : ''}`, onload: (e) => bindTerminal(e.target, s.id, agent ? agent.id : pane) });
      frames.set(key, frame);
      root().append(frame);
    }

    // A frame parked before ttyd sized itself stays at 80x24, and showing it fires no resize, so one is sent once the
    // pane has laid out. Focus goes to it as in the shed, but not on a phone, where focus raises the keyboard.
    function refit(s, focus) {
      const frame = frames.get(keyOf(s));
      if (!frame) return;
      requestAnimationFrame(() => {
        frame.contentWindow?.dispatchEvent(new Event('resize'));
        if (focus && !narrow.matches && !W.movingByKey?.()) frame.contentWindow?.term?.focus();
      });
    }

    return {
      frameOf: (s) => frames.get(keyOf(s)),
      refit,
      // Does nothing while the same terminal is already the one shown, so a refresh does not refit or refocus it.
      show(s) {
        const key = keyOf(s);
        if (shown === key) return;
        const wasKept = frames.has(key);
        drop(cache.touch(key));
        if (!frames.has(key)) mount(s, key);
        for (const [k, frame] of frames) frame.hidden = k !== key;
        shown = key;
        if (wasKept) refit(s, true);
      },
      hide() {
        for (const frame of frames.values()) frame.hidden = true;
        shown = null;
      },
      retain(sessions) {
        drop(cache.retain(new Set(sessions.map(keyOf).filter(Boolean))));
      },
    };
  }

  function termKey(s) {
    return s?.status === 'running' ? `${s.id}:${s.startedAt}` : null;
  }

  function shellKey(s) {
    return s?.hasShell ? termKey(s) : null;
  }

  // The TUI tab's frames, one for each agent of a session that was shown: the session's own, or one beside it.
  // `pickedAgent` names a frame's agent where the pick does not (retain's list of every agent's frame): null the own.
  const frameAgent = (s) => (s?.pickedAgent !== undefined ? s.pickedAgent : shownAgent(s));
  function agentTermKey(s) {
    const key = termKey(s);
    const agent = frameAgent(s);
    // Its start too: a new agent in a stopped one's place gets a frame of its own.
    return key && `${key}:${agent ? `${agent.id}:${agent.startedAt ?? ''}` : 'own'}`;
  }
  const agentPool = createTerminalPool({ pane: 'agent', root: () => slots.body, path: 'term', label: 'Terminal', keyOf: agentTermKey, agentOf: frameAgent });
  const shellPool = createTerminalPool({ pane: 'terminal', root: () => slots.plain, path: 'shell', label: 'Shell', keyOf: shellKey });

  function showBody(s, tabPage) {
    if (termKey(s)) agentPool.show(s);
    else agentPool.hide();
    slots.view.replaceChildren(termKey(s) ? '' : s ? terminalBody(s) : tabPage ? '' : h('p', { class: 'empty' },
      loadError ? `Could not load sessions: ${loadError}` : routePending ? 'Loading…' : 'No session you can open with that id.'));
  }

  // A private session at its owner's limit: it has no task yet, and starts by itself when one of theirs stops.
  function lineBody(s) {
    const place = W.linePlace(s, data.sessions);
    return h('div', { class: 'ended' },
      h('h2', null, 'Waiting for a free slot'),
      h('p', null, `${W.lineText(place).replace(/^./, (c) => c.toUpperCase())}. ${data.maxPrivate == null
        // No limit any more: it starts on the console's next check, and nothing of the person's need stop first.
        ? 'It starts by itself in a moment.'
        : `You have ${runningMine()} of ${data.maxPrivate} sessions running. This one starts by itself when one of them stops or is paused.`}`),
      h('div', { class: 'row' }, W.stopButton(s, refresh, { label: 'Take it out of the line' })),
      data.maxPrivate != null && W.isAdmin() && h('p', { class: 'hint' }, 'Need more at once? ', h('a', { href: '/console-settings' }, 'Raise the limit in Settings'), '.'));
  }

  // A stopped private session's Resume and Remove, with what its kept machine adds: a failed one's note goes above
  // the buttons, where it is read with the failure, and a stopped one's quiet row below them (keptMachineRow).
  function privateActions(s) {
    // Made shared: it goes on as the shared session, which is where its owner goes from here.
    if (s.sharedAs) {
      const to = data.sessions.find((x) => x.id === s.sharedAs);
      return [
        h('p', null, 'Its work is pushed to its branch, and its conversation goes on in a shared session everyone sees, so this one is not resumed.'),
        h('div', { class: 'row' }, to && h('a', { class: 'btn btn-primary', href: sessionHref(to) }, 'Open the shared session'), removeButton(s)),
      ];
    }
    if (!W.canResumePrivate(s)) return h('div', { class: 'row' }, removeButton(s));
    const resume = resumeButton(s, false);
    const row = h('div', { class: 'row' }, resume, removeButton(s));
    const kept = keptMachineRow(s, row, resume);
    return s.status === 'failed' ? [kept, row] : [row, kept];
  }

  function terminalBody(s) {
    if (s.status === 'starting' && s.startedAt) return startingBody(s);
    if (W.linePlace(s, data.sessions)) return lineBody(s);
    if (W.waitsForProvider(s)) return waitingBody(s);
    const waiting = {
      queued: ['Waiting for a free slot', data.maxRunning == null ? 'This session starts as soon as there is room.' : `All ${data.maxRunning} slots are in use. This session starts as soon as one frees up.`],
      stopping: ['Stopping', 'Committing and pushing work in progress, then removing the container.'],
    }[s.status];
    if (waiting) return h('div', { class: 'ended' }, h('h2', null, waiting[0]), h('p', null, waiting[1]), waiting[2] && h('p', { class: 'hint' }, `Why: ${waiting[2]}`));
    if (W.isResumable(s)) return keptBody(s);
    const paused = W.isPaused(s);
    const facts = [
      ['Status', s.status === 'failed' ? `Failed: ${s.error || 'unknown error'}`
        : `${paused ? 'Paused' : 'Stopped'} ${W.ago(s.stoppedAt)}: ${s.stopReason || 'no reason recorded'}`],
      ['Branch', s.branch || 'none'],
      ['Head', s.head || 'unknown'],
      prFact(s, 'none'),
      ['Ran', W.duration(s.startedAt, s.stoppedAt) || 'never started'],
      s.status === 'failed' && s.startSteps && ['Stopped at', W.startProgress(s).current?.label ?? `after ${W.agentOf(s)} opened`],
      ['Last message', s.lastMessage ? `${s.lastMessage.role}: ${s.lastMessage.text}` : 'none'],
    ].filter(Boolean);
    return h('div', { class: 'ended' },
      h('h2', null, stoppedHeading(s, paused)),
      W.isPrivate(s) && s.sharedAs ? privateActions(s)
        : W.isPrivate(s)
        // Killed for memory, it never ran its stop: the notice over the page says what that leaves.
        ? [s.memory?.kind === 'container' ? h('p', null, `Resume starts ${W.agentOf(s)} again on the same branch, from what it last pushed.`) : h('p', null, W.agentOf(s) !== 'claude'
          ? `Work in progress is committed and pushed to the branch before a stop. Resume starts ${W.agentOf(s)} again on the same branch, in a new conversation: ${W.agentTitle(s)} keeps none between runs.`
          : 'Work in progress is committed and pushed to the branch before a stop, and your Claude home saved. Resume starts it again on the same branch, with claude\'s conversation.'),
          privateActions(s)]
        : s.kind === 'ask' ? h('p', null, 'Its conversation is deleted. Mention the bot in a Slack thread to ask again.')
          : s.trigger === 'qa' ? h('p', null, s.qa?.conclusion
            ? `A QA session pushes nothing: its report is the QA comment and check on ${W.ref(s)}. Add the QA label to the pull request again to run QA again.`
            : `This QA session stopped before it sent a report, so ${W.ref(s)} has no QA result from it. Add the QA label to the pull request again to run QA again.`)
            : s.trigger === 'workflow' ? h('p', null, s.workflow?.reported
              ? `A workflow's run pushes nothing: its report went back to the workflow that asked for it (${s.workflow.conclusion === 'success' ? 'passed' : s.workflow.conclusion === 'failure' ? 'failed' : 'no result'}).`
              : 'This run stopped before it sent a report, so the workflow that asked for it gets no result. Run the workflow again for a new one.')
            : h('p', null, 'Work in progress is committed and pushed to the branch before a stop. Comment ', h('code', null, '/woodshed …'), ` on ${W.ref(s)} to start a new session on the same branch.`),
      h('dl', null, facts.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
      // Only an admin and whoever started the run read it; the console answers anyone else 403, so the fold is not drawn for them.
      ((W.isAdmin() || W.sameLogin(s.startedBy, data.login) || W.sameLogin(s.owner, data.login))
        && ((s.trigger === 'qa' && s.qa?.hasLog && qaRunLog(s, 'qa')) || (s.trigger === 'review' && s.review?.hasLog && qaRunLog(s, 'review')))));
  }

  // A QA or review run's log, read when it is opened: how each claude pass ended and what the run did, for a run with no verdict.
  function qaRunLog(s, kind) {
    const body = h('pre', { class: 'run-log' }, 'Loading…');
    let loaded = false;
    const load = async () => {
      if (loaded) return;
      loaded = true;
      try {
        const res = await fetch(`/api/sessions/${s.id}/${kind}-log`, { cache: 'no-store' });
        if (!res.ok) loaded = false;
        body.textContent = res.ok ? await res.text() : `The run log was not read (${res.status}).`;
      } catch {
        loaded = false;
        body.textContent = 'The run log was not read: the console did not answer.';
      }
    };
    return h('details', { class: 'run-log-box', ontoggle: (e) => e.target.open && load() },
      h('summary', null, 'Run log'), body);
  }

  // A pause says which limit it hit, from the console's reason: `idle for 1 h` or `ran for 8 h`.
  function stoppedHeading(s, paused) {
    if (s.sharedAs) return 'This session was made shared';
    if (paused) {
      const span = s.stopReason.replace(W.PAUSE_REASON_RE, '');
      return s.stopReason.startsWith('idle') ? `Paused after ${span} waiting for you` : `Paused after running for ${span}`;
    }
    // Its container killed for memory: the notice over the page says what happened and what to do.
    if (s.memory?.kind === 'container') return 'This session ran out of memory';
    if (W.displayStatus(s).key === 'failed') return s.status === 'failed' ? 'This session failed' : 'This session did not start in time';
    return 'This session has stopped';
  }

  // The start as a checklist: each step's seconds once done, the current one counting, the rest to come.
  function startingBody(s) {
    return h('div', { class: 'ended starting' },
      h('div', { class: 'start-head' }, h('h2', null, 'Starting'), h('span', { class: 'start-clock' }, W.clock(s.startedAt))),
      h('p', null, `The terminal appears here when ${W.agentOf(s)} is open.`),
      startSteps(W.startProgress(s).steps));
  }

  // A wait for room (noRoomWords in common.js): the provider's why and how long, the console's line that it starts by
  // itself, the steps when its launcher reports some, as the start shows its own, and the launcher's reason folded.
  function waitingBody(s) {
    const { steps, since } = s.waitProgress?.steps?.length ? W.waitProgress(s) : { steps: [], since: null };
    const words = W.noRoomWords(s);
    return h('div', { class: 'ended starting' },
      h('div', { class: 'start-head' }, h('h2', null, words.title), since && h('span', { class: 'start-clock' }, W.clock(since))),
      words.detail && h('p', null, words.detail),
      h('p', { class: 'no-room-promise' }, h('strong', null, words.promise[0]), words.promise[1]),
      steps.length > 0 && startSteps(steps),
      words.technical && W.techDetail(s.id, words.technical));
  }

  function startSteps(steps) {
    const mark = { done: '✓', now: '', next: '', failed: '✗' };
    return h('ol', { class: 'start-steps' }, steps.map((step) => h('li', { class: `is-${step.state}`, 'aria-current': step.state === 'now' ? 'step' : null },
      h('span', { class: 'start-mark', 'aria-hidden': 'true' }, mark[step.state]),
      h('span', { class: 'start-label' }, step.label, step.note && h('span', { class: 'start-note' }, ` · ${step.note}`)),
      h('span', { class: 'start-secs' }, step.seconds === null ? '' : `${step.seconds} s`))));
  }

  // Every pull request the session opened, a merged or closed one its card no longer shows too, one to a line.
  function prFact(s, none) {
    // A QA session opens no pull request: it tests the one it was started on.
    if (s.trigger === 'qa' && s.number) return ['Pull request', h('a', { href: W.issueUrl(s.repo ?? data.repo, s), target: '_blank', rel: 'noopener' }, W.ref(s))];
    if ((s.prs?.length ?? 0) < 2) return ['Pull request', s.prUrl || none];
    return ['Pull requests', W.prLines(s)];
  }

  // A stopped shared session that keeps its conversation and databases: why it stopped, what is kept, and Resume.
  function keptBody(s) {
    const st = W.displayStatus(s);
    const pr = W.prNumber(s.prUrl);
    const what = {
      paused: [s.stoppedBy ? `Stopped by ${W.personText(s.stoppedBy)}` : `Paused: ${s.stopReason || 'stopped'}`, s.kind === 'ask'
        ? 'The container is stopped. Resume, or a mention of the bot in its Slack thread, picks the conversation up where it was.'
        : 'Its work is pushed and the container is stopped. Resume picks the conversation up where it was, on the same branch and databases.'],
      failed: ['It did not start again', `${s.error || 'The container did not start.'} Resume tries again, with the same conversation and databases.`],
      finished: ['Finished: its pull request is in Slack', `The review approved ${pr ? `PR ${pr}` : 'it'} and the agent Playwright suite passed, so it was posted to Slack and the session stopped.`],
      merged: [s.prMerged ? 'Merged' : 'Closed without merging', `${pr ? `PR ${pr}` : 'Its pull request'} ${s.prMerged ? 'merged' : 'closed'} ${W.ago(s.prClosedAt)}. Its conversation and databases are ${W.deletedIn(s) || 'deleted soon'}. The branch stays on GitHub.`],
    }[st.key] || ['Stopped', ''];
    const box = h('textarea', { id: `resume-${s.id}`, placeholder: `What to tell ${W.agentOf(s)} when it opens (optional)`, maxlength: '4000' });
    const facts = [
      ['Last message', s.lastMessage ? `${s.lastMessage.role}: ${s.lastMessage.text}` : 'none'],
      prFact(s, 'none yet'),
      ['Branch', s.branch || 'none'],
      ['Stopped', `${W.ago(s.stoppedAt)}${s.stopReason ? `: ${s.stopReason}` : ''}`],
      ['Kept until', s.prClosedAt ? (W.deletedIn(s) || 'deleted soon') : s.prUrl ? 'its pull request merges or closes, and 3 days after'
        : (W.deletedIn(s) || 'deleted 7 days after it stopped, since it has no pull request')],
    ];
    return h('div', { class: 'ended' },
      h('h2', null, what[0]),
      h('p', null, what[1]),
      h('div', { class: 'kept' }, (s.kind === 'ask' ? ['conversation'] : ['conversation', 'branch', 'databases']).map((k) => h('span', null, k))),
      h('div', { class: 'resume-box' },
        h('label', { class: 'label', for: box.id }, 'Resume with a message'),
        box,
        h('div', { class: 'row' },
          W.resumeSharedButton(s, { onDone: refresh, message: () => box.value }),
          s.kind === 'ask' ? h('span', { class: 'hint' }, 'Or mention the bot again in its Slack thread.')
            : h('span', { class: 'hint' }, 'Or comment ', h('code', null, '/woodshed …'), ` on ${W.ref(s)}${pr ? ` or PR ${pr}` : ''}.`),
          st.key === 'merged' && W.deleteSharedButton(s, refresh))),
      h('dl', null, facts.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])));
  }

  // The Review tab: what the branch changes against the default branch, as GitHub has it. Read when the tab is
  // opened, and again when the session's head moves.
  const review = { key: null, data: null, error: null, loading: false, open: new Set(), anchor: 'file' };

  async function loadReview(s, force) {
    const key = `${s.branch}@${s.head || ''}`;
    if (!force && (review.loading || review.key === key)) return;
    review.key = key;
    review.loading = true;
    renderReview(s);
    try {
      review.data = await W.getJson(`/api/sessions/${s.id}/review`);
      review.error = null;
    } catch (err) {
      review.error = err.message;
    }
    review.loading = false;
    renderReview(s);
  }

  // Five squares split between added and removed lines, as GitHub draws them.
  function statBlocks(additions, deletions) {
    const total = additions + deletions;
    const green = total ? Math.round((additions / total) * 5) : 0;
    const red = total ? Math.min(5 - green, Math.round((deletions / total) * 5) || (deletions ? 1 : 0)) : 0;
    return h('span', { class: 'rv-blocks', 'aria-hidden': 'true' },
      Array.from({ length: 5 }, (_, i) => h('span', { class: i < green ? 'add' : i < green + red ? 'del' : '' })));
  }

  function counts(f) {
    return [h('span', { class: 'rv-add' }, `+${f.additions}`), ' ', h('span', { class: 'rv-del' }, `−${f.deletions}`)];
  }

  function patchLines(patch) {
    return patch.split('\n').map((line) => {
      const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
      return h('span', { class: `rv-line ${kind}` }, line || ' ');
    });
  }

  // A file of a branch's changes, collapsed until opened. `state.open` keeps which ones are open across redraws.
  function fileCard(f, i, state, words) {
    const slash = f.path.lastIndexOf('/');
    const details = h('details', { class: 'rv-file', id: `${state.anchor}-${i}`, open: state.open.has(f.path) },
      h('summary', null,
        h('span', { class: 'rv-path', title: f.path }, slash >= 0 && h('span', { class: 'rv-dir' }, f.path.slice(0, slash + 1)), h('b', null, f.path.slice(slash + 1))),
        f.status !== 'modified' && h('span', { class: `rv-status is-${f.status}` }, f.status),
        h('span', { class: 'rv-counts' }, counts(f))),
      f.previousPath && h('p', { class: 'rv-note-line' }, `Renamed from ${f.previousPath}`),
      f.patch ? h('pre', { class: 'rv-diff' }, patchLines(f.patch)) : !f.truncated && h('p', { class: 'rv-note-line' }, words.noPatch),
      f.truncated && h('p', { class: 'rv-note-line' }, words.cut));
    details.addEventListener('toggle', () => {
      if (details.open) state.open.add(f.path);
      else state.open.delete(f.path);
    });
    return details;
  }

  // What a branch changes, file by file, in the shape of console/review.mjs's shapeReview: the Review tab of a stopped
  // session, from GitHub, and the Diff view of a running one, from its checkout (session/sessionDiff.mjs). `words` is
  // what differs between the two.
  function changesBody(s, state, words) {
    const r = state.data;
    // Beside the conversation (`words.hide`) the session's name is on the bar already: the panel says what it is and hides.
    const title = words.hide
      ? h('div', { class: 'rv-beside-head' }, h('h2', null, 'Diff'), h('button', { type: 'button', class: 'btn btn-plain btn-sm', title: 'Hide the diff: Open ▾ shows it again', onclick: words.hide }, 'Hide'))
      : h('h2', { class: 'rv-title' }, h('span', { class: 'rv-kicker' }, words.kicker), s.title);
    const readAgain = h('button', { type: 'button', class: 'btn btn-plain btn-sm', disabled: state.loading, onclick: words.reload }, state.loading ? 'Reading…' : 'Read again');
    if (!r) {
      const note = h('p', { class: 'sub', role: 'status' }, state.error || words.reading);
      return h('div', { class: 'review' }, title, note, state.error && h('div', null, readAgain));
    }
    const commits = `${r.aheadBy} commit${r.aheadBy === 1 ? '' : 's'} ahead of ${r.base}${r.behindBy ? `, ${r.behindBy} behind` : ''}`;
    return h('div', { class: 'review' },
      h('div', { class: 'rv-head' },
        title,
        h('div', { class: 'rv-chips' },
          r.branch && [h('code', { class: 'rv-chip' }, r.branch), h('span', { class: 'rv-arrow', 'aria-hidden': 'true' }, '→')], h('code', { class: 'rv-chip is-base' }, r.base),
          r.head && h('code', { class: 'rv-sha' }, r.head),
          h('span', { class: 'rv-counts' }, counts(r)), statBlocks(r.additions, r.deletions))),
      h('div', { class: 'rv-banner' },
        h('span', null, words.banner(commits)),
        h('span', { class: 'rv-banner-actions' }, readAgain, words.actions)),
      state.error && h('p', { class: 'rv-error', role: 'alert' }, state.error),
      words.notes,
      h('div', { class: 'rv-section' }, h('span', null, 'Files changed'), h('span', { class: 'count' }, r.files.length)),
      r.files.length
        ? h('div', { class: 'rv-grid' },
          h('nav', { class: 'rv-tree', 'aria-label': 'Files changed' }, r.files.map((f, i) => h('a', {
            href: `#${state.anchor}-${i}`,
            title: f.path,
            // Scrolled to here, never followed: a new #hash is a new history entry, which would read the tab from the
            // address again and leave the view showing.
            onclick: (e) => {
              e.preventDefault();
              state.open.add(f.path);
              const card = document.getElementById(`${state.anchor}-${i}`);
              card.open = true;
              card.scrollIntoView({ block: 'start' });
              card.querySelector('summary').focus({ preventScroll: true });
            },
          }, h('span', { class: 'rv-tree-name' }, f.path.split('/').pop()), h('span', { class: 'rv-counts' }, counts(f))))),
          h('div', { class: 'rv-files' }, r.files.map((f, i) => fileCard(f, i, state, words))))
        : h('p', { class: 'empty' }, words.empty(r.base)));
  }

  function reviewBody(s) {
    const r = review.data;
    return changesBody(s, review, {
      kicker: 'Review: ',
      reading: 'Reading the branch from GitHub…',
      reload: () => loadReview(s, true),
      banner: (commits) => ['What the session has pushed: ', h('b', null, commits), '. Work still uncommitted in its terminal shows here once it pushes.'],
      actions: r?.url && h('a', { class: 'btn btn-pr btn-sm', href: r.url, target: '_blank', rel: 'noopener' }, 'On GitHub ↗'),
      noPatch: 'GitHub shows no diff for this file: it is binary, too large, or only renamed.',
      cut: 'The diff is cut at 400 lines. The rest is on GitHub.',
      empty: (base) => `The branch has no changes against ${base} yet.`,
    });
  }

  function renderReview(s) {
    if (slots.review && slots.reviewMode?.startsWith('github:')) slots.review.replaceChildren(reviewBody(s));
  }

  // The App log tab, after the shed's app terminal: the end of the start's, the backend's and the frontend's logs,
  // read from statusd every few seconds while the tab is open. Read-only: the servers are stopped from Stop app.
  const APPLOG_MS = 3000;
  const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
  const appLog = { which: 'frontend', logs: null, error: null, timer: null, session: null };
  async function readAppLog() {
    const s = appLog.session;
    if (!s) return;
    let logs = null;
    let error = null;
    try {
      logs = (await W.getJson(`/api/sessions/${s.id}/applog`)).logs;
    } catch (err) {
      error = err.message;
    }
    // A read that was out when the pane moved to another session is that session's no longer.
    if (appLog.session?.id !== s.id) return;
    if (error) appLog.error = error;
    else Object.assign(appLog, { logs, error: null });
    renderAppLog();
  }

  function watchAppLog(s) {
    const open = Boolean(s) && tab === 'applog' && s.status === 'running';
    if (!open) {
      clearInterval(appLog.timer);
      appLog.timer = null;
      appLog.session = null;
      return;
    }
    if (appLog.session?.id === s.id && appLog.timer) return;
    if (appLog.session?.id !== s.id) Object.assign(appLog, { logs: null, error: null });
    appLog.session = s;
    clearInterval(appLog.timer);
    appLog.timer = setInterval(readAppLog, APPLOG_MS);
    readAppLog();
  }

  function renderAppLog() {
    if (!slots.applog) return;
    const pick = (name, label) => h('button', {
      type: 'button', class: 'btn btn-plain btn-sm', 'aria-pressed': String(appLog.which === name), onclick: () => { appLog.which = name; renderAppLog(); },
    }, label);
    const log = appLog.logs?.find((l) => l.name === appLog.which);
    const text = log?.text ? log.text.replace(ANSI_RE, '') : appLog.logs ? 'Nothing logged yet. Start app writes here.' : 'Reading…';
    // The same <pre> across reads, its text changed in place, so someone reading up the log or selecting in it stays
    // where they are; at the bottom, it follows the log.
    // Moved out and back in, an element loses its scroll, so the frame is built once and only the bar is redrawn.
    if (!appLog.pre) {
      appLog.pre = h('pre', { class: 'applog-text' });
      appLog.bar = h('div', { class: 'applog-bar' });
      slots.applog.replaceChildren(h('div', { class: 'applog' }, appLog.bar, appLog.pre));
    }
    const { pre } = appLog;
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    const switched = appLog.shown !== appLog.which;
    if (pre.textContent !== text) pre.textContent = text;
    appLog.shown = appLog.which;
    appLog.bar.replaceChildren(pick('frontend', 'Frontend'), pick('backend', 'Backend'), pick('start', 'Start app'),
      h('span', { class: 'sub' }, appLog.error || (log ? `the last ${Math.min(48, Math.ceil(log.bytes / 1024))} KB, every 3 s` : '')));
    if (atBottom || switched) pre.scrollTop = pre.scrollHeight;
  }

  // The Diff view: the running session's checkout against the default branch, uncommitted work included, drawn as the stopped
  // Review tab draws what was pushed (changesBody). Read as it opens, on Read again and as the agent's turn ends, never
  // on a timer: each read fetches the default branch and walks the tree. Beside Chat or TUI it is a panel (openDiff). The Review tab is the one with the analysis and GitHub.
  const plainDiff = { data: null, error: null, loading: false, at: null, session: null, openFor: null, open: new Set(), anchor: 'diff-file', reads: 0, working: false, beside: false };
  async function readDiff(s) {
    if (plainDiff.session !== s.id) Object.assign(plainDiff, { data: null, at: null, open: new Set() });
    Object.assign(plainDiff, { session: s.id, loading: true, error: null });
    const read = ++plainDiff.reads;
    renderDiff(s);
    let answer = null;
    let error = null;
    try {
      answer = await W.getJson(`/api/sessions/${s.id}/diff`);
    } catch (err) {
      error = err.message;
    }
    // Only the latest read lands: one still out when the pane moved away and back is older than the checkout shown.
    if (read !== plainDiff.reads) return;
    Object.assign(plainDiff, { loading: false, error });
    if (answer) Object.assign(plainDiff, { data: answer, at: new Date() });
    renderDiff(s);
  }

  function watchDiff(s) {
    const beside = showsBeside(s);
    const open = beside || (Boolean(s) && tab === 'diff' && s.status === 'running');
    slots.row.classList.toggle('has-diff', beside);
    slots.diff.classList.toggle('is-beside', beside);
    slots.diff.setAttribute('role', beside ? 'complementary' : 'tabpanel');
    slots.diff.setAttribute('aria-label', 'Diff');
    slots.diff.hidden = !open;
    if (!open) {
      plainDiff.openFor = null;
      return;
    }
    const moved = plainDiff.beside !== beside;
    const turnEnded = plainDiff.working && s.state !== 'working';
    Object.assign(plainDiff, { beside, working: s.state === 'working' });
    if (plainDiff.openFor === s.id && !turnEnded) {
      if (moved) renderDiff(s);
      return;
    }
    plainDiff.openFor = s.id;
    readDiff(s);
  }

  function renderDiff(s) {
    if (!slots.diff) return;
    const d = plainDiff.data;
    slots.diff.replaceChildren(changesBody(s, plainDiff, {
      kicker: 'Diff: ',
      reading: 'Reading the checkout…',
      hide: plainDiff.beside && hideDiff,
      reload: () => readDiff(s),
      banner: (commits) => ['The checkout as it is now: ', h('b', null, commits), d?.uncommitted ? ', and work not committed yet' : '',
        plainDiff.at ? `. Read at ${plainDiff.at.toLocaleTimeString()}.` : '.'],
      notes: d && !d.baseFetched && h('p', { class: 'rv-note-line' }, `${d.base} could not be fetched, so this is against the ${d.base} the checkout already had.`),
      noPatch: 'No diff shown for this file: it is binary, or only renamed or a mode change.',
      cut: `This file's diff is too large to show here: git diff origin/${d?.base} -- <file> in the Terminal tab shows it.`,
      empty: (base) => `No changes against ${base} yet.`,
    }));
  }

  // Diff beside Chat or TUI: the sessions it is open for, until it is hidden or the page loads again. A pane too narrow
  // for both (sessionTabs.cjs, diffBeside) keeps the conversation and shows the panel again once it has the room.
  const besideFor = new Set();
  const canDiff = (s) => s.status === 'running' && s.kind !== 'ask';
  const fitsBeside = (s) => canDiff(s) && SessionTabs.diffBeside(viewOf(s), slots.main?.clientWidth ?? 0);
  const showsBeside = (s) => Boolean(s) && besideFor.has(s.id) && fitsBeside(s);
  function openDiff() {
    if (!currentSession || !fitsBeside(currentSession)) return setTab('diff');
    besideFor.add(currentSession.id);
    render();
  }
  function hideDiff() {
    besideFor.delete(currentSession?.id);
    render();
    focusTab();
  }

  function setTab(next) {
    // Agent picked while it already shows is a choice too when it stands in for another tab (sessionTabs.cjs, picks).
    // So is the tab showing when the memory says another (a link opened it): the click makes it the one kept.
    const picked = SessionTabs.picks({ tab, next, held: heldTab, landOnReview }) || tabMemory.asked(id, null, null) !== next;
    heldTab = null;
    fellBack = false;
    if (!picked) return;
    tab = next;
    landOnReview = false;
    defaulted = false;
    tabMemory.remember(id, tab);
    const url = new URL(window.location.href);
    if (currentSession) (tab === 'terminal' ? shellPool : agentPool).refit(currentSession, false);
    // The tab picked lives in the entry's state, not its address: a ?tab is only ever a link's, kept as it came so a
    // reload through the server's sign-in still carries the link, and nothing this login picked rides in an address.
    markEntry(url);
    render();
  }

  // ---- tiles: several sessions' panes side by side (tiles.cjs lays them out, tileHost.js draws them) ----
  // Each tile is this page again in a frame, `/s/<id>?embed=pane`, with no rail. The page around keeps the one live
  // stream and the poll, and passes each list it gets to its tiles; a tile opens no stream and polls nothing. The
  // focused tile is the session in the path, so a link to /s/<id> still opens it, and a phone, which never tiles, opens
  // it with the others as chips under its bar.
  const tileHost = W.createTileHost({
    src: (l) => `/s/${l.id}?${new URLSearchParams({ embed: 'pane', ...(l.tab ? { tab: l.tab } : {}) })}`,
    titleOf: (tid) => titleOf(tid),
    onFocus: (tid) => focusTile(tid, { take: true }),
    onClose: (tid) => closeTile(tid),
    onOnly: (tid) => onlyTile(tid),
  });
  // When each tile last had the focus: a fifth replaces the one longest without it.
  const tileFocusedAt = {};
  // What each tile's frame was last sent, by tile: its window (a frame that loaded again is told all again), the list,
  // and whether it is the focused one.
  const tileSent = new Map();
  function tiled() {
    return Boolean(tiles) && !narrow.matches && !EMBED;
  }
  // Where a session can be opened beside another: a desktop's page, not a tile's own.
  function canTile() {
    return !narrow.matches && !EMBED;
  }
  function titleOf(sessionId) {
    return data?.sessions.find((x) => x.id === sessionId)?.title ?? sessionId;
  }
  function tilesAddress(tree, focus) {
    return Tiles.leaves(tree).length > 1 ? `/s/${focus}?tiles=${Tiles.serialize(tree)}` : `/s/${focus}`;
  }
  // A new layout is a new history entry, so Back and Forward step through them.
  function setLayout(tree, focus) {
    tileFocusedAt[focus] = Date.now();
    navigate(tilesAddress(tree, focus), { layout: true });
  }
  // The page as it is now, as a tree of tiles: the tiles, or the one session the pane shows, on the tab it shows.
  function currentTree() {
    return tiles ?? Tiles.leaf(id, tab);
  }
  function sideFor(target) {
    const box = (tiled() ? tileHost.frameOf(target) : slots.main)?.getBoundingClientRect();
    return box && box.height > box.width ? 'bottom' : 'right';
  }
  // Four tiles is the most: a fifth takes the place of the one that went longest without focus (never `keep`), and the
  // page says which. @returns {string|null}  the tile to give up, or null while there is room
  function tileToReplace(tree, keep) {
    if (Tiles.leaves(tree).length < Tiles.MAX_TILES) return null;
    const gone = Tiles.stalest(tree, tileFocusedAt, keep);
    W.shell.toast(`Replaced “${titleOf(gone)}”: four tiles is the most, and it went longest without focus`, { ms: 6000 });
    return gone;
  }
  // ⌘-click on a card, or Open beside in its ⋯ menu: the focused tile splits, the new session on its longer side.
  function openBeside(sessionId) {
    if (!canTile() || !id) return navigate(`/s/${sessionId}`);
    if (sessionId === id) return;
    if (tiled() && Tiles.has(tiles, sessionId)) return focusTile(sessionId, { take: true });
    const tree = currentTree();
    const gone = tileToReplace(tree, id);
    setLayout(gone ? Tiles.replace(tree, gone, { id: sessionId }) : Tiles.split(tree, id, { id: sessionId }, sideFor(id)), sessionId);
  }
  // A session opened as always while it is a tile: its tile takes the focus, on the tab asked for (Review work), as its
  // own tab bar would pick it.
  function focusTileOn(sessionId, tabName) {
    if (Tiles.TABS.has(tabName)) {
      tiles = Tiles.withTab(tiles, sessionId, tabName);
      const sent = tileSent.get(sessionId);
      if (sent) sent.tab = tabName;
      sendTile(sessionId, { what: 'show-tab', tab: tabName });
      rememberTiles();
    }
    focusTile(sessionId, { take: true });
  }
  // The groups of tiles this browser remembers for the person signed in (tiles.cjs, readGroups): each layout shown is
  // kept, so a plain click on one of its sessions later shows them all again. A group closed down to one tile goes;
  // ⤢, one session alone for a while, keeps it.
  const TILE_GROUPS_KEY = 'woodshed-tile-groups';
  function tileGroups() {
    try {
      const kept = JSON.parse(window.localStorage.getItem(TILE_GROUPS_KEY) || 'null');
      return kept?.login === signedInAs ? Tiles.readGroups(kept.groups) : [];
    } catch {
      return [];
    }
  }
  function keepGroups(groups) {
    try {
      window.localStorage.setItem(TILE_GROUPS_KEY, JSON.stringify({ login: signedInAs, groups }));
    } catch {
      // A private window, or storage full: groups last as long as the page.
    }
  }
  let rememberedTiles = null;
  function rememberTiles() {
    const text = Tiles.serialize(tiles);
    if (!tiled() || text === rememberedTiles) return;
    rememberedTiles = text;
    keepGroups(Tiles.rememberGroup(tileGroups(), tiles));
  }
  // A card dropped on a tile: on an edge it splits that side, in the middle it replaces it. A tile's own card moves it.
  function dropOnTile(sessionId, target, side) {
    if (sessionId === target) return;
    let tree = currentTree();
    const was = Tiles.leaves(tree).find((l) => l.id === sessionId);
    const next = { id: sessionId, tab: was?.tab ?? null };
    if (was) tree = Tiles.remove(tree, sessionId);
    if (side === 'middle') tree = Tiles.replace(tree, target, next);
    else {
      const gone = tileToReplace(tree, target);
      tree = Tiles.split(gone ? Tiles.remove(tree, gone) : tree, target, next, side);
    }
    setLayout(tree, sessionId);
  }
  function dragCard(e, s) {
    if (!canTile() || !id) return;
    const url = new URL(sessionHref(s), window.location.href).href;
    e.dataTransfer.setData('text/uri-list', url);
    e.dataTransfer.setData('text/plain', url);
    e.dataTransfer.effectAllowed = 'copyMove';
    // After the drag has begun: a page changed under the pointer in dragstart itself can end the drag at once.
    setTimeout(() => tileHost.beginDrag({ pane: slots.main, alone: tiled() ? null : currentSession?.id ?? null, onDrop: (target, side) => dropOnTile(s.id, target, side) }), 0);
  }
  function closeTile(tid) {
    if (!tiled() || !Tiles.has(tiles, tid)) return;
    const rects = tileHost.rects();
    const next = Tiles.remove(tiles, tid);
    if (Tiles.leaves(next).length < 2) {
      keepGroups(Tiles.forgetGroup(tileGroups(), tid));
      rememberedTiles = null;
      // The session left alone shows the tab its tile showed, as ⤢ does (onlyTile).
      const last = Tiles.leaves(next)[0];
      if (last?.tab) tabMemory.remember(last.id, last.tab);
    }
    const focus = tid !== id ? id : ['left', 'up', 'right', 'down'].map((dir) => Tiles.neighbour(rects, tid, dir)).find(Boolean) ?? Tiles.ids(next)[0];
    setLayout(next, focus);
  }
  // ⤢: this session alone, as the page always showed it, on the tab its tile showed.
  function onlyTile(tid) {
    const l = Tiles.leaves(tiles).find((x) => x.id === tid);
    if (l?.tab) tabMemory.remember(tid, l.tab);
    navigate(`/s/${tid}`, { layout: true });
  }
  // The focused tile is the path's session: moving the focus changes the address in place, with no history entry.
  function focusTile(tid, { take = false } = {}) {
    if (!tiled() || !Tiles.has(tiles, tid)) return;
    tileFocusedAt[tid] = Date.now();
    if (tid !== id) {
      id = tid;
      window.history.replaceState(null, '', tilesAddress(tiles, id));
      render();
      window.dispatchEvent(new Event('woodshed:route'));
    }
    if (take) {
      const frame = tileHost.frameOf(tid);
      frame?.focus();
      sendTile(tid, { what: 'take-focus' });
    }
  }
  function moveTileFocus(dir) {
    const next = Tiles.neighbour(tileHost.rects(), id, dir);
    if (next) focusTile(next, { take: true });
  }
  // Ctrl+Alt with an arrow or W (keys.cjs): pressed here, or in a tile, which sends it on (tileKey in the tile).
  function tileKey(keyId, e, onlyAsk = false) {
    if (!tiled()) return false;
    if (onlyAsk) return true;
    if (keyId === 'tileMove') moveTileFocus(K.tileDir(e));
    else closeTile(id);
    return true;
  }
  function sendTile(tid, message) {
    tileHost.frameOf(tid)?.contentWindow?.postMessage({ type: 'woodshed:tiles', ...message }, window.location.origin);
  }
  // Each tile is sent the list when it changed, and whether it has the focus when that changed.
  function sendTiles() {
    if (!data) return;
    for (const tid of tileHost.ids()) {
      const win = tileHost.frameOf(tid)?.contentWindow;
      const sent = tileSent.get(tid);
      if (!win || !sent?.hello || sent.win !== win) continue;
      // Only a list of this page's own account, to a tile of the same (Tiles.sameAccount).
      if (!Tiles.sameAccount({ page: signedInAs, tile: sent.login, lists: [data.login, me?.login] })) continue;
      // The tab the address asks of a tile (Back or Forward to an entry where it showed another), in its frame as it is.
      const asked = Tiles.leaves(tiles).find((l) => l.id === tid)?.tab;
      if (asked && sent.tab && asked !== sent.tab) {
        sent.tab = asked;
        sendTile(tid, { what: 'show-tab', tab: asked });
      }
      if (sent.data !== data || sent.me !== me) {
        sendTile(tid, { what: 'data', login: signedInAs, data, me });
        sent.data = data;
        sent.me = me;
      }
      const on = tid === id;
      if (sent.on !== on) {
        sendTile(tid, { what: 'focused', on });
        sent.on = on;
      }
    }
  }
  // What a tile asks of the page around it. Only a frame of this page's own tiles is heard.
  window.addEventListener('message', (e) => {
    if (EMBED || e.origin !== window.location.origin || e.data?.type !== 'woodshed:tile') return;
    const tid = tileHost.idOfWindow(e.source);
    if (!tid || !tiled()) return;
    const m = e.data;
    if (m.what === 'hello') {
      // A tile signed in as someone else than this page (an account switched in another browser tab since the page
      // loaded) is sent nothing: the page loads again, as that account, as it does when an answer names another login.
      if (!Tiles.sameAccount({ page: signedInAs, tile: typeof m.login === 'string' ? m.login : null })) {
        W.forgetSignedIn();
        window.location.reload();
        return;
      }
      tileSent.set(tid, { win: e.source, hello: true, login: m.login ?? null, data: null, me: null, on: null, tab: null });
      sendTiles();
    } else if (m.what === 'focus') focusTile(tid);
    else if (m.what === 'tab' && Tiles.TABS.has(m.tab)) {
      // The tab a tile shows is in the address, for a reload or a link: written in place, as the page's own tab is.
      const sent = tileSent.get(tid);
      if (sent) sent.tab = m.tab;
      tiles = Tiles.withTab(tiles, tid, m.tab);
      window.history.replaceState(window.history.state, '', tilesAddress(tiles, id));
      rememberTiles();
    } else if (m.what === 'refresh') refresh();
    else if (m.what === 'navigate' && typeof m.href === 'string') {
      const url = new URL(m.href, window.location.href);
      const opened = url.origin === window.location.origin ? SESSION_PATH_RE.exec(url.pathname)?.[1] : null;
      // A session a tile opens (Hand off's, a link in its chat) takes that tile's place.
      if (opened && !Tiles.has(tiles, opened)) setLayout(Tiles.replace(tiles, tid, { id: opened, tab: url.searchParams.get('tab') }), opened);
      else if (opened) focusTile(opened, { take: true });
      else navigate(url.href);
    } else if (m.what === 'key' && typeof m.id === 'string') {
      focusTile(tid);
      if (m.id === 'tileMove' && ['left', 'right', 'up', 'down'].includes(m.dir)) moveTileFocus(m.dir);
      else if (m.id === 'tileClose') closeTile(tid);
      else W.shell.act(m.id);
    }
  });
  // Ids the list no longer has (a session gone, or one this person cannot open) leave the tiles, once the list is
  // this route's own answer: the address is put right in place.
  function pruneTiles() {
    if (!tiles || !routeConfirmed || !data) return;
    const known = new Set(data.sessions.map((x) => x.id));
    const kept = Tiles.prune(tiles, (tid) => known.has(tid));
    if (kept && Tiles.serialize(kept) === Tiles.serialize(tiles)) return;
    const focus = kept && Tiles.has(kept, id) ? id : Tiles.ids(kept)[0] ?? id;
    if (!kept || Tiles.leaves(kept).length < 2) keepGroups(Tiles.forgetGroup(tileGroups(), focus));
    window.history.replaceState(null, '', kept ? tilesAddress(kept, focus) : `/s/${focus}`);
    readRoute();
  }
  // A phone never tiles: a tiled link opens its focused tile, and the others are chips under its bar, a tap each.
  function renderTileChips() {
    const show = Boolean(tiles) && narrow.matches && !EMBED && Boolean(id);
    slots.tileChips.hidden = !show;
    if (!show) return slots.tileChips.replaceChildren();
    slots.tileChips.replaceChildren(...Tiles.ids(tiles).map((tid) => h('a', {
      class: 'tile-chip', href: tilesAddress(tiles, tid), 'aria-current': tid === id ? 'true' : null,
    }, titleOf(tid))));
    // The current one in view, once each time it changes: a row longer than the phone scrolls sideways.
    if (slots.tileChipsFor !== id) {
      slots.tileChipsFor = id;
      slots.tileChips.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  // The tiles in the pane's place: the page's own pane is emptied (its terminals dropped, each tile has its own).
  function renderTiles() {
    currentSession = null;
    slots.bodyKey = null;
    slots.head.replaceChildren();
    renderKeyBar(null);
    messageBox.show(null);
    chat.show(null);
    offerRenameOnce(null);
    slots.body.hidden = true;
    slots.plain.hidden = true;
    setReviewHidden(true);
    slots.review.replaceChildren();
    slots.reviewMode = null;
    slots.applog.hidden = true;
    watchAppLog(null);
    watchDiff(null);
    agentPool.retain([]);
    shellPool.retain([]);
    renderTileChips();
    tileHost.update({ tree: tiles, focused: id });
    rememberTiles();
    for (const tid of tileSent.keys()) if (!Tiles.has(tiles, tid)) tileSent.delete(tid);
    sendTiles();
  }

  // ---- in a tile: the page around holds the list, the focus and the history ----
  // Whether this tile has the focus, as the page around says: one without it reads its chat less often, and neither
  // its chat field nor its terminal takes the keys as they load (W.movingByKey, below).
  let tileFocused = false;
  W.tileUnfocused = () => EMBED && !tileFocused;
  function toPageAround(message) {
    window.parent.postMessage({ type: 'woodshed:tile', ...message }, window.location.origin);
  }
  // The tab this tile showed last told, so the page around's address names it.
  let toldTab = null;
  function tellTab() {
    if (!EMBED || !currentSession || toldTab === tab) return;
    toldTab = tab;
    toPageAround({ what: 'tab', tab });
  }
  if (EMBED) {
    window.addEventListener('message', (e) => {
      if (e.origin !== window.location.origin || e.source !== window.parent || e.data?.type !== 'woodshed:tiles') return;
      const m = e.data;
      if (m.what === 'data' && m.data?.sessions) {
        // Nothing of another account's, whatever the page around holds (Tiles.sameAccount).
        if (!Tiles.sameAccount({ page: pageLogin, tile: m.login ?? null, lists: [m.data.login, m.me?.login] })) return;
        data = W.sessionsAnswer(m.data);
        if (m.me) me = m.me;
        routePending = false;
        routeConfirmed = true;
        loadError = null;
        render();
      } else if (m.what === 'focused') {
        const was = tileFocused;
        tileFocused = m.on === true;
        if (tileFocused && !was) window.dispatchEvent(new Event('woodshed:tile-focus'));
      } else if (m.what === 'show-tab' && Tiles.TABS.has(m.tab)) {
        // As a link to this session on that tab: the tab picks the way its address would.
        navigate(`${window.location.pathname}?tab=${m.tab}`);
      } else if (m.what === 'take-focus') {
        tileFocused = true;
        window.dispatchEvent(new Event('woodshed:tile-focus'));
        focusTab();
      }
    });
    // A click or the focus anywhere in the tile, its terminals and review included (shell.js, bindFrame), focuses it.
    const activity = () => { if (!tileFocused) toPageAround({ what: 'focus' }); };
    document.addEventListener('pointerdown', activity, true);
    document.addEventListener('focusin', activity, true);
    W.tileActivity = activity;
    toPageAround({ what: 'hello', login: pageLogin });
  }

  // Moving an iframe in the DOM reloads it, so the page is laid out once and only the rail and the bar are swapped on
  // each refresh. The terminal stays mounted, hidden, while Review shows, and its body is rebuilt
  // only when what it shows changes, e.g. starting to running.
  const slots = {};
  function layout() {
    if (slots.shell) return;
    slots.railBody = h('div', { style: 'display: contents' });
    slots.rail = h('nav', { class: 'rail', 'aria-label': 'Sessions' }, slots.railBody, railUserFoot());
    slots.head = h('div');
    // Out of memory, near it, or not answering (memoryNotice.mjs), over every tab: a tab that stopped loading says why.
    slots.memory = h('div', { class: 'pane-notice', role: 'status', hidden: true });
    slots.keys = h('div', { class: 'keybar', role: 'toolbar', 'aria-label': 'Keys for the terminal', hidden: true });
    slots.view = h('div', { style: 'display: contents' });
    slots.body = h('div', { class: 'pane-view is-terminal', role: 'tabpanel' }, slots.view);
    slots.plain = h('div', { class: 'pane-view is-terminal', role: 'tabpanel', hidden: true });
    slots.review = h('div', { class: 'pane-view is-review', role: 'tabpanel' });
    slots.applog = h('div', { class: 'pane-view is-applog', role: 'tabpanel', hidden: true });
    slots.diff = h('div', { class: 'pane-view is-diff', role: 'tabpanel', hidden: true });
    // The conversation and, while it is open beside it, the diff. With no diff beside it the row is not there to the
    // layout (display: contents), so each view fills the pane as before, and no frame is moved or loaded again.
    slots.row = h('div', { class: 'pane-row' }, chat.el, slots.body, slots.diff);
    slots.launch = launcher.el;
    slots.home = h('div', { style: 'display: contents' }, home?.el);
    slots.railStrip = h('div', { class: 'rail-strip' }, railToggle('rail-show', 'Show the rail'));
    slots.tileChips = h('nav', { class: 'tile-chips', 'aria-label': 'Tiled sessions', hidden: true });
    slots.tiles = tileHost.el;
    slots.main = h('main', { class: 'pane' }, slots.head, slots.memory, slots.tileChips, slots.keys, slots.row, messageBox.el, slots.plain, slots.review, slots.applog, slots.launch, slots.home, slots.tiles);
    slots.shell = h('div', { class: 'shell' }, slots.rail, slots.railStrip, slots.main);
    document.getElementById('app').replaceChildren(slots.shell);
    // The rail, a window or a tile resized past where the diff fits beside the conversation.
    let fitted = null;
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
      const fits = SessionTabs.diffBeside('chat', slots.main.clientWidth);
      if (fits !== fitted && besideFor.size) render();
      fitted = fits;
    }).observe(slots.main);
    applyTermScale();
    fitToKeyboard();
  }

  // iOS lays its keyboard over the page without shrinking the layout viewport, so the prompt the keyboard was
  // raised for sits under it. The visual viewport does shrink: while it is short, the shell takes its height and
  // the terminal refits to the rows that show. A pinch zoom shrinks it too, at a scale above 1, and is left alone.
  function fitToKeyboard() {
    const visual = window.visualViewport;
    if (!slots.shell) return;
    if (!visual || !narrow.matches) {
      slots.shell.style.height = '';
      return;
    }
    // Only while something takes typing: the keyboard shows for nothing else. Without one, a visual viewport shorter
    // than the window (a browser's bars over the page) is no keyboard, and pinning the page to the top would pull it
    // back up each time the reader scrolls.
    const short = visual.scale <= 1 && visual.height < window.innerHeight - 60 && typing();
    slots.shell.style.height = short ? `${visual.height}px` : '';
    if (short) window.scrollTo(0, 0);
  }
  /** @returns {boolean}  whether a field that raises the keyboard has the focus: this page's, or a terminal frame's */
  function typing() {
    let el = document.activeElement;
    try {
      while (el?.contentDocument?.activeElement) el = el.contentDocument.activeElement;
    } catch {
      // A frame of another origin: its focus is not this page's to read, and a session's are this page's own.
    }
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return !el.readOnly;
    if (el.tagName !== 'INPUT') return false;
    return !el.readOnly && !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden'].includes(el.type);
  }
  window.visualViewport?.addEventListener('resize', fitToKeyboard);
  // iOS can also scroll the visual viewport after resize when focusing a bottom composer; keep a session pane pinned at the top.
  window.visualViewport?.addEventListener('scroll', () => {
    if (slots.shell && !slots.shell.classList.contains('is-launcher')) fitToKeyboard();
  });
  // A window widened past a phone's shows the Shared page's pane, so it is filled at once, and its tiles.
  narrow.addEventListener('change', () => {
    // Narrowed to a phone's width, tiles become the focused one alone, on the tab its tile showed (readRoute).
    if (tiles && narrow.matches) readRoute();
    if (onShared || (id && defaulted) || tiles) render();
  });

  // The session's own id first: moving to another session in place must rebuild its terminal.
  function bodyKey(s) {
    if (!s) return `missing:${id}:${routePending}:${loadError}`;
    if (s.status === 'starting') return `${s.id}:starting:${Date.now()}`;
    // A wait with steps counts its seconds, as a start does.
    if (W.waitsForProvider(s) && s.waitProgress) return `${s.id}:waiting:${Date.now()}`;
    return s.status === 'running' ? `${agentTermKey(s)}` : `${s.id}:${s.status}:${s.stopReason}:${s.stoppedBy}:${s.head}:${s.prUrl}:${s.kept}:${s.slackPostedAt}:${s.prClosedAt}:${Boolean(s.qa?.hasLog)}:${Boolean(s.review?.hasLog)}:${W.isAdmin()}:${data?.login}:${s.status === 'queued' ? s.error : ''}`;
  }

  function setReviewHidden(hidden) {
    // The iframe stays mounted on tab and rail navigation, so hiding it does not stop its microphone.
    if (hidden && !slots.review.hidden) {
      slots.review.querySelector('iframe')?.contentWindow?.postMessage('woodshed:review-hidden', window.location.origin);
    }
    slots.review.hidden = hidden;
  }

  let currentSession = null;
  function render() {
    if (!data) {
      document.getElementById('app').replaceChildren(h('p', { class: 'empty' }, loadError ? `Could not load sessions: ${loadError}` : 'Loading…'));
      return;
    }
    // Everyone has nothing to show without shared sessions, nor beside the one list of a console one person uses, so its
    // address opens Mine.
    if (onShared && oneList()) {
      window.history.replaceState(null, '', '/');
      readRoute();
    }
    // The person's own orchestrator opens on Home, which holds its conversation, unless a link asks for one of its tabs
    // (Home's own Chat · TUI · Terminal): its address keeps that ?tab whichever tab is picked after.
    const named = id && !EMBED && !tiles ? data.sessions.find((x) => x.id === id) : null;
    if (named && window.WoodshedHome.opensHome(named, { W, login: data.login, tab: new URLSearchParams(window.location.search).get('tab') })) {
      window.history.replaceState(null, '', '/home');
      readRoute();
    }
    layout();
    pruneTiles();
    const s = id ? data.sessions.find((x) => x.id === id) : null;
    currentSession = s || null;
    noteChanges();
    if (!EMBED) renderRail();
    // A tab's own page puts what it is in the pane: Shared's sessions on /all, New session on /, Home on /home.
    const tabPage = onMy || onShared || onHome;
    // A phone shows the rail as the page on / and /all; Home is a page of its own there, as a session's is.
    slots.shell.classList.toggle('is-launcher', onMy || onShared);
    slots.shell.classList.toggle('is-home', onHome);
    slots.shell.classList.toggle('is-new', onNew);
    slots.shell.classList.toggle('is-railless', railHidden);
    slots.shell.classList.toggle('is-tiled', tiled());
    renderPane(s, tabPage);
    if (EMBED) tellTab();
  }

  // The rail, drawn again on every refresh. A tile has none.
  function renderRail() {
    const logins = W.uniqueLogins(data.sessions.filter((x) => !W.isPrivate(x)).map((x) => x.assignee)).sort();
    const top = railHead(logins, W.latestPullChecks(railListing()));
    if (slots.rail.firstChild !== top) {
      if (slots.rail.firstChild !== slots.railBody) slots.rail.firstChild.remove();
      slots.rail.prepend(top);
    }
    // The list is its own scroller, and a new one starts at the top: it keeps the old one's place, or each refresh
    // would throw someone reading the reviews at the bottom back up. Another list (Mine or Everyone, a project, people
    // or a status picked) starts at the top: the old place means nothing in it. A hidden rail (⌘.) reads 0, so its
    // place is the last one read while it showed, put back once it shows again, below.
    const listKey = JSON.stringify([railMine(), railProject(), picked, !railMine() && narrow.matches ? railStatus() : 'all']);
    const oldList = slots.railBody.querySelector('.rail-list');
    if (slots.railListKey !== listKey) slots.railListTop = 0;
    else if (oldList?.getClientRects().length) slots.railListTop = oldList.scrollTop;
    slots.railListKey = listKey;
    slots.rail.classList.toggle('is-rows', railRows());
    slots.railBody.replaceChildren(...railBody());
    const railList = slots.railBody.querySelector('.rail-list');
    if (railList && slots.railListTop) {
      // The page putting the list back where it was is not someone scrolling: the hover card stays (railPeek).
      railList.dataset.restored = 'true';
      railList.scrollTop = slots.railListTop;
      // A list already at its end moves nothing and gets no scroll event: a later scroll is someone's.
      requestAnimationFrame(() => requestAnimationFrame(() => delete railList.dataset.restored));
    }
    // Measured once the list is back at its place, or the card would sit beside the card that was there at the top. The
    // open ⋯ menu the same: placed against its button where the list has been put back.
    syncCardMenu();
    syncPeek();
  }

  // The pane: New session, Everyone's sessions, one session's pane, or the tiles.
  function renderPane(s, tabPage) {
    slots.launch.hidden = !onMy;
    if (onMy) launcher.update(me);
    else launcher.stopDictating();
    if (onShared && !sharedHome) {
      sharedHome = W.createSharedHome({ onChange: () => refresh() });
      slots.home.append(sharedHome.el);
    }
    if (sharedHome) sharedHome.el.hidden = !onShared;
    if (home) {
      home.show(onHome);
      // Its list of sessions follows the rail's project filter: on Home the rail is Mine, so the list is too.
      home.update({ data, summary: homeSummary(), kept: fromLast, project: railProject() });
    }
    // On a phone the rail is the Shared page and the pane is hidden, so its cards are not built.
    if (onShared && !narrow.matches) sharedHome.update({ data, picked, project: railProject() });
    if (tiled()) return renderTiles();
    if (tileHost.shows()) {
      tileHost.clear();
      tileSent.clear();
    }
    renderTileChips();
    const key = bodyKey(s);
    if (slots.bodyKey !== key) {
      slots.bodyKey = key;
      // Someone else's private session gets the same words as an id that never existed.
      showBody(s, tabPage);
    }
    // Every agent's frame a running session has, kept as its own TUI was: a frame of an agent that stopped is dropped.
    agentPool.retain(data.sessions.flatMap((x) => [{ ...x, pickedAgent: null }, ...agentsOf(x).map((a) => ({ ...x, pickedAgent: a }))]));
    shellPool.retain(data.sessions);
    // The shell's terminal, made the first time its tab opens and dropped once the session stops.
    const hasShell = Boolean(shellKey(s));
    if (!hasShell) shellPool.hide();
    if (!s) {
      offerRenameOnce(null);
      slots.plain.hidden = true;
      slots.body.hidden = tabPage;
      slots.head.replaceChildren();
      renderMemory(null);
      renderKeyBar(null);
      messageBox.show(null);
      chat.show(null);
      setReviewHidden(true);
      slots.applog.hidden = true;
      watchAppLog(null);
      watchDiff(null);
      return;
    }
    openReviewWhenRunning(s);
    if (defaulted && !heldTab) tab = defaultView();
    // A tab the session cannot show falls back to TUI. Until this route's lookup answers, the session may be the kept
    // snapshot's (starting, where it now runs), so the tab asked for is held and tried again; once the answer is in,
    // the fallback stands and the remembered tab says TUI too when it was the one that could not show.
    // A failed lookup leaves the list as it was, so only a successful one confirms it (routeConfirmed).
    const wanted = heldTab && routeConfirmed ? heldTab : tab;
    const settled = SessionTabs.settle({ tab, held: heldTab, pending: !routeConfirmed, s, hasShell });
    ({ tab, held: heldTab } = settled);
    if (settled.fellBack) {
      fellBack = true;
      // The address keeps the link's ?tab (the entry's state says TUI shows), for the way back through sign-in.
      markEntry(new URL(window.location.href));
      // The memory is corrected only when it is what the session cannot show: a link's tab leaves it as it was,
      // and a remembered one is corrected however it was asked (the memory, or an entry stamped from it before a reload).
      if (SessionTabs.correctsMemory(tabMemory.asked(s.id, null, null), wanted)) tabMemory.remember(s.id, tab);
    }
    stampEntry();
    if (hasShell && tab === 'terminal') shellPool.show(s);
    const view = viewOf(s);
    slots.head.replaceChildren(paneBar(s, view));
    renderMemory(s);
    offerRenameOnce(s);
    renderKeyBar(s);
    // A phone's message box, for claude on the TUI tab; the Terminal tab's shell takes the keyboard straight in.
    // It types into the session's own agent: with another one shown, the phone writes to it on the Chat tab.
    messageBox.show(narrow.matches && s.status === 'running' && view === 'tui' && !shownAgent(s) ? s : null);
    chat.show(view === 'chat' ? chatView(s) : null);
    slots.body.hidden = view !== 'tui';
    slots.plain.hidden = tab !== 'terminal';
    setReviewHidden(tab !== 'review');
    slots.applog.hidden = tab !== 'applog';
    watchAppLog(s);
    watchDiff(s);
    // A running session's review is the shed's own page, served by its statusd and framed here; a stopped session's is
    // what it pushed.
    if (tab === 'review') {
      const mode = s.status === 'running' ? `shed:${s.id}` : `github:${s.id}`;
      if (slots.reviewMode !== mode) {
        slots.reviewMode = mode;
        slots.review.replaceChildren();
      }
      if (s.status === 'running') {
        // Made once: a refresh would drop the chat, the open asks and the scroll.
        if (!slots.review.firstChild) slots.review.append(h('iframe', {
          class: 'review-frame', src: `/review?session=claude-${s.id}&embed=1&woodshedProject=${encodeURIComponent(s.project || '')}`, title: `Review of ${s.title}`,
          // ⌘. and the palette's keys still work once a click put the focus in the review.
          onload: (e) => W.shell.bindFrame(e.target, { terminal: false }),
        }));
      } else {
        if (!slots.review.firstChild) renderReview(s);
        loadReview(s, false);
      }
    }
  }

  // The session's memory notice, in the console's own words: what happened, since when, and what to do. Red for a kill
  // or a session not answering, amber while it is only near its limit (designSystem/components/MemoryNotice).
  function renderMemory(s) {
    const m = s?.memory;
    slots.memory.hidden = !m?.said;
    if (!m?.said) return slots.memory.replaceChildren();
    const cut = m.said.indexOf(': ');
    const [head, rest] = cut > 0 ? [m.said.slice(0, cut), m.said.slice(cut + 2)] : [m.said, ''];
    slots.memory.className = `pane-notice ${m.word ? 'is-bad' : 'is-warn'}`;
    slots.memory.replaceChildren(
      h('p', { class: 'pane-notice-said' }, h('b', null, head), rest ? ` ${rest}` : '', m.at ? h('span', { class: 'pane-notice-when' }, ` · ${W.ago(m.at)}`) : null),
      m.next ? h('p', { class: 'pane-notice-next' }, m.next) : null,
    );
  }

  // A session started with a PR or branch and no prompt lands on the Review each time it is opened, once the machine is
  // up (until then it stays on its starting page), because the Review is what it was started for. A tab asked for in the
  // address is left alone, and so is a tab picked afterwards: this runs once per arrival.
  function openReviewWhenRunning(s) {
    if (!s.reviewOnly || !landOnReview || s.status !== 'running') return;
    landOnReview = false;
    defaulted = false;
    tab = 'review';
    tabMemory.remember(s.id, tab);
    const url = new URL(window.location.href);
    url.searchParams.delete('tab');
    markEntry(url);
  }

  // What the last answers were, in this tab, so a page load draws the rail at once and refreshes it after, rather than
  // showing Loading… first. Only this tab's, gone when it closes, and never anything the page did not already show.
  // Kept with whose it was, the login the page was served to, and drawn only for that same person: a tab someone else
  // signs into after a sign-out never shows the last one's private sessions. Sign out also clears it (common.js).
  const LAST_KEY = 'woodshed-last';
  const signedInAs = document.querySelector('meta[name="woodshed-login"]')?.content ?? null;
  // Until the first answer confirms it, the kept list is a guess: a first refresh that fails drops it.
  let fromLast = false;
  function readLast() {
    try {
      const last = JSON.parse(window.sessionStorage.getItem(LAST_KEY) || 'null');
      // Another login's (signed out in another browser tab, which ran no cleanup here) goes, unread.
      if (last && last.login !== signedInAs) window.sessionStorage.removeItem(LAST_KEY);
      if (!last?.data?.sessions || last.login !== signedInAs) return;
      ({ data, me, pulls } = { data: last.data, me: last.me ?? null, pulls: last.pulls ?? [] });
      fromLast = true;
    } catch {
      // A private window, or storage turned off: the page waits for its first answer.
    }
  }
  function keepLast() {
    if (W.signingOut() || restoring || EMBED) return;
    try {
      window.sessionStorage.setItem(LAST_KEY, JSON.stringify({ login: signedInAs, data, me, pulls }));
    } catch {
      // Full or refused: the next load just waits for its first answer.
    }
  }

  // An answer older than one already applied is dropped: it would put back a session's earlier state.
  const sessionLookups = SessionTabs.lookups();
  // Signed in as someone else in another browser tab since this page was drawn, as any of a refresh's answers says
  // (the session list, /api/my, the pull requests): nothing of theirs is drawn or kept under this page's login. What
  // was kept goes, nothing more is written, and the page loads again as them. @returns {boolean}  whether it did
  function accountChanged(...logins) {
    if (!logins.some((login) => SessionTabs.otherLogin(signedInAs, login))) return false;
    W.forgetSignedIn();
    window.location.reload();
    return true;
  }
  async function refresh() {
    // A tile reads nothing itself: the page around reads the list, and passes it in.
    if (EMBED) return toPageAround({ what: 'refresh' });
    const version = routeVersion;
    const lookup = sessionLookups.start();
    try {
      // My Woodshed's own answer is asked for on /, and once anywhere else, so moving to / has it already.
      // Asked again on every refresh while the setup card shows, so its databases row moves on whichever page is open.
      const askMe = onMy || !me || (railMine() && !W.setupDone(me));
      const answer = await Promise.all([W.fetchSessions(), askMe ? W.getJson('/api/my') : Promise.resolve(me)]);
      // A read started on the previous page must not confirm a session absent from its older list.
      if (version !== routeVersion) return;
      if (!sessionLookups.fresh(lookup)) {
        // A change the console pushed came after this read started: its list is older, but its /api/my is still news.
        if (askMe && answer[1] && !accountChanged(answer[1].login)) {
          me = answer[1];
          keepLast();
          render();
        }
        return;
      }
      if (accountChanged(answer[0]?.login, answer[1]?.login)) return;
      [data, me] = answer;
      routePending = false;
      routeConfirmed = true;
      // The rail's pull requests are best effort: GitHub being slow must not hold the page.
      if (railMine()) {
        W.getJson('/api/my/pulls').then((answer) => {
          if (accountChanged(answer?.login)) return;
          pulls = answer.pulls;
          keepLast();
          render();
        }, () => {});
      }
      loadError = null;
      fromLast = false;
      keepLast();
    } catch (err) {
      if (version !== routeVersion || sessionLookups.stale(lookup)) return;
      routePending = false;
      loadError = err.message;
      if (fromLast) {
        ({ data, me, pulls } = { data: null, me: null, pulls: [] });
        fromLast = false;
      }
    }
    render();
  }

  // The list as it changes, pushed by the console (console/liveSessions.mjs): the whole list as the stream opens, then
  // each change. Only while the tab shows: a hidden one holds no connection, which over HTTP/1 a browser has six of
  // for the console's every tab. Whatever the stream does, the poll goes on, every 30 s while it is open.
  let live = null;
  let liveOpen = false;
  // The list as the stream has sent it, which each patch applies to: what the console compared it with. A poll's
  // answer in between may be newer or older than a patch, so a patch is never applied to it.
  let liveList = null;
  let liveRefusedAt = -Infinity;
  function openLive() {
    if (EMBED || live || typeof window.EventSource !== 'function' || document.hidden || Date.now() - liveRefusedAt < LIVE_RETRY_MS) return;
    const stream = new window.EventSource('/api/sessions/live');
    live = stream;
    const take = (kind) => (event) => {
      if (live !== stream) return;
      let body;
      try {
        body = JSON.parse(event.data);
      } catch {
        return;
      }
      liveOpen = true;
      applyLive(kind, body);
    };
    stream.addEventListener('full', take('full'));
    stream.addEventListener('patch', take('patch'));
    // A session, or the person's command line, opening a tile here (woodshed-session show, console/pageLayout.mjs).
    stream.addEventListener('layout', (event) => {
      if (live !== stream) return;
      let body;
      try {
        body = JSON.parse(event.data);
      } catch {
        return;
      }
      applyLayout(body);
    });
    stream.addEventListener('error', () => {
      if (live !== stream) return;
      const wasOpen = liveOpen;
      liveOpen = false;
      liveList = null;
      // The poll was 30 s away while the stream carried the page: back to every 5 s from now.
      if (wasOpen) {
        clearTimeout(loopTimer);
        loopTimer = setTimeout(loop, REFRESH_MS);
      }
      // CONNECTING: the browser opens it again by itself. CLOSED: refused (signed out, an older console), so the poll
      // carries the page, and the stream is asked for again a minute later.
      if (stream.readyState === window.EventSource.CLOSED) {
        live = null;
        liveRefusedAt = Date.now();
      }
    });
  }
  // ---- a tile opened by one of the person's sessions, or their command line (console/pageLayout.mjs) ----
  // The console sends `layout` on this person's own stream: {request, caller, open, where, tab}. A page that shows
  // `caller` (in a tile, or alone) opens `open` beside, below or in place of it; with no caller, beside the focused
  // tile. A page that does not show the caller, or a phone, which never tiles, does nothing. Either way it answers, so
  // the verb can say whether any page showed it, and the person gets a note with Undo.
  const LAYOUT_SIDE = { beside: 'right', below: 'bottom' };
  const LAYOUT_TABS = new Set(['chat', 'tui', 'terminal', 'review']);
  const LAYOUT_WORDS = { beside: 'beside it', below: 'below it', replace: 'in its place' };
  // With no caller (the command line), the place is the focused tile's: the one the person is on.
  const LAYOUT_WORDS_HERE = { beside: 'beside this one', below: 'below this one', replace: 'in this one\u2019s place' };
  const LAYOUT_NOTE_MS = 8000;
  let layoutNote = null;
  let layoutNoteTimer = 0;
  function applyLayout({ request, caller = null, open, where = 'beside', tab = null } = {}) {
    const idRe = /^[0-9a-f]{8}$/;
    const answer = (shown) => W.postJson('/api/layout/ack', { request, shown }).catch(() => {});
    if (typeof request !== 'string' || !idRe.test(open ?? '') || (caller !== null && !idRe.test(caller)) || !LAYOUT_WORDS[where]) return;
    const before = currentTree();
    const target = caller ?? id;
    const showsTarget = Boolean(target) && (tiled() ? Tiles.has(tiles, target) : id === target);
    if (!canTile() || !showsTarget || open === target) return answer(false);
    const focusBefore = id;
    const next = { id: open, tab: LAYOUT_TABS.has(tab) ? tab : null };
    let tree = before;
    // Already a tile: it moves to where it was asked for, on the tab asked for. Its frame is kept (tileHost.js), so a
    // tab asked for is put in its address below.
    const was = Tiles.leaves(tree).find((l) => l.id === open);
    if (was) tree = Tiles.remove(tree, open);
    if (where === 'replace') tree = Tiles.replace(tree, target, next);
    else {
      // A fifth tile: never the one it goes beside, nor the one the person is on.
      const gone = layoutToReplace(tree, target, focusBefore);
      tree = Tiles.split(gone ? Tiles.remove(tree, gone) : tree, target, next, LAYOUT_SIDE[where]);
    }
    // The person's own focus stays where it was, unless the tile it was on went.
    const focus = Tiles.has(tree, focusBefore) ? focusBefore : open;
    // One session left (a replace of the only one): its address has no tiles, so its tab is remembered, as ⤢ does.
    if (Tiles.leaves(tree).length === 1 && next.tab) tabMemory.remember(open, next.tab);
    setLayout(tree, focus);
    const frame = was && next.tab && was.tab !== next.tab ? tileHost.frameOf(open) : null;
    if (frame) frame.src = `/s/${open}?${new URLSearchParams({ embed: 'pane', tab: next.tab })}`;
    noteLayout(`${caller ? titleOf(caller) : 'Your command line'} opened ${titleOf(open)} ${(caller ? LAYOUT_WORDS : LAYOUT_WORDS_HERE)[where]}`,
      () => setLayout(before, Tiles.has(before, focusBefore) ? focusBefore : Tiles.ids(before)[0]));
    return answer(true);
  }
  // As tileToReplace, keeping the focused tile too: four tiles is the most, and a fifth takes the place of the one that
  // went longest without focus. @returns {string|null}
  function layoutToReplace(tree, keep, focused) {
    if (Tiles.leaves(tree).length < Tiles.MAX_TILES) return null;
    const gone = Tiles.stalest(tree, { ...tileFocusedAt, [focused]: Infinity }, keep);
    if (gone) W.shell.toast(`Replaced \u201c${titleOf(gone)}\u201d: four tiles is the most, and it went longest without focus`, { ms: 6000 });
    return gone;
  }
  // A page going away, for good or into the back-forward cache, lets go of its stream, so the console never counts it as
  // an open page (pageLayout.mjs). The loop opens it again on a page brought back.
  window.addEventListener('pagehide', () => { if (!EMBED) closeLive(); });
  // A toast with Undo (designSystem/components/LayoutNote): Undo puts the tiles back as they were before it.
  function noteLayout(text, undo) {
    layoutNote ??= document.body.appendChild(h('div', { class: 'toast layout-note', role: 'status', hidden: true }));
    const undoButton = h('button', { type: 'button', class: 'layout-note-undo', onclick: () => { hide(); undo(); } }, 'Undo');
    const hide = () => { clearTimeout(layoutNoteTimer); layoutNote.hidden = true; };
    layoutNote.replaceChildren(h('span', null, text), ' · ', undoButton);
    layoutNote.hidden = false;
    clearTimeout(layoutNoteTimer);
    layoutNoteTimer = setTimeout(hide, LAYOUT_NOTE_MS);
  }
  function closeLive() {
    live?.close();
    live = null;
    liveOpen = false;
    liveList = null;
  }
  // Drawn once per frame however many changes came in it.
  let liveFrame = 0;
  function applyLive(kind, body) {
    // Until the page's own first answer, the list it would patch is a guess (readLast) or nothing: the poll comes first.
    if (accountChanged(body.login ?? body.top?.login)) return;
    if (kind === 'full') liveList = body;
    else if (liveList) liveList = SessionTabs.withPatch(liveList, body);
    else return;
    if (!data || !routeConfirmed) return;
    // Newer than any poll still out: that answer, when it lands, is dropped (sessionLookups).
    sessionLookups.fresh(sessionLookups.start());
    data = W.sessionsAnswer(structuredClone(liveList));
    keepLast();
    if (liveFrame) return;
    liveFrame = window.requestAnimationFrame(() => {
      liveFrame = 0;
      render();
    });
  }
  // A deploy changed the console under this page, which still runs the scripts it loaded (server.mjs, shellVersion): it
  // loads again the moment no one looks at it, hidden behind another browser tab or app, so nothing read or typed goes
  // from under anyone. It comes back as it was left: the address and its history entry keep the session and its tab,
  // sessionStorage the drafts. Once for each version, so a console answering two (two servers mid-deploy) never has it
  // load over and over (sessionTabs.cjs, reloadFor).
  const PAGE_VERSION = document.querySelector('meta[name="woodshed-page"]')?.content || null;
  function reloadOutdated() {
    let storage;
    try {
      storage = window.sessionStorage;
    } catch {
      return false;
    }
    const now = { embed: EMBED, hidden: document.hidden, page: PAGE_VERSION, served: W.servedPage() };
    if (!SessionTabs.reloadFor(storage, now)) return false;
    console.info('woodshed: the console was updated, loading the page again');
    window.location.reload();
    return true;
  }

  document.addEventListener('visibilitychange', () => {
    if (EMBED) return;
    if (document.hidden) {
      closeLive();
      reloadOutdated();
      return;
    }
    openLive();
    // What changed while it was hidden.
    loop();
  });

  // One loop for the page's life, whichever of its pages shows; a move refreshes at once besides.
  let loopTimer = null;
  async function loop() {
    if (EMBED) return;
    clearTimeout(loopTimer);
    await refresh();
    if (reloadOutdated()) return;
    openLive();
    // Any tile starting counts as the session shown would.
    const shown = tiled() ? Tiles.ids(tiles).map((tid) => data?.sessions.find((x) => x.id === tid)) : [currentSession];
    const waiting = shown.some((x) => x?.status === 'starting' || x?.status === 'queued');
    loopTimer = setTimeout(loop, waiting ? STARTING_REFRESH_MS : liveOpen ? LIVE_REFRESH_MS : REFRESH_MS);
  }
  if (!EMBED) readLast();
  if (data) render();
  loop();
  window.addEventListener('woodshed:me', render);
})();
