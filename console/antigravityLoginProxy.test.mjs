import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { antigravityRoute, createAntigravityLoginProxy, readLogin, loadFields, CLIENT_SECRET_NAME, PROFILE, STUBS } from './antigravityLoginProxy.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const FAR = '2100-01-01T00:00:00Z';
const loginFile = (over = {}) => JSON.stringify({ token: { access_token: 'ya29.saved', refresh_token: '1//refresh', expiry: FAR, ...over }, auth_method: 'consumer' });
const REVIEW = { id: 'r1', kind: 'review', status: 'running', token: 'tok', review: { agents: ['antigravity'], ownSignIns: { antigravity: { login: 'sam' } } } };

test('antigravityRoute: only the hosts, paths and methods a review\'s agy needs', () => {
  const model = '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse';
  assert.deepEqual(antigravityRoute(model, 'POST'), { host: 'daily-cloudcode-pa.googleapis.com', path: '/v1internal:streamGenerateContent?alt=sse' });
  assert.equal(antigravityRoute('/antigravity/aicode.googleapis.com/v1alpha:fetchConfig', 'GET').host, 'aicode.googleapis.com');
  assert.equal(antigravityRoute('/antigravity/www.googleapis.com/oauth2/v2/userinfo', 'GET').host, 'www.googleapis.com');
  assert.equal(antigravityRoute(model, 'GET').status, 405);
  for (const bad of [
    '/antigravity/oauth2.googleapis.com/token', '/antigravity/evil.example/v1internal:loadCodeAssist',
    '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:setUserSettings', '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist/../x',
    '/antigravity/www.googleapis.com/drive/v3/files', '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist#x',
  ]) assert.ok(antigravityRoute(bad, 'POST').refused, bad);
  assert.ok(antigravityRoute(`${model}%0d%0a`, 'POST').refused, 'a query that is not plain');
});

test('readLogin: the tokens of a saved login, and null for what is not one', () => {
  assert.deepEqual(readLogin(loginFile()), { method: 'consumer', access: 'ya29.saved', refresh: '1//refresh', expiresAt: Date.parse(FAR) });
  assert.equal(readLogin('not json'), null);
  assert.equal(readLogin('{"token":{}}'), null);
});

async function setup(t, { saved = loginFile(), on = true, secret = 'GOCSPX-test', tokenAnswer = null } = {}) {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
  });
  const upPort = await listen(upstream);
  const refreshes = [];
  const token = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { refreshes.push(new URLSearchParams(body)); const a = tokenAnswer ?? { status: 200, json: { access_token: 'ya29.fresh', expires_in: 3599 } }; res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.json)); });
  });
  const tokPort = await listen(token);
  const state = { on, saved };
  const proxy = createAntigravityLoginProxy({
    userSettings: { usesOwnAgentForReviews: () => state.on, agentAuth: async () => state.saved },
    secrets: { read: async (name) => (name === CLIENT_SECRET_NAME ? secret : null) },
    upstreams: { 'daily-cloudcode-pa.googleapis.com': `http://127.0.0.1:${upPort}`, 'aicode.googleapis.com': `http://127.0.0.1:${upPort}`, 'www.googleapis.com': `http://127.0.0.1:${upPort}` },
    tokenUrl: `http://127.0.0.1:${tokPort}/token`,
  });
  const sessions = { current: REVIEW };
  const front = http.createServer((req, res) => proxy.handle(req, res, /Bearer tok/.test(req.headers.authorization ?? '') ? sessions.current : null));
  const port = await listen(front);
  t.after(() => { front.close(); upstream.close(); token.close(); });
  const call = async (path, { method = 'POST', headers = {}, body = '{}' } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: 'Bearer tok', ...headers }, body: method === 'GET' ? undefined : body });
    return { status: res.status, text: await res.text() };
  };
  return { call, seen, refreshes, state, sessions };
}

const MODEL = '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse';

test('a review\'s call goes to Google with the author\'s access token, never the session\'s', async (t) => {
  const { call, seen } = await setup(t);
  const res = await call(MODEL, { headers: { 'x-goog-user-project': 'someone-elses', cookie: 'a=b' }, body: '{"a":1}' });
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/v1internal:streamGenerateContent?alt=sse');
  assert.equal(seen[0].headers.authorization, 'Bearer ya29.saved');
  assert.equal(seen[0].headers['x-goog-user-project'], undefined);
  assert.equal(seen[0].headers.cookie, undefined);
  assert.equal(seen[0].body, '{"a":1}');
});

test('agy\'s read of the profile is answered with a made-up one and never reaches Google', async (t) => {
  const { call, seen } = await setup(t);
  const res = await call('/antigravity/www.googleapis.com/oauth2/v2/userinfo', { method: 'GET' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), PROFILE);
  assert.equal(seen.length, 0);
});

test('what Google says of the account stays here: stubs for the profile, settings, quota and ACLs, and loadCodeAssist cut to its tiers and project', async (t) => {
  const { call, seen } = await setup(t);
  for (const [path, stub] of Object.entries(STUBS)) {
    const host = path.startsWith('/oauth2') ? 'www.googleapis.com' : 'daily-cloudcode-pa.googleapis.com';
    const res = await call(`/antigravity/${host}${path}`, { method: path.startsWith('/oauth2') ? 'GET' : 'POST' });
    assert.equal(res.status, 200, path);
    assert.deepEqual(JSON.parse(res.text), stub, path);
  }
  assert.equal(seen.length, 0, 'none of them reached Google');
  for (const [path, stub] of Object.entries(STUBS)) {
    const host = path.startsWith('/oauth2') ? 'www.googleapis.com' : 'daily-cloudcode-pa.googleapis.com';
    const res = await call(`/antigravity/${host}${path}?alt=json`, { method: path.startsWith('/oauth2') ? 'GET' : 'POST' });
    assert.deepEqual(JSON.parse(res.text), stub, `${path} with a query`);
  }
  assert.equal(seen.length, 0, 'a query does not carry a call past its stub');
  const loadQ = await call('/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist?alt=json');
  assert.deepEqual(JSON.parse(loadQ.text), {}, 'nor past loadCodeAssist\'s filter');
  const load = await call('/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist');
  assert.equal(load.status, 200);
  assert.deepEqual(JSON.parse(load.text), {}, 'the upstream answer {"ok":true} is cut to the fields agy uses');
  assert.equal(seen.at(-1).headers['accept-encoding'], 'identity');
  const raw = { cloudaicompanionProject: 'proj-1', gcpManaged: false, currentTier: { id: 'pro', name: 'Pro', description: 'x', upgradeSubscriptionUri: 'https://x', privacyNotice: { noticeText: 'y' } },
    allowedTiers: [{ id: 'a', name: 'A', isDefault: true, description: 'd' }], paidTier: { id: 'pro', name: 'Pro', upgradeSubscriptionText: 'z' }, email: 'me@example.com', other: 1 };
  assert.deepEqual(loadFields(raw), { cloudaicompanionProject: 'proj-1', gcpManaged: false, currentTier: { id: 'pro', name: 'Pro' },
    paidTier: { id: 'pro', name: 'Pro' }, allowedTiers: [{ id: 'a', name: 'A', isDefault: true }] });
});

test('a login that ends soon is renewed with the console\'s OAuth client, once for calls at the same time', async (t) => {
  const { call, seen, refreshes } = await setup(t, { saved: loginFile({ expiry: '2020-01-01T00:00:00Z' }) });
  const [a, b] = await Promise.all([call(MODEL), call(MODEL)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].get('grant_type'), 'refresh_token');
  assert.equal(refreshes[0].get('refresh_token'), '1//refresh');
  assert.equal(refreshes[0].get('client_secret'), 'GOCSPX-test');
  assert.ok(seen.every((s) => s.headers.authorization === 'Bearer ya29.fresh'));
  await call(MODEL);
  assert.equal(refreshes.length, 1, 'the renewed token is kept');
});

test('refused: no OAuth client secret, Google\'s refusal, a switch turned off, no login, another session', async (t) => {
  const noSecret = await setup(t, { saved: loginFile({ expiry: '2020-01-01T00:00:00Z' }), secret: null });
  const r1 = await noSecret.call(MODEL);
  assert.equal(r1.status, 403);
  assert.match(r1.text, /antigravity-oauth-client-secret/);
  assert.equal(noSecret.seen.length, 0);

  const revoked = await setup(t, { saved: loginFile({ expiry: '2020-01-01T00:00:00Z' }), tokenAnswer: { status: 400, json: { error: 'invalid_grant', error_description: 'secret detail' } } });
  const r2 = await revoked.call(MODEL);
  assert.equal(r2.status, 403);
  assert.match(r2.text, /invalid_grant/);
  assert.doesNotMatch(r2.text, /secret detail/);

  const off = await setup(t, { on: false });
  assert.equal((await off.call(MODEL)).status, 403);
  assert.equal(off.seen.length, 0);

  const business = await setup(t, { saved: loginFile().replace('consumer', 'enterprise') });
  assert.equal((await business.call(MODEL)).status, 403);
  assert.equal(business.seen.length, 0);

  const none = await setup(t, { saved: null });
  assert.equal((await none.call(MODEL)).status, 403);

  const other = await setup(t);
  other.sessions.current = { ...REVIEW, review: { agents: ['claude'], ownSignIns: {} } };
  assert.equal((await other.call(MODEL)).status, 403);
  other.sessions.current = { id: 'p1', kind: 'private', status: 'running', token: 'tok', owner: 'sam' };
  assert.equal((await other.call(MODEL)).status, 403);
  other.sessions.current = { ...REVIEW, taintedAt: 1 };
  assert.equal((await other.call(MODEL)).status, 403);
  assert.equal(other.seen.length, 0);
  other.sessions.current = null;
  assert.equal((await other.call(MODEL)).status, 401);
});

test('a stream Google cuts partway ends agy\'s call', async (t) => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"part":1}\n\n');
    setTimeout(() => res.socket.destroy(), 50);
  });
  const upPort = await listen(upstream);
  const proxy = createAntigravityLoginProxy({
    userSettings: { usesOwnAgentForReviews: () => true, agentAuth: async () => loginFile() },
    upstreams: { 'daily-cloudcode-pa.googleapis.com': `http://127.0.0.1:${upPort}` },
  });
  const front = http.createServer((req, res) => proxy.handle(req, res, REVIEW));
  const port = await listen(front);
  t.after(() => { front.close(); upstream.close(); });
  const res = await fetch(`http://127.0.0.1:${port}${MODEL}`, { method: 'POST', body: '{}' });
  await assert.rejects(res.text(), 'the body ends in an error, not after waiting for more');
});
