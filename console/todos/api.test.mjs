import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTodos } from './store.mjs';
import { createTodosApi, todosRoute } from './api.mjs';

function setup({ startSession = null } = {}) {
  const todos = createTodos({ state: {}, save() {} });
  const sessions = { aaaa1111: { id: 'aaaa1111', title: 'Fix it', status: 'running', owner: 'mia' } };
  const api = createTodosApi({
    todos,
    sessionView: (id, login) => (sessions[id]?.owner === login ? { id, title: sessions[id].title, status: sessions[id].status } : null),
    startSession,
    readJson: async (req) => (req.body === undefined ? {} : req.body),
    reply: (res, code, body) => { res.answer = { code, body }; },
  });
  const ask = async (login, method, path, body) => {
    const route = todosRoute(path.split('?')[0]);
    assert.ok(route, `${path} is a todos route`);
    const res = {};
    await api.handle({ req: { method, url: path, body }, res, route, login });
    return res.answer;
  };
  return { todos, ask };
}

test('the routes it answers, and none other', () => {
  assert.deepEqual(todosRoute('/api/my/todos'), { id: null, action: null });
  assert.deepEqual(todosRoute('/api/my/todos/0a1b2c3d/hand-over'), { id: '0a1b2c3d', action: 'hand-over' });
  assert.deepEqual(todosRoute('/api/my/todos/0a1b2c3d/links/remove'), { id: '0a1b2c3d', action: 'links/remove' });
  assert.equal(todosRoute('/api/my/todos/../x'), null);
  assert.equal(todosRoute('/api/my/todos/0a1b2c3d/delete'), null);
  assert.equal(todosRoute('/api/my/todosx'), null);
});

test('a person adds, changes, hands over and finishes a todo through the routes', async () => {
  const { ask, todos } = setup();
  const added = await ask('mia', 'POST', '/api/my/todos', { title: 'Rotate the key', links: ['https://github.com/acme/web/issues/12'] });
  assert.equal(added.code, 201);
  assert.equal(added.body.links[0].kind, 'github');
  const id = added.body.id;

  assert.equal((await ask('mia', 'GET', '/api/my/todos')).body.todos.length, 1);
  assert.equal((await ask('sam', 'GET', '/api/my/todos')).body.todos.length, 0);
  assert.equal((await ask('sam', 'GET', `/api/my/todos/${id}`)).code, 404);

  assert.equal((await ask('mia', 'POST', `/api/my/todos/${id}`, { steps: ['Make it', 'Save it'] })).body.steps.length, 2);
  assert.equal((await ask('mia', 'POST', `/api/my/todos/${id}/links`, { url: 'nope' })).code, 400);
  todos.linkSession(id, 'mia', 'aaaa1111');
  const read = await ask('mia', 'GET', `/api/my/todos/${id}`);
  assert.deepEqual(read.body.sessionViews, [{ id: 'aaaa1111', title: 'Fix it', status: 'running' }]);

  const handed = await ask('mia', 'POST', `/api/my/todos/${id}/hand-over`, { to: 'sam', note: 'yours' });
  assert.equal(handed.body.owner, 'sam');
  assert.deepEqual((await ask('sam', 'GET', `/api/my/todos/${id}`)).body.sessionViews, [], 'sam cannot see mia\'s session');
  assert.equal((await ask('mia', 'GET', `/api/my/todos/${id}`)).code, 404, 'no longer mia\'s');
  assert.equal((await ask('sam', 'POST', `/api/my/todos/${id}/done`, { done: true })).body.doneBy, 'sam');
  assert.equal((await ask('sam', 'POST', `/api/my/todos/${id}/remove`, {})).body.removed, id);
});

test('start is refused where the console cannot start one, and answers with the start\'s own answer', async () => {
  const none = setup();
  const t = await none.ask('mia', 'POST', '/api/my/todos', { title: 'x' });
  assert.equal((await none.ask('mia', 'POST', `/api/my/todos/${t.body.id}/start`, {})).code, 404);

  const seen = [];
  const withStart = setup({ startSession: async (login, todo, body) => { seen.push([login, todo.id, body.agent]); return { status: 201, body: { id: 'bbbb2222' } }; } });
  const u = await withStart.ask('mia', 'POST', '/api/my/todos', { title: 'y' });
  const started = await withStart.ask('mia', 'POST', `/api/my/todos/${u.body.id}/start`, { agent: 'claude' });
  assert.deepEqual(started, { code: 201, body: { id: 'bbbb2222' } });
  assert.deepEqual(seen, [['mia', u.body.id, 'claude']]);
});

test('a handle typed for an owner or a hand-over is kept as People has it, and one People lacks is refused', async () => {
  const todos = createTodos({ state: {}, save() {} });
  const people = ['Mia-Dev', 'sam'];
  const api = createTodosApi({
    todos, personLogin: (typed) => people.find((p) => p.toLowerCase() === typed.toLowerCase()) ?? null,
    readJson: async (req) => req.body ?? {}, reply: (res, code, body) => { res.answer = { code, body }; },
  });
  const ask = async (login, path, body) => {
    const res = {};
    await api.handle({ req: { method: 'POST', url: path, body }, res, route: todosRoute(path), login });
    return res.answer;
  };
  const added = await ask('sam', '/api/my/todos', { title: 'For Mia', owner: '@mia-dev' });
  assert.equal(added.body.owner, 'Mia-Dev');
  assert.equal(todos.list('Mia-Dev').length, 1, 'Mia sees it');
  assert.match((await ask('sam', '/api/my/todos', { title: 'x', owner: 'nobody-here' })).body.error, /not on this console's People list/);
  const mine = await ask('sam', '/api/my/todos', { title: 'Mine' });
  assert.equal((await ask('sam', `/api/my/todos/${mine.body.id}/hand-over`, { to: 'MIA-DEV' })).body.owner, 'Mia-Dev');
  assert.match((await ask('Mia-Dev', `/api/my/todos/${mine.body.id}/hand-over`, { to: null })).body.error, /GitHub handle/, 'never to the team');
});

test('a todo handed over shows only the sessions its new owner may open, by id too', async () => {
  const { ask, todos } = setup();
  const t = await ask('mia', 'POST', '/api/my/todos', { title: 'Mia\'s first' });
  todos.linkSession(t.body.id, 'mia', 'aaaa1111');
  const forMia = (await ask('mia', 'GET', `/api/my/todos/${t.body.id}`)).body;
  assert.deepEqual(forMia.sessions, ['aaaa1111']);
  await ask('mia', 'POST', `/api/my/todos/${t.body.id}/hand-over`, { to: 'sam' });
  const forSam = (await ask('sam', 'GET', `/api/my/todos/${t.body.id}`)).body;
  assert.deepEqual([forSam.sessions, forSam.sessionViews], [[], []], 'mia\'s private session is not sam\'s to know of');
  assert.ok(!JSON.stringify(forSam).includes('aaaa1111'));
  assert.equal(forSam.tickedPrs, undefined);
});

test('starting a session on a todo handed over answers with the todo as its new owner may see it', async () => {
  const todos = createTodos({ state: {}, save() {} });
  const owners = { aaaa1111: 'mia', bbbb2222: 'sam' };
  const api = createTodosApi({
    todos,
    sessionView: (id, login) => (owners[id] === login ? { id, title: 'x', status: 'running' } : null),
    startSession: async (login, todo) => ({ status: 201, body: { session: { id: 'bbbb2222' }, todo: todos.linkSession(todo.id, login, 'bbbb2222') } }),
    readJson: async (req) => req.body ?? {}, reply: (res, code, body) => { res.answer = { code, body }; },
  });
  const t = todos.add({ by: 'mia', title: 'Mia\'s, then sam\'s' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  todos.setDone(t.id, null, true, { system: true, why: 'its session\'s pull request merged', prs: ['https://github.com/acme/api/pull/7'] });
  todos.setDone(t.id, 'mia', false);
  todos.handOver(t.id, 'mia', 'sam');
  const res = {};
  const path = `/api/my/todos/${t.id}/start`;
  await api.handle({ req: { method: 'POST', url: path, body: {} }, res, route: todosRoute(path), login: 'sam' });
  assert.equal(res.answer.code, 201);
  assert.deepEqual(res.answer.body.todo.sessions, ['bbbb2222']);
  assert.ok(!JSON.stringify(res.answer.body).includes('aaaa1111'), 'mia\'s private session is not in sam\'s answer');
  assert.ok(!JSON.stringify(res.answer.body).includes('pull/7'), 'nor the pull request that ticked it');
});

test('a body that is not a JSON object is answered with a 400, never left waiting', async () => {
  const { ask } = setup();
  for (const body of [null, [], 'text', 3]) {
    const answer = await ask('mia', 'POST', '/api/my/todos', body);
    assert.deepEqual(answer, { code: 400, body: { error: 'the body is a JSON object' } }, JSON.stringify(body));
  }
});

test('the routes answer only someone whose Todos are on, and a todo goes only to someone whose are', async () => {
  const on = new Set(['mia']);
  const todos = createTodos({ state: {}, save() {} });
  const api = createTodosApi({ todos, isOn: (login) => on.has(login), readJson: async (req) => req.body ?? {}, reply: (res, code, body) => { res.answer = { code, body }; } });
  const ask = async (login, method, path, body) => {
    const res = {};
    await api.handle({ req: { method, url: path, body }, res, route: todosRoute(path), login });
    return res.answer;
  };
  assert.deepEqual(await ask('sam', 'GET', '/api/my/todos'), { code: 404, body: { error: 'Todos are off for you: turn them on in My settings', off: true } });
  assert.equal((await ask('sam', 'POST', '/api/my/todos', { title: 'x' })).code, 404);
  const t = await ask('mia', 'POST', '/api/my/todos', { title: 'Mine' });
  assert.equal(t.code, 201);
  assert.deepEqual(await ask('mia', 'POST', `/api/my/todos/${t.body.id}/hand-over`, { to: 'sam' }), { code: 409, body: { error: '@sam has Todos off: they turn them on in My settings' } });
  assert.equal((await ask('mia', 'POST', '/api/my/todos', { title: 'For sam', owner: 'sam' })).code, 409);
  on.add('sam');
  assert.equal((await ask('mia', 'POST', `/api/my/todos/${t.body.id}/hand-over`, { to: 'sam' })).body.owner, 'sam');
});
