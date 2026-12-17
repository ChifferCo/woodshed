import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createAppShares } from './appShares.mjs';
import { createCliSignIn } from './cliSignIn.mjs';
import { carriesCliToken, cliMayCall } from './cliSessions.mjs';
import { createHandler } from './server.mjs';
import { createViewPrefs } from './viewPrefs.mjs';
import { createTodos } from './todos/store.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// A console where mia-dev and octocat each have a private session and a shared one runs, with a command line token
// made for each of them, and cookies for the page.
// With `shares`, sessions' apps are served on an app domain and their owners can share them (appShares.mjs); mia-dev
// also has a private session that has seen production data.
async function consoleFor(t, { people = null, writers = null, claudeToken = true, shares = false, prefs = false, todos = null } = {}) {
  let clock = Date.parse('2026-11-20T10:00:00Z');
  const store = { state: {}, save() {} };
  const asked = [];
  // GitHub's answer on write access to the repo, as auth.mjs asks it.
  const canWrite = async (login) => { asked.push(login); return !writers || writers.has(login); };
  const cli = createCliSignIn({ store, now: () => clock, allowed: (login) => !people || people.has(login), canWrite });
  const sessions = [
    { id: 'aaaa0001', owner: 'mia-dev', title: 'Mia\'s', status: 'running', token: 'statusd-secret', terminalToken: 'ttyd-secret' },
    { id: 'bbbb0002', owner: 'octocat', title: 'Octocat\'s', status: 'stopped', token: 'statusd-secret-2', options: { agent: 'codex' } },
    { id: 'cccc0003', owner: null, title: 'Shared', status: 'running', startedBy: 'octocat', assignee: 'octocat', token: 'statusd-secret-3' },
    ...(shares ? [{ id: 'eeee0005', owner: 'mia-dev', title: 'Tainted', status: 'running', taintedAt: '2026-11-20T09:00:00.000Z', token: 'statusd-secret-5' }] : []),
  ];
  const calls = [];
  const fleet = {
    sessions: () => sessions,
    find: (id) => sessions.find((s) => s.id === id) ?? null,
    startPrivate: async (args) => { calls.push(['start', args]); return { id: 'dddd0004', owner: args.owner, status: 'queued', token: 'new-secret' }; },
    resumePrivate: async (args) => { calls.push(['resume', args]); return { ...sessions.find((s) => s.id === args.id), status: 'queued' }; },
    removePrivateSession: async (args) => { calls.push(['remove', args]); },
    handOffPrivate: async (args) => { calls.push(['handoff', args]); return { id: 'ffff0006', owner: args.owner, status: 'queued', token: 'handed-secret', options: { agent: args.agent } }; },
    stop: async (session, reason, { by }) => { calls.push(['stop', { id: session.id, by }]); },
    // As the fleet's: a shared session's pause and stop are its assignee's alone.
    limitsOf: (session) => ({ idleMs: (session.limits?.idleHours ?? 2) * 3_600_000, lifetimeMs: 12 * 3_600_000 }),
    pauseOf: (session) => (session.status === 'running' ? { at: '2026-11-20T10:10:00.000Z', why: 'idle' } : null),
    extend: (session, by) => {
      if (!session.owner && session.assignee !== by) throw Object.assign(new Error(`only ${session.assignee}, who has this session, can change when it pauses or stops`), { shown: true, forbidden: true });
      calls.push(['extend', { id: session.id, by }]);
    },
    setLimits: (session, values, by) => {
      calls.push(['limits', { id: session.id, by, values }]);
      session.limits = values;
    },
  };
  const userSettings = { view: () => ({ claudeToken: { set: claudeToken } }), refresh: async () => {}, limitsFor: () => ({ idleMs: 2 * 3_600_000, lifetimeMs: 12 * 3_600_000 }) };
  const auth = {
    enabled: () => true, available: () => true, sessionFor: async (cookie) => (cookie ? { login: /woodshed_session=([\w-]+)/.exec(cookie)[1] } : null),
    canWrite,
  };
  const config = { host: '127.0.0.1', publicUrl: 'http://pending', extraHosts: [], repo: 'acme/app', label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 }, ...(shares && { appDomain: 'apps.example' }) };
  const appShares = shares ? createAppShares({ store, now: () => clock }) : null;
  const viewPrefs = prefs ? createViewPrefs(store) : null;
  const handle = createHandler({ config, fleet, auth, cli, userSettings, ...(appShares && { appShares }), ...(viewPrefs && { viewPrefs }), ...(todos && { todos }) });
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
  async function call(pathname, { method = 'GET', token = tokens['mia-dev'], headers = {}, body } = {}) {
    const res = await fetch(`${origin}${pathname}`, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  return { origin, call, calls, cli, tokens, asked, appShares, viewPrefs, handle, tick: (ms) => { clock += ms; } };
}

test('the command line allows only the session, config and review routes', () => {
  for (const [method, path] of [
    ['GET', '/api/sessions'], ['GET', '/api/my/projects'], ['POST', '/api/my/sessions'],
    ['POST', '/api/my/sessions/0a1b2c3d/resume'], ['POST', '/api/my/sessions/0a1b2c3d/remove'], ['POST', '/api/my/sessions/0a1b2c3d/handoff'], ['POST', '/api/sessions/0a1b2c3d/stop'],
    ['POST', '/api/sessions/0a1b2c3d/extend'], ['POST', '/api/sessions/0a1b2c3d/limits'], ['GET', '/api/review-readiness'],
    ['POST', '/api/sessions/0a1b2c3d/app/start'], ['POST', '/api/sessions/0a1b2c3d/app/stop'],
    // woodshed session app share's: the page's Share the app.
    ['GET', '/api/sessions/0a1b2c3d/app-share'], ['POST', '/api/sessions/0a1b2c3d/app-share/members'],
    ['POST', '/api/sessions/0a1b2c3d/app-share/links'], ['POST', '/api/sessions/0a1b2c3d/app-share/links/1a2b3c4d/revoke'],
    // woodshed review start's: the console's review of one of their own pull requests, now.
    ['POST', '/api/my/pulls/7/review'], ['POST', '/api/my/pulls/123456789/review'],
    // woodshed config's: the choices on My settings, never a secret.
    ['GET', '/api/cli/config'], ['POST', '/api/my/terminal'], ['POST', '/api/my/reviews'], ['POST', '/api/my/codex-auth/reviews'],
    ['POST', '/api/my/claude-token/shared'], ['POST', '/api/my/projects/default'], ['POST', '/api/my/github/identity'],
    // woodshed session agents and agent's: the agents beside a private session's own.
    ['GET', '/api/sessions/0a1b2c3d/agents'], ['POST', '/api/sessions/0a1b2c3d/agents'], ['POST', '/api/sessions/0a1b2c3d/agents/agent-2/stop'],
    // woodshed session send, wait and read's: the Chat tab of the session's own agent.
    ['POST', '/api/sessions/0a1b2c3d/send'], ['GET', '/api/sessions/0a1b2c3d/transcript'],
    // woodshed session rename's: the title's rename.
    ['POST', '/api/sessions/0a1b2c3d/rename'],
    // woodshed todo's: list, show, add, done and start.
    ['GET', '/api/my/todos'], ['GET', '/api/my/todos/0a1b2c3d'], ['POST', '/api/my/todos'], ['POST', '/api/my/todos/0a1b2c3d/done'], ['POST', '/api/my/todos/0a1b2c3d/start'],
    // woodshed sign-in's: an own sign-in saved, as the page's Save does; never removed or read back.
    ['POST', '/api/my/codex-auth'], ['POST', '/api/my/claude-token'], ['POST', '/api/my/agent-auth/grok'], ['POST', '/api/my/agent-auth/opencode'], ['POST', '/api/my/agent-auth/antigravity'],
  ]) assert.equal(cliMayCall(method, path), true, `${method} ${path}`);
  for (const [method, path] of [
    ['POST', '/api/sessions'], ['GET', '/api/my'], ['POST', '/api/my/claude-token/remove'], ['POST', '/api/my/remove'], ['POST', '/api/my/tunnel-token'],
    ['GET', '/api/secrets'], ['POST', '/api/people/admin'], ['POST', '/api/sessions/0a1b2c3d/delete'], ['POST', '/api/sessions/0a1b2c3d/send/x'],
    ['POST', '/api/sessions/0a1b2c3d/resume'], ['POST', '/api/sessions/0a1b2c3d/transcript'], ['POST', '/api/sessions/0a1b2c3d/answer'], ['POST', '/api/sessions/0a1b2c3d/interrupt'], ['POST', '/api/sessions/0a1b2c3d/pin'], ['POST', '/api/sessions/0a1b2c3d/assign'], ['DELETE', '/api/sessions'], ['GET', '/api/sessions/'],
    ['POST', '/api/my/sessions/0a1b2c3d/resume/x'], ['GET', '/term/0a1b2c3d/'], ['POST', '/api/my/cli-tokens/0123456789abcdef/revoke'],
    ['POST', '/api/review-readiness'], ['GET', '/api/setup/github/reviewer'],
    ['POST', '/api/my/pulls'], ['GET', '/api/my/pulls/7/review'], ['POST', '/api/my/pulls/0/review'], ['POST', '/api/my/pulls/07/review'],
    ['POST', '/api/my/pulls/1234567890/review'], ['POST', '/api/my/pulls/7/review/x'],
    // Set up app types its own prompt into the session's agent: the page's alone.
    ['POST', '/api/sessions/0a1b2c3d/app/setup'], ['POST', '/api/sessions/0a1b2c3d/app/start/x'],
    ['POST', '/api/sessions/0a1b2c3d/app-share'], ['GET', '/api/sessions/0a1b2c3d/app-share/members'], ['GET', '/api/sessions/0a1b2c3d/app-share/links'],
    ['POST', '/api/sessions/0a1b2c3d/app-share/links/1a2b3c4d'], ['POST', '/api/sessions/0a1b2c3d/app-share/links/x/revoke'],
    // The secrets beside them on My settings, and the rest of the page.
    ['POST', '/api/my/claude-token/remove'], ['GET', '/api/my/codex-auth'], ['POST', '/api/my/codex-auth/remove'], ['POST', '/api/my/codex-auth/x'],
    ['POST', '/api/my/agent-auth/grok/remove'], ['GET', '/api/my/agent-auth/grok'], ['POST', '/api/my/files/tmux-conf'],
    ['GET', '/api/my/files/tmux-conf'], ['POST', '/api/my/repos/app/env/api'], ['GET', '/api/my/repos/app/env/api'], ['POST', '/api/my/github/disconnect'],
    ['POST', '/api/my/limits'], ['POST', '/api/my/home/forget'], ['GET', '/api/my/reviews'], ['POST', '/api/cli/config'], ['GET', '/api/my/terminal/x'],
    // An agent's Chat is the page's: what is typed into an agent never comes from the command line's token.
    ['POST', '/api/sessions/0a1b2c3d/agents/agent-2/send'], ['POST', '/api/sessions/0a1b2c3d/agents/agent-2/answer'],
    ['POST', '/api/sessions/0a1b2c3d/agents/agent-2/interrupt'], ['GET', '/api/sessions/0a1b2c3d/agents/agent-2/transcript'],
    ['POST', '/api/sessions/0a1b2c3d/agents/agent-1/stop'], ['GET', '/api/sessions/0a1b2c3d/agents/agent-2/stop'],
    // A todo's removal, hand-over and edits stay on the page.
    ['POST', '/api/my/todos/0a1b2c3d/remove'], ['POST', '/api/my/todos/0a1b2c3d/hand-over'], ['POST', '/api/my/todos/0a1b2c3d'],
    ['POST', '/api/my/todos/0a1b2c3d/take'], ['POST', '/api/my/todos/0a1b2c3d/links'], ['GET', '/api/my/todos/0a1b2c3d/done'], ['GET', '/api/my/todos/xyz'],
  ]) assert.equal(cliMayCall(method, path), false, `${method} ${path}`);
  assert.equal(carriesCliToken({ authorization: `Bearer wsc_${'0'.repeat(64)}` }), true);
  assert.equal(carriesCliToken({ authorization: 'Bearer wt_abc' }), false, 'the tunnel\'s token is not the command line\'s');
  assert.equal(carriesCliToken({}), false);
});

test('a command line token lists, starts, stops, resumes and removes as exactly its person', async (t) => {
  const c = await consoleFor(t);
  const listed = await c.call('/api/sessions');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.login, 'mia-dev');
  assert.deepEqual(listed.body.sessions.map((s) => s.id).sort(), ['aaaa0001', 'cccc0003'], 'her own and the shared one, never octocat\'s private one');
  assert.ok(!JSON.stringify(listed.body).includes('secret'), 'no session token in the list');

  const projects = await c.call('/api/my/projects');
  assert.deepEqual(projects, { status: 200, body: { projects: [{ name: 'app', repo: 'acme/app' }], defaultProject: 'app', saved: false } });

  const started = await c.call('/api/my/sessions', { method: 'POST', body: { prompt: 'fix the login bug', owner: 'octocat', model: 'opus' } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal(started.body.token, undefined);
  const [, args] = c.calls.find(([kind]) => kind === 'start');
  assert.equal(args.owner, 'mia-dev', 'the token says whose it is, not the body');
  assert.equal(args.prompt, 'fix the login bug');

  assert.equal((await c.call('/api/sessions/aaaa0001/stop', { method: 'POST', body: {} })).status, 200);
  assert.deepEqual(c.calls.at(-1), ['stop', { id: 'aaaa0001', by: 'mia-dev' }]);
  assert.equal((await c.call('/api/sessions/bbbb0002/stop', { method: 'POST', body: {} })).status, 404, 'another person\'s private session is not there');
  assert.equal((await c.call('/api/my/sessions/aaaa0001/resume', { method: 'POST', body: {} })).status, 201);
  assert.deepEqual(c.calls.at(-1)[1].owner, 'mia-dev');
  assert.equal((await c.call('/api/my/sessions/bbbb0002/remove', { method: 'POST', body: {} })).status, 200);
  assert.deepEqual(c.calls.at(-1), ['remove', { owner: 'mia-dev', id: 'bbbb0002', onlyPaused: false }], 'the fleet is asked for hers alone, which it refuses for another\'s');

  const handed = await c.call('/api/my/sessions/aaaa0001/handoff', { method: 'POST', body: { agent: 'claude', model: 'opus', note: 'tests left', conversation: false, owner: 'octocat' } });
  assert.equal(handed.status, 201, JSON.stringify(handed.body));
  assert.equal(handed.body.token, undefined);
  assert.deepEqual(c.calls.at(-1), ['handoff', { owner: 'mia-dev', id: 'aaaa0001', agent: 'claude', model: 'opus', effort: undefined, permissionMode: undefined, note: 'tests left', conversation: false }]);
  assert.equal((await c.call('/api/my/sessions/bbbb0002/handoff', { method: 'POST', body: { agent: 'claude' } })).status, 409, 'another person\'s is not there to hand off');
  assert.equal((await c.call('/api/my/sessions/aaaa0001/handoff', { method: 'POST', body: { agent: 'claude', conversation: 'yes' } })).status, 400);
});

test('a command line token shares its person\'s own private session\'s app as the page does, and nothing else\'s', async (t) => {
  const c = await consoleFor(t, { shares: true });
  const read = await c.call('/api/sessions/aaaa0001/app-share');
  assert.deepEqual(read, { status: 200, body: { members: false, links: [], appUrl: 'https://aaaa0001.apps.example/' } });
  const on = await c.call('/api/sessions/aaaa0001/app-share/members', { method: 'POST', body: { on: true } });
  assert.deepEqual([on.status, on.body.members], [200, true]);
  const made = await c.call('/api/sessions/aaaa0001/app-share/links', { method: 'POST', body: { hours: 1, path: '/landing-a' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.url, /^https:\/\/aaaa0001\.apps\.example\/__woodshed\/share\?t=[0-9a-f]{8}\.[0-9a-f]{64}&next=%2Flanding-a$/);
  assert.deepEqual(made.body.links.map((l) => [l.id, l.by]), [[made.body.created, 'mia-dev']], 'who made it, and never its token');
  assert.ok(!JSON.stringify((await c.call('/api/sessions/aaaa0001/app-share')).body).includes('t='));
  for (const path of ['https://evil.example/', '//evil.example', '/\\evil.example', 'landing', '/__woodshed/code/', '/a\nb']) {
    assert.equal((await c.call('/api/sessions/aaaa0001/app-share/links', { method: 'POST', body: { hours: 1, path } })).status, 400, `path ${JSON.stringify(path)}`);
  }
  const revoked = await c.call(`/api/sessions/aaaa0001/app-share/links/${made.body.created}/revoke`, { method: 'POST', body: {} });
  assert.deepEqual([revoked.status, revoked.body.links], [200, []]);

  // Octocat's token on mia-dev's session: as one that does not exist, as the page answers octocat's cookie.
  const mias = c.tokens['mia-dev'];
  for (const [method, path, body] of [['GET', '/api/sessions/aaaa0001/app-share'], ['POST', '/api/sessions/aaaa0001/app-share/members', { on: true }], ['POST', '/api/sessions/aaaa0001/app-share/links', { hours: 24 }]]) {
    const theirs = await c.call(path, { method, body, token: c.tokens.octocat });
    assert.deepEqual([theirs.status, theirs.body], [404, { error: 'no such session' }], `${method} ${path} with another person's token`);
  }
  // Hers, on octocat's private session and on a shared one.
  assert.equal((await c.call('/api/sessions/bbbb0002/app-share', { token: mias })).status, 404);
  const shared = await c.call('/api/sessions/cccc0003/app-share/links', { method: 'POST', body: { hours: 24 } });
  assert.equal(shared.status, 409, 'a shared session\'s app has no share of its own');
  assert.equal((await c.call('/api/sessions/cccc0003/app-share/links', { method: 'POST', body: { hours: 24 }, token: c.tokens.octocat })).status, 409, 'not even for whoever has it');
  // One that has seen production data: never shared, though it can be read and turned off.
  assert.equal((await c.call('/api/sessions/eeee0005/app-share/links', { method: 'POST', body: { hours: 24 } })).status, 409);
  assert.equal((await c.call('/api/sessions/eeee0005/app-share/members', { method: 'POST', body: { on: true } })).status, 409);
  assert.equal((await c.call('/api/sessions/eeee0005/app-share/members', { method: 'POST', body: { on: false } })).status, 200);
  assert.deepEqual(c.appShares.view('eeee0005'), { members: false, links: [] });
  assert.deepEqual(c.appShares.view('cccc0003'), { members: false, links: [] });

  // A page carrying the token is refused before any of it.
  const page = await c.call('/api/sessions/aaaa0001/app-share/members', { method: 'POST', body: { on: true }, headers: { origin: c.origin } });
  assert.equal(page.status, 403);
});

test('a command line token extends a session and sets its own limits, where the page would let its person', async (t) => {
  const c = await consoleFor(t);
  const listed = await c.call('/api/sessions');
  const mine = listed.body.sessions.find((s) => s.id === 'aaaa0001');
  assert.deepEqual([mine.pause, mine.runsOn], [{ at: '2026-11-20T10:10:00.000Z', why: 'idle' }, { idleHours: 2, lifetimeHours: 12 }], 'the list says when each pauses');

  const extended = await c.call('/api/sessions/aaaa0001/extend', { method: 'POST', body: {} });
  assert.equal(extended.status, 200);
  assert.deepEqual(extended.body.pause, { at: '2026-11-20T10:10:00.000Z', why: 'idle' });
  assert.deepEqual(c.calls.at(-1), ['extend', { id: 'aaaa0001', by: 'mia-dev' }]);
  const limited = await c.call('/api/sessions/aaaa0001/limits', { method: 'POST', body: { idleHours: 4, lifetimeHours: null } });
  assert.equal(limited.status, 200);
  assert.deepEqual(limited.body.runsOn, { idleHours: 4, lifetimeHours: 12 });
  assert.deepEqual(c.calls.at(-1), ['limits', { id: 'aaaa0001', by: 'mia-dev', values: { idleHours: 4, lifetimeHours: null } }]);

  const shared = await c.call('/api/sessions/cccc0003/extend', { method: 'POST', body: {} });
  assert.equal(shared.status, 403, 'octocat has the shared session, so its time is his to give');
  assert.match(shared.body.error, /only octocat/);
  assert.equal((await c.call('/api/sessions/cccc0003/extend', { method: 'POST', body: {}, token: c.tokens.octocat })).status, 200);
  assert.equal((await c.call('/api/sessions/bbbb0002/limits', { method: 'POST', body: { idleHours: 4 } })).status, 404, 'another person\'s private session is not there');
});

test('a command line token reaches nothing else, and no page can use one', async (t) => {
  const c = await consoleFor(t);
  for (const [path, method] of [
    ['/api/my', 'GET'], ['/api/my/claude-token/remove', 'POST'], ['/api/my/remove', 'POST'], ['/api/my/tunnel-token', 'POST'], ['/api/secrets', 'GET'],
    ['/api/people', 'GET'], ['/api/sessions', 'POST'], ['/api/sessions/aaaa0001/answer', 'POST'], ['/api/sessions/aaaa0001/agents/agent-2/transcript', 'GET'],
    ['/settings', 'GET'], ['/term/aaaa0001/', 'GET'], ['/api/my/cli-tokens/0123456789abcdef/revoke', 'POST'], ['/api/my/codex-auth/remove', 'POST'],
    ['/api/my/files/tmux-conf', 'GET'], ['/api/my/github/disconnect', 'POST'],
  ]) {
    const out = await c.call(path, { method, body: method === 'POST' ? { value: 'x' } : undefined });
    assert.equal(out.status, 403, `${method} ${path}`);
    assert.match(out.body.error, /does not reach this/);
  }
  assert.equal(c.calls.length, 0, 'nothing was started, stopped or changed');

  const fromPage = await c.call('/api/sessions', { headers: { origin: c.origin } });
  assert.equal(fromPage.status, 403, 'a page\'s call with a token, even from the console\'s own origin');

  const forged = await c.call('/api/sessions', { token: `wsc_${'0'.repeat(64)}` });
  assert.equal(forged.status, 401);
  c.cli.revoke('mia-dev', c.cli.list('mia-dev')[0].id);
  assert.equal((await c.call('/api/sessions')).status, 401, 'revoked on My settings');
  assert.equal((await c.call('/api/sessions', { token: c.tokens.octocat })).status, 200, 'another person\'s token is not touched');
  c.tick(91 * 24 * 3_600_000);
  assert.equal((await c.call('/api/sessions', { token: c.tokens.octocat })).status, 401, 'expired');
});

test('a token whose person left People stops at once', async (t) => {
  const people = new Set(['mia-dev', 'octocat']);
  const c = await consoleFor(t, { people });
  assert.equal((await c.call('/api/sessions')).status, 200);
  people.delete('mia-dev');
  assert.equal((await c.call('/api/my/sessions', { method: 'POST', body: { prompt: 'go' } })).status, 401);
  assert.equal(c.calls.length, 0);
});

test('the page\'s cookie path is as it was: its writes still need x-woodshed and the console\'s origin', async (t) => {
  const c = await consoleFor(t);
  const cookie = 'woodshed_session=mia-dev';
  const bare = await c.call('/api/my/sessions', { method: 'POST', token: null, headers: { cookie }, body: { prompt: 'go' } });
  assert.equal(bare.status, 403);
  assert.equal(bare.body.error, 'missing x-woodshed header');
  const otherSite = await c.call('/api/my/sessions', { method: 'POST', token: null, headers: { cookie, 'x-woodshed': '1', origin: 'https://evil.example' }, body: { prompt: 'go' } });
  assert.equal(otherSite.status, 403);
  const page = await c.call('/api/my/sessions', { method: 'POST', token: null, headers: { cookie, 'x-woodshed': '1', origin: c.origin }, body: { prompt: 'go' } });
  assert.equal(page.status, 201);
  assert.equal((await c.call('/api/my', { token: null, headers: { cookie } })).status, 200, 'the page reads what a token may not');
  assert.equal((await c.call('/api/sessions', { token: null })).status, 401, 'no cookie and no token');
});

test('a token whose person lost write access on GitHub stops, though they are still on People, and all their sign-ins end', async (t) => {
  const writers = new Set(['octocat']);
  const c = await consoleFor(t, { people: new Set(['mia-dev', 'octocat']), writers });
  const refused = await c.call('/api/my/sessions', { method: 'POST', body: { prompt: 'go' } });
  assert.equal(refused.status, 401);
  assert.match(refused.body.error, /no longer have write access/);
  assert.equal(c.calls.length, 0, 'nothing started');
  assert.deepEqual(c.cli.list('mia-dev'), [], 'her command line sign-ins ended, as a browser\'s session does');
  assert.equal((await c.call('/api/sessions')).status, 401);

  assert.equal((await c.call('/api/sessions', { token: c.tokens.octocat })).status, 200);
  assert.equal((await c.call('/api/sessions', { token: c.tokens.octocat })).status, 200);
  assert.equal(c.asked.filter((l) => l === 'octocat').length, 1, 'asked once, then trusted for the hour');
});

test('resume answers someone else\'s private session as it does one that does not exist, whatever it runs', async (t) => {
  const c = await consoleFor(t, { claudeToken: false });
  const theirs = await c.call('/api/my/sessions/bbbb0002/resume', { method: 'POST', body: {} });
  const none = await c.call('/api/my/sessions/99990009/resume', { method: 'POST', body: {} });
  assert.deepEqual(theirs, none, 'octocat\'s Codex session cannot be told from no session');
  assert.deepEqual(none, { status: 409, body: { error: 'no session you can open with that id' } });
  assert.equal(c.calls.length, 0, 'the fleet is never asked');
  assert.match((await c.call('/api/my/sessions/aaaa0001/resume', { method: 'POST', body: {} })).body.error, /save your Claude token/, 'her own still says what it needs');
});

// A page of `login`'s, open on its live stream: the events it gets, and its answer to a layout event, as session.js sends it.
async function pageOf(c, login) {
  const controller = new AbortController();
  const res = await fetch(`${c.origin}/api/sessions/live`, { headers: { cookie: `woodshed_session=${login}` }, signal: controller.signal });
  assert.equal(res.status, 200);
  const events = [];
  const decoder = new TextDecoder();
  let buffer = '';
  (async () => {
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (\w+)/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event) events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // Closed by the test.
    }
  })();
  const ack = (body) => c.call('/api/layout/ack', { method: 'POST', token: null, headers: { cookie: `woodshed_session=${login}`, 'x-woodshed': '1', origin: c.origin }, body });
  return { events, ack, close: () => controller.abort() };
}

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check());
};

test('session show with a command line token opens a tile on its person\'s own open page alone, and says how many did', async (t) => {
  const c = await consoleFor(t, { prefs: true });
  const show = (body, opts = {}) => c.call('/api/cli/show', { method: 'POST', body, ...opts });

  const none = await show({ id: 'aaaa0001', tab: 'review' });
  assert.deepEqual([none.status, none.body], [200, { shown: 0, pages: 0 }], 'no page open');

  const mine = await pageOf(c, 'mia-dev');
  const theirs = await pageOf(c, 'octocat');
  t.after(() => { mine.close(); theirs.close(); });
  await until(() => mine.events.length && theirs.events.length);
  const waiting = show({ id: 'aaaa0001', where: 'below', tab: 'review' });
  await until(() => mine.events.some((e) => e.event === 'layout'));
  const layout = mine.events.find((e) => e.event === 'layout').data;
  assert.deepEqual({ ...layout, request: 'x' }, { request: 'x', caller: null, open: 'aaaa0001', where: 'below', tab: 'review' }, 'no caller: the page\'s focused tile');
  assert.equal((await theirs.ack({ request: layout.request, shown: true })).body.counted, false, 'another person\'s page answers for nothing');
  assert.equal((await mine.ack({ request: layout.request, shown: true })).body.counted, true);
  assert.deepEqual((await waiting).body, { shown: 1, pages: 1 });
  assert.ok(!theirs.events.some((e) => e.event === 'layout'), 'never another person\'s page');

  const notTheirs = await show({ id: 'aaaa0001' }, { token: c.tokens.octocat });
  assert.equal(notTheirs.status, 404, 'a session its person cannot open, by the check /s/<id> makes');

  c.viewPrefs.setArrangePage('mia-dev', false);
  const off = await show({ id: 'aaaa0001' });
  assert.deepEqual([off.status, off.body.off], [409, true]);
  assert.match(off.body.error, /turned off Let my sessions arrange my page/);
});

test('the show route takes a command line token alone: never a page\'s cookie, a session\'s token or a browser\'s call', async (t) => {
  const c = await consoleFor(t, { prefs: true });
  const body = { id: 'aaaa0001' };
  const cookie = 'woodshed_session=mia-dev';
  const page = await c.call('/api/cli/show', { method: 'POST', token: null, headers: { cookie, 'x-woodshed': '1', origin: c.origin }, body });
  assert.equal(page.status, 403, 'a page, with its cookie and the console\'s own origin');
  const cookieOnly = await c.call('/api/cli/show', { method: 'POST', token: null, headers: { cookie }, body });
  assert.equal(cookieOnly.status, 401, 'a cookie is no sign-in here');
  assert.equal((await c.call('/api/cli/show', { method: 'POST', token: 'statusd-secret', body })).status, 401, 'a session\'s own token');
  assert.equal((await c.call('/api/cli/show', { method: 'POST', token: `wst_${'0'.repeat(64)}`, body })).status, 401, 'a start token');
  assert.equal((await c.call('/api/cli/show', { method: 'POST', headers: { origin: c.origin }, body })).status, 403, 'a token from a page');
  assert.equal((await c.call('/api/cli/show', { method: 'GET' })).status, 403, 'a write alone');
  assert.equal((await c.call('/api/cli/show', { method: 'POST', body })).status, 200, 'its token');
});

test('Let my sessions arrange my page is a page write of the person\'s own, and the list carries it', async (t) => {
  const c = await consoleFor(t, { prefs: true });
  const headers = { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1', origin: c.origin };
  const off = await c.call('/api/my/arrange-page', { method: 'POST', token: null, headers, body: { on: false } });
  assert.deepEqual([off.status, off.body], [200, { arrangePage: false }]);
  assert.equal(c.viewPrefs.arrangePage('mia-dev'), false);
  assert.equal(c.viewPrefs.arrangePage('octocat'), true, 'nobody else\'s');
  assert.equal((await c.call('/api/my/arrange-page', { method: 'POST', body: { on: true } })).status, 403, 'not the command line\'s to change');
  const list = await c.call('/api/sessions', { token: null, headers: { cookie: 'woodshed_session=mia-dev' } });
  assert.equal(list.body.viewPrefs.arrangePage, false);
  assert.equal((await c.call('/api/my/arrange-page', { method: 'POST', token: null, headers, body: { on: 'yes' } })).status, 400);
});

test('woodshed todo: the token lists, shows, adds, ticks off and starts on its person\'s todos, and removes none', async (t) => {
  const todos = createTodos({ state: {}, save() {} });
  todos.add({ by: 'octocat', owner: 'octocat', title: 'Octocat\'s own' });
  const { call, viewPrefs } = await consoleFor(t, { todos, prefs: true });
  const off = await call('/api/my/todos');
  assert.deepEqual([off.status, off.body.off], [404, true], 'Todos are off until the person turns them on');
  viewPrefs.setTodos('mia-dev', true);
  const added = await call('/api/my/todos', { method: 'POST', body: { title: 'Check the export', links: ['https://github.com/acme/app/issues/3'], source: 'cli' } });
  assert.equal(added.status, 201);
  assert.equal(added.body.owner, 'mia-dev');
  assert.deepEqual(added.body.source, { kind: 'cli' });
  const listed = await call('/api/my/todos');
  assert.deepEqual(listed.body.todos.map((x) => x.title), ['Check the export'], 'only the token\'s person\'s');
  assert.equal((await call(`/api/my/todos/${added.body.id}`)).body.title, 'Check the export');
  const done = await call(`/api/my/todos/${added.body.id}/done`, { method: 'POST', body: { done: true } });
  assert.equal(done.status, 200);
  assert.ok(done.body.doneAt);
  const start = await call(`/api/my/todos/${added.body.id}/start`, { method: 'POST', body: { agent: 'claude' } });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  assert.equal(start.body.session.id, 'dddd0004');
  assert.deepEqual(todos.get(added.body.id, 'mia-dev').sessions, ['dddd0004'], 'the session is linked to the todo');
  assert.equal((await call(`/api/my/todos/${added.body.id}/remove`, { method: 'POST', body: {} })).status, 403);
  const octocats = todos.list('octocat')[0].id;
  assert.equal((await call(`/api/my/todos/${octocats}`)).status, 404, 'another person\'s todo answers as none');
  assert.equal(todos.list('mia-dev').length, 1);
});
