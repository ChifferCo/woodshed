import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { answerWithView, describeConfigWrite, hostScopeOf, hostSettingsView, hostValueProblem } from './cliConfig.mjs';
import { createCliSignIn } from './cliSignIn.mjs';
import { createConfigConfirm } from './configConfirm.mjs';
import { createConsoleSettings } from './consoleSettings.mjs';
import { createReviewAgents } from './reviewAgents.mjs';
import { createHandler } from './server.mjs';
import { createUserSettings } from './userSettings.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const KEYS = ['terminal', 'reviews', 'review-models', 'codex-reviews', 'grok-reviews', 'opencode-reviews', 'claude-token-shared', 'default-repo', 'github-name', 'github-email'];

// A console with the real My settings (userSettings.mjs) over a secret store that keeps nothing: mia-dev has a Claude
// token saved and GitHub connected, octocat has neither. A command line token for each.
async function consoleFor(t, { writers = null, rememberSecrets = false, saves = null, secretSaves = null, configConfirm = undefined, trusted = null, members = null, consoleSettings = null, hostSettings = null } = {}) {
  const values = new Map();
  const store = {
    state: {
      people: {
        'mia-dev': { claudeTokenAt: '2026-11-01T00:00:00.000Z', github: { connectedAt: '2026-11-01T00:00:00.000Z', name: 'Mia Dev', email: 'mia@example.com' } },
        octocat: { terminal: 'herdr', codexAuthAt: '2026-11-01T00:00:00.000Z' },
      },
    },
    save() { if (saves) saves.push(structuredClone(this.state)); },
  };
  const secrets = rememberSecrets
    ? {
      read: async (name) => values.get(name) ?? null,
      save: async (name, value) => {
        values.set(name, value);
        // The state as the credential becomes readable. A restart that stops before the sign-in metadata is written
        // reads this, with the secret already in the store.
        if (secretSaves) secretSaves.push({ name, state: structuredClone(store.state) });
      },
      remove: async (name) => { values.delete(name); },
      configured: () => true,
    }
    : { read: async () => null, save: async () => {}, remove: async () => {}, configured: () => true };
  const userSettings = createUserSettings({ store, secrets });
  // GitHub's answer on write access, which cliSignIn.mjs's authenticate asks for every call a token makes.
  const cli = createCliSignIn({ store: { state: {}, save() {} }, canWrite: async (login) => !writers || writers.has(login) });
  const defaults = new Map();
  const projects = [{ name: 'app', repo: 'acme/app' }, { name: 'tools', repo: 'acme/tools' }];
  const projectAccess = {
    view: async (login) => ({ projects, defaultProject: defaults.get(login) ?? 'app', saved: defaults.has(login) }),
    forStart: async (login, name) => projects.find((p) => p.name === (name ?? 'app')) ?? null,
    setDefault: async (login, name) => {
      if (!projects.some((p) => p.name === name)) return null;
      defaults.set(login, name);
      return projectAccess.view(login);
    },
  };
  const fleet = { sessions: () => [], find: () => null };
  const auth = { enabled: () => true, available: () => true, sessionFor: async (cookie) => (cookie ? { login: /woodshed_session=([\w-]+)/.exec(cookie)[1] } : null), canWrite: async () => true };
  const config = { host: '127.0.0.1', publicUrl: 'http://pending', extraHosts: [], repo: 'acme/app', label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const handle = createHandler({ config, fleet, auth, cli, userSettings, projectAccess, viewPrefs: { view: () => null }, configConfirm, trusted, members, consoleSettings: consoleSettings?.(store, config) ?? null, hostSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  const port = await listen(server);
  t.after(() => server.close());
  const origin = `http://localhost:${port}`;
  config.publicUrl = origin;
  const tokenOf = (login) => {
    const { deviceCode, userCode } = cli.start({ name: `${login}-laptop` });
    cli.decide({ code: userCode, login, approve: true });
    return cli.poll(deviceCode).token;
  };
  const tokens = { 'mia-dev': tokenOf('mia-dev'), octocat: tokenOf('octocat') };
  // A token's write says it waits for the yes, as the command line's does (cli/config.mjs); `old` leaves that out, as
  // a woodshed from before it.
  async function call(pathname, { method = 'GET', token = tokens['mia-dev'], headers = {}, body, old = false } = {}) {
    const confirms = token && method === 'POST' && !old ? { 'x-woodshed-confirms': '1' } : {};
    const res = await fetch(`${origin}${pathname}`, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...confirms, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  // A command line write as its person makes it: the token asks (202), the person's page confirms, and the answer is
  // what the token then reads: its config, or the page route's refusal as {status, body: {error}}. A write that changes
  // nothing is answered at once, as it was.
  async function confirmed(pathname, { token = tokens['mia-dev'], body } = {}) {
    const asked = await call(pathname, { method: 'POST', token, body });
    if (asked.status !== 202) return asked;
    const login = Object.keys(tokens).find((l) => tokens[l] === token);
    const page = { cookie: `woodshed_session=${login}`, 'x-woodshed': '1' };
    const answered = await call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', token: null, headers: page, body: {} });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    const read = await call(`/api/cli/config/pending/${asked.body.pending.id}`, { token });
    if (read.body.pending.state === 'confirmed') return { status: 200, body: read.body.config };
    return { status: read.body.pending.status, body: { error: read.body.pending.error } };
  }
  return { origin, call, confirmed, tokens, userSettings, cli, secrets };
}

test('GET /api/cli/config answers its person\'s choices, exactly these keys and no secret', async (t) => {
  const c = await consoleFor(t);
  const mine = await c.call('/api/cli/config');
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body, {
    terminal: 'tmux', reviews: 'default', 'review-models': 'default', 'codex-reviews': 'off', 'grok-reviews': 'off', 'opencode-reviews': 'off', 'claude-token-shared': 'on', 'default-repo': 'app',
    'github-name': 'Mia Dev', 'github-email': 'mia@example.com',
  });
  const theirs = await c.call('/api/cli/config', { token: c.tokens.octocat });
  assert.deepEqual(Object.keys(theirs.body), KEYS);
  assert.equal(theirs.body.terminal, 'herdr', 'each token reads its own person\'s');
  assert.equal(theirs.body['claude-token-shared'], 'off', 'a switch with no token saved has no effect, and reads off, as the page draws it');
  assert.equal(theirs.body['github-name'], null, 'nothing until GitHub is connected');

  assert.equal((await c.call('/api/cli/config', { token: null })).status, 401, 'no token, no answer');
  assert.equal((await c.call('/api/cli/config', { token: null, headers: { cookie: 'woodshed_session=mia-dev' } })).status, 401, 'a page\'s cookie is not a command line sign-in');
  assert.equal((await c.call('/api/cli/config', { headers: { origin: c.origin } })).status, 403, 'a page\'s call with a token is refused');
  assert.equal((await c.call('/api/cli/config', { method: 'POST', body: {} })).status, 403, 'it is read-only');
});

test('a config write runs the page\'s own route and checks, and answers with the config alone', async (t) => {
  const c = await consoleFor(t);
  const set = await c.confirmed('/api/my/terminal', { body: { terminal: 'herdr' } });
  assert.equal(set.status, 200);
  assert.deepEqual(Object.keys(set.body), KEYS, 'never the page\'s whole My settings answer');
  assert.equal(set.body.terminal, 'herdr');
  assert.equal(c.userSettings.terminal('mia-dev'), 'herdr');

  const bad = await c.confirmed('/api/my/terminal', { body: { terminal: 'screen' } });
  assert.deepEqual(bad, { status: 400, body: { error: 'the terminal must be one of tmux, herdr' } }, 'the page\'s check, its refusal as it was');

  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: 'codex' } })).body.reviews, 'codex');
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: null } })).body.reviews, 'default');
  const models = await c.confirmed('/api/my/reviews', { body: { models: { claude: 'sonnet', codex: 'gpt-5.5' } } });
  assert.deepEqual([models.status, models.body['review-models'], models.body.reviews], [200, 'claude=sonnet codex=gpt-5.5', 'default'], 'models alone leave the choice as it was');
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: 'codex' } })).body['review-models'], 'claude=sonnet codex=gpt-5.5', 'and a choice alone leaves the models');
  assert.equal((await c.confirmed('/api/my/reviews', { body: { models: { claude: 'gpt-5' } } })).status, 400);
  assert.equal((await c.confirmed('/api/my/reviews', { body: { models: {} } })).body['review-models'], 'default');
  const both = await c.confirmed('/api/my/reviews', { body: { choice: 'none', models: { claude: 'gpt-5' } } });
  assert.equal(both.status, 400);
  assert.equal(c.userSettings.reviewAgents('mia-dev'), 'codex', 'a refused body changes neither half');
  await c.confirmed('/api/my/reviews', { body: { choice: null } });
  assert.equal((await c.confirmed('/api/my/claude-token/shared', { body: { on: false } })).body['claude-token-shared'], 'off');
  const noSignIn = await c.confirmed('/api/my/codex-auth/reviews', { body: { on: true } });
  assert.deepEqual(noSignIn, { status: 409, body: { error: 'save your Codex sign-in first' } });
  // With a Codex sign-in saved, the switch turns off and on again, and the console's own record follows.
  const off = await c.confirmed('/api/my/codex-auth/reviews', { body: { on: false }, token: c.tokens.octocat });
  assert.deepEqual([off.status, off.body['codex-reviews'], c.userSettings.usesOwnCodexForReviews('octocat')], [200, 'off', false]);
  const on = await c.confirmed('/api/my/codex-auth/reviews', { body: { on: true }, token: c.tokens.octocat });
  assert.deepEqual([on.status, on.body['codex-reviews'], c.userSettings.usesOwnCodexForReviews('octocat')], [200, 'on', true]);
  assert.equal((await c.confirmed('/api/my/projects/default', { body: { project: 'tools' } })).body['default-repo'], 'tools');
  assert.equal((await c.confirmed('/api/my/projects/default', { body: { project: 'secret-repo' } })).status, 403);
  const named = await c.confirmed('/api/my/github/identity', { body: { name: 'Mia D.', email: 'mia@example.org' } });
  assert.deepEqual([named.body['github-name'], named.body['github-email']], ['Mia D.', 'mia@example.org']);
  const notConnected = await c.confirmed('/api/my/github/identity', { body: { name: 'Octo', email: 'o@example.com' }, token: c.tokens.octocat });
  assert.equal(notConnected.status, 409);
  assert.match(notConnected.body.error, /connect GitHub first/);

  // Grok Build's and OpenCode's switches for reviews, as Codex's: refused with no sign-in saved, and a combined choice.
  assert.deepEqual(await c.confirmed('/api/my/agent-auth/grok/reviews', { body: { on: true } }), { status: 409, body: { error: 'save your Grok Build sign-in first' } });
  assert.equal((await c.confirmed('/api/my/agent-auth/opencode/reviews', { body: { on: false } })).body['opencode-reviews'], 'off');
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: 'grok+claude' } })).body.reviews, 'claude+grok', 'saved in the registry\'s order');
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: 'claude+claude' } })).status, 400);

  // A Grok Build or OpenCode sign-in is saved from the command line by `woodshed sign-in push` (cli/agentSignIns.mjs),
  // answered with whether one is set and never the page's view; removing one stays the page's.
  const pushed = await c.confirmed('/api/my/agent-auth/grok', { body: { value: 'xai-made-up-key-0123456789' } });
  assert.equal(pushed.status, 200);
  assert.deepEqual(Object.keys(pushed.body).sort(), ['agent', 'savedAt', 'set']);
  assert.equal((await c.confirmed('/api/my/agent-auth/grok/remove', { body: {} })).status, 403, 'a sign-in is never removed from the command line');
  // An own sign-in is saved from the command line by woodshed sign-in alone (agentSignIns.mjs), never as a config write;
  // a Claude token and the files are not saved from it at all.
  for (const [path, body] of [['/api/my/claude-token', { value: 'sk-ant-x' }], ['/api/my/codex-auth/remove', {}], ['/api/my/files/tmux-conf', { text: 'set -g mouse on' }]]) {
    const out = await c.call(path, { method: 'POST', body });
    assert.equal(out.status, 403, `${path}: a secret is never set from the command line`);
  }
});

test('a first command-line sign-in stays out of reviews until that person turns it on', async (t) => {
  const saves = [];
  const secretSaves = [];
  const c = await consoleFor(t, { rememberSecrets: true, saves, secretSaves });
  const reviews = createReviewAgents({ userSettings: c.userSettings, connected: async () => ({ claude: true, codex: true }) });
  // Already accepted the wider default, and has no Grok Build sign-in yet. Discovery then keeps `all` and does not
  // mark the previous default, so a sign-in found in the store reads as on for reviews unless the off flag is already stored.
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: null } })).status, 200);
  assert.equal(c.userSettings.usesExpandedReviewDefault('mia-dev'), true);
  const grok = 'xai-made-up-key-0123456789';
  const pushed = await c.confirmed('/api/my/agent-auth/grok', { body: { value: grok } });
  assert.equal(pushed.status, 200);
  assert.equal(c.userSettings.usesOwnAgentForReviews('mia-dev', 'grok'), false, 'a first upload does not turn the reviews switch on');
  // The first settings write that records the sign-in is what a restart reads if the console stops there. It has to
  // already say reviews are off: a later write never runs.
  const first = saves.find((state) => state.people['mia-dev']?.agentAuthAt?.grok);
  assert.equal(first.people['mia-dev'].ownAgentForReviews?.grok, false, 'the sign-in and the reviews-off flag are one settings update');
  assert.equal(first.reviewDefaultKept, true, 'the one-time mark has already run, so a restart does not apply it again');
  const restarted = createUserSettings({ store: { state: structuredClone(first), save() {} }, secrets: c.secrets });
  assert.equal(restarted.usesOwnAgentForReviews('mia-dev', 'grok'), false);
  const afterRestart = createReviewAgents({ userSettings: restarted, connected: async () => ({ claude: true, codex: true }) });
  assert.deepEqual((await afterRestart.forReview({ login: 'mia-dev' })).agents, ['claude', 'codex'], 'the restored snapshot does not put Grok Build in the default');
  // The credential can land before that metadata write. The state at that moment is what a restart reads, and the
  // secret is already in the store. Refresh then discovers the sign-in and keeps the accepted wider default.
  const atCredential = secretSaves.find((saved) => saved.name === 'users/mia-dev/grok-auth');
  assert.equal(atCredential.state.people['mia-dev'].agentAuthAt?.grok, undefined, 'the credential is stored before the sign-in metadata');
  assert.equal(atCredential.state.people['mia-dev'].reviewDefault, 'all', 'the wider default was already accepted');
  assert.equal(atCredential.state.people['mia-dev'].ownAgentForReviews?.grok, false, 'the reviews-off flag is stored before the credential can be discovered');
  const discovered = createUserSettings({ store: { state: structuredClone(atCredential.state), save() {} }, secrets: c.secrets });
  await discovered.refresh('mia-dev', { force: true });
  assert.equal(discovered.usesExpandedReviewDefault('mia-dev'), true, 'discovery keeps the accepted wider default');
  assert.equal(discovered.usesOwnAgentForReviews('mia-dev', 'grok'), false, 'the switch stays off after the sign-in is discovered');
  const afterDiscovery = createReviewAgents({ userSettings: discovered, connected: async () => ({ claude: true, codex: true }) });
  assert.deepEqual((await afterDiscovery.forReview({ login: 'mia-dev' })).agents, ['claude', 'codex'], 'the discovered sign-in does not join the default');
  assert.equal(c.userSettings.usesExpandedReviewDefault('mia-dev'), true, 'the person stays on the wider default; only this sign-in is left out');
  assert.equal((await c.call('/api/cli/config')).body['grok-reviews'], 'off');
  assert.deepEqual((await reviews.forReview({ login: 'mia-dev' })).agents, ['claude', 'codex']);

  const replaced = await c.confirmed('/api/my/agent-auth/grok', { body: { value: 'xai-made-up-mia-0123456789' } });
  assert.equal(replaced.status, 200);
  assert.equal(c.userSettings.usesOwnAgentForReviews('mia-dev', 'grok'), false, 'replacing it does not turn the switch on');

  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: 'claude+grok' } })).status, 200);
  const named = await reviews.forReview({ login: 'mia-dev' });
  assert.deepEqual(named.agents, ['claude'], 'a choice that names it still leaves it out while the switch is off');
  assert.match(named.why, /Grok Build left out/);

  const on = await c.confirmed('/api/my/agent-auth/grok/reviews', { body: { on: true } });
  assert.equal(on.body['grok-reviews'], 'on');
  assert.deepEqual((await reviews.forReview({ login: 'mia-dev' })).agents, ['claude', 'grok']);
  assert.equal((await c.confirmed('/api/my/reviews', { body: { choice: null } })).body.reviews, 'default');
  assert.deepEqual((await reviews.forReview({ login: 'mia-dev' })).agents, ['claude', 'codex', 'grok']);

  await c.userSettings.setAgentAuth('mia-dev', 'opencode', '{"openai":{"type":"api","key":"sk-x"}}');
  assert.equal(c.userSettings.usesOwnAgentForReviews('mia-dev', 'opencode'), true, 'a save through My settings still starts the switch on');
  const kept = await c.confirmed('/api/my/agent-auth/opencode', { body: { value: '{"anthropic":{"type":"api","key":"sk-ant-api03"}}' } });
  assert.equal(kept.status, 200);
  assert.equal(c.userSettings.usesOwnAgentForReviews('mia-dev', 'opencode'), true, 'replacing a sign-in already on for reviews leaves the switch on');

  const firstOpen = await c.confirmed('/api/my/agent-auth/opencode', { token: c.tokens.octocat, body: { value: '{"openai":{"type":"api","key":"sk-x"}}' } });
  assert.equal(firstOpen.status, 200);
  assert.equal(c.userSettings.usesOwnAgentForReviews('octocat', 'opencode'), false);
  const page = await c.call('/api/my/agent-auth/grok', {
    method: 'POST', token: null,
    headers: { cookie: 'woodshed_session=octocat', 'x-woodshed': '1' },
    body: { value: grok },
  });
  assert.equal(page.status, 200);
  assert.equal(c.userSettings.usesOwnAgentForReviews('octocat', 'grok'), true, 'My settings\' Save of a first sign-in still turns the switch on');
  const octo = await reviews.forReview({ login: 'octocat' });
  assert.deepEqual(octo.agents, ['claude', 'codex', 'grok']);
  assert.equal(JSON.stringify(pushed).includes(grok), false, 'the answer never carries the sign-in');
});

test('the config routes check a token as every other route does: a person who lost write access is refused, and changes nothing', async (t) => {
  const writers = new Set(['mia-dev', 'octocat']);
  const c = await consoleFor(t, { writers });
  assert.equal((await c.call('/api/cli/config')).status, 200);
  // GitHub is asked at a token's first call (then hourly): octocat's first is after GitHub stopped saying yes.
  writers.delete('octocat');
  const read = await c.call('/api/cli/config', { token: c.tokens.octocat });
  assert.equal(read.status, 401);
  const write = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'tmux' }, token: c.tokens.octocat });
  assert.equal(write.status, 401);
  assert.equal(c.userSettings.terminal('octocat'), 'herdr', 'nothing was changed');
  assert.deepEqual(c.cli.list('octocat'), [], 'and every command line sign-in of theirs ended');
});

test('answerWithView passes a refusal through, and answers a success with the view', async () => {
  const replies = [];
  const reply = (res, status, body) => replies.push([status, body]);
  await answerWithView(null, async (held) => { held.writeHead(200, {}); held.end(JSON.stringify({ whole: 'page' })); }, async () => ({ terminal: 'tmux' }), reply);
  await answerWithView(null, async (held) => { held.writeHead(409, {}); held.end(JSON.stringify({ error: 'save your Claude token first' })); }, async () => ({}), reply);
  await answerWithView(null, async (held) => { held.writeHead(502, {}); held.end('<html>'); }, async () => ({}), reply);
  assert.deepEqual(replies, [[200, { terminal: 'tmux' }], [409, { error: 'save your Claude token first' }], [502, { error: 'the console answered 502' }]]);
});

test('a command line write only asks: nothing changes until its person confirms it on a page, which the token cannot reach', async (t) => {
  const c = await consoleFor(t);
  const page = (login) => ({ token: null, headers: { cookie: `woodshed_session=${login}`, 'x-woodshed': '1' } });
  const asked = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' } });
  assert.equal(asked.status, 202);
  const { id } = asked.body.pending;
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(asked.body.pending.path, `/settings?confirm=${id}`, 'the page that opens it, on the console\'s own address');
  assert.equal(asked.body.pending.state, 'waiting');
  assert.deepEqual(asked.body.pending.rows, [{ what: 'Agent terminal for new private sessions', now: 'tmux', after: 'herdr' }], 'what the console read of it');
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux', 'not changed by asking');

  const again = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' } });
  assert.equal(again.body.pending.id, id, 'the same ask is the same change: an agent that asks again waits on the same yes');

  // The token reaches neither the list nor the answer, with or without a page's headers.
  for (const [method, path] of [['GET', '/api/my/config-confirm'], ['POST', `/api/my/config-confirm/${id}/confirm`]]) {
    const refused = await c.call(path, { method, ...(method === 'POST' ? { body: {} } : {}), headers: { 'x-woodshed': '1' } });
    assert.equal(refused.status, 403, `${method} ${path} with the token`);
  }
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');

  // Someone else's page neither sees it nor answers it, and their token cannot read it.
  assert.deepEqual((await c.call('/api/my/config-confirm', page('octocat'))).body, { waiting: [] });
  assert.equal((await c.call(`/api/my/config-confirm/${id}/confirm`, { method: 'POST', body: {}, ...page('octocat') })).status, 409);
  assert.equal((await c.call(`/api/cli/config/pending/${id}`, { token: c.tokens.octocat })).status, 404);
  // A page's write needs its header and its own origin, as every page write does.
  assert.equal((await c.call(`/api/my/config-confirm/${id}/confirm`, { method: 'POST', body: {}, token: null, headers: { cookie: 'woodshed_session=mia-dev' } })).status, 403);
  assert.equal((await c.call(`/api/my/config-confirm/${id}/confirm`, { method: 'POST', body: {}, token: null, headers: { ...page('mia-dev').headers, origin: 'https://evil.example' } })).status, 403);
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');

  const listed = await c.call('/api/my/config-confirm', page('mia-dev'));
  assert.deepEqual(listed.body.waiting.map((w) => [w.id, w.by, w.state]), [[id, 'mia-dev-laptop', 'waiting']], 'her page lists it, with the sign-in that asked');
  const yes = await c.call(`/api/my/config-confirm/${id}/confirm`, { method: 'POST', body: {}, ...page('mia-dev') });
  assert.deepEqual([yes.status, yes.body.state, yes.body.waiting], [200, 'confirmed', []]);
  assert.equal(c.userSettings.terminal('mia-dev'), 'herdr', 'made by the page\'s own route');
  const read = await c.call(`/api/cli/config/pending/${id}`);
  assert.deepEqual([read.body.pending.state, read.body.config.terminal], ['confirmed', 'herdr'], 'the token reads the answer, and the config after it');
  assert.equal((await c.call(`/api/my/config-confirm/${id}/confirm`, { method: 'POST', body: {}, ...page('mia-dev') })).status, 409, 'answered once');

  const same = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' } });
  assert.deepEqual([same.status, same.body.terminal], [200, 'herdr'], 'a write that changes nothing is answered at once, with nothing to confirm');
});

test('a denied change is not made, and a change the route refuses on confirm is answered as refused, with its status', async (t) => {
  const c = await consoleFor(t);
  const page = { token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } };
  const asked = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' } });
  const no = await c.call(`/api/my/config-confirm/${asked.body.pending.id}/deny`, { method: 'POST', body: {}, ...page });
  assert.deepEqual([no.status, no.body.state], [200, 'denied']);
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');
  assert.equal((await c.call(`/api/cli/config/pending/${asked.body.pending.id}`)).body.pending.state, 'denied');

  // A check only the route can make, when it is confirmed: a switch with no token saved (octocat has none).
  const octo = { token: null, headers: { cookie: 'woodshed_session=octocat', 'x-woodshed': '1' } };
  const bad = await c.call('/api/my/claude-token/shared', { method: 'POST', body: { on: true }, token: c.tokens.octocat });
  assert.equal(bad.status, 202, 'the route\'s own check runs when it is confirmed');
  const answered = await c.call(`/api/my/config-confirm/${bad.body.pending.id}/confirm`, { method: 'POST', body: {}, ...octo });
  assert.deepEqual([answered.body.state, answered.body.status, answered.body.error], ['refused', 409, 'save your Claude token first']);
  const read = await c.call(`/api/cli/config/pending/${bad.body.pending.id}`, { token: c.tokens.octocat });
  assert.deepEqual([read.body.pending.state, read.body.pending.status, read.body.pending.error], ['refused', 409, 'save your Claude token first']);
  // A value no form of the setting takes is refused before it is kept: a kept one is shown on any open page.
  assert.deepEqual(await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'screen' } }), { status: 400, body: { error: 'the terminal must be one of tmux, herdr' } });

  assert.equal((await c.call('/api/my/terminal', { method: 'POST', body: { term: 'herdr' } })).status, 400, 'a body the console cannot show is never kept to confirm');
  assert.equal((await c.call('/api/my/terminal', { method: 'POST', body: [] })).status, 400);
});

test('a change waits 10 minutes, then expires unmade', async (t) => {
  let now = Date.parse('2026-12-03T12:00:00Z');
  const c = await consoleFor(t, { configConfirm: createConfigConfirm({ now: () => now }) });
  const asked = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' } });
  assert.equal(asked.body.pending.expiresAt, '2026-12-03T12:10:00.000Z');
  now += 10 * 60_000;
  assert.equal((await c.call(`/api/cli/config/pending/${asked.body.pending.id}`)).body.pending.state, 'expired');
  const late = await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } });
  assert.equal(late.status, 409);
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');
  now += 10 * 60_000;
  assert.equal((await c.call(`/api/cli/config/pending/${asked.body.pending.id}`)).status, 404, 'forgotten 10 minutes after its answer');
});

test('one person has at most 20 changes waiting', () => {
  const store = createConfigConfirm();
  for (let i = 0; i < 20; i += 1) assert.ok(store.ask({ login: 'mia-dev', by: 'laptop', path: '/api/my/terminal', body: { terminal: `t${i}` }, rows: [] }).change);
  const over = store.ask({ login: 'mia-dev', by: 'laptop', path: '/api/my/terminal', body: { terminal: 'one-more' }, rows: [] });
  assert.equal(over.change, null);
  assert.match(over.error, /20 changes waiting/);
  assert.ok(store.ask({ login: 'octocat', by: 'laptop', path: '/api/my/terminal', body: { terminal: 'herdr' }, rows: [] }).change, 'another person\'s are their own');
});

test('describeConfigWrite reads a write as the dialog shows it, and tells a change by its value, not by what is shown', () => {
  const before = { terminal: 'tmux', reviews: 'default', 'review-models': 'default', 'github-name': 'Mia‏Dev', 'github-email': 'mia@example.com' };
  assert.deepEqual(describeConfigWrite('/api/my/terminal', { terminal: 'herdr' }, before), [{ key: 'terminal', what: 'Agent terminal for new private sessions', now: 'tmux', after: 'herdr', same: false }]);
  const identity = describeConfigWrite('/api/my/github/identity', { name: 'Mia Dev', email: 'mia@example.com' }, before);
  assert.deepEqual(identity.map((r) => [r.now, r.after, r.same]), [['Mia Dev', 'Mia Dev', false], ['mia@example.com', 'mia@example.com', true]], 'a mark left out of what is shown is still a change');
  assert.equal(describeConfigWrite('/api/my/reviews', { choice: null }, before)[0].same, false, 'saving default accepts the wider default: never nothing');
  assert.equal(describeConfigWrite('/api/my/claude-token/shared', { on: false }, { 'claude-token-shared': 'off' })[0].same, false, 'a switch reads off with no token saved, while what is stored may be on: never nothing');
  assert.equal(describeConfigWrite('/api/my/reviews', { choice: null }, before, { wideDefaultAccepted: true })[0].same, true, 'default again, once the wider default is accepted, is nothing: setup sends it every run');
  assert.equal(describeConfigWrite('/api/my/projects/default', { project: 'app' }, { 'default-repo': 'app' })[0].same, false, 'a personal repo may be stored behind the one in effect: never nothing');
  assert.deepEqual(describeConfigWrite('/api/my/reviews', { models: { claude: 'sonnet' } }, before).map((r) => [r.what, r.now, r.after]), [['Review model: Claude Code', 'default', 'sonnet']]);
  // Several long names: a row each, every model shown whole.
  const long = { claude: 'sonnet', codex: `gpt-${'5'.repeat(120)}`, opencode: `anthropic/claude-${'haiku'.repeat(24)}` };
  const each = describeConfigWrite('/api/my/reviews', { models: long }, { ...before, 'review-models': 'claude=opus grok=grok-4' });
  assert.deepEqual(each.map((r) => [r.what, r.now]), [['Review model: Claude Code', 'opus'], ['Review model: Codex', 'default'], ['Review model: Grok Build', 'grok-4'], ['Review model: OpenCode', 'default']]);
  assert.deepEqual(each.map((r) => r.after), ['sonnet', long.codex, 'default', long.opencode], 'each whole: none cut');
  assert.equal(describeConfigWrite('/api/my/terminal', { terminal: 3 }, before), null);
  assert.equal(describeConfigWrite('/api/my/reviews', {}, before), null, 'nothing it reads as a change');
  assert.equal(describeConfigWrite('/api/my/elsewhere', { terminal: 'herdr' }, before), null);
  assert.equal(describeConfigWrite('/api/my/terminal', { terminal: `a\nb${'x'.repeat(300)}` }, before)[0].after.length, 200, 'one line, and not a page long');
  // A key saved before as a commit name is never shown, while a clean name replaces it.
  const saved = describeConfigWrite('/api/my/github/identity', { name: 'Mia Dev', email: 'mia@example.com' }, { ...before, 'github-name': `xai-${'Ab1'.repeat(16)}` });
  assert.deepEqual([saved[0].now, saved[0].after, saved[0].same], ['(hidden: it looks like a key or token)', 'Mia Dev', false]);
  assert.ok(!JSON.stringify(saved).includes('xai-'), 'in neither column');
});

test('a value that holds a credential, or one no form takes, is refused before it is kept: never shown, never logged', async (t) => {
  const c = await consoleFor(t);
  const page = { token: null, headers: { cookie: 'woodshed_session=mia-dev' } };
  // A made-up key of a known kind's shape, and a harmless marker where a repo goes.
  const key = `sk-ant-oat01-${'x'.repeat(40)}`;
  const marker = 'made-up-marker-not-a-repo-0123456789';
  const xai = `xai-${'Ab1'.repeat(16)}`;
  const unlisted = `Zz9${'Qx7'.repeat(12)}`;
  const logged = [];
  const log = console.log;
  console.log = (...args) => { logged.push(JSON.stringify(args)); };
  let answers;
  try {
    answers = [
      await c.call('/api/my/reviews', { method: 'POST', body: { choice: key } }),
      await c.call('/api/my/github/identity', { method: 'POST', body: { name: key, email: 'mia@example.com' } }),
      await c.call('/api/my/reviews', { method: 'POST', body: { models: { claude: key } } }),
      await c.call('/api/my/projects/default', { method: 'POST', body: { project: marker } }),
      await c.call('/api/my/github/identity', { method: 'POST', body: { name: 'Mia', email: marker } }),
      // An xAI key as a Grok Build sign-in takes it, as a commit name; and a long mixed run no list names, as one.
      await c.call('/api/my/github/identity', { method: 'POST', body: { name: xai, email: 'mia@example.com' } }),
      await c.call('/api/my/github/identity', { method: 'POST', body: { name: `Mia ${unlisted}`, email: 'mia@example.com' } }),
      // A JSON null, sent as it is (the harness's call sends no body for null).
      await fetch(`${c.origin}/api/my/terminal`, { method: 'POST', headers: { authorization: `Bearer ${c.tokens['mia-dev']}`, 'content-type': 'application/json' }, body: 'null' })
        .then(async (r) => ({ status: r.status, body: await r.json() })),
    ];
  } finally {
    console.log = log;
  }
  assert.deepEqual(answers.map((a) => a.status), [400, 400, 400, 403, 400, 400, 400, 400]);
  assert.match(answers[5].body.error, /holds an xAI API key/);
  assert.match(answers[6].body.error, /looks like a key or token/);
  assert.match(answers[7].body.error, /does not read/, 'a JSON null, refused by its shape, not a crash');
  assert.match(answers[0].body.error, /holds an Anthropic API key: it is never sent here, nor shown to confirm/);
  assert.equal(answers[3].body.error, 'that is not a repo you can start sessions on');
  assert.equal(answers[4].body.error, 'that is not an email address');
  for (const a of answers) assert.ok(![key, marker, xai, unlisted].some((v) => JSON.stringify(a.body).includes(v)), 'the reason never repeats the value');
  assert.deepEqual((await c.call('/api/my/config-confirm', page)).body, { waiting: [] }, 'nothing kept, so nothing for a page to show');
  assert.ok(!logged.some((l) => [key, marker, xai, unlisted].some((v) => l.includes(v))), 'nor in the log');
});

test('each confirmed change answers its command line with the config as it left it, though a batch answered more after', async (t) => {
  const c = await consoleFor(t);
  const page = { token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } };
  const first = await c.call('/api/my/reviews', { method: 'POST', body: { choice: 'codex' } });
  const second = await c.call('/api/my/reviews', { method: 'POST', body: { choice: 'both' } });
  for (const asked of [first, second]) {
    assert.equal((await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, ...page })).body.state, 'confirmed');
  }
  assert.equal((await c.call(`/api/cli/config/pending/${first.body.pending.id}`)).body.config.reviews, 'codex', 'its own, not the one confirmed after it');
  assert.equal((await c.call(`/api/cli/config/pending/${second.body.pending.id}`)).body.config.reviews, 'both');
});

test('a key saved before as the commit name never reaches a page when a clean name is asked for in its place', async (t) => {
  const c = await consoleFor(t);
  const xai = `xai-${'Ab1'.repeat(16)}`;
  await c.userSettings.setGitIdentity('mia-dev', { name: xai, email: 'mia@example.com' });
  const asked = await c.call('/api/my/github/identity', { method: 'POST', body: { name: 'Mia Dev', email: 'mia@example.com' } });
  assert.equal(asked.status, 202, 'the clean replacement is asked for');
  assert.ok(!JSON.stringify(asked.body).includes(xai), 'nor in what the command line is told');
  const queue = await c.call('/api/my/config-confirm', { token: null, headers: { cookie: 'woodshed_session=mia-dev' } });
  assert.ok(!JSON.stringify(queue.body).includes(xai), 'the page\'s queue never holds it');
  assert.equal(queue.body.waiting[0].rows[0].now, '(hidden: it looks like a key or token)');
  const yes = await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } });
  assert.equal(yes.body.state, 'confirmed');
  assert.equal(c.userSettings.gitIdentity('mia-dev').name, 'Mia Dev', 'and replaced once confirmed');
});

test('a change being answered is kept: a read while Confirm runs the route does not lose it', () => {
  const store = createConfigConfirm();
  const { change } = store.ask({ login: 'mia-dev', by: 'laptop', path: '/api/my/terminal', body: { terminal: 'herdr' }, rows: [] });
  assert.ok(store.take('mia-dev', change.id), 'taken for its answer');
  assert.equal(store.get('mia-dev', change.id)?.state, 'waiting', 'read while the route runs: still there, still waiting');
  store.settle('mia-dev', change.id, 'confirmed', null, null, { terminal: 'herdr' });
  assert.equal(store.get('mia-dev', change.id)?.state, 'confirmed', 'and its answer kept for the command line');
});

test('a change whose Confirm cannot read the settings is answered as refused, never left being answered', async (t) => {
  const c = await consoleFor(t);
  const asked = await c.call('/api/my/github/identity', { method: 'POST', body: { name: 'Mia D.', email: 'mia@example.com' } });
  assert.equal(asked.status, 202);
  // The read Confirm makes of the other half fails, as a secret store that does not answer would.
  const view = c.userSettings.view;
  c.userSettings.view = () => { throw new Error('the store did not answer'); };
  const answered = await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } });
  c.userSettings.view = view;
  assert.equal(answered.status, 500);
  const read = await c.call(`/api/cli/config/pending/${asked.body.pending.id}`);
  assert.deepEqual([read.body.pending.state, read.body.pending.status], ['refused', 500], 'answered, so the command line is told, and the same set asks again');
});

test('a woodshed from before confirmation is answered 409 with the link, never a success it would take for the change made', async (t) => {
  const c = await consoleFor(t);
  const asked = await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'herdr' }, old: true });
  assert.equal(asked.status, 409, 'not a success: an older command line prints and exits 0 on any');
  assert.match(asked.body.error, new RegExp(`^not changed yet: confirm it at ${c.origin}/settings\\?confirm=[0-9a-f]{32} \\(this woodshed is too old to wait for it: update it\\)$`));
  assert.ok(asked.body.error.length <= 200, 'whole within what an older woodshed prints of a reason (200)');
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');
  const { waiting } = (await c.call('/api/my/config-confirm', { token: null, headers: { cookie: 'woodshed_session=mia-dev' } })).body;
  assert.equal(waiting.length, 1, 'kept for the person all the same: the link opens its dialog');
  assert.equal((await c.call('/api/my/terminal', { method: 'POST', body: { terminal: 'tmux' }, old: true })).status, 200, 'a write that changes nothing is answered as before');
});

test('behind a hosting program, the admin is its owner, asked of it and awaited; a lookup that fails is answered 503', async (t) => {
  // The hosting program's member list (hostedMembers.mjs): currentRole is asked of it, and may fail.
  const roles = { 'mia-dev': 'owner', octocat: 'member' };
  let failing = false;
  const members = {
    hosted: true, isMember: () => true, hasAdmin: () => true, isAdmin: () => false, hasGithubSessions: () => true,
    currentRole: async (login) => {
      if (failing) throw new Error('the host returned an unexpectedly empty member list');
      return roles[login] ?? null;
    },
  };
  const trusted = { userFor: async () => null };
  const c = await consoleFor(t, { trusted, members, consoleSettings: (store, config) => createConsoleSettings({ store, config: { ...config, limits: { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000 } } }) });
  const owner = await c.call('/api/cli/config/console');
  assert.equal(owner.status, 200, 'the host\'s owner is an admin');
  assert.ok(owner.body.settings.some((s) => s.key === 'idle-hours'));
  assert.equal((await c.call('/api/console-settings', { method: 'POST', body: { values: { idleHours: 4 } } })).status, 202, 'and may ask');
  const member = await c.call('/api/cli/config/console', { token: c.tokens.octocat });
  assert.deepEqual([member.status, member.body.error], [403, 'only an admin can do this'], 'a member is not');
  assert.equal((await c.call('/api/console-settings', { method: 'POST', body: { values: { idleHours: 5 } }, token: c.tokens.octocat })).status, 403);
  failing = true;
  const unread = await c.call('/api/cli/config/console');
  assert.deepEqual([unread.status, unread.body.error], [503, 'the console could not check who is an admin: try again'], 'answered, never left to stop the console');
  assert.equal((await c.call('/api/console-settings', { method: 'POST', body: { values: { idleHours: 6 } } })).status, 503);
});

test('a confirmed change says whether its own Confirm changed anything: another admin may have saved the same first', async (t) => {
  let settings;
  const c = await consoleFor(t, { consoleSettings: (store, config) => (settings = createConsoleSettings({ store, config: { ...config, limits: { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000 } } })) });
  const page = { token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } };
  const asked = await c.call('/api/console-settings', { method: 'POST', body: { values: { idleHours: 4 } } });
  assert.equal(asked.status, 202);
  settings.setMany({ values: { idleHours: 4 }, by: 'another-admin' });
  await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, ...page });
  const read = await c.call(`/api/cli/config/pending/${asked.body.pending.id}`);
  assert.deepEqual([read.body.pending.state, read.body.pending.changed], ['confirmed', false], 'nothing left for it to change');

  const next = await c.call('/api/console-settings', { method: 'POST', body: { values: { idleHours: 6 } } });
  await c.call(`/api/my/config-confirm/${next.body.pending.id}/confirm`, { method: 'POST', body: {}, ...page });
  assert.equal((await c.call(`/api/cli/config/pending/${next.body.pending.id}`)).body.pending.changed, true);
});

test('what a program\'s settings hook lists is made safe, and its scope must be one the command line can name', () => {
  const hook = { scope: 'org', label: 'Organization settings', note: 'All of it.', list() {}, apply() {} };
  assert.deepEqual(hostScopeOf(hook), { scope: 'org', label: 'Organization settings', note: 'All of it.' });
  for (const scope of ['my', 'console', 'Org', 'two words', '', null]) assert.equal(hostScopeOf({ ...hook, scope }), null, String(scope));
  assert.equal(hostScopeOf({ ...hook, apply: null }), null, 'no apply, nothing to offer');
  const many = Array.from({ length: 60 }, (_, i) => ({ key: `k-${i}`, label: `K ${i}`, value: 'v' }));
  assert.equal(hostSettingsView(many).length, 50, 'at most fifty');
  assert.deepEqual(hostSettingsView([
    { key: 'name', label: 'Name\u0007‮', value: 'Acme\nInc' },
    { key: 'Bad Key', value: 'x' },
    { key: 'name', value: 'again' },
    { key: 'on', kind: 'switch', value: true },
    { key: 'off', kind: 'switch', value: 'nope' },
    { key: 'leak', value: `sk-ant-oat01-${'x'.repeat(40)}` },
    null,
  ]), [
    { key: 'name', label: 'Name  ', kind: 'text', value: 'Acme Inc' },
    { key: 'on', label: 'on', kind: 'switch', value: 'on' },
    { key: 'off', label: 'off', kind: 'switch', value: 'off' },
  ], 'control and direction marks out, a bad or repeated key dropped, a key-shaped value never handed on');
  assert.equal(hostSettingsView('nope').length, 0);
  assert.match(hostValueProblem({ key: 'name', kind: 'text' }, 'x'.repeat(201)), /at most 200 characters/);
  assert.match(hostValueProblem({ key: 'name', kind: 'text' }, 'a\nb'), /one line/);
  for (const mark of ['\u202e', '\u200b', '\u2066']) assert.match(hostValueProblem({ key: 'name', kind: 'text' }, `Acme${mark}moc.evil`), /plain text/, 'no direction or zero-width marks: the dialog shows what apply gets');
  assert.equal(hostValueProblem({ key: 'name', kind: 'text' }, 'Acme Widgets'), null);
});

test('a program\'s settings hook that fails is answered 502 and logged, never thrown; a change it made is said made', async (t) => {
  let failing = null;
  const made = [];
  const hostSettings = {
    scope: 'org', label: 'Organization settings',
    list: async () => { if (failing === 'list') throw new Error('the list is down'); return [{ key: 'org-name', label: 'Name', value: made.at(-1) ?? 'Acme' }]; },
    check: async () => { if (failing === 'check') throw new Error('the check is down'); return null; },
    apply: async ({ value }) => { if (failing === 'apply') throw new Error('the store is down'); made.push(value); if (failing === 'list-after') failing = 'list'; },
  };
  const c = await consoleFor(t, { hostSettings });
  const page = { token: null, headers: { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1' } };
  failing = 'list';
  assert.deepEqual(await c.call('/api/cli/config/host?scope=org'), { status: 502, body: { error: 'Organization settings could not be read: try again' } });
  failing = 'check';
  assert.equal((await c.call('/api/cli/config/host', { method: 'POST', body: { scope: 'org', key: 'org-name', value: 'Acme Widgets' } })).status, 502);
  failing = 'apply';
  const asked = await c.call('/api/cli/config/host', { method: 'POST', body: { scope: 'org', key: 'org-name', value: 'Acme Widgets' } });
  assert.equal(asked.status, 202);
  const refused = await c.call(`/api/my/config-confirm/${asked.body.pending.id}/confirm`, { method: 'POST', body: {}, ...page });
  assert.deepEqual([refused.body.state, refused.body.status, refused.body.error], ['refused', 502, 'Organization settings could not make the change']);
  assert.deepEqual(made, []);
  // Made, though its list fails right after: confirmed, with no value to show.
  failing = 'list-after';
  const again = await c.call('/api/cli/config/host', { method: 'POST', body: { scope: 'org', key: 'org-name', value: 'Acme Co' } });
  assert.equal(again.status, 202);
  assert.equal((await c.call(`/api/my/config-confirm/${again.body.pending.id}/confirm`, { method: 'POST', body: {}, ...page })).body.state, 'confirmed');
  const read = await c.call(`/api/cli/config/pending/${again.body.pending.id}`);
  assert.deepEqual([read.body.pending.state, read.body.config.settings], ['confirmed', []]);
  assert.deepEqual(made, ['Acme Co']);
});
