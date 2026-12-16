import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createReviewAgents, bestChoice, opencodeReviewCredential, ownReviewCredential } from './reviewAgents.mjs';

const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
const NOW = Date.parse('2026-11-18T10:00:00Z');
const FUTURE = NOW / 1000 + 7 * 86400;
const SIGN_INS = {
  ana: JSON.stringify({ tokens: { access_token: jwt(FUTURE), account_id: 'acct-ana' } }),
  cy: 'sk-cy',
  old: JSON.stringify({ tokens: { access_token: jwt(NOW / 1000 - 60), account_id: 'acct-old' } }),
};

/**
 * @param {{team?: {claude: boolean, codex: boolean}, claudeOwn?: string[], codexOwn?: string[], choices?: Record<string, string>}} opts
 */
// Grok Build and OpenCode sign-ins, each made up: an xAI key, a login, an expired login, and OpenCode's auth.json.
const AGENT_SIGN_INS = {
  grok: {
    gil: 'xai-made-up-key-0123456789',
    lou: JSON.stringify({ 'https://auth.x.ai::made-up': { key: 'made-up-access', refresh_token: 'made-up-refresh', expires_at: '2026-11-18T12:00:00Z' } }),
    old: JSON.stringify({ 'https://auth.x.ai::made-up': { key: 'made-up-access', refresh_token: 'made-up-refresh', expires_at: '2026-11-18T09:00:00Z' } }),
  },
  opencode: {
    gil: JSON.stringify({ openai: { type: 'api', key: 'sk-made-up-openai' }, anthropic: { type: 'api', key: 'sk-ant-made-up' } }),
    oau: JSON.stringify({ anthropic: { type: 'oauth', access: 'made-up', refresh: 'made-up', expires: 0 }, 'github-copilot': { type: 'oauth', access: 'x', refresh: 'y', expires: 0 } }),
  },
};

function setup({ team = { claude: true, codex: true }, claudeOwn = [], codexOwn = [], agentOwn = {}, choices = {}, legacy = [], keysFail = false, agentAuthFails = false, models = {} } = {}) {
  const userSettings = {
    reviewAgents: (login) => choices[login] ?? null,
    reviewModels: (login) => models[login] ?? {},
    usesOwnTokenForShared: (login) => claudeOwn.includes(login),
    usesOwnCodexForReviews: (login) => codexOwn.includes(login),
    codexAuth: async (login) => SIGN_INS[login] ?? null,
    usesOwnAgentForReviews: (login, id) => (agentOwn[id] ?? []).includes(login),
    usesExpandedReviewDefault: (login) => !legacy.includes(login),
    agentAuth: async (login, id) => { if (agentAuthFails) throw new Error('Secrets Manager timed out'); return AGENT_SIGN_INS[id]?.[login] ?? null; },
  };
  const connected = async () => { if (keysFail) throw new Error('Secrets Manager timed out'); return { ...team }; };
  return createReviewAgents({ userSettings, connected, now: () => NOW });
}

test('the default is every reviewer that can run', () => {
  assert.equal(bestChoice({ claude: true, codex: true }), 'both');
  assert.equal(bestChoice({ claude: true, codex: false }), 'claude');
  assert.equal(bestChoice({ claude: false, codex: true }), 'codex');
  assert.equal(bestChoice({ claude: false, codex: false }), 'none');
  assert.equal(bestChoice({ claude: true, codex: true, grok: true, opencode: true }), 'claude+codex+grok+opencode');
  assert.equal(bestChoice({ claude: true, codex: false, grok: true }), 'claude+grok');
  assert.equal(bestChoice({ grok: true, opencode: true }), 'grok+opencode');
  assert.equal(bestChoice({}), 'none');
  assert.equal(bestChoice({ claude: true, codex: true, grok: true, opencode: true }, { expanded: false }), 'both', 'the previous default is Claude Code and Codex');
  assert.equal(bestChoice({ grok: true }, { expanded: false }), 'none');
});

test('with no choice saved, a review runs both when the team keys can, on the team keys', async () => {
  const agents = setup();
  assert.deepEqual(await agents.forReview({ login: 'bo' }), { agents: ['claude', 'codex'], choice: null, leftOut: [], codexLogin: null, codexVia: 'key', why: null, keysUnread: false, expanded: true });
});

test('each choice runs what it says: none, Claude Code, Codex or both', async () => {
  const agents = setup({ choices: { a: 'none', b: 'claude', c: 'codex', d: 'both' } });
  assert.deepEqual((await agents.forReview({ login: 'a' })).agents, []);
  assert.deepEqual((await agents.forReview({ login: 'b' })).agents, ['claude']);
  assert.deepEqual((await agents.forReview({ login: 'c' })).agents, ['codex']);
  assert.deepEqual((await agents.forReview({ login: 'd' })).agents, ['claude', 'codex']);
});

test('what is offered follows the tokens: the team keys, or the person\'s own sign-ins', async () => {
  const none = setup({ team: { claude: false, codex: false } });
  const nothing = { claude: false, codex: false, grok: false, opencode: false, antigravity: false };
  assert.deepEqual(await none.options('bo'), { available: nothing, own: nothing, ownWhy: { grok: null, opencode: null }, best: 'none', expanded: true });
  const own = setup({ team: { claude: false, codex: false }, claudeOwn: ['ana'], codexOwn: ['ana'] });
  assert.deepEqual(await own.options('ana'), { available: { ...nothing, claude: true, codex: true }, own: { ...nothing, claude: true, codex: true }, ownWhy: { grok: null, opencode: null }, best: 'both', expanded: true });
  assert.equal((await own.options('bo')).best, 'none', 'someone else\'s sign-ins are not theirs');
  const claudeTeam = setup({ team: { claude: true, codex: false } });
  assert.equal((await claudeTeam.options('bo')).best, 'claude');
  const expired = setup({ team: { claude: false, codex: false }, codexOwn: ['old'] });
  assert.deepEqual((await expired.options('old')).available, { claude: false, codex: false, grok: false, opencode: false, antigravity: false }, 'an expired login runs nothing');
});

test('with nothing to run a review on, the default is no review', async () => {
  const agents = setup({ team: { claude: false, codex: false } });
  assert.deepEqual(await agents.forReview({ login: 'bo' }), { agents: [], choice: null, leftOut: [], codexLogin: null, codexVia: null, why: null, keysUnread: false, expanded: true });
});

test('a choice that cannot run now keeps what of it can, else falls back to the most there is, and says why', async () => {
  const agents = setup({ team: { claude: true, codex: false }, choices: { a: 'both', b: 'codex' } });
  const a = await agents.forReview({ login: 'a' });
  assert.deepEqual(a.agents, ['claude']);
  assert.match(a.why, /the author chose both, which this console cannot run now/);
  const b = await agents.forReview({ login: 'b' });
  assert.deepEqual(b.agents, ['claude'], 'Codex alone cannot run: the most there is');
  assert.match(b.why, /chose codex/);
});

test('Codex runs on the author\'s own sign-in when they use it for reviews, as it is, and on the team key otherwise', async () => {
  const agents = setup({ team: { claude: true, codex: true }, codexOwn: ['ana', 'cy'] });
  assert.deepEqual(await agents.forReview({ login: 'ana' }), { agents: ['claude', 'codex'], choice: null, leftOut: [], codexLogin: 'ana', codexVia: 'chatgpt', codexAccount: 'acct-ana', why: null, keysUnread: false, expanded: true });
  assert.deepEqual(await agents.forReview({ login: 'cy' }), { agents: ['claude', 'codex'], choice: null, leftOut: [], codexLogin: 'cy', codexVia: 'key', why: null, keysUnread: false, expanded: true });
  assert.deepEqual(await agents.forReview({ login: null }), { agents: ['claude', 'codex'], choice: null, leftOut: [], codexLogin: null, codexVia: 'key', why: null, keysUnread: false, expanded: true }, 'nobody\'s own');
});

test('an author whose saved ChatGPT access token ran out gets Codex on the team key, and is told why', async () => {
  const agents = setup({ codexOwn: ['old'] });
  const r = await agents.forReview({ login: 'old' });
  assert.deepEqual([r.agents, r.codexLogin, r.codexVia], [['claude', 'codex'], null, 'key']);
  assert.match(r.why, /out of date in the console \(the login itself may still work\)/);
  assert.equal(r.codexTeamKey, true, 'the review says Codex ran on the team key in place of their sign-in');
  assert.equal((await setup({ codexOwn: ['ana'] }).forReview({ login: 'ana' })).codexTeamKey, undefined, 'not on their own usable login');
  assert.equal((await setup().forReview({ login: 'old' })).codexTeamKey, undefined, 'not for someone with it off for reviews, or none saved');
  assert.equal((await setup({ codexOwn: ['old'], choices: { old: 'claude' } }).forReview({ login: 'old' })).codexTeamKey, undefined, 'not when Codex does not review');
});

test('nobody\'s own choice or sign-in counts for a review with no login: the team keys decide', async () => {
  const agents = setup({ team: { claude: false, codex: true }, choices: { ana: 'none' } });
  assert.deepEqual((await agents.forReview({ login: null })).agents, ['codex']);
});

test('team keys that could not be read are said so, and are not taken for no keys', async () => {
  const unread = await setup({ keysFail: true }).forReview({ login: 'bo' });
  assert.deepEqual([unread.agents, unread.keysUnread], [[], true]);
  assert.match(unread.why, /the team keys could not be read: Secrets Manager timed out/);
  const own = await setup({ keysFail: true, claudeOwn: ['ana'] }).forReview({ login: 'ana' });
  assert.deepEqual([own.agents, own.keysUnread], [['claude'], true], 'the author\'s own sign-in still runs');
});

test('an author\'s own Codex sign-in that could not be read is said so too, and is not taken for none', async () => {
  const userSettings = {
    reviewAgents: () => null, usesOwnTokenForShared: () => false, usesOwnCodexForReviews: () => true,
    codexAuth: async () => { throw new Error('Secrets Manager timed out'); },
  };
  const agents = createReviewAgents({ userSettings, connected: async () => ({ claude: false, codex: false }), now: () => NOW });
  const r = await agents.forReview({ login: 'ana' });
  assert.deepEqual([r.agents, r.keysUnread], [[], true]);
  assert.match(r.why, /the author's Codex sign-in could not be read: Secrets Manager timed out/);
});

test('a choice is saved as a preset\'s name or the reviewers joined with +, and anything else is none at all', async () => {
  const agents = setup({ agentOwn: { grok: ['gil'], opencode: ['gil'] }, choices: { gil: 'claude+grok+opencode', bad: 'grok+grok', odd: 'claude+mystery' } });
  const r = await agents.forReview({ login: 'gil' });
  assert.deepEqual([r.agents, r.choice, r.why], [['claude', 'grok', 'opencode'], 'claude+grok+opencode', null]);
  assert.deepEqual(r.ownSignIns, { grok: { login: 'gil', via: 'key' }, opencode: { login: 'gil', provider: 'anthropic' } }, 'the credential itself is never in what the review records');
  assert.equal((await agents.forReview({ login: 'bad' })).choice, null, 'an id twice is not a choice: the default runs');
  assert.equal((await agents.forReview({ login: 'odd' })).choice, null);
});

test('with no choice saved, a review runs every reviewer that can, Grok Build and OpenCode included', async () => {
  const agents = setup({ agentOwn: { grok: ['gil'], opencode: ['gil'] } });
  const r = await agents.forReview({ login: 'gil' });
  assert.deepEqual([r.agents, r.choice, r.why], [['claude', 'codex', 'grok', 'opencode'], null, null]);
  assert.deepEqual(r.ownSignIns, { grok: { login: 'gil', via: 'key' }, opencode: { login: 'gil', provider: 'anthropic' } });
  assert.equal((await agents.options('gil')).best, 'claude+codex+grok+opencode');
  const picked = setup({ agentOwn: { grok: ['gil'], opencode: ['gil'] }, choices: { gil: 'both' } });
  assert.deepEqual((await picked.forReview({ login: 'gil' })).agents, ['claude', 'codex'], 'a saved choice still leaves them out');
  const dead = setup({ team: { claude: true, codex: false }, agentOwn: { grok: ['gil'] }, choices: { gil: 'codex' } });
  const fell = await dead.forReview({ login: 'gil' });
  assert.deepEqual(fell.agents, ['claude', 'grok'], 'none of the saved choice can run: the default runs, and Grok Build is in it');
  assert.match(fell.why, /the author chose codex, which this console cannot run now/);
  const grokOnly = setup({ team: { claude: false, codex: false }, agentOwn: { grok: ['gil'] } });
  assert.deepEqual([(await grokOnly.forReview({ login: 'gil' })).agents, (await grokOnly.options('gil')).best], [['grok'], 'grok']);
});

test('a Grok Build or OpenCode sign-in saved before the wider default stays out until that default is accepted', async () => {
  const agents = setup({ agentOwn: { grok: ['gil'], opencode: ['gil'] }, legacy: ['gil'] });
  const r = await agents.forReview({ login: 'gil' });
  assert.deepEqual([r.agents, r.ownSignIns, r.choice, r.expanded], [['claude', 'codex'], undefined, null, false]);
  assert.deepEqual([(await agents.options('gil')).best, (await agents.options('gil')).expanded], ['both', false]);
  const picked = setup({ agentOwn: { grok: ['gil'] }, choices: { gil: 'claude+grok' }, legacy: ['gil'] });
  assert.deepEqual((await picked.forReview({ login: 'gil' })).agents, ['claude', 'grok'], 'a saved choice that names Grok Build still runs it');
  const dead = setup({ team: { claude: true, codex: false }, agentOwn: { grok: ['gil'] }, choices: { gil: 'codex' }, legacy: ['gil'] });
  const fell = await dead.forReview({ login: 'gil' });
  assert.deepEqual([fell.agents, fell.expanded], [['claude'], false], 'a saved choice that cannot run falls back to Claude Code, not Grok Build');
  assert.match(fell.why, /the author chose codex/);
});

test('Grok Build reviews on the author\'s key or unexpired login, and is left out, saying why, when it cannot', async () => {
  const agents = setup({ team: { claude: true, codex: false }, agentOwn: { grok: ['gil', 'lou', 'old'] }, choices: { gil: 'claude+grok', lou: 'grok', old: 'claude+grok', off: 'claude+grok', none: 'grok' } });
  assert.deepEqual((await agents.forReview({ login: 'lou' })).ownSignIns, { grok: { login: 'lou', via: 'login' } });
  const old = await agents.forReview({ login: 'old' });
  assert.deepEqual([old.agents, old.ownSignIns], [['claude'], undefined]);
  assert.match(old.why, /the author chose claude\+grok, which this console cannot run now; Grok Build left out: the author's saved Grok Build login has expired/);
  assert.deepEqual(old.leftOut, [{ agent: 'grok' }]);
  assert.equal(old.keysUnread, false, 'an expired login is no failure to read');
  const off = await agents.forReview({ login: 'off' });
  assert.match(off.why, /Grok Build left out: the author has no Grok Build sign-in on for reviews/);
  assert.deepEqual(off.leftOut, [{ agent: 'grok' }]);
  const alone = await agents.forReview({ login: 'none' });
  assert.deepEqual(alone.agents, ['claude'], 'Grok Build alone cannot run: the most there is');
  assert.deepEqual((await agents.options('old')).ownWhy, { grok: 'the author\'s saved Grok Build login has expired', opencode: null });
});

test('a review of nobody\'s own pull request never runs Grok Build or OpenCode', async () => {
  const agents = setup({ agentOwn: { grok: ['gil'] }, choices: { gil: 'grok' } });
  const r = await agents.forReview({ login: null });
  assert.deepEqual([r.agents, r.ownSignIns], [['claude', 'codex'], undefined]);
});

test('OpenCode reviews only on an API key of a provider the proxy forwards, never a login', () => {
  assert.deepEqual(opencodeReviewCredential(AGENT_SIGN_INS.opencode.gil), { provider: 'anthropic', key: 'sk-ant-made-up' }, 'Anthropic first');
  assert.deepEqual(opencodeReviewCredential(JSON.stringify({ openai: { type: 'api', key: 'sk-made-up-openai' } })), { provider: 'openai', key: 'sk-made-up-openai' });
  assert.equal(opencodeReviewCredential(AGENT_SIGN_INS.opencode.oau), null);
  assert.equal(opencodeReviewCredential(JSON.stringify({ openrouter: { type: 'api', key: 'sk-or-made-up' } })), null, 'a provider the proxy does not know');
  assert.equal(opencodeReviewCredential(JSON.stringify({ openai: { type: 'api', key: 'has a space' } })), null, 'never a key a header cannot carry');
  assert.equal(opencodeReviewCredential('{not json'), null);
  assert.match(ownReviewCredential('opencode', AGENT_SIGN_INS.opencode.oau).why, /no API key of anthropic or openai/);
  assert.match(ownReviewCredential('grok', null).why, /no Grok Build sign-in saved/);
});

test('a review never runs on a Grok login that does not say when it expires, though a key needs no expiry', () => {
  const now = Date.parse('2026-11-18T10:00:00Z');
  const entry = (extra) => JSON.stringify({ 'https://auth.x.ai::made-up': { key: 'made-up-access', refresh_token: 'made-up-refresh', ...extra } });
  for (const extra of [{}, { expires_at: 1800000000 }, { expires_at: null }]) {
    assert.match(ownReviewCredential('grok', entry(extra), now).why, /does not say when it expires/, JSON.stringify(extra));
  }
  assert.match(ownReviewCredential('grok', entry({ expires_at: 'soon' }), now).why, /has expired/);
  assert.equal(ownReviewCredential('grok', entry({ expires_at: '2026-11-18T12:00:00Z' }), now).via, 'login');
  assert.equal(ownReviewCredential('grok', 'xai-made-up-key-0123456789', now).via, 'key');
});

test('an author\'s Grok Build or OpenCode sign-in that could not be read is said so, and is not taken for none', async () => {
  const agents = setup({ team: { claude: false, codex: false }, agentOwn: { grok: ['gil'] }, choices: { gil: 'grok' }, agentAuthFails: true });
  const r = await agents.forReview({ login: 'gil' });
  assert.deepEqual([r.agents, r.keysUnread], [[], true]);
  assert.match(r.why, /the author's Grok Build sign-in could not be read: Secrets Manager timed out/);
});

test('a review carries the author\'s model picks for the reviewers that run, and none for a default', async () => {
  const agents = setup({ team: { claude: true, codex: true }, choices: { ana: 'claude+codex' }, models: { ana: { claude: 'sonnet', codex: 'gpt-5.5' }, bo: { claude: 'haiku' } } });
  assert.deepEqual((await agents.forReview({ login: 'ana' })).models, { claude: 'sonnet', codex: 'gpt-5.5' });
  assert.deepEqual((await agents.forReview({ login: 'bo' })).models, { claude: 'haiku' }, 'Codex has no pick, so it runs on its default');
  assert.equal('models' in (await agents.forReview({ login: 'cy' })), false, 'no picks, no models');
  assert.equal('models' in (await agents.forReview({ login: null })), false, 'nobody\'s own pick counts for a review with no login');
  const codexOnly = setup({ team: { claude: true, codex: true }, choices: { ana: 'codex' }, models: { ana: { claude: 'sonnet', codex: 'gpt-5.5' } } });
  assert.deepEqual((await codexOnly.forReview({ login: 'ana' })).models, { codex: 'gpt-5.5' }, 'a pick for a reviewer that does not run is left out');
});

test('an expired Grok login is refreshed before Grok Build is left out of a review, and says why when it cannot be', async () => {
  const fresh = JSON.stringify({ 'https://auth.x.ai::made-up': { key: 'made-up-new-access', refresh_token: 'made-up-new-refresh', expires_at: '2026-11-18T13:00:00Z' } });
  const asked = [];
  const make = (answer) => createReviewAgents({
    connected: async () => ({ claude: true, codex: true }),
    userSettings: {
      reviewAgents: () => 'claude+grok', usesOwnTokenForShared: () => false, usesOwnCodexForReviews: () => false, usesExpandedReviewDefault: () => true,
      usesOwnAgentForReviews: (login, id) => id === 'grok' && login === 'old',
      agentAuth: async () => { throw new Error('read through the refresher alone'); },
    },
    grokLogin: { fresh: async (login) => { asked.push(login); return answer; } },
    now: () => NOW,
  });
  const ok = await make({ saved: fresh, state: 'refreshed', why: null }).forReview({ login: 'old' });
  assert.deepEqual(ok.agents, ['claude', 'grok']);
  assert.deepEqual(ok.ownSignIns, { grok: { login: 'old', via: 'login' } });
  assert.deepEqual(asked, ['old']);
  const held = await make({ saved: AGENT_SIGN_INS.grok.old, state: 'expired', why: 'the author\'s saved Grok Build login has expired, and a Grok session of the author\'s is running: it refreshes the login when it stops' }).forReview({ login: 'old' });
  assert.deepEqual(held.agents, ['claude']);
  assert.match(held.why, /Grok Build left out: the author's saved Grok Build login has expired, and a Grok session of the author's is running/);
});

test('Antigravity CLI reviews on the team Gemini key alone, and joins the default only while the console has one', async () => {
  const without = setup({ team: { claude: true, codex: true } });
  assert.equal((await without.options('bo')).available.antigravity, false);
  assert.deepEqual((await without.forReview({ login: 'bo' })).agents, ['claude', 'codex']);
  const withKey = setup({ team: { claude: true, codex: true, antigravity: true } });
  assert.equal((await withKey.options('bo')).available.antigravity, true);
  assert.equal((await withKey.options('bo')).own.antigravity, false, 'no own login unless the author turned it on');
  const run = await withKey.forReview({ login: 'bo' });
  assert.deepEqual(run.agents, ['claude', 'codex', 'antigravity']);
  assert.equal(run.ownSignIns, undefined, 'no sign-in of the author\'s is used');
  // A choice that names it with no key left falls back, and says so.
  const chosen = setup({ team: { claude: true, codex: false }, choices: { a: 'claude+antigravity' } });
  const left = await chosen.forReview({ login: 'a' });
  assert.deepEqual(left.agents, ['claude']);
  assert.deepEqual(left.leftOut, [{ agent: 'antigravity' }]);
});

test('Antigravity CLI reviews on the author\'s own Google login only when they turned it on, and then without a team key too', async () => {
  const on = setup({ team: { claude: true, codex: true }, agentOwn: { antigravity: ['bo'] } });
  assert.equal((await on.options('bo')).own.antigravity, true);
  assert.equal((await on.options('bo')).available.antigravity, true, 'their login is enough, with no team Gemini key');
  const run = await on.forReview({ login: 'bo' });
  assert.deepEqual(run.agents, ['claude', 'codex', 'antigravity']);
  assert.deepEqual(run.ownSignIns, { antigravity: { login: 'bo' } }, 'only whose login: the session is handed it by the console');
  // Someone else's pull request, or a choice that leaves it out, does not use it.
  assert.equal((await on.forReview({ login: 'cy' })).ownSignIns, undefined);
  const left = setup({ team: { claude: true, codex: true }, agentOwn: { antigravity: ['bo'] }, choices: { bo: 'claude' } });
  assert.equal((await left.forReview({ login: 'bo' })).ownSignIns, undefined);
  // On the team key as well, their own login still wins.
  const both = setup({ team: { claude: true, codex: true, antigravity: true }, agentOwn: { antigravity: ['bo'] } });
  assert.deepEqual((await both.forReview({ login: 'bo' })).ownSignIns, { antigravity: { login: 'bo' } });
});
