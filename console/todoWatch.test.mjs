import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTodos } from './todos.mjs';
import { createTodoWatch } from './todoWatch.mjs';
import { todoPrompt } from './todosApi.mjs';

test('a todo is ticked once a pull request of its session merges, and only then', () => {
  const todos = createTodos({ state: {}, save() {} });
  const events = [];
  todos.subscribe((e) => events.push(e.kind));
  const t = todos.add({ by: 'mia', title: 'Fix the importer' });
  const other = todos.add({ by: 'mia', title: 'No session yet' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  const sessions = { aaaa1111: { id: 'aaaa1111', prUrl: 'https://github.com/acme/api/pull/7' } };
  const states = { 'https://github.com/acme/api/pull/7': 'open' };
  const watch = createTodoWatch({ todos, find: (id) => sessions[id] ?? null, prView: (url) => (states[url] ? { state: states[url] } : null) });

  assert.deepEqual(watch.tick(), []);
  states['https://github.com/acme/api/pull/7'] = 'merged';
  assert.deepEqual(watch.tick(), [t.id]);
  const done = todos.get(t.id, 'mia');
  assert.equal(done.doneBy, null);
  assert.equal(done.history.at(-1).what, 'done: its session\'s pull request merged', 'no address in what members read');
  assert.ok(!JSON.stringify(done.history).includes('aaaa1111'), 'nor the session\'s id');
  assert.equal(todos.get(other.id, 'mia').doneAt, null);
  assert.deepEqual(watch.tick(), [], 'once');
  assert.equal(events.filter((k) => k === 'done').length, 1);
});

test('a session started from a todo is told the todo, its open steps and how to read each link', () => {
  const todos = createTodos({ state: {}, save() {} });
  const t = todos.add({
    by: 'mia', title: 'Onboarding checklist', notes: 'Leave the emails for later.',
    steps: [{ text: 'Plan it', done: true }, 'Build it'],
    links: ['https://github.com/acme/web/issues/4133', 'https://www.notion.so/acme/Q1-plan-0123456789abcdef0123456789abcdef', 'https://acme.slack.com/archives/C0123ABCD/p1797280094200159'],
  });
  const prompt = todoPrompt(t);
  assert.match(prompt, /^Onboarding checklist\n\nLeave the emails for later\./);
  assert.match(prompt, /Steps still open:\n- Build it\n/);
  assert.doesNotMatch(prompt, /Plan it/);
  assert.match(prompt, /gh issue view 4133 --repo acme\/web --comments/);
  assert.match(prompt, /Notion MCP/);
  assert.match(prompt, /cannot read Slack/);
  assert.match(prompt, /Closes acme\/web#4133/);
  const typed = todoPrompt(t, 'Only the first step, please');
  assert.match(typed, /^Only the first step, please\n/);
  assert.doesNotMatch(typed, /Leave the emails/, 'what was typed replaces the notes');
});

test('a todo opened again after its session merged stays open, until a session started since merges', () => {
  const todos = createTodos({ state: {}, save() {} });
  const t = todos.add({ by: 'mia', title: 'Fix the importer' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  const sessions = {
    aaaa1111: { id: 'aaaa1111', prUrl: 'https://github.com/acme/api/pull/7' },
    bbbb2222: { id: 'bbbb2222', prUrl: 'https://github.com/acme/api/pull/8' },
  };
  const states = { 'https://github.com/acme/api/pull/7': 'merged', 'https://github.com/acme/api/pull/8': 'open' };
  const watch = createTodoWatch({ todos, find: (id) => sessions[id] ?? null, prView: (url) => ({ state: states[url] }) });
  assert.deepEqual(watch.tick(), [t.id]);
  todos.setDone(t.id, 'mia', false);
  assert.deepEqual(watch.tick(), [], 'the reopen sticks while #7 stays merged');
  assert.equal(todos.get(t.id, 'mia').doneAt, null);
  todos.linkSession(t.id, 'mia', 'bbbb2222');
  assert.deepEqual(watch.tick(), []);
  states['https://github.com/acme/api/pull/8'] = 'merged';
  assert.deepEqual(watch.tick(), [t.id], 'a session started after the reopen still ticks it');
});

test('a prompt that would pass its limit is refused, never cut', () => {
  const todos = createTodos({ state: {}, save() {} });
  const links = Array.from({ length: 11 }, (_, i) => `https://example.com/${i}/${'a'.repeat(1900)}`);
  const t = todos.add({ by: 'mia', title: 'Too much', links });
  assert.throws(() => todoPrompt(t), (err) => err.status === 400 && /over 20000/.test(err.message));
});
