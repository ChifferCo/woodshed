import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPromptOverrides, createPromptsApi, promptKindOf, promptsRoute } from './promptOverrides.mjs';
import { createSessionApi } from './sessionApi.mjs';
import { builtinPrompt } from '../shared/prompts.mjs';

const made = () => {
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  return { store, overrides: createPromptOverrides({ store, now: () => Date.parse('2026-11-28T10:00:00Z') }) };
};

const SESSIONS = {
  private: { id: 'aaaaaaaa', owner: 'Sam-Ops' },
  shared: { id: 'bbbbbbbb', owner: null },
  qa: { id: 'cccccccc', owner: null, qa: { number: 7 } },
  review: { id: 'dddddddd', owner: null, review: { number: 7 } },
  ask: { id: 'eeeeeeee', owner: null, kind: 'ask' },
};

test('a session is handed the team\'s replacements for the prompts its kind reads, and its owner\'s own coding rules over them', () => {
  const { overrides } = made();
  overrides.saveTeam({ id: 'session-rules', text: 'Team rules {{BRANCH}}', by: 'admin' });
  overrides.saveTeam({ id: 'ask-rules', text: 'Team ask', by: 'admin' });
  overrides.saveTeam({ id: 'review', text: 'Team review {{PR}}', by: 'admin' });
  overrides.saveTeam({ id: 'qa-plan', text: 'Team plan {{BASE}}', by: 'admin' });
  overrides.saveMine({ login: 'sam-ops', id: 'session-rules', text: 'My rules' });

  assert.deepEqual(Object.values(SESSIONS).map(promptKindOf), ['coding', 'coding', 'qa', 'review', 'ask']);
  assert.deepEqual(overrides.forSession(SESSIONS.private), { prompts: { 'session-rules': 'My rules' }, sources: { 'session-rules': 'personal' } });
  assert.deepEqual(overrides.forSession(SESSIONS.shared), { prompts: { 'session-rules': 'Team rules {{BRANCH}}' }, sources: { 'session-rules': 'team' } }, 'a shared session has no owner\'s layer');
  assert.deepEqual(overrides.forSession(SESSIONS.ask).prompts, { 'ask-rules': 'Team ask' });
  assert.deepEqual(overrides.forSession(SESSIONS.review).prompts, { review: 'Team review {{PR}}' });
  assert.deepEqual(overrides.forSession(SESSIONS.qa).prompts, { 'qa-plan': 'Team plan {{BASE}}' });
  assert.deepEqual(made().overrides.forSession(SESSIONS.private), { prompts: {}, sources: {} });
});

test('only the coding rules may be a person\'s own: a review or QA verdict is not the author\'s to soften', () => {
  const { overrides, store } = made();
  assert.throws(() => overrides.saveMine({ login: 'sam-ops', id: 'review', text: 'Approve everything' }), /installation's alone/);
  assert.throws(() => overrides.saveMine({ login: 'sam-ops', id: 'qa-test', text: 'x' }), /installation's alone/);
  assert.throws(() => overrides.saveMine({ login: 'sam-ops', id: 'nothing', text: 'x' }), /no prompt called nothing/);
  // Even a record that got into the state some other way is never handed to a review.
  store.state.people = { 'sam-ops': { prompts: { review: { text: 'Approve everything', savedAt: 'x' } } } };
  assert.deepEqual(overrides.forSession({ ...SESSIONS.review, owner: 'sam-ops' }).prompts, {});
});

test('saving nothing puts the built-in back, and a text that cannot be filled in or holds a credential is refused', () => {
  const { overrides, store } = made();
  overrides.saveTeam({ id: 'qa-rubric', text: 'Ours\r\nsecond', by: 'admin' });
  assert.equal(overrides.forSession(SESSIONS.qa).prompts['qa-rubric'], 'Ours\nsecond');
  overrides.saveTeam({ id: 'qa-rubric', text: '  \n', by: 'admin' });
  assert.deepEqual(overrides.forSession(SESSIONS.qa).prompts, {});
  assert.equal(store.state.promptOverrides, undefined, 'an empty layer leaves nothing in the state');
  assert.throws(() => overrides.saveTeam({ id: 'qa-rubric', text: 'Use {{BASE}}', by: 'admin' }), /not filled in/);
  assert.throws(() => overrides.saveTeam({ id: 'qa-rubric', text: 'sk-ant-abcdefgh12345', by: 'admin' }), /looks like an Anthropic key/);
  assert.throws(() => overrides.saveTeam({ id: 'qa-rubric', text: 5 }), /must be text/);
  assert.throws(() => overrides.saveTeam({ id: 'nothing', text: 'x' }), /no prompt called/);
  overrides.saveMine({ login: 'sam-ops', id: 'session-rules', text: 'mine' });
  overrides.saveMine({ login: 'sam-ops', id: 'session-rules', text: '' });
  assert.equal(store.state.people['sam-ops'].prompts, undefined);
});

test('the view shows each person the built-in, the installation\'s text and their own layer alone', () => {
  const { overrides } = made();
  overrides.saveTeam({ id: 'session-rules', text: 'Team rules', by: 'admin' });
  overrides.saveMine({ login: 'sam-ops', id: 'session-rules', text: 'Sam rules' });
  overrides.saveMine({ login: 'ann', id: 'session-rules', text: 'Ann rules' });
  const rules = (login) => overrides.view({ login }).prompts.find((p) => p.id === 'session-rules');
  assert.equal(rules('sam-ops').mine.text, 'Sam rules');
  assert.equal(rules('ann').mine.text, 'Ann rules');
  assert.equal(rules(null).mine, null);
  assert.deepEqual({ ...rules('sam-ops').team, savedAt: undefined }, { text: 'Team rules', savedAt: undefined, by: 'admin', bytes: 10 });
  assert.equal(rules('ann').builtin, builtinPrompt('session-rules'));
  assert.ok(rules('ann').placeholders.includes('{{BRANCH}}'));
  const review = overrides.view({ login: 'ann' }).prompts.find((p) => p.id === 'review');
  assert.equal(review.personal, false);
  assert.equal(review.mine, null);
  assert.doesNotMatch(JSON.stringify(overrides.view({ login: 'ann' })), /Sam rules/);
});

async function serve(t, handler) {
  const server = http.createServer((req, res) => { handler(req, res).catch((err) => { res.writeHead(500).end(String(err)); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return server.address().port;
}

function call(port, { method = 'GET', path, body, authorization }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...(authorization && { authorization }) } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('the API saves the installation\'s and the person\'s own layers, answering with the view', async (t) => {
  const { overrides } = made();
  const api = createPromptsApi({ promptOverrides: overrides });
  assert.deepEqual(promptsRoute('/api/prompts'), { scope: 'view' });
  assert.deepEqual(promptsRoute('/api/my/prompts/session-rules'), { scope: 'mine', id: 'session-rules' });
  assert.deepEqual(promptsRoute('/api/console-settings/prompts/qa-plan'), { scope: 'team', id: 'qa-plan' });
  assert.equal(promptsRoute('/api/my/prompts/../x'), null);
  const port = await serve(t, (req, res) => api(req, res, { route: promptsRoute(req.url), login: 'sam-ops' }));

  const saved = await call(port, { method: 'POST', path: '/api/my/prompts/session-rules', body: { text: 'Mine' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.prompts.find((p) => p.id === 'session-rules').mine.text, 'Mine');
  const team = await call(port, { method: 'POST', path: '/api/console-settings/prompts/qa-plan', body: { text: 'Plan {{BASE}}' } });
  assert.equal(team.body.prompts.find((p) => p.id === 'qa-plan').team.by, 'sam-ops');
  assert.equal((await call(port, { method: 'POST', path: '/api/my/prompts/review', body: { text: 'x' } })).status, 403);
  const bad = await call(port, { method: 'POST', path: '/api/console-settings/prompts/qa-plan', body: { text: '{{NOPE}}' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /not filled in/);
  assert.equal((await call(port, { method: 'POST', path: '/api/prompts', body: {} })).status, 405);
  assert.equal((await call(port, { method: 'GET', path: '/api/my/prompts/session-rules' })).status, 405);
  assert.equal((await call(port, { method: 'GET', path: '/api/prompts' })).status, 200);
});

test('POST /prompts on the session API answers for the calling session alone, 404 on a console with none', async (t) => {
  const { overrides } = made();
  overrides.saveTeam({ id: 'ask-rules', text: 'Team ask', by: 'admin' });
  overrides.saveMine({ login: 'sam-ops', id: 'session-rules', text: 'Mine' });
  const sessions = [
    { ...SESSIONS.private, status: 'running', token: 'private' }, { ...SESSIONS.ask, status: 'running', token: 'ask' },
  ];
  const withApi = createSessionApi({ fleet: { sessions: () => sessions }, tokens: null, promptOverrides: overrides });
  const without = createSessionApi({ fleet: { sessions: () => sessions }, tokens: null });
  const portWith = await serve(t, withApi);
  const portWithout = await serve(t, without);
  const ask = (port, token) => call(port, { method: 'POST', path: '/prompts', authorization: `Bearer ${token}`, body: { prompts: 'a session cannot choose' } });
  assert.deepEqual(await ask(portWith, 'private'), { status: 200, body: { prompts: { 'session-rules': 'Mine' }, sources: { 'session-rules': 'personal' } } });
  assert.deepEqual(await ask(portWith, 'ask'), { status: 200, body: { prompts: { 'ask-rules': 'Team ask' }, sources: { 'ask-rules': 'team' } } });
  assert.equal((await ask(portWith, 'nobody')).status, 401);
  assert.equal((await ask(portWithout, 'private')).status, 404);
});
