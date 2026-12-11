import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createSlackMcpLogin, credentialItemId, credentialKey, SLACK_MCP } from './slackMcpLogin.mjs';
import { createUserSettings } from './userSettings.mjs';
import { createClaudeSettings } from './claudeSettings.mjs';

function setup({ token = { ok: true, access_token: 'xoxp-ACCESS', refresh_token: 'xoxe-REFRESH', expires_in: 43200, team: { name: 'Acme' } }, authTest = { ok: true, user: 'joel' } } = {}) {
  const kept = new Map();
  const store = { getText: async (k) => kept.get(k) ?? null, putText: async (k, v) => { kept.set(k, v); }, removeKey: async (k) => { kept.delete(k); } };
  const claudeSettings = createClaudeSettings({ store });
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets: { available: false } });
  const calls = [];
  let clock = Date.parse('2026-12-10T12:00:00Z');
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: init.body, auth: init.headers?.authorization });
    return { json: async () => (String(url).includes('auth.test') ? authTest : token) };
  };
  const login = createSlackMcpLogin({ claudeSettings, userSettings, fetchImpl, now: () => clock });
  return { login, claudeSettings, userSettings, calls, advance: (ms) => { clock += ms; } };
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

test('complete trades the pasted address for a sign-in, keeps it in their shared Claude settings and says who it is', async () => {
  const { login, claudeSettings, userSettings, calls } = setup();
  const url = login.begin('joel').url;
  const challenge = new URL(url).searchParams.get('code_challenge');
  const who = await login.complete('joel', landed(stateOf(url)));
  assert.deepEqual(who, { name: 'joel', team: 'Acme' });
  const form = new URLSearchParams(calls[0].body);
  assert.equal(form.get('code'), 'thecode');
  assert.equal(crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge, 'the verifier is the challenge\'s');
  const item = JSON.parse((await claudeSettings.peek('joel')).items[credentialItemId()]);
  assert.deepEqual([item.serverName, item.accessToken, item.refreshToken, item.clientId], ['plugin:slack:slack', 'xoxp-ACCESS', 'xoxe-REFRESH', SLACK_MCP.clientId]);
  assert.equal(item.issuer, 'https://mcp.slack.com');
  assert.equal(item.expiresAt, Date.parse('2026-12-10T12:00:00Z') + 43200_000);
  assert.deepEqual(userSettings.slackPost('joel').connected, { name: 'joel', team: 'Acme' });
});

test('a wrong address, another person\'s state, a refusal or a reused address connects nothing', async () => {
  const { login, claudeSettings, userSettings } = setup();
  const url = login.begin('joel').url;
  const state = stateOf(url);
  await assert.rejects(login.complete('joel', 'not a url'), /not the address/);
  await assert.rejects(login.complete('joel', 'https://example.com/callback?code=x&state=' + state), /does not start with/);
  await assert.rejects(login.complete('mia', landed(state)), /ended or is not yours/);
  await assert.rejects(login.complete('joel', landed(state, 'error=access_denied')), /not allowed/);
  await assert.rejects(login.complete('joel', landed(state)), /ended or is not yours/, 'a state is used once');
  assert.deepEqual((await claudeSettings.peek('joel')).items, {});
  assert.equal(userSettings.slackPost('joel').connected, null);
});

test('a sign-in left unfinished for 10 minutes has ended', async () => {
  const { login, advance } = setup();
  const state = stateOf(login.begin('joel').url);
  advance(11 * 60_000);
  await assert.rejects(login.complete('joel', landed(state)), /ended/);
});

test('Slack refusing the code connects nothing, and the answer never echoes a token', async () => {
  const { login, userSettings } = setup({ token: { ok: false, error: 'invalid_code' } });
  const state = stateOf(login.begin('joel').url);
  await assert.rejects(login.complete('joel', landed(state)), (err) => err.shown && !/xox/.test(err.message));
  assert.equal(userSettings.slackPost('joel').connected, null);
});

test('disconnect takes the sign-in out and turns posting off; check marks an ended one', async () => {
  const { login, claudeSettings, userSettings, advance, calls } = setup({ token: { ok: true, access_token: 'a', expires_in: 60 } });
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
  userSettings.setSlackPost('joel', { on: true });
  assert.equal((await login.check('joel')).expired, false);
  advance(120_000);
  assert.equal((await login.check('joel')).expired, true, 'no refresh token and the access token ran out');
  assert.deepEqual(await login.disconnect('joel'), { revoked: true });
  assert.ok(calls.some((c) => c.url.includes('auth.revoke') && c.auth === 'Bearer a'), 'revoked at Slack, so a copy left in a home is dead');
  assert.deepEqual((await claudeSettings.peek('joel')).items, {});
  assert.deepEqual(userSettings.slackPost('joel'), { on: false, connected: null, expired: false });
});

test('claude\'s key for the server is its name and a hash of its config', () => {
  assert.match(credentialKey(), /^plugin:slack:slack\|[0-9a-f]{16}$/);
});

test('disconnect revokes the refresh token too, and says when Slack did not confirm', async () => {
  const { login, calls, claudeSettings } = setup();
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
  const before = calls.length;
  assert.deepEqual(await login.disconnect('joel'), { revoked: true });
  assert.deepEqual(calls.slice(before).filter((c) => c.url.includes('revoke')).map((c) => c.auth), ['Bearer xoxp-ACCESS', 'Bearer xoxe-REFRESH']);
  assert.deepEqual((await claudeSettings.peek('joel')).items, {});
});

test('a Slack sign-in made first joins the copy when a computer writes it first, and a session then starts with it', async () => {
  const { login, claudeSettings } = setup();
  await login.complete('joel', landed(stateOf(login.begin('joel').url)));
  await claudeSettings.sync({ login: 'joel', sessionId: 'cli', version: null, changed: { '.claude/CLAUDE.md': Buffer.from('# rules').toString('base64') }, removed: [] }, { fromLaptop: true });
  const first = await claudeSettings.sync({ login: 'joel', sessionId: 'aaaaaaaa', version: null, changed: {}, removed: [] });
  assert.ok(credentialItemId() in first.items, 'the first session gets the sign-in');
  assert.ok('.claude/CLAUDE.md' in first.items, 'with the pushed file');
});

test('a console that anyone with an app share reaches refuses the pasted address and never calls Slack or keeps a sign-in', async () => {
  const calls = [];
  const kept = new Map();
  const store = { getText: async (k) => kept.get(k) ?? null, putText: async (k, v) => { kept.set(k, v); }, removeKey: async (k) => { kept.delete(k); } };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets: { available: false } });
  const login = createSlackMcpLogin({ claudeSettings: createClaudeSettings({ store }), userSettings, fetchImpl: async (url) => { calls.push(String(url)); return { json: async () => ({}) }; }, signInRefused: 'shared with no sign-in' });
  const url = login.begin('joel').url;
  await assert.rejects(login.complete('joel', landed(stateOf(url))), /shared with no sign-in/);
  assert.deepEqual(calls, []);
  assert.equal(userSettings.slackPost('joel').connected, null);
});
