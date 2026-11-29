import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { lockdownAgent, runsOnOwnSignIn } from './lockdownAgents.mjs';

describe('which agents a lockdown can hold', () => {
  it('claude always; codex and antigravity only on the team credential; grok and opencode never', () => {
    assert.equal(lockdownAgent({ agent: 'claude' }).ok, true);
    assert.equal(lockdownAgent({ agent: 'claude', ownSignIn: true }).ok, true, 'its own token is swapped for the console\'s proxy once locked');
    assert.equal(lockdownAgent({ agent: 'codex' }).ok, true);
    assert.match(lockdownAgent({ agent: 'codex', ownSignIn: true }).why, /own Codex sign-in.*directly/);
    assert.equal(lockdownAgent({ agent: 'antigravity' }).ok, true);
    assert.match(lockdownAgent({ agent: 'antigravity', ownSignIn: true }).why, /own Google login/);
    for (const agent of ['grok', 'opencode']) {
      const refused = lockdownAgent({ agent });
      assert.equal(refused.ok, false, agent);
      assert.match(refused.why, /directly on your own sign-in/);
    }
  });

  it('reads whether a session is on its owner\'s own sign-in, from what it was handed else what the owner has saved', () => {
    const view = { codexAuth: { set: true }, agentAuth: { antigravity: { set: false } } };
    assert.equal(runsOnOwnSignIn({ owner: 'joel', options: { agent: 'codex' } }, view), true);
    assert.equal(runsOnOwnSignIn({ owner: 'joel', options: { agent: 'codex' }, credentialsGiven: { codex: false } }, view), false, 'what it was handed wins');
    assert.equal(runsOnOwnSignIn({ owner: 'joel', options: { agent: 'antigravity' } }, view), false);
    assert.equal(runsOnOwnSignIn({ owner: 'joel', options: { agent: 'antigravity' }, credentialsGiven: { agent: true } }, view), true);
    assert.equal(runsOnOwnSignIn({ options: { agent: 'codex' } }, view), false, 'a shared session has none');
  });
});
