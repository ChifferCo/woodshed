// Copy session ID (public/session.js): the id the command line, `woodshed-session` and an outside agent take, offered
// from a session's ⋯ menu, its Details and the palette, run here as the page has it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

function copyItem(clipboard) {
  const toasts = [];
  const code = between('  async function copyWords(', '  // Invite an engineer:');
  const make = new Function('W', 'navigator', `${code}\nreturn copyIdItem;`);
  return { item: make({ shell: { toast: (t) => toasts.push(t) } }, { clipboard })({ id: 'aaaa1111', branch: 'x' }), toasts };
}

test('it copies the bare session id and says so', async () => {
  const copied = [];
  const { item, toasts } = copyItem({ writeText: async (t) => { copied.push(t); } });
  assert.equal(item.label, 'Copy session ID');
  await item.run();
  assert.deepEqual(copied, ['aaaa1111']);
  assert.deepEqual(toasts, ['Session ID copied: aaaa1111']);
});

test('a browser that refuses the clipboard says it was not copied', async () => {
  const { item, toasts } = copyItem({ writeText: async () => { throw new Error('denied'); } });
  await item.run();
  assert.deepEqual(toasts, ['Not copied: denied']);
});

test('the ⋯ menu, Details and the palette all offer it, for a session with no branch too', () => {
  assert.match(between('  function cardActions(s) {', '  // One menu for every card'), /\n {6}copyIdItem\(s\),\n/);
  assert.match(between('  function paletteActions(item) {', '  // For a menu another module'), /label: 'Copy its session ID', run: \(\) => copyId\(s\)/);
  assert.match(source, /items: \[copyIdItem\(s\), s\.branch && copyBranch\(s\)/);
});
