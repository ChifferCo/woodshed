// New session keeps what is typed into its prompt and its PR or branch in the browser tab (public/launcher.js), under
// the login that typed it, so leaving the page and coming back finds it there; a started session takes it away.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, all, byId } from './launcherHarness.mjs';

const DRAFT_KEY = 'woodshed-new-session-draft';
const settle = () => new Promise((r) => setTimeout(r, 0));

// A page load of New session on a tab whose sessionStorage is `storage`.
function open(storage, options = {}) {
  const { W, posted } = load({}, { storage, ...options });
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const field = (id) => byId(launcher.el, id);
  const type = (id, text) => {
    field(id).value = text;
    for (const fn of field(id).listeners.input ?? []) fn({ target: field(id) });
  };
  const start = async () => {
    await all(launcher.el).find((e) => e.tag === 'form').listeners.submit[0]({ preventDefault() {} });
    await settle();
  };
  const error = () => all(launcher.el).find((e) => e.className === 'form-error');
  return { field, type, start, error, posted };
}

test('a prompt and branch typed are there again on the next load of New session', () => {
  const storage = new Map();
  const first = open(storage);
  first.type('l-prompt', 'Move the box up');
  first.type('l-on', 'PR #26340');
  const again = open(storage);
  assert.equal(again.field('l-prompt').value, 'Move the box up');
  assert.equal(again.field('l-on').value, 'PR #26340');
});

test('a prompt emptied is kept as none', () => {
  const storage = new Map();
  const first = open(storage);
  first.type('l-prompt', 'Move the box up');
  first.type('l-prompt', '');
  assert.equal(storage.has(DRAFT_KEY), false);
  assert.equal(open(storage).field('l-prompt').value, '');
});

test('a draft another login typed in the tab stays out', () => {
  const storage = new Map([[DRAFT_KEY, JSON.stringify({ login: 'someone-else', prompt: 'theirs', workOn: 'PR #1' })]]);
  const page = open(storage, { login: 'local' });
  assert.equal(page.field('l-prompt').value, '');
  assert.equal(page.field('l-on').value, '');
});

test('a started session takes the draft away, so the next New session opens empty', async () => {
  const storage = new Map();
  const page = open(storage);
  page.type('l-prompt', 'Move the box up');
  page.type('l-on', 'PR #26340');
  await page.start();
  assert.equal(page.posted[0].prompt, 'Move the box up');
  assert.equal(page.error().hidden, true);
  assert.equal(storage.has(DRAFT_KEY), false);
  const next = open(storage);
  assert.equal(next.field('l-prompt').value, '');
  assert.equal(next.field('l-on').value, '');
});

test('a start the console refuses keeps the draft', async () => {
  const storage = new Map();
  const page = open(storage, { refuse: 'save your Claude token on My settings first' });
  page.type('l-prompt', 'Move the box up');
  await page.start();
  assert.equal(page.error().hidden, false);
  assert.equal(page.error().textContent, 'save your Claude token on My settings first');
  assert.equal(open(storage).field('l-prompt').value, 'Move the box up');
});

test('a ?prompt= in the address wins over the draft', () => {
  const storage = new Map([[DRAFT_KEY, JSON.stringify({ login: 'local', prompt: 'kept', workOn: '' })]]);
  const page = open(storage, { search: '?prompt=asked' });
  assert.equal(page.field('l-prompt').value, 'asked');
});
