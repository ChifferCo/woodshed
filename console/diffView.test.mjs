// The plain Diff view has no tab on the pane bar (public/session.js): Open ▾, which a phone's ⋯ holds too, and the
// palette are its ways in, read here from the page's source.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

function openActions(session) {
  const opened = [];
  const code = between('  function openActions(s) {', '\n  }\n');
  const make = new Function('data', 'dataActions', 'editorUrl', 'setTab', `${code}\n  }\nreturn openActions;`);
  return { items: make({}, () => [], () => '', (tab) => opened.push(tab))(session), opened };
}

test('Open ▾ offers Diff on a running coding session alone, and it opens the view', () => {
  const { items, opened } = openActions({ status: 'running', kind: 'task' });
  const diff = items.find((item) => item.label === 'Diff');
  diff.run();
  assert.deepEqual(opened, ['diff']);
  assert.deepEqual(openActions({ status: 'stopped', kind: 'task' }).items, []);
  assert.deepEqual(openActions({ status: 'running', kind: 'ask' }).items, [], 'a question changes no code');
});

test('a phone\'s ⋯ and the palette offer it too', () => {
  assert.match(between('  function paneActions(s) {', '\n  }\n'), /\.\.\.openActions\(s\)/);
  assert.match(between('  function paletteActions(item) {', '\n  }\n'), /label: 'Open the diff', run: open\('diff'\)/);
});

test('a file in the list is scrolled to, not followed: a #hash would read the tab from the address again', () => {
  assert.match(between("class: 'rv-tree'", "class: 'rv-files'"), /e\.preventDefault\(\);[\s\S]*scrollIntoView/);
});
