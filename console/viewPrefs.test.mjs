import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createViewPrefs } from './viewPrefs.mjs';

test('pins are each person\'s own, and only sessions they can still see come back', () => {
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  const prefs = createViewPrefs(store);
  prefs.setPinned('joel', '0a1b2c3d', true);
  prefs.setPinned('joel', '7c21e0d4', true);
  prefs.setPinned('joel', '0a1b2c3d', false);

  assert.deepEqual(prefs.view('joel').pinned, ['7c21e0d4']);
  assert.deepEqual(prefs.view('mia').pinned, []);
  assert.deepEqual(prefs.view('joel', new Set(['0a1b2c3d'])).pinned, [], 'a removed session is left out');

  assert.throws(() => prefs.setPinned('joel', '../x', true), /session id/);
  assert.ok(store.saves >= 3);
});

test('the list stays bounded', () => {
  const prefs = createViewPrefs({ state: {}, save() {} });
  for (let i = 0; i < 230; i += 1) {
    const id = i.toString(16).padStart(8, '0');
    prefs.setPinned('joel', id, true);
  }
  const view = prefs.view('joel');
  assert.equal(view.pinned.length, 200);
  assert.equal(view.pinned.at(-1), (229).toString(16).padStart(8, '0'), 'the newest pin is kept');
});

test('the old fold choices are dropped from the stored state, and the pins stay', () => {
  const store = { state: { viewPrefs: { joel: { pinned: ['0a1b2c3d'], folded: { '0a1b2c3d': true }, startFolded: true } } }, saves: 0, save() { this.saves += 1; } };
  const prefs = createViewPrefs(store);
  assert.deepEqual(store.state.viewPrefs.joel, { pinned: ['0a1b2c3d'] });
  assert.deepEqual(prefs.view('joel').pinned, ['0a1b2c3d']);
  assert.equal(store.saves, 1);
  createViewPrefs(store);
  assert.equal(store.saves, 1, 'nothing left to drop the second time');
});

test('the tab a session opens on is Chat until the person picks TUI, for a desktop and a phone apart', () => {
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  const prefs = createViewPrefs(store);
  assert.deepEqual(prefs.sessionView('joel'), { desktop: 'chat', phone: 'chat' });
  assert.deepEqual(prefs.setSessionView('joel', { phone: 'tui' }), { desktop: 'chat', phone: 'tui' });
  assert.deepEqual(prefs.setSessionView('joel', { desktop: 'tui' }), { desktop: 'tui', phone: 'tui' }, 'one choice leaves the other');
  assert.deepEqual(prefs.view('joel').sessionView, { desktop: 'tui', phone: 'tui' });
  assert.deepEqual(prefs.sessionView('mia'), { desktop: 'chat', phone: 'chat' }, 'nobody else\'s');
  assert.deepEqual(prefs.setSessionView('joel', { desktop: 'chat', phone: 'chat' }), { desktop: 'chat', phone: 'chat' });
  assert.equal(store.state.viewPrefs.joel.sessionView, undefined, 'the default is kept as nothing');
  assert.throws(() => prefs.setSessionView('joel', { phone: 'review' }), /chat or tui/);
  assert.throws(() => prefs.setSessionView('joel', { tablet: 'tui' }), /chat or tui/);
  assert.throws(() => prefs.setSessionView('joel', {}), /chat or tui/);
  assert.equal(store.saves, 3);
});

test('Let my sessions arrange my page is on until the person turns it off, each person\'s own', () => {
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  const prefs = createViewPrefs(store);
  assert.equal(prefs.arrangePage('joel'), true);
  assert.equal(prefs.view('joel').arrangePage, true);
  assert.equal(prefs.setArrangePage('joel', false), false);
  assert.equal(prefs.view('joel').arrangePage, false);
  assert.equal(prefs.arrangePage('mia'), true, 'nobody else\'s');
  assert.equal(prefs.setArrangePage('joel', true), true);
  assert.equal(store.state.viewPrefs.joel.arrangePage, undefined, 'the default is kept as nothing');
  assert.throws(() => prefs.setArrangePage('joel', 'off'), /true or false/);
  assert.equal(store.saves, 2);
});

test('Todos are off until the person turns them on, and each person\'s own', () => {
  const store = { state: {}, save() {} };
  const prefs = createViewPrefs(store);
  assert.equal(prefs.todosOn('mia'), false);
  assert.equal(prefs.view('mia').todos, false);
  assert.equal(prefs.setTodos('mia', true), true);
  assert.equal(prefs.todosOn('mia'), true);
  assert.equal(prefs.todosOn('sam'), false, 'nobody else\'s');
  assert.equal(prefs.setTodos('mia', false), false);
  assert.equal('todos' in store.state.viewPrefs.mia, false, 'off is kept as nothing');
  assert.throws(() => prefs.setTodos('mia', 'yes'), /true or false/);
});

test('a person\'s Todos switch is read whatever case their handle is given in', () => {
  const prefs = createViewPrefs({ state: {}, save() {} });
  prefs.setTodos('MiaB', true);
  assert.equal(prefs.todosOn('miab'), true, 'People may spell it otherwise than the sign-in');
  assert.equal(prefs.todosOn('MIAB'), true);
  assert.equal(prefs.todosOn('sam'), false);
  assert.equal(prefs.todosOn(''), false);
  assert.equal(prefs.todosOn(null), false);
});
