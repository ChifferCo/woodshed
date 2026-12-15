import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTodos, DONE_KEPT_MS, MAX_OPEN } from './store.mjs';
import { parseLink } from './links.mjs';

function setup() {
  let clock = 1_800_000_000_000;
  let n = 0;
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  const todos = createTodos(store, { now: () => clock, newId: () => (n += 1).toString(16).padStart(8, '0') });
  const events = [];
  todos.subscribe((e) => events.push(e));
  return { store, todos, events, tick: (ms) => { clock += ms; } };
}

test('a link says what it points at from its URL alone', () => {
  assert.deepEqual(parseLink('https://github.com/acme/web/issues/4133'),
    { url: 'https://github.com/acme/web/issues/4133', kind: 'github', label: 'acme/web #4133', ref: { repo: 'acme/web', number: 4133, type: 'issue' } });
  assert.equal(parseLink('https://github.com/acme/web/pull/7#discussion_r1').ref.type, 'pull');
  const thread = parseLink('https://acme.slack.com/archives/C02NHKYB4D9/p1797280094200159?thread_ts=1796845871.538769&cid=C02NHKYB4D9');
  assert.equal(thread.kind, 'slack');
  assert.deepEqual(thread.ref, { workspace: 'acme', channel: 'C02NHKYB4D9', ts: '1797280094.200159', threadTs: '1796845871.538769' });
  assert.equal(parseLink('https://acme.slack.com/archives/C02NHKYB4D9/p1797280094200159').ref.threadTs, '1797280094.200159', 'a message is its own thread');
  const page = parseLink('https://www.notion.so/acme/Q1-plan-0123456789abcdef0123456789abcdef');
  assert.equal(page.kind, 'notion');
  assert.equal(page.label, 'Notion: Q1 plan');
  assert.equal(page.ref.pageId, '0123456789abcdef0123456789abcdef');
  assert.equal(parseLink('https://app.notion.com/p/0123456789abcdef0123456789abcdef').label, 'Notion page');
  assert.deepEqual(parseLink('https://example.com/x'), { url: 'https://example.com/x', kind: 'web', label: 'example.com', ref: {} });
  assert.throws(() => parseLink('javascript:alert(1)'), /https/);
  assert.throws(() => parseLink('https://me:secret@example.com/'), /password/);
  assert.throws(() => parseLink('not a url'), /URL/);
});

test('a todo is its owner\'s alone, and there are no team todos', () => {
  const { todos, events } = setup();
  const mine = todos.add({ by: 'mia', title: '  Rotate the Bedrock key  ', links: ['https://acme.slack.com/archives/C02NHKYB4D9/p1797280094200159'], source: { kind: 'slack', url: 'https://acme.slack.com/archives/C02NHKYB4D9/p1797280094200159' } });
  assert.equal(mine.title, 'Rotate the Bedrock key');
  assert.equal(mine.owner, 'mia');
  assert.equal(mine.links[0].kind, 'slack');
  assert.equal(mine.source.kind, 'slack');
  const owned = todos.add({ by: 'mia', owner: null, title: 'An owner of null is the one adding it' });
  assert.equal(owned.owner, 'mia', 'never a team todo');
  const forSam = todos.add({ by: 'mia', owner: 'sam', title: 'For sam' });
  assert.equal(forSam.history[0].what, 'added it for @sam');

  assert.deepEqual(todos.list('mia').map((t) => t.id).sort(), [mine.id, owned.id].sort());
  assert.deepEqual(todos.list('sam').map((t) => t.id), [forSam.id], 'sam sees his own, not mia\'s');
  assert.equal(todos.take, undefined, 'nothing to take');
  assert.throws(() => todos.add({ by: null, title: 'nobody' }), /GitHub login/, 'every todo is someone\'s');
  assert.throws(() => todos.get(mine.id, 'sam'), (err) => err.status === 404);
  assert.throws(() => todos.update(mine.id, 'sam', { title: 'x' }), (err) => err.status === 404);
  assert.deepEqual(events.map((e) => e.kind), ['added', 'added', 'added']);
});

test('handing over moves the owner to another person, and tells subscribers', () => {
  const { todos, events } = setup();
  const t = todos.add({ by: 'mia', title: 'Rotate the key' });
  const handed = todos.handOver(t.id, 'mia', 'sam', { note: 'Step 1 is done.' });
  assert.equal(handed.owner, 'sam');
  assert.throws(() => todos.get(t.id, 'mia'), (err) => err.status === 404, 'no longer mia\'s');
  const last = events.at(-1);
  assert.equal(last.kind, 'handedOver');
  assert.deepEqual([last.from, last.to, last.note, last.by], ['mia', 'sam', 'Step 1 is done.', 'mia']);

  assert.throws(() => todos.handOver(t.id, 'sam', null), /GitHub login/, 'never to the team');
  assert.throws(() => todos.handOver(t.id, 'mia', 'octocat'), (err) => err.status === 404, 'only its owner hands it over');
});

test('steps, links and done keep a history, and done ones leave after a month', () => {
  const { todos, events, tick } = setup();
  const t = todos.add({ by: 'mia', title: 'Onboarding checklist', steps: ['Make the key', 'Save it'] });
  todos.update(t.id, 'mia', { steps: [{ text: 'Make the key', done: true }, { text: 'Save it' }] });
  todos.addLink(t.id, 'mia', 'https://github.com/acme/web/issues/4133');
  todos.addLink(t.id, 'mia', 'https://github.com/acme/web/issues/4133');
  assert.equal(todos.get(t.id, 'mia').links.length, 1, 'the same link once');
  const done = todos.setDone(t.id, 'mia', true);
  assert.ok(done.doneAt);
  assert.deepEqual(done.history.map((h) => h.what), ['added it', '1 of 2 steps done', 'linked acme/web #4133', 'marked it done']);
  assert.equal(todos.list('mia')[0].id, t.id);

  const open = todos.add({ by: 'mia', title: 'Still open' });
  assert.deepEqual(todos.list('mia').map((x) => x.id), [open.id, t.id], 'open first');
  tick(DONE_KEPT_MS + 1);
  assert.deepEqual(todos.list('mia').map((x) => x.id), [open.id]);
  assert.deepEqual(events.map((e) => e.kind), ['added', 'changed', 'linked', 'done', 'added']);
});

test('a session started from a todo is linked both ways, and the console can close it', () => {
  const { todos } = setup();
  const t = todos.add({ by: 'mia', title: 'Fix the importer' });
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  todos.linkSession(t.id, 'mia', 'aaaa1111');
  assert.deepEqual(todos.get(t.id, 'mia').sessions, ['aaaa1111']);
  assert.equal(todos.forSession('aaaa1111').id, t.id);
  assert.deepEqual(todos.bySession().get('aaaa1111'), { id: t.id, title: 'Fix the importer', owner: 'mia' });
  assert.throws(() => todos.linkSession(t.id, 'mia', '../x'), /8 hex/);

  assert.throws(() => todos.setDone(t.id, null, true), (err) => err.status === 404, 'nobody signed in cannot');
  const done = todos.setDone(t.id, null, true, { why: 'its pull request merged', system: true });
  assert.equal(done.doneBy, null);
  assert.equal(done.history.at(-1).what, 'done: its pull request merged');
});

test('what a todo takes is checked', () => {
  const { todos } = setup();
  assert.throws(() => todos.add({ by: 'mia', title: '   ' }), /title/);
  assert.throws(() => todos.add({ by: 'mia', title: 'x'.repeat(301) }), /300/);
  assert.throws(() => todos.add({ by: 'mia', title: 'x', owner: 'not a login!' }), /login/);
  assert.throws(() => todos.add({ by: 'mia', title: 'x', source: { kind: 'email' } }), /source/);
  assert.throws(() => todos.add({ by: 'mia', title: 'x', links: 'https://x.dev' }), /list/);
  assert.throws(() => todos.update('zzzz', 'mia', { title: 'x' }), (err) => err.status === 404);
  const t = todos.add({ by: 'mia', title: 'x' });
  assert.throws(() => todos.update(t.id, 'mia', {}), /give title/);
  assert.throws(() => todos.removeLink(t.id, 'mia', 'https://nope.dev'), (err) => err.status === 404);
  assert.deepEqual(todos.remove(t.id, 'mia'), { removed: t.id });
  assert.equal(todos.list('mia').length, 0);
});

test('open todos are bounded for each owner', () => {
  const { todos } = setup();
  for (let i = 0; i < MAX_OPEN; i += 1) todos.add({ by: 'mia', title: `t${i}` });
  assert.throws(() => todos.add({ by: 'mia', title: 'one more' }), (err) => err.status === 409);
  assert.equal(todos.add({ by: 'sam', title: 'sam has room' }).owner, 'sam');
});

test('a subscriber that throws does not stop the change', () => {
  const store = { state: {}, save() {} };
  const todos = createTodos(store);
  todos.subscribe(() => { throw new Error('boom'); });
  const t = todos.add({ by: 'mia', title: 'still added' });
  assert.equal(todos.get(t.id, 'mia').title, 'still added');
});

test('an owner is the person whatever case either side spells the handle in', () => {
  const { todos } = setup();
  const t = todos.add({ by: 'Mia-Dev', title: 'Spelled as People has it' });
  assert.equal(todos.get(t.id, 'mia-dev').title, 'Spelled as People has it', 'GitHub\'s sign-in may spell it otherwise');
  assert.deepEqual(todos.list('MIA-DEV').map((x) => x.id), [t.id]);
  assert.equal(todos.list('sam').length, 0);
  assert.equal(todos.get(t.id, 'Mia-Dev').history[0].what, 'added it', 'added for yourself in another case is still yours');
  assert.throws(() => todos.handOver(t.id, 'mia-dev', 'MIA-dev'), /has it already/);
  const fromSam = todos.add({ by: 'sam', title: 'Handed over' });
  todos.handOver(fromSam.id, 'sam', 'mia-dev');
  assert.equal(todos.get(fromSam.id, 'MIA-DEV').owner, 'mia-dev');
});

test('a hand-over whose note is refused moves nothing', () => {
  const { todos, events } = setup();
  const t = todos.add({ by: 'mia', title: 'Keep it mine' });
  assert.throws(() => todos.handOver(t.id, 'mia', 'sam', { note: 'x'.repeat(501) }), /500/);
  assert.equal(todos.get(t.id, 'mia').owner, 'mia');
  assert.ok(!events.some((e) => e.kind === 'handedOver'));
});

test('a patch refused in one field keeps none of the others', () => {
  const { todos } = setup();
  const t = todos.add({ by: 'mia', title: 'As it was' });
  assert.throws(() => todos.update(t.id, 'mia', { title: 'Changed', steps: [null] }), /step/);
  assert.equal(todos.get(t.id, 'mia').title, 'As it was');
});
