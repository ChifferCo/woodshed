import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTodos } from './store.mjs';
import { createTodoSlack, titleFromSlack, todoCommand } from './slack.mjs';

// U1 (ana) and U2 (sam) are members linked on People, U3 a member whose link is not confirmed, U4 a member with no
// link, G1 a guest. The bot's workspace is `acme`.
const PEOPLE = {
  U1: { name: 'Ana', member: true, team: 'T1' },
  U2: { name: 'Sam', member: true, team: 'T1' },
  U3: { name: 'Una', member: true, team: 'T1' },
  U4: { name: 'Noa', member: true, team: 'T1' },
  G1: { name: 'Gus', member: false, team: 'T1' },
};
const LINKS = { U1: { login: 'ana', confirmed: true }, U2: { login: 'sam', confirmed: true }, U3: { login: 'una', confirmed: false } };
// una's link is an email match nobody confirmed; bo's Slack user is under two handles, so it is nobody's.
const SLACK_OF = { ana: 'U1', sam: 'U2', una: 'U3', bo: 'U5' };

function setup({ members = ['ana', 'sam', 'una', 'bo'], permalink = null, identify = { ok: true, url: 'https://acme.slack.com/' }, parent = 'Rotate the Bedrock key before Friday', replyOk = true, reply = null, thread = null, todosOff = [] } = {}) {
  const store = { state: {}, save() {} };
  let n = 0;
  const todos = createTodos(store, { newId: () => `0000000${++n}`.slice(-8) });
  const calls = { replies: [], dms: [], ephemeral: [], permalinks: [], threads: [] };
  const slack = {
    async person(user) { return PEOPLE[user] ?? null; },
    async reply(args) { calls.replies.push(args); if (reply) return reply(args); return replyOk; },
    async dm(args) { calls.dms.push(args); return true; },
    async ephemeral(args) { calls.ephemeral.push(args); return true; },
    async identify() { return identify; },
    async permalink({ channel, ts }) {
      calls.permalinks.push({ channel, ts });
      if (permalink === 'none') return null;
      return permalink ?? `https://acme.slack.com/archives/${channel}/p${ts.replace('.', '')}`;
    },
    async thread(args) {
      calls.threads.push(args);
      if (thread) return thread(args);
      return { messages: [{ user: 'U2', ts: args.threadTs, text: parent }], truncated: false };
    },
  };
  const slackPeople = { askerFor: (id) => LINKS[id] ?? null, slackUserFor: (login) => SLACK_OF[login] ?? null };
  const todoSlack = createTodoSlack({
    todos, slack, store, slackPeople, publicUrl: 'https://console.example',
    isMember: (login) => members.some((m) => m.toLowerCase() === login.toLowerCase()),
    spellingOf: (login) => members.find((m) => m.toLowerCase() === login.toLowerCase()) ?? null,
    todosOn: (login) => !todosOff.includes(login),
  });
  todoSlack.start();
  return { todos, todoSlack, calls, store };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const mention = (fields) => ({ eventId: 'Ev1', team: 'T1', channel: 'C0123456', user: 'U1', ts: '1765000000.000200', threadTs: '1765000000.000100', ...fields });

test('todoCommand reads todo, add a todo and remind me to, with who it is for', () => {
  assert.deepEqual(todoCommand('<@UBOT> todo rotate the Bedrock key'), { title: 'rotate the Bedrock key', for: null });
  assert.deepEqual(todoCommand('<@UBOT> TODO: rotate it'), { title: 'rotate it', for: null });
  assert.deepEqual(todoCommand('<@UBOT> add a todo check the logs'), { title: 'check the logs', for: null });
  assert.deepEqual(todoCommand('<@UBOT> remind me to call back'), { title: 'call back', for: null });
  assert.deepEqual(todoCommand('<@UBOT> todo for <@U2> ship it'), { title: 'ship it', for: { slackId: 'U2' } });
  assert.deepEqual(todoCommand('<@UBOT> todo for <@U2|sam>: ship it'), { title: 'ship it', for: { slackId: 'U2' } });
  assert.deepEqual(todoCommand('<@UBOT> todo for @sam-b ship it'), { title: 'ship it', for: { login: 'sam-b' } });
  assert.deepEqual(todoCommand('<@UBOT> todo for the team tidy the docs'), { title: 'for the team tidy the docs', for: null }, 'there are no team todos');
  assert.deepEqual(todoCommand('<@UBOT> todo'), { title: '', for: null });
  // "for" alone, not naming anyone, is part of the title.
  assert.deepEqual(todoCommand('<@UBOT> todo for the release, update docs'), { title: 'for the release, update docs', for: null });
  assert.equal(todoCommand('<@UBOT> how does the todo store work?'), null);
  assert.equal(todoCommand('<@UBOT> todos are where?'), null);
  assert.equal(todoCommand('<@UBOT> remind me how this works'), null);
});

test('titleFromSlack reads Slack\'s markup back into words, first line only', () => {
  assert.equal(titleFromSlack('Ask <@U2> about <https://x.example/a|the doc> in <#C1|ops> &amp; <!here>\nmore'), 'Ask @someone about the doc in #ops & @here');
  assert.equal(titleFromSlack('ping <@U2>', (id) => (id === 'U2' ? 'Sam' : null)), 'ping @Sam');
  assert.equal(titleFromSlack('x'.repeat(250)).length, 200);
});

test('a todo mention adds a todo for the asker, links the thread and starts no session', async () => {
  const { todos, todoSlack, calls } = setup();
  const result = await todoSlack.fromMention(mention({ text: '<@UBOT> todo rotate the Bedrock key' }));
  assert.equal(result.outcome, 'todo');
  const [todo] = todos.list('ana');
  assert.equal(todo.owner, 'ana');
  assert.equal(todo.title, 'rotate the Bedrock key');
  assert.equal(todo.source.kind, 'slack');
  assert.equal(todo.source.url, 'https://acme.slack.com/archives/C0123456/p1765000000000100');
  assert.deepEqual(todo.links.map((l) => l.kind), ['slack']);
  assert.deepEqual(calls.permalinks, [{ channel: 'C0123456', ts: '1765000000.000100' }], 'the thread\'s parent');
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies[0].threadTs, '1765000000.000100');
  assert.match(calls.replies[0].markdown, /^Added to your todos: rotate the Bedrock key · \[Open it in Woodshed\]\(https:\/\/console\.example\/\?todo=00000001\)$/);
});

test('the same mention twice adds one todo', async () => {
  const { todos, todoSlack } = setup();
  await todoSlack.fromMention(mention({ text: '<@UBOT> todo once' }));
  assert.equal((await todoSlack.fromMention(mention({ text: '<@UBOT> todo once' }))).outcome, 'duplicate');
  assert.equal(todos.list('ana').length, 1);
});

test('with nothing after the command, the thread\'s first message names it', async () => {
  const { todos, todoSlack } = setup();
  await todoSlack.fromMention(mention({ text: '<@UBOT> remind me to' }));
  assert.equal(todos.list('ana')[0].title, 'Rotate the Bedrock key before Friday');
});

test('a top-level mention with nothing after the command is refused', async () => {
  const { todos, todoSlack, calls } = setup();
  const result = await todoSlack.fromMention(mention({ text: '<@UBOT> todo', threadTs: null }));
  assert.equal(result.outcome, 'ignored');
  assert.equal(todos.list('ana').length, 0);
  assert.match(calls.replies[0].markdown, /Say what the todo is/);
});

test('for @someone gives it to them, by their Slack user or their GitHub login', async () => {
  const { todos, todoSlack, calls } = setup();
  await todoSlack.fromMention(mention({ eventId: 'a', text: '<@UBOT> todo for <@U2> ship it' }));
  await todoSlack.fromMention(mention({ eventId: 'b', text: '<@UBOT> todo for @sam review it' }));
  assert.deepEqual(todos.list('sam').map((t) => t.title).sort(), ['review it', 'ship it']);
  assert.match(calls.replies[0].markdown, /^Added to @sam's todos: ship it/);
});

test('the asker, and whoever a todo is for, must have Todos on, in the words the todo routes use', async () => {
  const { todos, todoSlack, calls } = setup({ todosOff: ['sam'] });
  assert.equal((await todoSlack.fromMention(mention({ eventId: 'a', user: 'U2', text: '<@UBOT> todo mine' }))).reason, 'refused: the asker has Todos off');
  assert.match(calls.replies.at(-1).markdown, /^Todos are off for you: turn them on in My settings/);
  assert.equal((await todoSlack.fromMention(mention({ eventId: 'b', text: '<@UBOT> todo for @sam theirs' }))).reason, 'refused: the person named has Todos off');
  assert.match(calls.replies.at(-1).markdown, /^@sam has Todos off: they turn them on in My settings/);
  assert.equal((await todoSlack.fromShortcut({ eventId: 'shortcut:off', team: 'T1', channel: 'C0123456', user: 'U2', ts: '1765000000.000300', text: 'x' })).outcome, 'ignored');
  assert.match(calls.ephemeral.at(-1).markdown, /^Todos are off for you/);
  assert.equal(todos.list('sam').length + todos.list('ana').length, 0);
});

test('the asker must be a member, linked by a confirmed link, and on People; so must whoever it is for', async () => {
  const { todos, todoSlack, calls } = setup({ members: ['ana', 'una'] });
  const cases = [
    [{ user: 'G1' }, /only answer questions from people in the company's Slack workspace/],
    [{ user: 'U9' }, /only answer questions from people in the company's Slack workspace/],
    [{ user: 'U4' }, /don't know who you are on GitHub/],
    [{ user: 'U3' }, /don't know who you are on GitHub/],
    [{ user: 'U2' }, /not on this console's People list/],
    [{ user: 'U1', text: '<@UBOT> todo for <@U4> x' }, /their Slack account is not linked/],
    [{ user: 'U1', text: '<@UBOT> todo for @nobody x' }, /@nobody is not on this console's People list/],
  ];
  for (const [i, [fields, reply]] of cases.entries()) {
    const result = await todoSlack.fromMention(mention({ eventId: `e${i}`, text: '<@UBOT> todo something', ...fields }));
    assert.equal(result.outcome, 'ignored', JSON.stringify(fields));
    assert.match(calls.replies.at(-1).markdown, reply);
  }
  assert.equal(todos.list('ana').length + todos.list('sam').length + todos.list('una').length, 0);
});

test('the logs never carry the message text', async () => {
  const { todoSlack } = setup();
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(JSON.stringify(args));
  try {
    await todoSlack.fromMention(mention({ text: '<@UBOT> todo the secret plan' }));
    await todoSlack.fromMention(mention({ eventId: 'x', user: 'G1', text: '<@UBOT> todo the other secret' }));
  } finally {
    console.log = log;
  }
  assert.ok(lines.some((l) => l.includes('asks: todo added from Slack')));
  assert.ok(lines.some((l) => l.includes('asks: todo refused')));
  assert.ok(!lines.some((l) => l.includes('secret')), lines.join('\n'));
});

test('the shortcut adds the message as the asker\'s todo and answers only them', async () => {
  const { todos, todoSlack, calls } = setup();
  const result = await todoSlack.fromShortcut({
    eventId: 'shortcut:t1', team: 'T1', channel: 'C0123456', user: 'U1', ts: '1765000000.000300', threadTs: '1765000000.000100',
    text: 'Can someone look at the flaky test?\nIt fails on Mondays', responseUrl: 'https://hooks.slack.com/actions/T1/1/abc',
  });
  assert.equal(result.outcome, 'todo');
  const [todo] = todos.list('ana');
  assert.equal(todo.title, 'Can someone look at the flaky test?');
  assert.deepEqual(calls.permalinks, [{ channel: 'C0123456', ts: '1765000000.000300' }], 'the message itself');
  assert.equal(calls.replies.length, 0, 'nothing in the channel');
  assert.equal(calls.ephemeral.length, 1);
  assert.equal(calls.ephemeral[0].responseUrl, 'https://hooks.slack.com/actions/T1/1/abc');
  assert.equal(calls.ephemeral[0].user, 'U1');
  assert.match(calls.ephemeral[0].markdown, /^Added to your todos: Can someone look at the flaky test\?/);
});

test('the shortcut refuses someone not linked, privately', async () => {
  const { todos, todoSlack, calls } = setup();
  const result = await todoSlack.fromShortcut({ eventId: 'shortcut:t2', team: 'T1', channel: 'C0123456', user: 'U4', ts: '1765000000.000300', text: 'x' });
  assert.equal(result.outcome, 'ignored');
  assert.equal(todos.list('ana').length, 0);
  assert.match(calls.ephemeral[0].markdown, /don't know who you are on GitHub/);
  assert.equal(calls.replies.length, 0);
});

test('a hand-over is told in the thread by title alone, and the new owner gets a direct message with the note', async () => {
  const { todos, todoSlack, calls } = setup();
  await todoSlack.fromMention(mention({ text: '<@UBOT> todo rotate the key' }));
  const [todo] = todos.list('ana');
  todos.update(todo.id, 'ana', { notes: 'the private notes' });
  calls.replies.length = 0;
  todos.handOver(todo.id, 'ana', 'sam', { note: 'you know the console better' });
  await settle();
  assert.deepEqual(calls.replies.map((r) => [r.channel, r.threadTs, r.markdown]), [['C0123456', '1765000000.000100', '@ana handed rotate the key to @sam']]);
  assert.equal(calls.dms.length, 1);
  assert.equal(calls.dms[0].user, 'U2');
  assert.match(calls.dms[0].markdown, /^@ana handed you a todo: rotate the key\n> you know the console better\n\[The Slack thread it came from\]\(https:\/\/acme\.slack\.com\/archives\/C0123456\/p1765000000000100\)\n\[Open it in Woodshed\]\(https:\/\/console\.example\/\?todo=00000001\)$/);
  assert.ok(!calls.replies.some((r) => r.markdown.includes('private notes') || r.markdown.includes('console better')), 'no notes in the channel');

  calls.replies.length = 0;
  todos.setDone(todo.id, 'sam', true);
  await settle();
  assert.deepEqual(calls.replies.map((r) => r.markdown), ['✓ Done. @sam finished rotate the key']);
});

test('done by the console says why, in the thread of the reply\'s link', async () => {
  const { todos, calls } = setup();
  const todo = todos.add({ by: 'ana', title: 'ship #12', links: ['https://acme.slack.com/archives/C0123456/p1765000000000500?thread_ts=1765000000.000100&cid=C0123456'] });
  todos.setDone(todo.id, null, true, { why: 'its pull request merged', system: true });
  await settle();
  assert.deepEqual(calls.replies.map((r) => [r.threadTs, r.markdown]), [['1765000000.000100', '✓ Done. ship #12: its pull request merged']]);
});

test('a todo linked to another workspace, or to no Slack thread, is never posted about; its new owner still hears', async () => {
  const { todos, calls } = setup();
  const other = todos.add({ by: 'ana', title: 'elsewhere', source: { kind: 'slack', url: 'https://other.slack.com/archives/C0123456/p1765000000000100' } });
  const plain = todos.add({ by: 'ana', title: 'plain', links: ['https://github.com/acme/web/issues/3'] });
  todos.handOver(other.id, 'ana', 'sam');
  todos.handOver(plain.id, 'ana', 'sam');
  await settle();
  todos.setDone(other.id, 'sam', true);
  todos.setDone(plain.id, 'sam', true);
  await settle();
  assert.equal(calls.replies.length, 0);
  assert.equal(calls.dms.length, 2);
  for (const d of calls.dms) assert.doesNotMatch(d.markdown, /other\.slack\.com/, 'no link into another workspace');
});

test('no thread reply while the bot\'s workspace is unknown; a refused post changes nothing', async () => {
  const unknown = setup({ identify: { ok: false, error: 'invalid_auth' } });
  const t = unknown.todos.add({ by: 'ana', title: 'x', links: ['https://acme.slack.com/archives/C0123456/p1765000000000100'] });
  unknown.todos.setDone(t.id, 'ana', true);
  await settle();
  assert.equal(unknown.calls.replies.length, 0);

  const refused = setup({ replyOk: false });
  const r = refused.todos.add({ by: 'ana', title: 'y', links: ['https://acme.slack.com/archives/C0123456/p1765000000000100'] });
  assert.equal(refused.todos.setDone(r.id, 'ana', true).doneBy, 'ana');
  await settle();
  assert.equal(refused.calls.replies.length, 1);
});

test('a login is kept as People spells it, so its person sees the todo whatever case Slack or the mention used', async () => {
  const { todos, todoSlack } = setup({ members: ['Ana', 'Sam'] });
  await todoSlack.fromMention(mention({ eventId: 'a', text: '<@UBOT> todo mine' }));
  await todoSlack.fromMention(mention({ eventId: 'b', text: '<@UBOT> todo for @SAM theirs' }));
  await todoSlack.fromMention(mention({ eventId: 'c', text: '<@UBOT> todo for <@U2> also theirs' }));
  assert.deepEqual(todos.list('Ana').map((t) => [t.owner, t.title, t.createdBy]), [['Ana', 'mine', 'Ana']]);
  assert.deepEqual(todos.list('Sam').map((t) => t.title).sort(), ['also theirs', 'theirs']);
});

test('the direct message goes only to a confirmed Slack link that is the new owner\'s alone', async () => {
  const { todos, calls } = setup();
  for (const to of ['una', 'bo']) {
    const todo = todos.add({ by: 'ana', title: `for ${to}`, links: ['https://acme.slack.com/archives/C0123456/p1765000000000100'] });
    todos.handOver(todo.id, 'ana', to, { note: 'private' });
  }
  await settle();
  assert.equal(calls.dms.length, 0, 'an unconfirmed email match, and a Slack user under two handles, get nothing');
  assert.equal(calls.replies.length, 2, 'the thread still hears, by title');
});

test('a reply Slack fails on after the todo is added does not add it again when the queue hands the event back', async () => {
  let fail = true;
  const { todos, todoSlack } = setup({ reply: async () => { if (fail) { fail = false; throw new Error('slack: rate limited'); } return true; } });
  assert.equal((await todoSlack.fromMention(mention({ text: '<@UBOT> todo once only' }))).outcome, 'todo');
  assert.equal((await todoSlack.fromMention(mention({ text: '<@UBOT> todo once only' }))).outcome, 'duplicate');
  assert.equal(todos.list('ana').length, 1);
});

test('a thread Slack would not read is said, not taken for a missing title', async () => {
  const { todos, todoSlack, calls } = setup({ thread: async () => { throw new Error('fetch failed'); } });
  const result = await todoSlack.fromMention(mention({ text: '<@UBOT> todo' }));
  assert.equal(result.reason, "refused: the thread's first message was not read");
  assert.match(calls.replies[0].markdown, /could not read this thread's first message/);
  assert.equal(todos.list('ana').length, 0);
});

test('a shortcut on a reply whose link Slack would not give still tells the reply\'s thread', async () => {
  const { todos, todoSlack, calls } = setup({ permalink: 'none' });
  await todoSlack.fromShortcut({ eventId: 'shortcut:t3', team: 'T1', channel: 'C0123456', user: 'U1', ts: '1765000000.000300', threadTs: '1765000000.000100', text: 'a reply' });
  const [todo] = todos.list('ana');
  assert.equal(todo.source.url, 'https://acme.slack.com/archives/C0123456/p1765000000000300?thread_ts=1765000000.000100&cid=C0123456');
  todos.setDone(todo.id, 'ana', true);
  await settle();
  assert.deepEqual(calls.replies.map((r) => [r.channel, r.threadTs]), [['C0123456', '1765000000.000100']], 'the parent, not the reply');
});

test('a Slack link removed from a todo is no longer posted to, though the todo came from it', async () => {
  const { todos, todoSlack, calls } = setup();
  await todoSlack.fromShortcut({ eventId: 'shortcut:t4', team: 'T1', channel: 'C0123456', user: 'U1', ts: '1765000000.000300', text: 'from slack' });
  const [todo] = todos.list('ana');
  todos.removeLink(todo.id, 'ana', todo.source.url);
  todos.update(todo.id, 'ana', { title: 'a private title now' });
  todos.handOver(todo.id, 'ana', 'sam');
  await settle();
  todos.setDone(todo.id, 'sam', true);
  await settle();
  assert.equal(calls.replies.length, 0, 'no thread reply on hand-over or done');
  assert.doesNotMatch(calls.dms[0].markdown, /slack\.com/, 'and no thread link in the direct message');
});
