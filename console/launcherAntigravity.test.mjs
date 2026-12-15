// New session's Model for Antigravity CLI (public/launcher.js), run as the page loads it on a tiny DOM: a menu of its
// models, not a typed box, and what Start sends for the default and for an explicit pick.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, all, byId } from './launcherHarness.mjs';

async function pickAntigravity(catalog) {
  const { W, posted } = load(catalog);
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true, antigravity: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const radio = byId(launcher.el, 'l-agent-antigravity');
  radio.checked = true;
  for (const fn of radio.listeners.change ?? []) fn({ target: radio });
  return { launcher, posted };
}

const LIVE = { source: 'team', note: null, models: [{ slug: 'gemini-9-pro', name: 'Gemini 9 Pro', description: '' }, { slug: 'gemini-3-flash', name: 'Gemini 3 Flash', description: '' }] };
const settle = () => new Promise((r) => setTimeout(r, 0));

test('with the team key\'s live list, Antigravity CLI gets a Model menu with the default first', async () => {
  const { launcher } = await pickAntigravity(LIVE);
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, false);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, true);
  assert.deepEqual(byId(launcher.el, 'l-model').options.map((o) => o.value), ['', 'gemini-9-pro', 'gemini-3-flash']);
});

test('with no live list, the model is typed, since a built-in list goes stale', async () => {
  const { launcher } = await pickAntigravity({ source: 'built-in', models: [] });
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, true);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
});

test('Start sends the default as no model and an explicit pick as its name', async () => {
  const { launcher, posted } = await pickAntigravity(LIVE);
  await settle();
  const form = all(launcher.el).find((e) => e.tag === 'form');
  const prompt = byId(launcher.el, 'l-prompt');
  const model = byId(launcher.el, 'l-model');
  prompt.value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[0].agent, posted[0].model], ['antigravity', '']);
  prompt.value = 'again';
  model.value = 'gemini-9-pro';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[1].agent, posted[1].model], ['antigravity', 'gemini-9-pro']);
});

test('a model typed with no live list is what Start sends', async () => {
  const { launcher, posted } = await pickAntigravity({ source: 'built-in', models: [] });
  await settle();
  const form = all(launcher.el).find((e) => e.tag === 'form');
  byId(launcher.el, 'l-model-text').value = 'gemini-9-pro';
  byId(launcher.el, 'l-prompt').value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual([posted[0].agent, posted[0].model], ['antigravity', 'gemini-9-pro']);
});

test('a name typed before the live list came, and not on it, stays typed', async () => {
  const { W, posted } = load(LIVE);
  const launcher = W.createLauncher();
  launcher.update({ agents: { claude: true, antigravity: true }, claudeToken: { set: true }, running: 0, limit: 5 });
  const radio = byId(launcher.el, 'l-agent-antigravity');
  radio.checked = true;
  for (const fn of radio.listeners.change ?? []) fn({ target: radio });
  byId(launcher.el, 'l-model-text').value = 'gemini-10-ultra'; // typed while the list is still on its way
  await settle();
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
  const form = all(launcher.el).find((e) => e.tag === 'form');
  byId(launcher.el, 'l-prompt').value = 'do it';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.equal(posted[0].model, 'gemini-10-ultra');
});

test('a live list the console could only keep from before (it has a note) still lets a model be typed', async () => {
  const { launcher } = await pickAntigravity({ ...LIVE, note: 'the list read earlier, since then Google answered 503' });
  await settle();
  assert.equal(byId(launcher.el, 'l-model').hidden, true);
  assert.equal(byId(launcher.el, 'l-model-text').hidden, false);
});
