// Signing a person in to Slack from My settings, so the console posts their sessions' pull requests as them
// (prAnnouncer.mjs, with the person's own token on Slack's Web API: chat.postMessage). Slack's own Allow page, then the
// sign-in kept by the console in its secret store (`users/<login>/slack-mcp`, userSettings.mjs) and nowhere else: never in
// a session, a Claude home or the shared Claude settings, and no session posts. The token rotates (`xoxe-`), so the
// console renews it here when it runs out.
//
// Slack's plugin has a client of its own (a public one: PKCE, no secret, no dynamic registration), whose redirect is
// `http://localhost:3118/callback`. Slack sends the browser there, which fails to load on any computer that is not
// running claude, so the person pastes the address it landed on, and the console finishes the sign-in with it.
//
// Where the console has a Slack app of its own with its OAuth credentials saved (`ownApp`, slackSetup.mjs `oauthApp`),
// it uses that instead: Slack sends the browser back to the console itself (SLACK_SIGN_IN_PATH), `callback` finishes the
// sign-in there, and nobody pastes anything. The pasting way stays for a console with no such app.

import crypto from 'node:crypto';

export const SLACK_MCP = {
  // The plugin's own `.mcp.json` (slackapi/slack-mcp-plugin): `oauth.clientId` and `callbackPort`.
  clientId: '1601185624273.8899143856786',
  redirectUri: 'http://localhost:3118/callback',
  authorizeUrl: 'https://slack.com/oauth/v2_user/authorize',
  // An app of the console's own: Slack's ordinary OAuth, which asks for the person's scope as `user_scope`.
  ownAuthorizeUrl: 'https://slack.com/oauth/v2/authorize',
  ownTokenUrl: 'https://slack.com/api/oauth.v2.access',
  tokenUrl: 'https://slack.com/api/oauth.v2.user.access',
  // All the console asks Slack for: posting a message and its thread reply as the person. (auth.test and auth.revoke need none.)
  scopes: ['chat:write'],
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
 * @param {{userSettings: object, fetchImpl?: typeof fetch, now?: () => number, signInRefused?: string|null,
 *          ownApp?: (() => Promise<{clientId: string, clientSecret: string, redirectUri: string}|null>)|null}} deps
 *   `userSettings` keeps the sign-in (slackMcp, saveSlackMcp, removeSlackMcp) and who it is; `ownApp` the console's own
 *   Slack app, when it has one
 */
export function createSlackMcpLogin({ userSettings, fetchImpl = fetch, now = Date.now, signInRefused = null, ownApp = null }) {
  // Sign-ins begun and not finished, by state: the verifier never leaves the console.
  const pending = new Map();
  // A renewal in flight per person, so two calls at once make one.
  const renewing = new Map();

  function sweep() {
    for (const [state, p] of pending) if (now() - p.at > PENDING_MS) pending.delete(state);
    while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  // `retryable`: a store that cannot be read is an error to try again, not an app that is gone (a sign-in is never marked
  // ended for it). Beginning a sign-in falls back to the paste flow instead.
  async function readOwnApp({ retryable = false } = {}) {
    if (!ownApp) return null;
    try {
      return (await ownApp()) ?? null;
    } catch (err) {
      console.warn('slackMcp: the console\'s Slack app not read', { message: String(err?.message ?? err).split('\n')[0].slice(0, 120) });
      if (retryable) throw refused('the console could not read its Slack app just now: try again', 503);
      return null;
    }
  }

  /**
   * @returns {Promise<{url: string, redirect: boolean}>}  Slack's Allow page for this person. `redirect`: Slack sends the
   *   browser back to this console, which finishes with `callback`; otherwise the person pastes the address, for `complete`
   */
  async function begin(login) {
    if (!userSettings.view(login).available) throw refused('this console has no secret store to keep a Slack sign-in in', 409);
    const app = await readOwnApp();
    sweep();
    for (const [state, p] of pending) if (p.login === login) pending.delete(state);
    if (app) {
      const state = b64url(crypto.randomBytes(24));
      pending.set(state, { login, own: true, at: now() });
      const own = new URL(SLACK_MCP.ownAuthorizeUrl);
      own.search = new URLSearchParams({ client_id: app.clientId, user_scope: SLACK_MCP.scopes.join(','), redirect_uri: app.redirectUri, state }).toString();
      console.log('slackMcp: sign-in begun', { login, own: true });
      return { url: own.toString(), redirect: true };
    }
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
    return { url: url.toString(), redirect: false };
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
    return finish(login, {
      state: url.searchParams.get('state') ?? '', error: url.searchParams.get('error'), code: url.searchParams.get('code'), own: false,
      noCode: 'that address has no code in it. Copy the whole address, including what follows the ?.',
    });
  }

  /**
   * The sign-in finished where Slack sent the browser: this console's own address, by a person already signed in to it.
   * @param {string} login
   * @param {{code: string|null, state: string|null, error: string|null}} query  Slack's redirect's parameters
   * @returns {Promise<{name: string|null, team: string|null}>}
   */
  async function callback(login, { code, state, error }) {
    if (signInRefused) throw refused(signInRefused);
    return finish(login, { state: state ?? '', error, code, own: true, noCode: 'Slack sent no code. Start again.' });
  }

  async function finish(login, { state, error, code, own, noCode }) {
    const found = pending.get(state);
    if (!found || found.login !== login || now() - found.at > PENDING_MS || Boolean(found.own) !== own) throw refused('this sign-in has ended or is not yours. Start again.');
    // One use: a wrong paste never leaves the code open to another try.
    pending.delete(state);
    if (error) throw refused('Slack was not allowed. Try again.');
    if (!code) throw refused(noCode);
    let token;
    if (own) {
      const app = await readOwnApp({ retryable: true });
      if (!app) throw refused('this console\'s Slack app is not set up any more. Start again.', 409);
      const answer = await slackJson(SLACK_MCP.ownTokenUrl, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, redirect_uri: app.redirectUri, client_id: app.clientId, client_secret: app.clientSecret }).toString(),
      });
      // The person's own token is under `authed_user`: the top level is the bot's, which this never keeps.
      const user = answer?.authed_user;
      token = answer?.ok && typeof user?.access_token === 'string'
        ? { ok: true, access_token: user.access_token, refresh_token: user.refresh_token, expires_in: user.expires_in, team: answer.team }
        : { ok: false, error: answer?.error };
    } else {
      token = await slackJson(SLACK_MCP.tokenUrl, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, redirect_uri: SLACK_MCP.redirectUri, client_id: SLACK_MCP.clientId, code_verifier: found.verifier,
        }).toString(),
      });
    }
    if (!token?.ok || typeof token.access_token !== 'string') {
      console.warn('slackMcp: Slack refused the code', { login, own, error: String(token?.error ?? 'none').slice(0, 60) });
      throw refused('Slack did not accept it. Start again.');
    }
    const entry = entryFrom(token, null, own);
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
    console.log('slackMcp: signed in', { login, own, refresh: Boolean(entry.refreshToken), named: Boolean(who.name) });
    return who;
  }

  /** @returns {{accessToken: string, refreshToken?: string, expiresAt: number}} the entry Slack's answer makes */
  function entryFrom(token, previous, own = Boolean(previous?.own)) {
    const expiresIn = Number(token.expires_in);
    return {
      // Which client the token came from: its renewal goes back to the same one.
      ...(own && { own: true }),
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
    let token;
    if (entry.own) {
      const app = await readOwnApp({ retryable: true });
      const answer = app ? await slackJson(SLACK_MCP.ownTokenUrl, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: entry.refreshToken, client_id: app.clientId, client_secret: app.clientSecret }).toString(),
      }) : null;
      token = answer;
    } else {
      token = await slackJson(SLACK_MCP.tokenUrl, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: entry.refreshToken, client_id: SLACK_MCP.clientId }).toString(),
      });
    }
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
   * The access token the console posts as this person with, renewed first when it has run out.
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

  return { begin, complete, callback, disconnect, check, accessToken };
}
