// The session page's tiles as data (public/tiles.cjs): the address's ?tiles= read strictly, the tree's changes, and
// where each tile and divider sits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const Tiles = require('./public/tiles.cjs');

const A = 'aaaa1111';
const B = 'bbbb2222';
const C = 'cccc3333';
const D = 'dddd4444';
const E = 'eeee5555';

test('?tiles= reads a tree of up to four tiles, and writes it back the same', () => {
  for (const text of [A, `h(${A},${B})`, `v(${A}:tui,${B}:review)`, `h(${A},v(${B}:tui,${C}:review))`, `h(v(${A},${B}),v(${C},${D}:applog))`]) {
    assert.equal(Tiles.serialize(Tiles.parse(text)), text, text);
  }
  assert.deepEqual(Tiles.ids(Tiles.parse(`h(${A},v(${B},${C}))`)), [A, B, C]);
});

test('anything malformed is no tiling at all', () => {
  const bad = [
    null, undefined, '', 'h()', `h(${A})`, `h(${A},${B},${C})`, `x(${A},${B})`, `h(${A},${B}`, `h(${A},${B}))`, `${A},${B}`,
    'h(AAAA1111,bbbb2222)', `h(${A}x,${B})`, `h(${A}:,${B})`, `h(${A}:TUI,${B})`, `h(${A}, ${B})`,
    `h(v(${A},${B}),v(${C},h(${D},${E})))`, 'h(<img src=x>,bbbb2222)', `h(${A},${B})`.repeat(10), 42,
  ];
  for (const text of bad) assert.equal(Tiles.parse(text), null, String(text));
});

test('an unknown tab is dropped, and a session given twice keeps its first tile', () => {
  assert.equal(Tiles.serialize(Tiles.parse(`h(${A}:nope,${B}:tui)`)), `h(${A},${B}:tui)`);
  assert.equal(Tiles.serialize(Tiles.parse(`h(${A},v(${B},${A}))`)), `h(${A},${B})`);
});

test('a tile kept on Diff, a view Review had beside it, opens Review', () => {
  assert.equal(Tiles.serialize(Tiles.parse(`h(${A}:diff,${B}:tui)`)), `h(${A}:review,${B}:tui)`);
});

test('split, replace, remove and prune keep the tree well formed', () => {
  let tree = Tiles.leaf(A, 'tui');
  tree = Tiles.split(tree, A, { id: B }, 'right');
  assert.equal(Tiles.serialize(tree), `h(${A}:tui,${B})`);
  tree = Tiles.split(tree, B, { id: C, tab: 'review' }, 'top');
  assert.equal(Tiles.serialize(tree), `h(${A}:tui,v(${C}:review,${B}))`);
  tree = Tiles.split(tree, A, { id: D }, 'left');
  assert.equal(Tiles.serialize(tree), `h(h(${D},${A}:tui),v(${C}:review,${B}))`);
  assert.equal(Tiles.serialize(Tiles.replace(tree, C, { id: E })), `h(h(${D},${A}:tui),v(${E},${B}))`);
  assert.equal(Tiles.serialize(Tiles.remove(tree, C)), `h(h(${D},${A}:tui),${B})`);
  assert.equal(Tiles.serialize(Tiles.prune(tree, (id) => id === A || id === B)), `h(${A}:tui,${B})`);
  assert.equal(Tiles.prune(tree, () => false), null);
  assert.equal(Tiles.serialize(Tiles.withTab(tree, B, 'chat')), `h(h(${D},${A}:tui),v(${C}:review,${B}:chat))`);
  assert.equal(Tiles.shape(tree), 'h(h(*,*),v(*,*))');
});

test('layout places each tile and divider, with sizes kept per split and held off the edges', () => {
  const tree = Tiles.parse(`h(${A},v(${B},${C}))`);
  const even = Tiles.layout(tree);
  assert.deepEqual(even.tiles, [
    { id: A, x: 0, y: 0, w: 0.5, h: 1 },
    { id: B, x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { id: C, x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ]);
  assert.deepEqual(even.splits.map((s) => [s.dir, s.at]), [['h', 0.5], ['v', 0.5]]);
  const sized = Tiles.layout(tree, [0.7, 0.01]);
  assert.equal(sized.tiles[0].w, 0.7);
  assert.equal(sized.splits[1].at, 0.15, 'no tile is dragged to nothing');
  assert.deepEqual(Tiles.sizesFor({ 'h(*,v(*,*))': [0.6, 'x'] }, 'h(*,v(*,*))'), [0.6, 0.5]);
  assert.deepEqual(Tiles.sizesFor('junk', 'h(*,*)'), []);
  assert.deepEqual(Tiles.sizesFor({ 'h(*,*)': 'junk' }, 'h(*,*)'), []);
});

test('the arrows move to the tile on that side, the nearest and most in line', () => {
  const rects = Tiles.layout(Tiles.parse(`h(v(${A},${B}),v(${C},${D}))`)).tiles;
  assert.equal(Tiles.neighbour(rects, A, 'right'), C);
  assert.equal(Tiles.neighbour(rects, A, 'down'), B);
  assert.equal(Tiles.neighbour(rects, D, 'left'), B);
  assert.equal(Tiles.neighbour(rects, D, 'up'), C);
  assert.equal(Tiles.neighbour(rects, A, 'left'), null);
  const main = Tiles.layout(Tiles.parse(`h(${A},v(${B},${C}))`)).tiles;
  assert.equal(Tiles.neighbour(main, C, 'left'), A);
  assert.equal(Tiles.neighbour(main, A, 'right'), B, 'level: the upper one first');
});

test('a drop on a tile names an edge near it, or the middle', () => {
  assert.equal(Tiles.dropSide({ x: 0.1, y: 0.5 }), 'left');
  assert.equal(Tiles.dropSide({ x: 0.95, y: 0.5 }), 'right');
  assert.equal(Tiles.dropSide({ x: 0.5, y: 0.05 }), 'top');
  assert.equal(Tiles.dropSide({ x: 0.5, y: 0.8 }), 'bottom');
  assert.equal(Tiles.dropSide({ x: 0.5, y: 0.5 }), 'middle');
});

test('a fifth tile takes the place of the one longest without focus, never the focused one', () => {
  const tree = Tiles.parse(`h(v(${A},${B}),v(${C},${D}))`);
  assert.equal(Tiles.stalest(tree, { [A]: 5, [B]: 1, [C]: 9, [D]: 3 }, A), B);
  assert.equal(Tiles.stalest(tree, { [A]: 5, [C]: 9, [D]: 3 }, A), B, 'one never focused goes first');
  assert.equal(Tiles.stalest(tree, { [A]: 0, [B]: 1, [C]: 9, [D]: 3 }, A), B);
});


test('a tile gets the page\'s list only when the page, the tile and the list are one account\'s', () => {
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: 'alice', lists: ['alice', 'alice'] }), true);
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: 'alice', lists: [undefined, null] }), true, 'an answer naming nobody says nothing');
  // Alice's page still holds her list when the browser is signed in as Bob in another tab: a tile loaded since is Bob's.
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: 'bob', lists: ['alice'] }), false);
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: null, lists: ['alice'] }), false, 'a tile signed in as nobody');
  assert.equal(Tiles.sameAccount({ page: null, tile: 'bob' }), false);
  // The page's own answers already name Bob: nothing of them goes anywhere until it loads again as Bob.
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: 'alice', lists: ['bob'] }), false);
  assert.equal(Tiles.sameAccount({ page: 'alice', tile: 'alice', lists: ['alice', 'bob'] }), false);
  assert.equal(Tiles.sameAccount({ page: null, tile: null, lists: ['local'] }), true, 'a console nobody signs in to');
});

test('the browser remembers each group of tiles, a session in one at most, and forgets one closed down to a tile', () => {
  let groups = Tiles.rememberGroup([], Tiles.parse(`h(${A},${B}:tui)`));
  assert.deepEqual(groups, [`h(${A},${B}:tui)`]);
  groups = Tiles.rememberGroup(Tiles.readGroups(groups), Tiles.parse(`v(${C},${D})`));
  assert.deepEqual(groups, [`v(${C},${D})`, `h(${A},${B}:tui)`]);
  assert.equal(Tiles.serialize(Tiles.groupOf(Tiles.readGroups(groups), B)), `h(${A},${B}:tui)`);
  assert.equal(Tiles.groupOf(Tiles.readGroups(groups), E), null);
  // A grows into a new layout with E: its old group goes, so A is in one group only.
  groups = Tiles.rememberGroup(Tiles.readGroups(groups), Tiles.parse(`h(${A},${E})`));
  assert.deepEqual(groups, [`h(${A},${E})`, `v(${C},${D})`]);
  assert.equal(Tiles.groupOf(Tiles.readGroups(groups), B), null);
  assert.deepEqual(Tiles.forgetGroup(Tiles.readGroups(groups), D), [`h(${A},${E})`]);
  // Read strictly, as the address is: whatever else storage holds is dropped.
  assert.deepEqual(Tiles.readGroups([`h(${A},${B})`, 'h(<img>,x)', A, 42, null]).map(Tiles.serialize), [`h(${A},${B})`]);
  assert.deepEqual(Tiles.readGroups('junk'), []);
});

// Rows (the rail's one-line layout) once drew its entries with none of a card's drag: a row dragged onto the pane did
// nothing. Both layouts take their drag and ⌘-click from the one helper (public/session.js).
test('a rail row opens in a tile as a card does: both are tileable', () => {
  const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
  for (const fn of ['railCard', 'railRow']) {
    const body = source.slice(source.indexOf(`function ${fn}(`), source.indexOf('\n  }\n', source.indexOf(`function ${fn}(`)));
    assert.match(body, /\.\.\.tileable\(s, href\)/, `${fn} takes the tile's drag and click`);
  }
  const helper = source.slice(source.indexOf('function tileable('), source.indexOf('\n  }\n', source.indexOf('function tileable(')));
  assert.match(helper, /draggable: canTile\(\)/);
  assert.match(helper, /ondragstart: \(e\) => dragCard\(e, s\)/);
  assert.match(helper, /openBeside\(s\.id\)/);
});
