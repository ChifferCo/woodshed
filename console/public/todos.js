// The Todos drawer (todos.mjs, todosApi.mjs): the person's todos and the team's, over any page of the console, opened
// from the Todos button at the rail's foot or with T (keys.cjs, read by shell.js). A todo is a line, an owner and its links; Start
// session starts a private session on it, and the sessions started from it show on it with their status word, so the
// todo is where its work is followed. A todo whose session's pull request merged is ticked by the console.
//
// It keeps nothing of its own: every change goes to the console, and the drawer draws what the console answered.
(function () {
  const W = window.Woodshed;
  if (!W) return;
  const { h, getJson, postJson, notify } = W;

  const URL_RE = /^https?:\/\/\S+$/;
  const POLL_MS = 10_000;
  const COUNT_MS = 60_000;

  const state = {
    open: false,
    scope: 'mine',
    todos: [],
    loaded: false,
    error: null,
    picked: null, // a todo's id: its detail in place of the list
    starting: null, // a todo's id: Start session's form in place of its detail
    showDone: false,
    projects: null,
    agents: null,
  };
  let count = 0;
  let pollTimer = null;
  const buttons = new Set();

  // ---- the button at the rail's foot ----

  function todosButton() {
    const countEl = h('span', { class: 'todos-count' });
    const btn = h('button', {
      type: 'button', class: 'todos-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
      title: 'Todos (T)', 'data-hint': 'Todos (T)', onclick: () => toggle(),
    }, 'Todos', countEl);
    btn.countEl = countEl;
    buttons.add(btn);
    paintCount();
    return btn;
  }

  function paintCount() {
    for (const b of buttons) {
      b.countEl.textContent = count ? String(count) : '';
      b.countEl.hidden = !count;
      b.setAttribute('aria-expanded', String(state.open));
      b.setAttribute('aria-label', count ? `Todos, ${count} open` : 'Todos');
    }
  }

  async function refreshCount() {
    try {
      const { todos } = await getJson('/api/my/todos?scope=mine');
      count = todos.filter((t) => !t.doneAt).length;
      paintCount();
    } catch {
      // A console without todos, or a blip: the button keeps its last count.
    }
  }

  // ---- the drawer ----

  const body = h('div', { class: 'todos-body' });
  const scopeSwitch = h('div', { class: 'todos-scope', role: 'group', 'aria-label': 'Whose todos' },
    [['mine', 'Mine'], ['team', 'Team']].map(([key, label]) => h('button', {
      type: 'button', 'data-scope': key, 'aria-pressed': String(state.scope === key),
      onclick: () => { state.scope = key; state.picked = null; state.starting = null; load(); },
    }, label)));
  const drawer = h('aside', { class: 'todos-drawer', role: 'dialog', 'aria-label': 'Todos', hidden: true },
    h('div', { class: 'todos-head' },
      h('h2', { class: 'todos-title' }, 'Todos'),
      scopeSwitch,
      h('span', { class: 'todos-gap' }),
      h('button', { type: 'button', class: 'todos-close', 'aria-label': 'Close the todos', title: 'Close (Esc)', onclick: () => toggle(false) }, '✕')),
    body);

  function mount() {
    if (!drawer.isConnected) document.body.append(drawer);
  }

  function toggle(on = !state.open) {
    state.open = on;
    mount();
    drawer.hidden = !on;
    paintCount();
    clearInterval(pollTimer);
    if (on) {
      load();
      pollTimer = setInterval(() => { if (!document.hidden && !state.starting) load({ quiet: true }); }, POLL_MS);
      setTimeout(() => body.querySelector('.todos-add input')?.focus(), 0);
    }
  }

  /** Opens the drawer on one todo: a rail card's todo line, or `?todo=<id>` in a link. Mine or Team, whichever has it. */
  async function openTodo(id) {
    try {
      const todo = await getJson(`/api/my/todos/${id}`);
      state.scope = todo.owner === null ? 'team' : 'mine';
    } catch {
      // Gone, or not the person's: the drawer opens on its list, which does not have it.
    }
    state.picked = id;
    state.starting = null;
    toggle(true);
  }

  async function load({ quiet = false } = {}) {
    try {
      const { todos } = await getJson(`/api/my/todos?scope=${state.scope}`);
      state.todos = todos;
      state.error = null;
      if (state.scope === 'mine') {
        count = todos.filter((t) => !t.doneAt).length;
        paintCount();
      }
    } catch (err) {
      state.error = err.message;
    }
    state.loaded = true;
    if (!quiet || !drawer.contains(document.activeElement) || document.activeElement === document.body) render();
    else render({ keepFocus: true });
  }

  function render({ keepFocus = false } = {}) {
    for (const b of scopeSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope));
    const focused = keepFocus ? document.activeElement : null;
    // Typing in a box is never lost to a poll: the poll draws again only when nothing in the drawer has the focus.
    if (focused && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA') && drawer.contains(focused)) return;
    const picked = state.picked && state.todos.find((t) => t.id === state.picked);
    if (state.picked && !picked && state.loaded) state.picked = null;
    // What is typed in a box (a step, a link, a new todo) outlives the redraw a save of another field brings: the
    // boxes carry `data-draft`, and the one with the focus keeps it, caret and all.
    const drafts = {};
    for (const el of body.querySelectorAll('[data-draft]')) if (el.value) drafts[el.dataset.draft] = el.value;
    const was = document.activeElement?.dataset?.draft ?? null;
    // A url box has no caret (selectionStart is null, and setSelectionRange throws): only a text box keeps one.
    const caret = was && typeof document.activeElement.selectionStart === 'number' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    body.replaceChildren(...(picked ? (state.starting === picked.id ? startForm(picked) : detail(picked)) : listView()).flat(Infinity).filter(Boolean));
    for (const el of body.querySelectorAll('[data-draft]')) {
      if (drafts[el.dataset.draft] && !el.value) el.value = drafts[el.dataset.draft];
      if (el.dataset.draft === was) {
        el.focus();
        if (caret) el.setSelectionRange?.(caret[0], caret[1]);
      }
    }
  }

  // ---- the list ----

  function listView() {
    if (!state.loaded) return [h('p', { class: 'todos-note' }, 'Loading…')];
    const open = state.todos.filter((t) => !t.doneAt);
    const started = open.filter((t) => t.sessions.length);
    const todo = open.filter((t) => !t.sessions.length);
    const done = state.todos.filter((t) => t.doneAt);
    return [
      addBox(),
      state.error && h('p', { class: 'form-error', role: 'alert' }, state.error),
      !open.length && !done.length && h('p', { class: 'todos-note' }, state.scope === 'mine'
        ? 'Nothing on your list. Add a line above, or paste a link to an issue, a Slack thread or a Notion page.'
        : 'No team todos. A todo handed to the team waits here for someone to take it.'),
      started.length > 0 && group('Started', started),
      todo.length > 0 && group('To do', todo),
      done.length > 0 && h('button', {
        type: 'button', class: 'todos-fold', 'aria-expanded': String(state.showDone),
        onclick: () => { state.showDone = !state.showDone; render(); },
      }, `${state.showDone ? '▾' : '▸'} Done · ${done.length}`),
      state.showDone && done.length > 0 && h('div', { class: 'todos-list' }, done.map(row)),
    ].filter(Boolean);
  }

  function group(label, todos) {
    return [h('div', { class: 'todos-group' }, `${label} · ${todos.length}`), h('div', { class: 'todos-list' }, todos.map(row))];
  }

  function addBox() {
    const input = h('input', {
      type: 'text', class: 'field', maxlength: '2000', autocomplete: 'off', 'aria-label': 'Add a todo', 'data-draft': `add:${state.scope}`,
      placeholder: state.scope === 'team' ? 'Add a todo for the team' : 'Add a todo, or paste a Slack, Notion or GitHub link',
    });
    const form = h('form', { class: 'todos-add' }, input);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      // A pasted link alone becomes the todo's link, titled by what the link says it is until it is renamed.
      const link = URL_RE.test(text) ? text : null;
      try {
        // A title made from a link's path may run past the 300 a title holds: the link's host is title enough then.
        const made = link ? linkTitle(link) : text;
        await postJson('/api/my/todos', {
          title: link && made.length > 300 ? new URL(link).host : made,
          links: link ? [link] : [],
          ...(state.scope === 'team' ? { owner: null } : {}),
        });
        input.value = '';
        await load();
        body.querySelector('.todos-add input')?.focus();
      } catch (err) {
        input.disabled = false;
        notify(`Not added: ${err.message}`, { ms: 6000 });
      }
    });
    return form;
  }

  function linkTitle(url) {
    try {
      const u = new URL(url);
      const gh = /^\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(u.pathname);
      if (u.host === 'github.com' && gh) return `${gh[2] === 'pull' ? 'Pull request' : 'Issue'} ${gh[1]} #${gh[3]}`;
      if (u.host.endsWith('.slack.com')) return 'A Slack thread';
      if (/notion\.(so|site|com)$/.test(u.host)) {
        const words = decodeURIComponent(u.pathname.split('/').pop() || '').replace(/-?[0-9a-f]{32}$/, '').replace(/-/g, ' ').trim();
        return words || 'A Notion page';
      }
      return u.host + u.pathname.replace(/\/$/, '');
    } catch {
      return url;
    }
  }

  function row(t) {
    const done = Boolean(t.doneAt);
    return h('div', { class: `todo-row${done ? ' is-done' : ''}` },
      doneBox(t),
      h('div', { class: 'todo-main' },
        h('button', { type: 'button', class: 'todo-name', onclick: () => { state.picked = t.id; render(); } }, t.title),
        linkChips(t),
        metaLine(t),
        t.sessionViews?.length > 0 && h('div', { class: 'todo-sessions' }, t.sessionViews.map(sessionRow)),
        !done && actions(t)));
  }

  function doneBox(t) {
    return h('input', {
      type: 'checkbox', class: 'todo-check', checked: Boolean(t.doneAt), 'aria-label': t.doneAt ? `Open ${t.title} again` : `Mark ${t.title} done`,
      onchange: (e) => act(t, 'done', { done: e.target.checked }, e.target.checked ? 'Done' : 'Opened again'),
    });
  }

  function linkChips(t) {
    if (!t.links.length) return null;
    return h('div', { class: 'todo-links' }, t.links.map((l) => h('a', {
      class: `todo-link is-${l.kind}`, href: l.url, target: '_blank', rel: 'noopener noreferrer', title: l.url,
    }, `${l.label} ↗`)));
  }

  function metaLine(t) {
    const parts = [];
    if (t.project) parts.push(t.project);
    if (t.owner === null) parts.push('nobody has it');
    else if (state.scope === 'team') parts.push(W.personText(t.owner));
    if (t.createdBy && t.createdBy !== t.owner) parts.push(`from ${W.personText(t.createdBy)}`);
    const steps = t.steps.length ? `${t.steps.filter((s) => s.done).length} of ${t.steps.length} steps` : null;
    if (steps) parts.push(steps);
    parts.push(t.doneAt ? `done ${W.ago(new Date(t.doneAt).toISOString())}` : W.ago(new Date(t.createdAt).toISOString()));
    return h('div', { class: 'todo-meta' }, parts.join(' · '));
  }

  function sessionRow(s) {
    const st = W.displayStatus(s);
    const pr = (s.prs ?? []).at(-1);
    return h('div', { class: 'todo-session' },
      h('span', { class: `status is-${st.key}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('b', null, st.word.charAt(0).toUpperCase() + st.word.slice(1))),
      h('a', { class: 'todo-session-name', href: `/s/${s.id}`, onclick: () => toggle(false) }, s.title),
      pr && h('a', { class: 'todo-session-pr', href: pr.url, target: '_blank', rel: 'noopener noreferrer' }, `#${pr.url.split('/').pop()}${pr.pr?.state === 'merged' ? ' ✓' : ''}`),
      h('a', { class: 'btn btn-plain btn-sm', href: `/s/${s.id}`, onclick: () => toggle(false) }, st.key === 'needs-you' ? 'Answer' : 'Open'));
  }

  function actions(t) {
    return h('div', { class: 'todo-actions' },
      h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => { state.picked = t.id; state.starting = t.id; render(); } },
        t.sessions.length ? 'Start another session' : 'Start session'),
      t.owner === null
        ? h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => act(t, 'take', {}, 'Yours now') }, 'Take it')
        : h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => handOver(t) }, 'Hand over…'));
  }

  /** @returns {Promise<boolean>}  whether the console took the change */
  async function act(t, action, payload, done, { before = null } = {}) {
    let ok = true;
    try {
      await postJson(`/api/my/todos/${t.id}${action ? `/${action}` : ''}`, payload);
      if (done) notify(done);
      // What was typed for it is done with: the redraw puts back no draft of it.
      before?.();
    } catch (err) {
      ok = false;
      notify(`Not changed: ${err.message}`, { ms: 6000 });
    }
    await load();
    return ok;
  }

  async function handOver(t) {
    const to = await W.askText({ title: 'Hand over this todo', label: 'To whom: their GitHub handle, or "team" for anyone to take', goLabel: 'Hand over', maxLength: 40, mono: true });
    if (to === null || to === undefined) return;
    const who = String(to).trim().replace(/^@/, '');
    if (!who) return;
    const team = who.toLowerCase() === 'team';
    await act(t, 'hand-over', { to: team ? null : who }, team ? 'Handed to the team' : `Handed to @${who}`);
    if (state.picked === t.id) state.picked = null;
    render();
  }

  // ---- one todo ----

  function detail(t) {
    const done = Boolean(t.doneAt);
    const title = h('input', { type: 'text', class: 'field todo-edit-title', value: t.title, maxlength: '300', 'aria-label': 'Title' });
    const notes = h('textarea', { class: 'field todo-edit-notes', rows: '3', maxlength: '4000', placeholder: 'Notes', 'aria-label': 'Notes' });
    notes.value = t.notes || '';
    const save = async () => {
      const patch = {};
      if (title.value.trim() && title.value.trim() !== t.title) patch.title = title.value;
      if (notes.value !== (t.notes || '')) patch.notes = notes.value;
      if (Object.keys(patch).length) await act(t, '', patch, 'Saved');
    };
    title.addEventListener('change', save);
    notes.addEventListener('change', save);
    const stepInput = h('input', { type: 'text', class: 'field', maxlength: '500', placeholder: 'Add a step', 'aria-label': 'Add a step', 'data-draft': `step:${t.id}` });
    const stepForm = h('form', { class: 'todo-step-add' }, stepInput);
    stepForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!stepInput.value.trim()) return;
      act(t, '', { steps: [...t.steps, { text: stepInput.value }] }, null, { before: () => { stepInput.value = ''; } });
    });
    const linkInput = h('input', { type: 'url', class: 'field', maxlength: '2000', placeholder: 'Link an issue, a Slack thread, a Notion page…', 'aria-label': 'Add a link', 'data-draft': `link:${t.id}` });
    const linkForm = h('form', { class: 'todo-step-add' }, linkInput);
    linkForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (linkInput.value.trim()) act(t, 'links', { url: linkInput.value.trim() }, 'Linked', { before: () => { linkInput.value = ''; } });
    });
    return [
      h('button', { type: 'button', class: 'todos-back', onclick: () => { state.picked = null; render(); } }, '‹ All todos'),
      h('div', { class: 'todo-detail-head' }, doneBox(t), title),
      metaLine(t),
      notes,
      h('div', { class: 'todos-group' }, 'Sessions'),
      t.sessionViews?.length
        ? h('div', { class: 'todo-sessions' }, t.sessionViews.map(sessionRow))
        : h('p', { class: 'todos-note' }, t.sessions.length ? 'Its sessions are gone, or not yours to see.' : 'None yet. Start session opens one on this todo and its links.'),
      !done && h('div', { class: 'todo-actions' },
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => { state.starting = t.id; render(); } }, t.sessions.length ? 'Start another session' : 'Start session')),
      h('div', { class: 'todos-group' }, 'Steps'),
      t.steps.length > 0 && h('div', { class: 'todo-steps' }, t.steps.map((s, i) => h('label', { class: `todo-step${s.done ? ' is-done' : ''}` },
        h('input', { type: 'checkbox', checked: s.done, onchange: (e) => act(t, '', { steps: t.steps.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)) }) }),
        h('span', null, s.text)))),
      stepForm,
      h('div', { class: 'todos-group' }, 'Linked'),
      t.links.length > 0 && h('div', { class: 'todo-linked' }, t.links.map((l) => h('div', { class: 'todo-linked-row' },
        h('span', { class: 'todo-kind' }, l.kind === 'web' ? 'LINK' : l.kind.toUpperCase()),
        h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.label} ↗`),
        h('button', { type: 'button', class: 'todo-unlink', 'aria-label': `Remove ${l.label}`, title: 'Remove the link', onclick: () => act(t, 'links/remove', { url: l.url }) }, '✕')))),
      linkForm,
      h('div', { class: 'todos-group' }, 'History'),
      h('div', { class: 'todo-history' }, [...t.history].reverse().map((e) => h('div', null, `${W.ago(new Date(e.at).toISOString())} · ${e.by ? W.personText(e.by) : 'Woodshed'} ${e.what}`))),
      h('div', { class: 'todo-actions todo-foot' },
        t.owner === null
          ? h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => act(t, 'take', {}, 'Yours now') }, 'Take it')
          : h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => handOver(t) }, 'Hand over…'),
        h('button', {
          type: 'button', class: 'btn btn-quiet btn-sm', onclick: async () => {
            if (!window.confirm(`Delete "${t.title}"? Its sessions keep running.`)) return;
            state.picked = null;
            await act(t, 'remove', {}, 'Deleted');
          },
        }, 'Delete')),
    ].filter(Boolean);
  }

  // ---- Start session ----

  async function startChoices() {
    // A failed read is not kept: the form says so and starts nothing, and the next Start session asks again.
    if (!state.projects) {
      try {
        state.projects = await getJson('/api/my/projects');
      } catch (err) {
        return { error: `Your repos could not be read: ${err.message}` };
      }
    }
    if (!state.agents) {
      const A = window.WoodshedAgents;
      try {
        const me = await getJson('/api/my');
        const ids = A ? A.AGENT_IDS.filter((id) => (me?.agents ? me.agents[id] : ['claude', 'codex'].includes(id))) : ['claude'];
        state.agents = (ids.length ? ids : ['claude']).map((id) => [id, A ? A.agent(id).name : id]);
      } catch {
        state.agents = [['claude', 'Claude']];
      }
    }
  }

  function startForm(t) {
    const project = h('select', { class: 'field', 'aria-label': 'Repo' });
    const agent = h('select', { class: 'field', 'aria-label': 'Agent' });
    const prompt = h('textarea', { class: 'field', rows: '5', maxlength: '20000', placeholder: `Leave empty to start on "${t.title}", its notes, open steps and links` });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const go = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Start');
    const form = h('form', { class: 'todo-start' },
      h('button', { type: 'button', class: 'todos-back', onclick: () => { state.starting = null; render(); } }, '‹ Back'),
      h('h3', { class: 'todo-start-title' }, 'Start a session on this todo'),
      h('p', { class: 'todos-note' }, t.title),
      h('div', { class: 'todo-start-row' },
        h('label', { class: 'field-label' }, h('span', null, 'Repo'), project),
        h('label', { class: 'field-label' }, h('span', null, 'Agent'), agent)),
      h('label', { class: 'field-label' }, h('span', null, 'Prompt'), prompt),
      t.links.length > 0 && h('p', { class: 'todos-note' }, `The session is told how to read ${t.links.length === 1 ? 'its link' : `its ${t.links.length} links`}. When its pull request merges, this todo is ticked.`),
      error,
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { state.starting = null; render(); } }, 'Cancel'), go));
    go.disabled = true;
    startChoices().then((failed) => {
      if (failed?.error) {
        error.hidden = false;
        error.textContent = failed.error;
        return;
      }
      const projects = state.projects.projects ?? [];
      if (!projects.length) {
        error.hidden = false;
        error.textContent = 'You can start sessions on no repo of this console.';
        return;
      }
      go.disabled = false;
      const pick = t.project || state.projects.defaultProject;
      project.replaceChildren(...projects.map((p) => h('option', { value: p.name, selected: p.name === pick }, p.name)));
      project.disabled = projects.length < 2;
      agent.replaceChildren(...state.agents.map(([id, name]) => h('option', { value: id }, name)));
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      go.disabled = true;
      go.textContent = 'Starting…';
      error.hidden = true;
      try {
        const answer = await postJson(`/api/my/todos/${t.id}/start`, { project: project.value || undefined, agent: agent.value || undefined, prompt: prompt.value });
        notify('Starting the session');
        state.starting = null;
        toggle(false);
        window.location.assign(`/s/${answer.session.id}`);
      } catch (err) {
        go.disabled = false;
        go.textContent = 'Start';
        error.hidden = false;
        error.textContent = err.message;
      }
    });
    return [form];
  }

  // ---- keys and links ----

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.open && !document.querySelector('dialog[open]')) {
      toggle(false);
    }
  });

  const asked = new URLSearchParams(window.location.search).get('todo');
  if (/^[0-9a-f]{8}$/.test(asked ?? '')) setTimeout(() => openTodo(asked), 0);
  refreshCount();
  setInterval(() => { if (!document.hidden && !state.open) refreshCount(); }, COUNT_MS);

  Object.assign(W, { todosButton, openTodo, toggleTodos: toggle });
})();
