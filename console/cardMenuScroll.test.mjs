// A card's ⋯ menu stays open through the rail's refresh (session.js, cardMenu). Each refresh draws the rail's list again and
// puts its scroll place back, which fires a scroll event nobody caused: the menu must not close on it, or a session that
// is booting (its steps change every few seconds) loses the menu from under the pointer. Read from common.js the way a
// page loads it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

const restored = { target: { dataset: { restored: 'true' } } };
const people = { target: { dataset: {} } };

test('a scroll the page made by putting the rail list back is not someone scrolling', () => {
  const W = common();
  assert.equal(W.isRestoredScroll(restored), true);
  assert.equal(W.isRestoredScroll(people), false);
  assert.equal(W.isRestoredScroll({ target: {} }), false, 'document has no dataset');
  assert.equal(W.isRestoredScroll({ target: null }), false);
});

test('a refresh putting the rail back keeps the open menu, and someone scrolling the rail or the page closes it', () => {
  const W = common();
  const moves = () => true;
  assert.equal(W.scrollClosesMenu(restored, { menuOpen: true, movesCard: moves }), false, 'restored: the menu stays');
  assert.equal(W.scrollClosesMenu(people, { menuOpen: true, movesCard: moves }), true, 'someone scrolled the rail or the page');
  assert.equal(W.scrollClosesMenu(people, { menuOpen: true, movesCard: () => false }), false, 'moves no card, such as the App log');
  assert.equal(W.scrollClosesMenu(people, { menuOpen: false, movesCard: moves }), false, 'no menu open');
});

test('the page scrolls through that decision, and puts the open menu by its button after the rail list is back', () => {
  const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
  assert.match(source, /if \(W\.scrollClosesMenu\(e, \{[^\n]*\}\)\) closeCardMenu\(\);/);
  const render = source.slice(source.indexOf('  function render() {'));
  assert.ok(render.indexOf('railList.scrollTop = slots.railListTop') < render.indexOf('syncCardMenu();'), 'placed against the restored list, not the one at the top');
});
