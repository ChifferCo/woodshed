// New session on My Woodshed, after the shed's launcher: the project (on a console with more than one), a prompt, an
// optional name and issue, PR or branch,
// claude's model, effort and permission mode, files attached (the paperclip, a paste or a drop), and the repo's
// skills on `/`. The session it starts is private to whoever is signed in and
// runs on their own Claude token or Codex sign-in, or their own Grok Build or OpenCode sign-in
// (shared/agents.cjs), so without one the form says where to save it instead. Built once and kept
// across the page's refreshes, so nothing typed into it is lost, and its prompt and branch are kept in the browser tab
// for when you leave for another page and come back.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;

  // The values the console accepts (MODELS, EFFORTS and PERMISSION_MODES in sessions.mjs), first the default.
  const MODELS = [['', 'default', 'Claude’s own default'], ['opus', 'opus', 'Most capable'], ['sonnet', 'sonnet', 'Balanced, faster'],
    ['haiku', 'haiku', 'Smallest and quickest'], ['fable', 'fable', 'Newest generation']];
  const EFFORTS = [['', 'default'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']];
  // Every agent a session can run (shared/agents.cjs), in its order: the two the team's key can run, then the ones that
  // run on your own sign-in alone.
  const A = window.WoodshedAgents;
  const AGENT_WORDS = {
    claude: 'Claude Code, on your Claude plan', codex: 'OpenAI Codex, on your Codex sign-in or the team key',
    grok: 'Grok Build, on your own xAI sign-in', opencode: 'OpenCode, on the providers you signed in to',
    antigravity: 'Antigravity CLI, on your Google plan or the team key',
  };
  // Where New session keeps what is typed into it until it starts (KEPT_KEYS in common.js drops it at sign-out).
  const DRAFT_KEY = 'woodshed-new-session-draft';
  const AGENTS = A.AGENT_IDS.map((id) => [id, A.agent(id).name, AGENT_WORDS[id] ?? A.agent(id).product]);
  // What each permission mode does, in an agent that is not Claude Code or Codex (the entrypoint's mapping onto its flags).
  const OWN_MODE_WORDS = {
    auto: 'Works unattended, without asking', acceptEdits: 'Edits freely, asks before commands', plan: 'Plans only, changes nothing',
    default: 'The agent\u2019s own approval rules',
  };
  const ownModes = (id) => A.agent(id).permissionModes.map((m) => [m, m, A.agent(id).modeWords?.[m] ?? OWN_MODE_WORDS[m]]);
  const ownEfforts = (id) => (A.agent(id).efforts ?? ['']).map((e) => [e, e || 'default']);
  // What a session of that agent runs on, for the line under Start.
  const RUNS_ON = { claude: 'Claude plan', codex: 'Codex sign-in or the team key', antigravity: 'Antigravity sign-in or the team key' };
  const runsOn = (id) => RUNS_ON[id] ?? `own ${A.agent(id).product} sign-in`;
  // The same, short, for the agent's card on New session.
  const CARD_LINES = { claude: 'Your Claude plan', codex: 'Your sign-in or the team key', antigravity: 'Your Google plan or the team key' };
  const cardLine = (id) => CARD_LINES[id] ?? `Your ${A.agent(id).product} sign-in`;
  // Codex's models and efforts are OpenAI's catalog's, as the console reads it for you (GET /api/my/codex-models,
  // codexModels.mjs); its permission modes are CODEX_PERMISSION_MODES in sessions.mjs.
  const CODEX_MODES = [['auto', 'auto', 'Works unattended; asks when the model decides to'], ['plan', 'plan', 'Read-only, changes nothing'],
    ['default', 'default', 'Codex\u2019s own approval policy']];
  const MODES = [['auto', 'auto', 'Works unattended; refuses what looks risky'], ['acceptEdits', 'acceptEdits', 'Edits freely, asks before commands'],
    ['plan', 'plan', 'Plans only, changes nothing'], ['default', 'default', 'Asks before every tool']];

  // Antigravity CLI's built-in models, as agy names them for --model: shown until the console's live list (below) arrives.
  const ANTIGRAVITY_MODELS = [['', 'default', 'Antigravity\u2019s own default'], ['gemini-3.1-pro-low', 'gemini-3.1-pro-low', 'Gemini 3.1 Pro, low reasoning'],
    ['gemini-3.1-pro-high', 'gemini-3.1-pro-high', 'Gemini 3.1 Pro, high reasoning'], ['gemini-3-flash', 'gemini-3-flash', 'Gemini 3 Flash, fastest']];
  // For + Another agent on a session's pane bar (session.js), which offers the same choices.
  W.agentChoices = { AGENTS, MODELS, EFFORTS, MODES, CODEX_MODES };

  // New session's agent, as choice cards (designSystem/components/ChoiceCards): every agent stays shown, each saying what
  // it runs on and, in mono under it, the model, effort and permissions it would start with; one with no sign-in saved is
  // disabled with where to save it. `onPick` hears a person's pick.
  function createAgentCards(onPick) {
    let value = AGENTS[0][0];
    const cards = new Map(AGENTS.map(([id, name, title]) => {
      const input = h('input', { id: `l-agent-${id}`, type: 'radio', name: 'l-agent', value: id, 'aria-describedby': `l-agent-${id}-line`,
        onchange: () => { value = id; paint(); onPick(id); } });
      const line = h('span', { class: 'choice-line', id: `l-agent-${id}-line` });
      const meta = h('span', { class: 'choice-meta', id: `l-agent-${id}-meta` }, 'default \u00b7 auto');
      const card = h('label', { class: 'choice-card', for: `l-agent-${id}`, title },
        input, h('span', { class: 'radio', 'aria-hidden': 'true' }), h('span', { class: 'choice-title' }, name), line, meta);
      return [id, { card, input, line, meta }];
    }));
    function paint() {
      for (const [id, c] of cards) {
        c.input.checked = id === value;
        c.card.classList.toggle('is-on', id === value);
        c.card.classList.toggle('is-off', c.input.disabled);
        c.meta.hidden = c.input.disabled;
        c.input.setAttribute('aria-describedby', c.input.disabled ? `l-agent-${id}-line` : `l-agent-${id}-line l-agent-${id}-meta`);
        // Drawn again only when the agent's availability changed, so a focused link keeps its focus.
        if (c.off === c.input.disabled) continue;
        c.off = c.input.disabled;
        c.line.replaceChildren(...(c.input.disabled
          ? [h('a', { href: `/settings#${id}`, 'aria-label': `Sign in on My settings for ${A.agent(id).product}` }, 'Sign in on My settings')]
          : [cardLine(id)]));
      }
    }
    paint();
    return {
      el: h('fieldset', { class: 'choice-set lagents' }, h('legend', { class: 'field-label' }, 'Agent'),
        h('div', { class: 'choice-cards' }, [...cards.values()].map((c) => c.card))),
      get value() { return value; },
      set value(id) { value = id; paint(); },
      /** @returns {string[]}  the agents a session can start on now, in their order */
      get offered() { return [...cards].filter(([, c]) => !c.input.disabled).map(([id]) => id); },
      /** What the agent would start with, on its card, its parts `opus (saved)`, `high`, `auto`, each kept whole where it fits. */
      settings(id, parts) {
        cards.get(id).meta.replaceChildren(...parts.flatMap((p, i) => [...(i ? [' \u00b7 '] : []), h('span', null, p)]));
      },
      /** Which agents have what they run on: the rest stay shown, disabled, saying where to save it. */
      offer(ids) {
        for (const [id, c] of cards) c.input.disabled = !ids.includes(id);
        paint();
      },
    };
  }

  function select(id, options) {
    return h('select', { id, class: 'field' }, options.map(([value, label, title]) => h('option', { value, title }, label)));
  }

  const MAX_ATTACH = 8;
  // How long New session's Work on keeps a project's open pull requests before asking the console again.
  const PULLS_FRESH_MS = 60_000;
  const MAX_ATTACH_MB = 25;
  const MAX_TOTAL_MB = 40;

  function megabytes(bytes) {
    return (bytes / 1024 / 1024).toFixed(1);
  }

  // Each file goes to the console as it is picked (attachments.mjs); Start names the ones still on the list.
  // `extra`: controls that sit after Attach files, before its hint.
  function createAttachments(onChange, ...extra) {
    const chips = h('div', { class: 'attach-chips' });
    const hint = h('span', { class: 'hint' }, 'or paste / drag & drop');
    const input = h('input', { type: 'file', multiple: true, hidden: true });
    const button = h('button', { type: 'button', class: 'btn btn-plain btn-sm', onclick: () => input.click() }, 'Attach files');
    let files = [];
    let flashTimer = null;

    function flash(text) {
      hint.textContent = text;
      hint.classList.add('is-error');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(paint, 4000);
    }

    function paint() {
      hint.classList.remove('is-error');
      const total = files.reduce((n, f) => n + f.bytes, 0);
      hint.textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'} · ${megabytes(total)} / ${MAX_TOTAL_MB} MB` : 'or paste / drag & drop';
      chips.replaceChildren(...files.map((f) => h('span', { class: `attach-chip${f.id ? '' : ' is-sending'}` },
        f.thumb ? h('img', { src: f.thumb, alt: '' }) : h('span', { class: 'attach-ext' }, (f.name.split('.').pop() || 'file').slice(0, 4)),
        h('span', { class: 'attach-name', title: f.name }, f.name),
        h('button', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { files = files.filter((x) => x !== f); paint(); onChange(); } }, '×'))));
    }

    async function add(list) {
      for (const file of list) {
        const total = files.reduce((n, f) => n + f.bytes, 0);
        if (files.length >= MAX_ATTACH) return flash(`max ${MAX_ATTACH} attachments`);
        if (!file.size) { flash(`${file.name} is empty`); continue; }
        if (file.size > MAX_ATTACH_MB * 1024 * 1024) { flash(`${file.name} is over ${MAX_ATTACH_MB} MB`); continue; }
        if (total + file.size > MAX_TOTAL_MB * 1024 * 1024) { flash(`${file.name} would put the total over ${MAX_TOTAL_MB} MB`); continue; }
        const name = file.name || `pasted.${(file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '')}`;
        const entry = { name, bytes: file.size, id: null, thumb: file.type.startsWith('image/') ? URL.createObjectURL(file) : null };
        files.push(entry);
        paint();
        onChange();
        try {
          const res = await fetch(`/api/my/uploads?${new URLSearchParams({ name })}`, {
            method: 'POST', headers: { 'x-woodshed': '1', 'content-type': 'application/octet-stream' }, body: file,
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || `upload answered ${res.status}`);
          entry.id = body.id;
        } catch (err) {
          files = files.filter((x) => x !== entry);
          flash(`${name}: ${err.message}`);
        }
        paint();
        onChange();
      }
    }

    input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
    return {
      el: h('div', { class: 'attach-row' }, button, ...extra, hint, input),
      chips,
      add,
      ids: () => files.map((f) => f.id).filter(Boolean),
      sending: () => files.some((f) => !f.id),
      clear() { files = []; paint(); },
    };
  }

  // `/` at the start of the prompt or after a space lists the repo's skills and commands (GET /api/skills): the repo of
  // the project picked, when there is a choice. `projectOf` says which; '' is the console's default project.
  function createSkillMenu(prompt, projectOf = () => '') {
    const menu = h('div', { class: 'skill-menu', role: 'listbox', hidden: true });
    const skillsByProject = new Map();
    let matches = [];
    let active = 0;

    function fragment() {
      const before = prompt.value.slice(0, prompt.selectionStart);
      return /(?:^|\s)(\/[a-z0-9:-]*)$/i.exec(before)?.[1] ?? null;
    }

    function insert(skill) {
      const frag = fragment();
      if (frag === null) return;
      const at = prompt.selectionStart - frag.length;
      prompt.value = `${prompt.value.slice(0, at)}/${skill.name} ${prompt.value.slice(prompt.selectionStart)}`;
      const caret = at + skill.name.length + 2;
      prompt.setSelectionRange(caret, caret);
      hide();
    }

    function hide() {
      menu.hidden = true;
      matches = [];
    }

    async function show() {
      const frag = fragment();
      if (frag === null) return hide();
      const list = await load();
      if (fragment() !== frag) return;
      matches = list.filter((s) => `/${s.name}`.startsWith(frag.toLowerCase()));
      if (!matches.length) return hide();
      active = Math.min(active, matches.length - 1);
      menu.replaceChildren(...matches.map((s, i) => h('div', {
        class: 'skill-row', role: 'option', 'aria-selected': String(i === active),
        onmousedown: (e) => { e.preventDefault(); insert(s); },
      }, h('span', { class: 'skill-name' }, `/${s.name}`), h('span', { class: 'skill-desc' }, s.desc))));
      menu.hidden = false;
    }

    // Asked once, as the prompt is first focused, so the list is there by the time `/` is typed.
    function load() {
      const project = projectOf();
      if (!skillsByProject.has(project)) {
        const url = project ? `/api/skills?project=${encodeURIComponent(project)}` : '/api/skills';
        skillsByProject.set(project, W.getJson(url).then((b) => b.skills, () => { skillsByProject.delete(project); return []; }));
      }
      return skillsByProject.get(project);
    }

    prompt.addEventListener('focus', load, { once: true });
    prompt.addEventListener('input', () => { active = 0; show(); });
    prompt.addEventListener('click', show);
    prompt.addEventListener('blur', () => setTimeout(hide, 100));
    prompt.addEventListener('keydown', (e) => {
      if (menu.hidden || !matches.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        show();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        insert(matches[active]);
      } else if (e.key === 'Escape') {
        hide();
      } else {
        return;
      }
      e.preventDefault();
    });
    return menu;
  }

  /**
   * Work on as a combobox: type a number, a branch or words to narrow the project's open pull requests (GET /api/pulls),
   * or open ▾ for all of them. Each row says enough to pick from: number, title, draft, author, branch and last update.
   * A picked one goes in as `PR #123`, and the line under the field names it. Anything else typed is sent as typed.
   * @param {HTMLInputElement} input
   * @param {() => string} projectOf  the picked project, empty for the default
   */
  function createPullPicker(input, projectOf) {
    const P = window.WoodshedOpenPulls;
    const listId = 'l-on-list';
    const menu = h('div', { class: 'skill-menu pull-menu', id: listId, role: 'listbox', 'aria-label': 'Open pull requests', hidden: true });
    const toggle = h('button', { type: 'button', class: 'pull-toggle', tabindex: '-1', 'aria-label': 'Show the open pull requests',
      'aria-controls': listId, 'aria-expanded': 'false' }, '▾');
    const chosen = h('p', { class: 'pull-chosen', hidden: true });
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', listId);
    input.setAttribute('aria-expanded', 'false');
    const byProject = new Map();
    let answer = null;
    let matches = [];
    let active = -1;
    let all = false;

    // Read again once a minute old, as the console's own copy is: the page stays open while sessions open pull requests.
    function load() {
      const project = projectOf();
      const kept = byProject.get(project);
      if (!kept || Date.now() - kept.at >= PULLS_FRESH_MS) {
        const url = project ? `/api/pulls?project=${encodeURIComponent(project)}` : '/api/pulls';
        const promise = W.getJson(url).then((b) => b, () => {
          byProject.delete(project);
          return { pulls: [], total: 0, stale: true };
        });
        byProject.set(project, { at: Date.now(), promise });
      }
      return byProject.get(project).promise;
    }

    // The pull request the field names exactly (`PR #123`, `#123`), when it is one of the listed.
    function picked() {
      const number = /^(?:pr\s*)?#\s*(\d+)$/i.exec(input.value.trim())?.[1];
      return number ? answer?.pulls.find((p) => p.number === Number(number)) ?? null : null;
    }

    function showChosen() {
      const p = picked();
      chosen.hidden = !p;
      if (p) chosen.replaceChildren(h('span', { class: 'pull-chosen-title' }, p.title), ` · ${[p.author && `@${p.author}`, p.branch].filter(Boolean).join(' · ')}`);
    }

    function hide() {
      menu.hidden = true;
      all = false;
      matches = [];
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }

    function pick(p) {
      input.value = P.workOnFor(p);
      hide();
      showChosen();
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function row(p, i) {
      const meta = [p.author && `@${p.author}`, p.branch, p.updatedAt && `updated ${W.ago(p.updatedAt)}`].filter(Boolean).join(' · ');
      return h('div', {
        class: 'pull-row', id: `${listId}-${i}`, role: 'option', 'aria-selected': String(i === active),
        onmousedown: (e) => { e.preventDefault(); pick(p); },
      },
      h('span', { class: 'pull-num' }, `#${p.number}`),
      h('span', { class: 'pull-title', title: p.title }, p.title, p.draft ? h('span', { class: 'pull-draft' }, 'Draft') : null),
      h('span', { class: 'pull-meta', title: meta }, meta));
    }

    function paint() {
      const list = answer?.pulls ?? [];
      // With a pick in the field, ▾ or a click shows the whole list, the pick marked.
      const current = picked();
      matches = all || current ? list : P.matchPulls(list, input.value);
      if (current && active < 0) active = matches.indexOf(current);
      // While typing, the first match is the one Enter picks.
      if (active < 0 && input.value.trim() && matches.length) active = 0;
      if (active >= matches.length) active = matches.length - 1;
      const note = P.pullsNote({ shown: matches.length, listed: list.length, total: answer?.total ?? 0, stale: Boolean(answer?.stale) });
      menu.replaceChildren(...matches.map(row), ...(note ? [h('p', { class: 'pull-note' }, note)] : []));
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-expanded', 'true');
      if (active >= 0) {
        input.setAttribute('aria-activedescendant', `${listId}-${active}`);
        menu.querySelector(`#${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    async function open({ everything = false } = {}) {
      all = everything;
      if (!answer) menu.replaceChildren(h('p', { class: 'pull-note' }, 'Reading the open pull requests…'));
      menu.hidden = false;
      const project = projectOf();
      const got = await load();
      if (projectOf() !== project || document.activeElement !== input) return;
      answer = got;
      paint();
      showChosen();
    }

    input.addEventListener('focus', () => open());
    input.addEventListener('click', () => { if (menu.hidden) open(); });
    input.addEventListener('input', () => { active = -1; all = false; open(); showChosen(); });
    input.addEventListener('blur', () => setTimeout(hide, 100));
    toggle.addEventListener('mousedown', (e) => e.preventDefault());
    toggle.addEventListener('click', () => {
      if (!menu.hidden && all) return hide();
      input.focus();
      open({ everything: true });
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && menu.hidden) {
        open({ everything: true });
      } else if (menu.hidden || !matches.length) {
        if (e.key === 'Escape' && !menu.hidden) hide();
        else return;
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        paint();
      } else if (e.key === 'Enter' && active >= 0 && !e.metaKey && !e.ctrlKey) {
        pick(matches[active]);
      } else if (e.key === 'Escape') {
        hide();
      } else {
        return;
      }
      e.preventDefault();
    });

    return {
      el: h('div', { class: 'pull-pick' }, h('div', { class: 'pull-field' }, input, toggle, menu), chosen),
      // The project changed, or the field was set from outside (a link's ?on=, a start that emptied it).
      refresh() {
        answer = null;
        hide();
        showChosen();
        // Read now only to name a pull request already in the field; otherwise at the field's first focus.
        if (input.value.trim()) load().then((got) => { answer = got; showChosen(); });
      },
    };
  }

  function field(id, label, control, hint) {
    return h('div', { class: 'lfield' },
      h('label', { for: id, class: 'field-label' }, h('span', null, label), hint && h('span', { class: 'hint' }, hint)),
      control);
  }

  /**
   * The Project field: which repo the session works on, among those the person may start on (GET /api/my/projects),
   * with their default marked and Make my default beside any other. With one project it names it as text, with a way
   * to add another (an admin's link to Settings, a line for anyone else). It never hides for a blocked repo:
   * those stay in the list marked `needs setup`, and New session opens on the person's default only while it is not
   * blocked, else on the first that is not (`projectBlockers` in /api/my, databaseGate.mjs).
   * @param {() => void} changed  called when the pick, the projects or their blockers change
   */
  function createProjectPicker(changed) {
    const picker = h('select', { id: 'l-project', class: 'field' });
    const status = h('span', { class: 'sub', role: 'status' });
    const makeDefault = h('button', { type: 'button', class: 'btn btn-plain', title: 'New session opens on this project for you' }, 'Make my default');
    // With one project there is nothing to pick, but the form still says which repo the session works on.
    const only = h('div', { class: 'project-only mono', id: 'l-project-only' });
    const more = h('p', { class: 'project-more' });
    const label = h('label', { for: 'l-project', class: 'field-label' }, h('span', null, 'Project'), h('span', { class: 'hint' }, 'the repo it works on'));
    const el = h('div', { class: 'lfield', hidden: true }, label,
      h('div', { class: 'project-pick' }, picker, makeDefault),
      only,
      more,
      status);
    const pick = el.querySelector('.project-pick');
    let view = null;
    let blockers = {};
    let blockersKey = '{}';
    // A ?project= link picks for this visit only; it waits for the list when the page opens on it. A pick the person
    // made (or a link's) is kept even when that repo is blocked: that is when its fix card shows.
    let asked = null;
    let chosen = false;
    const blockerOf = (name) => blockers[name] ?? null;
    // The project New session opens on: the person's default while it can start, else the first that can.
    function opening(projects) {
      const preferred = projects.find((p) => p.name === view?.defaultProject) ?? projects[0];
      if (!preferred || !blockerOf(preferred.name)) return preferred?.name ?? '';
      return (projects.find((p) => !blockerOf(p.name)) ?? preferred).name;
    }
    function render() {
      const projects = view?.projects ?? [];
      el.hidden = projects.length === 0;
      const one = projects.length === 1;
      pick.hidden = one;
      only.hidden = !one;
      // With one project the select is hidden, so the label points at nothing.
      if (one) label.removeAttribute('for'); else label.setAttribute('for', 'l-project');
      only.textContent = one ? `${projects[0].name} \u00b7 ${projects[0].repo}${blockerOf(projects[0].name) ? ' \u2014 needs setup' : ''}` : '';
      more.hidden = !one;
      more.replaceChildren(...(!one ? [] : W.isAdmin()
        ? ['The only repo on this console. ', h('a', { href: '/console-settings#card-projects' }, 'Add a repo'), ' in Settings to start sessions on another.']
        : ['The only repo on this console. An admin can connect another one in Settings.']));
      const was = picker.value;
      const picked = (chosen && was) || asked || opening(projects);
      picker.replaceChildren(...projects.map((p) => h('option', { value: p.name },
        `${p.name} \u00b7 ${p.repo}${p.name === view.defaultProject ? ' \u2014 your default' : ''}${blockerOf(p.name) ? ' \u2014 needs setup' : ''}`)));
      picker.value = projects.some((p) => p.name === picked) ? picked : opening(projects);
      makeDefault.hidden = !view || picker.value === view.defaultProject || Boolean(blockerOf(picker.value));
      changed();
    }
    picker.addEventListener('change', () => { status.textContent = ''; chosen = true; render(); });
    makeDefault.addEventListener('click', async () => {
      makeDefault.disabled = true;
      try {
        view = await W.postJson('/api/my/projects/default', { project: picker.value });
        status.textContent = '';
      } catch (err) {
        status.textContent = err.message;
      }
      makeDefault.disabled = false;
      render();
    });
    W.getJson('/api/my/projects').then((answer) => { view = answer; render(); }, () => {});
    // An admin's Add a repo link shows once /api/me says who they are.
    window.addEventListener('woodshed:me', () => { if (view) render(); });
    return {
      el,
      /** @returns {string}  the picked project, empty with one project: the server starts on the default */
      value: () => ((view?.projects.length ?? 0) < 2 ? '' : picker.value),
      /** @returns {string}  the picked project's repo, the only one's with one project */
      repo: () => view?.projects.find((p) => p.name === picker.value)?.repo ?? '',
      /** @returns {object|null}  why the picked project cannot start sessions, or null */
      blocker: () => (view ? blockerOf(picker.value) : null),
      /** @returns {object[]}  the other projects' blockers, when every project is blocked */
      othersBlocked: () => {
        const projects = view?.projects ?? [];
        if (projects.length < 2 || projects.some((p) => !blockerOf(p.name))) return [];
        return projects.filter((p) => p.name !== picker.value).map((p) => blockerOf(p.name));
      },
      /** @returns {boolean}  whether another project could be picked */
      hasOthers: () => (view?.projects.length ?? 0) > 1,
      focus: () => picker.focus(),
      /** The blockers from /api/my: drawn again only when they changed, since drawing calls `changed`. */
      setBlockers(next) {
        const key = JSON.stringify(next ?? {});
        if (key === blockersKey) return;
        blockersKey = key;
        blockers = next ?? {};
        if (view) render();
      },
      ask(name) {
        asked = name;
        chosen = false;
        if (view) { picker.value = ''; render(); }
      },
    };
  }

  // Dictate beside Attach files: the browser's speech recognition writes into the prompt after what is typed
  // (dictation.js), and the line under the prompt shows the words still settling. Hidden where the browser has none.
  function createDictation(prompt) {
    let listening = null;
    const heard = h('span', { class: 'dictate-heard' });
    const line = h('p', { class: 'dictate-line', hidden: true, 'aria-live': 'polite' }, 'Listening. Stop when you are done. ', heard);
    const button = h('button', { type: 'button', class: 'btn btn-plain btn-sm', hidden: !W.dictation.available, 'aria-pressed': 'false',
      title: 'Speak the prompt', onclick: () => (listening ? listening.stop() : listen()) }, 'Dictate');
    function draw() {
      button.textContent = listening ? 'Stop' : 'Dictate';
      button.setAttribute('aria-pressed', String(Boolean(listening)));
      line.hidden = !listening;
    }
    function listen() {
      const mine = W.dictation.dictate(prompt, {
        heard: (pending) => { heard.textContent = pending; },
        ended: () => {
          if (listening === mine) listening = null;
          draw();
        },
      });
      listening = mine;
      draw();
      prompt.focus();
    }
    return {
      button,
      line,
      // The page moved away from New session: the mic goes off, and the words it heard stay in the prompt.
      stop() {
        listening?.stop();
      },
      // Start pressed while it listens: the words on screen are the words sent, the ones still settling too.
      finish() {
        if (!listening) return;
        const words = listening.abort();
        listening = null;
        if (words) prompt.value = `${prompt.value.replace(/\s*$/, '')} ${words}`.trimStart();
        draw();
      },
    };
  }

  /** @returns {{el: HTMLElement, update: (me: object) => void}} */
  // New session at the cap on paused sessions (Console settings, Retention; fleet.mjs, refuseAtPausedCap): each kept its
  // saved conversation for Resume, so the console asks for some to be removed before a new one starts. In place of the
  // form, as a blocked repo's card is (designSystem/components/BlockerCard, "Paused sessions at the limit").
  // `status` is the launcher's, outside the card: a Remove all that fails partway reads the list again, which may draw
  // another card or none, and the line saying what went must outlive it.
  function pausedCapCard(paused, { refresh, status, admin = W.isAdmin() }) {
    const buttons = [];
    let busy = false;
    const setBusy = (on) => {
      busy = on;
      for (const b of buttons) b.disabled = on;
    };
    // One at a time, each as Remove on its page does it: off the list, with its saved conversation. Stops at the first
    // refusal, saying which, and the list is read again either way.
    async function remove(list) {
      if (busy) return;
      setBusy(true);
      let done = 0;
      try {
        for (const s of list) {
          status.textContent = list.length > 1 ? `Removing ${done + 1} of ${list.length}…` : 'Removing…';
          // Only while it is still paused: the list was read before the press, and one resumed since is not stopped.
          await W.postJson(`/api/my/sessions/${s.id}/remove`, { onlyPaused: true });
          done += 1;
        }
        status.textContent = '';
      } catch (err) {
        status.textContent = `${done ? `${done} removed. ` : ''}Could not remove “${list[done].title}”: ${err.message}`;
      }
      setBusy(false);
      refresh();
    }
    const removeButton = (s) => {
      const b = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => remove([s]) }, 'Remove');
      buttons.push(b);
      return b;
    };
    const all = h('button', {
      type: 'button', class: 'btn btn-quiet', onclick: () => {
        if (window.confirm(`Remove all ${paused.sessions.length} paused sessions? Their saved conversations go, so Resume cannot reopen them. Their branches stay on GitHub.`)) remove(paused.sessions);
      },
    }, `Remove all ${paused.sessions.length}`);
    buttons.push(all);
    return h('section', { class: 'blocker-card', role: 'status' },
      h('div', { class: 'blocker-head' }, h('b', null, `${paused.count} paused sessions`), h('span', { class: 'pill is-warn' }, 'At the limit')),
      h('p', { class: 'blocker-reason' }, `Each keeps its saved conversation for Resume. This console keeps ${paused.limit} per person: remove some to start a new one.`),
      h('p', { class: 'sub' }, 'A removed session’s branch stays on GitHub.',
        ...(admin ? [' Need more? ', h('a', { href: '/console-settings#card-retention' }, 'Raise the limit in Settings'), '.'] : [])),
      h('div', { class: 'set-rows' }, paused.sessions.map((s) => h('div', { class: 'set-row' },
        h('div', null,
          h('div', { class: 'set-name' }, h('a', { href: `/s/${s.id}` }, s.title || s.id)),
          h('div', { class: 'set-help' }, [s.status === 'failed' ? 'Failed' : 'Paused', s.stoppedAt ? W.ago(s.stoppedAt) : null, s.stopReason].filter(Boolean).join(' \u00b7 '))),
        h('div', { class: 'set-value' }, removeButton(s))))),
      h('div', { class: 'set-actions' }, all));
  }

  /**
   * @param {{refresh?: () => void}} [opts]  refresh: read /api/my and draw again, after a paused session is removed
   */
  function createLauncher({ refresh = () => {} } = {}) {
    const prompt = h('textarea', { id: 'l-prompt', class: 'field', rows: '5', placeholder: 'What should Claude do? Type / for the repo\u2019s skills.' });
    const workOn = h('input', { id: 'l-on', class: 'field mono', autocomplete: 'off', placeholder: 'Search open PRs, or type PR #123 or a branch' });
    const agent = createAgentCards(() => {
      agentPicked = true;
      // A model name is one agent's own (OpenCode's `provider/model`, Grok's `grok-…`): another agent starts from its own,
      // kept from its last pick, or its default (showAgent).
      grokTyped = false;
      showAgent();
      if (me) update(me);
    });
    const model = select('l-model', MODELS);
    // An agent other than Claude Code or Codex takes any model name its own --model does (the registry's modelRe): typed,
    // unless it is Grok Build and the console read a list of its models on the person's own sign-in.
    const modelText = h('input', { id: 'l-model-text', 'aria-label': 'Model', class: 'field mono', autocomplete: 'off', spellcheck: 'false', hidden: true });
    const ownAgent = () => !['claude', 'codex'].includes(agent.value);
    // Grok Build's, read on the person's own Grok sign-in (GET /api/my/grok-models, grokModels.mjs): none without one,
    // and then the model is typed.
    let grokCatalog = null;
    // A Grok model typed before its list came, and not on it: the text box stays, with what was typed (showGrokCatalog).
    let grokTyped = false;
    const typedModel = () => ownAgent() && (agent.value !== 'antigravity' || antigravityCatalog?.source !== 'team' || antigravityCatalog.note || antigravityTyped) && !(agent.value === 'grok' && grokCatalog?.models?.length && !grokTyped);
    const modelValue = () => (typedModel() ? modelText.value.trim() : model.value);
    const effort = select('l-effort', EFFORTS);
    const effortField = field('l-effort', 'Effort', effort);
    const mode = select('l-mode', MODES);
    // Start says its key (⌘↵, Ctrl+Enter elsewhere), which works from any field of the form; a phone has no keys.
    const K = window.WoodshedKeys;
    const startWords = h('span', null, 'Start');
    const start = h('button', { type: 'submit', class: 'btn btn-open', 'data-keys': 'start' }, startWords,
      h('span', { class: 'btn-keys', 'aria-hidden': 'true' }, K.caps(K.byId.start.mod, K.isMac(window.navigator)).map((k) => h('kbd', null, k))));
    let pulls = null;
    const projects = createProjectPicker(() => {
      pulls?.refresh();
      if (me) update(me);
    });
    pulls = createPullPicker(workOn, () => projects.value());
    const note = h('span', { class: 'sub' });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const dictation = createDictation(prompt);
    const attachments = createAttachments(() => { start.disabled = attachments.sending(); }, dictation.button);
    const promptWrap = h('div', { class: 'prompt-wrap' }, prompt, dictation.line, createSkillMenu(prompt, () => projects.value()));
    promptWrap.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      e.preventDefault();
      promptWrap.classList.add('is-dragover');
    });
    promptWrap.addEventListener('dragleave', () => promptWrap.classList.remove('is-dragover'));
    promptWrap.addEventListener('drop', (e) => {
      promptWrap.classList.remove('is-dragover');
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      attachments.add([...e.dataTransfer.files]);
    });
    prompt.addEventListener('paste', (e) => {
      if (!e.clipboardData?.files?.length) return;
      e.preventDefault();
      attachments.add([...e.clipboardData.files]);
    });
    // Until the person picks one, the agent follows their sign-ins: Codex for someone with only a Codex sign-in saved.
    let agentPicked = false;
    // What "default" is for each agent in the person's next session (`agentDefaults` in /api/my, savedChoices in
    // claudeSettings.mjs): the model and effort their shared ~/.claude/settings.json or ~/.codex/config.toml names, which
    // a new session starts from, as of the page's last look. Grok Build and OpenCode keep theirs in nothing a session
    // carries (null), and a copy that did not read (`read: false`) names nothing: each then says only that the agent picks.
    let defaults = null;
    const product = (id) => A.agent(id).product;
    const SAVED_IN = { claude: '~/.claude/settings.json (what /model writes)', codex: '~/.codex/config.toml (what /model writes)' };
    /** The Model menu's default option and the card's word for it. */
    function defaultModel(id) {
      const d = defaults?.[id];
      if (d?.read && d.model) {
        return { label: `${d.model} (your last pick)`, meta: `${d.model} (saved)`,
          title: `Saved in your ${SAVED_IN[id]}, which your sessions share: a new session starts on it` };
      }
      // Claude Code picks Opus or Sonnet by the plan (and Anthropic's own switches), which the console cannot see.
      if (id === 'claude' && d?.read) {
        return { label: 'plan default (Opus or Sonnet)', meta: 'plan default',
          title: 'Nothing saved by /model yet: Claude Code picks Opus or Sonnet by your plan' };
      }
      // The card's title names the agent already, so its line says only `default`.
      return { label: 'default', meta: 'default', title: `${product(id)}\u2019s own default: the console cannot tell which model it picks` };
    }
    /** The saved effort, when one is: the Effort menu's default option names it, and the card shows it. */
    function savedEffort(id) {
      const d = defaults?.[id];
      return d?.read && d.effort ? d.effort : null;
    }
    // A menu's options with its first, the default, saying what it is.
    function withDefaultModel(id, options) {
      const { label, title } = defaultModel(id);
      return options.map((o) => (o[0] === '' ? ['', label, title] : o));
    }
    function withDefaultEffort(id, options) {
      const e = savedEffort(id);
      return e ? options.map((o) => (o[0] === '' ? ['', `default (${e}, your last pick)`, `Saved in your ${SAVED_IN[id]}`] : o)) : options;
    }
    // The picked agent's model, effort and permissions, in a panel under the cards; its card says them in one line, and
    // each agent keeps its own while the page is open: picking Codex again finds the model picked for it.
    const settingsHead = h('p', { class: 'lsettings-head' });
    // A card's line from what is picked: null for a default, which says what it is (defaultModel, savedEffort).
    const pickedParts = () => ({
      model: typedModel() ? modelText.value.trim() || null : model.value ? model.selectedOptions[0]?.textContent ?? '' : null,
      effort: effort.hidden ? false : effort.value || null,
      mode: mode.selectedOptions[0]?.textContent ?? '',
    });
    function metaFor(id, parts) {
      const effortWord = parts.effort === false ? null : parts.effort ?? savedEffort(id);
      return [parts.model ?? defaultModel(id).meta, ...(effortWord ? [effortWord] : []), parts.mode];
    }
    const showPicked = () => agent.settings(agent.value, metaFor(agent.value, pickedParts()));
    // The cards not picked: what each was left at, or what it would start with.
    function showOtherCards() {
      for (const id of A.AGENT_IDS) {
        if (id === agent.value) continue;
        const own = !['claude', 'codex'].includes(id);
        const noEffort = own && !A.agent(id).efforts;
        agent.settings(id, metaFor(id, kept[id]?.parts ?? { model: null, effort: noEffort ? false : null, mode: A.agent(id).permissionModes[0] }));
      }
    }
    const kept = {};
    let shownAgent = agent.value;
    function fill(select, options) {
      select.replaceChildren(...options.map(([value, label, title]) => h('option', { value, title }, label)));
    }
    // The Codex catalog, asked for the first time Codex is picked and again on each pick after, since OpenAI changes it.
    let codexCatalog = null;
    const catalogNote = h('p', { class: 'sub lcatalog-note', hidden: true });
    function codexModelOptions() {
      return withDefaultModel('codex', [['', 'default', 'Codex\u2019s own default'], ...(codexCatalog?.models ?? []).map((m) => [m.slug, m.slug, m.description || m.name])]);
    }
    // The efforts the picked model takes (with Codex's default, the saved model's); with neither, any a listed model takes.
    function codexEffortOptions() {
      const slug = model.value || (defaults?.codex?.read ? defaults.codex.model : null);
      const picked = codexCatalog?.models.find((m) => m.slug === slug);
      const efforts = picked ? picked.efforts : [...new Set((codexCatalog?.models ?? []).flatMap((m) => m.efforts))];
      return withDefaultEffort('codex', [['', picked?.defaultEffort ? `default (${picked.defaultEffort})` : 'default'], ...efforts.map((e) => [e, e])]);
    }
    function grokModelOptions() {
      return withDefaultModel('grok', [['', 'default', 'Grok Build\u2019s own default'], ...(grokCatalog?.models ?? []).map((m) => [m.slug, m.name, m.description || m.slug])]);
    }
    // The picked model's efforts, when the list names them; the registry's otherwise, as for the default model.
    function grokEffortOptions() {
      const picked = typedModel() ? null : grokCatalog?.models.find((m) => m.slug === model.value);
      if (!picked?.efforts) return ownEfforts('grok');
      return [['', picked.defaultEffort ? `default (${picked.defaultEffort})` : 'default'], ...picked.efforts.map((e) => [e, e])];
    }
    function keepPick(select, options) {
      const was = select.value;
      fill(select, options);
      if (options.some(([value]) => value === was)) select.value = was;
    }
    function showCodexCatalog() {
      keepPick(model, codexModelOptions());
      keepPick(effort, codexEffortOptions());
      showCatalogNote();
      showPicked();
    }
    // The line under the menus: why the picked agent's list is not a fresh one, or why there is none.
    function showCatalogNote() {
      const catalog = agent.value === 'codex' ? codexCatalog : agent.value === 'grok' ? grokCatalog : null;
      const words = agent.value === 'codex' ? 'Codex models' : 'Grok Build models';
      catalogNote.textContent = catalog?.note ? `${words}: ${catalog.note}.` : '';
      catalogNote.hidden = !catalog?.note;
    }
    modelText.addEventListener('input', () => {
      if (agent.value === 'antigravity' && antigravityTyped && !modelText.value.trim()) {
        antigravityTyped = false;
        showAntigravityCatalog();
      }
      if (agent.value === 'grok' && grokTyped && !modelText.value.trim()) {
        grokTyped = false;
        showGrokCatalog();
      }
    });
    function showGrokCatalog() {
      // What was typed while there was no list is kept: picked in the menu when the list has it, in the box when not.
      const typed = !modelText.hidden ? modelText.value.trim() : '';
      if (typed) grokTyped = !(grokCatalog?.models ?? []).some((m) => m.slug === typed);
      const listed = !typedModel();
      model.hidden = !listed;
      modelText.hidden = listed;
      if (listed) keepPick(model, grokModelOptions());
      if (listed && typed) model.value = typed;
      keepPick(effort, grokEffortOptions());
      showCatalogNote();
      showPicked();
    }
    function loadCodexCatalog() {
      W.getJson('/api/my/codex-models').then((answer) => {
        codexCatalog = answer;
        if (agent.value === 'codex') showCodexCatalog();
      }, () => {});
    }
    // Asked each time Grok Build is picked, as Codex's is: a sign-in saved since, or xAI back, shows at once.
    // Antigravity's, the Gemini API's list on the team key (GET /api/my/antigravity-models, antigravityModels.mjs), newest
    // first; the built-in names while it has not come or cannot be read.
    let antigravityCatalog = null;
    // A model typed before the live list came, and not on it: the box stays, with what was typed.
    let antigravityTyped = false;
    function antigravityModelOptions() {
      const live = antigravityCatalog?.source === 'team' ? antigravityCatalog.models.map((m) => [m.slug, m.slug, m.description || m.name]) : [];
      return live.length ? [ANTIGRAVITY_MODELS[0], ...live] : ANTIGRAVITY_MODELS;
    }
    // The built-in names go stale as Google ships models, so with no live list the model is typed, not picked.
    function showAntigravityCatalog() {
      const was = !modelText.hidden ? modelText.value.trim() : '';
      if (was) antigravityTyped = !(antigravityCatalog?.models ?? []).some((m) => m.slug === was);
      const typed = typedModel();
      model.hidden = typed;
      modelText.hidden = !typed;
      if (!typed) { keepPick(model, modelOptions()); if (was) model.value = was; }
      showPicked();
    }
    function loadAntigravityCatalog() {
      W.getJson('/api/my/antigravity-models').then((answer) => {
        antigravityCatalog = answer;
        if (agent.value === 'antigravity') showAntigravityCatalog();
      }, () => { antigravityCatalog = null; if (agent.value === 'antigravity') showAntigravityCatalog(); });
    }
    function loadGrokCatalog() {
      W.getJson('/api/my/grok-models').then((answer) => {
        grokCatalog = answer;
        if (agent.value === 'grok') showGrokCatalog();
      }, () => {
        grokCatalog = { models: [], source: null, note: 'type a model name, since the console did not answer' };
        if (agent.value === 'grok') showGrokCatalog();
      });
    }
    model.addEventListener('change', () => {
      if (agent.value === 'codex') keepPick(effort, codexEffortOptions());
      if (agent.value === 'grok') keepPick(effort, grokEffortOptions());
    });
    function showAgent() {
      if (shownAgent && shownAgent !== agent.value) {
        kept[shownAgent] = { model: model.value, text: modelText.hidden ? '' : modelText.value, effort: effort.value, mode: mode.value, parts: pickedParts() };
      }
      const switched = shownAgent !== agent.value;
      shownAgent = agent.value;
      if (switched) modelText.value = kept[agent.value]?.text ?? '';
      const codex = agent.value === 'codex';
      const grok = agent.value === 'grok';
      // A Grok model typed while there was no list stays typed when the list that came since does not have it.
      if (switched && agent.value === 'antigravity') antigravityTyped = Boolean(modelText.value) && !(antigravityCatalog?.models ?? []).some((m) => m.slug === modelText.value);
      if (switched && grok) grokTyped = Boolean(modelText.value) && !(grokCatalog?.models ?? []).some((m) => m.slug === modelText.value);
      const own = ownAgent();
      const typed = typedModel();
      const a = A.agent(agent.value);
      model.hidden = typed;
      modelText.hidden = !typed;
      modelText.placeholder = a.modelHint ? `${a.product}\u2019s default (e.g. ${a.modelHint})` : `${a.product}\u2019s default`;
      if (!typed) fill(model, modelOptions());
      fill(effort, effortOptions());
      // An agent with no effort on its command line has no menu for it.
      effortField.hidden = own && !a.efforts;
      effort.hidden = effortField.hidden;
      fill(mode, codex ? CODEX_MODES : own ? ownModes(agent.value) : MODES);
      if (codex) loadCodexCatalog();
      if (grok) loadGrokCatalog();
      if (agent.value === 'antigravity') loadAntigravityCatalog();
      showCatalogNote();
      prompt.placeholder = `What should ${a.name} do? Type / for the repo\u2019s skills.`;
      settingsHead.textContent = `${a.name}\u2019s settings`;
      const was = switched && kept[agent.value];
      if (was) {
        for (const [s, v] of [[model, was.model], [effort, was.effort], [mode, was.mode]]) {
          if ([...s.options].some((o) => o.value === v)) s.value = v;
        }
        // A Grok model typed before its list came, and on it now: picked in the menu.
        if (agent.value === 'antigravity' && was.text && !typedModel() && [...model.options].some((o) => o.value === was.text)) model.value = was.text;
        if (grok && was.text && !typedModel() && [...model.options].some((o) => o.value === was.text)) model.value = was.text;
        if (codex) keepPick(effort, codexEffortOptions());
        if (grok) keepPick(effort, grokEffortOptions());
      }
      showPicked();
    }
    function modelOptions() {
      return agent.value === 'codex' ? codexModelOptions() : agent.value === 'grok' ? grokModelOptions()
        : agent.value === 'antigravity' ? withDefaultModel('antigravity', antigravityModelOptions()) : withDefaultModel('claude', MODELS);
    }
    function effortOptions() {
      if (agent.value === 'codex') return codexEffortOptions();
      if (agent.value === 'grok') return grokEffortOptions();
      return ownAgent() ? ownEfforts(agent.value) : withDefaultEffort('claude', EFFORTS);
    }
    /** What the defaults resolve to, from /api/my: the menus' default options and every card say it, picks kept. */
    function showDefaults(next) {
      if (JSON.stringify(next ?? null) === JSON.stringify(defaults)) return;
      defaults = next ?? null;
      if (!typedModel()) keepPick(model, modelOptions());
      keepPick(effort, effortOptions());
      showPicked();
      showOtherCards();
    }
    for (const s of [model, effort, mode]) s.addEventListener('change', showPicked);
    modelText.addEventListener('input', showPicked);
    showAgent();
    showOtherCards();
    const options = h('div', { class: 'lsettings', role: 'group', 'aria-label': 'The agent\u2019s model, effort and permissions' }, settingsHead,
      h('div', { class: 'lgrid3' }, field('l-model', 'Model', h('div', { class: 'lmodel' }, model, modelText)), effortField, field('l-mode', 'Permissions', mode)), catalogNote);
    // Where a blocked repo's fix card goes, in place of the rest of the form: the picker above stays.
    const blockedSlot = h('div', { class: 'launch-setup', hidden: true });
    // Where the paused sessions' card goes at the cap (pausedCapCard), in the same place.
    const pausedSlot = h('div', { class: 'launch-setup', hidden: true });
    const pausedNote = h('p', { class: 'form-note', role: 'status' });
    const body = h('div', { class: 'launch-body' },
      field('l-prompt', 'Prompt', promptWrap, 'optional when continuing a PR or branch: opens its review'),
      attachments.el, attachments.chips,
      // No name to give: the console names the session from its prompt, and its page offers a rename once it has.
      field('l-on', 'Continue a PR or branch', pulls.el, 'optional: leave empty to start a new branch'),
      // The agent sits over its own model, effort and permissions, after what it is asked to do.
      agent.el,
      options,
      error,
      h('div', { class: 'launch-actions' }, start, note));
    const form = h('form', { class: 'launch-form' }, projects.el, blockedSlot, pausedSlot, pausedNote, body);
    // Until setup is done (a Claude token or a Codex sign-in, and databases ready where the console makes them), New session is the setup
    // card instead of the form: the server refuses a start until then.
    const noToken = h('div', { class: 'launch-setup', hidden: true });
    const tokenHelp = h('p', { class: 'sub' }, 'For Claude, run ', h('code', null, 'claude setup-token'),
      ' on your laptop. For Codex, run ', h('code', null, 'codex login'), ' and copy ', h('code', null, '~/.codex/auth.json'),
      ', or use an OpenAI API key. Save it on My settings: your sessions run on your own plan or sign-in. Grok Build, OpenCode and Antigravity CLI run on your own sign-in too: ',
      ...A.OWN_SIGN_IN_AGENTS.flatMap((id, i) => [i ? ', ' : '', h('a', { href: `/settings#${id}` }, A.agent(id).product)]), '.');
    const el = h('section', { class: 'launch' },
      // On a phone New session is a screen of its own (/?new=1), and this is the way back to the list.
      h('a', { class: 'launch-back', href: '/' }, '‹ My Woodshed'),
      h('div', null, h('h2', { class: 'launch-title' }, 'New session'),
        h('p', { class: 'sub' }, 'Private to you: nobody else can see it or open it, and the console comments nothing on GitHub. The agent still pushes its branch and opens a PR, as every session does.')),
      noToken, form);

    // What is typed is kept in this browser tab until it starts (sessionStorage, under the login that typed it), so
    // leaving New session for another page, My settings say, and coming back finds it there. Sign out drops it, and
    // another login reads none of it (KEPT_KEYS in common.js).
    const login = document.querySelector('meta[name="woodshed-login"]')?.content ?? null;
    function keepDraft() {
      if (W.signingOut()) return;
      try {
        if (prompt.value || workOn.value) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ login, prompt: prompt.value, workOn: workOn.value }));
        else window.sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        // A private window keeps the draft for this page only.
      }
    }
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) || 'null');
      if (kept && kept.login === login) {
        prompt.value = kept.prompt || '';
        workOn.value = kept.workOn || '';
      }
    } catch {
      // Nothing kept.
    }
    prompt.addEventListener('input', keepDraft);
    workOn.addEventListener('input', keepDraft);
    workOn.addEventListener('change', keepDraft);
    // A skill picked from `/`, words dictated or a pull request picked set the value without an input event.
    window.addEventListener('pagehide', keepDraft);

    // A pull request from the rail arrives as /?on=PR%20%23123, on a page load or a move to / in place.
    function applyQuery() {
      const asked = new URLSearchParams(window.location.search);
      if (asked.get('on')) workOn.value = asked.get('on');
      if (asked.get('prompt')) prompt.value = asked.get('prompt');
      if (asked.get('project')) projects.ask(asked.get('project'));
      pulls.refresh();
    }
    applyQuery();

    let me = null;
    // A limit of null is none: the line never fills.
    const full = () => Boolean(me && me.limit != null && me.running >= me.limit);
    form.addEventListener('keydown', (e) => {
      // The `/` menu's Enter picks a skill first, and only that.
      if (e.defaultPrevented || e.repeat || e.isComposing || K.match(e) !== 'start') return;
      e.preventDefault();
      if (!start.disabled && !body.hidden) form.requestSubmit();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (body.hidden) return projects.focus();
      dictation.finish();
      const reviewOnly = !prompt.value.trim() && workOn.value.trim();
      if (!prompt.value.trim() && !reviewOnly) return prompt.focus();
      start.disabled = true;
      error.hidden = true;
      try {
        const session = await W.postJson('/api/my/sessions', {
          prompt: prompt.value, workOn: workOn.value, agent: agent.value, model: modelValue(), effort: effortField.hidden ? '' : effort.value, permissionMode: mode.value,
          ...(projects.value() ? { project: projects.value() } : {}),
          attachments: attachments.ids(),
        });
        // The page stays: the form is emptied for the next one, whose files those were not.
        prompt.value = '';
        workOn.value = '';
        keepDraft();
        pulls.refresh();
        attachments.clear();
        start.disabled = false;
        (W.navigate ?? ((href) => { window.location.href = href; }))(`/s/${session.id}`);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        start.disabled = false;
        // A start refused at the paused cap (one paused meanwhile, or another tab) shows the card at once.
        refresh();
      }
    });

    function update(next) {
      me = next;
      showDefaults(me?.agentDefaults);
      // Only the agents set up to run are offered (`agents` in /api/my): a Claude token, a Codex sign-in or the team's
      // OpenAI key, or the person's own sign-in for the others. A console from before `agents` offers Claude and Codex,
      // and one from before the other agents never lists them, which leaves them out.
      // The others stay shown, disabled, saying where to save what they run on.
      const offered = A.AGENT_IDS.filter((id) => (me?.agents ? me.agents[id] : ['claude', 'codex'].includes(id)));
      const shown = offered.length ? offered : A.AGENT_IDS.slice(0, 1);
      if (shown.join() !== agent.offered.join()) {
        const was = agent.value;
        agent.offer(shown);
        if (!shown.includes(was)) {
          agentPicked = false;
          agent.value = shown[0];
          showAgent();
        }
      }
      // With no Claude token, the first agent they can run: Codex for someone with only a Codex sign-in saved.
      const preferred = !me?.claudeToken?.set && me?.codexAuth?.set && shown.includes('codex') ? 'codex' : shown[0];
      if (me && !agentPicked && agent.value !== preferred) {
        agent.value = preferred;
        showAgent();
      }
      // The server refuses a start until the databases are ready too, so the form waits for the same things the card does.
      const ready = Boolean(me) && W.setupDone(me);
      const after = ready ? W.stepsAfterSetup(me) : [];
      noToken.hidden = ready && !after.length;
      if (!ready && me) noToken.replaceChildren(W.setupCard(me), ...(W.anyAgentSignIn(me) ? [] : [tokenHelp]));
      else if (after.length) noToken.replaceChildren(W.setupCard(me, { compact: true, steps: after }));
      form.hidden = !ready;
      // A repo that cannot start sessions (databaseGate.mjs) keeps the picker, and shows its fix in place of the rest.
      projects.setBlockers(me?.projectBlockers ?? {});
      const blocked = projects.blocker();
      const others = projects.othersBlocked();
      blockedSlot.hidden = !blocked;
      const paused = me?.paused;
      const atCap = Boolean(!blocked && paused && paused.limit != null && paused.count >= paused.limit && paused.sessions?.length);
      pausedSlot.hidden = !atCap;
      // Drawn again only when the list changed, so a removal under way keeps its buttons and its progress line.
      const pausedKey = atCap ? `${paused.limit}:${paused.sessions.map((s) => s.id).join()}` : '';
      if (pausedSlot.dataset.key !== pausedKey) {
        pausedSlot.dataset.key = pausedKey;
        pausedSlot.replaceChildren(...(atCap ? [pausedCapCard(paused, { refresh, status: pausedNote })] : []));
      }
      body.hidden = Boolean(blocked) || atCap;
      blockedSlot.replaceChildren(...(blocked ? [W.blockerCard(blocked, { others: projects.hasOthers() && !others.length })] : []),
        ...(blocked && others.length ? [h('div', null, h('p', { class: 'sub' }, 'Every repo on this console needs setup:'),
          h('ul', { class: 'blocker-others' }, others.map((b) => h('li', null, h('b', { class: 'mono' }, b.repo), ` \u2014 ${b.reason}`))))] : []));
      start.disabled = attachments.sending();
      startWords.textContent = full() ? 'Start when one frees up' : 'Start';
      note.replaceChildren(...(full()
        ? [`${me.running} of ${me.limit} running: this one waits in line and starts by itself when one stops.`,
          ...(W.isAdmin() ? [' Need more at once? ', h('a', { href: '/console-settings' }, 'Raise the limit in Settings'), '.'] : [])]
        : [`Runs on your ${runsOn(agent.value)}, from ${projects.repo() ? `${projects.repo()}\u2019s` : 'the'} default branch unless you name a branch.`]));
    }
    // New session pressed on its own screen: show what is missing, or focus the prompt, so the button always answers.
    function nudge() {
      if (!form.hidden && body.hidden) return projects.focus();
      if (!form.hidden) return prompt.focus();
      const card = noToken.querySelector('.setup-card');
      W.shell?.toast('Finish setup first: New session needs these steps.');
      if (!card) return;
      card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      card.classList.remove('is-nudged');
      void card.offsetWidth;
      card.classList.add('is-nudged');
    }
    return { el, update, applyQuery, nudge, stopDictating: dictation.stop };
  }

  W.createLauncher = createLauncher;
})();
