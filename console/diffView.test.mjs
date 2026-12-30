// The plain Diff view has no tab on the pane bar (public/session.js): Open ▾, which a phone's ⋯ holds too, and the
// palette are its ways in, read here from the page's source.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import tabs from './public/sessionTabs.cjs';

const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

function openActions(session, beside = false) {
  const opened = [];
  const code = between('  function openActions(s) {', '\n  }\n');
  const canDiff = source.match(/const canDiff = .*;/)[0];
  const make = new Function('data', 'dataActions', 'editorUrl', 'showsBeside', 'openDiff', 'hideDiff', `${canDiff}\n${code}\n  }\nreturn openActions;`);
  return { items: make({}, () => [], () => '', () => beside, () => opened.push('open'), () => opened.push('hide'))(session), opened };
}

test('Open ▾ offers Diff on a running coding session alone, and it opens the view', () => {
  const { items, opened } = openActions({ status: 'running', kind: 'task' });
  const diff = items.find((item) => item.label === 'Diff');
  diff.run();
  assert.deepEqual(opened, ['open']);
  assert.deepEqual(openActions({ status: 'stopped', kind: 'task' }).items, []);
  assert.deepEqual(openActions({ status: 'running', kind: 'ask' }).items, [], 'a question changes no code');
});

test('while the diff shows beside the conversation, Open ▾ hides it', () => {
  const { items, opened } = openActions({ status: 'running', kind: 'task' }, true);
  assert.deepEqual(items.map((item) => item.label), ['Hide diff']);
  items[0].run();
  assert.deepEqual(opened, ['hide']);
});

test('Diff opens beside Chat and TUI where both fit, and in the whole pane otherwise', () => {
  for (const view of ['chat', 'tui']) {
    assert.equal(tabs.diffBeside(view, 800), true, view);
    assert.equal(tabs.diffBeside(view, 799), false, view);
  }
  for (const view of ['terminal', 'applog', 'review', 'diff']) assert.equal(tabs.diffBeside(view, 1600), false, view);
});

test('an open diff is read again as the agent\'s turn ends, and at no other refresh', () => {
  const el = () => ({ classList: { toggle() {} }, setAttribute() {}, hidden: true });
  const reads = [];
  const code = between('  function watchDiff(s) {', '\n  }\n');
  const watch = new Function('slots', 'tab', 'plainDiff', 'showsBeside', 'renderDiff', 'readDiff', `${code}\n  }\nreturn watchDiff;`)(
    { row: el(), diff: el() }, 'chat', { openFor: null, working: false, beside: false }, Boolean, () => {}, (s) => reads.push(s.state));
  const at = (state) => watch({ id: 'aaaa1111', status: 'running', state });
  for (const state of ['idle', 'idle', 'working', 'working']) at(state);
  assert.deepEqual(reads, ['idle'], 'read as it opened alone');
  for (const state of ['idle', 'idle']) at(state);
  assert.deepEqual(reads, ['idle', 'idle'], 'once more as the turn ended');
});

test('a phone\'s ⋯ and the palette offer it too', () => {
  assert.match(between('  function paneActions(s) {', '\n  }\n'), /\.\.\.openActions\(s\)/);
  assert.match(between('  function paletteActions(item) {', '\n  }\n'), /label: 'Open the diff', run: .*openDiff : open\('diff'\)/);
});

test('a file in the list is scrolled to, not followed: a #hash would read the tab from the address again', () => {
  assert.match(between("class: 'rv-tree'", "class: 'rv-files'"), /e\.preventDefault\(\);[\s\S]*scrollIntoView/);
});
