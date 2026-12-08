// The Prompts page (public/prompts.js) is registered everywhere a settings page is: served, listed in the side list and
// searchable. Its behaviour against the real API is checked in a browser (the PR's proof); the API's own tests are
// promptOverrides.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import index from './public/settingsIndex.cjs';

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

test('the Prompts page is served with the other settings scripts and registers its address', () => {
  assert.match(read('./server.mjs'), /SETTINGS_SCRIPTS = \[[^\]]*'prompts\.js'/);
  assert.match(read('./server.mjs'), /'prompts\.js': 'text\/javascript/);
  assert.match(read('./server.mjs'), /\(\?:events\|secrets\|people\|console-settings\|analytics\|prompts\)/);
  assert.match(read('./public/prompts.js'), /settingsPage\('\/prompts'/);
});

test('the settings search finds the prompts for everyone, not only admins', () => {
  assert.equal(index.PAGES['/prompts'].admin, undefined);
  const found = index.search('system prompt', { allowed: (page) => !index.PAGES[page].admin });
  assert.ok(found.some((e) => e.page === '/prompts'));
  assert.ok(index.search('review prompt').some((e) => e.href === '/prompts#prompts-review'));
});
