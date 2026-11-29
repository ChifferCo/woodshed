import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { REGISTRY_HOSTS, checkDomains, hostMatches, limitedAllows } from './lockdownHosts.mjs';

describe('the limited level\'s hosts', () => {
  it('keeps a list of names and *.domains, and refuses what is not one', () => {
    assert.deepEqual(checkDomains('Registry.Corp.test\n*.pkgs.corp.test, registry.corp.test'), ['registry.corp.test', '*.pkgs.corp.test']);
    for (const bad of ['10.0.0.1', 'host:8080', 'https://x.test', 'x.test/path', '*', '*.com', 'localhost', '*.*.test']) {
      assert.throws(() => checkDomains([bad]), /not a host name|whole top-level/, bad);
    }
    assert.throws(() => checkDomains(Array.from({ length: 101 }, (_, i) => `h${i}.test`)), /at most 100/);
    assert.deepEqual(checkDomains(null), []);
  });

  it('matches a *.domain on names under it, never the domain itself or a look-alike', () => {
    assert.equal(hostMatches('a.pkgs.corp.test', '*.pkgs.corp.test'), true);
    assert.equal(hostMatches('pkgs.corp.test', '*.pkgs.corp.test'), false);
    assert.equal(hostMatches('evilpkgs.corp.test', '*.pkgs.corp.test'), false);
    assert.equal(hostMatches('x.pkgs.corp.test.evil.test', '*.pkgs.corp.test'), false);
    assert.equal(hostMatches('Registry.Corp.test.', 'registry.corp.test'), true);
  });

  it('refuses a listed domain that covers one of GitHub\'s hosts', () => {
    for (const bad of ['github.com', '*.github.com', 'api.github.com', 'codeload.github.com', 'GitHub.com']) assert.throws(() => checkDomains([bad]), /GitHub/, bad);
    assert.deepEqual(checkDomains(['pkgs.corp.test', 'gist.github.com.evil.test']), ['pkgs.corp.test', 'gist.github.com.evil.test']);
  });

  it('allows the registries and listed domains on 443 alone', () => {
    assert.equal(limitedAllows({ host: 'registry.npmjs.org', port: 443 }), true);
    assert.equal(limitedAllows({ host: 'registry.npmjs.org', port: 80 }), false);
    assert.equal(limitedAllows({ host: 'example.com', port: 443 }), false);
    assert.equal(limitedAllows({ host: 'example.com', port: 443, domains: ['example.com'] }), true);
    assert.ok(REGISTRY_HOSTS.includes('pypi.org'));
  });
});
