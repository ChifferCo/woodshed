// Signing a person in to Slack's MCP server from My settings, for the sessions that post their pull request to Slack as
// them (prAnnouncer.mjs). Slack's own Allow page, then the sign-in kept by the console in its secret store
// (`users/<login>/slack-mcp`, userSettings.mjs) and nowhere else: never in a session, a Claude home or the shared Claude
// settings. A session's claude reaches Slack through the console's MCP relay (mcpRelay.mjs, the `woodshed-slack` server),
// which adds this sign-in's access token to each call of the owner's own claude session, renewed here when it runs out.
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
  // The server a session's claude is handed, which is the relay's, not Slack's.
  serverName: 'woodshed-slack',
  // What posting a message and its thread reply needs, and finding one's own name.
  scopes: ['chat:write', 'channels:read', 'groups:read', 'users:read'],
};

const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 200;
// An access token is renewed when less than this is left.
const RENEW_MARGIN_MS = 60_000;

const b64url = (buf) => buf.toString('base64url');

function refused(message, status = 400) {
  return Object.assign(new Error(message), { shown: true, status });
}

/**
 * @param {{userSettings: object, fetchImpl?: typeof fetch, now?: () => number, signInRefused?: string|null}} deps
 *   `userSettings` keeps the sign-in (slackMcp, saveSlackMcp, removeSlackMcp) and who it is
 */
export function createSlackMcpLogin({ userSettings, fetchImpl = fetch, now = Date.now, signInRefused = null }) {
  // Sign-ins begun and not finished, by state: the verifier never leaves the console.
  const pending = new Map();
  // A renewal in flight per person, so two calls at once make one.
  const renewing = new Map();

  function sweep() {
    for (const [state, p] of pending) if (now() - p.at > PENDING_MS) pending.delete(state);
    while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  /** @returns {{url: string}}  Slack's Allow page for this person; the sign-in is finished by `complete` */
  function begin(login) {
    if (!userSettings.view(login).available) throw refused('this console has no secret store to keep a Slack sign-in in', 409);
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
    const entry = entryFrom(token, null);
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
    await userSettings.saveSlackMcp(login, JSON.stringify(entry));
    userSettings.setSlackConnection(login, who);
    console.log('slackMcp: signed in', { login, refresh: Boolean(entry.refreshToken), named: Boolean(who.name) });
    return who;
  }

  /** @returns {{accessToken: string, refreshToken?: string, expiresAt: number}} the entry Slack's answer makes */
  function entryFrom(token, previous) {
    const expiresIn = Number(token.expires_in);
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? previous?.refreshToken ?? undefined,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : 0,
    };
  }

  async function readEntry(login) {
    // A store that cannot be read is not a sign-in that is gone: it throws, and nothing is marked ended.
    let text;
    try {
      text = await userSettings.slackMcp(login);
    } catch (err) {
      console.warn('slackMcp: sign-in not read from the store', { login, message: String(err?.message ?? err).split('\n')[0].slice(0, 120) });
      throw refused('the console could not read your Slack sign-in just now: try again', 503);
    }
    try {
      const entry = text ? JSON.parse(text) : null;
      return entry?.accessToken ? entry : null;
    } catch {
      return null;
    }
  }

  async function renew(login, entry) {
    const token = await slackJson(SLACK_MCP.tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: entry.refreshToken, client_id: SLACK_MCP.clientId }).toString(),
    });
    if (!token?.ok || typeof token.access_token !== 'string') {
      console.warn('slackMcp: Slack refused the renewal, the sign-in has ended', { login, error: String(token?.error ?? 'none').slice(0, 60) });
      userSettings.setSlackExpired(login, true);
      throw refused('the Slack sign-in has ended: reconnect Slack on My settings', 401);
    }
    const next = entryFrom(token, entry);
    await userSettings.saveSlackMcp(login, JSON.stringify(next));
    userSettings.setSlackExpired(login, false);
    console.log('slackMcp: sign-in renewed', { login, rotated: Boolean(token.refresh_token) });
    return next;
  }

  /**
   * The access token the relay adds to a call of this person's claude session, renewed first when it has run out.
   * @returns {Promise<string>}
   * @throws {Error}  `shown`, when there is no sign-in or it has ended
   */
  async function accessToken(login) {
    let entry = await readEntry(login);
    if (!entry) {
      userSettings.setSlackExpired(login, true);
      throw refused('there is no Slack sign-in saved: connect Slack on My settings', 401);
    }
    if (entry.expiresAt > 0 && entry.expiresAt - now() < RENEW_MARGIN_MS) {
      if (!entry.refreshToken) {
        userSettings.setSlackExpired(login, true);
        throw refused('the Slack sign-in has ended: reconnect Slack on My settings', 401);
      }
      if (!renewing.has(login)) renewing.set(login, renew(login, entry).finally(() => renewing.delete(login)));
      entry = await renewing.get(login);
    }
    return entry.accessToken;
  }

  /**
   * Revokes the sign-in at Slack, both tokens, then removes it from the console's store.
   * @returns {Promise<{revoked: boolean}>}  false when Slack did not confirm both tokens revoked
   */
  async function disconnect(login) {
    let revoked = false;
    const saved = await readEntry(login).catch(() => null);
    if (saved) {
      const results = [];
      for (const token of [saved.accessToken, saved.refreshToken].filter(Boolean)) {
        // Each on its own: one that times out does not skip the other.
        const answer = await slackJson('https://slack.com/api/auth.revoke', { method: 'POST', headers: { authorization: `Bearer ${token}` } }).catch(() => null);
        results.push(Boolean(answer?.ok));
      }
      revoked = results.length > 0 && results.every(Boolean);
    }
    await userSettings.removeSlackMcp(login).catch((err) => console.warn('slackMcp: sign-in not removed from the store', { login, message: String(err?.message ?? err).split('\n')[0].slice(0, 120) }));
    userSettings.setSlackConnection(login, null);
    console.log('slackMcp: signed out', { login, revokedAtSlack: revoked });
    return { revoked };
  }

  /** Marks the sign-in ended when it is gone, or ran out with no refresh token to renew it. */
  async function check(login) {
    const state = userSettings.slackPost(login);
    if (!state.connected) return state;
    const entry = await readEntry(login).catch(() => undefined);
    if (entry === undefined) return state;
    const ended = !entry || (!entry.refreshToken && entry.expiresAt > 0 && entry.expiresAt <= now());
    // Only ever marks it ended: a refusal seen (Slack's 401, a refused renewal) stays until a renewal or a new connection works.
    if (ended) userSettings.setSlackExpired(login, true);
    return userSettings.slackPost(login);
  }

  return { begin, complete, disconnect, check, accessToken };
}

/**
 * Whether a session is handed the `woodshed-slack` server when it starts: a private claude session of a person who
 * connected Slack and has their own Claude token saved (so it will run on their own plan).
 * @returns {boolean}
 */
export function offeredTo(session, userSettings) {
  const agent = session?.options?.agent;
  if (!session?.owner || session.taintedAt || (agent && agent !== 'claude')) return false;
  const view = userSettings.view(session.owner);
  const slack = userSettings.slackPost(session.owner);
  return Boolean(view.claudeToken?.set && slack.connected && !slack.expired);
}

/**
 * Whether a call to `woodshed-slack` is one the relay passes on: only the owner's own claude session, the one the
 * console handed the owner's Claude token to (`credentialsGiven`), never another agent, a team-key session, a shared
 * session, a review, a QA run or a question.
 * @returns {{ok: boolean, why?: string}}
 */
export function eligible(session, userSettings) {
  const agent = session?.options?.agent;
  if (!session?.owner) return { ok: false, why: 'woodshed-slack is for a My Woodshed session\'s own owner' };
  if (agent && agent !== 'claude') return { ok: false, why: 'woodshed-slack is only for a claude session' };
  if (session.credentialsGiven?.claude !== true) return { ok: false, why: 'woodshed-slack is only for a session running on its owner\'s own Claude' };
  if (session.taintedAt) return { ok: false, why: 'this session has seen production data, so it keeps no personal sign-in' };
  const slack = userSettings.slackPost(session.owner);
  if (!slack.connected) return { ok: false, why: 'its owner has not connected Slack' };
  if (!slack.on) return { ok: false, why: 'its owner has not turned on posting their pull requests to Slack' };
  if (slack.expired) return { ok: false, why: 'its owner\'s Slack sign-in has ended: they reconnect Slack on My settings' };
  return { ok: true };
}
