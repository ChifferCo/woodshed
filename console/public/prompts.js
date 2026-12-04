// The Prompts page (/prompts), as groups of rows that open in place (settingsRows.js): one row for each built-in prompt
// Woodshed's agents start from (the coding session rules, the Slack question rules, the code review, QA's three), grouped
// by the sessions that read it. A row says which text is in force, Built-in, the Team's own or Yours, and opens on the
// editors: the installation's for an admin, and a person's own where the prompt allows one (only the coding rules: a
// review's and QA's decide a pull request's approval and check, so an author cannot soften them). A text replaces the
// whole built-in one, which stays under the row to start from. The page is for everyone: the team's layer is an admin's.
window.Woodshed.settingsPage('/prompts', (app, life) => {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const { bytesOf } = window.WoodshedRepoLayers;

  const GROUPS = [
    { id: 'prompts-coding', sessions: 'coding', label: 'Coding sessions', note: 'Woodshed\'s rules at the top of the system prompt of every shared and My Woodshed session.' },
    { id: 'prompts-ask', sessions: 'ask', label: 'Slack questions', note: 'The read-only sessions that answer a question asked in Slack.' },
    { id: 'prompts-review', sessions: 'review', label: 'Reviews', note: 'The review session that reads a pull request and gives the verdict.' },
    { id: 'prompts-qa', sessions: 'qa', label: 'QA', note: 'The sessions that plan and run QA on a pull request.' },
  ];
  const TEAM = 'team';
  const MINE = 'mine';

  let view = null;
  let loadError = null;
  const { open, row, group, draw, follow } = window.WoodshedSettingsRows.create({ render });
  // Each editor is made once, so what is typed and the caret survive a redraw. `bases` is the text each was last filled
  // from: an editor that still holds it is not dirty, and takes a newer text when the view changes under it.
  const editors = new Map();
  const bases = new Map();
  const notes = new Map();
  const busy = new Set();
  const saves = new Map();
  const counts = new Map();

  const keyOf = (layer, id) => `${layer}:${id}`;
  const promptOf = (id) => view.prompts.find((p) => p.id === id);
  // What each editor starts from: its own saved text, else the layer under it.
  function startOf(layer, p) {
    if (layer === TEAM) return p.team?.text ?? p.builtin ?? '';
    return p.mine?.text ?? p.team?.text ?? p.builtin ?? '';
  }

  function editorFor(layer, p) {
    const key = keyOf(layer, p.id);
    if (!editors.has(key)) {
      const el = h('textarea', {
        id: `prompt-${layer}-${p.id}`, class: 'field mono file-text', rows: '16', spellcheck: 'false', autocomplete: 'off',
        oninput: () => update(key, layer, p.id),
      });
      el.value = startOf(layer, p);
      editors.set(key, el);
      bases.set(key, el.value);
    }
    return editors.get(key);
  }

  // After an answer: an editor nobody typed in takes the text now in force; one being typed in is left alone.
  function resync() {
    for (const [key, el] of editors) {
      const [layer, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      const p = promptOf(id);
      if (!p) continue;
      if (el.value === bases.get(key)) {
        el.value = startOf(layer, p);
        bases.set(key, el.value);
      }
    }
  }

  const dirty = (key) => editors.has(key) && editors.get(key).value !== bases.get(key);
  const overBy = (el) => bytesOf(el.value) > view.maxBytes;

  function update(key, layer, id) {
    const el = editors.get(key);
    const size = counts.get(key);
    if (size) {
      const bytes = bytesOf(el.value);
      size.textContent = `${bytes.toLocaleString()} of ${view.maxBytes.toLocaleString()} bytes`;
      size.className = `layer-count${bytes > view.maxBytes ? ' is-over' : ''}`;
    }
    const save = saves.get(key);
    if (save) save.disabled = busy.size > 0 || !dirty(key) || overBy(el) || !el.value.trim();
  }

  async function write(layer, p, text, said) {
    const key = keyOf(layer, p.id);
    // One save at a time: an older answer arriving last would put back a stale page.
    if (busy.size) return;
    busy.add(key);
    notes.delete(key);
    render();
    try {
      view = await W.postJson(layer === TEAM ? `/api/console-settings/prompts/${p.id}` : `/api/my/prompts/${p.id}`, { text });
      const fresh = promptOf(p.id);
      const el = editorFor(layer, fresh);
      el.value = text.trim() ? text : startOf(layer, fresh);
      bases.set(key, text.trim() ? text : el.value);
      notes.set(key, { text: said(text.trim() !== '') });
    } catch (err) {
      notes.set(key, { text: err.status === 403 && layer === TEAM ? 'Only an admin can replace a prompt for everyone.' : err.message, bad: true });
    }
    busy.delete(key);
    resync();
    render();
  }

  const savedWord = (record) => (record ? `Saved ${W.when(record.savedAt)}${record.by ? ` by @${record.by}` : ''} · ${record.bytes.toLocaleString()} bytes` : 'None yet.');

  function noteOf(key) {
    const n = notes.get(key);
    return n ? h('p', { class: n.bad ? 'form-error' : 'sub', role: n.bad ? 'alert' : 'status' }, n.text) : null;
  }

  // One layer's editor with its Save and its way back to the layer under it.
  function editorBlock(layer, p) {
    const key = keyOf(layer, p.id);
    const el = editorFor(layer, p);
    const record = layer === TEAM ? p.team : p.mine;
    el.readOnly = busy.has(key);
    const bytes = bytesOf(el.value);
    const size = h('p', { class: `layer-count${bytes > view.maxBytes ? ' is-over' : ''}`, role: 'status' }, `${bytes.toLocaleString()} of ${view.maxBytes.toLocaleString()} bytes`);
    counts.set(key, size);
    const save = h('button', {
      type: 'button', class: 'btn btn-open', disabled: busy.size > 0 || !dirty(key) || overBy(el) || !el.value.trim(),
      onclick: () => write(layer, p, el.value, () => (layer === TEAM
        ? 'Saved. The next session that reads it uses this text for everyone; running ones keep theirs.'
        : 'Saved. Your next private session uses this text; running ones keep theirs.')),
    }, busy.has(key) ? 'Saving…' : 'Save');
    saves.set(key, save);
    const back = layer === TEAM ? 'Back to built-in' : 'Back to the team\'s';
    return [
      h('label', { class: 'sr-only', for: el.id }, layer === TEAM ? `The team's ${p.title}` : `Your ${p.title}`),
      el, size,
      h('div', { class: 'set-actions' }, save,
        record && h('button', {
          type: 'button', class: 'btn btn-quiet', disabled: busy.size > 0,
          onclick: () => {
            if (!window.confirm(layer === TEAM ? `Put the built-in ${p.title} back for everyone?` : `Put ${p.team ? 'the team\'s' : 'the built-in'} ${p.title} back for you?`)) return;
            write(layer, p, '', () => (layer === TEAM ? 'Back to the built-in text.' : 'Back to the text under it.'));
          },
        }, back)),
      noteOf(key),
    ];
  }

  function placeholders(p) {
    return h('p', { class: 'sub' }, p.placeholders.length
      ? ['Woodshed fills in ', p.placeholders.map((x, i) => [i ? ', ' : '', h('code', null, x)]), ' where they appear. A replacement keeps the ones it wants and adds no other.']
      : 'Woodshed fills in nothing here. A replacement adds no {{placeholders}}.');
  }

  function rowOf(p, admin) {
    const word = p.mine ? 'Yours' : p.team ? 'Team' : 'Built-in';
    const value = p.mine ? `Your own text, over ${p.team ? 'the team\'s' : 'the built-in'} · ${savedWord(p.mine)}`
      : p.team ? `The team's own text · ${savedWord(p.team)}`
        : 'Woodshed\'s built-in text';
    return row({ id: `prompt-${p.id}`, title: p.title, value, pill: h('span', { class: p.mine || p.team ? 'pill is-ok' : 'pill' }, word) },
      h('p', { class: 'sub' }, p.about),
      h('p', { class: 'sub' }, 'A text replaces the whole built-in one. ', p.personal ? 'Yours beats the team\'s, which beats the built-in.' : 'The team\'s beats the built-in.'),
      placeholders(p),
      admin && h('div', { class: 'layered' }, h('div', { class: 'layer is-installation' },
        h('div', { class: 'layer-head' }, h('span', { class: 'layer-tag' }, 'Team'), h('h3', null, 'For everyone')),
        h('p', { class: 'layer-meta' }, savedWord(p.team)), editorBlock(TEAM, p))),
      !admin && p.team && h('div', { class: 'layered' }, h('div', { class: 'layer is-installation' },
        h('div', { class: 'layer-head' }, h('span', { class: 'layer-tag' }, 'Team'), h('h3', null, 'The team\'s text')),
        h('p', { class: 'layer-meta' }, savedWord(p.team)), h('pre', { class: 'layer-pre' }, p.team.text))),
      p.personal
        ? h('div', { class: 'layered' }, h('div', { class: 'layer is-personal' },
          h('div', { class: 'layer-head' }, h('span', { class: 'layer-tag' }, 'Person'), h('h3', null, 'Yours')),
          h('p', { class: 'layer-meta' }, `${savedWord(p.mine)} In your private sessions only.`), editorBlock(MINE, p)))
        : h('p', { class: 'sub' }, (p.sessions === 'ask' ? 'Only an admin replaces this one, for everyone: a question from Slack has no owner whose own text it could use.' : 'Only an admin replaces this one, for everyone: it decides what a pull request\'s review or check says, so no one changes it for themselves.')),
      h('details', { class: 'set-how' }, h('summary', null, 'Built-in text'), h('pre', { class: 'layer-pre' }, p.builtin ?? 'This console does not carry the built-in text.')));
  }

  function render() {
    if (!view) {
      draw(app, h('div', { class: 'page' }, life.nav('/prompts'), h('p', { class: loadError ? 'form-error' : 'empty', role: loadError ? 'alert' : null }, loadError ? `Could not load the prompts: ${loadError.message}` : 'Loading…')));
      return;
    }
    const admin = W.isAdmin();
    draw(app, h('div', { class: 'page settings-page' },
      life.nav('/prompts'),
      h('header', { class: 'page-head' }, h('div', null,
        h('h1', { class: 'title' }, 'Prompts ', W.scopePill('/prompts')),
        h('p', { class: 'sub' }, admin ? 'The text Woodshed\'s agents start from. Replace one for everyone here; the coding rules you can also replace for yourself.'
          : 'The text Woodshed\'s agents start from. An admin replaces them for everyone; the coding rules you can also replace for yourself.'))),
      GROUPS.map((g) => group({ id: g.id, label: g.label, note: g.note }, view.prompts.filter((p) => p.sessions === g.sessions).map((p) => rowOf(p, admin))))));
  }

  async function load() {
    try {
      view = await W.getJson('/api/prompts');
      loadError = null;
      resync();
    } catch (err) {
      loadError = err;
    }
    if (life.ended) return;
    render();
    if (view && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView?.({ block: 'start' });
  }

  follow(life);
  // /api/me answers after the page starts: the Team editors show for an admin once it has.
  life.on(window, 'woodshed:me', render);
  load();
});
