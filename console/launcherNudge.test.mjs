// New session pressed on its own screen (public/launcher.js, nudge): it always answers. With the form's body hidden it
// shows the card in the way, the paused sessions' or a blocked repo's, and pulses it, as it does the setup card.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, all, byId } from './launcherHarness.mjs';

const ONE = [{ name: 'main', repo: 'example-org/example-repo' }];
const TWO = [...ONE, { name: 'tools', repo: 'example-org/example-tools' }];
const PAUSED = { count: 1, limit: 1, sessions: [{ id: 'aaaa0001', title: 'Fix the login test', status: 'stopped' }] };
const blocker = (p) => ({ repo: p.repo, reason: `${p.repo} needs a Mongo database.` });

async function open({ projects = ONE, paused = null, blocked = [] } = {}) {
  const { W } = load({}, { projects });
  const toasts = [];
  W.shell = { toast: (text) => toasts.push(text) };
  W.blockerCard = (b) => W.h('section', { class: 'blocker-card' }, b.reason);
  const launcher = W.createLauncher();
  // The list of projects is read once the form is made.
  await new Promise((r) => setTimeout(r, 0));
  const refresh = () => launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused,
    projectBlockers: Object.fromEntries(blocked.map((p) => [p.name, blocker(p)])) });
  refresh();
  const card = () => all(launcher.el).find((e) => e.className.split(' ').includes('blocker-card'));
  return { launcher, card, toasts, refresh, picker: byId(launcher.el, 'l-project'), prompt: byId(launcher.el, 'l-prompt') };
}

for (const [name, projects] of [['one project', ONE], ['several projects', TWO]]) {
  test(`at the limit on paused sessions with ${name}, it shows the paused sessions card and pulses it`, async () => {
    const page = await open({ projects, paused: PAUSED });
    page.launcher.nudge();
    assert.equal(page.card().scrolledTo, 1);
    assert.ok(page.card().classList.contains('is-nudged'));
    assert.deepEqual(page.toasts, ['At the limit on paused sessions: remove some to start a new one.']);
    assert.equal(page.picker.focused, 0, 'no other repo lifts the limit');
  });
}

test('on a blocked repo, it shows the fix card and pulses it, and focuses the picker only when there is another to pick', async () => {
  for (const [projects, focused] of [[ONE, 0], [TWO, 1]]) {
    const page = await open({ projects, blocked: projects });
    page.launcher.nudge();
    assert.equal(page.card().scrolledTo, 1);
    assert.ok(page.card().classList.contains('is-nudged'));
    assert.deepEqual(page.toasts, ['This repo needs setup before a session can start on it.']);
    assert.equal(page.picker.focused, focused);
  }
});

test('a refresh leaves the pulsing fix card in place, and the pulse is off once it played', async () => {
  const page = await open({ blocked: ONE });
  page.launcher.nudge();
  const card = page.card();
  page.refresh();
  assert.equal(page.card(), card);
  assert.ok(card.classList.contains('is-nudged'));
  for (const fn of card.listeners.animationend) fn();
  assert.ok(!card.classList.contains('is-nudged'));
});

test('with nothing in the way, it focuses the prompt', async () => {
  const page = await open();
  page.launcher.nudge();
  assert.equal(page.prompt.focused, 1);
  assert.deepEqual(page.toasts, []);
});
