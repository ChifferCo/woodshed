// The Everyone page (public/sharedHome.js), run as the page loads it on a tiny DOM, over the real common.js: its tabs
// count what the rail lists (session.js, railBody), so an earlier review or QA run on a pull request, which the rail
// leaves out, is not in any tab's count here either, and the project its chip picked is the page's project.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function element(tag) {
  return {
    tag, attrs: {}, children: [], className: '', hidden: false,
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {},
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = []; this.append(...c); },
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
  };
}

function load(search) {
  const window = {
    WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'),
    location: { search, href: `http://localhost/all${search}`, pathname: '/all' }, history: { replaceState() {} },
  };
  class Node { static [Symbol.hasInstance](x) { return typeof x === 'object' && x !== null && 'tag' in x; } }
  const context = vm.createContext({
    window, console, Node, URL, URLSearchParams, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: element, createTextNode: (t) => t },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  vm.runInContext(fs.readFileSync(new URL('./public/sharedHome.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}

function tabCounts(home) {
  const seg = home.el.children.find((c) => c.className === 'seg');
  return Object.fromEntries(seg.children.map((b) => [b.children[0], Number(b.children[1].textContent)]));
}

test('the page\'s tabs leave out an earlier review or QA run on a pull request, as the rail does', () => {
  // Merged has no session here, so the page draws no card: the counts are what is checked.
  const W = load('?status=merged');
  const run = (id, number, trigger, createdAt) => ({ id, number, trigger, status: 'stopped', state: 'done', createdAt, owner: null, kind: 'pr', startedBy: 'mia' });
  const sessions = [
    run('qa-old', 7, 'qa', '2026-11-20T10:00:00Z'),
    run('qa-new', 7, 'qa', '2026-11-21T10:00:00Z'),
    run('review', 7, 'review', '2026-11-21T11:00:00Z'),
    run('qa-other', 8, 'qa', '2026-11-19T10:00:00Z'),
    { ...run('qa-tools', 7, 'qa', '2026-11-18T10:00:00Z'), project: 'tools' },
    { id: 'mine', owner: 'allen', startedBy: 'allen', status: 'stopped', createdAt: '2026-11-21T10:00:00Z' },
    { id: 'ask', kind: 'ask', owner: null, startedBy: 'slack:U1', openTo: 'allen', status: 'stopped', createdAt: '2026-11-21T10:00:00Z' },
  ];
  const data = { sessions, login: 'allen', running: 0, maxRunning: 5, queued: 0, idleHours: 1, lifetimeHours: 8, afterCloseDays: 3, label: 'woodshed' };
  const home = W.createSharedHome({ onChange() {} });
  home.update({ data, picked: [] });
  const listed = W.latestPullChecks(sessions.filter((s) => !W.isPrivate(s) && !(W.isQuestion(s) && W.inMine(s, 'allen'))));
  assert.deepEqual(listed.map((s) => s.id), ['qa-new', 'review', 'qa-other', 'qa-tools'], 'what the rail lists on Everyone');
  const counts = tabCounts(home);
  assert.equal(counts.All, listed.length, 'All counts what the rail lists: the replaced QA run, your private session and your question are left out');
  const byGroup = Object.fromEntries(W.GROUPS.map((g) => [g.title, listed.filter((s) => W.group(s) === g.key).length]));
  for (const [title, n] of Object.entries(counts)) if (title !== 'All') assert.equal(n, byGroup[title], `${title} counts as the rail's chip does`);

  home.update({ data, picked: ['sam'] });
  assert.equal(tabCounts(home).All, 0, 'the People pick still filters the page');
});

test('the page follows the rail\'s project dropdown', () => {
  const W = load('?status=merged');
  const run = (id, project) => ({ id, project, number: 1, trigger: 'label', status: 'stopped', state: 'done', createdAt: '2026-11-20T10:00:00Z', owner: null, kind: 'pr', startedBy: 'mia' });
  const data = { sessions: [run('a', 'main'), run('b', 'main'), run('c', 'tools')], login: 'allen', running: 0, maxRunning: 5, queued: 0, idleHours: 1, lifetimeHours: 8, afterCloseDays: 3, label: 'woodshed' };
  const home = W.createSharedHome({ onChange() {} });
  home.update({ data, picked: [] });
  assert.equal(tabCounts(home).All, 3, 'no chip picked: every project');
  home.update({ data, picked: [], project: 'tools' });
  assert.equal(tabCounts(home).All, 1, 'tools picked: its sessions alone, as the rail lists');
  home.update({ data, picked: [], project: 'docs' });
  const list = home.el.children[2];
  assert.equal(list.textContent, 'No sessions on docs here. All shows the other projects\'.', 'the rail\'s words when the project has none');
});

test('the page counts running sessions against the limit, or alone when there is none', () => {
  const W = load('?status=merged');
  const data = { sessions: [], login: 'allen', running: 7, maxRunning: 10, queued: 0, idleHours: 1, lifetimeHours: 8, afterCloseDays: 3, label: 'woodshed' };
  const home = W.createSharedHome({ onChange() {} });
  home.update({ data, picked: [] });
  assert.match(home.el.textContent, /running 7\/10/);
  assert.match(home.el.textContent, /At most 10 run at once and the rest wait in line\./);
  // null is how the server sends no limit (consoleSettings.mjs, NO_LIMIT).
  home.update({ data: { ...data, maxRunning: null }, picked: [] });
  assert.match(home.el.textContent, /running 7queued/);
  assert.match(home.el.textContent, /Any number run at once\. A session waiting/);
  assert.doesNotMatch(home.el.textContent, /null/);
});
