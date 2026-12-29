// Checks the OpenID Connect token GitHub Actions gives a workflow's job, for a console endpoint a workflow calls with no
// stored secret (workflowRuns.mjs). The token says which repository, workflow file, ref and event the run is; GitHub
// signs it, and its keys are public. Only the signature, issuer, audience and times are checked here: who may do what is
// the caller's to decide from the claims.

import crypto from 'node:crypto';

export const ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';
export const ACTIONS_JWKS_URL = `${ACTIONS_ISSUER}/.well-known/jwks`;
const KEEP_KEYS_MS = 60 * 60_000;
// A token naming a key this console does not have asks GitHub again, no more often than this: anyone can send one.
const REFETCH_MS = 60_000;
const SKEW_SECONDS = 60;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_TOKEN_CHARS = 8000;

const refused = (why) => Object.assign(new Error(why), { shown: true, status: 401 });

function part(text) {
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * @param {{fetchImpl?: typeof fetch, now?: () => number}} [deps]
 * @returns {(token: string, audience: string) => Promise<object>}  the token's claims; it throws an error with `shown`
 *   and `status` 401 for a token it does not take, and 503 when GitHub's keys could not be read
 */
export function createActionsVerifier({ fetchImpl = (...args) => fetch(...args), now = Date.now } = {}) {
  let keys = [];
  let readAt = -Infinity;
  let reading = null;

  async function read() {
    readAt = now();
    const res = await fetchImpl(ACTIONS_JWKS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.keys) || !body.keys.length) throw new Error('GitHub sent no keys');
    keys = body.keys;
  }

  async function keyFor(kid) {
    const found = () => keys.find((k) => k.kid === kid && k.kty === 'RSA');
    const stale = now() - readAt >= (found() ? KEEP_KEYS_MS : REFETCH_MS);
    if (stale) {
      reading ??= read().finally(() => { reading = null; });
    }
    try {
      await reading;
    } catch (err) {
      console.warn('actionsOidc: GitHub\'s signing keys not read', { message: String(err?.message ?? err).split('\n')[0] });
    }
    if (found()) return found();
    if (!keys.length) throw Object.assign(new Error('the console could not read GitHub\'s signing keys: try again'), { shown: true, status: 503 });
    return null;
  }

  return async function verify(token, audience) {
    const [h, p, s, rest] = String(token ?? '').split('.');
    if (!h || !p || !s || rest !== undefined || token.length > MAX_TOKEN_CHARS) throw refused('not a GitHub Actions OIDC token');
    const header = part(h);
    const claims = part(p);
    if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') throw refused('not a GitHub Actions OIDC token');
    if (claims.iss !== ACTIONS_ISSUER) throw refused('the token is not GitHub Actions\'');
    const jwk = await keyFor(header.kid);
    const ok = jwk && crypto.verify('sha256', Buffer.from(`${h}.${p}`),
      crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }), Buffer.from(s, 'base64url'));
    if (!ok) throw refused('the token\'s signature is not GitHub\'s');
    const seconds = now() / 1000;
    if (!(Number(claims.exp) + SKEW_SECONDS > seconds)) throw refused('the token has expired');
    if (Number(claims.nbf) - SKEW_SECONDS > seconds) throw refused('the token is not valid yet');
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const bare = (a) => String(a ?? '').replace(/\/+$/, '');
    if (!audiences.some((a) => bare(a) === bare(audience))) throw refused(`the token's audience is not ${bare(audience)}`);
    return claims;
  };
}
