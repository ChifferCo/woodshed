// + Another agent's Permissions menu (public/session.js, newAgentDialog): each agent's modes in its own words, as New
// session has them, and none the session or the console refuses for an agent started beside the session's own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { startOptions } from '../session/agents.mjs';
import { sessionOptions } from './sessions.mjs';
import { load, all } from './launcherHarness.mjs';

const require = createRequire(import.meta.url);
const agents = require('../shared/agents.cjs');
const N = require('./public/newSession.cjs');
const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');

/** The dialog opened in a session whose own agent is `own`, on the choices launcher.js gives it. */
function openDialog(own) {
  const { W } = load();
  W.agentOf = () => own;
  W.getJson = () => new Promise(() => {});
  let dialog = null;
  const h = (...args) => {
    const el = W.h(...args);
    if (el.tag === 'dialog') { dialog = el; el.showModal = () => {}; }
    return el;
  };
  const from = source.indexOf('  function newAgentDialog(s) {');
  const code = source.slice(from, source.indexOf('\n  }\n', from) + 5);
  const document = { body: { append() {} } };
  new Function('W', 'h', 'window', 'document', `${code}\nreturn newAgentDialog;`)(W, h, { WoodshedAgents: agents }, document)({ id: 'aaaa1111' });
  const field = (label) => all(dialog).find((e) => e.className === 'field-label' && e.children[0].textContent === label).children[1];
  return { agent: field('Agent'), mode: field('Permissions') };
}

test('each agent\'s modes are its own, in New session\'s words, and accepted beside the session\'s own', () => {
  // OpenCode is offered only in an OpenCode session, which offers every other agent too.
  const { agent, mode } = openDialog('opencode');
  assert.deepEqual(agent.options.map((o) => o.value), [...agents.AGENT_IDS]);
  for (const id of agents.AGENT_IDS) {
    agent.value = id;
    for (const fn of agent.listeners.change) fn();
    assert.deepEqual(mode.options.map((o) => ({ value: o.value, words: o.attrs.title })), N.modesOf(id), id);
    for (const { value } of mode.options) {
      assert.equal(startOptions({ agent: id, permissionMode: value }).permissionMode, value, `${id} ${value}: the session`);
      assert.equal(sessionOptions({ agent: id, model: '', effort: '', permissionMode: value }).permissionMode, value, `${id} ${value}: the console`);
    }
  }
});
