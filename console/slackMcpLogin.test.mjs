import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlackMcpLogin, SLACK_MCP } from './slackMcpLogin.mjs';
import { createUserSettings } from './userSettings.mjs';

function setup({ token = { ok: true, access_token: 'xoxp-ACCESS', refresh_token: 'xoxe-REFRESH', expires_in: 43200, team: { name: 'Acme' } }, authTest = { ok: true, user: 'joel' }, renewal = null } = {}) {
  const vault = new Map();
  const secrets = { configured: () => true, read: async (k) => vault.get(k) ?? null, save: async (k, v) => { vault.set(k, v); }, remove: async (k) => { vault.delete(k); } };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets });
  const calls = [];
  let clock = Date.parse('2026-12-10T12:00:00Z');
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: init.body, auth: init.headers?.authorization });
    const u = String(url);
    if (u.includes('auth.test')) return { json: async () => authTest };
    if (u.includes('auth.revoke')) return { json: async () => ({ ok: true }) };
    return { json: async () => (String(init.body).includes('refresh_token') && renewal ? renewal : token) };
  };
  const login = createSlackMcpLogin({ userSettings, fetchImpl, now: () => clock });
  return { login, userSettings, vault, calls, advance: (ms) => { clock += ms; } };
}

const landed = (state, extra = 'code=thecode') => `${SLACK_MCP.redirectUri}?${extra}&state=${state}`;
const stateOf = (url) => new URL(url).searchParams.get('state');

test('begin sends the person to Slack\'s Allow page with PKCE and the plugin\'s own client', async () => {
  const { login } = setup();
  const url = new URL((await login.begin('joel')).url);
  assert.equal(`${url.origin}${url.pathname}`, SLACK_MCP.authorizeUrl);
  assert.equal(url.searchParams.get('client_id'), SLACK_MCP.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), SLACK_MCP.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('complete keeps the sign-in in the console\'s store alone, and says who it is', async () => {
  const { login, userSettings, vault } = setup();
  const url = (await login.begin('joel')).url;
  const who = await login.complete('joel', landed(stateOf(url)));
  assert.deepEqual(who, { name: 'joel', team: 'Acme' });
  assert.deepEqual(userSettings.slackPost('joel').connected.name, 'joel');
  assert.deepEqual([...vault.keys()], ['users/joel/slack-mcp']);
  assert.equal(JSON.parse(await userSettings.slackMcp('joel')).accessToken, 'xoxp-ACCESS');
  assert.doesNotMatch(JSON.stringify(userSettings.view('joel')), /xox/);
});

test('a wrong, reused, expired or someone else\'s state, and Slack\'s refusal, connect nothing', async () => {
  const { login, userSettings, advance } = setup();
  const url = (await login.begin('joel')).url;
  await assert.rejects(login.complete('joel', landed('nope')), /ended or is not yours/);
  await assert.rejects(login.complete('mia', landed(stateOf(url))), /ended or is not yours/);
  await assert.rejects(login.complete('joel', `${SLACK_MCP.redirectUri}?error=access_denied&state=${stateOf(url)}`), /not allowed/);
  await assert.rejects(login.complete('joel', landed(stateOf(url))), /ended or is not yours/, 'a state is one use, even after a refusal');
  const again = (await login.begin('joel')).url;
  advance(11 * 60_000);
  await assert.rejects(login.complete('joel', landed(stateOf(again))), /ended or is not yours/);
  assert.equal(userSettings.slackPost('joel').connected, null);
  const refused = setup({ token: { ok: false, error: 'invalid_code' } });
  await assert.rejects(refused.login.complete('joel', landed(stateOf((await refused.login.begin('joel')).url))), /did not accept/);
  assert.equal(refused.userSettings.slackPost('joel').connected, null);
});

test('accessToken gives the saved token, renews it from the refresh token when it runs out, and keeps the rotated one', async () => {
  const { login, userSettings, calls, advance } = setup({ renewal: { ok: true, access_token: 'xoxp-NEW', refresh_token: 'xoxe-NEW', expires_in: 43200 } });
  await login.complete('joel', landed(stateOf((await login.begin('joel')).url)));
  assert.equal(await login.accessToken('joel'), 'xoxp-ACCESS');
  advance(13 * 3600_000);
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW');
  assert.equal(JSON.parse(await userSettings.slackMcp('joel')).refreshToken, 'xoxe-NEW');
  assert.equal(calls.filter((c) => String(c.body).includes('grant_type=refresh_token')).length, 1);
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW', 'no second renewal');
});

test('a renewal Slack refuses, or an access token with no refresh token, marks the sign-in ended', async () => {
  const refused = setup({ renewal: { ok: false, error: 'invalid_refresh_token' } });
  await refused.login.complete('joel', landed(stateOf((await refused.login.begin('joel')).url)));
  refused.advance(13 * 3600_000);
  await assert.rejects(refused.login.accessToken('joel'), /has ended/);
  assert.equal(refused.userSettings.slackPost('joel').expired, true);
  const bare = setup({ token: { ok: true, access_token: 'xoxp-A', expires_in: 60 } });
  await bare.login.complete('joel', landed(stateOf((await bare.login.begin('joel')).url)));
  bare.advance(120_000);
  await assert.rejects(bare.login.accessToken('joel'), /has ended/);
  assert.equal((await bare.login.check('joel')).expired, true);
  await assert.rejects(setup().login.accessToken('nobody'), /no Slack sign-in saved/);
});

test('disconnect revokes both tokens at Slack, removes the sign-in from the store and turns posting off', async () => {
  const { login, userSettings, vault, calls } = setup();
  await login.complete('joel', landed(stateOf((await login.begin('joel')).url)));
  userSettings.setSlackPost('joel', { on: true, places: {} });
  const done = await login.disconnect('joel');
  assert.deepEqual(done, { revoked: true });
  assert.deepEqual(calls.filter((c) => c.url.includes('auth.revoke')).map((c) => c.auth), ['Bearer xoxp-ACCESS', 'Bearer xoxe-REFRESH']);
  assert.equal(vault.size, 0);
  assert.deepEqual([userSettings.slackPost('joel').connected, userSettings.slackPost('joel').on], [null, false]);
});

test('a console that anyone with an app share reaches refuses the pasted address and never calls Slack or keeps a sign-in', async () => {
  const calls = [];
  const vault = new Map();
  const secrets = { configured: () => true, read: async (k) => vault.get(k) ?? null, save: async (k, v) => { vault.set(k, v); }, remove: async () => {} };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets });
  const login = createSlackMcpLogin({ userSettings, fetchImpl: async (url) => { calls.push(String(url)); return { json: async () => ({}) }; }, signInRefused: 'shared with no sign-in' });
  await assert.rejects(login.complete('joel', landed(stateOf((await login.begin('joel')).url))), /shared with no sign-in/);
  assert.deepEqual(calls, []);
  assert.equal(vault.size, 0);
});

test('a refusal seen stays until a renewal or a new connection works, and an old on flag is not carried into a first connection', async () => {
  const { login, userSettings, advance } = setup({ renewal: { ok: true, access_token: 'xoxp-NEW', expires_in: 43200 } });
  await login.complete('joel', landed(stateOf((await login.begin('joel')).url)));
  userSettings.setSlackExpired('joel', true);
  assert.equal((await login.check('joel')).expired, true, 'a saved refresh token does not clear what Slack refused');
  advance(13 * 3600_000);
  await login.accessToken('joel');
  assert.equal(userSettings.slackPost('joel').expired, false, 'a renewal that works does');
  // A flag stored before there was a connection (#535).
  const state = { people: { mia: { slackPost: { on: true, channel: null } } } };
  const vault = new Map();
  const secrets = { configured: () => true, read: async (k) => vault.get(k) ?? null, save: async (k, v) => { vault.set(k, v); }, remove: async (k) => { vault.delete(k); } };
  const oldSettings = createUserSettings({ store: { state, save() {} }, secrets });
  const fresh = { userSettings: oldSettings, login: createSlackMcpLogin({ userSettings: oldSettings, fetchImpl: async (u) => ({ json: async () => (String(u).includes('auth.test') ? { ok: true, user: 'mia' } : { ok: true, access_token: 'xoxp-M', expires_in: 43200 }) }) }) };
  assert.equal(fresh.userSettings.slackPost('mia').on, false, 'with no connection it is Off');
  await fresh.login.complete('mia', landed(stateOf((await fresh.login.begin('mia')).url)));
  assert.equal(fresh.userSettings.slackPost('mia').on, false, 'connecting does not switch it On');
});

test('a secret store that cannot be read is not a sign-in that is gone: nothing is marked ended', async () => {
  const { login, userSettings } = setup();
  await login.complete('joel', landed(stateOf((await login.begin('joel')).url)));
  const read = userSettings.slackMcp;
  userSettings.slackMcp = async () => { throw new Error('store down'); };
  await assert.rejects(login.accessToken('joel'), /try again/);
  assert.equal((await login.check('joel')).expired, false);
  userSettings.slackMcp = read;
  assert.equal(await login.accessToken('joel'), 'xoxp-ACCESS');
});

test('only chat:write is asked of Slack', async () => {
  const { login } = setup();
  assert.equal(new URL((await login.begin('joel')).url).searchParams.get('scope'), 'chat:write');
});

function ownSetup(token) {
  const own = { clientId: '111111.222222', clientSecret: 'abcdef0123456789abcdef', redirectUri: 'https://console.example/auth/slack/callback' };
  const ownToken = token ?? { ok: true, access_token: 'xoxb-BOT', authed_user: { id: 'U1', access_token: 'xoxp-OWN' }, team: { name: 'Acme' } };
  const ctx = setup({ token: ownToken });
  const login = createSlackMcpLogin({ userSettings: ctx.userSettings, fetchImpl: async (url, init) => {
    ctx.calls.push({ url: String(url), body: init.body });
    if (String(url).includes('auth.test')) return { json: async () => ({ ok: true, user: 'joel' }) };
    return { json: async () => ownToken };
  }, ownApp: async () => own });
  return { ...ctx, login, own };
}

test('with an app of the console\'s own, begin sends Slack back to the console, and callback finishes with no paste', async () => {
  const { login, calls, own, userSettings } = ownSetup();
  const begun = await login.begin('joel');
  assert.equal(begun.redirect, true);
  const url = new URL(begun.url);
  assert.equal(`${url.origin}${url.pathname}`, 'https://slack.com/oauth/v2/authorize');
  assert.equal(url.searchParams.get('client_id'), own.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), own.redirectUri);
  assert.equal(url.searchParams.get('user_scope'), 'chat:write');
  assert.equal(url.searchParams.get('scope'), null, 'nothing asked of the bot');
  const who = await login.callback('joel', { code: 'thecode', state: url.searchParams.get('state'), error: null });
  assert.deepEqual(who, { name: 'joel', team: 'Acme' });
  const exchange = calls.find((c) => c.url.includes('oauth.v2.access'));
  assert.match(exchange.body, /client_secret=abcdef0123456789abcdef/);
  assert.equal(JSON.parse(await userSettings.slackMcp('joel')).accessToken, 'xoxp-OWN', 'the person\'s token, never the bot\'s');
  assert.equal(await login.accessToken('joel'), 'xoxp-OWN');
});

test('a callback of someone else\'s state, a pasted address for an own-app sign-in, or Slack\'s refusal, connects nothing', async () => {
  const { login, userSettings, own } = ownSetup();
  const state = new URL((await login.begin('joel')).url).searchParams.get('state');
  await assert.rejects(login.callback('mia', { code: 'c', state, error: null }), /ended or is not yours/);
  await assert.rejects(login.complete('joel', `http://localhost:3118/callback?code=c&state=${state}`), /ended or is not yours/);
  const again = new URL((await login.begin('joel')).url).searchParams.get('state');
  await assert.rejects(login.callback('joel', { code: null, state: again, error: 'access_denied' }), /not allowed/);
  assert.equal(userSettings.slackPost('joel').connected, null);
  const refused = ownSetup({ ok: false, error: 'invalid_code' });
  await assert.rejects(refused.login.callback('joel', { code: 'c', state: new URL((await refused.login.begin('joel')).url).searchParams.get('state'), error: null }), /did not accept/);
  assert.ok(own.clientId);
});

test('an own app\'s expiring token is renewed at its own endpoint with its client credentials, and the rotated tokens keep the own flag', async () => {
  const own = { clientId: '111111.222222', clientSecret: 'abcdef0123456789abcdef', redirectUri: 'https://console.example/auth/slack/callback' };
  const vault = new Map();
  const secrets = { configured: () => true, read: async (k) => vault.get(k) ?? null, save: async (k, v) => { vault.set(k, v); }, remove: async (k) => { vault.delete(k); } };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets });
  let clock = Date.parse('2026-12-10T12:00:00Z');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: String(init.body ?? '') });
    if (String(url).includes('auth.test')) return { json: async () => ({ ok: true, user: 'joel' }) };
    if (String(init.body).includes('grant_type=refresh_token')) return { json: async () => ({ ok: true, access_token: 'xoxp-NEW', refresh_token: 'xoxe-NEW', expires_in: 43200 }) };
    return { json: async () => ({ ok: true, team: { name: 'Acme' }, authed_user: { access_token: 'xoxp-OLD', refresh_token: 'xoxe-OLD', expires_in: 43200 } }) };
  };
  const login = createSlackMcpLogin({ userSettings, fetchImpl, now: () => clock, ownApp: async () => own });
  const state = new URL((await login.begin('joel')).url).searchParams.get('state');
  await login.callback('joel', { code: 'c', state, error: null });
  assert.equal(await login.accessToken('joel'), 'xoxp-OLD', 'still good');
  clock += 43_200_000;
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW');
  const renewal = calls.find((c) => c.body.includes('grant_type=refresh_token'));
  assert.equal(renewal.url, SLACK_MCP.ownTokenUrl);
  const sent = new URLSearchParams(renewal.body);
  assert.equal(sent.get('refresh_token'), 'xoxe-OLD');
  assert.equal(sent.get('client_id'), own.clientId);
  assert.equal(sent.get('client_secret'), own.clientSecret);
  const kept = JSON.parse(await userSettings.slackMcp('joel'));
  assert.deepEqual([kept.accessToken, kept.refreshToken, kept.own], ['xoxp-NEW', 'xoxe-NEW', true]);
  clock += 43_200_000;
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW', 'a second renewal still goes to the own endpoint');
  assert.equal(calls.filter((c) => c.body.includes('grant_type=refresh_token')).every((c) => c.url === SLACK_MCP.ownTokenUrl), true);
});

test('an own app\'s credentials that cannot be read at renewal are a retryable error, not an ended sign-in', async () => {
  let failing = false;
  const own = { clientId: '111111.222222', clientSecret: 'abcdef0123456789abcdef', redirectUri: 'https://console.example/auth/slack/callback' };
  const vault = new Map();
  const secrets = { configured: () => true, read: async (k) => vault.get(k) ?? null, save: async (k, v) => { vault.set(k, v); }, remove: async (k) => { vault.delete(k); } };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets });
  let clock = Date.parse('2026-12-10T12:00:00Z');
  const fetchImpl = async (url, init) => ({ json: async () => (String(url).includes('auth.test') ? { ok: true, user: 'joel' }
    : String(init.body).includes('grant_type=refresh_token') ? { ok: true, access_token: 'xoxp-NEW', refresh_token: 'xoxe-NEW', expires_in: 43200 }
      : { ok: true, authed_user: { access_token: 'xoxp-OLD', refresh_token: 'xoxe-OLD', expires_in: 43200 } }) });
  const login = createSlackMcpLogin({ userSettings, fetchImpl, now: () => clock, ownApp: async () => { if (failing) throw new Error('store down'); return own; } });
  await login.callback('joel', { code: 'c', state: new URL((await login.begin('joel')).url).searchParams.get('state'), error: null });
  clock += 43_200_000;
  failing = true;
  await assert.rejects(login.accessToken('joel'), /try again/);
  assert.equal(userSettings.slackPost('joel').expired, false, 'not marked ended');
  failing = false;
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW', 'the next renewal works with no reconnecting');
});
