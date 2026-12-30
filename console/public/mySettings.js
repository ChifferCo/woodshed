// My settings: what the signed-in person's own My Woodshed sessions are given. Only they see this page's values,
// and the token is write-only: once saved, the console never shows it again, not even to them.
window.Woodshed.settingsPage('/settings', (app, life) => {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;

  let me = null;
  let loadError = null;
  // Your own lines for tmux's config and a few dotfiles (shared/dotfiles.mjs). Your own lines for the repo's env files
  // are Repo settings (myRepoSettings.js).
  const FILE_ROWS = {
    'tmux-conf': {
      id: 'my-tmux', title: 'tmux', placeholder: 'set -g prefix C-a',
      about: 'Added after the image\'s tmux config. Yours wins where both set the same thing. Your next session picks it up.',
      after: 'Prefix then r reloads it in a running session.',
    },
    gitconfig: {
      id: 'my-gitconfig', title: 'git', placeholder: '[alias]\n\tco = checkout\n[pull]\n\trebase = true',
      about: 'Aliases, colors, and how diff, merge, pull, push and rebase behave. [user], credentials, URLs, includes, pagers, editors and paths are refused: the session already commits and signs in as you.',
      after: 'woodshed settings push fills this from ~/.gitconfig, leaving out what a session does not take.',
    },
    inputrc: {
      id: 'my-inputrc', title: 'readline', placeholder: 'set editing-mode vi',
      about: 'Your ~/.inputrc for the bash in your terminals, after the system\'s. An $include only of a file under /etc.',
      after: 'woodshed settings push fills this from ~/.inputrc.',
    },
    'bash-aliases': {
      id: 'my-bash-aliases', title: 'Shell aliases', placeholder: "alias ll='ls -la'",
      about: 'Alias lines only, one per line. No variables, no commands that run as the file is read, and no credentials.',
      after: 'woodshed settings push fills this from the aliases in ~/.bash_aliases, ~/.bashrc and ~/.zshrc.',
    },
  };
  const fileKeys = () => Object.keys(me?.files ?? {}).filter((key) => FILE_ROWS[key]);
  const files = {};
  // Each file's own editor, status line and pill, made the first time its row is drawn.
  const fileUi = {};
  function uiOf(key) {
    if (fileUi[key]) return fileUi[key];
    const editor = h('textarea', { id: `file-text-${key}`, class: 'field mono file-text', rows: key === 'tmux-conf' ? '14' : '8', spellcheck: 'false' });
    const ui = { editor, status: h('p', { class: 'form-note', role: 'status' }), pill: h('span', { class: 'pill' }) };
    editor.addEventListener('input', () => {
      if (files[key]) files[key].draft = editor.value;
      renderFilePill(key);
    });
    fileUi[key] = ui;
    return ui;
  }
  const repoSettings = window.WoodshedMyRepoSettings.create({ render, row: (...args) => row(...args), isOpen: (id) => open.has(id), setOpen: (id) => open.add(id) });
  const tokenInput = h('input', { id: 'claude-token', type: 'password', class: 'field mono', autocomplete: 'off', spellcheck: 'false', placeholder: 'sk-ant-oat01-…' });
  const status = h('p', { class: 'form-note', role: 'status' });
  const noStore = () => h('p', { class: 'form-note is-error' }, 'Nothing can be saved here yet. ', h('a', { href: '/secrets' }, 'Choose a store on Secrets & webhooks.'));

  // The cards whose change the console is still making. Most go through the AWS CLI and take a few seconds, so the
  // card says so and its buttons wait, rather than look as if the click did nothing.
  const busy = new Set();

  // One row's answer onto what the page has now, not what it had when the row was sent: another row may have saved since.
  function merge(answer) {
    me = { ...me, ...answer };
  }

  async function act({ card, note, working = 'Saving…', done, call }) {
    busy.add(card);
    note.textContent = working;
    note.classList.remove('is-error');
    render();
    try {
      await call();
      note.textContent = done;
    } catch (err) {
      note.textContent = err.message;
      note.classList.add('is-error');
    }
    busy.delete(card);
    render();
  }

  // The page is groups of rows (settingsRows.js): which are open is kept for the page's life, since it is drawn again
  // on each answer. A link or the search that names a row opens it.
  const { open, row, line, group, howTo } = window.WoodshedSettingsRows.create({ render });

  function change(path, body, done, working) {
    maskAgain(tokenInput);
    return act({
      card: 'token', note: status, working, done, call: async () => {
        me = await W.postJson(path, body);
        tokenInput.value = '';
        tokenInput.type = 'password';
        loadReviews();
      },
    });
  }

  // A sign-in file pasted into a card (Codex, Grok Build, OpenCode, Antigravity CLI) goes in a masked field with Show beside it, as
  // the design system's secret field says, and is always empty when drawn: its refresh token is never on the screen for
  // someone beside the person, or in a screenshot, until they ask. A password field keeps one line, which a file pasted
  // with its line breaks still is: JSON reads the same without them.
  function pastedSecret(id, placeholder) {
    return h('input', { id, type: 'password', class: 'field mono', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off', placeholder });
  }
  // A field left on Show is masked again as its save is sent, as the secret field says (it is not a form, so the Save button
  // does it): the paste is not on the screen while the request is made, or after the console refused it. Its Show button says Show.
  function maskAgain(input) {
    input.type = 'password';
    for (const button of document.querySelectorAll(`button[aria-controls="${input.id}"]`)) button.replaceWith(revealButtonFor(input));
  }
  function revealButtonFor(input) {
    const shown = input.type === 'text';
    return h('button', {
      type: 'button', class: 'btn btn-plain', 'aria-pressed': String(shown), 'aria-controls': input.id,
      onclick: (e) => {
        input.type = shown ? 'password' : 'text';
        e.currentTarget.replaceWith(revealButtonFor(input));
      },
    }, shown ? 'Hide' : 'Show');
  }

  // Shows what was pasted, to check it before Save. It is the person's own paste: a saved token is never sent back.
  function revealButton() {
    const shown = tokenInput.type === 'text';
    return h('button', {
      type: 'button', class: 'btn btn-plain', 'aria-pressed': String(shown), 'aria-controls': 'claude-token',
      onclick: (e) => {
        tokenInput.type = shown ? 'password' : 'text';
        e.currentTarget.replaceWith(revealButton());
      },
    }, shown ? 'Hide' : 'Show');
  }

  const codexStatus = h('p', { class: 'form-note', role: 'status' });

  function codexChange(path, body, done, working) {
    maskAgain(codexInput);
    return act({ card: 'codex', note: codexStatus, working, done, call: async () => { me = await W.postJson(path, body); codexInput.value = ''; codexInput.type = 'password'; loadReviews(); } });
  }

  const codexInput = pastedSecret('codex-auth', 'sk-… or the contents of ~/.codex/auth.json');

  function codexCard() {
    const set = me.codexAuth?.set;
    // The console's copy of a ChatGPT login runs out and the console never renews it (codexModels.mjs,
    // codexSignInFacts). A Codex session renews it for itself; a review cannot, and runs Codex on the team key instead.
    // Only that is worth a warning: with reviews off, an old copy changes nothing.
    const reviews = me.ownCodexForReviews;
    const expired = Boolean(set && reviews && me.codexAuth.expired);
    const login = set && me.codexAuth.kind === 'login';
    const pill = expired ? h('span', { class: 'pill is-warn' }, 'Expired for reviews')
      : set ? h('span', { class: 'pill is-ok' }, `Saved ${W.when(me.codexAuth.savedAt)}`)
        : h('span', { class: 'pill' }, 'Not set');
    const guideFor = (opts) => guide('codex', 'A ChatGPT login is saved back when a session stops, so you do this once.', opts);
    return row({
      id: 'codex', title: 'Codex', pill,
      value: expired
        ? `The copy of your ChatGPT login saved here ran out ${W.when(me.codexAuth.expiresAt)}, so reviews of your pull requests no longer run Codex on your plan`
        : set ? `Your own ${me.codexAuth.kind === 'key' ? 'API key' : login ? 'ChatGPT login' : 'sign-in'}, for Codex sessions${reviews ? ' and reviews of your pull requests' : ''}` : 'Sign in to use your own ChatGPT plan. Without one, Codex runs on the team\u2019s OpenAI key, if the console has one',
    },
      !set && h('p', { class: 'sub' }, 'Codex in New session. With nothing saved here, it uses the team’s OpenAI key, if there is one.'),
      statusSection([
        // When it was saved is on the pill already.
        ['Saved', !set ? 'Nothing yet' : me.codexAuth.kind === 'key' ? 'An API key' : login ? 'A ChatGPT login' : 'A sign-in'],
        expired ? ['Reviews', h('span', null, h('span', { class: 'pill is-warn' }, 'Expired'), ' They run Codex on the team’s OpenAI key if the console has one, or leave it out, until you sign in again or a Codex session of yours stops. Sessions still work.')]
          : login && reviews && me.codexAuth.expiresAt ? ['Reviews can use it', `Until ${W.when(me.codexAuth.expiresAt)}. A Codex session that stops renews it.`] : null,
      ], codexReviewsSwitch()),
      signInSection({
        id: 'codex', set, guideFor, input: codexInput,
        save: [
          h('button', { type: 'button', class: 'btn btn-open', disabled: !me.available || busy.has('codex'), onclick: () => codexChange('/api/my/codex-auth', { value: codexInput.value }, 'Saved. Your next Codex session uses it.') }, 'Save'),
          revealButtonFor(codexInput),
        ],
      }),
      removeFooter(set && h('button', {
        type: 'button', class: 'btn btn-quiet', disabled: busy.has('codex'), onclick: () => {
          if (window.confirm('Remove your Codex sign-in? Codex sessions then run on the team key, if there is one.')) codexChange('/api/my/codex-auth/remove', {}, 'Removed.', 'Removing…');
        },
      }, 'Remove sign-in')),
      !me.available && noStore(),
      codexStatus);
  }

  // Grok Build and OpenCode: each runs only on its owner's own sign-in (shared/agents.cjs), saved here as
  // users/<login>/<agent>-auth and handed to that person's own My Woodshed sessions alone. One card each, from the
  // registry's words. Their boxes and notes are made once and kept across draws, as Codex's are.
  const A = window.WoodshedAgents;
  const agentInputs = Object.fromEntries(A.OWN_SIGN_IN_AGENTS.map((id) => [id, pastedSecret(`${id}-auth`, A.agent(id).signIn.placeholder)]));
  const agentStatus = Object.fromEntries(A.OWN_SIGN_IN_AGENTS.map((id) => [id, h('p', { class: 'form-note', role: 'status' })]));

  function agentChange(id, path, body, done, working) {
    maskAgain(agentInputs[id]);
    return act({ card: id, note: agentStatus[id], working, done, call: async () => { me = await W.postJson(path, body); agentInputs[id].value = ''; agentInputs[id].type = 'password'; loadReviews(); } });
  }

  // Whether reviews of your pull requests may run this agent on your sign-in. On once a sign-in is saved here, unless
  // turned off; a first save from the command line starts it off until they turn it on. The default then includes it
  // (console/reviewAgents.mjs). A sign-in already saved when that default shipped,
  // or found in the secret store without a save on My settings since,
  // stays out until Reviews of my pull requests is set back to the default. A saved choice that leaves it out does
  // not, unless none of that choice can run, in which case the same default runs. The console adds the sign-in to the
  // agent's calls (console/reviewAgentProxy.mjs), never into the review session.
  function agentReviewsSwitch(id) {
    const a = A.agent(id);
    const loginReviewer = A.OWN_LOGIN_REVIEWERS.includes(id);
    if (!A.OWN_SIGN_IN_REVIEWERS.includes(id) && !loginReviewer) return null;
    const saved = Boolean(me.agentAuth?.[id]?.set);
    const on = Boolean(saved && me.ownAgentForReviews?.[id]);
    // The reviews answer is newer than `me` after Include every reviewer: that save returns `expanded` before the
    // next /api/my, and this switch's note has to follow it on the same draw.
    const widened = me.expandedReviewDefault !== false;
    const what = id === 'opencode' ? 'your Anthropic or OpenAI API key, of those saved here' : 'your sign-in';
    const onNote = widened
      ? `On: ${a.name} reviews the pull requests you open on ${what}, with the other reviewers that can, unless your own choice under Reviews of my pull requests leaves it out. If none of that choice can run, the default runs, and ${a.name} is included.`
      : `On: ${a.name} reviews a pull request you open when your reviewer choice names it. It is not in the default yet: include every reviewer under Reviews of my pull requests. Until then, a choice that can no longer run falls back to Claude Code and Codex.`;
    return h('div', { class: `toggle-row${on ? '' : ' is-off'}` },
      h('button', {
        type: 'button', class: 'switch-ui', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': `${id}-reviews-label`, disabled: !saved || !me.available || busy.has(id),
        onclick: () => agentChange(id, `/api/my/agent-auth/${id}/reviews`, { on: !on }, on ? (loginReviewer ? `Off: reviews of your pull requests no longer use your Google login.` : `Off: ${a.name} does not review your pull requests.`) : loginReviewer ? `On: reviews of your pull requests run ${a.name} on your own Google login.` : widened ? `On: ${a.name} reviews your pull requests, unless your own reviewer choice leaves it out. If none of that choice can run, the default includes it.` : `On: ${a.name} reviews your pull requests when your choice names it. Include every reviewer to put it in the default.`),
      }),
      h('span', { class: 'toggle-label', id: `${id}-reviews-label` }, 'Also use it for reviews of my pull requests'),
      loginReviewer ? h('p', { class: 'sub' }, on
        ? `On: reviews of your pull requests run ${a.name} on your own Google login, in place of the team\u2019s key. The review session never holds the login: the console adds it to ${a.name}\u2019s calls, as it does for Claude Code, and the review spends your Antigravity plan\u2019s limits, not an API meter. A pull request that ships its own agent hooks is not reviewed by ${a.name}.`
        : `Off: ${a.name} reviews your pull requests on the team\u2019s key, when the console has one, and your login stays unused.`)
      : h('p', { class: 'sub' }, on
        ? `${onNote} The console adds it to ${a.name}\u2019s calls; it never goes into the review session.${a.signIn.rotates && id === 'grok' ? ' The console refreshes a login that has expired when none of your Grok sessions is running; otherwise it is not used for reviews until one of them stops.' : ''}`
        : `Off: ${a.name} never reviews your pull requests. There is no team key for it.`),
      !saved && h('p', { class: 'why-off' }, 'Sign in below to turn this on.'));
  }

  function agentCard(id) {
    const a = A.agent(id);
    const saved = me.agentAuth?.[id];
    const set = Boolean(saved?.set);
    // A Grok login whose access token ended and that the console could not refresh (grokLogin.mjs): a status in words.
    const ended = set && saved.state === 'expired';
    const pill = ended ? h('span', { class: 'pill is-warn' }, 'Expired for reviews')
      : set ? h('span', { class: 'pill is-ok' }, `Saved ${W.when(saved.savedAt)}`) : h('span', { class: 'pill' }, 'Not set');
    // An agent with a team credential too (Antigravity) runs on that with no sign-in saved: a sign-in here is the plan to use.
    const optional = Boolean(a.signIn.optional);
    const guideFor = (opts) => guide(id, a.signIn.rotates ? `A login ${a.product} refreshes is saved back when a session stops, so you do this once.` : '', opts);
    return row({
      id, title: a.product, pill,
      value: ended ? `${(saved.why ?? 'Your saved login has expired').replace(/^the author's/, 'Your').replace(/the author's/g, 'yours')}. Reviews leave ${a.name} out until it is refreshed.`
        : set ? `Your own sign-in, for ${a.name} sessions${(A.OWN_SIGN_IN_REVIEWERS.includes(id) || A.OWN_LOGIN_REVIEWERS.includes(id)) && me.ownAgentForReviews?.[id] ? ' and reviews of your pull requests' : ''}`
          : optional ? `Sign in to use your own plan.${me.agents?.[id] ? ` Without one, ${a.name} runs on the team\u2019s key` : ''}`
            : `Sign in, and New session offers ${a.name}`,
    },
      !set && h('p', { class: 'sub' }, optional
        ? `${a.name} runs on your own sign-in when you save one here, which is your plan, and otherwise on the team’s key through the console, when it has one. In your My Woodshed sessions only: never in a shared session.`
        : `${a.name} runs only on your sign-in, in your My Woodshed sessions. Never in a shared session.`),
      statusSection([
        // Antigravity's team key is offered only where the console has one (`/api/my`'s agents, New session's own list).
        ['Saved', set ? 'Your own sign-in' : optional && me.agents?.[id] ? `Nothing yet: ${a.name} runs on the team’s key` : 'Nothing yet'],
        ended ? ['Reviews', h('span', null, h('span', { class: 'pill is-warn' }, 'Expired'), ` ${a.name} is left out until it is refreshed.`)] : null,
      ], agentReviewsSwitch(id)),
      signInSection({
        id, set, guideFor, input: agentInputs[id],
        save: [
          h('button', { type: 'button', class: 'btn btn-open', disabled: !me.available || busy.has(id), onclick: () => agentChange(id, `/api/my/agent-auth/${id}`, { value: agentInputs[id].value }, `Saved. Your next ${a.name} session uses it.`) }, 'Save'),
          revealButtonFor(agentInputs[id]),
        ],
      }),
      removeFooter(set && h('button', {
        type: 'button', class: 'btn btn-quiet', disabled: busy.has(id), onclick: () => {
          if (window.confirm(optional ? `Remove your ${a.product} sign-in? New ${a.name} sessions run on the team’s key until you save one again.` : `Remove your ${a.product} sign-in? New ${a.name} sessions are refused until you save one again.`)) agentChange(id, `/api/my/agent-auth/${id}/remove`, {}, 'Removed.', 'Removing…');
        },
      }, 'Remove sign-in')),
      !me.available && noStore(),
      agentStatus[id]);
  }

  // Whether reviews of your pull requests run Codex on your sign-in, when an admin has Codex review beside Claude Code.
  // On once a sign-in is saved, unless turned off, as the Claude token's switch is; the console adds the sign-in to
  // Codex's calls, never into the session.
  function codexReviewsSwitch() {
    const saved = me.codexAuth?.set;
    const on = Boolean(saved && me.ownCodexForReviews);
    return h('div', { class: `toggle-row${on ? '' : ' is-off'}` },
      h('button', {
        type: 'button', class: 'switch-ui', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': 'codex-reviews-label', disabled: !saved || !me.available || busy.has('codex'),
        onclick: () => codexChange('/api/my/codex-auth/reviews', { on: !on }, on ? 'Off: reviews of your pull requests run Codex on the team key.' : 'On: reviews of your pull requests run Codex on your sign-in.'),
      }),
      h('span', { class: 'toggle-label', id: 'codex-reviews-label' }, 'Also use it for reviews of my pull requests'),
      h('p', { class: 'sub' }, on
        ? 'On: Codex reviews of your pull requests use your sign-in. It stays in the console. An expired ChatGPT login is skipped until a Codex session refreshes it.'
        : 'Off: those reviews use the team\u2019s OpenAI key, or Codex does not review.'),
      !saved && h('p', { class: 'why-off' }, 'Sign in below to turn this on.'));
  }

  // Numbered steps for a card, each { text, command }: a command gets its own box and Copy, so copying one never
  // runs another (designSystem/README.md, "Commands to copy").
  function steps(...items) {
    return h('ol', { class: 'cmd-steps' }, items.map(({ title, text, command, see }) => h('li', null,
      title && h('p', { class: 'cmd-step-title' }, title),
      h('p', null, text),
      command && h('div', { class: 'value-row' }, h('code', { class: 'value-box' }, command), window.WoodshedRestoreParts.copyButton(command)),
      see && h('p', { class: 'form-note' }, see))));
  }

  // The steps to set an agent up on this computer, for someone who has never opened a terminal (shared/agents.cjs,
  // setupGuide; designSystem/components/SetupGuide): which computer first, then open the terminal, install, sign in, copy
  // and paste, each with what they should see. The computer is guessed from the browser and kept once picked.
  let setupOs = (() => {
    try { const kept = localStorage.getItem('woodshed-setup-os'); if (A.SETUP_OS.includes(kept)) return kept; } catch { /* no storage */ }
    return A.setupOsOf(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
  })();
  // Which computer the steps are for: one pick for the page, kept across visits.
  function osPicker() {
    const pick = (os) => {
      setupOs = os;
      try { localStorage.setItem('woodshed-setup-os', os); } catch { /* no storage */ }
      render();
    };
    return h('div', { class: 'setup-guide-os' },
      h('span', { class: 'setup-guide-label' }, 'Your computer'),
      seg('Your computer', A.SETUP_OS.map((os) => [os, { mac: 'Mac', windows: 'Windows', linux: 'Linux' }[os], `Steps for ${{ mac: 'a Mac', windows: 'Windows', linux: 'Linux' }[os]}`]), setupOs, pick));
  }
  // `picker` false when the card shows the picker already, above the command line's steps.
  function guide(id, after = '', { picker = true } = {}) {
    const g = A.setupGuide(id, setupOs);
    return h('div', { class: 'setup-guide' },
      picker && osPicker(),
      h('p', { class: 'form-note' }, g.run),
      steps(...g.steps),
      (g.alt || after) && h('p', { class: 'form-note' }, [g.alt, after].filter(Boolean).join(' ')));
  }

  // A saved sign-in folds its guide under How to…; it stays open across draws (a pick of computer redraws the page), as
  // the person left it.
  const openGuides = new Set();
  // The woodshed command line's way, which the card leads with: one command that installs the agent if it is missing,
  // runs its own login on the person's computer in a folder of its own, and saves it here (cli/agentSignIns.mjs). The
  // steps by hand and the paste box, an API key's way too, are folded under it.
  const CLI_SIGN_IN = ['claude', 'codex', 'grok', 'opencode', 'antigravity'];
  // Installing the command line and signing it in to this console: once on each computer.
  function cliSetUpSteps() {
    return [
      me.cliInstall
        ? { title: 'Install the woodshed command line', text: 'Once on this computer. Already have it? Skip this.', command: me.cliInstall }
        : { title: 'Install the woodshed command line', text: 'Once on this computer: whoever runs this console can tell you how. Already have it? Skip this.' },
      { title: 'Sign it in to this console', text: 'Your browser opens this console: check it shows the same code, and press Sign in the CLI. Once on this computer.', command: `woodshed login --console ${window.location.origin}` },
    ];
  }

  // How each card signs in, as the person last picked it: the command line, or by hand (which takes an API key too). The
  // command line's installer runs on a Mac or Linux, so Windows starts on by hand.
  const signInWay = new Map();
  const wayOf = (id) => signInWay.get(id) ?? (setupOs === 'windows' ? 'hand' : 'cli');

  // The command line's way: the one command, with setting the command line up (once on each computer) under a button.
  // @returns {Element[]}  the card's children, in order
  function cliSignIn(id, set) {
    const command = `woodshed sign-in ${id}`;
    const product = A.agent(id).product;
    const computers = (me.cli?.tokens ?? []).map((t) => t.name);
    const setUp = h('div', { class: 'setup-guide' }, osPicker(), setupOs === 'windows'
      ? h('p', { class: 'form-note' }, 'The woodshed command line runs on a Mac or Linux. On Windows, sign in by hand.')
      : [h('p', { class: 'form-note' }, A.setupGuide(id, setupOs).run), steps(A.setupGuide(id, setupOs).steps[0], ...cliSetUpSteps())]);
    // Setting the command line up is optional, once on each computer: an outline button shows and hides its steps, and
    // stays as the person left it across redraws.
    const key = `${id}-cli-setup`;
    const shown = openGuides.has(key);
    const toggle = h('button', {
      type: 'button', class: 'btn btn-plain', 'aria-expanded': String(shown), 'aria-controls': `${key}-steps`,
      onclick: () => { if (shown) openGuides.delete(key); else openGuides.add(key); render(); },
    }, shown ? 'Hide the setup \u25b4' : `${computers.length ? 'Set it up on another computer' : 'First time? Set up the woodshed command line'} \u25be`);
    // Each its own child of the card, which spaces them.
    return [
      // agy asks which sign-in, and stays open until told to quit: the person is told what to pick, here as on the terminal.
      h('p', { class: 'form-note' }, id === 'antigravity'
        ? `In a terminal: it installs ${product} if needed and opens it. Choose Google OAuth, sign in with your personal Google account, then type /exit. Your own login there is untouched.`
        : `In a terminal: it installs ${product} if needed and opens your browser to sign in. Your own login there is untouched.`),
      h('div', { class: 'value-row' }, h('code', { class: 'value-box' }, command), window.WoodshedRestoreParts.copyButton(command)),
      h('div', { class: 'set-actions' }, toggle),
      shown && h('div', { id: `${key}-steps` }, setUp),
    ];
  }

  // A sign-in card in three parts, the same on every agent (designSystem/components/SettingsRows, "Sign-in cards"):
  // Status (what is saved, then the switches), Sign in (the ways to save one), and a footer with Remove.
  function section(label, aside, ...body) {
    return h('div', { class: 'set-section' }, h('div', { class: 'set-section-head' }, h('span', { class: 'label' }, label), aside), ...body);
  }
  // What is saved, as a two-column list: a name in `sub`, its value in `ink`.
  function facts(...pairs) {
    const shown = pairs.filter(Boolean);
    return shown.length ? h('dl', { class: 'set-facts' }, shown.flatMap(([name, value]) => [h('dt', null, name), h('dd', null, value)])) : null;
  }
  function statusSection(rows, ...switches) {
    return section('Status', null, facts(...rows), ...switches);
  }
  function removeFooter(remove) {
    return remove ? h('div', { class: 'set-section set-section-foot' }, remove) : null;
  }

  /**
   * A sign-in card's Sign in part. For an agent the command line signs in, a switch on the part's own line between the
   * command line (the default) and by hand: the guide and the paste box, an API key's way too. Otherwise the guide (folded
   * once one is saved) and the box.
   * @param {{id: string, set: boolean, guideFor: (opts: {picker: boolean}) => Element, input: Element, save: Element[], label?: string}} parts
   *   `guideFor`: the steps by hand; `save`: Save and Show; `label`: the box's, when not a sign-in's
   */
  function signInSection({ id, set, guideFor, input, save, label: boxLabel = null, guideTitle = 'How to get a sign-in' }) {
    const title = set ? 'Sign in again' : 'Sign in';
    const label = h('label', { class: 'field-label', for: input.id }, h('span', null, boxLabel ?? (set ? 'Replace the sign-in' : 'Paste your sign-in')));
    const box = [h('div', { class: 'field-block' }, label, input, checkNote(id, input)), h('div', { class: 'set-actions' }, ...save)];
    if (!CLI_SIGN_IN.includes(id)) {
      return section(title, null, set ? keptOpen(id, howTo(guideTitle, guideFor({ picker: true }))) : guideFor({ picker: true }), ...box);
    }
    // The person's own press wins. Before one, something typed in the box keeps the card on by hand, so a redraw never
    // hides it; a press of Woodshed CLI with text in the box still shows the command (the text is kept, on By hand).
    const way = signInWay.get(id) ?? (input.value ? 'hand' : wayOf(id));
    const pick = (value) => { signInWay.set(id, value); render(); };
    // OpenCode's Save takes its own auth.json alone, never a provider's key (shared/agents.cjs, checkSignIn).
    // Codex and Grok Build take an API key too; the others their own sign-in alone.
    const byHand = ['codex', 'grok'].includes(id) ? 'The steps by hand, or paste an API key' : 'The steps by hand';
    const ways = seg(`How to sign in to ${A.agent(id).product}`, [['cli', 'Woodshed CLI', 'One command in a terminal'], ['hand', 'By hand', byHand]], way, pick);
    return section(title, ways, ...(way === 'cli' ? cliSignIn(id, set) : [guideFor({ picker: true }), ...box]));
  }

  function keptOpen(id, details) {
    details.open = openGuides.has(id);
    details.addEventListener('toggle', () => { if (details.open) openGuides.add(id); else openGuides.delete(id); });
    return details;
  }

  // Under a paste box: whether what was pasted looks like the sign-in, and the usual mistake in words if not (shared/
  // agents.cjs, pasteCheck). It reads the box as typed and never holds back Save: the console checks again.
  const checkNotes = {};
  function checkNote(id, input) {
    if (!checkNotes[id]) {
      const note = h('p', { class: 'paste-check', role: 'status', hidden: true });
      const update = () => {
        const check = A.pasteCheck(id, input.value);
        note.hidden = !check;
        note.replaceChildren(...(check ? [h('span', { class: `pill ${check.ok ? 'is-ok' : 'is-warn'}` }, check.ok ? '✓ Looks right' : 'Check this'), ' ', check.text] : []));
      };
      input.addEventListener('input', update);
      checkNotes[id] = { note, update };
    }
    checkNotes[id].update();
    return checkNotes[id].note;
  }

  function tokenCard() {
    const set = me.claudeToken.set;
    const pill = set
      ? h('span', { class: 'pill is-ok' }, `Saved ${W.when(me.claudeToken.savedAt)}`)
      : h('span', { class: 'pill is-warn' }, 'Not set');
    const how = guide('claude', 'Sessions already running keep the token they started with.');
    return row({
      id: 'claude', title: 'Claude', pill,
      value: set ? `Your own Claude plan${me.ownTokenForShared ? ', also for shared sessions you start' : ', for your My Woodshed sessions'}` : 'Sign in, and your My Woodshed sessions run on your own Claude plan',
    },
      statusSection([['Saved', set ? 'A Claude token' : 'Nothing yet']], sharedSwitch()),
      signInSection({
        id: 'claude', set, guideFor: () => how, input: tokenInput, guideTitle: 'How to make a token', label: set ? 'Replace the token' : 'Paste your token',
        save: [
          h('button', { type: 'button', class: 'btn btn-open', disabled: !me.available || busy.has('token'), onclick: () => change('/api/my/claude-token', { value: tokenInput.value }, 'Saved. Your next session uses it.') }, 'Save'),
          revealButton(),
        ],
      }),
      removeFooter(set && h('button', {
        type: 'button', class: 'btn btn-quiet', disabled: busy.has('token'), onclick: () => {
          if (window.confirm('Remove your Claude token? New My Woodshed sessions are refused until you save one again.')) {
            change('/api/my/claude-token/remove', {}, 'Removed.', 'Removing…');
          }
        },
      }, 'Remove token')),
      !me.available && noStore(),
      status);
  }

  // Whether the shared sessions you start, from GitHub or the console, and the questions you ask the bot in Slack, run on
  // your token too. Only with a token saved: removing it
  // turns this off in effect, though the choice is kept for the next token.
  function sharedSwitch() {
    const saved = me.claudeToken.set;
    const on = saved && me.ownTokenForShared;
    return h('div', { class: `toggle-row${on ? '' : ' is-off'}` },
      h('button', {
        type: 'button', class: 'switch-ui', role: 'switch', 'aria-checked': String(on), 'aria-labelledby': 'own-shared-label', disabled: !saved || !me.available || busy.has('token'),
        onclick: () => change('/api/my/claude-token/shared', { on: !on }, on ? 'Off: shared sessions you start, and questions you ask in Slack, run on the team key.' : 'On: shared sessions you start, and questions you ask in Slack, run on your plan.'),
      }),
      h('span', { class: 'toggle-label', id: 'own-shared-label' }, 'Also use it for shared sessions I start'),
      h('p', { class: 'sub' }, on
        ? 'On: shared sessions you start, and questions you ask the bot in Slack, run on your plan. Everyone can see and type into the shared sessions; a question is yours alone to open in the console, and anyone in its Slack thread can follow up there, on your plan. Your token stays in the console.'
        : 'Off: those sessions run on the team key.'),
      !saved && h('p', { class: 'why-off' }, 'Sign in below to turn this on.'),
      setByAdmin());
  }

  // An admin may set this switch from People: it spends your plan, so the page says who did and when. Your own change
  // takes the line away.
  function setByAdmin() {
    const set = me.ownTokenForSharedSet;
    if (!set || W.sameLogin(set.by, me.login)) return null;
    const when = new Date(set.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return h('p', { class: 'sub' }, `Turned ${me.ownTokenForShared ? 'on' : 'off'} by @${set.by} on ${when}.`);
  }

  // Connect GitHub: a sign-in that keeps its token, so your sessions push and open pull requests as you.
  const gitName = h('input', { id: 'git-name', class: 'field', autocomplete: 'name' });
  const gitEmail = h('input', { id: 'git-email', class: 'field mono', autocomplete: 'email' });
  const githubStatus = h('p', { class: 'form-note', role: 'status' });
  if (new URLSearchParams(window.location.search).get('connected')) {
    githubStatus.textContent = 'Connected. Your next session pushes as you.';
    window.history.replaceState(null, '', window.location.pathname);
  }

  // From a name and email save until one is saved: the fields hold what was typed, so a save that fails can be
  // corrected and sent again instead of typed from the start.
  let gitTyped = false;

  function githubChange(path, body, done, working) {
    return act({ card: 'github', note: githubStatus, working, done, call: async () => { me = await W.postJson(path, body); gitTyped = false; } });
  }

  function saveIdentity() {
    gitTyped = true;
    return githubChange('/api/my/github/identity', { name: gitName.value, email: gitEmail.value }, 'Saved. Your next session commits with it.');
  }

  function githubCard() {
    const gh = me.github;
    // The App's own name for itself, read from GitHub; before the console has read it, a plain description.
    const bot = me.app?.login ?? 'the console\'s GitHub App';
    const via = me.app?.slug ?? 'the App';
    // No App at all, on one person's machine: sessions push with its gh login, as that person.
    if (!gh.connected && !me.githubConnect && me.pushesWithGh) {
      return row({ id: 'my-github', title: 'GitHub', pill: h('span', { class: 'pill' }, 'Pushes as you'), value: 'Sessions push as you, with this machine\'s gh login.' });
    }
    // No App sign-in to connect through (a console that borrows its GitHub access from its host): sessions push as the App.
    if (!gh.connected && !me.githubConnect) {
      const app = me.app?.login ?? 'the GitHub App';
      return row({ id: 'my-github', title: 'GitHub', pill: h('span', { class: 'pill' }, `Pushes as ${app}`), value: `Sessions push and open pull requests as ${app}.` });
    }
    // Behind a host that connects people on its own, being unconnected is the exception: someone signed in to GitHub as
    // another account, or who disconnected. The card says so, and Connect is the quiet way back.
    if (!gh.connected && me.githubConnectAutomatic) {
      return row({ id: 'my-github', title: 'GitHub', pill: h('span', { class: 'pill' }, `Pushes as ${bot}`), value: 'Connect to have your sessions push and open pull requests as you' },
        h('p', { class: 'sub' }, `Sessions push as ${bot} until you connect. GitHub usually connects on its own; it did not this time, or you disconnected.`),
        h('div', { class: 'set-actions' }, h('a', { class: 'btn btn-quiet', href: me.githubConnectHref }, 'Connect GitHub')),
        githubStatus);
    }
    if (!gh.connected) {
      return row({ id: 'my-github', title: 'GitHub', pill: h('span', { class: 'pill' }, `Pushes as ${bot}`), value: 'Connect to have your sessions push and open pull requests as you' },
        h('p', { class: 'sub' }, `Connect so sessions push as you, marked “via ${via}”. The console keeps the token, and only your private sessions get it.`),
        h('div', { class: 'set-actions' }, h('a', { class: 'btn btn-open', href: me.githubConnectHref ?? '/auth/connect' }, 'Connect GitHub')),
        githubStatus);
    }
    if (document.activeElement !== gitName && !gitTyped) gitName.value = gh.name ?? '';
    if (document.activeElement !== gitEmail && !gitTyped) gitEmail.value = gh.email ?? '';
    return row({
      id: 'my-github', title: 'GitHub',
      pill: h('span', { class: 'pill is-ok' }, me.githubConnectAutomatic ? `Pushes as ${W.personText(me.login)}` : `Connected as ${W.personText(me.login)}`),
      value: gh.name || gh.email ? `Commits as ${[gh.name, gh.email].filter(Boolean).join(' \u00b7 ')}` : 'Your sessions push and open pull requests as you',
    },
      h('p', { class: 'sub' }, me.githubConnectAutomatic
        ? `Sessions push as you, marked “via ${via}”. Disconnect ends the token, and running sessions push as ${bot} within 5 minutes.`
        : `Disconnect ends the token, and running sessions push as ${bot} within 5 minutes.`),
      h('div', { class: 'lgrid2' },
        h('label', { class: 'field-label', for: 'git-name' }, h('span', null, 'Commits as'), gitName),
        h('label', { class: 'field-label', for: 'git-email' }, h('span', null, 'Email'), gitEmail)),
      h('div', { class: 'set-actions' },
        h('button', { type: 'button', class: 'btn btn-open', disabled: busy.has('github'), onclick: saveIdentity }, 'Save'),
        h('button', {
          type: 'button', class: 'btn btn-quiet', disabled: busy.has('github'), onclick: () => {
            if (window.confirm(`Disconnect GitHub? Your sessions go back to pushing as ${bot}.`)) githubChange('/api/my/github/disconnect', {}, 'Disconnected.', 'Disconnecting…');
          },
        }, 'Disconnect')),
      githubStatus);
  }

  // Your own Postgres and Mongo, which only your private sessions connect to. The db-admin task makes, resets and drops
  // them in about a minute, copying the template; the page asks again while one runs.
  const DB_WORK = { create: 'Making them…', reset: 'Copying the template again…', remove: 'Removing them…' };
  const dbStatus = h('p', { class: 'form-note', role: 'status' });
  let dbRefresh = null;

  function databasesChange(body, working) {
    return act({ card: 'databases', note: dbStatus, working, done: '', call: async () => { me = await W.postJson('/api/my/databases', body); } });
  }

  function watchDatabases() {
    clearTimeout(dbRefresh);
    if (me.databases?.status !== 'working') return;
    dbRefresh = life.timeout(() => W.getJson('/api/my').then((answer) => { me = answer; render(); }, () => watchDatabases()), 10_000);
  }

  const restore = window.WoodshedRestore.createRestore({ getMe: () => me, setMe: (answer) => { me = answer; }, render, life });

  // From your computer: a token for woodshed-db.mjs, shown once, since the console keeps only its hash.
  let tunnelToken = null;
  let tunnelCopied = false;
  const tunnelStatus = h('p', { class: 'form-note', role: 'status' });

  function tunnelChange(path, working) {
    return act({
      card: 'tunnel', note: tunnelStatus, working, done: '', call: async () => {
        const answer = await W.postJson(path, {});
        tunnelToken = answer.tunnelToken ?? null;
        tunnelCopied = false;
        me = answer;
      },
    });
  }

  function tunnelCommand(token) {
    const origin = window.location.origin;
    return `curl -fsSO ${origin}/static/woodshed-db.mjs\nWOODSHED_TOKEN=${token} node woodshed-db.mjs ${origin}`;
  }

  // What the installation hosts: a database on each engine, all with the one name.
  function databasesLine(db) {
    const labels = db.labels ?? [];
    const several = labels.length > 1;
    const named = labels.join(' and ');
    return [
      several ? `A ${named} database, each called ` : `A ${named} database called `, h('code', null, db.name),
      `. Copied from the shared template. Only your private sessions connect, and the user reaches nothing else. Open ${several ? 'them' : 'it'} from Open ▾.`,
    ];
  }

  function tunnelSection() {
    const tunnel = me.tunnel;
    if (!tunnel?.available || me.databases.status !== 'ready') return null;
    const command = tunnelToken && tunnelCommand(tunnelToken);
    const copy = command && h('button', {
      type: 'button', class: 'btn btn-plain',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(command);
          tunnelCopied = true;
          render();
        } catch {
          window.alert('The browser would not copy. Select the text and copy it by hand.');
        }
      },
    }, tunnelCopied ? 'Copied' : 'Copy');
    return h('div', { class: 'tunnel' },
      h('h3', null, 'From your computer'),
      h('p', { class: 'sub' }, 'Run the command, then connect to the ', tunnel.kinds.length === 1 ? 'string' : 'strings', ' it prints. Needs Node 18.3 or later. The token lasts 12 hours. Making a new one, or Revoke, ends it and closes its connections.'),
      command && h('div', { class: 'value-row' }, h('code', { class: 'value-box' }, command), copy),
      command && h('p', { class: 'form-note' }, 'Shown this once: the console keeps only a hash of it.'),
      !command && tunnel.expiresAt && h('p', { class: 'form-note' }, `A token works until ${W.when(tunnel.expiresAt)}.`),
      h('div', { class: 'set-actions' },
        h('button', { type: 'button', class: 'btn btn-open', disabled: busy.has('tunnel'), onclick: () => tunnelChange('/api/my/tunnel-token', 'Making a token…') }, tunnel.expiresAt ? 'Make a new token' : 'Make a token'),
        tunnel.expiresAt && h('button', {
          type: 'button', class: 'btn btn-quiet', disabled: busy.has('tunnel'), onclick: () => { tunnelToken = null; tunnelChange('/api/my/tunnel-token/remove', 'Revoking…'); },
        }, 'Revoke')),
      tunnelStatus);
  }

  // The computers the woodshed command line is signed in on as you (console/cliSignIn.mjs), each with Revoke. A sign-in
  // is made by `woodshed login` and approved on the console's /cli page, never here: this row only lists and ends them.
  const cliStatus = h('p', { class: 'form-note', role: 'status' });

  // Your Slack account on People, which questions you ask the bot in Slack find you by. One matched by email runs your
  // questions on your Claude only once you (or an admin, on People) confirm it is you: Slack can give a work email to
  // someone new, and their questions would then spend your plan. Not me takes the link away for good.
  const slackStatus = h('p', { class: 'form-note', role: 'status' });
  function slackChange(path, body, done) {
    return act({ card: 'slack', note: slackStatus, done, call: async () => { me = await W.postJson(path, body); } });
  }
  function slackCard() {
    if (!me.slack) return null;
    const link = me.slack.link;
    if (!link) {
      return row({ id: 'my-slack', title: 'Slack', pill: h('span', { class: 'pill' }, 'Not linked'), value: 'An admin links your Slack account on People' },
        h('p', { class: 'sub' }, 'The console matches it by your GitHub email when you sign in, if Slack has the same one. Until then, questions you ask the bot in Slack run on the team key.'));
    }
    const name = link.name || link.slackId;
    if (link.confirmed) {
      return row({ id: 'my-slack', title: 'Slack', pill: h('span', { class: 'pill is-ok' }, 'Confirmed'), value: `Linked to ${name}` },
        h('p', { class: 'sub' }, link.how === 'manual' ? 'An admin linked it on People.' : 'Matched by your email, and confirmed.'),
        slackStatus);
    }
    return row({ id: 'my-slack', title: 'Slack', pill: h('span', { class: 'pill' }, 'Not confirmed'), value: `Matched by your email to ${name}. Is this you?` },
      h('p', { class: 'sub' }, `Questions you ask the bot in Slack run on your Claude only once you confirm this is your Slack account. If ${name} is not you, say so: the link goes, and the console does not match that account to you again.`),
      h('div', { class: 'set-actions' },
        h('button', { type: 'button', class: 'btn btn-open', disabled: busy.has('slack'), onclick: () => slackChange('/api/my/slack/confirm', { slackId: link.slackId }, 'Confirmed.') }, 'Yes, this is me'),
        h('button', {
          type: 'button', class: 'btn btn-quiet', disabled: busy.has('slack'), onclick: () => {
            if (window.confirm(`${name} is not you? The link goes, and it is not matched to you again.`)) slackChange('/api/my/slack/decline', { slackId: link.slackId }, 'Taken away.');
          },
        }, 'Not me')),
      slackStatus);
  }

  function cliCard() {
    if (!me.cli) return null;
    const tokens = me.cli.tokens ?? [];
    const pill = tokens.length
      ? h('span', { class: 'pill is-ok' }, `${tokens.length} signed in`)
      : h('span', { class: 'pill' }, 'None');

    return row({
      id: 'my-cli', title: 'Command line', pill,
      value: tokens.length ? tokens.map((t) => t.name).join(', ') : 'Sign the woodshed command line in on your computer',
    },
      h('p', { class: 'sub' }, 'One sign-in per computer, approved in this browser. Each lasts 90 days. Revoke ends it at once.'),
      tokens.length ? howTo('How to sign in on another computer', steps(...cliSetUpSteps())) : steps(...cliSetUpSteps()),
      tokens.length > 0 && h('div', { class: 'set-rows' }, tokens.map((t) => h('div', { class: 'set-row' },
        h('div', null,
          h('div', { class: 'set-name' }, t.name),
          h('div', { class: 'set-help' }, `Signed in ${W.when(t.createdAt)} · last used ${W.when(t.lastUsedAt ?? t.createdAt)} · ends ${W.when(t.expiresAt)}`)),
        h('div', { class: 'set-value' }, h('button', {
          type: 'button', class: 'btn btn-quiet', disabled: busy.has('cli'),
          onclick: () => act({ card: 'cli', note: cliStatus, working: 'Revoking…', done: `${t.name} is signed out.`, call: async () => { me = await W.postJson(`/api/my/cli-tokens/${t.id}/revoke`, {}); } }),
        }, 'Revoke'))))),
      cliStatus);
  }

  // Each repo whose sessions cannot start (databaseGate.mjs), where the console makes no databases of yours to show
  // them beside: every other repo still starts.
  function blockersCard() {
    const blockers = Object.values(me.projectBlockers ?? {});
    if (!blockers.length) return null;
    return h('section', { class: 'set-card', id: 'my-blockers' },
      h('div', { class: 'set-head' }, h('h2', null, 'Repos that need setup')),
      h('p', { class: 'sub' }, 'Sessions cannot start on these yet. Every other repo still starts.'),
      ...blockers.map((blocker) => W.blockerCard(blocker)));
  }

  function databasesCard() {
    const db = me.databases;
    if (!db?.available) return null;
    const pill = {
      none: h('span', { class: 'pill' }, 'Not made yet'),
      working: h('span', { class: 'pill is-warn' }, DB_WORK[db.action] ?? 'Working…'),
      ready: me.restore?.status === 'applying'
        ? h('span', { class: 'pill is-work' }, 'Swapping in a restore')
        : h('span', { class: 'pill is-ok' }, `Ready since ${W.when(db.finishedAt)}`),
      failed: h('span', { class: 'pill is-warn' }, 'Failed'),
    }[db.status];
    const make = h('button', { type: 'button', class: 'btn btn-open', disabled: busy.has('databases'), onclick: () => databasesChange({}, 'Starting the copy…') }, db.status === 'failed' ? 'Try again' : 'Make my databases');
    const restoreBusy = restore.busy();
    const reset = h('button', {
      type: 'button', class: 'btn btn-quiet', disabled: busy.has('databases') || restoreBusy,
      onclick: () => W.confirmChange({
        title: 'Reset your databases?',
        before: `${db.name}, with whatever your sessions put in it`,
        after: 'A fresh copy of the template: the default branch\'s migrations and seed data, as of the last session image',
        effect: 'Your private sessions lose their connection while it runs, about a minute. Shared sessions are not touched.',
        word: 'reset',
        goLabel: 'Reset my databases',
        run: () => databasesChange({ confirm: 'reset' }, 'Starting the reset…'),
      }),
    }, 'Reset my data…');
    const named = (db.labels ?? []).join(' and ');
    const value = {
      none: me.claudeToken.set ? 'Your own copy of the databases, for your private sessions alone' : 'Made when you save your Claude token',
      working: 'Copying takes about a minute, and New session waits for it',
      ready: [named ? `${named}, called ` : 'Called ', h('code', null, db.name), ': only your private sessions connect'],
      failed: 'The last try failed: open this for why',
    }[db.status];
    // A copy or a restore under way keeps its row open: its progress is what the person came for.
    if (db.status === 'working' || restore.busy()) open.add('my-databases');
    return row({ id: 'my-databases', title: 'Your databases', pill, value },
      h('p', { class: 'sub' }, ...databasesLine(db)),
      db.status === 'working' && h('p', { class: 'sub' }, `Started ${W.when(db.startedAt)}.`),
      db.status === 'failed' && h('p', { class: 'form-note is-error' }, `The last try failed: ${db.error ?? 'no reason given'}.`),
      db.status !== 'working' && h('div', { class: 'set-actions' }, db.status === 'ready' ? reset : make,
        db.status === 'ready' && restoreBusy && h('span', { class: 'form-note' }, 'Waits for the restore to finish.')),
      dbStatus,
      restore.section(),
      tunnelSection());
  }

  // What your private sessions keep between them: MCP logins, Claude's memory and settings, and transcripts.
  const homeStatus = h('p', { class: 'form-note', role: 'status' });

  function homeCard() {
    const home = me.home;
    return row({
      id: 'my-home', title: 'MCP logins and Claude memory',
      pill: home.saved ? h('span', { class: 'pill is-ok' }, `Kept · ${(home.bytes / 1024 / 1024).toFixed(1)} MB`) : h('span', { class: 'pill' }, 'Nothing kept yet'),
      value: home.saved ? `Your ~/.claude, last kept ${W.when(home.savedAt)}` : 'Your ~/.claude is kept from your first private session on',
    },
      h('p', { class: 'sub' }, 'Log in to an MCP in any private session. Your ', h('code', null, '~/.claude'),
        ' is kept while one runs and when it stops, and the next session starts with it. Settings stay in step across running sessions within 20 seconds. Forget it once none is running.'),
      home.saved && h('div', { class: 'set-actions' }, h('button', {
        type: 'button', class: 'btn btn-quiet', disabled: busy.has('home'), onclick: () => {
          if (!window.confirm('Forget your kept Claude home? MCP logins, memory, your shared settings and the conversations Resume would reopen are deleted.')) return;
          act({ card: 'home', note: homeStatus, working: 'Forgetting…', done: 'Forgotten.', call: async () => { me = await W.postJson('/api/my/home/forget', {}); } });
        },
      }, 'Forget it')),
      homeStatus);
  }

  async function openFile(key) {
    const { status } = uiOf(key);
    status.textContent = '';
    if (!files[key]) {
      try {
        files[key] = await W.getJson(`/api/my/files/${key}`);
      } catch (err) {
        status.textContent = err.message;
        status.classList.add('is-error');
      }
    }
    render();
  }

  // `reloadEditor` puts the answer in the editor, as Clear mine needs. It is done once the answer is in: the render
  // that shows "Saving…" would otherwise fill the editor with the lines being cleared.
  function fileChange(key, path, body, done, { reloadEditor = false } = {}) {
    const { editor, status } = uiOf(key);
    return act({
      card: `files-${key}`, note: status, done, call: async () => {
        files[key] = await W.postJson(path, body);
        if (reloadEditor) editor.dataset.key = '';
        me = await W.getJson('/api/my');
      },
    });
  }

  function renderFilePill(key) {
    const f = files[key];
    const { pill } = uiOf(key);
    if (!f) return pill.replaceChildren('…');
    const changed = f.draft !== undefined && f.draft !== f.text;
    const saved = me.files?.[key]?.savedAt;
    pill.className = `pill${changed ? ' is-warn' : f.custom ? ' is-ok' : ''}`;
    if (changed) pill.textContent = 'Unsaved changes';
    else if (f.sharedText) pill.textContent = f.custom ? `Shared + yours, saved ${W.when(saved)}` : 'Shared only';
    else pill.textContent = f.custom ? `Yours, saved ${W.when(saved)}` : 'None';
  }

  function sharedFileBlock(f, name) {
    const lines = f.sharedText ? f.sharedText.replace(/\n+$/, '').split('\n').length : 0;
    return h('details', { class: 'shared-file' },
      h('summary', null, h('span', null, `Shared ${name}`), h('span', { class: 'sub' }, lines ? ` · ${lines} line${lines === 1 ? '' : 's'}` : ' · empty')),
      h('pre', { class: 'mono shared-text' }, f.sharedText || 'Nothing yet.'),
      h('p', { class: 'sub' }, 'It comes with the session image (session/tmux.conf in the repo).'));
  }

  function fileRow(key) {
    const f = files[key];
    const { editor, status, pill } = uiOf(key);
    const text = FILE_ROWS[key];
    const busyHere = busy.has(`files-${key}`);
    if (f && editor.dataset.key !== key) {
      editor.value = f.draft ?? f.text;
      editor.dataset.key = key;
    }
    editor.disabled = !f || !me.available;
    // Read-only, not disabled, while it saves: the text stays selectable, and what is typed then can't be lost to the
    // answer, which has no draft and would not show it as unsaved.
    editor.readOnly = busyHere;
    editor.placeholder = text.placeholder;
    renderFilePill(key);
    const label = me.files?.[key]?.label ?? key;
    const shared = Boolean(f?.sharedText);
    const cleared = shared ? `Your sessions use the shared ${label} alone.` : `Your sessions get none of your own lines for ${label}.`;
    return row({
      id: text.id, title: text.title, pill,
      value: f?.custom ? `Your own lines, after the ${shared ? 'shared' : 'session\'s'} ${label}` : shared ? `The shared ${label}, and your own lines after it once you add some` : `Your own lines for ${label}, once you add some`,
    },
    h('p', { class: 'sub' }, text.about),
    shared && sharedFileBlock(f, label),
    h('label', { class: 'field-label', for: editor.id }, h('span', null, `Your own lines for ${label}`)),
    editor,
    text.after && h('p', { class: 'sub' }, text.after),
    h('div', { class: 'set-actions' },
      h('button', {
        type: 'button', class: 'btn btn-open', disabled: !f || !me.available || busyHere,
        onclick: () => fileChange(key, `/api/my/files/${key}`, { text: editor.value }, editor.value.trim()
          ? `Saved your lines for ${label}. Your next session uses them.`
          : cleared),
      }, 'Save'),
      f?.custom && h('button', {
        type: 'button', class: 'btn btn-quiet', disabled: busyHere,
        onclick: () => {
          if (!window.confirm(`Clear your own lines for ${label}? ${cleared}`)) return;
          fileChange(key, `/api/my/files/${key}/reset`, {}, cleared, { reloadEditor: true });
        },
      }, 'Clear mine')),
    status);
  }

  function fileRows() {
    return me ? fileKeys().map(fileRow) : [];
  }

  // Your own pause and stop times, for your My Woodshed sessions. Empty is the console's number.
  const limitInputs = {
    idleHours: h('input', { id: 'limit-idle', class: 'field mono', type: 'number', min: '0.25', max: '24', step: '0.25', inputmode: 'decimal' }),
    lifetimeHours: h('input', { id: 'limit-lifetime', class: 'field mono', type: 'number', min: '1', max: '24', step: '1', inputmode: 'decimal' }),
  };
  const limitStatus = h('p', { class: 'form-note', role: 'status' });
  let limitsTyped = false;

  // The project New session opens on for you, on a console with more than one (GET /api/my/projects).
  let projects = null;
  const projectSelect = h('select', { id: 'default-project', class: 'field' });
  const projectStatus = h('p', { class: 'form-note', role: 'status' });

  function projectCard() {
    if (!projects || projects.projects.length < 2) return null;
    if (document.activeElement !== projectSelect && !busy.has('project')) {
      projectSelect.replaceChildren(...projects.projects.map((p) => h('option', { value: p.name }, `${p.name} \u00b7 ${p.repo}`)));
      projectSelect.value = projects.defaultProject;
    }
    projectSelect.disabled = busy.has('project');
    return line('My default project', [
      projects.saved ? 'The repo New session opens on.' : 'New session opens on the console\u2019s default until you pick one.',
      ' You can still pick another for one session.', projectStatus,
    ], [h('label', { class: 'sr-only', for: 'default-project' }, 'My default project'), projectSelect], { id: 'my-project' });
  }
  // Saved as it is picked, as a switch is: the row has no Save.
  projectSelect.addEventListener('change', () => act({
    card: 'project', note: projectStatus, done: 'Saved.',
    call: async () => { projects = await W.postJson('/api/my/projects/default', { project: projectSelect.value }); },
  }));

  // What your private sessions run claude or codex in (session/agentPane.mjs): tmux, or Herdr's terminal runtime, which
  // your own Herdr can attach to. One pick, saved as it is picked (designSystem/components/SettingsRows). Your next
  // private session reads it; shared sessions, reviews, QA and questions are in tmux whatever it says.
  const terminalStatus = h('p', { class: 'form-note', role: 'status' });
  function terminalCard() {
    const current = me.terminal === 'herdr' ? 'herdr' : 'tmux';
    const pick = (terminal) => act({
      card: 'terminal', note: terminalStatus, done: 'Saved. Your next private session starts in it; running ones keep theirs.',
      call: async () => { merge(await W.postJson('/api/my/terminal', { terminal })); },
    });
    return line('Agent terminal', [
      current === 'herdr'
        ? 'Your private sessions run their agent in Herdr. The TUI tab attaches to it, and so can your own Herdr.'
        : 'Your private sessions run their agent in tmux.',
      ' Shared sessions, reviews and the Terminal tab use tmux either way.', terminalStatus,
    ], seg('Agent terminal', [['tmux', 'tmux', 'Run the agent in tmux'], ['herdr', 'Herdr', 'Run the agent in Herdr’s terminal runtime']], current, pick, busy.has('terminal') || !me.available), { id: 'my-terminal' });
  }

  // Whether Chat shows claude's words as it writes them (session/liveChat). Your next private session reads it.
  const liveChatStatus = h('p', { class: 'form-note', role: 'status' });
  function liveChatCard() {
    const pick = (value) => act({
      card: 'liveChat', note: liveChatStatus, done: 'Saved. Your next private session starts with it; running ones stay as they are.',
      call: async () => { merge(await W.postJson('/api/my/live-chat', { on: value === 'on' })); },
    });
    return line('Live Chat', [
      me.liveChat
        ? 'Chat shows Claude\u2019s words as it writes them. Claude has no /ultrareview in these sessions, and Remote Control works once you sign in with /woodshed:remote-control, which turns this off for that session.'
        : 'Chat shows each of Claude\u2019s messages once it is finished.',
      ' Private Claude Code sessions only.', liveChatStatus,
    ], seg('Live Chat', [['off', 'Off', 'Show each message once it is finished'], ['on', 'On', 'Show Claude\u2019s words as it writes them']], me.liveChat ? 'on' : 'off', pick, busy.has('liveChat') || !me.available), { id: 'my-live-chat' });
  }

  // Whether the console posts your sessions' pull requests to Slack as you, with your own token, once one passed its review and
  // suites (prAnnouncer.mjs). Off by default. Turning it On signs you in to Slack from here (slackMcpLogin.mjs): Slack's
  // own Allow page opens, and since it sends the browser to an address only a computer running claude answers, you paste
  // the address it landed on. The sign-in is kept for your private sessions; the channel is the bot's own, never typed.
  const slackPostStatus = h('p', { class: 'form-note', role: 'status' });
  // The address holds Slack's one-use code, so it is a secret field: masked, with Show beside it, and emptied once used.
  const slackPostUrl = pastedSecret('slack-post-url', 'http://localhost:3118/callback?code=…');
  slackPostUrl.style.cssText = 'width: 24rem; max-width: 100%';
  // Between Slack's page opening and the address being pasted: null, or the start of the sign-in.
  let slackPostPasting = false;
  // The destinations come with the page's read and the row's own answers, not with other settings' answers.
  let slackPostPlaces = [];
  let slackPostChanged = false;
  function slackPostCard() {
    const current = me.slackPost ?? { on: false, connected: null, expired: false };
    if (me.slackChannels) {
      slackPostPlaces = me.slackChannels;
      slackPostChanged = Boolean(me.slackChannelsChanged);
    }
    const who = current.connected;
    const disabled = busy.has('slackPost') || !me.available;
    const post = (path, body, done) => act({
      card: 'slackPost', note: slackPostStatus, done,
      call: async () => {
        let answer;
        try {
          answer = await W.postJson(path, body);
        } catch (err) {
          // Turning On was refused because the destinations changed: show the ones there are now before the next try.
          if (body?.on === true) me = await W.getJson('/api/my').catch(() => me);
          throw err;
        }
        me = { ...me, ...answer };
        // Disconnect says whether Slack confirmed revoking the sign-in: if not, a copy a session holds may still work.
        if (answer.slackRevoked === false) throw new Error('Disconnected here, but Slack did not confirm revoking the sign-in. Remove it in Slack\u2019s app settings to be sure.');
      },
    });
    // Slack's page is opened in the click itself, which a browser lets through: the address comes after.
    const connect = async (turnOn) => {
      const tab = window.open('', '_blank');
      busy.add('slackPost');
      slackPostStatus.textContent = 'Opening Slack…';
      slackPostStatus.classList.remove('is-error');
      render();
      try {
        const { url } = await W.postJson('/api/my/slack-post/connect', {});
        if (tab) tab.location.href = url;
        else window.open(url, '_blank');
        slackPostPasting = turnOn ? 'on' : 'reconnect';
        slackPostUrl.value = '';
        maskAgain(slackPostUrl);
        slackPostStatus.textContent = 'In Slack press Allow. If the page doesn\u2019t load, copy the address and paste it here.';
      } catch (err) {
        tab?.close();
        slackPostStatus.textContent = 'Slack wasn\u2019t connected. Try again.';
        slackPostStatus.classList.add('is-error');
      }
      busy.delete('slackPost');
      render();
    };
    const finish = async () => {
      const turnOn = slackPostPasting === 'on';
      busy.add('slackPost');
      slackPostStatus.textContent = 'Connecting…';
      slackPostStatus.classList.remove('is-error');
      render();
      let connected = false;
      try {
        const pasted = slackPostUrl.value;
        slackPostUrl.value = '';
        maskAgain(slackPostUrl);
        merge(await W.postJson('/api/my/slack-post/complete', { url: pasted }));
        connected = true;
        // With a channel to post to, posting waits for a yes given once the status line has named it: connecting is not that yes.
        const waits = turnOn && slackPostPlaces.length > 0;
        if (turnOn && !waits) merge(await W.postJson('/api/my/slack-post', { on: true, places: Object.fromEntries(slackPostPlaces.map((d) => [d.project, d.channel])) }));
        slackPostPasting = false;
        slackPostStatus.textContent = waits ? 'Connected. Turn it On to post there.' : '';
      } catch (err) {
        slackPostPasting = false;
        if (connected) {
          // Signed in, but the destinations changed since they were shown: read them again and leave it Off for a fresh yes.
          me = await W.getJson('/api/my').catch(() => me);
          slackPostStatus.textContent = `Slack is connected, but posting is still Off: ${err.message} Turn it On again.`;
        } else {
          slackPostStatus.textContent = 'Slack wasn\u2019t connected. Try again.';
        }
        slackPostStatus.classList.add('is-error');
        console.warn('Slack sign-in not completed:', err.message);
      }
      busy.delete('slackPost');
      render();
    };
    // One line, only while signed in: who, and where the console\u2019s bot posts pull requests (the destinations the next
    // On agrees to are the ones read with the page; the console checks them again).
    const places = slackPostPlaces;
    const channels = [...new Set(places.map((d) => d.channel))];
    const note = [];
    if (who) {
      note.push(current.expired ? 'Slack sign-in expired' : `Connected as ${who.name ? `@${who.name}` : 'you'}${who.team ? ` in ${who.team}` : ''}`);
      note.push(` \u00b7 ${channels.length > 1 ? `posts to ${places.map((d) => `${d.channel} for ${d.project}`).join(', ')}` : channels.length ? `posts to ${channels[0]}` : 'no PR channel set yet'}`);
    }
    if (current.on && slackPostChanged) note.push(h('p', { class: 'form-note is-error' }, 'A destination changed since you turned this On, so nothing is posted there. Turn it Off and On again to agree to the new one.'));
    const text = 'When a pull request of one of your private sessions passes its review and suites, the session posts it to Slack as you.';
    const controls = [
      seg('Post my sessions\u2019 PRs to Slack', [['off', 'Off', 'Do not post my sessions\u2019 PRs'], ['on', 'On', 'Post my sessions\u2019 PRs as me']], current.on ? 'on' : 'off',
        (v) => (v === 'on' ? (!who || current.expired ? connect(true) : post('/api/my/slack-post', { on: true, places: Object.fromEntries(slackPostPlaces.map((d) => [d.project, d.channel])) }, '')) : (who ? post('/api/my/slack-post/disconnect', {}, '') : null)), disabled, 'off'),
    ];
    if (who && current.expired) controls.push(h('button', { type: 'button', class: 'btn', disabled, onclick: () => connect(false) }, 'Reconnect Slack'));
    // While pasting, the row stacks: title, description, the paste field with the switch, its buttons under it, then the
    // instructions under all of that, each the row's full width.
    if (slackPostPasting) {
      const cancel = () => { slackPostUrl.value = ''; maskAgain(slackPostUrl); slackPostPasting = false; slackPostStatus.textContent = 'Slack wasn\u2019t connected. Try again.'; slackPostStatus.classList.add('is-error'); render(); };
      slackPostUrl.style.textAlign = 'left';
      const switchControl = controls.shift();
      return line('Post my sessions\u2019 PRs to Slack', [text, note.length ? h('p', { class: 'form-note' }, note) : null].filter(Boolean),
        h('div', { style: 'display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; align-items: center; width: 100%' },
          h('div', { style: 'display: flex; align-items: center; gap: 0.5rem; min-width: 0' }, h('label', { class: 'sr-only', for: 'slack-post-url' }, 'The address Slack sent you to'), slackPostUrl, revealButtonFor(slackPostUrl)),
          h('div', { style: 'display: flex; align-items: center; gap: 0.5rem' }, switchControl, ...controls),
          h('div', { style: 'display: flex; gap: 0.5rem; grid-column: 1 / -1' },
            h('button', { type: 'button', class: 'btn', disabled: busy.has('slackPost'), onclick: finish }, 'Finish connecting'),
            h('button', { type: 'button', class: 'btn', disabled: busy.has('slackPost'), onclick: cancel }, 'Cancel')),
          h('div', { style: 'grid-column: 1 / -1' }, slackPostStatus)),
        { id: 'my-slack-post', style: 'display: block' });
    }
    return line('Post my sessions\u2019 PRs to Slack', [text, note.length ? h('p', { class: 'form-note' }, note) : null, slackPostStatus].filter(Boolean), controls, { id: 'my-slack-post' });
  }

  // How the console looks to you, once a sheet of its own (⇧⌘, comes here now). The theme and review files are this
  // browser's (localStorage, as theme.js and the shed's review page read them); the tab a session opens on is yours on
  // every device (viewPrefs.mjs), one for a desktop and one for a phone, since a phone's narrow screen is where TUI and
  // Chat differ most. Each pick applies at once.
  const THEME_KEY = 'woodshed-theme';
  // Read by the shed's review page, which is framed on this origin: writing it fires a storage event there.
  const REVIEW_EXPAND_KEY = 'shed.review.expand';
  let sessionView = null;
  let viewLoaded = false;
  const displayStatus = h('p', { class: 'form-note', role: 'status' });
  // Whether your sessions and your command line may open tiles on your open page (woodshed-session show, pageLayout.mjs):
  // kept with the tab a session opens on, and on until turned off.
  let arrangePage = null;
  // Todos (todos/drawer.js): each person's own, off until they turn it on here.
  let todosOn = null;
  const loadSessionView = () => W.getJson('/api/my/session-view').then(({ arrangePage: arrange, todos, ...answer }) => { sessionView = answer; arrangePage = arrange !== false; todosOn = todos === true; }, (err) => {
    displayStatus.textContent = `Could not load your session views: ${err.message}`;
    displayStatus.classList.add('is-error');
  }).finally(() => { viewLoaded = true; if (me) render(); });

  function currentTheme() {
    return document.documentElement.dataset.theme || 'system';
  }
  function setTheme(theme) {
    try {
      if (theme === 'system') window.localStorage.removeItem(THEME_KEY);
      else window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // A private window keeps it for this page.
    }
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    render();
  }
  // Expanded unless folded by choice: the review page reads 'collapsed' as folded and anything else as open.
  function reviewExpands() {
    try {
      return window.localStorage.getItem(REVIEW_EXPAND_KEY) !== 'collapsed';
    } catch {
      return true;
    }
  }
  function setReviewExpand(value) {
    try {
      if (value === 'collapsed') window.localStorage.setItem(REVIEW_EXPAND_KEY, 'collapsed');
      else window.localStorage.removeItem(REVIEW_EXPAND_KEY);
    } catch {
      // A private window keeps nothing.
    }
    render();
  }
  function setSessionView(where, view) {
    const before = sessionView;
    sessionView = { ...sessionView, [where]: view };
    return act({ card: 'display', note: displayStatus, done: 'Saved. Sessions you open from now on start there.', call: async () => {
      try {
        sessionView = await W.postJson('/api/my/session-view', { [where]: view });
      } catch (err) {
        sessionView = before;
        throw err;
      }
    } });
  }

  function setArrangePage(on) {
    const before = arrangePage;
    arrangePage = on;
    return act({ card: 'display', note: displayStatus, done: on ? 'On: your sessions can open tiles on this page.' : 'Off: your sessions open nothing on your page.', call: async () => {
      try {
        ({ arrangePage } = await W.postJson('/api/my/arrange-page', { on }));
      } catch (err) {
        arrangePage = before;
        throw err;
      }
    } });
  }

  function setTodosOn(on) {
    const before = todosOn;
    todosOn = on;
    return act({ card: 'display', note: displayStatus, done: on ? 'On: the Todos button is at the foot of the rail, and T opens it.' : 'Off: no Todos button, and your todos are kept as they are.', call: async () => {
      try {
        ({ todos: todosOn } = await W.postJson('/api/my/todos-on', { on }));
        W.refreshTodos?.();
      } catch (err) {
        todosOn = before;
        throw err;
      }
    } });
  }

  function seg(label, options, current, onPick, disabled = false, repick = null) {
    return h('div', { class: 'theme-seg', role: 'group', 'aria-label': label }, options.map(([value, text, title]) => h('button', {
      type: 'button', class: 'theme-opt', title, disabled, 'aria-pressed': String(value === current), onclick: () => { if (value !== current || value === repick) onPick(value); },
    }, text)));
  }
  function displayRow(name, help, control) {
    return line(name, help, control);
  }

  function displayCard() {
    const VIEWS = [['chat', 'Chat', 'The conversation, with a box to type in'], ['tui', 'TUI', 'The agent\u2019s own live terminal']];
    const viewRow = (where, name, help) => displayRow(name, help, seg(name, VIEWS, sessionView?.[where] ?? 'chat', (view) => setSessionView(where, view), !sessionView || busy.has('display')));
    return group({
      id: 'my-display', label: 'Display',
      note: ['Theme and review files stay in this browser. The tab a session opens on follows you. ', W.shell ? h('kbd', null, W.shell.keyText('settings')) : null, W.shell ? ' opens this from anywhere.' : null, displayStatus],
    },
        displayRow('Theme', 'Follow the device, or pick one. Terminals stay dark either way.',
          seg('Theme', [['system', 'device', 'Follow my device'], ['light', 'light', 'Always light'], ['dark', 'dark', 'Always dark']], currentTheme(), setTheme)),
        displayRow('Review files', 'Whether a review opens with every file\u2019s diff showing or folded. Files you mark as viewed stay folded.',
          seg('Review files', [['collapsed', 'folded', 'Open a review with every file folded'], ['all', 'expanded', 'Open a review with every file\u2019s diff showing']], reviewExpands() ? 'all' : 'collapsed', setReviewExpand)),
        viewRow('desktop', 'Sessions on a desktop', 'The tab a session opens on in a wide window.'),
        viewRow('phone', 'Sessions on a phone', 'The same for a window under 720px wide.'),
        displayRow('Let my sessions arrange my page', 'When you ask a session to show you something beside it, such as a review, it opens it as a tile here, with Undo. So can woodshed session show.',
          seg('Let my sessions arrange my page', [['on', 'on', 'Your sessions may open tiles on your page'], ['off', 'off', 'Your sessions open nothing on your page']], arrangePage === false ? 'off' : 'on',
            (value) => setArrangePage(value === 'on'), arrangePage === null || busy.has('display'))),
        displayRow('Todos', 'Your own follow-ups, in a drawer over any page: add one, link an issue, a Slack thread or a Notion page, and start a session on it. Nobody else sees them.',
          seg('Todos', [['on', 'on', 'Show the Todos button and drawer'], ['off', 'off', 'No Todos for you']], todosOn ? 'on' : 'off',
            (value) => setTodosOn(value === 'on'), todosOn === null || busy.has('display'))));
  }

  // Who reviews the pull requests you open (console/reviewAgents.mjs), as a grid: each agent that reviews on its own row
  // (shared/agents.cjs), Off and On across the top (designSystem/components/OnOffGrid). Several on is all of them, all
  // off is no code review. On is offered only while the team's key or your own sign-in can run it: Grok Build and
  // OpenCode have no team key. With nothing saved, every reviewer that can run does, except a Grok Build or OpenCode
  // sign-in already saved when that default shipped, or found in the secret store without a save on My settings
  // since: those stay Claude Code and Codex until Include every reviewer.
  // A pick saves at once.
  let reviews = null;
  const reviewStatus = h('p', { class: 'form-note', role: 'status' });
  let reviewsLoaded = false;
  // `expanded` on the reviews answer is what the card and the sign-in switches say after a save. `me` is the last
  // /api/my, so without this the switches keep the old note until the next full load.
  function rememberReviews(answer) {
    reviews = answer;
    if (me && answer && Object.hasOwn(answer, 'expanded')) me.expandedReviewDefault = answer.expanded !== false;
  }
  // A read that fails keeps the reviewers as they were, said in the browser's console by its status alone.
  const loadReviews = () => { loadReviewCatalogs(); return W.getJson('/api/my/reviews').then(rememberReviews, (err) => console.warn('mySettings: reviewers not read again', { status: err?.status ?? null })).finally(() => { reviewsLoaded = true; if (me) render(); }); };

  function saveReviews(choice, done) {
    return act({ card: 'reviews', note: reviewStatus, done, call: async () => { rememberReviews(await W.postJson('/api/my/reviews', { choice })); } });
  }

  // Which model each reviewer runs on: `models` is your own picks, and a reviewer with none runs on its default
  // (`modelDefaults`: Claude Code's opus, the others' own). Saved at once; it replaces your picks as a whole.
  function saveReviewModels(models) {
    return act({ card: 'reviews', note: reviewStatus, done: 'Saved. It applies to the next review.', call: async () => { rememberReviews(await W.postJson('/api/my/reviews', { models })); } });
  }
  // The models New session offers, as it reads them: Codex's from OpenAI's catalog and Grok Build's from the person's own
  // sign-in (GET /api/my/codex-models, /api/my/grok-models). Claude Code's is a fixed list; OpenCode's is typed, as there.
  // `notes` is the console's word on a list that is not the fresh one (codexModels.mjs: the built-in list, or the team's
  // in place of an own sign-in it could not use), shown under the grid.
  const reviewCatalogs = { codex: null, grok: null };
  const reviewCatalogNotes = { codex: null, grok: null };
  const loadReviewCatalogs = () => {
    for (const id of ['codex', 'grok']) {
      W.getJson(`/api/my/${id}-models`).then((answer) => {
        reviewCatalogs[id] = answer?.models ?? [];
        reviewCatalogNotes[id] = typeof answer?.note === 'string' && answer.note ? answer.note : null;
        if (me && !document.activeElement?.classList?.contains('onoff-model')) render();
      }, () => { reviewCatalogs[id] = []; });
    }
  };
  // The reviewers whose model is being typed in place of the list's: a model the list does not offer yet, such as one
  // OpenAI shipped after the list was read. The console takes any model name of the right shape for them.
  const typingModel = new Set();
  const OTHER_MODEL = '__other__';
  function modelControl(id, label) {
    const picks = reviews.models ?? {};
    const change = (value) => saveReviewModels({ ...picks, [id]: value.trim() });
    const aria = `${label} model`;
    const own = { claude: `Default (${reviews.modelDefaults?.claude ?? 'opus'})`, codex: 'Default (Codex\u2019s own)', grok: 'Default (Grok Build\u2019s own)', opencode: 'Default (OpenCode\u2019s own)' }[id];
    const listed = id === 'claude' ? (reviews.claudeModels ?? []).map((m) => [m, m])
      : (reviewCatalogs[id] ?? []).map((m) => [m.slug, m.slug, m.description || m.name]);
    if (listed.length && !typingModel.has(id)) {
      // A pick the list no longer has stays on it, so the box never shows a model other than the one saved.
      if (picks[id] && !listed.some(([value]) => value === picks[id])) listed.push([picks[id], picks[id]]);
      // Claude Code takes only its own list; the others any model their sign-in has, so Other… lets one be typed.
      const typeable = id !== 'claude';
      return h('select', {
        class: 'field onoff-model', 'aria-label': aria, disabled: busy.has('reviews'),
        onchange: (e) => {
          if (e.target.value !== OTHER_MODEL) return change(e.target.value);
          typingModel.add(id);
          render();
          document.querySelector(`input.onoff-model[data-reviewer="${id}"]`)?.focus();
        },
      },
        h('option', { value: '', selected: !picks[id] }, own),
        ...listed.map(([value, text, title]) => h('option', { value, title: title || null, selected: picks[id] === value }, text)),
        typeable ? h('option', { value: OTHER_MODEL, title: 'Type a model name the list does not have' }, 'Other\u2026') : null);
    }
    // No list to pick from (OpenCode's models are the person's own providers', and Grok Build's needs their sign-in), or
    // Other… picked: typed, and empty is the default. Escape, or leaving it unchanged, goes back to the list.
    const back = () => { if (typingModel.delete(id)) render(); };
    const input = h('input', {
      class: 'field mono onoff-model', type: 'text', value: picks[id] ?? '', placeholder: typingModel.has(id) ? 'Model name' : 'Default', title: `${own}: leave it empty${A.agent(id).modelHint ? `, or type a model such as ${A.agent(id).modelHint}` : ''}`, 'aria-label': aria,
      'data-reviewer': id, maxlength: '200', autocomplete: 'off', spellcheck: 'false', disabled: busy.has('reviews'),
      onchange: () => {
        if (input.value.trim() === (picks[id] ?? '')) return back();
        typingModel.delete(id);
        change(input.value);
      },
      // Put back first: the box leaving the page with a typed value would fire its change, and save it.
      onkeydown: (e) => { if (e.key === 'Escape') { input.value = picks[id] ?? ''; back(); } },
      onblur: () => { if (input.value.trim() === (picks[id] ?? '')) back(); },
    });
    return input;
  }

  function reviewsCard() {
    if (!reviews) return null;
    const { available, best, choice, ownWhy = {}, expanded = true } = reviews;
    const widened = expanded !== false;
    const on = new Set(A.reviewersOf(choice ?? best) ?? []);
    const needs = {
      claude: 'Needs a Claude token (Sign-ins), or the team\u2019s Anthropic key.',
      codex: 'Needs a Codex sign-in (Sign-ins), or the team\u2019s OpenAI key.',
      grok: 'Needs your Grok Build sign-in (Sign-ins), on for reviews. There is no team key for it.',
      opencode: 'Needs an Anthropic or OpenAI API key in your OpenCode sign-ins (Sign-ins), on for reviews. There is no team key for it.',
      antigravity: 'Runs on the team\u2019s Gemini key, or on your own Google login when you turn that on under your Antigravity sign-in.',
    };
    const rows = A.REVIEW_AGENT_IDS.map((id) => [id, A.agent(id).product, ownWhy[id] ? `${ownWhy[id].replace(/^the author's/, 'Your').replace(/the author's/g, 'yours')}.` : needs[id]]);
    const pick = (agent, value) => {
      const next = new Set(on);
      if (value) next.add(agent); else next.delete(agent);
      saveReviews(A.reviewChoiceOf([...next]), 'Saved. It applies to the next review.');
    };
    const radio = (agent, label, value) => h('input', {
      type: 'radio', name: `reviews-${agent}`, value: value ? 'on' : 'off', checked: on.has(agent) === value,
      disabled: busy.has('reviews') || (value && !available[agent]), 'aria-label': `${label} ${value ? 'on' : 'off'}`,
      onchange: () => pick(agent, value),
    });
    const chosen = A.reviewersOf(choice) ?? [];
    // A saved choice that cannot run at all falls back to the default, which can include an agent the choice left out.
    const noneLeft = Boolean(choice) && chosen.length > 0 && chosen.every((id) => !available[id]);
    const cantRun = Boolean(choice) && chosen.some((id) => !available[id]);
    // Who the fallback actually runs now. For someone still on the previous default that is Claude Code and Codex
    // only, so `best` of none can mean those two cannot run while Grok Build or OpenCode still can.
    const fallbackIds = A.reviewersOf(best) ?? [];
    const fallbackNames = A.REVIEW_AGENT_IDS.filter((id) => fallbackIds.includes(id)).map((id) => A.agent(id).product);
    const fallbackListed = fallbackNames.length > 1 ? `${fallbackNames.slice(0, -1).join(', ')} and ${fallbackNames.at(-1)}` : fallbackNames[0];
    const keptOutCan = !widened && A.REVIEW_AGENT_IDS.some((id) => !['claude', 'codex'].includes(id) && available[id]);
    // The fallback is no review when this console can run nobody the default includes. Saying "the default reviews"
    // would be false, and so would "nothing else can" while a reviewer the previous default leaves out still can.
    const nothingElse = noneLeft && best === 'none' && !keptOutCan;
    const names = A.REVIEW_AGENT_IDS.filter((id) => on.has(id)).map((id) => A.agent(id).product);
    const listed = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    // The grid stays the saved choice, so a click edits that choice. The summary says who will review when none of
    // the choice can: the default, or no review when nothing else can. A choice that can only partly run keeps its
    // own names here; the note under the grid says the review gets what of it can.
    const who = (nothingElse || (noneLeft && best === 'none')) ? 'No code review of'
      : noneLeft ? (widened ? 'None of your choice can run, so the default reviews' : `None of your choice can run, so ${fallbackNames.length === 1 ? `${fallbackListed} reviews` : `${fallbackListed} review`}`)
      : !names.length ? 'No code review of' : names.length === 2 ? `${listed} both review` : names.length > 2 ? `${listed} all review` : `${listed} reviews`;
    const keptNote = 'This is the default from before Grok Build and OpenCode joined it. Include every reviewer that can run, and each one whose sign-in or team key can take part. A choice that can no longer run stays on Claude Code and Codex until you do.';
    return row({ id: 'my-reviews', title: 'Reviews of my pull requests', pill: h('span', { class: choice ? 'pill is-ok' : 'pill' }, choice ? 'Your own' : widened ? 'Default' : 'As before'), value: `${who} the pull requests you open` },
      h('p', { class: 'sub' }, 'Who reviews a pull request you open, in repos that review with Woodshed sessions. With several on, the strictest verdict wins, so it is approved only when all of them approve. With all off, there is no code review, and the Slack post and QA go on without one. Grok Build and OpenCode review only on your own sign-in, which the console adds to their calls: it never enters the review. Model picks the one each runs on; empty is its default (Claude Code on opus), and OpenCode takes provider/model.'),
      h('table', { class: 'onoff-grid' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Reviewer')), h('th', { scope: 'col' }, 'Off'), h('th', { scope: 'col' }, 'On'), h('th', { scope: 'col' }, 'Model'))),
        h('tbody', null, rows.map(([agent, label, needs]) => h('tr', { class: available[agent] ? null : 'is-unavailable' },
          h('th', { scope: 'row' }, h('span', { class: 'onoff-name' }, label), available[agent] ? null : h('span', { class: 'onoff-note' }, needs)),
          h('td', null, radio(agent, label, false)),
          h('td', null, radio(agent, label, true)),
          h('td', null, modelControl(agent, label)))))),
      ...['codex', 'grok'].filter((id) => reviewCatalogNotes[id] && (reviewCatalogs[id] ?? []).length)
        .map((id) => h('p', { class: 'form-note' }, `${A.agent(id).product}\u2019s models: ${reviewCatalogNotes[id]}.`)),
      h('p', { class: 'form-note' }, choice
        ? (nothingElse ? 'None of what you chose can run now, and nothing else can, so there is no code review.'
          : noneLeft && !widened && best === 'none' ? 'None of what you chose can run now. Claude Code and Codex cannot either, so there is no code review until you include every reviewer that can run.'
          : noneLeft ? (widened
            ? 'None of what you chose can run now, so your reviews get the default: every reviewer that can.'
            : `None of what you chose can run now, so your reviews get ${fallbackListed}, as before. Include every reviewer that can run to use the new default.`)
          : cantRun ? 'What you chose cannot all run now, so your reviews get what of it can.' : 'Your own choice.')
        : (widened
          ? 'Default: every reviewer that can run, from your sign-ins and the team\u2019s keys. Grok Build and OpenCode are included when their sign-in is on for reviews.'
          : keptNote),
      // The link sits in this paragraph. A space of its own keeps it off the period; a trailing space on only some of
      // the sentences left "can.Back to the default" on the ones without it.
      (choice || !widened) ? ' ' : null,
      widened
        ? choice && h('button', { type: 'button', class: 'btn-link', disabled: busy.has('reviews'), onclick: () => saveReviews(null, 'Back to the default.') }, 'Back to the default')
        : h('button', { type: 'button', class: 'btn-link', disabled: busy.has('reviews'), onclick: () => saveReviews(null, 'Saved. Every reviewer that can run reviews the pull requests you open.') }, 'Include every reviewer that can run')),
      reviewStatus);
  }

  function saveLimits(values, done) {
    limitsTyped = true;
    return act({ card: 'limits', note: limitStatus, done, call: async () => { me = await W.postJson('/api/my/limits', { limits: values }); limitsTyped = false; } });
  }

  function limitsCard() {
    const own = me.limits ?? {};
    for (const [key, input] of Object.entries(limitInputs)) {
      input.placeholder = String(me.limitDefaults?.[key] ?? '');
      if (document.activeElement !== input && !limitsTyped) input.value = own[key] ?? '';
    }
    const custom = Object.keys(own).length > 0;
    const hours = (key) => { const n = own[key] ?? me.limitDefaults?.[key]; return n === undefined || n === null ? null : `${n} hour${Number(n) === 1 ? '' : 's'}`; };
    const value = hours('idleHours') && hours('lifetimeHours') ? `Pause after ${hours('idleHours')} waiting for you \u00b7 stop after ${hours('lifetimeHours')} working` : 'When your sessions pause and stop by themselves';
    return row({ id: 'my-timeouts', title: 'My session timeouts', pill: h('span', { class: custom ? 'pill is-ok' : 'pill' }, custom ? 'Your own' : 'Console defaults'), value },
      h('p', { class: 'sub' }, 'When your sessions pause or stop. Work is pushed first, and Resume picks it up. An empty box uses the console\'s number. Running sessions pick up a change within seconds. Shared sessions use the numbers on ', W.isAdmin() ? h('a', { href: '/console-settings#card-sessions' }, 'Settings') : 'Settings (admins)', '.'),
      h('div', { class: 'lgrid2' },
        h('label', { class: 'field-label', for: 'limit-idle' }, h('span', null, 'Pause when waiting for input (hours, 0.25 to 24)'), limitInputs.idleHours),
        h('label', { class: 'field-label', for: 'limit-lifetime' }, h('span', null, 'Stop a working session after (hours, 1 to 24)'), limitInputs.lifetimeHours)),
      h('div', { class: 'set-actions' },
        h('button', { type: 'button', class: 'btn btn-open', disabled: busy.has('limits'), onclick: () => saveLimits({ idleHours: limitInputs.idleHours.value, lifetimeHours: limitInputs.lifetimeHours.value }, 'Saved.') }, 'Save'),
        custom && h('button', { type: 'button', class: 'btn btn-quiet', disabled: busy.has('limits'), onclick: () => saveLimits({}, 'Back to the console\'s numbers.') }, 'Use the console\'s')),
      limitStatus);
  }

  // Home orchestrator (console/orchestrator.mjs): one private session of yours that follows your other sessions and
  // tells you what needs you. Off by default; on, it runs in your working hours or is woken when something needs you. Its own answer
  // (GET /api/my/orchestrator), read again every half minute for Right now while the page is shown.
  const DAY_NAMES = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
  const browserZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
  let orch = null;
  // A change typed in Working hours and not saved yet: the half-minute read leaves the boxes as they are.
  let orchTyped = false;
  const orchStatus = h('p', { class: 'form-note', role: 'status' });
  const hoursStatus = h('p', { class: 'form-note', role: 'status' });
  const typed = () => { orchTyped = true; };
  const orchInputs = {
    days: Object.fromEntries(DAY_NAMES.map(([d]) => [d, h('input', { type: 'checkbox', id: `orch-day-${d}`, onchange: typed })])),
    from: h('input', { id: 'orch-from', class: 'field mono', type: 'time', oninput: typed }),
    to: h('input', { id: 'orch-to', class: 'field mono', type: 'time', oninput: typed }),
    timeZone: h('select', { id: 'orch-zone', class: 'field', onchange: typed }),
  };
  const zones = (() => {
    let all = [];
    try { all = Intl.supportedValuesOf('timeZone'); } catch { /* an older browser lists the browser's own alone */ }
    return [...new Set([browserZone, ...all])];
  })();
  orchInputs.timeZone.replaceChildren(...zones.map((z) => h('option', { value: z }, z === browserZone ? `${z} (this browser)` : z)));
  function loadOrchestrator() {
    return W.getJson('/api/my/orchestrator').then((answer) => { orch = answer; render(); }, () => {}).finally(() => life.timeout(loadOrchestrator, 30_000));
  }
  function saveOrchestrator(values, done, note = orchStatus) {
    return act({ card: 'orchestrator', note, done, call: async () => {
      // Hours need a zone: the browser's, until one is picked.
      const zone = orch?.settings?.timeZone ? {} : { timeZone: browserZone };
      orch = await W.postJson('/api/my/orchestrator', { ...zone, ...values });
      orchTyped = false;
    } });
  }
  function dayRange(days) {
    const on = DAY_NAMES.map(([d], i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
    if (!on.length) return 'no days';
    const runs = [];
    for (const i of on) {
      const last = runs[runs.length - 1];
      if (last && last[1] === i - 1) last[1] = i; else runs.push([i, i]);
    }
    return runs.map(([a, b]) => (a === b ? DAY_NAMES[a][1] : `${DAY_NAMES[a][1]}–${DAY_NAMES[b][1]}`)).join(', ');
  }
  const sentence = (text) => `${text.replace(/^./, (c) => c.toUpperCase())}${/[.!?\u2026]$/.test(text) ? '' : '.'}`;
  function nowWord(now, o) {
    if (!now || now.state === 'off') return { word: 'Off', cls: 'pill', help: 'Home still shows what needs you and what moved, worked out by the console, with no conversation.' };
    if (now.state === 'running') {
      if (now.finishing) return { word: 'Running · finishing its turn', cls: 'pill is-work', help: 'Your hours are over: it stops once this turn is done.' };
      return { word: now.until ? `Running · until ${now.until}` : 'Running', cls: 'pill is-work', help: 'It runs on your Claude plan, like your other private sessions, and uses it only while it works.' };
    }
    if (now.state === 'starting') return { word: 'Starting', cls: 'pill is-work', help: 'It is starting, as any of your sessions does.' };
    if (now.state === 'failed') return { word: 'Did not start', cls: 'pill is-bad', help: `${sentence(now.why)} It is tried again ${o.when === 'needed' ? 'when something next needs you' : 'when your hours next begin'}, or Resume it from its page.` };
    if (now.state === 'refused') return { word: 'Not started', cls: 'pill is-warn', help: `${sentence(now.why)} It is tried again ${o.when === 'needed' ? 'when something needs you, after a few minutes' : 'in a few minutes'}.` };
    if (now.state === 'outside') {
      const next = now.next ? new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: o.timeZone }).format(now.next) : null;
      const woken = o.outside === 'wake' ? ' Until then it is woken when something needs you.' : '';
      return { word: 'Outside your hours', cls: 'pill', help: `${next ? `It starts ${next}.` : 'It starts when your hours begin.'}${woken}` };
    }
    return { word: 'Paused', cls: 'pill', help: o.when === 'needed' ? 'It is woken when something needs you, or Resume it from its page.' : 'Resume it from its page when you want it.' };
  }
  function orchestratorGroup() {
    if (!orch) return null;
    const o = orch.settings;
    const disabled = busy.has('orchestrator') || !me.available;
    const zone = o.timeZone ?? browserZone;
    const rows = [line('Orchestrator', [
      o.on ? (o.when === 'hours' ? `On. Always running ${dayRange(o.days)}, ${o.from}–${o.to} (${zone}).` : 'On. It is woken when something needs you, and pauses as your other sessions do.')
        : 'Off. Home still shows what needs you and what moved, worked out by the console, with no conversation.',
      ' ', orchStatus,
    ], seg('Orchestrator', [['on', 'on', 'Turn your orchestrator on'], ['off', 'off', 'Turn your orchestrator off']], o.on ? 'on' : 'off',
      (v) => saveOrchestrator({ on: v === 'on' }, v === 'on' ? 'Saved. It is on.' : 'Saved. It starts no more; one running pauses as your other sessions do.'), disabled), { id: 'my-orchestrator' })];
    if (o.on) {
      rows.push(line('When it runs', o.when === 'hours'
        ? 'Always running in your hours, so it answers in seconds. Outside them, as you choose below.'
        : 'It is woken when something needs you: a session asks you something, fails or stops unfinished, or a pull request is ready or failing. It pauses again as your other sessions do.',
      seg('When it runs', [['hours', 'working hours', 'Always running in your working hours'], ['needed', 'only when needed', 'Woken when something needs you']], o.when,
        (v) => saveOrchestrator({ when: v }, 'Saved.'), disabled), { id: 'my-orchestrator-when' }));
      if (o.when === 'hours') {
        if (!orchTyped) {
          for (const [d] of DAY_NAMES) orchInputs.days[d].checked = o.days.includes(d);
          if (document.activeElement !== orchInputs.from) orchInputs.from.value = o.from;
          if (document.activeElement !== orchInputs.to) orchInputs.to.value = o.to;
          orchInputs.timeZone.value = zone;
        }
        rows.push(row({ id: 'my-orchestrator-hours', title: 'Working hours', value: `${dayRange(o.days)}, ${o.from}–${o.to} (${zone})`,
          pill: h('span', { class: orchTyped ? 'pill is-warn' : 'pill' }, orchTyped ? 'Not saved' : (o.outside === 'off' ? 'Stays off outside' : 'Wakes outside')) },
          h('p', { class: 'sub' }, 'During these hours it never pauses for being idle, whatever My session timeouts say. It stops at the end of the day once it has finished what it is doing, never in the middle.'),
          h('div', { class: 'set-actions', role: 'group', 'aria-label': 'Days' }, DAY_NAMES.map(([d, name]) => h('label', { class: 'check-line', for: `orch-day-${d}` }, orchInputs.days[d], name))),
          h('div', { class: 'lgrid3' },
            h('label', { class: 'field-label', for: 'orch-from' }, h('span', null, 'From'), orchInputs.from),
            h('label', { class: 'field-label', for: 'orch-to' }, h('span', null, 'To'), orchInputs.to),
            h('label', { class: 'field-label', for: 'orch-zone' }, h('span', null, 'Time zone'), orchInputs.timeZone)),
          h('div', { class: 'set-actions' },
            h('button', { type: 'button', class: 'btn btn-open', disabled, onclick: () => saveOrchestrator({
              days: DAY_NAMES.map(([d]) => d).filter((d) => orchInputs.days[d].checked),
              from: orchInputs.from.value, to: orchInputs.to.value, timeZone: orchInputs.timeZone.value,
            }, 'Saved.', hoursStatus) }, 'Save')),
          hoursStatus));
        rows.push(line('Outside those hours', o.outside === 'off'
          ? 'Nothing wakes it. Home still lists what happened, and it catches you up when your hours start.'
          : 'It is woken when something needs you, and pauses again as your other sessions do.',
        seg('Outside those hours', [['wake', 'wake when something needs me', 'Wake it outside your hours when something needs you'], ['off', 'stay off', 'Keep it off outside your hours']], o.outside,
          (v) => saveOrchestrator({ outside: v }, 'Saved.'), disabled), { id: 'my-orchestrator-outside' }));
      }
      rows.push(line('Answering your sessions', o.answering === 'send'
        ? 'Kept for answering the questions it is sure of and telling you what it said, which is not built yet: until then it drafts.'
        : 'It writes an answer to each question and waits for you to send it.',
      seg('Answering your sessions', [['draft', 'draft, I send', 'It drafts answers and you send them'], ['send', 'send for me', 'It sends answers it is sure of']], o.answering,
        (v) => saveOrchestrator({ answering: v }, 'Saved.'), disabled), { id: 'my-orchestrator-answering' }));
      const now = nowWord(orch.now, o);
      rows.push(line('Right now', [now.help, orch.now?.sessionId ? [' ', h('a', { href: `/s/${orch.now.sessionId}` }, 'Open it')] : null],
        h('span', { class: now.cls }, now.word), { id: 'my-orchestrator-now' }));
    }
    return group({ id: 'set-orchestrator', label: 'Home orchestrator', note: 'A session of yours that follows your other sessions, tells you what needs you, and does what you ask from Home.' }, rows);
  }

  // Remove My Woodshed, confirmed by typing your login: every private session stops and leaves the list, and
  // everything saved here is deleted. What is on GitHub stays, and so do shared sessions.
  const removeStatus = h('p', { class: 'form-note', role: 'status' });
  function removeCard() {
    const live = me.running;
    return row({ id: 'my-remove', title: 'Remove My Woodshed', danger: true, pill: !me.setUp && !live ? h('span', { class: 'pill' }, 'Nothing to remove') : null, value: 'Stops your private sessions and deletes everything saved on this page' },
      h('p', { class: 'sub' }, `Stops your ${live} running private session${live === 1 ? '' : 's'} (each branch is pushed first), takes every private session off the list, including stopped ones, and deletes your token, GitHub connection, databases, repo settings, tmux lines and Claude home. What is on GitHub stays, and so do shared sessions.`),
      h('div', { class: 'set-actions' }, h('button', {
        type: 'button', class: 'btn btn-danger',
        onclick: () => W.confirmChange({
          title: 'Remove My Woodshed?',
          before: `${live} running private session${live === 1 ? '' : 's'}${me.claudeToken.set ? ', a Claude token' : ''}`,
          after: 'Nothing: every private session off the list, including stopped ones, and the token and your files deleted',
          effect: 'This cannot be undone. Work in progress is pushed to each branch before its session stops.',
          word: me.login,
          goLabel: 'Remove My Woodshed',
          run: async () => {
            const answer = await W.postJson('/api/my/remove', { confirm: me.login });
            me = answer;
            for (const key of fileKeys()) {
              delete files[key];
              uiOf(key).editor.dataset.key = '';
              openFile(key);
            }
            repoSettings.reload();
            removeStatus.textContent = `My Woodshed removed: ${answer.stopped} stopped, ${answer.removed} taken off the list.`;
            render();
          },
        }),
      }, 'Remove My Woodshed…')),
      removeStatus);
  }

  function render() {
    if (!me) {
      app.replaceChildren(h('div', { class: 'page' }, life.nav('/settings'), h('p', { class: 'empty' }, loadError ? `Could not load your settings: ${loadError}` : 'Loading…')));
      return;
    }
    // The page is rebuilt on each answer (the projects, a save): a box being typed in keeps its focus.
    const focused = document.activeElement;
    app.replaceChildren(h('div', { class: 'page settings-page' },
      life.nav('/settings'),
      h('header', { class: 'page-head' }, h('div', null,
        h('h1', { class: 'title' }, 'My settings ', W.scopePill('/settings')),
        h('p', { class: 'sub' }, `Your My Woodshed sessions. Shared sessions are separate, except the Claude token switch below. What applies to everyone is on `, W.isAdmin() ? h('a', { href: '/console-settings' }, 'Settings') : 'Settings (admins)', '.'))),
      // A repo sessions cannot start on is said first: it is what stops the person, whatever else is set.
      blockersCard(),
      // What a new person does first, then how their sessions run, what is kept between them, each repo's own, and the look.
      group({ id: 'set-signins', label: 'Sign-ins', note: 'Pick the AI you already pay for: one is enough. Each row walks you through it on your computer, a step at a time.' }, tokenCard(), codexCard(), A.OWN_SIGN_IN_AGENTS.map(agentCard), githubCard(), slackCard(), cliCard()),
      group({ id: 'set-sessions', label: 'Sessions' }, projectCard(), terminalCard(), liveChatCard(), slackPostCard(), reviewsCard(), limitsCard()),
      orchestratorGroup(),
      group({ id: 'set-kept', label: 'Kept for you' }, databasesCard(), homeCard()),
      group({
        id: 'repo-settings', label: 'Repos and files',
        note: 'Your env values, instructions and files, in your private sessions on repos you can write to.',
      }, repoSettings.rows(), fileRows()),
      displayCard(),
      group({ id: 'set-remove' }, removeCard())));
    // A box is the same node after the draw; a row's head is a new one, found by its id.
    const again = focused?.id ? (focused.isConnected ? focused : document.getElementById(focused.id)) : null;
    if (again && again !== document.activeElement) again.focus({ preventScroll: true });
    watchDatabases();
    showAsked();
    repoSettings.afterRender();
  }

  // A link that names a row (the setup card's #claude, #codex and the other agents', the search's sections, ⇧⌘,'s
  // #my-display) opens it, scrolls to it once its group is drawn, and puts the caret in the box of those that have one.
  // Once per page load.
  const FOCUS = { claude: 'claude-token', codex: 'codex-auth', ...Object.fromEntries(A.OWN_SIGN_IN_AGENTS.map((id) => [id, `${id}-auth`])) };
  let asked = window.location.hash.slice(1) || null;
  // woodshed setup links a card's row with `?paste=1` to paste a sign-in there (cli/setup.mjs): that card opens on By hand,
  // where the box is. Other links to the row (Home's setup card, New session) keep the command line's default.
  if (asked && CLI_SIGN_IN.includes(asked) && new URLSearchParams(window.location.search).get('paste') === '1') signInWay.set(asked, 'hand');
  if (new URLSearchParams(window.location.search).get('connected')) open.add('my-github');
  function showAsked() {
    // The rows above Display (reviews, the default project) come in their own answers: scrolling before they are drawn
    // leaves it pushed down the page once they are.
    if (asked === 'my-display' && !(reviewsLoaded && projectsLoaded && viewLoaded)) return;
    const target = asked && document.getElementById(asked);
    if (!target) return;
    const input = document.getElementById(FOCUS[asked]);
    asked = null;
    target.scrollIntoView({ block: 'start' });
    input?.focus({ preventScroll: true });
  }
  // The search, on this page already: its section is opened before it is outlined (settingsSearch.js).
  // A link to a row followed while the page is shown does the same.
  function openNamed(id) {
    if (!id || open.has(id)) return;
    open.add(id);
    render();
  }
  life.on(window, 'woodshed:settings-reveal', (e) => openNamed(e.detail?.id));
  // The browser scrolled to it before the draw that opened it, which can leave it off the window: it is brought back.
  life.on(window, 'hashchange', () => {
    const id = window.location.hash.slice(1);
    openNamed(id);
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
    document.getElementById(FOCUS[id])?.focus({ preventScroll: true });
  });

  W.getJson('/api/my').then((answer) => { me = answer; }, (err) => { loadError = err.message; }).then(() => (me ? Promise.all(fileKeys().map(openFile)) : render()));
  let projectsLoaded = false;
  W.getJson('/api/my/projects').then((answer) => { projects = answer; }, () => {}).finally(() => { projectsLoaded = true; if (me) render(); });
  loadReviews();
  loadSessionView();
  loadOrchestrator();
  render();
  life.on(window, 'woodshed:me', render);
  // A sign-in saved from the command line (woodshed sign-in) is saved elsewhere than this page: it is read again when the
  // person comes back to this tab from their terminal, unless a change of theirs is on its way.
  life.on(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !me || busy.size) return;
    // A box being typed in (a reviewer model's Other…, a paste) would be drawn again from what is saved, losing the draft:
    // the next return reads it instead, as the review catalogs wait for the model box (loadReviewCatalogs).
    if (document.activeElement?.matches?.('input:not([type="checkbox"]):not([type="radio"]), textarea, select')) return;
    // The reviewers the person can choose follow their sign-ins, so they are read again with them.
    // A read that fails leaves the page as it was, said in the browser's console by its status alone, never the answer.
    W.getJson('/api/my').then((answer) => { if (!busy.size) { me = answer; render(); loadReviews(); } }, (err) => console.warn('mySettings: settings not read again on return', { status: err?.status ?? null }));
  });
});
