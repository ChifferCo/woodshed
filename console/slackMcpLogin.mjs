// Signing a person in to Slack's MCP server from My settings, for the sessions that post their pull request to Slack as
// them (prAnnouncer.mjs). It is the sign-in claude's `slack` plugin does at `/mcp`, made on the page: Slack's own Allow
// page, then the result kept where claude keeps its MCP logins (`mcpOAuth` in ~/.claude/.credentials.json), as an item
// of the person's shared Claude settings (claudeSettings.mjs), so each of their private sessions starts signed in. It
// goes nowhere else: those settings are handed to the owner's private sessions alone.
//
// Slack's plugin has a client of its own (a public one: PKCE, no secret, no dynamic registration), whose redirect is
// `http://localhost:3118/callback`. Slack sends the browser there, which fails to load on any computer that is not
// running claude, so the person pastes the address it landed on, and the console finishes the sign-in with it.

import crypto from 'node:crypto';

export const SLACK_MCP = {
  url: 'https://mcp.slack.com/mcp',
  // The plugin's own `.mcp.json` (slackapi/slack-mcp-plugin): `oauth.clientId` and `callbackPort`.
  clientId: '1601185624273.8899143856786',
  redirectUri: 'http://localhost:3118/callback',
  authorizeUrl: 'https://slack.com/oauth/v2_user/authorize',
  tokenUrl: 'https://slack.com/api/oauth.v2.user.access',
  // claude names a plugin's server `plugin:<plugin>:<server>`.
  serverName: 'plugin:slack:slack',
  issuer: 'https://mcp.slack.com',
  // What posting a message and its thread reply needs, and finding one's own name.
  scopes: ['chat:write', 'channels:read', 'groups:read', 'users:read'],
};

const ITEM_PREFIX = '.claude/.credentials.json#mcpOAuth/';
const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 200;

const b64url = (buf) => buf.toString('base64url');

/** claude's key for a server's saved login: its name and a hash of the config it was started with. */
export function credentialKey(serverName = SLACK_MCP.serverName, url = SLACK_MCP.url) {
  const config = JSON.stringify({ type: 'http', url, headers: {} });
  return `${serverName}|${crypto.createHash('sha256').update(config).digest('hex').slice(0, 16)}`;
}

export const credentialItemId = () => `${ITEM_PREFIX}${credentialKey()}`;

function refused(message, status = 400) {
  return Object.assign(new Error(message), { shown: true, status });
}

/**
 * @param {{claudeSettings: object|null, userSettings: object, fetchImpl?: typeof fetch, now?: () => number, signInRefused?: string|null}} deps
 */
export function createSlackMcpLogin({ claudeSettings, userSettings, fetchImpl = fetch, now = Date.now, signInRefused = null }) {
  // Sign-ins begun and not finished, by state: the verifier never leaves the console.
  const pending = new Map();

  function sweep() {
    for (const [state, p] of pending) if (now() - p.at > PENDING_MS) pending.delete(state);
    while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  /** @returns {{url: string}}  Slack's Allow page for this person; the sign-in is finished by `complete` */
  function begin(login) {
    if (!claudeSettings) throw refused('this console keeps no Claude settings for your sessions, so Slack cannot be connected', 409);
    sweep();
    for (const [state, p] of pending) if (p.login === login) pending.delete(state);
    const verifier = b64url(crypto.randomBytes(48));
    const state = b64url(crypto.randomBytes(24));
    pending.set(state, { login, verifier, at: now() });
    const url = new URL(SLACK_MCP.authorizeUrl);
    url.search = new URLSearchParams({
      client_id: SLACK_MCP.clientId, response_type: 'code', redirect_uri: SLACK_MCP.redirectUri, state,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
      scope: SLACK_MCP.scopes.join(','),
    }).toString();
    console.log('slackMcp: sign-in begun', { login });
    return { url: url.toString() };
  }

  async function slackJson(url, init) {
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw refused('Slack could not be reached. Try again.', 502);
    }
    try {
      return await res.json();
    } catch {
      throw refused('Slack answered with something that is not JSON. Try again.', 502);
    }
  }

  /**
   * @param {string} login
   * @param {string} pasted  the address the browser landed on after Slack's Allow page
   * @returns {Promise<{name: string|null, team: string|null}>}
   */
  async function complete(login, pasted) {
    // A console that anyone with an app share reaches never keeps a real person's Slack sign-in (the dev console's app).
    if (signInRefused) throw refused(signInRefused);
    let url;
    try {
      url = new URL(String(pasted ?? '').trim());
    } catch {
      throw refused('that is not the address Slack sent you to. Copy the whole address of the page that failed to load.');
    }
    if (url.origin !== new URL(SLACK_MCP.redirectUri).origin || url.pathname !== new URL(SLACK_MCP.redirectUri).pathname) {
      throw refused(`that address does not start with ${SLACK_MCP.redirectUri}. Copy the one of the page that failed to load after you allowed Slack.`);
    }
    const state = url.searchParams.get('state') ?? '';
    const found = pending.get(state);
    if (!found || found.login !== login || now() - found.at > PENDING_MS) throw refused('this sign-in has ended or is not yours. Start again.');
    // One use: a wrong paste never leaves the code open to another try.
    pending.delete(state);
    if (url.searchParams.get('error')) throw refused('Slack was not allowed. Try again.');
    const code = url.searchParams.get('code');
    if (!code) throw refused('that address has no code in it. Copy the whole address, including what follows the ?.');
    const token = await slackJson(SLACK_MCP.tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: SLACK_MCP.redirectUri, client_id: SLACK_MCP.clientId, code_verifier: found.verifier,
      }).toString(),
    });
    if (!token?.ok || typeof token.access_token !== 'string') {
      console.warn('slackMcp: Slack refused the code', { login, error: String(token?.error ?? 'none').slice(0, 60) });
      throw refused('Slack did not accept it. Start again.');
    }
    const expiresIn = Number(token.expires_in);
    const entry = {
      serverName: SLACK_MCP.serverName, serverUrl: SLACK_MCP.url, clientId: SLACK_MCP.clientId,
      // The authorization server's issuer, which claude stamps its own saved logins with (it warns when one has none).
      issuer: SLACK_MCP.issuer,
      accessToken: token.access_token, refreshToken: token.refresh_token ?? undefined,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : 0, scope: token.scope ?? SLACK_MCP.scopes.join(','),
    };
    const who = { name: null, team: token.team?.name ?? null };
    try {
      const me = await slackJson('https://slack.com/api/auth.test', { method: 'POST', headers: { authorization: `Bearer ${token.access_token}` } });
      if (me?.ok) {
        who.name = me.user ?? null;
        who.team ??= me.team ?? null;
      }
    } catch {
      // The sign-in stands without a name.
    }
    await claudeSettings.setManaged({ login, id: credentialItemId(), value: JSON.stringify(entry) });
    userSettings.setSlackConnection(login, who);
    console.log('slackMcp: signed in', { login, refresh: Boolean(entry.refreshToken), named: Boolean(who.name) });
    return who;
  }

  /**
   * Revokes the sign-in at Slack, so a copy a session or saved home still holds is dead, then takes it out of the person's
   * shared settings and keeps sessions from putting it back (claudeSettings.setManaged).
   * @returns {Promise<{revoked: boolean}>}  false when Slack did not confirm both tokens revoked
   */
  async function disconnect(login) {
    let revoked = false;
    if (claudeSettings) {
      try {
        const item = (await claudeSettings.peek(login)).items[credentialItemId()];
        const saved = item ? JSON.parse(item) : {};
        // Both tokens: a rotating sign-in's refresh token would otherwise renew it in a session that still holds it.
        const results = [];
        for (const token of [saved.accessToken, saved.refreshToken].filter(Boolean)) {
          // Each on its own: one that times out does not skip the other.
          const answer = await slackJson('https://slack.com/api/auth.revoke', { method: 'POST', headers: { authorization: `Bearer ${token}` } }).catch(() => null);
          results.push(Boolean(answer?.ok));
        }
        revoked = results.length > 0 && results.every(Boolean);
      } catch {
        // Not reached or not read: the sign-in is still taken out of the shared settings.
      }
      await claudeSettings.setManaged({ login, id: credentialItemId(), value: null });
    }
    userSettings.setSlackConnection(login, null);
    console.log('slackMcp: signed out', { login, revokedAtSlack: revoked });
    return { revoked };
  }

  /**
   * Reads the saved sign-in and marks it ended when its access token has run out with no refresh token to renew it
   * (the sessions renew it themselves, and write the new one back through their sync).
   */
  async function check(login) {
    const state = userSettings.slackPost(login);
    if (!state.connected || !claudeSettings) return state;
    let item;
    try {
      item = (await claudeSettings.peek(login)).items[credentialItemId()];
    } catch {
      return state;
    }
    let entry = null;
    try {
      entry = item ? JSON.parse(item) : null;
    } catch {}
    const ended = !entry?.accessToken || (!entry.refreshToken && entry.expiresAt > 0 && entry.expiresAt <= now());
    userSettings.setSlackExpired(login, ended);
    return userSettings.slackPost(login);
  }

  return { begin, complete, disconnect, check };
}
