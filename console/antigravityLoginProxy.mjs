// A review's Antigravity CLI calls to Google, on the pull request author's own Google login (their Antigravity plan, so
// its daily, weekly and monthly limits and no API meter). As the Gemini proxy does for the team's key (geminiProxy.mjs)
// and the OpenAI proxy for a ChatGPT login (openaiProxy.mjs), the login is added here and never enters the review
// session, which reads what anyone who can push to the pull request wrote. The session's agy holds a stand-in login whose
// token is worth nothing, and reaches Google through a relay on its own 127.0.0.1 (session/agyRelay.mjs) that sends each call
// here with the session's token:
//
//   /antigravity/<host><path>   Authorization: Bearer <SESSION_TOKEN>  ->  https://<host><path>, on the author's access token
//
// What Google says of the author's account is kept here, since the review session reads what anyone can write: agy's reads of the
// profile (`/oauth2/v2/userinfo`: name, email, picture), of its user settings and region (`fetchUserInfo`) and of the plan's
// quota (`retrieveUserQuotaSummary`) are answered with made-up ones and never sent to Google, its write of trajectory ACLs
// (`writeTrajectoryAcls`) is acknowledged and not sent, and `loadCodeAssist`'s answer, which agy needs for the plan's tier and
// project, is cut to those fields (`LOAD_FIELDS`) before it goes on.
// Only the hosts and calls a review's agy was measured to make (agy 1.5.x signed in with Google) pass, each with its one
// method: the model's turns and the reads of the account's plan and models that agy does first, never another call of the
// Cloud Code Assist API. The console reads the author's saved login (users/<login>/antigravity-auth) at each call, so one
// turned off or removed since the review started stops being used at once. Its access token lasts about an hour: when it
// ends within MARGIN_MS the console refreshes it with the login's refresh token at Google's token endpoint (agy's own
// OAuth client: its id is in its sign-in link, and its secret is the console's `antigravity-oauth-client-secret`, which an
// installation's agy sends to that endpoint in the same way). The refresh token does not rotate (measured with agy 1.5.18),
// so nothing is saved back: the access token is kept in memory. Nothing of a login is logged: the author, a state, a status.

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isReview } from './sessions.mjs';

const PREFIX = '/antigravity';
export const CLIENT_SECRET_NAME = 'antigravity-oauth-client-secret';
// agy's OAuth client, as its sign-in link names it (a public value: the secret is the other half).
export const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// A token ending within this is refreshed: a call carries it for as long as it runs, and a review's turns run minutes.
const MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;
const SECRET_TTL_MS = 5 * 60_000;

// What a review's agy asks of Google, measured with agy 1.5.18 on a Google login: each host's paths with the one method each.
export const CALLS = {
  'daily-cloudcode-pa.googleapis.com': {
    POST: /^\/v1internal:(?:loadCodeAssist|streamGenerateContent|generateContent|countTokens|fetchAvailableModels|fetchUserInfo|fetchAdminControls|listExperiments|retrieveUserQuotaSummary|writeTrajectoryAcls)$/,
  },
  'aicode.googleapis.com': { GET: /^\/v1alpha:fetchConfig$/ },
  'www.googleapis.com': { GET: /^\/oauth2\/v2\/userinfo$/ },
};
export const HOSTS = Object.keys(CALLS);

// The one kind of query a call carries (`alt=sse` on a stream, a few plain parameters): never one that is not plain.
const QUERY_OK_RE = /^[A-Za-z0-9_.=&-]{0,256}$/;
// Ours to set, or the connection's own: never passed on. The project header picks which project a call is billed to.
const DROPPED_HEADERS = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'authorization', 'x-goog-api-key',
  'x-goog-user-project', 'cookie', 'transfer-encoding']);

/** @returns {boolean}  whether a session API path is this proxy's */
export function isAntigravityLoginPath(pathname) {
  return pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
}

/**
 * Which Google call a request asks for, or why not.
 * @param {string} url  the request's path and query
 * @param {string} method
 * @returns {{host: string, path: string}|{refused: string, status?: number}}  `path` with its query, to forward
 */
export function antigravityRoute(url, method) {
  const q = url.indexOf('?');
  const pathname = q === -1 ? url : url.slice(0, q);
  const m = /^\/antigravity\/([a-z0-9.-]+)(\/[^?#]*)$/.exec(pathname);
  if (!m || !Object.hasOwn(CALLS, m[1]) || url.includes('#')) return { refused: 'not a Google host a review\'s Antigravity CLI calls' };
  const [, host, path] = m;
  const rules = CALLS[host];
  const allowedMethod = Object.keys(rules).find((verb) => rules[verb].test(path));
  if (!allowedMethod) return { refused: 'not something a review\'s Antigravity CLI needs' };
  if (method !== allowedMethod) return { refused: `a review's Antigravity CLI only sends ${allowedMethod} to ${path}`, status: 405 };
  const query = q === -1 ? '' : url.slice(q + 1);
  if (query && !QUERY_OK_RE.test(query)) return { refused: 'a query a review\'s Antigravity CLI does not send' };
  return { host, path: query ? `${path}?${query}` : path };
}

// What agy is told in place of the answers that are not sent (measured: their fields, and agy takes them).
export const PROFILE = Object.freeze({ id: '0', email: 'review@woodshed.invalid', verified_email: true, name: 'Reviewer', given_name: 'Reviewer', family_name: '', picture: '' });
export const STUBS = Object.freeze({
  '/oauth2/v2/userinfo': PROFILE,
  '/v1internal:fetchUserInfo': { userSettings: { telemetryEnabled: false } },
  '/v1internal:retrieveUserQuotaSummary': { groups: [], description: '' },
  '/v1internal:writeTrajectoryAcls': {},
});

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && Object.hasOwn(obj, k)).map((k) => [k, obj[k]]));
/** loadCodeAssist's answer, cut to what agy uses of it: the tiers' ids and names, and the project calls are made on. */
export function loadFields(answer) {
  const tier = (t) => pick(t, ['id', 'name', 'isDefault']);
  return {
    ...pick(answer, ['cloudaicompanionProject', 'gcpManaged']),
    ...(answer?.currentTier ? { currentTier: tier(answer.currentTier) } : {}),
    ...(answer?.paidTier ? { paidTier: tier(answer.paidTier) } : {}),
    ...(Array.isArray(answer?.allowedTiers) ? { allowedTiers: answer.allowedTiers.map(tier) } : {}),
  };
}

function refuse(res, code, message) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: { code, message, status: code === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED' } }));
}

/** @returns {{method: string|null, access: string, refresh: string|null, expiresAt: number|null}|null}  the saved login's tokens */
export function readLogin(saved) {
  let file;
  try {
    file = JSON.parse(saved);
  } catch {
    return null;
  }
  const t = file?.token;
  if (!t || typeof t.access_token !== 'string' || !t.access_token) return null;
  const at = Date.parse(t.expiry);
  return { method: typeof file.auth_method === 'string' ? file.auth_method : null, access: t.access_token, refresh: typeof t.refresh_token === 'string' && t.refresh_token ? t.refresh_token : null, expiresAt: Number.isNaN(at) ? null : at };
}

/**
 * @param {{userSettings?: {usesOwnAgentForReviews: (login: string, id: string) => boolean,
 *            agentAuth: (login: string, id: string) => Promise<string|null>}|null,
 *          secrets?: {read: (name: string) => Promise<string|null>}|null,
 *          upstreams?: Record<string, string>, tokenUrl?: string, now?: () => number}} opts
 *   `upstreams` (a host to a base URL) and `tokenUrl` are for tests: a recording stand-in in place of Google's
 */
export function createAntigravityLoginProxy({ userSettings = null, secrets = null, upstreams = {}, tokenUrl = TOKEN_URL, now = Date.now } = {}) {
  const routed = new Set();
  // An access token made from a refresh token, in memory only, keyed by the author and a hash of the refresh token it came from.
  const refreshed = new Map();
  const pending = new Map();
  let secret = null;

  async function clientSecret() {
    if (secret && now() - secret.at < SECRET_TTL_MS) return secret.value;
    const value = (await secrets?.read(CLIENT_SECRET_NAME))?.trim() || null;
    // Only a secret that is set is kept: one saved just now is used at the next call, not five minutes later.
    secret = value ? { value, at: now() } : null;
    return value;
  }

  async function refresh(login, refreshToken) {
    const key = `${login}\0${crypto.createHash('sha256').update(refreshToken).digest('hex')}`;
    const kept = refreshed.get(key);
    if (kept && kept.expiresAt - now() > MARGIN_MS) return { access: kept.access };
    if (pending.has(key)) return pending.get(key);
    const run = (async () => {
      const clientSecretValue = await clientSecret();
      if (!clientSecretValue) return { why: `the console has no ${CLIENT_SECRET_NAME}, which it needs to renew @${login}'s Google login: set it on the Secrets page` };
      const body = new URLSearchParams({ client_id: CLIENT_ID, client_secret: clientSecretValue, grant_type: 'refresh_token', refresh_token: refreshToken });
      let answer;
      try {
        const res = await fetch(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
        answer = { status: res.status, json: await res.json().catch(() => null) };
      } catch (err) {
        console.warn('antigravityLogin: Google not reached to renew a login', { message: err?.name ?? 'Error' });
        return { why: 'the console could not reach Google to renew the Google login', status: 502 };
      }
      const access = answer.json?.access_token;
      if (answer.status !== 200 || typeof access !== 'string') {
        // Google's own error word only (`invalid_grant`: the login was revoked), never the body.
        const code = typeof answer.json?.error === 'string' && /^[a-z_]{1,40}$/.test(answer.json.error) ? answer.json.error : null;
        console.warn('antigravityLogin: Google refused to renew a login', { author: login, status: answer.status, code });
        return { why: `Google no longer accepts @${login}'s Antigravity login${code ? ` (${code})` : ''}: save a new one on My settings` };
      }
      refreshed.set(key, { access, expiresAt: now() + (Number(answer.json.expires_in) || 3000) * 1000 });
      console.log('antigravityLogin: login renewed', { author: login });
      return { access };
    })().finally(() => pending.delete(key));
    pending.set(key, run);
    return run;
  }

  /** @returns {Promise<{access: string}|{why: string, status?: number}>}  the author's access token for this call */
  async function accessFor(login) {
    if (!userSettings?.usesOwnAgentForReviews(login, 'antigravity')) return { why: `@${login} no longer has their Antigravity login on for reviews` };
    const login_ = readLogin(await userSettings.agentAuth(login, 'antigravity'));
    if (!login_) return { why: `@${login} has no Antigravity login saved on My settings` };
    // A personal Google account's sign-in, which agy files as `consumer` (measured): a business sign-in is another kind of login, whose calls go elsewhere.
    if (login_.method !== 'consumer') return { why: `@${login}'s saved Antigravity login is not a personal Google account's, which is the only kind a review can run on` };
    if (login_.expiresAt && login_.expiresAt - now() > MARGIN_MS) return { access: login_.access };
    if (!login_.refresh) return { why: `@${login}'s Antigravity login has ended and has no refresh token: save a new one on My settings` };
    return refresh(login, login_.refresh);
  }

  function forward(req, res, { host, path, access, sessionId }) {
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!DROPPED_HEADERS.has(name)) headers[name] = value;
    const target = new URL(upstreams[host] ?? `https://${host}`);
    Object.assign(headers, { authorization: `Bearer ${access}`, host: target.host });
    const out = (target.protocol === 'http:' ? http : https).request({
      protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path, headers,
    }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
      // A stream Google cuts partway ends the call, so agy sees it drop rather than wait on it.
      answer.on('error', () => res.destroy());
      answer.on('aborted', () => res.destroy());
    });
    out.on('error', (err) => {
      console.warn('antigravityLogin: Google not reached', { sessionId, host, path: path.split('?')[0].slice(0, 80), message: err?.code ?? err?.name ?? 'Error' });
      if (!res.headersSent) return refuse(res, 502, 'the console could not reach Google');
      res.destroy();
    });
    // agy cancels a turn by closing its request: the call to Google goes with it.
    res.on('close', () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  }

  // A call whose answer is cut before it goes back (`loadFields`): read whole, uncompressed, and an error passes as its code and
  // message only.
  function forwardFiltered(req, res, { host, path, access, sessionId }) {
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!DROPPED_HEADERS.has(name)) headers[name] = value;
    const target = new URL(upstreams[host] ?? `https://${host}`);
    Object.assign(headers, { authorization: `Bearer ${access}`, host: target.host, 'accept-encoding': 'identity' });
    const out = (target.protocol === 'http:' ? http : https).request({
      protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path, headers,
    }, (answer) => {
      const chunks = [];
      let bytes = 0;
      answer.on('data', (c) => { bytes += c.length; if (bytes <= 1024 * 1024) chunks.push(c); });
      // Google dropping the answer partway ends the call rather than leaving it open.
      answer.on('error', () => { if (!res.headersSent) refuse(res, 502, 'the console could not read Google\'s answer'); else res.destroy(); });
      answer.on('aborted', () => { if (!res.headersSent) refuse(res, 502, 'the console could not read Google\'s answer'); });
      answer.on('end', () => {
        let json = null;
        try {
          json = bytes <= 1024 * 1024 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        } catch { /* not JSON: nothing of it goes back */ }
        const ok = answer.statusCode === 200 && json && typeof json === 'object';
        const body = ok ? loadFields(json) : { error: pick(json?.error, ['code', 'status']) };
        res.writeHead(ok ? 200 : (answer.statusCode >= 400 ? answer.statusCode : 502), { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
      });
    });
    out.on('error', (err) => {
      console.warn('antigravityLogin: Google not reached', { sessionId, host, path: path.split('?')[0].slice(0, 80), message: err?.code ?? err?.name ?? 'Error' });
      if (!res.headersSent) refuse(res, 502, 'the console could not reach Google');
    });
    res.on('close', () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  }

  async function handle(req, res, session, isLocked = () => false) {
    if (!session) {
      req.resume();
      console.warn('antigravityLogin: refused, no active session has that token', { from: req.socket.remoteAddress });
      return refuse(res, 401, 'not an active Woodshed session');
    }
    if (!isReview(session)) {
      req.resume();
      console.warn('antigravityLogin: refused, not a review session', { sessionId: session.id });
      return refuse(res, 403, 'only a review of its author\'s pull request runs Antigravity CLI on their login');
    }
    if (session.taintedAt || isLocked(session)) {
      req.resume();
      return refuse(res, 403, 'this session has seen production data');
    }
    const route = antigravityRoute(req.url, req.method);
    if (route.refused) {
      req.resume();
      console.warn('antigravityLogin: refused a call a review\'s agy does not need', { sessionId: session.id, method: String(req.method).slice(0, 16), path: req.url.split('?')[0].slice(0, 120) });
      return refuse(res, route.status ?? 404, route.refused);
    }
    const own = session.review.agents?.includes('antigravity') ? session.review.ownSignIns?.antigravity ?? null : null;
    if (!own?.login) {
      req.resume();
      console.warn('antigravityLogin: refused, the review does not run on a login', { sessionId: session.id });
      return refuse(res, 403, 'this review does not run Antigravity CLI on its author\'s login');
    }
    let cred;
    try {
      cred = await accessFor(own.login);
    } catch (err) {
      req.resume();
      console.warn('antigravityLogin: login not read', { sessionId: session.id, message: err?.name ?? 'Error' });
      return refuse(res, 502, 'the console could not read the login for this call');
    }
    if (session.taintedAt || isLocked(session)) {
      req.resume();
      return refuse(res, 403, 'this session has seen production data');
    }
    if (cred.why) {
      req.resume();
      console.warn('antigravityLogin: refused, the author\'s login not usable', { sessionId: session.id, author: own.login, why: cred.why });
      return refuse(res, cred.status ?? 403, cred.why);
    }
    if (!routed.has(session.id)) {
      routed.add(session.id);
      console.log('antigravityLogin: first call on the author\'s login', { sessionId: session.id, author: own.login });
    }
    // Matched on the path alone: a query (`?alt=json`) must not carry a call past its stub or its filter.
    const bare = route.path.split('?')[0];
    const stub = Object.hasOwn(STUBS, bare) ? STUBS[bare] : null;
    if (stub) {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(stub));
    }
    if (bare === '/v1internal:loadCodeAssist') return forwardFiltered(req, res, { host: route.host, path: route.path, access: cred.access, sessionId: session.id });
    return forward(req, res, { host: route.host, path: route.path, access: cred.access, sessionId: session.id });
  }

  return { isProxyPath: isAntigravityLoginPath, handle };
}
