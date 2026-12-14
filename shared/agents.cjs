// The agents a session can run, in one place: Claude Code, Codex, Grok Build, OpenCode and Antigravity CLI. One file for
// the console (imported), its pages (served as /static/agents.cjs, a script that sets `WoodshedAgents`), the command line
// and the session image (/opt/woodshed/shared), so each names, offers and checks the same agents the same way.
//
// Claude Code, Codex and Antigravity CLI are the three the console can run on a team's credential, through its own proxies
// (anthropicProxy.mjs, openaiProxy.mjs, geminiProxy.mjs). Antigravity may also run on its owner's own Google login (their
// Pro or Ultra plan), saved like the two below; it is the one agent with both, so its `signIn` is `optional`. Grok Build
// and OpenCode run only on their owner's own sign-in, saved on My settings as
// `users/<login>/<agent>-auth` and handed to that person's private sessions alone (sessionApi.mjs, /settings): never to a
// shared session, a question from Slack, a QA run or a review, which hold no one's sign-in. A review of a person's own
// pull request may still run them on that person's sign-in (console/reviewAgents.mjs), as Codex's does: the console's
// proxy adds it to each call (console/reviewAgentProxy.mjs), and the review session holds only its own token.
(function (root, factory) {
  const agents = factory();
  if (typeof module === 'object' && module.exports) module.exports = agents;
  else root.WoodshedAgents = agents;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  /**
   * @typedef {{text: string, command?: string}} Step
   * @typedef {{secret: string, label: string, placeholder: string, steps: Step[], maxChars: number, rotates: boolean,
   *   kinds: string, optional?: boolean}} SignIn
   *   secret: the name under `users/<login>/`. optional: the agent also has a team credential, so a session with no
   *   sign-in saved runs on that instead of being refused. rotates: the agent refreshes a login and its refresh token works once, so a
   *   session sends the refreshed one back at stop (sessionApi.mjs, /agent-auth). kinds: what the card says it takes. steps:
   *   the command line's own (cli/setup.mjs); My settings walks people through `setupGuide` below instead.
   * @typedef {{id: string, name: string, product: string, command: string, processNames: string[], quit: string,
   *   teamCredential: boolean, signIn: SignIn|null, permissionModes: string[], modeRanks: Record<string, number>,
   *   modeWords?: Record<string, string>, efforts: string[]|null, modelHint: string, modelRe: RegExp|null, reviews: boolean,
   *   usageUrl: string|null, docsUrl: string}} Agent
   *   processNames: what tmux names the pane's command, and hc the program, while the agent runs. modelRe: the shape of a
   *   model name the console accepts for it (null: its own fixed list, sessions.mjs MODELS). efforts: what its effort
   *   menu offers, the default first (null: none, the agent has no such setting on its command line).
   *   modeRanks: how much each of its permission modes lets it do unasked, on one scale for every agent (RANKS), so a
   *   session started from another never gets a looser one (looserModeThan). modeWords: New session's words for a mode
   *   where this agent's differ from the menu's own.
   */

  // What a permission mode lets an agent do without asking a person, from least to most. Each agent's modes are placed
  // on it by what its session's flags and config make them (session/entrypoint.sh: claudeFlags, codexFlags, grokFlags,
  // configureOpencode).
  const RANKS = Object.freeze({
    // No change to any file: edits refused, and a command asks or runs in a read-only sandbox.
    readOnly: 0,
    // Every edit and every command asks first.
    asksFirst: 1,
    // Edits without asking, every command asks first.
    edits: 2,
    // Edits and commands in the checkout without asking, sandboxed: Codex's own policy for a trusted folder.
    workspace: 3,
    // Nothing asks (or the model alone decides when to).
    everything: 4,
  });

  // A model name as each agent's own `--model` takes it: letters, digits, dots, dashes and underscores, and for OpenCode
  // its `provider/model`. Never a space or a quote: it ends up on a command line.
  const MODEL_NAME = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
  const PROVIDER_MODEL = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._:\/-]{0,127}$/i;

  /** @type {Record<string, Agent>} */
  const AGENTS = {
    claude: {
      id: 'claude', name: 'Claude', product: 'Claude Code', command: 'claude', processNames: ['claude'], quit: '/exit',
      teamCredential: true, signIn: null, permissionModes: ['auto', 'acceptEdits', 'plan', 'default'],
      // auto has Anthropic's classifier refuse what looks risky, but asks nobody.
      modeRanks: { plan: RANKS.readOnly, default: RANKS.asksFirst, acceptEdits: RANKS.edits, auto: RANKS.everything },
      efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], modelHint: '', modelRe: null, reviews: true,
      usageUrl: 'https://claude.ai/settings/usage', docsUrl: 'https://code.claude.com/docs',
    },
    codex: {
      id: 'codex', name: 'Codex', product: 'Codex', command: 'codex', processNames: ['codex'], quit: '/quit',
      teamCredential: true, signIn: null, permissionModes: ['auto', 'plan', 'default'],
      // plan is its read-only sandbox, where a write asks for approval; default its own policy for the trusted checkout,
      // workspace-write with approval on request: edits and sandboxed commands run unasked.
      modeRanks: { plan: RANKS.readOnly, default: RANKS.workspace, auto: RANKS.everything },
      efforts: null, modelHint: '', modelRe: /^[a-z0-9][a-z0-9._-]{0,63}$/, reviews: true,
      usageUrl: 'https://chatgpt.com/codex/settings/usage', docsUrl: 'https://developers.openai.com/codex',
    },
    grok: {
      id: 'grok', name: 'Grok', product: 'Grok Build', command: 'grok', processNames: ['grok'], quit: '/quit',
      teamCredential: false,
      signIn: {
        secret: 'grok-auth', label: 'Grok Build', placeholder: 'xai-… or the contents of ~/.grok/auth.json', maxChars: 20_000, rotates: true,
        kinds: 'an xAI API key, or the login file grok login saves',
        steps: [
          { text: 'Sign in to Grok Build on your laptop:', command: 'grok login' },
          { text: 'Copy the saved sign-in without printing it. On Linux, use wl-copy or xclip -selection clipboard from the same file:', command: 'pbcopy < ~/.grok/auth.json' },
          { text: 'Or paste an xAI API key (xai-…) from console.x.ai.' },
        ],
      },
      permissionModes: ['auto', 'acceptEdits', 'plan', 'default'],
      // Its own modes of Claude Code's names (grok --help: default, acceptEdits, plan), and --always-approve for auto.
      modeRanks: { plan: RANKS.readOnly, default: RANKS.asksFirst, acceptEdits: RANKS.edits, auto: RANKS.everything },
      efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], modelHint: 'grok-build', modelRe: MODEL_NAME, reviews: true,
      usageUrl: 'https://grok.com/build', docsUrl: 'https://docs.x.ai/build/overview',
    },
    opencode: {
      id: 'opencode', name: 'OpenCode', product: 'OpenCode', command: 'opencode', processNames: ['opencode', 'opencode.exe'], quit: '/exit',
      teamCredential: false,
      signIn: {
        secret: 'opencode-auth', label: 'OpenCode', placeholder: 'the contents of ~/.local/share/opencode/auth.json', maxChars: 20_000, rotates: true,
        kinds: 'the sign-ins file opencode auth login saves',
        steps: [
          { text: 'Sign in to a provider with OpenCode on your laptop:', command: 'opencode auth login' },
          { text: 'Copy the saved sign-ins without printing them. On Linux, use wl-copy or xclip -selection clipboard from the same file:', command: 'pbcopy < ~/.local/share/opencode/auth.json' },
        ],
      },
      permissionModes: ['auto', 'acceptEdits', 'plan', 'default'],
      // Each held by the `permission` rules configureOpencode writes for it (measured with 1.19.6), and --auto for auto,
      // which answers every ask itself.
      modeRanks: { plan: RANKS.readOnly, default: RANKS.asksFirst, acceptEdits: RANKS.edits, auto: RANKS.everything },
      modeWords: { default: 'Asks before edits and commands' },
      efforts: ['', 'low', 'medium', 'high', 'max'], modelHint: 'anthropic/claude-sonnet-4-5', modelRe: PROVIDER_MODEL, reviews: true,
      usageUrl: null, docsUrl: 'https://opencode.ai/docs',
    },
    antigravity: {
      id: 'antigravity', name: 'Antigravity', product: 'Antigravity CLI', command: 'agy', processNames: ['agy'], quit: '/exit',
      // The team's Gemini API key through the console's proxy (geminiProxy.mjs), or the owner's own Google login, which is
      // their Antigravity plan (Free, Pro or Ultra) and is used in place of the key when they saved one.
      teamCredential: true,
      signIn: {
        // Not `rotates`: agy refreshes the access token itself and rewrites the file, and its refresh token stays the same
        // (measured with agy 1.5.18), so the copy saved here keeps working and no session sends a refresh back.
        secret: 'antigravity-auth', label: 'Antigravity CLI', placeholder: 'the contents of ~/.gemini/antigravity-cli/antigravity-oauth-token', maxChars: 20_000, rotates: false, optional: true,
        kinds: 'the Google login file agy saves',
        steps: [
          { text: 'Sign in with Google on your laptop. Without this setting agy keeps the login in your operating system\u2019s keyring, which has no file to copy:', command: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy' },
          { text: 'Choose Google OAuth, finish in the browser, and quit. Copy the saved login without printing it. On Linux, use wl-copy or xclip -selection clipboard from the same file:', command: 'pbcopy < ~/.gemini/antigravity-cli/antigravity-oauth-token' },
        ],
      },
      permissionModes: ['auto', 'acceptEdits', 'plan', 'default'],
      // agy's own --mode accept-edits and plan, --dangerously-skip-permissions for auto (the container is the sandbox, as
      // for codex), and its own policy, which asks before a command, for default (session/entrypoint.sh: antigravityFlags).
      modeRanks: { plan: RANKS.readOnly, default: RANKS.asksFirst, acceptEdits: RANKS.edits, auto: RANKS.everything },
      efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], modelHint: 'gemini-3.1-pro-low', modelRe: MODEL_NAME, reviews: true,
      usageUrl: 'https://antigravity.google/', docsUrl: 'https://antigravity.google/docs/cli/reference/',
    },
  };

  // How a person who has never opened a terminal sets each agent up on their own computer (My settings' sign-in rows,
  // console/designSystem/components/SetupGuide): what they pay for, each tool's own one-line installer from its docs, the
  // sign-in, and a line that copies the saved sign-in without printing it. `file` is where the agent saves it under the
  // home folder; Claude Code prints its token instead. `win: null` is no installer line for Windows.
  const SETUP = {
    claude: {
      pays: 'Claude Pro or Max',
      install: { mac: 'curl -fsSL https://claude.ai/install.sh | bash', linux: 'curl -fsSL https://claude.ai/install.sh | bash', windows: 'irm https://claude.ai/install.ps1 | iex' },
      signIn: () => 'claude setup-token',
      signInText: 'Your browser opens claude.ai: sign in with the account that has your plan, then press Authorize. You don’t need the Claude desktop app.',
      signInSee: (t) => `${t.term} then prints a long line starting sk-ant-oat01-: that is your token.`,
      file: null,
    },
    codex: {
      pays: 'ChatGPT Plus or Pro',
      install: { mac: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', linux: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', windows: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' },
      signIn: () => 'codex login',
      signInText: 'Your browser opens chatgpt.com: sign in with the account that has your plan. You don’t need the ChatGPT app.',
      signInSee: (t) => `Done when ${t.term} says you are logged in.`,
      file: ['.codex', 'auth.json'],
      alt: 'Or paste an OpenAI API key (sk-…) instead: no terminal needed.',
    },
    grok: {
      pays: 'xAI (Grok)',
      install: { mac: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', linux: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', windows: 'irm https://x.ai/cli/unified/install.ps1 | iex' },
      signIn: () => 'grok login',
      signInText: 'Your browser opens xAI: sign in with the account you use for Grok.',
      signInSee: (t) => `Done when ${t.term} says you are signed in.`,
      file: ['.grok', 'auth.json'],
      alt: 'Or paste an xAI API key (xai-…) from console.x.ai instead: no terminal needed.',
    },
    opencode: {
      pays: 'OpenCode',
      install: { mac: 'curl -fsSL https://opencode.ai/install | bash', linux: 'curl -fsSL https://opencode.ai/install | bash', windows: null },
      windowsInstall: 'OpenCode has no one-line installer for Windows: download it from opencode.ai/download and run the installer.',
      signIn: () => 'opencode auth login',
      signInText: 'Pick a provider from the list (Anthropic, OpenAI, …) and finish its sign-in in the browser. Do it again for each provider you want.',
      signInSee: () => 'Done when it lists the provider as signed in.',
      file: ['.local', 'share', 'opencode', 'auth.json'],
    },
    antigravity: {
      pays: 'Google AI Pro or Ultra',
      install: { mac: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', linux: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', windows: 'irm https://antigravity.google/cli/install.ps1 | iex' },
      // Without the setting agy keeps the login in the operating system's keyring, which has no file to copy.
      signIn: (os) => (os === 'windows' ? '$env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE="true"; agy' : 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy'),
      signInText: 'Choose Google OAuth and sign in with your personal Google account in the browser, then type /exit. The start of the line has agy save the login to a file this page can take.',
      signInSee: () => 'A work account (Google Workspace) has no Antigravity plan: use a personal one.',
      file: ['.gemini', 'antigravity-cli', 'antigravity-oauth-token'],
    },
  };
  /** The computers the setup steps are written for. */
  const SETUP_OS = Object.freeze(['mac', 'windows', 'linux']);
  const TERMINAL = {
    mac: { label: 'Mac', term: 'Terminal', open: 'Press ⌘ Command and Space together, type Terminal, and press Return.', paste: '⌘ V', copy: '⌘ C', enter: 'Return' },
    windows: { label: 'Windows', term: 'PowerShell', open: 'Press the Windows key, type PowerShell, and press Enter.', paste: 'Ctrl V', copy: 'Ctrl C', enter: 'Enter' },
    linux: { label: 'Linux', term: 'Terminal', open: 'Press Ctrl, Alt and T together, or open Terminal from your apps.', paste: 'Ctrl Shift V', copy: 'Ctrl Shift C', enter: 'Enter', pasteHere: 'Ctrl V' },
  };

  /**
   * The steps to set an agent up on one computer, in plain words: open the terminal, install, sign in, copy, paste.
   * @param {string} id  the agent
   * @param {string} os  mac, windows or linux
   * @returns {{pays: string, term: string, steps: {title: string, text: string, command?: string, see?: string}[], alt?: string}}
   */
  function setupGuide(id, os) {
    const a = agent(id);
    const s = SETUP[a.id];
    const t = TERMINAL[os] ?? TERMINAL.mac;
    const sys = TERMINAL[os] ? os : 'mac';
    const install = s.install[sys];
    const steps = [
      { title: `Open ${t.term}`, text: t.open, see: `A window opens with a blinking cursor. The next steps happen there: keep it open. Done this for another agent already? Use the same window.` },
      install
        ? { title: `Install ${a.product}`, text: `Press Copy, click in ${t.term}, paste with ${t.paste} and press ${t.enter}. Already installed? Skip this.`, command: install, see: `It takes about a minute. It is done when the cursor is back on an empty line. If the next step says ${a.command} is not found, close ${t.term}, open it again and go on.` }
        : { title: `Install ${a.product}`, text: s.windowsInstall },
      { title: 'Sign in', text: `${install ? 'Paste this the same way' : `Press Copy, click in ${t.term}, paste with ${t.paste}`} and press ${t.enter}. ${s.signInText}`, command: s.signIn(sys), see: s.signInSee(t) },
      s.file
        ? { title: 'Copy your sign-in', text: `${a.product} saved your sign-in in a file. This line copies it for you, without showing it on screen:`, command: copyCommand(s.file, sys), see: `Nothing appears in ${t.term}. That is right: it is on your clipboard now.${sys === 'linux' ? ` Says xclip is not found? Run wl-copy < ~/${s.file.join('/')} instead, or install xclip.` : ''}` }
        : { title: 'Copy the token', text: `Drag across the whole line starting sk-ant-oat01- to select it, and copy with ${t.copy}. It can wrap onto a second line: copy that too.`, see: 'Treat it like a password: paste it only here.' },
      { title: 'Paste it below and press Save', text: `Click in the box below and paste with ${t.pasteHere ?? t.paste}. The box says whether it looks right before you save.` },
    ];
    return { pays: s.pays, term: t.term, steps, ...(s.alt ? { alt: s.alt } : {}) };
  }

  function copyCommand(file, os) {
    if (os === 'windows') return `Get-Content "$HOME\\${file.join('\\')}" -Raw | Set-Clipboard`;
    const path = `~/${file.join('/')}`;
    return os === 'linux' ? `xclip -selection clipboard < ${path}` : `pbcopy < ${path}`;
  }

  /** The computer a browser runs on, for the steps' first tab: mac, windows or linux. */
  function setupOsOf(platform) {
    const p = String(platform ?? '').toLowerCase();
    return /win/.test(p) ? 'windows' : /linux|x11|cros|chrome os|android/.test(p) && !/mac/.test(p) ? 'linux' : 'mac';
  }

  /**
   * What the paste box says of what was pasted, before Save: whether it looks like the sign-in, and if not, the usual
   * mistake in words (a command pasted for its output, half a wrapped token, an API key where a plan's token goes). It
   * never holds back Save: the console's own check decides.
   * @param {string} id  the agent
   * @param {string} value
   * @returns {{ok: boolean, text: string}|null}  null for an empty box
   */
  function pasteCheck(id, value) {
    const a = agent(id);
    const text = String(value ?? '').trim();
    if (!text) return null;
    const bad = (t) => ({ ok: false, text: t });
    if (/^(?:\$env:[A-Z_]+=\S*;\s*|[A-Z_]+=\S*\s+)?(?:claude|codex|grok|opencode|agy|pbcopy|xclip|wl-copy|cat|curl|irm|powershell|Get-Content)\b/i.test(text) && !text.startsWith('{')) {
      return bad('That is one of the lines to type in the terminal, not what it gives you. Run it there, then paste here what it gives you.');
    }
    const truncated = () => bad('Only part of it came through. Copy it again with the line in step 4, and paste here once.');
    if (a.id === 'claude') {
      const token = text.replace(/\s+/g, '');
      if (/^sk-ant-api/.test(token)) return bad('That is an Anthropic API key, not a token from claude setup-token. Do step 3 to make one.');
      if (!/^sk-ant-oat/.test(token)) return bad('A Claude token starts with sk-ant-oat01-. Copy the line that starts so.');
      if (token.length < 80) return bad('Only the start of the token came through. It wraps onto a second line in the terminal: select both lines and copy again.');
      return { ok: true, text: 'That looks like a Claude token.' };
    }
    if (a.id === 'codex') {
      // A Claude token or an Anthropic key starts sk- too: pasted here when switching agents, Save would take it.
      if (/^sk-ant-/.test(text)) return bad('That is a Claude token or an Anthropic key. Codex takes an OpenAI key (sk-\u2026) or its own sign-in from step 4.');
      if (/^sk-\S+$/.test(text)) return { ok: true, text: 'That looks like an OpenAI API key.' };
      let json;
      try { json = JSON.parse(text.replace(/\}\s*%$/, '}')); } catch { return text.startsWith('{') ? truncated() : bad('Paste an OpenAI API key (sk-…), or the sign-in that step 4 copies.'); }
      if (json?.tokens?.refresh_token) return { ok: true, text: 'That looks like a ChatGPT sign-in.' };
      if (json?.OPENAI_API_KEY) return { ok: true, text: 'That looks like a Codex sign-in with an API key.' };
      return bad('That is not a Codex sign-in: do step 3 again, then step 4.');
    }
    try {
      checkSignIn(a.id, text);
    } catch (err) {
      if (text.startsWith('{')) {
        try { JSON.parse(text.replace(/\}\s*%$/, '}')); } catch { return truncated(); }
      }
      return bad(`${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`);
    }
    return { ok: true, text: a.id === 'grok' && text.startsWith('xai-') ? 'That looks like an xAI API key.' : `That looks like your ${a.product} sign-in.` };
  }

  /** Every agent's id, Claude Code first: the order menus offer them in. */
  const AGENT_IDS = Object.freeze(Object.keys(AGENTS));
  /** The agents with an own sign-in saved on My settings, whether or not they also have a team credential. */
  const OWN_SIGN_IN_AGENTS = Object.freeze(AGENT_IDS.filter((id) => AGENTS[id].signIn));
  /** The agents that run on their owner's own sign-in alone: a session of one with none saved is refused. */
  const OWN_ONLY_AGENTS = Object.freeze(OWN_SIGN_IN_AGENTS.filter((id) => !AGENTS[id].signIn.optional));
  /** The agents that may review a pull request, in the order a review's comment names them. */
  const REVIEW_AGENT_IDS = Object.freeze(AGENT_IDS.filter((id) => AGENTS[id].reviews));
  /**
   * The agents whose review runs on their owner's own sign-in alone, with a switch for it on My settings: those that review
   * and have no team credential (Grok Build, OpenCode).
   */
  const OWN_SIGN_IN_REVIEWERS = Object.freeze(REVIEW_AGENT_IDS.filter((id) => AGENTS[id].signIn && !AGENTS[id].teamCredential));
  /**
   * The reviewers that have a team credential and may also review on their author's own login, (Antigravity CLI's Google login, which the
   * console's proxy adds to agy's calls: antigravityLoginProxy.mjs). A switch on My settings, off until the author turns it on:
   * a login saved for sessions is never used by a review by itself, and an author's plan spends its own limits.
   */
  const OWN_LOGIN_REVIEWERS = Object.freeze(REVIEW_AGENT_IDS.filter((id) => AGENTS[id].signIn && AGENTS[id].teamCredential));
  /**
   * The OpenCode providers a review may run on, in the order one is picked from the author's auth.json: an API key
   * (`{type: 'api'}`) for a provider whose API the console's proxy forwards as it is, with the key in a known header.
   * Never a login (`oauth`): those rotate, and OpenCode's plugins reshape their calls in ways no proxy should copy.
   */
  const OPENCODE_REVIEW_PROVIDERS = Object.freeze(['anthropic', 'openai']);
  // Who reviews a person's pull requests, as a choice is saved and typed (console/reviewAgents.mjs, `woodshed config set
  // reviews`): a name for the choices from before Grok Build and OpenCode reviewed, and otherwise the reviewers' ids
  // joined with `+` in the order above, such as `claude+grok`.
  const REVIEW_PRESETS = Object.freeze({ none: [], claude: ['claude'], codex: ['codex'], both: ['claude', 'codex'] });

  /**
   * The reviewers a choice names, in the registry's order, or null for anything that is not a choice. Takes the ids in
   * any order (`grok+claude`), each once.
   * @param {unknown} choice
   * @returns {string[]|null}
   */
  function reviewersOf(choice) {
    if (typeof choice !== 'string' || !choice) return null;
    if (Object.hasOwn(REVIEW_PRESETS, choice)) return [...REVIEW_PRESETS[choice]];
    const ids = choice.split('+');
    if (ids.some((id) => !REVIEW_AGENT_IDS.includes(id)) || new Set(ids).size !== ids.length) return null;
    return REVIEW_AGENT_IDS.filter((id) => ids.includes(id));
  }

  /**
   * The choice that names these reviewers, as it is saved: a preset's name where one fits, else the ids joined.
   * @param {string[]} reviewers  ids of agents that review
   * @returns {string}
   */
  function reviewChoiceOf(reviewers) {
    const ids = REVIEW_AGENT_IDS.filter((id) => reviewers.includes(id));
    const preset = Object.keys(REVIEW_PRESETS).find((name) => REVIEW_PRESETS[name].join('+') === ids.join('+'));
    return preset ?? ids.join('+');
  }

  /**
   * The model each reviewer runs on when its author picked none: Claude Code's `opus`, as reviews always ran. The others
   * run on their own default (no entry), which each agent's own sign-in decides.
   */
  const REVIEW_DEFAULT_MODELS = Object.freeze({ claude: 'opus' });
  /** What a review's Claude Code may be told with `--model`: the same list New session offers. */
  const REVIEW_CLAUDE_MODELS = Object.freeze(['opus', 'sonnet', 'haiku', 'fable']);

  // The start of a known kind of key, and the look of any other: a long run of letters and digits in mixed case, which no
  // model name is. Not the whole of shared/secretLike.mjs (an ES module, and this file is also the browser's): the console
  // checks a pick against that as well (userSettings.mjs).
  function looksLikeSecret(part) {
    return /^(?:gh[pousr]_|github_pat_|glpat-|sk-|sk_|rk_|xai-|gsk_|hf_|npm_|pplx-|AIza|AKIA|ASIA|xox[a-z]-|xapp-|xoxe\.|wsc_|wt_)/i.test(part)
      || (part.length >= 32 && /^[A-Za-z0-9_]+$/.test(part) && /[a-z]/.test(part) && /[A-Z]/.test(part) && /\d/.test(part));
  }

  /** @returns {boolean}  whether `model` is one a review of this reviewer may run on (never empty: that is no pick) */
  function reviewModelOk(id, model) {
    if (!REVIEW_AGENT_IDS.includes(id) || typeof model !== 'string' || !model) return false;
    // A model name is never a credential: one pasted into the box by mistake is refused, never kept or logged.
    // Each part of `provider/model` is checked, as OpenCode's pick has the model after a slash.
    if (model.split('/').some(looksLikeSecret)) return false;
    if (id === 'claude') return REVIEW_CLAUDE_MODELS.includes(model);
    // A review runs OpenCode on one provider's key (OPENCODE_REVIEW_PROVIDERS), spelt as review.sh compares it.
    if (id === 'opencode' && !OPENCODE_REVIEW_PROVIDERS.includes(model.split('/')[0])) return false;
    return modelShapeOk(id, model);
  }

  /**
   * The picks in `models` a review may use, in the registry's order: a reviewer's id and a model it takes. Anything else
   * (an unknown reviewer, an empty or misshapen model) is left out, so the result is safe to put on a command line.
   * @param {unknown} models  `{claude: 'sonnet', codex: 'gpt-5'}`
   * @returns {Record<string, string>}
   */
  function reviewModelsOf(models) {
    if (!models || typeof models !== 'object' || Array.isArray(models)) return {};
    return Object.fromEntries(REVIEW_AGENT_IDS.filter((id) => Object.hasOwn(models, id) && reviewModelOk(id, models[id])).map((id) => [id, models[id]]));
  }

  /** The picks as one line, `claude=sonnet codex=gpt-5`, the form REVIEW_MODELS takes; empty for none. */
  function reviewModelsText(models) {
    return Object.entries(reviewModelsOf(models)).map(([id, model]) => `${id}=${model}`).join(' ');
  }

  /** The picks of a line typed as `claude=sonnet,codex=gpt-5` (or spaces), or null when any word is not one. */
  function parseReviewModels(text) {
    const out = {};
    for (const word of String(text).split(/[\s,]+/).filter(Boolean)) {
      const [id, model, ...more] = word.split('=');
      if (more.length || !reviewModelOk(id, model) || Object.hasOwn(out, id)) return null;
      out[id] = model;
    }
    return reviewModelsOf(out);
  }

  /** Every name tmux or hc gives the agent's program, whichever agent it is. */
  const PROCESS_NAMES = Object.freeze([...new Set(AGENT_IDS.flatMap((id) => AGENTS[id].processNames))]);

  /** @returns {boolean}  whether this is an agent's id */
  function isAgent(id) {
    return typeof id === 'string' && Object.hasOwn(AGENTS, id);
  }

  /** @returns {Agent}  the agent of that id, or Claude Code for anything else: what a session with no agent runs */
  function agent(id) {
    return isAgent(id) ? AGENTS[id] : AGENTS.claude;
  }

  /** @returns {string}  the agent a session runs, from its options: claude unless it was started on another */
  function agentOfSession(s) {
    return isAgent(s?.options?.agent) ? s.options.agent : 'claude';
  }

  /**
   * The mode a session of `toAgent` gets when a session of `fromAgent` in `fromMode` starts it (console/sessionStarts.mjs):
   * the loosest of its own modes that lets it do no more unasked than the starting session may, so it is never looser.
   * Every agent has a read-only mode, so there always is one. A mode the starting agent does not have counts as
   * read-only: never guessed looser.
   * @returns {string}
   */
  function modeForStartedSession(fromAgent, fromMode, toAgent) {
    const from = agent(fromAgent).modeRanks;
    const limit = Object.hasOwn(from, fromMode) ? from[fromMode] : RANKS.readOnly;
    const to = agent(toAgent).modeRanks;
    return Object.keys(to).filter((m) => to[m] <= limit).sort((a, b) => to[b] - to[a])[0];
  }

  /**
   * Whether a model name is one this agent's command line takes. Claude Code's are a fixed list, checked elsewhere.
   * @returns {boolean}
   */
  function modelShapeOk(id, model) {
    const re = agent(id).modelRe;
    return !model || (re ? re.test(model) : false);
  }

  /**
   * An own sign-in, as the person pasted it, checked and made the form it is stored in: a key as it is, a login file as
   * compact JSON. Throws with a message the page shows.
   * @param {string} id  the agent
   * @param {unknown} value
   * @returns {string}
   */
  function checkSignIn(id, value) {
    const a = agent(id);
    const fail = (message) => Object.assign(new Error(message), { shown: true });
    if (!a.signIn) throw fail(`${a.product} has no own sign-in here`);
    if (typeof value !== 'string') throw fail('the sign-in must be text');
    const text = value.trim();
    if (!text) throw fail(`paste your ${a.product} sign-in first`);
    if (text.length > a.signIn.maxChars) throw fail(`that is too long for a ${a.product} sign-in`);
    if (id === 'grok' && /^xai-[0-9A-Za-z_-]{10,200}$/.test(text)) return text;
    let json;
    try {
      // zsh ends output with no final newline in a `%`, which a copy of `cat …auth.json` takes along.
      json = JSON.parse(text.replace(/\}\s*%$/, '}'));
    } catch {
      throw fail(id === 'grok' ? 'paste an xAI API key (xai-…) or the contents of ~/.grok/auth.json'
        : id === 'antigravity' ? 'paste the contents of ~/.gemini/antigravity-cli/antigravity-oauth-token' : 'paste the contents of ~/.local/share/opencode/auth.json');
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json) || !Object.keys(json).length) throw fail(`that holds no ${a.product} sign-in: paste the whole auth.json`);
    const entries = Object.values(json);
    if (id === 'antigravity') {
      // agy's own file: the Google login as {token: {access_token, refresh_token, expiry, …}, auth_method, id_token_email}. The
      // refresh token is what lasts; the access token is refreshed by agy itself.
      if (!json.token || typeof json.token !== 'object' || typeof json.token.refresh_token !== 'string' || !json.token.refresh_token) {
        throw fail('that is not an Antigravity CLI login: sign in with AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy, then paste ~/.gemini/antigravity-cli/antigravity-oauth-token');
      }
    } else if (id === 'grok') {
      // A map of scope to login: each with the token Grok calls with (`key`), and a refresh token for a login.
      if (!entries.every((e) => e && typeof e === 'object' && typeof e.key === 'string' && e.key)) {
        throw fail('that is not a Grok Build auth.json: run grok login, then paste ~/.grok/auth.json');
      }
    } else if (!entries.every((e) => e && typeof e === 'object' && ['api', 'oauth', 'wellknown'].includes(e.type))) {
      throw fail('that is not an OpenCode auth.json: run opencode auth login, then paste ~/.local/share/opencode/auth.json');
    }
    return JSON.stringify(json);
  }

  /**
   * Which sign-in this is, whatever its spacing: the sha256 of a login file as compact JSON, or of a key as it is. A
   * session sends the one it was given back with a refreshed login, and the console keeps the refresh only while that is
   * still what it holds (sessionApi.mjs, /agent-auth): a sign-in saved since, or another session's refresh, is never
   * written over. Node only: the pages never call it.
   * @param {string} text
   * @returns {string}
   */
  function signInDigest(text) {
    let canonical = String(text ?? '').trim();
    try {
      if (canonical.startsWith('{')) canonical = JSON.stringify(JSON.parse(canonical));
    } catch {
      // Not JSON after all: digested as it is.
    }
    return require('node:crypto').createHash('sha256').update(canonical).digest('hex');
  }

  return { AGENTS, AGENT_IDS, RANKS, modeForStartedSession, OWN_SIGN_IN_AGENTS, OWN_ONLY_AGENTS, REVIEW_AGENT_IDS, OWN_SIGN_IN_REVIEWERS, OWN_LOGIN_REVIEWERS, OPENCODE_REVIEW_PROVIDERS, REVIEW_PRESETS, reviewersOf, reviewChoiceOf, REVIEW_DEFAULT_MODELS, REVIEW_CLAUDE_MODELS, reviewModelOk, looksLikeSecret, SETUP_OS, setupGuide, setupOsOf, pasteCheck, reviewModelsOf, reviewModelsText, parseReviewModels, PROCESS_NAMES, isAgent, agent, agentOfSession, modelShapeOk, checkSignIn, signInDigest };
});
