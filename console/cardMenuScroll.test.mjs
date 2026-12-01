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
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

test('a scroll the page made by putting the rail list back is not someone scrolling', () => {
  const W = common();
  assert.equal(W.isRestoredScroll({ target: { dataset: { restored: 'true' } } }), true);
  assert.equal(W.isRestoredScroll({ target: { dataset: {} } }), false, 'a person\'s scroll');
  assert.equal(W.isRestoredScroll({ target: {} }), false, 'document has no dataset');
  assert.equal(W.isRestoredScroll({ target: null }), false);
});

test('the menu\'s scroll handler leaves a restored scroll alone, and the hover card still clears the flag', () => {
  const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
  const handler = source.match(/document\.addEventListener\('scroll', \(e\) => \{\n(?:(?!\}, true\);)[\s\S])*?cardMenu\.el\.hidden[\s\S]*?\}, true\);/);
  assert.ok(handler, 'the menu has a scroll handler');
  assert.match(handler[0], /W\.isRestoredScroll\(e\)/);
  // The menu's handler is registered before the hover card's, which clears the flag: the menu must read it first.
  assert.ok(source.indexOf(handler[0]) < source.indexOf("if (e.target.dataset?.restored)"), 'menu reads the flag before the hover card clears it');
});
