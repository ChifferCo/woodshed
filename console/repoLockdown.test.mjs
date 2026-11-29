import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createRepoLockdown } from './repoLockdown.mjs';

const make = (offered = () => ['sealed']) => {
  const store = { state: {}, saves: 0, save() { this.saves += 1; } };
  return { store, rl: createRepoLockdown({ store, offered }) };
};

describe('a repo\'s minimum lockdown', () => {
  it('is open until an admin sets it, and keeps what they set', () => {
    const { store, rl } = make();
    assert.equal(rl.minimumOf('api'), 'open');
    assert.equal(rl.set({ project: 'api', minimum: 'sealed', by: 'ana' }), 1);
    assert.equal(rl.minimumOf('api'), 'sealed');
    assert.deepEqual(store.state.repoLockdown, { api: 'sealed' });
    assert.equal(rl.set({ project: 'api', minimum: 'sealed', by: 'ana' }), 0, 'nothing changed');
    assert.equal(rl.minimumOf('web'), 'open', 'another repo is untouched');
  });

  it('refuses a level this console cannot apply, and one that is no level', () => {
    const { rl } = make();
    assert.throws(() => rl.set({ project: 'api', minimum: 'limited', by: 'ana' }), /cannot lock a session down to limited/);
    assert.throws(() => rl.set({ project: 'api', minimum: 'tight', by: 'ana' }), /must be one of/);
    assert.throws(() => rl.set({ project: '', minimum: 'open', by: 'ana' }), /name the repo/);
    assert.equal(rl.minimumOf('api'), 'open');
  });

  it('goes back to open, and forgets a removed repo', () => {
    const { store, rl } = make();
    rl.set({ project: 'api', minimum: 'sealed', by: 'ana' });
    rl.set({ project: 'api', minimum: 'open', by: 'ana' });
    assert.equal(rl.minimumOf('api'), 'open');
    rl.set({ project: 'api', minimum: 'sealed', by: 'ana' });
    rl.forget('api');
    assert.deepEqual(store.state.repoLockdown, {});
  });

  it('a value in the state that is no level reads as open', () => {
    const { store, rl } = make();
    store.state.repoLockdown = { api: 'whatever' };
    assert.equal(rl.minimumOf('api'), 'open');
  });
});

describe('a repo\'s domains for the limited level', () => {
  it('are kept per repo, checked, and shown with the registries', () => {
    const { store, rl } = make(() => ['limited', 'sealed']);
    assert.deepEqual(rl.domainsOf('api'), []);
    assert.equal(rl.setDomains({ project: 'api', domains: 'registry.corp.test\n*.pkgs.corp.test', by: 'ana' }), 1);
    assert.deepEqual(rl.domainsOf('api'), ['registry.corp.test', '*.pkgs.corp.test']);
    assert.equal(rl.setDomains({ project: 'api', domains: ['registry.corp.test', '*.pkgs.corp.test'], by: 'ana' }), 0);
    assert.throws(() => rl.setDomains({ project: 'api', domains: ['10.1.1.1'], by: 'ana' }), /not a host name/);
    assert.deepEqual(rl.domainsOf('web'), []);
    const view = rl.view('api');
    assert.deepEqual(view.levels, ['open', 'limited', 'sealed']);
    assert.ok(view.registries.includes('registry.npmjs.org'));
    rl.set({ project: 'api', minimum: 'limited', by: 'ana' });
    rl.forget('api');
    assert.deepEqual(store.state.repoLockdownDomains, {});
    assert.equal(rl.minimumOf('api'), 'open');
  });
});
