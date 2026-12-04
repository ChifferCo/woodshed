// The person's yes to a settings change the command line asked for (console/configConfirm.mjs): a dialog over whatever
// page is open, as soon as the change is asked. It shows what the console read of each change (the setting, its value
// now and after), never the agent's words, and makes nothing by itself: Confirm runs the page's own route, under this
// browser's sign-in, which the command line's token cannot reach.
//
// Confirm is held back for its first second, and the dialog opens on Deny: a key pressed in a terminal as it opens must
// not be the yes. Escape closes it for now; it opens again when this tab comes back into focus, or on the next page,
// until the change is answered or expires (10 minutes). The link the command line prints, /settings?confirm=<id>, opens
// it at once.
(function () {
  'use strict';
  const W = window.Woodshed;
  if (!W || typeof W.getJson !== 'function') return;
  const { h } = W;
  const PATH = '/api/my/config-confirm';
  const EVERY_MS = 4000;
  const ARM_MS = 1000;

  let open = null;
  // Changes closed with Escape: left alone until this tab is looked at again.
  const later = new Set();
  // Changes the person unticked: still unticked when a new one comes and the dialog is drawn again.
  const unticked = new Set();
  // The change the link names: shown even when closed before.
  let asked = new URLSearchParams(window.location.search).get('confirm');
  if (asked) {
    const url = new URL(window.location.href);
    url.searchParams.delete('confirm');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }

  const minutesLeft = (iso) => Math.max(1, Math.ceil((Date.parse(iso) - Date.now()) / 60_000));

  function table(rows) {
    return h('table', { class: 'confirm-rows' },
      h('thead', null, h('tr', null, h('th', null, 'Setting'), h('th', null, 'Now'), h('th', null, 'After'))),
      h('tbody', null, rows.map((r) => h('tr', null, h('td', null, r.what), h('td', { class: 'was' }, r.now), h('td', { class: 'now' }, r.after)))));
  }

  function show(waiting) {
    const asking = [...new Set(waiting.map((c) => c.by))];
    // Whose settings each is: the person's own, Console settings (everyone's), or the settings of the program the console
    // runs in, by its own name. The dialog names them, never "your settings" for what is not.
    const nameOf = (c) => (c.scope === 'console' ? 'Console settings' : c.scope && c.scope !== 'my' ? c.scopeLabel || 'Settings' : 'your settings');
    const names = [...new Set(waiting.map(nameOf))];
    const noteOf = (c) => (c.scope === 'console' ? 'Console settings apply to everyone on this console.' : c.scope && c.scope !== 'my' ? c.scopeNote || '' : '');
    const notes = [...new Set(waiting.map(noteOf).filter(Boolean))];
    const several = waiting.length > 1;
    // Boxes to tick: for several, or for one left alone that the person had unticked, which stays as they left it.
    const boxed = several || waiting.some((c) => unticked.has(c.id));
    // A change alone has no box to untick: it is the one asked about.
    const picked = new Set(waiting.map((c) => c.id).filter((id) => !unticked.has(id)));
    const go = h('button', { type: 'button', class: 'btn btn-primary', disabled: true });
    const deny = h('button', { type: 'button', class: 'btn btn-quiet' }, several ? 'Deny all' : 'Deny');
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const label = () => {
      go.textContent = !boxed ? 'Confirm' : !several ? 'Confirm' : picked.size === waiting.length ? `Confirm all ${waiting.length}` : `Confirm ${picked.size}`;
    };
    label();
    const changes = waiting.map((c) => {
      const box = boxed ? h('input', { type: 'checkbox', checked: picked.has(c.id), 'aria-label': `Confirm the change asked ${W.when(c.askedAt)}` }) : null;
      box?.addEventListener('change', () => {
        if (box.checked) {
          picked.add(c.id);
          unticked.delete(c.id);
        } else {
          picked.delete(c.id);
          unticked.add(c.id);
        }
        label();
        if (armed) go.disabled = picked.size === 0;
      });
      // Several: each in a box of its own with its checkbox, the whole box the click target.
      return boxed
        ? h('label', { class: 'toggle-row' }, box, h('span', null, h('span', { class: 'toggle-label' }, `Asked ${W.when(c.askedAt)}`), table(c.rows)))
        : table(c.rows);
    });
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'config-confirm-title' },
      h('h2', { id: 'config-confirm-title' }, several
        ? `Confirm ${waiting.length} changes to ${names.length === 1 ? names[0] : 'settings'}`
        : `Confirm a change to ${names[0]}`),
      h('p', { class: 'sub' }, `Asked through your command line sign-in “${asking.join('”, “')}”, which an agent may be using. Nothing changes unless you confirm.${notes.map((n) => ` ${n}`).join('')} ${several ? 'Untick any you do not want.' : ''}`),
      ...changes,
      h('p', { class: 'sub' }, `Expires in ${minutesLeft(waiting[0].expiresAt)} min.`),
      error,
      h('div', { class: 'dialog-actions' }, deny, go));
    let armed = false;
    setTimeout(() => {
      armed = true;
      go.disabled = picked.size === 0;
    }, ARM_MS);

    async function answer(ids, choice) {
      // While the answer is on its way, the poll leaves this dialog as it is, and the ticks are as they were at the click:
      // a box ticked meanwhile would be neither confirmed nor denied.
      if (open?.dialog === dialog) open.busy = true;
      const chosen = new Set(ids);
      for (const box of dialog.querySelectorAll('input[type="checkbox"]')) box.disabled = true;
      go.disabled = true;
      deny.disabled = true;
      error.hidden = true;
      const said = [];
      try {
        for (const id of ids) {
          const out = await W.postJson(`${PATH}/${id}/${choice}`, {});
          said.push(out);
        }
      } catch (err) {
        error.replaceChildren(...W.errorParts(err));
        error.hidden = false;
        deny.disabled = false;
        go.disabled = picked.size === 0;
        for (const box of dialog.querySelectorAll('input[type="checkbox"]')) box.disabled = false;
        if (open?.dialog === dialog) open.busy = false;
        return;
      }
      // Those not picked are denied with the rest: the dialog asked about each.
      if (choice === 'confirm') {
        for (const c of waiting) if (!chosen.has(c.id)) await W.postJson(`${PATH}/${c.id}/deny`, {}).catch(() => {});
      }
      dialog.close();
      // What changed and what did not, both: in a batch some may be made while the route refuses another.
      const refused = said.filter((s) => s.state === 'refused');
      const made = said.length - refused.length;
      if (refused.length) W.notify(`${made ? `Changed ${made}; ` : ''}Not changed${refused.length > 1 ? ` (${refused.length})` : ''}: ${refused[0].error}`);
      else W.notify(choice === 'deny' ? 'Denied: nothing changed' : said.length > 1 ? `Changed ${said.length} settings` : 'Changed');
    }
    go.addEventListener('click', () => { if (armed && picked.size) answer([...picked], 'confirm'); });
    deny.addEventListener('click', () => answer(waiting.map((c) => c.id), 'deny'));
    dialog.addEventListener('cancel', () => { for (const c of waiting) later.add(c.id); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      // Only its own: closed for a newer dialog, this close comes after that one is open.
      if (open?.dialog === dialog) open = null;
    });
    document.body.append(dialog);
    open = { dialog, ids: waiting.map((c) => c.id).join(), busy: false };
    dialog.showModal();
    deny.focus();
  }

  async function look() {
    if (document.hidden) return;
    let waiting;
    try {
      ({ waiting } = await W.getJson(PATH));
    } catch {
      // Not signed in, or a console from before it: nothing to ask.
      return;
    }
    if (!Array.isArray(waiting) || open?.busy) return;
    if (asked && waiting.some((c) => c.id === asked)) later.delete(asked);
    asked = null;
    const shown = waiting.filter((c) => !later.has(c.id));
    // The dialog open already asks about these, or nothing is left to ask: it stays as it is, or goes.
    if (open && open.ids === shown.map((c) => c.id).join()) return;
    if (open) open.dialog.close();
    if (shown.length) show(shown);
  }

  window.addEventListener('focus', () => {
    later.clear();
    look();
  });
  document.addEventListener('visibilitychange', look);
  setInterval(look, EVERY_MS);
  look();
})();
