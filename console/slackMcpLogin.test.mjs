import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlackMcpLogin, eligible, offeredTo, SLACK_MCP } from './slackMcpLogin.mjs';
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

test('begin sends the person to Slack\'s Allow page with PKCE and the plugin\'s own client', () => {
  const { login } = setup();
  const url = new URL(login.begin('joel').url);
  assert.equal(`${url.origin}${url.pathname}`, SLACK_MCP.authorizeUrl);
  assert.equal(url.searchParams.get('client_id'), SLACK_MCP.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), SLACK_MCP.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('complete keeps the sign-in in the console\'s store alone, and says who it is', async () => {
  const { login, userSettings, vault } = setup();
  const url = login.begin('joel').url;
  const who = await login.complete('joel', landed(stateOf(url)));
  assert.deepEqual(who, { name: 'joel', team: 'Acme' });
  assert.deepEqual(userSettings.slackPost('joel').connected.name, 'joel');
  assert.deepEqual([...vault.keys()], ['users/joel/slack-mcp']);
  assert.equal(JSON.parse(await userSettings.slackMcp('joel')).accessToken, 'xoxp-ACCESS');
  assert.doesNotMatch(JSON.stringify(userSettings.view('joel')), /xox/);
});

test('a wrong, reused, expired or someone else\'s state, and Slack\'s refusal, connect nothing', async () => {
  const { login, userSettings, advance } = setup();
  const url = login.begin('joel').url;
  await assert.rejects(login.complete('joel', landed('nope')), /ended or is not yours/);
  await assert.rejects(login.complete('mia', landed(stateOf(url))), /ended or is not yours/);
  await assert.rejects(login.complete('joel', `${SLACK_MCP.redirectUri}?error=access_denied&state=${stateOf(url)}`), /not allowed/);
  await assert.rejects(login.complete('joel', landed(stateOf(url))), /ended or is not yours/, 'a state is one use, even after a refusal');
  const again = login.begin('joel').url;
  advance(11 * 60_000);
  await assert.rejects(login.complete('joel', landed(stateOf(again))), /ended or is not yours/);
  assert.equal(userSettings.slackPost('joel').connected, null);
  const refused = setup({ token: { ok: false, error: 'invalid_code' } });
  await assert.rejects(refused.login.complete('joel', landed(stateOf(refused.login.begin('joel').url))), /did not accept/);
  assert.equal(refused.userSettings.slackPost('joel').connected, null);
});

test('accessToken gives the saved token, renews it from the refresh token when it runs out, and keeps the rotated one', async () => {
  const { login, userSettings, calls, advance } = setup({ renewal: { ok: true, access_token: 'xoxp-NEW', refresh_token: 'xoxe-NEW', expires_in: 43200 } });
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
  assert.equal(await login.accessToken('joel'), 'xoxp-ACCESS');
  advance(13 * 3600_000);
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW');
  assert.equal(JSON.parse(await userSettings.slackMcp('joel')).refreshToken, 'xoxe-NEW');
  assert.equal(calls.filter((c) => String(c.body).includes('grant_type=refresh_token')).length, 1);
  assert.equal(await login.accessToken('joel'), 'xoxp-NEW', 'no second renewal');
});

test('a renewal Slack refuses, or an access token with no refresh token, marks the sign-in ended', async () => {
  const refused = setup({ renewal: { ok: false, error: 'invalid_refresh_token' } });
  await refused.login.complete('joel', landed(stateOf(refused.login.begin('joel').url)));
  refused.advance(13 * 3600_000);
  await assert.rejects(refused.login.accessToken('joel'), /has ended/);
  assert.equal(refused.userSettings.slackPost('joel').expired, true);
  const bare = setup({ token: { ok: true, access_token: 'xoxp-A', expires_in: 60 } });
  await bare.login.complete('joel', landed(stateOf(bare.login.begin('joel').url)));
  bare.advance(120_000);
  await assert.rejects(bare.login.accessToken('joel'), /has ended/);
  assert.equal((await bare.login.check('joel')).expired, true);
  await assert.rejects(setup().login.accessToken('nobody'), /no Slack sign-in saved/);
});

test('disconnect revokes both tokens at Slack, removes the sign-in from the store and turns posting off', async () => {
  const { login, userSettings, vault, calls } = setup();
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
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
  await assert.rejects(login.complete('joel', landed(stateOf(login.begin('joel').url))), /shared with no sign-in/);
  assert.deepEqual(calls, []);
  assert.equal(vault.size, 0);
});

test('only the owner\'s own claude session is offered woodshed-slack and passed by the relay', async () => {
  const { userSettings } = setup();
  await userSettings.setClaudeToken('joel', `sk-ant-oat01-${'a'.repeat(40)}`);
  userSettings.setSlackConnection('joel', { name: 'joel', team: 'Acme' });
  userSettings.setSlackPost('joel', { on: true, places: {} });
  const own = { id: 'a', owner: 'joel', options: { agent: 'claude' }, credentialsGiven: { claude: true } };
  const view = userSettings.view;
  // The relay's gate, per session kind:
  assert.equal(eligible(own, userSettings).ok, true);
  for (const [name, session] of [
    ['a team-key claude', { ...own, credentialsGiven: { claude: false } }],
    ['a session not yet handed its token', { ...own, credentialsGiven: undefined }],
    ['antigravity', { ...own, options: { agent: 'antigravity' } }],
    ['codex', { ...own, options: { agent: 'codex' } }],
    ['grok', { ...own, options: { agent: 'grok' } }],
    ['a shared session', { id: 'b', owner: null, options: {} }],
    ['a tainted session', { ...own, taintedAt: 1 }],
  ]) assert.equal(eligible(session, userSettings).ok, false, name);
  userSettings.setSlackExpired('joel', true);
  assert.equal(eligible(own, userSettings).ok, false, 'an ended sign-in');
  userSettings.setSlackExpired('joel', false);
  userSettings.setSlackPost('joel', { on: false });
  assert.equal(eligible(own, userSettings).ok, false, 'posting Off');
  assert.equal(offeredTo({ ...own, taintedAt: 1 }, userSettings), false, 'a tainted session is not offered it');
  assert.equal(typeof view, 'function');
  assert.equal(offeredTo({ id: 'c', owner: null }, userSettings), false);
  userSettings.setSlackExpired('joel', false);
  assert.equal(offeredTo(own, userSettings), true, 'offered at the start to the owner\'s claude with their own token');
  assert.equal(offeredTo({ ...own, options: { agent: 'codex' } }, userSettings), false);
});

test('a refusal seen stays until a renewal or a new connection works, and an old on flag is not carried into a first connection', async () => {
  const { login, userSettings, advance } = setup({ renewal: { ok: true, access_token: 'xoxp-NEW', expires_in: 43200 } });
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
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
  await fresh.login.complete('mia', landed(stateOf(fresh.login.begin('mia').url)));
  assert.equal(fresh.userSettings.slackPost('mia').on, false, 'connecting does not switch it On');
});

test('a secret store that cannot be read is not a sign-in that is gone: nothing is marked ended', async () => {
  const { login, userSettings } = setup();
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
  const read = userSettings.slackMcp;
  userSettings.slackMcp = async () => { throw new Error('store down'); };
  await assert.rejects(login.accessToken('joel'), /try again/);
  assert.equal((await login.check('joel')).expired, false);
  userSettings.slackMcp = read;
  assert.equal(await login.accessToken('joel'), 'xoxp-ACCESS');
});
