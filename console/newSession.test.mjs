// What New session offers and picks first (public/newSession.cjs), and that it offers what the console accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { CODEX_PERMISSION_MODES, MODELS, PERMISSION_MODES } from './sessions.mjs';

const require = createRequire(import.meta.url);
const N = require('./public/newSession.cjs');
const agents = require('../shared/agents.cjs');

test('the models and permission modes offered are the ones the console accepts, in its order, each with its words', () => {
  assert.deepEqual(N.claudeModels().map((m) => m.value), MODELS);
  assert.deepEqual(N.modesOf('claude').map((m) => m.value), PERMISSION_MODES);
  assert.deepEqual(N.modesOf('codex').map((m) => m.value), CODEX_PERMISSION_MODES);
  for (const id of agents.AGENT_IDS) {
    const modes = N.modesOf(id);
    assert.ok(modes.length && modes.every((m) => m.value && m.words), id);
    if (!['claude', 'codex'].includes(id)) assert.deepEqual(modes.map((m) => m.value), agents.agent(id).permissionModes, id);
  }
});

test('an agent with words of its own for a mode says those', () => {
  for (const id of agents.AGENT_IDS) {
    for (const [mode, words] of Object.entries(agents.agent(id).modeWords ?? {})) {
      assert.equal(N.modesOf(id).find((m) => m.value === mode)?.words, words, `${id} ${mode}`);
    }
  }
});

test('only the agents set up to run are offered, and Codex comes first for someone with only its sign-in', () => {
  assert.deepEqual(N.offeredAgents({ agents: { claude: true, codex: false, grok: true } }), ['claude', 'grok']);
  assert.deepEqual(N.offeredAgents({}), ['claude', 'codex'], 'a console from before it said which');
  assert.deepEqual(N.offeredAgents({ agents: {} }), [agents.AGENT_IDS[0]], 'never an empty list');
  assert.deepEqual(N.offeredAgents(null), ['claude', 'codex'], 'before the answer');
  const both = { claude: true, codex: true };
  assert.equal(N.defaultAgent({ agents: both, claudeToken: { set: true }, codexAuth: { set: true } }), 'claude');
  assert.equal(N.defaultAgent({ agents: both, claudeToken: { set: false }, codexAuth: { set: true } }), 'codex');
  assert.equal(N.defaultAgent({ agents: { claude: false, codex: false, grok: true }, codexAuth: { set: true } }), 'grok', 'never one that is not offered');
});

test('it opens on the person\'s default project, unless that one cannot start sessions and another can', () => {
  const view = { projects: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], defaultProject: 'b' };
  assert.equal(N.openingProject(view), 'b');
  assert.equal(N.openingProject(view, { b: {} }), 'a');
  assert.equal(N.openingProject(view, { a: {}, b: {} }), 'c');
  assert.equal(N.openingProject(view, { a: {}, b: {}, c: {} }), 'b', 'all blocked: the default, whose fix shows');
  assert.equal(N.openingProject({ ...view, defaultProject: 'gone' }), 'a');
  assert.equal(N.openingProject({ projects: [] }), '');
  assert.equal(N.openingProject(null), '');
});

test('the default model says what a person\'s next session starts on, as far as the console can tell', () => {
  assert.equal(N.defaultModel('claude', { claude: { read: true, model: 'opus' } }).label, 'opus (your last pick)');
  assert.equal(N.defaultModel('claude', { claude: { read: true } }).label, 'plan default (Opus or Sonnet)');
  assert.equal(N.defaultModel('claude', { claude: { read: false, model: 'opus' } }).label, 'default', 'a copy that did not read names nothing');
  assert.equal(N.defaultModel('codex', { codex: { read: true } }).label, 'default');
  assert.equal(N.defaultModel('grok').label, 'default');
});

test('a start is refused at the cap on paused sessions, and waits in line at the cap on running ones', () => {
  const paused = { limit: 2, count: 2, sessions: [{ id: 'a' }, { id: 'b' }] };
  assert.equal(N.pausedCap({ paused }), paused);
  assert.equal(N.pausedCap({ paused: { ...paused, count: 1 } }), null);
  assert.equal(N.pausedCap({ paused: { ...paused, limit: null } }), null);
  assert.equal(N.pausedCap({ paused: { ...paused, sessions: [] } }), null);
  assert.equal(N.pausedCap(null), null);
  assert.equal(N.linesUp({ limit: 3, running: 3 }), true);
  assert.equal(N.linesUp({ limit: 3, running: 2 }), false);
  assert.equal(N.linesUp({ limit: null, running: 9 }), false);
  assert.equal(N.linesUp(null), false);
});
