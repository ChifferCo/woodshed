import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import chat from './public/chatThread.cjs';
import { parseCodexRollout } from '../session/sessionTranscript.mjs';

const at = '2026-11-19T10:00:00.000Z';

test('a run of tool calls between messages is one work log, keyed by its first call', () => {
  const entries = [
    { role: 'user', text: 'Fix the login bug', at },
    { role: 'assistant', text: 'Looking at it.', at },
    { role: 'tool', tool: 'Read', text: 'login.js', at },
    { role: 'tool', tool: 'Bash', text: 'npm test', at, error: true },
    { role: 'tool', tool: 'Edit', text: 'login.js', at },
    { role: 'assistant', text: 'Fixed.', at },
    { role: 'user', text: '[Request interrupted by user]', at },
    { role: 'tool', tool: 'Bash', text: 'ls', at },
  ];
  const items = chat.items(entries);
  assert.deepEqual(items.map((i) => i.kind), ['user', 'assistant', 'work', 'assistant', 'note', 'work']);
  assert.equal(items[2].key, `${at}:work:0`);
  assert.equal(items[2].tools.length, 3);
  assert.equal(items[2].failed, 1);
  assert.equal(items[4].text, 'Interrupted');
  assert.equal(items[5].key, `${at}:work:1`);
  // An entry added after a work log leaves its key where it was, so a fold the person opened stays open.
  assert.equal(chat.items([...entries, { role: 'tool', tool: 'Read', text: 'b', at }])[5].key, `${at}:work:1`);
});

test('a work log is summed up by what its tools did, claude\'s names and codex\'s', () => {
  const tools = ['Bash', 'Bash', 'Edit', 'Read', 'Grep', 'shell', 'apply_patch', 'TodoWrite', 'mcp__slack__send'].map((tool) => ({ tool }));
  assert.equal(chat.workSummary(tools), 'Ran 3 commands, edited 2 files, read 1 file, searched 1 time, updated the plan, used 1 other tool');
  assert.equal(chat.workSummary([{ tool: 'exec_command' }]), 'Ran 1 command');
  assert.equal(chat.workSummary([]), '');
});

test("codex's turn cut short is a note, Denied with the command for a refused approval, and ends Working", () => {
  // statusd's reading of a real codex 0.167 rollout: No at an approval, then ■ Stop mid-reply.
  const entries = parseCodexRollout(fs.readFileSync(new URL('../shared/__fixtures__/rollout-codex-interrupted.jsonl', import.meta.url), 'utf8'));
  assert.deepEqual(chat.items(entries).filter((i) => i.kind === 'note').map((i) => i.text),
    ['Denied: echo hi > hello-codexfix.txt', 'Interrupted', 'Interrupted']);
  const now = Date.parse('2026-11-19T17:15:25.000Z');
  const denied = { entries: entries.slice(0, 4), writtenAt: now - 1000 };
  assert.equal(chat.endedByStop(denied), true, 'the page stops saying Working before the console reads the state');
  assert.equal(chat.midTurn(denied, 0, now), false);
  const before = { entries: entries.slice(0, 3), writtenAt: now - 1000 };
  assert.equal(chat.midTurn(before, 0, now), true, 'the record ends on the call that asks: still its turn, as the record says');
  assert.equal(chat.endedByStop({ entries: entries.slice(0, 5), writtenAt: now }), false, 'a new message starts a turn again');
});

test("a turn's changes are its files, each once, under its last work log that edited one, and no other turn's", () => {
  const diff = (path, op, add, del, lines) => ({ path, op, add, del, hunks: [{ head: '@@', lines }] });
  const list = chat.items([
    { role: 'user', text: 'Make two edits, then a new file', at },
    { role: 'tool', tool: 'Read', text: 'a.js', at },
    { role: 'tool', tool: 'Edit', text: 'a.js', at, diffs: [diff('a.js', 'edit', 1, 1, ['-one', '+two'])] },
    { role: 'assistant', text: 'One done.', at },
    { role: 'tool', tool: 'Edit', text: 'a.js', at, diffs: [diff('a.js', 'edit', 2, 0, ['+x', '+y'])] },
    { role: 'tool', tool: 'Write', text: 'b.js', at, diffs: [{ ...diff('b.js', 'add', 1, 0, ['+b']), cut: true }] },
    { role: 'tool', tool: 'Bash', text: 'npm test', at },
    { role: 'tool', tool: 'Edit', text: 'c.js', at, error: true },
    { role: 'assistant', text: 'Done.', at },
    { role: 'user', text: 'Now the docs', at },
    { role: 'tool', tool: 'apply_patch', text: 'README.md', at, diffs: [diff('README.md', 'edit', 1, 0, ['+docs']), diff('old.md', 'delete', 0, 0, [])] },
    { role: 'user', text: 'Just run the tests', at },
    { role: 'tool', tool: 'Bash', text: 'npm test', at },
  ]);
  const changes = chat.turnChanges(list);
  assert.deepEqual([...changes.keys()], [`${at}:work:1`, `${at}:work:2`]);
  const first = changes.get(`${at}:work:1`);
  assert.equal(first.turn, `${at}:work:0`, 'kept by its first work log, which stays put as the turn goes on');
  assert.deepEqual(first.files.map((f) => [f.path, f.op, f.add, f.del, f.edits.length, f.cut]), [['a.js', 'edit', 3, 1, 2, false], ['b.js', 'add', 1, 0, 1, true]]);
  assert.deepEqual(first.files[0].edits.map((e) => e.hunks[0].lines), [['-one', '+two'], ['+x', '+y']]);
  assert.deepEqual([first.add, first.del, first.commands, first.cut], [4, 1, true, true]);
  const second = changes.get(`${at}:work:2`);
  assert.deepEqual(second.files.map((f) => [f.path, f.op]), [['README.md', 'edit'], ['old.md', 'delete']]);
  assert.equal(second.commands, false, 'only its own commands count');
  // A file made and then edited stays new; one edited and then written whole was rewritten.
  const again = chat.turnChanges(chat.items([
    { role: 'tool', tool: 'Write', diffs: [diff('n.js', 'add', 1, 0, ['+a'])] },
    { role: 'tool', tool: 'Edit', diffs: [diff('n.js', 'edit', 1, 1, ['-a', '+b'])] },
    { role: 'tool', tool: 'Edit', diffs: [diff('m.js', 'edit', 1, 1, ['-a', '+b'])] },
    { role: 'tool', tool: 'Write', diffs: [diff('m.js', 'add', 1, 0, ['+c'])] },
  ]));
  assert.deepEqual(again.get('i:0:work').files.map((f) => [f.path, f.op]), [['n.js', 'add'], ['m.js', 'rewrite']]);
});

test('a question the agent asked is its own item, out of the work log around it', () => {
  const q = [{ question: 'Tabs or spaces?', options: ['Tabs', 'Spaces'] }];
  const list = chat.items([
    { role: 'tool', tool: 'Bash', text: 'ls' },
    { role: 'tool', tool: 'AskUserQuestion', text: 'Tabs or spaces?', questions: q, answered: true },
    { role: 'tool', tool: 'Read', text: 'a.js' },
  ]);
  assert.deepEqual(list.map((i) => i.kind), ['work', 'ask', 'work']);
  assert.deepEqual(list[1], { kind: 'ask', key: 'i:1:ask', questions: q, answered: true, declined: false, at: undefined });
});

test('an item\'s key is what it is, so it stays on its item when entries drop off the front of the read', () => {
  const t = (s) => `2026-12-28T09:12:${String(s).padStart(2, '0')}.000Z`;
  const q = [{ question: 'Tabs or spaces?', options: ['Tabs', 'Spaces'] }];
  const entries = [
    { role: 'user', text: 'Start', at: t(0) },
    { role: 'tool', tool: 'Read', text: 'a.js', at: t(1) },
    { role: 'assistant', text: 'Read it.', at: t(2) },
    { role: 'user', text: 'Edit it', at: t(3) },
    { role: 'tool', tool: 'Edit', text: 'a.js', at: t(4), diffs: [{ path: 'a.js', op: 'edit', add: 1, del: 0, hunks: [] }] },
    { role: 'tool', tool: 'Bash', text: 'npm test', at: t(5) },
    { role: 'tool', tool: 'AskUserQuestion', questions: q, at: t(6) },
    { role: 'tool', tool: 'ExitPlanMode', plan: 'Do it', at: t(7) },
    { role: 'event', event: 'compacted', at: t(8) },
    { role: 'tool', tool: 'Read', text: 'b.js', at: t(9) },
  ];
  const whole = chat.items(entries);
  assert.ok(whole.every((item) => typeof item.key === 'string'), 'every key is a string');
  assert.equal(whole.find((i) => i.kind === 'work' && i.tools[0].tool === 'Edit').key, `${t(4)}:work:0`, 'a work log: its first call\'s');
  assert.equal(whole.find((i) => i.kind === 'ask').key, `${t(6)}:ask:0`);
  assert.equal(whole.find((i) => i.kind === 'plan').key, `${t(7)}:plan:0`);
  const byKey = (list) => new Map(list.map((item) => [item.key, item]));
  const was = byKey(whole);
  for (const drop of [1, 2, 3, 4]) {
    const after = chat.items(entries.slice(drop));
    for (const item of after) {
      assert.ok(was.has(item.key), `${item.key} was a key before ${drop} dropped`);
      assert.equal(was.get(item.key).kind, item.kind);
      assert.equal(was.get(item.key).at, item.at);
    }
    // turnChanges follows the same keys, for the log and for its turn.
    const ch = chat.turnChanges(after);
    assert.deepEqual([...ch.keys()], [`${t(4)}:work:0`]);
    assert.equal(ch.get(`${t(4)}:work:0`).turn, `${t(4)}:work:0`);
  }
});

test('two items written at the same time get keys of their own, and a missing time falls back to the place in the read', () => {
  const at = '2026-12-28T09:12:03.123Z';
  const list = chat.items([
    { role: 'tool', tool: 'Bash', text: 'ls', at },
    { role: 'assistant', text: 'One', at },
    { role: 'tool', tool: 'Bash', text: 'pwd', at },
    { role: 'tool', tool: 'AskUserQuestion', questions: [{ question: 'A?', options: ['x'] }], at },
    { role: 'tool', tool: 'AskUserQuestion', questions: [{ question: 'B?', options: ['y'] }], at },
    { role: 'user', text: 'No time', at: null },
    { role: 'tool', tool: 'Read', text: 'c.js' },
  ]);
  assert.deepEqual(list.map((i) => i.key), [
    `${at}:work:0`, `${at}:assistant:0`, `${at}:work:1`, `${at}:ask:0`, `${at}:ask:1`, 'i:5:user', 'i:6:work',
  ]);
  assert.equal(new Set(list.map((i) => i.key)).size, list.length);
});

test('an entry the record names is keyed by its id, before its time or place', () => {
  const list = chat.items([
    { role: 'tool', tool: 'Bash', text: 'ls', at: '2026-12-28T09:12:03.123Z', id: 'e-41' },
    { role: 'tool', tool: 'AskUserQuestion', questions: [{ question: 'A?', options: ['x'] }], at: null, id: 7 },
    { role: 'user', text: 'Hi', at: '2026-12-28T09:12:04.000Z', id: '' },
  ]);
  assert.deepEqual(list.map((i) => i.key), ['id:e-41', 'id:7', '2026-12-28T09:12:04.000Z:user:0']);
});

test('markdown reads into blocks: paragraphs, headings, lists, quotes, tables, rules and fenced code', () => {
  const blocks = chat.markdown([
    '## Plan', '', 'First **this**, then `that`.', 'Same paragraph.', '',
    '- one', '- two', '  wrapped', '', '1. first', '2) second', '',
    '> quoted', '', '---', '',
    '| File | Lines |', '| --- | ---: |', '| a.js | 3 |', '',
    '```js', 'const x = 1;', '', 'x++;', '```', 'after',
  ].join('\n'));
  assert.deepEqual(blocks.map((b) => b.type), ['h', 'p', 'ul', 'ol', 'quote', 'hr', 'table', 'code', 'p']);
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(blocks[1].inline, [
    { t: 'text', v: 'First ' }, { t: 'b', v: 'this' }, { t: 'text', v: ', then ' }, { t: 'code', v: 'that' }, { t: 'text', v: '.\nSame paragraph.' },
  ]);
  assert.deepEqual(blocks[2].items, [[{ t: 'text', v: 'one' }], [{ t: 'text', v: 'two\nwrapped' }]]);
  assert.equal(blocks[3].items.length, 2);
  assert.deepEqual(blocks[6].head.map((c) => c[0].v), ['File', 'Lines']);
  assert.deepEqual(blocks[6].rows, [[[{ t: 'text', v: 'a.js' }], [{ t: 'text', v: '3' }]]]);
  assert.deepEqual(blocks[7], { type: 'code', lang: 'js', text: 'const x = 1;\n\nx++;' });
});

test('a link or code inside bold is read as one, and plain bold stays as it was', () => {
  assert.deepEqual(chat.inline('**[pr#1](https://example.com/1)** and **`x`**'), [
    { t: 'b', v: '[pr#1](https://example.com/1)', in: [{ t: 'a', v: 'pr#1', href: 'https://example.com/1' }] },
    { t: 'text', v: ' and ' },
    { t: 'b', v: '`x`', in: [{ t: 'code', v: 'x' }] },
  ]);
  assert.deepEqual(chat.inline('**plain**'), [{ t: 'b', v: 'plain' }]);
});

test('a list indented under an item is nested in it, and a wrapped line still joins its item', () => {
  const [list, after] = chat.markdown(['- top', '  - one', '  - two', '- next', '  wrapped', '', 'after'].join('\n'));
  assert.deepEqual(list.items, [[{ t: 'text', v: 'top' }], [{ t: 'text', v: 'next\nwrapped' }]]);
  assert.equal(list.nested[1], null);
  assert.deepEqual(list.nested[0], [{ type: 'ul', items: [[{ t: 'text', v: 'one' }], [{ t: 'text', v: 'two' }]] }]);
  assert.equal(after.type, 'p');
  assert.equal('nested' in chat.markdown('- a\n- b')[0], false);
  // A blank line before the nested list keeps it under its item, and the list goes on after it.
  const [spaced, ...rest] = chat.markdown('1. Parent\n\n   - child\n2. Next');
  assert.equal(rest.length, 0);
  assert.deepEqual(spaced.items, [[{ t: 'text', v: 'Parent' }], [{ t: 'text', v: 'Next' }]]);
  assert.deepEqual(spaced.nested[0], [{ type: 'ul', items: [[{ t: 'text', v: 'child' }]] }]);
});

test('a numbered list keeps the number it starts at, and one from 1 says nothing of it', () => {
  const [first, , later] = chat.markdown(['1. one', '2. two', '', 'between', '', '3. three', '4. four'].join('\n'));
  assert.equal(first.type, 'ol');
  assert.equal('start' in first, false);
  assert.equal(later.start, 3);
  assert.deepEqual(later.items, [[{ t: 'text', v: 'three' }], [{ t: 'text', v: 'four' }]]);
});

test('a table cell keeps an escaped pipe, and a pipe inside code, as one cell', () => {
  // As a real claude wrote it: GFM's `\|` in a code span. Some models leave the pipe in code unescaped.
  const [table] = chat.markdown([
    '| What | Source |', '| --- | --- |',
    "| count | `find console -name '*.mjs' \\| wc -l` |",
    '| raw | `a | b` and c \\| d |',
  ].join('\n'));
  assert.equal(table.head.length, 2);
  assert.deepEqual(table.rows.map((r) => r.length), [2, 2]);
  assert.deepEqual(table.rows[0][1], [{ t: 'code', v: "find console -name '*.mjs' | wc -l" }]);
  assert.deepEqual(table.rows[1][1], [{ t: 'code', v: 'a | b' }, { t: 'text', v: ' and c | d' }]);
});

test('a fence left open runs to the end, and markup inside code stays text', () => {
  assert.deepEqual(chat.markdown('```\n**not bold**\n<b>x</b>'), [{ type: 'code', lang: '', text: '**not bold**\n<b>x</b>' }]);
  assert.deepEqual(chat.inline('`**x**`'), [{ t: 'code', v: '**x**' }]);
});

test('only http, https and mailto become links: a reply cannot make a javascript: link', () => {
  assert.deepEqual(chat.inline('[docs](https://example.com/a) and [bad](javascript:alert(1))'), [
    { t: 'a', v: 'docs', href: 'https://example.com/a' }, { t: 'text', v: ' and ' }, { t: 'text', v: '[bad](javascript:alert(1)' }, { t: 'text', v: ')' },
  ]);
  assert.deepEqual(chat.inline('see https://github.com/o/r/pull/12.'), [
    { t: 'text', v: 'see ' }, { t: 'a', v: 'https://github.com/o/r/pull/12', href: 'https://github.com/o/r/pull/12' }, { t: 'text', v: '.' },
  ]);
  assert.deepEqual(chat.inline('snake_case_name and 2*3*4'), [{ t: 'text', v: 'snake_case_name and 2*3*4' }], 'no emphasis inside words');
});

test('a link inside bold or emphasis is a link, not its brackets and address as text', () => {
  const url = 'https://github.com/o/r/pull/205';
  assert.deepEqual(chat.inline(`**Merge [r#205](${url}).**`), [
    { t: 'b', v: `Merge [r#205](${url}).`, in: [{ t: 'text', v: 'Merge ' }, { t: 'a', v: 'r#205', href: url }, { t: 'text', v: '.' }] },
  ]);
  assert.deepEqual(chat.inline('*see `x` and https://example.com/a*'), [
    { t: 'i', v: 'see `x` and https://example.com/a', in: [{ t: 'text', v: 'see ' }, { t: 'code', v: 'x' }, { t: 'text', v: ' and ' }, { t: 'a', v: 'https://example.com/a', href: 'https://example.com/a' }] },
  ]);
  assert.deepEqual(chat.inline('**[bad](javascript:alert(1))**')[0].in[0], { t: 'text', v: '[bad](javascript:alert(1)' }, 'the same links only, inside bold too');
  assert.deepEqual(chat.inline('**plain**'), [{ t: 'b', v: 'plain' }], 'bold with nothing inside it stays one word');
});

test('a sent message waits until the record holds it, then goes; one never seen goes after ten minutes', () => {
  const now = Date.parse(at);
  // A file's path goes in the message itself (chat.js send), so the record holds the message as sent, its spaces aside.
  const pending = [{ text: 'Run the tests', sentAt: now - 2000 }, { text: 'Then  push\n/tmp/uploads/a.png', sentAt: now - 1000 }];
  assert.equal(chat.stillPending(pending, [], now).length, 2);
  const held = [{ role: 'user', text: 'Run the tests', at: new Date(now - 1500).toISOString() }];
  assert.deepEqual(chat.stillPending(pending, held, now).map((p) => p.text), ['Then  push\n/tmp/uploads/a.png']);
  const both = [...held, { role: 'user', text: 'Then push\n/tmp/uploads/a.png', at: new Date(now).toISOString() }];
  assert.deepEqual(chat.stillPending(pending, both, now), []);
  // The same words asked an hour ago are not this message.
  assert.equal(chat.stillPending(pending, [{ role: 'user', text: 'Run the tests', at: new Date(now - 3_600_000).toISOString() }], now).length, 2);
  assert.deepEqual(chat.stillPending(pending, [], now + 11 * 60_000), []);
});

test('the working clock counts from the newest message the person sent', () => {
  const t0 = Date.parse(at);
  assert.equal(chat.turnStart([{ role: 'user', text: 'a', at }, { role: 'tool', tool: 'Bash', text: 'x', at: null }]), t0);
  assert.equal(chat.turnStart([]), null);
  assert.equal(chat.elapsed(t0, t0 + 8_000), '8s');
  assert.equal(chat.elapsed(t0, t0 + 125_000), '2m 05s');
  assert.equal(chat.elapsed(t0, t0 + 3_780_000), '1h 03m');
});

test('the agent\'s thinking is an item of its own between tool calls, and the turn goes on after it', () => {
  const now = Date.parse(at);
  const entries = [{ role: 'tool', tool: 'Bash', text: 'a', at, id: '1' }, { role: 'event', event: 'thinking', text: 'Now the tests.', at, id: '2' }, { role: 'tool', tool: 'Bash', text: 'b', at, id: '3' }];
  assert.deepEqual(chat.items(entries).map((i) => [i.kind, i.text]), [['work', undefined], ['thinking', 'Now the tests.'], ['work', undefined]]);
  assert.equal(chat.midTurn({ entries: entries.slice(0, 2), writtenAt: now - 5_000 }, 0, now), true);
});

test('a record that moved in the last 90 s and ends on the person or a tool is a turn still running', () => {
  const now = Date.parse(at);
  const rec = (role, ago) => ({ entries: [{ role: 'user', text: 'a' }, { role }], writtenAt: now - ago });
  assert.equal(chat.midTurn(rec('tool', 5_000), 0, now), true);
  assert.equal(chat.midTurn(rec('user', 5_000), 0, now), true);
  assert.equal(chat.midTurn(rec('assistant', 5_000), 0, now), false, 'it replied: the turn is over');
  assert.equal(chat.midTurn(rec('tool', 120_000), 0, now), false, 'stopped mid-turn: the console\'s state says so');
  assert.equal(chat.midTurn(rec('tool', 5_000), now - 2_000, now), false, 'the console said it settled after this was written: Esc stopped it');
  const interrupted = { entries: [{ role: 'tool' }, { role: 'user', text: '[Request interrupted by user]' }], writtenAt: now - 1000 };
  assert.equal(chat.midTurn(interrupted, 0, now), false, 'claude\'s note of an Esc ends the turn');
  assert.equal(chat.endedByStop(interrupted), true, 'the page stops saying Working before the console reads the state');
  assert.equal(chat.endedByStop(rec('tool', 5_000)), false);
  assert.equal(chat.endedByStop(null), false);
  assert.equal(chat.midTurn(null, 0, now), false);
  assert.equal(chat.midTurn({ entries: [], writtenAt: now }, 0, now), false);
});

test('a question is answered from the page while it is open and each takes one option, with a pick for every question', () => {
  const two = { kind: 'ask', answered: false, declined: false, questions: [
    { question: 'Which colour?', options: ['Red', 'Blue'] }, { question: 'Which size?', options: ['S', 'M', 'L'] },
  ] };
  assert.equal(chat.canAnswer(two), true);
  assert.equal(chat.canAnswer({ ...two, answered: true }), false);
  assert.equal(chat.canAnswer({ ...two, declined: true }), false);
  assert.equal(chat.canAnswer({ ...two, questions: [{ question: 'Toppings?', options: ['Cheese'], multiSelect: true }] }), true, 'several options are picked here too');
  assert.equal(chat.answerBody(two, [1]), null, 'the second has no pick yet');
  assert.equal(chat.answerBody(two, [1, 3]), null);
  assert.deepEqual(chat.answerBody(two, [1, 0]), { kind: 'question', questions: [
    { question: 'Which colour?', options: ['Red', 'Blue'], pick: 1 }, { question: 'Which size?', options: ['S', 'M', 'L'], pick: 0 },
  ] });
});

test('an answer of the person\'s own, and a multi-select question\'s options, make the answer\'s body', () => {
  const item = { kind: 'ask', answered: false, declined: false, questions: [
    { question: 'Which toppings?', options: ['Cheese', 'Olives', 'Basil'], multiSelect: true }, { question: 'Which crust?', options: ['Thin', 'Thick'] },
  ] };
  assert.equal(chat.answerBody(item, [[], 'own'], ['', 'Stuffed']), null, 'a multi-select with nothing on and no text has no answer');
  assert.equal(chat.answerBody(item, [[0], 'own'], ['', '   ']), null, 'own picked with nothing typed is no answer');
  assert.deepEqual(chat.answerBody(item, [[2, 0, 2], 'own'], ['  pineapple ', 'Stuffed,\nwith cheese']), { kind: 'question', questions: [
    { question: 'Which toppings?', options: ['Cheese', 'Olives', 'Basil'], multiSelect: true, picks: [0, 2], text: 'pineapple' },
    { question: 'Which crust?', options: ['Thin', 'Thick'], text: 'Stuffed, with cheese' },
  ] }, 'the options in order, once each; the text on one line, as the picker takes it');
  assert.deepEqual(chat.answerBody(item, [[], 1], ['Anchovies', 'typed, then another picked']).questions,
    [{ question: 'Which toppings?', options: ['Cheese', 'Olives', 'Basil'], multiSelect: true, picks: [], text: 'Anchovies' },
      { question: 'Which crust?', options: ['Thin', 'Thick'], pick: 1 }], 'text left behind when an option was picked is not sent');
  assert.equal(chat.ownText('x'.repeat(1200)).length, 1000);
});

test('an approval reads as what is asked, then what would run, the reason last', () => {
  assert.deepEqual(chat.approvalText({ what: 'Bash command', title: 'Do you want to proceed?', detail: ['Write the date', 'date > now.txt'] }),
    { asks: 'Bash command: Do you want to proceed?', lines: ['Write the date', 'date > now.txt'] });
  assert.deepEqual(chat.approvalText({ what: null, title: 'Would you like to run the following command?', detail: ['Reason: migrate first', '$ npm run migrate'] }),
    { asks: 'Would you like to run the following command?', lines: ['$ npm run migrate', 'Reason: migrate first'] });
});

test('one read at a time: one asked for meanwhile runs when it ends, so a session opened mid-read is read', async () => {
  // As the Chat tab: A's read is on its way when B is shown; its answer is for A, dropped, and B's read must still run.
  let shown = 'A';
  const ran = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const read = chat.oneAtATime(async () => {
    const id = shown;
    ran.push(`start ${id}`);
    if (id === 'A') await held;
    ran.push(`end ${id}`);
  });
  const first = read();
  shown = 'B';
  await read();
  assert.deepEqual(ran, ['start A'], 'B waits for A, and is not run twice at once');
  release();
  await first;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ran, ['start A', 'end A', 'start B', 'end B'], 'B is read once A answered');
  await read();
  await read();
  assert.equal(ran.filter((r) => r === 'start B').length, 3, 'calls with nothing on its way run at once');
});

test('a message waits for a file still uploading, which Enter would otherwise send without and drop', () => {
  const up = { name: 'shot.png', path: '/tmp/uploads/shot.png' };
  const busy = { name: 'log.txt', path: null, busy: true };
  assert.equal(chat.notReady({ text: 'look at this', files: [up], sending: false }), null);
  assert.match(chat.notReady({ text: 'look at this', files: [up, busy], sending: false }), /log.txt is still uploading/);
  assert.equal(chat.notReady({ text: '  ', files: [], sending: false }), 'nothing to send');
  assert.equal(chat.notReady({ text: '', files: [up], sending: false }), null, 'a file alone is a message');
  assert.equal(chat.notReady({ text: 'x', files: [], sending: true }), 'sending');
});

test('a message the console holds says it is not sent yet, and waits as long as the turn runs', () => {
  assert.equal(chat.pendingLabel('held', 'claude'), 'Not sent yet: it goes in when claude is back at its prompt');
  assert.equal(chat.pendingLabel('sent', 'codex'), 'Sent, waiting for codex');
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const hour = 60 * 60_000;
  const left = chat.stillPending([{ text: 'held one', sentAt: now - hour, state: 'held' }, { text: 'sent one', sentAt: now - hour, state: 'sent' }], [], now);
  assert.deepEqual(left.map((p) => p.text), ['held one'], 'a held one is not let go after ten minutes; a sent one is');
});

test('the page waits on a send longer than the console waits on statusd typing it', async () => {
  const { sendTimeoutMs } = await import('./fleet.mjs');
  for (const text of ['hi', 'x'.repeat(8000), Array.from({ length: 400 }, () => 'a').join('\n')]) {
    assert.ok(chat.sendTimeoutMs(text) > sendTimeoutMs(text), `${text.length} characters`);
  }
});


test('a queued message is not taken as arrived by an earlier prompt that starts the same', () => {
  // The review's case: "Run the tests" was sent a moment ago, and "Run the tests again" is queued behind a busy turn.
  const entries = [{ role: 'user', text: 'Run the tests', at: '2026-11-19T12:00:00.000Z' }, { role: 'assistant', text: 'ok', at: '2026-11-19T12:00:03.000Z' }];
  const sentAt = Date.parse('2026-11-19T12:00:05.000Z');
  const queued = { text: 'Run the tests', sentAt, state: 'held', after: chat.lastUserAt(entries) };
  assert.deepEqual(chat.stillPending([queued], entries, sentAt + 1000).length, 1, 'the earlier one is not it');
  const arrived = [...entries, { role: 'user', text: 'Run the tests', at: '2026-11-19T12:01:00.000Z' }];
  assert.equal(chat.stillPending([queued], arrived, sentAt + 60_000).length, 0, 'the one after it is');
  // A first message, with nothing of the person's in the record yet.
  const first = { text: 'hello', sentAt, state: 'sent', after: null };
  assert.equal(chat.stillPending([first], [{ role: 'user', text: 'hello', at: '2026-11-19T11:59:59.000Z' }], sentAt).length, 0, 'no earlier one: any is it, whatever the clocks say');
});

test('one entry in the record settles one of two identical messages, on this read and every one after', () => {
  // The review's case: "go on" sent twice, the second queued; the first arrives.
  const sentAt = Date.parse('2026-11-19T12:00:05.000Z');
  const pending = [
    { text: 'go on', sentAt, state: 'sent', after: null },
    { text: 'go on', sentAt: sentAt + 1000, state: 'held', after: null },
  ];
  const entries = [{ role: 'user', text: 'go on', at: '2026-11-19T12:00:06.000Z' }];
  const first = chat.stillPending(pending, entries, sentAt + 2000);
  assert.equal(first.length, 1, 'the first settled, the second still waiting');
  // The page keeps what it got and reads again with the same record: the same entry does not settle the second.
  const again = chat.stillPending(first, entries, sentAt + 4000);
  assert.equal(again.length, 1, 'still waiting on the next read');
  const arrived = [...entries, { role: 'user', text: 'go on', at: '2026-11-19T12:01:00.000Z' }];
  assert.equal(chat.stillPending(again, arrived, sentAt + 60_000).length, 0, 'its own entry settles it');
});

test('the page\'s pending messages are kept as the same objects, so its sends go on updating them', () => {
  const sentAt = Date.parse('2026-11-19T12:00:05.000Z');
  const first = { text: 'go on', sentAt, state: 'sent', after: null };
  const second = { text: 'go on', sentAt: sentAt + 1000, state: 'sending', after: null };
  const left = chat.stillPending([first, second], [{ role: 'user', text: 'go on', at: '2026-11-19T12:00:06.000Z' }], sentAt + 2000);
  assert.equal(left[0], second, 'the same bubble, not a copy');
  assert.equal(second.after, '2026-11-19T12:00:06.000Z');
});

test('a longer message that starts the same never settles a queued one, and stripped control characters do not hold one forever', () => {
  const sentAt = Date.parse('2026-11-19T12:00:05.000Z');
  // The review's case: "Run the tests" queued, and "Run the tests and lint" submitted in the TUI tab.
  const queued = { text: 'Run the tests', sentAt, state: 'held', after: null };
  assert.equal(chat.stillPending([queued], [{ role: 'user', text: 'Run the tests and lint', at: '2026-11-19T12:00:06.000Z' }], sentAt + 1000).length, 1);
  assert.equal(chat.stillPending([queued], [{ role: 'user', text: 'Run  the\ntests', at: '2026-11-19T12:00:06.000Z' }], sentAt + 1000).length, 0, 'whitespace aside');
  // A control character statusd leaves out: the record holds the message without it.
  const withNul = { text: 'fix it\u0000 now', sentAt, state: 'held', after: null };
  assert.equal(chat.stillPending([withNul], [{ role: 'user', text: 'fix it now', at: '2026-11-19T12:00:06.000Z' }], sentAt + 1000).length, 0);
  assert.equal(chat.typeable('a\r\nb\u001bc'), 'a\nbc');
});


test('a Claude paste in the transcript settles the matching sent bubble', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const text = 'Check the project.\n\nThen run the tests.';
  const wrap = (body) => `<pasted_content id="f68d">\n${body}\n</pasted_content>`;
  const pending = (message, after = null) => [{ text: message, sentAt: now, state: 'sent', after }];
  const at = new Date(now).toISOString();
  const record = (body) => [{ role: 'user', text: body, at }];

  assert.deepEqual(chat.stillPending(pending(text), record(wrap(text)), now), []);
  assert.equal(chat.stillPending(pending(text, at), record(wrap(text)), now).length, 1);
  assert.equal(chat.stillPending(pending(text), record(wrap(`${text} and lint.`)), now).length, 1);
  assert.equal(chat.stillPending(pending(text), record(`${wrap(text)}\nAlso lint.`), now).length, 1);

  const long = `${text}\n${'x'.repeat(7950)}`;
  assert.deepEqual(chat.stillPending(pending(long), record(`${wrap(long).slice(0, 8000)}…`), now), []);
  const crlfPaste = wrap(long).replaceAll('\n', '\r\n');
  assert.deepEqual(chat.stillPending(pending(long), record(`${crlfPaste.slice(0, 8000)}…`), now), []);
});

test('a held bubble moves only on a word about its own id: sent once the console sent it, never on an older read', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: '/compact', sentAt: now - 60_000, state: 'held' };
  const b = { id: 'bbbbbbbb-2', text: 'then go on', sentAt: now - 30_000, state: 'held' };
  // An older read of the session, from before either was held: no word on them, so nothing moves (the review's stale count).
  assert.equal(chat.reconcile([a, b], { deliveredIds: [], leftInBox: null }, now).changed, false);
  assert.deepEqual([a.state, b.state], ['held', 'held']);
  const r = chat.reconcile([a, b], { deliveredIds: ['zzzz', 'aaaaaaaa-1'] }, now);
  assert.equal(r.changed, true);
  assert.deepEqual([a.state, b.state], ['sent', 'held']);
  assert.equal(a.sentAt, now - 60_000, 'its send time kept');
  assert.equal(r.pending[0], a, 'the bubble itself, not a copy');
  // Sent ten minutes ago from when it went in, not from when it was first sent: let go only then.
  assert.equal(chat.stillPending([a], [], now + 9 * 60_000).length, 1);
  assert.equal(chat.stillPending([a], [], now + 11 * 60_000).length, 0);
});

test('a held bubble the console left in the agent\'s box says so by its id, and goes once the box is empty again', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'same length', sentAt: now - 60_000, state: 'held' };
  const b = { id: 'bbbbbbbb-2', text: 'same length', sentAt: now - 30_000, state: 'held' };
  chat.reconcile([a, b], { leftInBox: { id: 'bbbbbbbb-2' } }, now);
  assert.deepEqual([a.state, b.state], ['held', 'in-box'], 'by its id, not its length');
  assert.equal(chat.pendingLabel('in-box', 'codex'), "In codex's box, not sent: send or clear it in the TUI tab");
  assert.deepEqual(chat.stillPending([a, b], [], now + 60 * 60_000).map((p) => p.id), ['aaaaaaaa-1', 'bbbbbbbb-2'], 'neither let go in an hour');
  const r = chat.reconcile([a, b], { leftInBox: null }, now);
  assert.deepEqual(r.pending.map((p) => p.id), ['aaaaaaaa-1'], 'the box empty again: let go');
});

test('a failed send is put back to send again only when the console refused it with its reason', () => {
  assert.equal(chat.consoleRefused({ status: 409, answered: true }), true);
  assert.equal(chat.consoleRefused({ status: 502, answered: false }), false, 'a proxy\'s page: the console may have sent it');
  assert.equal(chat.consoleRefused(new TypeError('Failed to fetch')), false, 'the connection lost');
  assert.equal(chat.consoleRefused(Object.assign(new Error('t'), { name: 'TimeoutError' })), false);
});

test('a send whose answer was lost waits as held once the console lists it held, else goes as a sent one does', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'go on', sentAt: now, state: 'unconfirmed' };
  assert.match(chat.pendingLabel('unconfirmed', 'claude'), /no word back/);
  assert.equal(chat.stillPending([a], [], now + 60 * 60_000).length, 1, 'not by the clock: the session list may be late');
  assert.equal(chat.reconcile([a], { heldIds: ['aaaaaaaa-1'] }, now + 60_000).changed, true);
  assert.equal(a.state, 'held');
  assert.equal(chat.stillPending([a], [], now + 60 * 60_000).length, 1, 'held: it waits for the turn, however long');
  assert.equal(chat.reconcile([a], { deliveredIds: ['aaaaaaaa-1'] }, now).changed, true);
  assert.equal(a.state, 'sent');
  const b = { id: 'bbbbbbbb-2', text: 'and then', sentAt: now, state: 'unconfirmed' };
  chat.reconcile([b], { refusedIds: ['bbbbbbbb-2'] }, now);
  assert.equal(b.state, 'refused');
});

test('the phone box keeps its draft only for a refusal that typed nothing, and says held, maybe and sent apart', () => {
  const o = (x) => chat.boxSendOutcome({ agent: 'codex', ...x });
  assert.deepEqual(o({ answer: { ok: true, held: false } }), { clear: true, toast: 'Sent' });
  assert.match(o({ answer: { ok: true, held: true } }).toast, /^Not sent yet: it goes in when codex is back at its prompt/);
  assert.match(o({ answer: { ok: true, unknown: true } }).toast, /may have gone in/);
  assert.match(o({ answer: {} }).toast, /no word back/, 'an answer that could not be read');
  assert.deepEqual(o({ err: Object.assign(new Error('too long'), { status: 400, answered: true }) }), { clear: false, toast: 'Not sent: too long' });
  assert.equal(o({ err: Object.assign(new Error('in the box'), { status: 409, answered: true, typed: true }) }).clear, true, 'in the box already');
  for (const err of [new TypeError('Failed to fetch'), Object.assign(new Error('t'), { name: 'TimeoutError' }), Object.assign(new Error('502'), { status: 502, answered: false })]) {
    assert.deepEqual(o({ err }), { clear: true, toast: 'No answer: it may have gone in. Check codex\'s screen before sending it again' });
  }
});

test('a lost answer not held on two reads of the session is said maybe sent; one read, or the same read again, is not enough', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'go on', sentAt: now, state: 'unconfirmed' };
  const read1 = { heldIds: [] };
  chat.reconcile([a], read1, now);
  chat.reconcile([a], read1, now + 1000);
  assert.equal(a.state, 'unconfirmed', 'one read, maybe asked for before the console took it');
  chat.reconcile([a], { heldIds: [] }, now + 5000);
  assert.equal(a.state, 'maybe', 'never held: it went in, or never reached the console');
  assert.match(chat.pendingLabel('maybe', 'claude'), /^Not known whether it went in: check claude's reply/);
  assert.equal(chat.stillPending([a], [], now + 5000 + 11 * 60_000).length, 0);
});

test('a held message is never settled by the same words in the record: the console says when it went', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'run the tests', sentAt: now, state: 'held', after: null };
  const typedInTui = [{ role: 'user', text: 'run the tests', at: '2026-11-19T12:00:05.000Z' }];
  assert.equal(chat.stillPending([a], typedInTui, now + 6000).length, 1, 'the same words typed in the TUI tab');
  chat.reconcile([a], { deliveredIds: ['aaaaaaaa-1'] }, now + 60_000);
  const sentToo = [...typedInTui, { role: 'user', text: 'run the tests', at: '2026-11-19T12:01:00.000Z' }];
  assert.equal(chat.stillPending([a], sentToo, now + 61_000).length, 0, 'once sent, the record settles it');
});

test('a held message no longer listed on two reads, and named by no list, is not known to have gone; listed again, it is held', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'go on', sentAt: now, state: 'held' };
  chat.reconcile([a], { heldIds: ['aaaaaaaa-1'] }, now);
  const read = { heldIds: [], deliveredIds: [] };
  chat.reconcile([a], read, now + 1000);
  chat.reconcile([a], read, now + 2000);
  assert.equal(a.state, 'held', 'one read, seen twice');
  chat.reconcile([a], { heldIds: [], deliveredIds: [] }, now + 3000);
  assert.equal(a.state, 'maybe', 'gone from the console\'s list on two reads, and no list names it: not known');
  chat.reconcile([a], { heldIds: ['aaaaaaaa-1'] }, now + 4000);
  assert.equal(a.state, 'held', 'a late read that lists it brings it back');
  const old = { id: 'bbbbbbbb-2', text: 'x', sentAt: now, state: 'held' };
  chat.reconcile([old], {}, now);
  chat.reconcile([old], {}, now + 1000);
  assert.equal(old.state, 'held', 'a console that sends no heldIds says nothing either way');
});

test('a refused bubble is never settled by the same words in the record, only by the clock', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'run the tests', sentAt: now, state: 'refused', deliveredAt: now, after: null };
  const typedInTui = [{ role: 'user', text: 'run the tests', at: '2026-11-19T12:00:05.000Z' }];
  assert.equal(chat.stillPending([a], typedInTui, now + 6000).length, 1, 'the same words typed in the TUI tab are not it');
  assert.equal(chat.stillPending([a], typedInTui, now + 11 * 60_000).length, 0);
});

test('a held bubble the session could not take safely says it was not sent, and goes in time', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'yes do it', sentAt: now - 60_000, state: 'held' };
  assert.equal(chat.reconcile([a], { refusedIds: ['aaaaaaaa-1'] }, now).changed, true);
  assert.equal(a.state, 'refused');
  assert.match(chat.pendingLabel('refused', 'claude'), /^Not sent: .*TUI tab/);
  assert.equal(chat.stillPending([a], [], now + 9 * 60_000).length, 1);
  assert.equal(chat.stillPending([a], [], now + 11 * 60_000).length, 0);
});

test('a held bubble whose send got no answer in time stops promising delivery, says so, and goes in time', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const a = { id: 'aaaaaaaa-1', text: 'go on', sentAt: now - 60 * 60_000, state: 'held' };
  assert.equal(chat.reconcile([a], { unknownIds: ['aaaaaaaa-1'] }, now).changed, true);
  assert.equal(a.state, 'unknown');
  assert.match(chat.pendingLabel('unknown', 'codex'), /it may have gone in/);
  assert.equal(chat.stillPending([a], [], now + 9 * 60_000).length, 1, 'shown a while, ten minutes from the word, though sent an hour ago');
  assert.equal(chat.stillPending([a], [], now + 11 * 60_000).length, 0);
});

test('Grok Build and OpenCode tools are counted by what they did', () => {
  const kinds = (names) => names.map((n) => chat.toolKind(n));
  assert.deepEqual(kinds(['execute', 'edit', 'read', 'search', 'fetch', 'delete', 'think']), ['command', 'edit', 'read', 'search', 'web', 'edit', 'tool']);
  assert.deepEqual(kinds(['bash', 'write', 'patch', 'glob', 'grep', 'list', 'webfetch', 'task', 'todowrite']), ['command', 'edit', 'edit', 'search', 'search', 'search', 'web', 'agent', 'plan']);
  assert.equal(chat.workSummary([{ tool: 'bash' }, { tool: 'edit' }, { tool: 'execute' }]), 'Ran 2 commands, edited 1 file');
});

test('the Chat tab keeps the conversations shown last, at most as many as it may, the one shown longest ago going first', () => {
  const kept = chat.keptRecords(3);
  for (const key of ['a', 'b', 'c']) kept.keep(key, { id: key });
  assert.deepEqual(kept.get('a'), { id: 'a' }, 'coming back to one draws it at once');
  kept.keep('a', { id: 'a', writtenAt: 2 });
  kept.keep('d', { id: 'd' });
  assert.equal(kept.get('b'), undefined, 'b was shown longest ago once a came back');
  assert.deepEqual(kept.keys(), ['c', 'a', 'd']);
  assert.deepEqual(kept.get('a'), { id: 'a', writtenAt: 2 }, 'a newer read takes the place of the older');
});

test('a message sent on a kept copy of the record is not settled by the same words sent from elsewhere since', () => {
  // The Chat tab draws a kept copy at once when it comes back to a session (chat.js): as the record stood when it left.
  // The same words reached the session from elsewhere three minutes ago, then this one is sent before the first read.
  const now = Date.parse(at) + 10 * 60_000;
  const kept = [{ role: 'user', text: 'yes', at: new Date(now - 5 * 60_000).toISOString() }];
  const record = [...kept, { role: 'user', text: 'yes', at: new Date(now - 3 * 60_000).toISOString() }];
  const sent = (extra) => [{ id: 'm1', text: 'yes', sentAt: now, state: 'sent', after: chat.lastUserAt(kept), ...extra }];
  assert.deepEqual(chat.stillPending(sent({}), record, now), [], 'with the copy trusted, taken for this one though it never arrived');
  assert.equal(chat.stillPending(sent({ stale: true }), record, now).length, 1, 'stale: it must be recent too');
  const arrived = [...record, { role: 'user', text: 'yes', at: new Date(now + 2000).toISOString() }];
  assert.deepEqual(chat.stillPending(sent({ stale: true }), arrived, now), [], 'and its own words settle it');
});

test('a message typed in from another session reads back as that session\'s, short or saved whole in a file', async () => {
  const { typedMessage } = await import('./sessionStarts.mjs');
  const { MESSAGE_FILE_MARK } = await import('./sessions.mjs');
  const from = { id: 'c0c0c0c0', title: 'Move "invoice" totals', startedFrom: 'b0b0b0b0' };
  const parent = { id: 'b0b0b0b0' };
  const short = typedMessage({ from, to: parent, said: 'Done: totals are in cents.', publicUrl: 'https://console.example' });
  assert.deepEqual(chat.sessionMessage(short.text), { id: 'c0c0c0c0', title: 'Move "invoice" totals', relation: 'started by this session', body: 'Done: totals are in cents.', savedChars: null, savedPath: null });
  const said = Array.from({ length: 20 }, (_, i) => `Line ${i} of the answer.`).join('\n');
  const long = typedMessage({ from, to: parent, said, publicUrl: 'https://console.example' });
  const read = chat.sessionMessage(long.text.replace(MESSAGE_FILE_MARK, '/tmp/uploads/20261210T120000-ab12-message-from-c0c0c0c0.md'));
  assert.equal(read.savedChars, said.length);
  assert.equal(read.savedPath, '/tmp/uploads/20261210T120000-ab12-message-from-c0c0c0c0.md', 'the file in this session, which the card names');
  assert.equal(read.body, 'Line 0 of the answer.\nLine 1 of the answer.\nLine 2 of the answer.\nLine 3 of the answer. …');
  // As the child reads its starter's, and as an older console typed it, with no page line.
  const child = chat.sessionMessage(typedMessage({ from: parent, to: { id: 'c0c0c0c0', startedFrom: 'b0b0b0b0' }, said: 'Use cents.', publicUrl: '' }).text);
  assert.equal(child.relation, 'started this session');
  assert.equal(chat.sessionMessage('[Message from session b0b0b0b0 "x", another session of your person\'s. Answer it with: woodshed-session send b0b0b0b0 "<answer>"]\n\nHi').relation, 'another session of yours');
  assert.equal(chat.sessionMessage('Message from session b0b0b0b0, please fix it'), null, 'the person\'s own words are theirs');
  assert.equal(chat.sessionMessage('[Message from this session\'s own agent]\n\nHi'), null);
});

test('a compaction is a note, and claude\'s plan is an item of its own, out of the work log', () => {
  const list = chat.items([
    { role: 'user', text: 'Plan it', at },
    { role: 'tool', tool: 'Read', text: 'a.txt', at },
    { role: 'tool', tool: 'ExitPlanMode', text: '', plan: '# Plan\n\n1. Do it', answered: true, at },
    { role: 'event', event: 'compacted', text: '', at },
    { role: 'event', event: 'something-new', text: '', at },
  ]);
  assert.deepEqual(list.map((i) => i.kind), ['user', 'work', 'plan', 'note']);
  assert.equal(list[2].text, '# Plan\n\n1. Do it');
  assert.equal(list[2].answered, true);
  assert.match(list[3].text, /^Conversation compacted/);
  // A compaction, and the /compact typed for it, start no turn: Chat does not say Working for them (the console's state,
  // from claude's hooks, says so when a command does start one).
  assert.equal(chat.midTurn({ entries: [{ role: 'event', event: 'compacted', text: '' }], writtenAt: Date.now() }), false);
  assert.equal(chat.midTurn({ entries: [{ role: 'event', event: 'compacted', text: '' }, { role: 'user', text: '/compact', command: true }], writtenAt: Date.now() }), false);
  assert.equal(chat.midTurn({ entries: [{ role: 'user', text: '/model opus', command: true }], writtenAt: Date.now() }), false);
  // A message that only starts with a slash is the person's message, and starts a turn.
  assert.equal(chat.midTurn({ entries: [{ role: 'user', text: '/usr is full, clean it up' }], writtenAt: Date.now() }), true);
});

test('a read that threw: given up on is read again at once, and a failure says why in words', () => {
  assert.deepEqual(chat.readFailure(Object.assign(new Error('x'), { name: 'TimeoutError' }), 30_000), { error: 'no answer in 30 s', again: true });
  assert.deepEqual(chat.readFailure(Object.assign(new Error('x'), { name: 'AbortError' }), 30_000), { error: null, again: true });
  assert.deepEqual(chat.readFailure(new TypeError('Failed to fetch'), 30_000), { error: 'the console could not be reached', again: false });
  assert.deepEqual(chat.readFailure(new Error('the session is not running'), 30_000), { error: 'the session is not running', again: false });
});

test('the Working clock counts from a message sent from here that the record does not hold yet, not from the last turn', () => {
  const entries = [{ role: 'user', text: 'Earlier', at: '2026-12-11T10:00:00.000Z' }];
  const earlier = Date.parse('2026-12-11T10:00:00.000Z');
  const now = earlier + 60_000;
  assert.equal(chat.turnSince(entries, [{ sentAt: now, state: 'sent' }]), now);
  // Held behind the turn running: that turn's clock goes on.
  assert.equal(chat.turnSince(entries, [{ sentAt: now, state: 'held' }]), earlier);
  assert.equal(chat.turnSince(entries, []), earlier);
  assert.equal(chat.turnSince([], [{ sentAt: now, state: 'held' }]), now);
});

test('needsDivider: before the first item, past half an hour, and across midnight', () => {
  const t = (d, hh, mm) => new Date(2026, 0, d, hh, mm).getTime();
  assert.equal(chat.needsDivider(null, t(5, 9, 0)), true);
  assert.equal(chat.needsDivider(t(5, 9, 0), t(5, 9, 30)), false, 'half an hour exactly is not past it');
  assert.equal(chat.needsDivider(t(5, 9, 0), t(5, 9, 31)), true);
  assert.equal(chat.needsDivider(t(5, 23, 50), t(6, 0, 5)), true, 'another day');
  assert.equal(chat.needsDivider(t(5, 9, 0), NaN), false, 'no time, no line');
});

test('dayLabel: today, yesterday, a date, and the year when not this one', () => {
  const now = new Date(2026, 11, 28, 15, 0).getTime();
  const at = (y, mo, d) => new Date(y, mo, d, 9, 12).getTime();
  const time = chat.clockTime(at(2026, 11, 28));
  assert.equal(chat.dayLabel(at(2026, 11, 28), now), `Today · ${time}`);
  assert.equal(chat.dayLabel(at(2026, 11, 27), now), `Yesterday · ${time}`);
  // As the reader's locale writes the date (its calendar's year, its digits), with the year only when not this one's.
  const date = (ms, year) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) });
  assert.equal(chat.dayLabel(at(2026, 11, 21), now), `${date(at(2026, 11, 21), false)} · ${time}`);
  assert.equal(chat.dayLabel(at(2025, 5, 3), now), `${date(at(2025, 5, 3), true)} · ${chat.clockTime(at(2025, 5, 3))}`);
  assert.notEqual(date(at(2025, 5, 3), true), date(at(2025, 5, 3), false), 'an older year is written');
});

test('doingNow: the running turn\'s newest tool call, cut to its first line, and none while it writes', () => {
  const items = (entries) => chat.items(entries.map((e) => ({ at: null, ...e })));
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'Bash', text: 'node --test\nmore' }])), 'running node --test …');
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'Grep', text: 'needle' }])), 'searching needle');
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'TodoWrite', text: '[...]' }])), 'updating the plan');
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'mcp__x__y', text: 'q' }])), 'mcp__x__y q');
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'Bash', text: 'ls' }, { role: 'assistant', text: 'Done' }])), null);
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }])), null);
  assert.equal(chat.doingNow(items([{ role: 'user', text: 'go' }, { role: 'tool', tool: 'Bash', text: 'x'.repeat(300) }])).length, 'running '.length + 161);
});

test('Load earlier messages: who can, and how a read of the newest joins what was loaded', () => {
  const e = (n, extra = {}) => ({ role: 'user', text: `m${n}`, at: `2026-12-28T09:00:${String(n).padStart(2, '0')}.000Z`, id: String(n * 10), ...extra });
  const read = { entries: [e(3), e(4)], partial: true };
  assert.equal(chat.canLoadEarlier(read, false), true);
  assert.equal(chat.canLoadEarlier(read, true), false, 'a stopped session');
  assert.equal(chat.canLoadEarlier({ ...read, saved: true }, false), false, 'its kept copy');
  assert.equal(chat.canLoadEarlier({ ...read, partial: false }, false), false, 'nothing left out');
  assert.equal(chat.canLoadEarlier({ ...read, noEarlier: true }, false), false, 'a statusd that would not read back');
  assert.equal(chat.canLoadEarlier({ entries: [{ role: 'user', text: 'x', at: null }], partial: true }, false), false, 'an image from before ids');

  const { record, added } = chat.withEarlier({ ...read, id: 's' }, { entries: [e(1), e(2), e(3)], partial: false });
  assert.equal(added, 2, 'one already shown is not shown twice');
  assert.deepEqual(record.entries.map((x) => x.text), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(record.partial, false);
  assert.equal(record.keepsEarlier, true);
  // A newest read that moved on: joined at its first entry, what came before it kept.
  const next = chat.withNewest(record, { entries: [e(4), e(5)], partial: true, writtenAt: 2 });
  assert.deepEqual(next.entries.map((x) => x.text), ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.equal(next.partial, false, 'the start was reached');
  // Not joined: the whole record read, a first entry not shown, or one whose id names another entry.
  assert.equal(chat.withNewest(record, { entries: [e(4)], partial: false }).entries.length, 1);
  assert.equal(chat.withNewest(record, { entries: [e(9)], partial: true }).entries.length, 1);
  assert.equal(chat.withNewest(record, { entries: [e(4, { at: 'another time' })], partial: true }).entries.length, 1);
  // Before a load, a read is shown as it came.
  assert.equal(chat.withNewest(read, { entries: [e(4), e(5)], partial: true }).entries.length, 2);
});
