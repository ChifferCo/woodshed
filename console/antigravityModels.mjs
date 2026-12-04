// The Antigravity CLI models New session offers, read from the Gemini API's model list with the team's Gemini key
// (`GET /v1beta/models`), so a model Google ships shows here with no change to the console. A person on their own Google
// login with no team key, or a list that cannot be read, gets the built-in list (the names agy's --model takes).
// Nothing but the key's status and a count is logged.

const UPSTREAM = 'https://generativelanguage.googleapis.com';
const FRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const TIMEOUT_MS = 8_000;
const MAX_MODELS = 40;
const MAX_BYTES = 2 * 1024 * 1024;
const SLUG_RE = /^gemini-[a-z0-9][a-z0-9._-]{0,80}$/;
// Models that are no coding agent: embeddings, pictures, speech, live audio, robotics, computer use, tuned or old ones.
const NOT_FOR_CODE = /embedding|image|tts|audio|live|robotics|computer-use|learnlm|aqa|imagen|veo|-001$|-002$|exp-/i;

export const BUILT_IN = [
  ['gemini-3.1-pro-low', 'Gemini 3.1 Pro, low reasoning'],
  ['gemini-3.1-pro-high', 'Gemini 3.1 Pro, high reasoning'],
  ['gemini-3-flash', 'Gemini 3 Flash, fastest'],
].map(([slug, name]) => ({ slug, name, description: name }));

/** A model id's version numbers, for newest-first order: gemini-3.1-pro -> [3, 1]. */
function versionOf(slug) {
  const m = /^gemini-(\d+(?:\.\d+)*)/.exec(slug);
  return m ? m[1].split('.').map(Number) : [0];
}
function newestFirst(a, b) {
  const [x, y] = [versionOf(a.slug), versionOf(b.slug)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d) return d;
  }
  // Within one version: pro, then flash, then the rest.
  const rank = (s) => (s.includes('pro') ? 0 : s.includes('flash') && !s.includes('lite') ? 1 : 2);
  return rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug);
}

/**
 * @param {unknown} body  `{models: [{name: 'models/<id>', displayName, description, supportedGenerationMethods}]}`
 * @returns {{slug: string, name: string, description: string}[]}  coding-capable Gemini models, newest first
 */
export function modelsFrom(body) {
  const listed = Array.isArray(body?.models) ? body.models : [];
  const seen = new Set();
  return listed
    .map((m) => ({ m, slug: typeof m?.name === 'string' ? m.name.replace(/^models\//, '') : '' }))
    .filter(({ m, slug }) => SLUG_RE.test(slug) && !NOT_FOR_CODE.test(slug) && !seen.has(slug) && seen.add(slug)
      && (!Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')))
    .map(({ m, slug }) => ({
      slug,
      name: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim().slice(0, 60) : slug,
      description: typeof m.description === 'string' ? m.description.trim().slice(0, 200) : '',
    }))
    .sort(newestFirst)
    .slice(0, MAX_MODELS);
}

/**
 * @param {{teamKey?: (() => Promise<string|null>)|null, fetch?: typeof fetch, upstream?: string, now?: () => number}} opts
 * @returns {{list: () => Promise<{models: ReturnType<typeof modelsFrom>, source: 'team'|'built-in', note: string|null}>}}
 */
export function createAntigravityModels({ teamKey = null, fetch: fetchImpl = globalThis.fetch, upstream = UPSTREAM, now = Date.now } = {}) {
  let kept = null; // {models, at, failedAt?, why?}
  let reading = null;

  async function read() {
    let key;
    try {
      key = teamKey ? await teamKey() : null;
    } catch (err) {
      console.warn('antigravityModels: credential not read', { message: err?.message });
      return { failed: 'the console could not read its Gemini key' };
    }
    if (!key) return { failed: 'the console has no Gemini key' };
    try {
      const answer = await fetchImpl(`${upstream}/v1beta/models?pageSize=200`, {
        headers: { 'x-goog-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
      });
      if (!answer.ok) {
        console.warn('antigravityModels: Google refused the list', { status: answer.status });
        return { failed: `Google answered ${answer.status}` };
      }
      const text = await answer.text();
      if (text.length > MAX_BYTES) throw new Error('the list is too large');
      const models = modelsFrom(JSON.parse(text));
      if (!models.length) return { failed: 'Google listed no models' };
      console.log('antigravityModels: list read', { models: models.length });
      return { models };
    } catch (err) {
      console.warn('antigravityModels: list not read', { message: err?.message });
      return { failed: 'Google could not be reached' };
    }
  }

  async function list() {
    const at = now();
    const stale = !kept?.models || at - kept.at >= FRESH_MS;
    if (stale && !(kept?.failedAt && at - kept.failedAt < RETRY_MS)) {
      reading ??= read().then((got) => {
        kept = got.models ? { models: got.models, at: now() } : { ...(kept?.models ? kept : {}), failedAt: now(), why: got.failed };
      }).finally(() => { reading = null; });
      await reading;
    }
    if (kept?.models) {
      const failedSince = kept.failedAt && kept.failedAt > kept.at;
      return { models: kept.models, source: 'team', note: failedSince ? `the list read ${new Date(kept.at).toISOString()}, since then ${kept.why}` : null };
    }
    return { models: BUILT_IN, source: 'built-in', note: `the built-in list, since ${kept?.why ?? 'the list was not read'}` };
  }

  return { list };
}
