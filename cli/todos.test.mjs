import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main } from './woodshed.mjs';
import { todoDetail, todoLines } from './todos.mjs';

const origin = 'https://console.example';
const aTodo = {
  id: '0a1b2c3d', owner: 'mia', title: 'Check the export', project: 'web', notes: '', steps: [], sessions: [], doneAt: null,
  links: [{ url: 'https://github.com/acme/web/issues/3', kind: 'github', label: 'acme/web #3' }], source: { kind: 'cli' }, createdBy: 'mia', createdAt: Date.parse('2026-12-01T10:00:00Z'), history: [],
};

// The command line, signed in to `origin`, against a console that answers each call from `answers` in turn.
function cliFor(t, answers = [], { signedIn = true } = {}) {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-todo-cli-'));
  t.after(() => fs.rmSync(configHome, { recursive: true, force: true }));
  const dir = path.join(configHome, 'woodshed');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'cli.json'), JSON.stringify({ current: origin, consoles: { [origin]: { store: 'file' } } }));
  const requests = [];
  const queue = [...answers];
  return {
    requests,
    async run(...args) {
      let out = '';
      let err = '';
      const code = await main(['todo', ...args], {
        env: { XDG_CONFIG_HOME: configHome },
        credentials: { storeFor: () => ({ read: () => (signedIn ? 'test-token' : null) }) },
        stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
        fetch: async (url, { method, body, headers }) => {
          requests.push({ url, method, body: body && JSON.parse(body) });
          assert.equal(headers.authorization, 'Bearer test-token');
          const [status, answer] = queue.shift() ?? [500, { error: 'no answer' }];
          return Response.json(answer, { status });
        },
      });
      return { code, out, err };
    },
  };
}

test('todo add sends the title, links, owner and project, marked as the command line\'s', async (t) => {
  const c = cliFor(t, [[201, aTodo], [201, aTodo], [201, { ...aTodo, owner: 'sam' }]]);
  const one = await c.run('add', 'Check', 'the export', '--link', 'https://github.com/acme/web/issues/3', '--link=https://example.com/a', '--project', 'web');
  assert.equal(one.code, 0, one.err);
  assert.deepEqual(c.requests[0], {
    url: `${origin}/api/my/todos`, method: 'POST',
    body: { title: 'Check the export', links: ['https://github.com/acme/web/issues/3', 'https://example.com/a'], project: 'web', source: 'cli' },
  });
  assert.equal(one.out, 'Added to @mia\'s todos: 0a1b2c3d  Check the export\n');
  await c.run('add', '--', '--rotate the key');
  assert.deepEqual(c.requests[1].body, { title: '--rotate the key', source: 'cli' }, 'a title after -- is never an option');
  await c.run('add', 'Review it', '--for', '@sam');
  assert.equal(c.requests[2].body.owner, 'sam');
});

test('todo add refuses what it cannot send, before calling the console', async (t) => {
  const c = cliFor(t);
  assert.equal((await c.run('add')).code, 1);
  assert.match((await c.run('add', 'x', '--team')).err, /unknown option --team/, 'there are no team todos');
  assert.match((await c.run('list', '--team')).err, /unknown option --team/);
  assert.match((await c.run('add', 'x', '--for', 'not a login')).err, /GitHub login/);
  assert.match((await c.run('add', 'x', '--link')).err, /--link needs a value/);
  assert.match((await c.run('add', 'x', '--shell')).err, /unknown option --shell/);
  assert.match((await c.run('done', 'nope')).err, /give one todo's id/);
  assert.match((await c.run('fly')).err, /unknown command woodshed todo fly/);
  assert.equal(c.requests.length, 0);
});

test('todo list prints each todo, and --json the console\'s list', async (t) => {
  const done = { ...aTodo, id: '0a1b2c3e', title: 'Rotate', links: [], doneAt: 1, project: null, steps: [{ text: 'a', done: true }, { text: 'b', done: false }] };
  const c = cliFor(t, [[200, { todos: [aTodo, done] }], [200, { todos: [aTodo] }], [200, { todos: [] }]]);
  const plain = await c.run('list');
  assert.equal(plain.code, 0);
  assert.equal(plain.out, [...todoLines(aTodo), ...todoLines(done)].join('\n') + '\n');
  assert.match(plain.out, /^0a1b2c3d {2}open {2}@mia {2}Check the export\n {2}web\n {2}https:\/\/github.com\/acme\/web\/issues\/3\n0a1b2c3e {2}done {2}@mia {2}Rotate\n {2}1\/2 steps\n$/);
  const json = await c.run('list', '--json');
  assert.deepEqual(JSON.parse(json.out), { event: 'todo-list', console: origin, todos: [aTodo] });
  const none = await c.run('list');
  assert.equal(c.requests[2].url, `${origin}/api/my/todos`);
  assert.equal(none.out, 'No todos. Add one with: woodshed todo add "<title>"\n');
});

test('todo done, done --undo and show call the todo\'s own routes', async (t) => {
  const c = cliFor(t, [[200, { ...aTodo, doneAt: 5 }], [200, aTodo], [200, { ...aTodo, sessionViews: [{ id: 'aaaa0001', status: 'running', title: 'On it' }], sessions: ['aaaa0001'], history: [{ at: aTodo.createdAt, by: 'mia', what: 'added it' }] }], [404, { error: 'no such todo' }]]);
  assert.equal((await c.run('done', '0a1b2c3d')).out, 'Done: 0a1b2c3d  Check the export\n');
  assert.deepEqual(c.requests[0], { url: `${origin}/api/my/todos/0a1b2c3d/done`, method: 'POST', body: { done: true } });
  assert.equal((await c.run('done', '0a1b2c3d', '--undo')).out, 'Open again: 0a1b2c3d  Check the export\n');
  assert.deepEqual(c.requests[1].body, { done: false });
  const shown = await c.run('show', '0a1b2c3d');
  assert.equal(c.requests[2].method, 'GET');
  assert.match(shown.out, /added 2026-12-01 10:00 by @mia from cli/);
  assert.match(shown.out, /acme\/web #3: https:\/\/github.com\/acme\/web\/issues\/3/);
  assert.match(shown.out, /session aaaa0001 {2}running {2}On it {2}https:\/\/console.example\/s\/aaaa0001/);
  const missing = await c.run('show', '0a1b2c3e');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no such todo/);
});

test('todo start starts a session on the todo, and says so plainly where the console cannot yet', async (t) => {
  const c = cliFor(t, [[201, { id: 'bbbb0002', status: 'queued' }], [404, { error: 'this console cannot start a session from a todo' }], [404, null]]);
  const started = await c.run('start', '0a1b2c3d', '--agent', 'codex', '--model=gpt-5');
  assert.equal(started.code, 0, started.err);
  assert.deepEqual(c.requests[0], { url: `${origin}/api/my/todos/0a1b2c3d/start`, method: 'POST', body: { agent: 'codex', model: 'gpt-5' } });
  assert.match(started.out, /^Started session bbbb0002 on todo 0a1b2c3d \(queued\)\.\n {2}https:\/\/console\.example\/s\/bbbb0002\n/);
  const cannot = await c.run('start', '0a1b2c3d', '--json');
  assert.equal(cannot.code, 3);
  assert.deepEqual(JSON.parse(cannot.out), { event: 'error', status: 'unavailable', error: `${origin} cannot start a session from a todo yet. Start one with: woodshed session new, and name the todo in its prompt` });
  const old = await c.run('list');
  assert.equal(old.code, 1);
  assert.match(old.err, /a console from before todos/);
});

test('todo needs a sign-in, and a revoked one says to sign in again', async (t) => {
  const out = await cliFor(t, [], { signedIn: false }).run('list');
  assert.equal(out.code, 2);
  assert.match(out.out, /Not signed in/);
  const revoked = await cliFor(t, [[401, { error: 'the token was revoked' }]]).run('list');
  assert.equal(revoked.code, 2);
  assert.match(revoked.err, /the token was revoked\. Run: woodshed login/);
});

test('todoDetail lists the steps and what happened, never a control character', () => {
  const lines = todoDetail({ ...aTodo, title: 'a\u001b[2Jb', notes: 'line one\nline two', steps: [{ text: 'first', done: true }] }, origin);
  assert.ok(!lines.join('\n').includes('\u001b'));
  assert.ok(lines.includes('  [x] first'));
  assert.ok(lines.includes('  line two'));
});

test('woodshed todo --help prints its usage', async (t) => {
  const c = cliFor(t);
  const help = await c.run('--help');
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: woodshed todo/);
});

test('todo says the console\'s words when Todos are off, for the person or the one named with --for', async (t) => {
  const c = cliFor(t, [
    [404, { error: 'Todos are off for you: turn them on in My settings', off: true }],
    [409, { error: '@sam has Todos off: they turn them on in My settings' }],
  ]);
  const off = await c.run('list', '--json');
  assert.equal(off.code, 3);
  assert.deepEqual(JSON.parse(off.out), { event: 'error', status: 'off', error: 'Todos are off for you: turn them on in My settings' });
  const theirs = await c.run('add', 'Review it', '--for', 'sam');
  assert.equal(theirs.code, 3);
  assert.match(theirs.err, /@sam has Todos off: they turn them on in My settings/);
});
