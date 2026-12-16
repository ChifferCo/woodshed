import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const agents = require('./agents.cjs');

test('every agent is listed, Claude Code first, and only Grok Build and OpenCode need an own sign-in', () => {
  assert.deepEqual(agents.AGENT_IDS, ['claude', 'codex', 'grok', 'opencode', 'antigravity']);
  assert.deepEqual(agents.OWN_SIGN_IN_AGENTS, ['grok', 'opencode', 'antigravity']);
  assert.deepEqual(agents.OWN_ONLY_AGENTS, ['grok', 'opencode']);
  assert.deepEqual(agents.REVIEW_AGENT_IDS, ['claude', 'codex', 'grok', 'opencode', 'antigravity']);
  assert.deepEqual(agents.OWN_SIGN_IN_REVIEWERS, ['grok', 'opencode'], 'Antigravity reviews on the team key alone, never an own login');
  for (const id of agents.AGENT_IDS) {
    const a = agents.agent(id);
    assert.equal(a.id, id);
    assert.ok(a.processNames.includes(a.command), `${id}: its command is one of its process names`);
    // The agents on no team credential review only on the author's own sign-in, which the console's proxy adds
    // (console/reviewAgentProxy.mjs), never handed to the review. Antigravity reviews on the team's Gemini key.
    assert.equal(a.reviews, true);
    // An agent with no team credential has an own sign-in; one with both says so: the sign-in is `optional`.
    assert.equal(Boolean(a.signIn) && !a.signIn.optional, !a.teamCredential);
    assert.ok(a.permissionModes.includes('auto'));
  }
  assert.equal(agents.agent('antigravity').teamCredential, true);
  assert.equal(agents.agent('antigravity').signIn.optional, true);
  assert.ok(agents.PROCESS_NAMES.includes('grok') && agents.PROCESS_NAMES.includes('opencode') && agents.PROCESS_NAMES.includes('agy'));
  // tmux names a pane's command after the process, which Linux cuts at 15 characters.
  assert.ok(agents.PROCESS_NAMES.every((n) => n.length <= 15));
});

test('a session with no agent, or one unknown, runs Claude Code', () => {
  assert.equal(agents.agentOfSession({}), 'claude');
  assert.equal(agents.agentOfSession({ options: { agent: 'opencode' } }), 'opencode');
  assert.equal(agents.agentOfSession({ options: { agent: 'toString' } }), 'claude');
  assert.equal(agents.agent('constructor').id, 'claude');
});

test('model names: each agent\'s own shape, never a space or a quote', () => {
  assert.ok(agents.modelShapeOk('grok', 'grok-build'));
  assert.ok(agents.modelShapeOk('grok', ''));
  assert.ok(!agents.modelShapeOk('grok', 'grok build'));
  assert.ok(agents.modelShapeOk('opencode', 'anthropic/claude-sonnet-4-5'));
  assert.ok(!agents.modelShapeOk('opencode', 'claude-sonnet-4-5'));
  assert.ok(!agents.modelShapeOk('opencode', 'a/b"; rm -rf /'));
  // Claude Code's are a fixed list, checked by the console.
  assert.ok(!agents.modelShapeOk('claude', 'opus'));
});

test('own sign-ins: a key or a login file each agent writes, checked before it is kept', () => {
  assert.equal(agents.checkSignIn('grok', '  xai-abcdefghijklmnop  '), 'xai-abcdefghijklmnop');
  const grokLogin = { 'https://auth.x.ai::b1a00492': { key: 'tok', auth_mode: 'oidc', refresh_token: 'r' } };
  assert.equal(agents.checkSignIn('grok', `${JSON.stringify(grokLogin, null, 2)}%`), JSON.stringify(grokLogin));
  assert.throws(() => agents.checkSignIn('grok', '{"x": {"auth_mode": "oidc"}}'), /not a Grok Build auth.json/);
  assert.throws(() => agents.checkSignIn('grok', 'sk-nope'), /xAI API key/);

  const oc = { anthropic: { type: 'api', key: 'sk-ant-x' }, openai: { type: 'oauth', refresh: 'r', access: 'a', expires: 1 } };
  assert.equal(agents.checkSignIn('opencode', JSON.stringify(oc)), JSON.stringify(oc));
  assert.throws(() => agents.checkSignIn('opencode', '{"anthropic": {"key": "x"}}'), /not an OpenCode auth.json/);
  assert.throws(() => agents.checkSignIn('opencode', '{}'), /holds no OpenCode sign-in/);

  for (const bad of [undefined, 42, '', '   ']) assert.throws(() => agents.checkSignIn('opencode', bad), (err) => err.shown === true);
  assert.throws(() => agents.checkSignIn('grok', `xai-${'a'.repeat(30_000)}`), /too long/);
  assert.throws(() => agents.checkSignIn('codex', 'sk-x'), /no own sign-in/);
});

test('a sign-in\'s digest is the same whatever its spacing, and differs for another sign-in', () => {
  const login = { s: { key: 'k', refresh_token: 'r' } };
  assert.equal(agents.signInDigest(JSON.stringify(login)), agents.signInDigest(`\n${JSON.stringify(login, null, 2)}  `));
  assert.notEqual(agents.signInDigest(JSON.stringify(login)), agents.signInDigest(JSON.stringify({ s: { key: 'k', refresh_token: 'r2' } })));
  assert.equal(agents.signInDigest('xai-abc\n'), agents.signInDigest('xai-abc'));
  assert.match(agents.signInDigest('{not json'), /^[0-9a-f]{64}$/);
});

test('each agent places every mode it offers on one scale, and a started session never gets a looser one', () => {
  for (const id of agents.AGENT_IDS) {
    const a = agents.agent(id);
    assert.deepEqual(Object.keys(a.modeRanks).sort(), [...a.permissionModes].sort(), `${id}: a rank for each mode it offers, and none other`);
    assert.ok(Object.values(a.modeRanks).every((r) => Object.values(agents.RANKS).includes(r)));
    assert.equal(a.modeRanks.plan, agents.RANKS.readOnly, `${id}: a read-only mode, so a started session always has one`);
    assert.equal(a.modeRanks.auto, agents.RANKS.everything);
  }
  // OpenCode's modes mean Claude Code's, held by configureOpencode's permission rules.
  assert.deepEqual(agents.agent('opencode').modeRanks, agents.agent('claude').modeRanks);
  assert.deepEqual(agents.agent('opencode').permissionModes, ['auto', 'acceptEdits', 'plan', 'default']);
  // Codex's own policy edits and runs commands unasked: looser than acceptEdits.
  assert.ok(agents.agent('codex').modeRanks.default > agents.agent('claude').modeRanks.acceptEdits);
  for (const from of agents.AGENT_IDS) {
    for (const mode of [...agents.agent(from).permissionModes, 'bypassPermissions', '']) {
      for (const to of agents.AGENT_IDS) {
        const got = agents.modeForStartedSession(from, mode, to);
        assert.ok(agents.agent(to).permissionModes.includes(got), `${from} ${mode} -> ${to}: ${got}`);
        const limit = agents.agent(from).modeRanks[mode] ?? agents.RANKS.readOnly;
        assert.ok(agents.agent(to).modeRanks[got] <= limit, `${from} ${mode} -> ${to} ${got} is no looser`);
        // The loosest that is no looser.
        assert.ok(Object.values(agents.agent(to).modeRanks).every((r) => r > limit || r <= agents.agent(to).modeRanks[got]));
      }
    }
  }
  assert.equal(agents.modeForStartedSession('claude', 'default', 'codex'), 'plan');
  assert.equal(agents.modeForStartedSession('codex', 'default', 'opencode'), 'acceptEdits');
  assert.equal(agents.modeForStartedSession('opencode', 'toString', 'claude'), 'plan', 'a name off the object is no mode');
});

test('an Antigravity CLI login is the file agy saves, kept whole, and it does not rotate', () => {
  const login = { token: { access_token: 'ya29.test', token_type: 'Bearer', refresh_token: '1//test-refresh', expiry: '2026-12-01T00:00:00Z', expires_in: 3599 }, auth_method: 'consumer', id_token_email: 'someone@example.test' };
  const text = JSON.stringify(login);
  assert.equal(agents.checkSignIn('antigravity', text), text);
  assert.equal(agents.checkSignIn('antigravity', `  ${JSON.stringify(login, null, 2)}\n`), text, 'whatever its spacing');
  // Only a refresh token lasts, so a file with none is refused, and so is another agent's file or a key.
  for (const bad of ['', 'AIza-a-gemini-key', '{}', '[]', '{"token":{}}', '{"token":{"refresh_token":""}}', '{"token":"x"}', '{"scope":{"key":"x","refresh_token":"y"}}', '{"openai":{"type":"api","key":"x"}}']) {
    assert.throws(() => agents.checkSignIn('antigravity', bad), (e) => e.shown === true, JSON.stringify(bad));
  }
  assert.throws(() => agents.checkSignIn('antigravity', 'x'.repeat(20_001)), /too long/);
  // agy refreshes the access token itself and rewrites the file with the same refresh token (measured with agy 1.5.18),
  // so no session sends a refresh back, and the console's /agent-auth route refuses the agent.
  assert.equal(agents.agent('antigravity').signIn.rotates, false);
  assert.equal(agents.agent('grok').signIn.rotates && agents.agent('opencode').signIn.rotates, true);
  // Grok Build's and OpenCode's files are not an Antigravity login, and an Antigravity login is neither of theirs.
  assert.throws(() => agents.checkSignIn('grok', text), (e) => e.shown === true);
  assert.throws(() => agents.checkSignIn('opencode', text), (e) => e.shown === true);
});

test('review models: Claude Code takes its named models, the others a model name, and nothing else is kept', () => {
  assert.equal(agents.reviewModelOk('claude', 'sonnet'), true);
  assert.equal(agents.reviewModelOk('claude', 'gpt-5'), false);
  assert.equal(agents.reviewModelOk('codex', 'gpt-5.5'), true);
  assert.equal(agents.reviewModelOk('opencode', 'openai/gpt-5'), true);
  assert.equal(agents.reviewModelOk('codex', 'gpt 5; rm -rf'), false, 'never a space or a shell character');
  assert.equal(agents.reviewModelOk('opencode', `anthropic/sk-ant-api03-${'a'.repeat(40)}`), false, 'a key in the model position of provider/model');
  assert.equal(agents.reviewModelOk('opencode', `openai/ghp_${'a'.repeat(36)}`), false);
  assert.equal(agents.reviewModelOk('opencode', 'openai/gpt-5'), true);
  assert.equal(agents.reviewModelOk('opencode', `openai/glpat-${'a1'.repeat(10)}`), false, 'a GitLab token');
  assert.equal(agents.reviewModelOk('grok', `AIza${'aB1'.repeat(11)}`), false, 'a Google API key');
  assert.equal(agents.reviewModelOk('codex', 'aB1'.repeat(11)), false, 'a long mixed-case run is no model name');
  assert.equal(agents.reviewModelOk('opencode', 'anthropic/claude-sonnet-4-5-20250929'), true);
  assert.equal(agents.reviewModelOk('opencode', `openai/xapp-1-A0123BCDEF-1234567890123-${'ab12'.repeat(16)}`), false, 'a Slack app-level token');
  assert.equal(agents.reviewModelOk('opencode', `openai/xoxe.xapp-1-A0123BCDEF-${'ab12'.repeat(8)}`), false);
  assert.equal(agents.reviewModelOk('opencode', 'Anthropic/claude-haiku-4-5'), false, 'the provider is spelt as a review compares it');
  assert.equal(agents.reviewModelOk('opencode', 'gpt-5'), false, 'OpenCode\'s pick names its provider');
  assert.equal(agents.reviewModelOk('opencode', 'google/gemini-2.5-pro'), false, 'a provider a review does not run on');
  assert.equal(agents.reviewModelOk('codex', ''), false, 'empty is no pick');
  assert.equal(agents.reviewModelOk('nobody', 'x'), false);
  assert.deepEqual(agents.reviewModelsOf({ codex: 'gpt-5.5', claude: 'opus', grok: 'bad model', other: 'x', __proto__: { opencode: 'a/b' } }), { claude: 'opus', codex: 'gpt-5.5' }, 'in the registry\'s order, the misshapen and unknown left out');
  assert.deepEqual(agents.reviewModelsOf(['claude']), {});
  assert.equal(agents.reviewModelsText({ codex: 'gpt-5.5', claude: 'sonnet' }), 'claude=sonnet codex=gpt-5.5');
  assert.deepEqual(agents.parseReviewModels('claude=sonnet, codex=gpt-5.5'), { claude: 'sonnet', codex: 'gpt-5.5' });
  assert.equal(agents.parseReviewModels('claude=sonnet,claude=opus'), null);
  assert.equal(agents.parseReviewModels('claude'), null);
  assert.deepEqual(agents.REVIEW_DEFAULT_MODELS, { claude: 'opus' });
});

test('setup steps: every agent, on every computer, opens the terminal, installs, signs in, copies and pastes', () => {
  for (const id of agents.AGENT_IDS) {
    for (const os of agents.SETUP_OS) {
      const g = agents.setupGuide(id, os);
      assert.equal(g.steps.length, 5, `${id} on ${os}`);
      assert.match(g.steps[0].title, os === 'windows' ? /PowerShell/ : /Terminal/);
      assert.ok(g.pays, `${id} names what you pay for`);
      // A step a person types into the terminal is a command of its own, with nothing else in its box.
      for (const step of g.steps) if (step.command) assert.doesNotMatch(step.command, /\n/);
    }
  }
  const mac = agents.setupGuide('codex', 'mac').steps.map((s) => s.command);
  assert.deepEqual(mac, [undefined, 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'codex login', 'pbcopy < ~/.codex/auth.json', undefined]);
  assert.equal(agents.setupGuide('codex', 'linux').steps[3].command, 'xclip -selection clipboard < ~/.codex/auth.json');
  assert.match(agents.setupGuide('codex', 'linux').steps[3].see, /Run wl-copy < ~\/\.codex\/auth\.json instead/);
  assert.equal(agents.setupGuide('codex', 'windows').steps[3].command, 'Get-Content "$HOME\\.codex\\auth.json" -Raw | Set-Clipboard');
  // Claude Code prints its token: the copy step says how to select it, with no command.
  assert.equal(agents.setupGuide('claude', 'mac').steps[3].command, undefined);
  assert.equal(agents.setupGuide('claude', 'windows').steps[1].command, 'irm https://claude.ai/install.ps1 | iex');
  // OpenCode has no Windows installer line: the step says where to get it instead.
  assert.equal(agents.setupGuide('opencode', 'windows').steps[1].command, undefined);
  assert.match(agents.setupGuide('opencode', 'windows').steps[1].text, /opencode\.ai\/download/);
  assert.equal(agents.setupGuide('opencode', 'windows').run, 'For each command: press Copy, paste it into PowerShell with Ctrl V, and press Enter.');
  assert.equal(agents.setupGuide('codex', 'mac').run, 'For each command: press Copy, paste it into Terminal with \u2318 V, and press Return.');
  assert.match(agents.setupGuide('opencode', 'mac').steps[2].text, /^Pick a provider/);
  // agy keeps its login in the keyring unless told to write the file this page takes.
  assert.equal(agents.setupGuide('antigravity', 'windows').steps[2].command, '$env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE="true"; agy');
  // The paste into this page is the browser's keys, not the terminal's.
  assert.match(agents.setupGuide('grok', 'linux').steps[4].text, /Ctrl V\./);
  assert.equal(agents.setupGuide('grok', 'nonsense').steps[0].title, 'Open Terminal');
});

test('the computer a browser runs on', () => {
  assert.equal(agents.setupOsOf('MacIntel'), 'mac');
  assert.equal(agents.setupOsOf('macOS'), 'mac');
  assert.equal(agents.setupOsOf('Win32'), 'windows');
  assert.equal(agents.setupOsOf('Windows'), 'windows');
  assert.equal(agents.setupOsOf('Linux x86_64'), 'linux');
  assert.equal(agents.setupOsOf('Chrome OS'), 'linux');
  assert.equal(agents.setupOsOf(''), 'mac');
});

test('the paste box says whether a paste looks like the sign-in, and names the usual mistakes', () => {
  assert.equal(agents.pasteCheck('claude', '  '), null);
  const token = `sk-ant-oat01-${'a'.repeat(95)}`;
  assert.equal(agents.pasteCheck('claude', token).ok, true);
  // A token wrapped across the terminal's lines still reads as one.
  assert.equal(agents.pasteCheck('claude', `${token.slice(0, 50)}\n${token.slice(50)}`).ok, true);
  assert.match(agents.pasteCheck('claude', 'sk-ant-oat01-abc').text, /second line/);
  assert.match(agents.pasteCheck('claude', `sk-ant-api03-${'a'.repeat(90)}`).text, /API key/);
  for (const [id, line] of [['claude', 'claude setup-token'], ['codex', 'pbcopy < ~/.codex/auth.json'], ['grok', 'grok login'], ['antigravity', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy'], ['codex', 'Get-Content "$HOME\\.codex\\auth.json" -Raw | Set-Clipboard'], ['antigravity', '$env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE="true"; agy']]) {
    const check = agents.pasteCheck(id, line);
    assert.equal(check.ok, false, line);
    assert.match(check.text, /lines to type in the terminal/, line);
  }
  assert.equal(agents.pasteCheck('codex', 'sk-proj-abc').ok, true);
  assert.match(agents.pasteCheck('codex', `sk-ant-oat01-${'a'.repeat(95)}`).text, /Claude token or an Anthropic key/);
  assert.equal(agents.pasteCheck('codex', 'sk-ant-api03-abc').ok, false);
  assert.equal(agents.pasteCheck('codex', '{"auth_mode":"chatgpt","tokens":{"refresh_token":"r"}}').ok, true);
  assert.match(agents.pasteCheck('codex', '{"auth_mode":"chatgpt","tok').text, /Only part of it/);
  assert.equal(agents.pasteCheck('grok', `xai-${'a'.repeat(40)}`).ok, true);
  assert.equal(agents.pasteCheck('opencode', '{"anthropic":{"type":"oauth","refresh":"r"}}').ok, true);
  assert.match(agents.pasteCheck('opencode', '{"anthropic":').text, /Only part of it/);
  assert.equal(agents.pasteCheck('antigravity', '{"token":{"refresh_token":"r"}}').ok, true);
  assert.equal(agents.pasteCheck('antigravity', '{"other":1}').ok, false);
});
