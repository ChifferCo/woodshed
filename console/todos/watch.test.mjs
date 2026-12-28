import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTodos } from './store.mjs';
import { createTodoWatch } from './watch.mjs';
import { todoPrompt } from './api.mjs';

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
  assert.match(prompt, new RegExp(`marks it done once a pull request of this session's merges; if the work ends with nothing to merge, mark it done yourself with \`woodshed-session todo done ${t.id}\``));
  const typed = todoPrompt(t, 'Only the first step, please');
  assert.match(typed, /^Only the first step, please\n/);
  assert.doesNotMatch(typed, /Leave the emails/, 'what was typed replaces the notes');
});

test('a todo opened again stays open on the merge that ticked it, until another pull request of its sessions merges', () => {
  const todos = createTodos({ state: {}, save() {} });
  const t = todos.add({ by: 'mia', title: 'Fix the importer' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  // aaaa1111 is still at work when the todo is opened again, and opens a second pull request after.
  const sessions = { aaaa1111: { id: 'aaaa1111', prUrl: 'https://github.com/acme/api/pull/7', prUrls: ['https://github.com/acme/api/pull/7'] } };
  const states = { 'https://github.com/acme/api/pull/7': 'merged', 'https://github.com/acme/api/pull/9': 'open' };
  const watch = createTodoWatch({ todos, find: (id) => sessions[id] ?? null, prView: (url) => ({ state: states[url] }) });
  assert.deepEqual(watch.tick(), [t.id]);
  assert.deepEqual(todos.get(t.id, 'mia').tickedPrs, ['https://github.com/acme/api/pull/7']);
  todos.setDone(t.id, 'mia', false);
  assert.deepEqual(watch.tick(), [], 'the reopen sticks while #7 stays merged');
  assert.equal(todos.get(t.id, 'mia').doneAt, null);
  sessions.aaaa1111.prUrls = ['https://github.com/acme/api/pull/7', 'https://github.com/acme/api/pull/9'];
  sessions.aaaa1111.prUrl = 'https://github.com/acme/api/pull/9';
  assert.deepEqual(watch.tick(), []);
  states['https://github.com/acme/api/pull/9'] = 'merged';
  assert.deepEqual(watch.tick(), [t.id], 'the same session\'s next merge still ticks it');
});

test('a prompt that would pass its limit is refused, never cut', () => {
  const todos = createTodos({ state: {}, save() {} });
  const links = Array.from({ length: 11 }, (_, i) => `https://example.com/${i}/${'a'.repeat(1900)}`);
  const t = todos.add({ by: 'mia', title: 'Too much', links });
  assert.throws(() => todoPrompt(t), (err) => err.status === 400 && /over 20000/.test(err.message));
});

test('every merged pull request of its sessions is kept when it ticks, so a reopen sticks on all of them', () => {
  const todos = createTodos({ state: {}, save() {} });
  const t = todos.add({ by: 'mia', title: 'Two merged before the tick' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  const pulls = ['https://github.com/acme/api/pull/7', 'https://github.com/acme/api/pull/8'];
  const sessions = { aaaa1111: { id: 'aaaa1111', prUrls: pulls } };
  const watch = createTodoWatch({ todos, find: (id) => sessions[id] ?? null, prView: () => ({ state: 'merged' }) });
  assert.deepEqual(watch.tick(), [t.id]);
  assert.deepEqual(todos.get(t.id, 'mia').tickedPrs, pulls);
  todos.setDone(t.id, 'mia', false);
  assert.deepEqual(watch.tick(), [], 'the second merged pull request does not close it again');
});

test('a session is told to close each linked issue with a word of its own', () => {
  const todos = createTodos({ state: {}, save() {} });
  const t = todos.add({ by: 'mia', title: 'Two issues', links: ['https://github.com/acme/web/issues/1', 'https://github.com/acme/web/issues/2'] });
  assert.match(todoPrompt(t), /`Closes acme\/web#1, Closes acme\/web#2`/);
});
