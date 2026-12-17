// New session at the cap on paused sessions (public/launcher.js, pausedCapCard): the card takes the form's place, each
// paused session with Remove, and Remove all, which asks first and stops at the first refusal.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, all } from './launcherHarness.mjs';

const settle = () => new Promise((r) => setTimeout(r, 0));
const PAUSED = [
  { id: 'aaaa0001', title: 'Fix the login test', status: 'stopped', stoppedAt: '2026-12-17T10:00:00.000Z', stopReason: 'idle for 1 hour' },
  { id: 'aaaa0002', title: 'Billing copy', status: 'stopped', stoppedAt: '2026-12-16T10:00:00.000Z', stopReason: 'ran for 8 hours' },
  { id: 'aaaa0003', title: 'Try the importer', status: 'failed', stoppedAt: '2026-12-15T10:00:00.000Z', stopReason: 'did not start in time' },
];

function open({ paused, refuseRemove = null, confirm = () => true } = {}) {
  const { W } = load({}, { confirm });
  const removed = [];
  const bodies = [];
  W.postJson = async (path, body) => {
    bodies.push(body);
    const id = /^\/api\/my\/sessions\/(\w+)\/remove$/.exec(path)?.[1];
    if (!id) return { id: 'bbbb0001' };
    if (id === refuseRemove) throw new Error('it is being made shared');
    removed.push(id);
    return {};
  };
  let refreshed = 0;
  const launcher = W.createLauncher({ refresh: () => { refreshed += 1; } });
  launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused });
  const card = () => all(launcher.el).find((e) => e.className === 'blocker-card');
  const body = () => all(launcher.el).find((e) => e.className === 'launch-body');
  const button = (text) => all(launcher.el).find((e) => e.tag === 'button' && e.textContent === text);
  const press = async (b) => { for (const fn of b.listeners.click) await fn({ preventDefault() {} }); await settle(); };
  const note = () => all(launcher.el).find((e) => e.className === 'form-note' && e.attrs.role === 'status' && !all(card() ?? { children: [] }).includes(e));
  return { launcher, card, body, button, press, note, removed, bodies, refreshed: () => refreshed, text: () => card()?.textContent ?? '' };
}

test('under the cap New session is the form, with no card', () => {
  const page = open({ paused: { count: 5, limit: 20, sessions: [] } });
  assert.equal(page.body().hidden, false);
  assert.equal(page.card(), undefined);
});

test('at the cap the card takes the form\'s place, listing each paused session newest first with why', () => {
  const page = open({ paused: { count: 3, limit: 3, sessions: PAUSED } });
  assert.equal(page.body().hidden, true);
  assert.match(page.text(), /^3 paused sessionsAt the limit/);
  assert.match(page.text(), /This console keeps 3 per person: remove some to start a new one\./);
  const links = all(page.card()).filter((e) => e.tag === 'a' && /^\/s\//.test(e.attrs.href));
  assert.deepEqual(links.map((a) => [a.attrs.href, a.textContent]), [['/s/aaaa0001', 'Fix the login test'], ['/s/aaaa0002', 'Billing copy'], ['/s/aaaa0003', 'Try the importer']]);
  assert.match(page.text(), /Paused · idle for 1 hour/);
  assert.match(page.text(), /Failed · did not start in time/);
  assert.equal(all(page.card()).filter((e) => e.tag === 'button' && e.textContent === 'Remove').length, 3);
  assert.ok(page.button('Remove all 3'));
});

test('Remove takes that session off and reads the list again', async () => {
  const page = open({ paused: { count: 3, limit: 3, sessions: PAUSED } });
  const second = all(page.card()).filter((e) => e.tag === 'button' && e.textContent === 'Remove')[1];
  await page.press(second);
  assert.deepEqual(page.removed, ['aaaa0002']);
  assert.deepEqual(JSON.parse(JSON.stringify(page.bodies)), [{ onlyPaused: true }], 'only while it is still paused: one resumed in another tab is left running');
  assert.equal(page.refreshed(), 1);
});

test('Remove all asks first, and a no removes nothing', async () => {
  const page = open({ paused: { count: 3, limit: 3, sessions: PAUSED }, confirm: () => false });
  await page.press(page.button('Remove all 3'));
  assert.deepEqual(page.removed, []);
  assert.equal(page.refreshed(), 0);
});

test('Remove all removes each in turn, and stops at the first refusal, saying which, even once the card has gone', async () => {
  const page = open({ paused: { count: 3, limit: 3, sessions: PAUSED }, refuseRemove: 'aaaa0002' });
  await page.press(page.button('Remove all 3'));
  assert.deepEqual(page.removed, ['aaaa0001']);
  assert.match(page.note().textContent, /^1 removed\. Could not remove “Billing copy”: it is being made shared$/);
  assert.equal(page.refreshed(), 1);
  // The list read again is under the cap: the card goes, the line saying what went stays.
  page.launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused: { count: 2, limit: 3, sessions: [] } });
  assert.equal(page.card(), undefined);
  assert.match(page.note().textContent, /Could not remove “Billing copy”/);
});

test('the card is drawn again only when the list changes, so a removal under way keeps its line', () => {
  const page = open({ paused: { count: 3, limit: 3, sessions: PAUSED } });
  const first = page.card();
  page.launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused: { count: 3, limit: 3, sessions: PAUSED } });
  assert.equal(page.card(), first);
  page.launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused: { count: 2, limit: 3, sessions: [] } });
  assert.equal(page.card(), undefined);
  assert.equal(page.body().hidden, false);
});

test('a start the console refuses reads the list again, so the card shows if it was the cap', async () => {
  const { W } = load({}, { refuse: 'you have 20 paused sessions, and this console keeps 20: remove some on New session first' });
  let refreshed = 0;
  const launcher = W.createLauncher({ refresh: () => { refreshed += 1; } });
  launcher.update({ agents: { claude: true }, claudeToken: { set: true }, running: 0, limit: 5, paused: { count: 19, limit: 20, sessions: [] } });
  const prompt = all(launcher.el).find((e) => e.attrs.id === 'l-prompt');
  prompt.value = 'Do it';
  await all(launcher.el).find((e) => e.tag === 'form').listeners.submit[0]({ preventDefault() {} });
  await settle();
  assert.equal(refreshed, 1);
});
