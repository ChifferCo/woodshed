import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBranchGuard, judgeBranchGuard } from './branchGuard.mjs';

const read = (over = {}) => ({ branch: 'main', protected: false, rules: [], protection: null, ...over });
const pr = (count) => ({ type: 'pull_request', parameters: { required_approving_review_count: count } });

test('a default branch nothing protects is called out, with what a session could do', () => {
  const judged = judgeBranchGuard(read());
  assert.equal(judged.status, 'none');
  assert.match(judged.message, /push to it and merge/);
});

test('a ruleset or classic protection that needs a pull request and a review is enough', () => {
  assert.equal(judgeBranchGuard(read({ protected: true, rules: [pr(1)] })).status, 'protected');
  assert.equal(judgeBranchGuard(read({ protected: true, protection: { required_pull_request_reviews: { required_approving_review_count: 2 } } })).status, 'protected');
  assert.match(judgeBranchGuard(read({ protected: true, rules: [pr(2)] })).message, /2 approving reviews/);
});

test('a protection that lets a session push, or merge, is not enough, and says which', () => {
  const noReview = judgeBranchGuard(read({ protected: true, rules: [pr(0)] }));
  assert.equal(noReview.status, 'weak');
  assert.match(noReview.message, /merge a pull request/);
  assert.doesNotMatch(noReview.message, /push to it directly/);
  const checksOnly = judgeBranchGuard(read({ protected: true, rules: [{ type: 'required_status_checks' }, { type: 'deletion' }] }));
  assert.equal(checksOnly.status, 'weak');
  assert.match(checksOnly.message, /push to it directly.*merge/);
});

test('protection whose details GitHub would not give is said to be unchecked, not fine', () => {
  assert.equal(judgeBranchGuard(read({ protected: true, rules: null, protection: null })).status, 'unverified');
});

test('rulesets GitHub would not list are not read as no protection', () => {
  assert.equal(judgeBranchGuard(read({ rules: null })).status, 'unverified');
  assert.equal(judgeBranchGuard(read({ rules: [] })).status, 'none');
});

test('the default branch\'s reads are asked of GitHub, and a 403 on one of them is not an error', async () => {
  const { createGitHub } = await import('./github.mjs');
  const asked = [];
  const run = async (_gh, args) => {
    const path = args[1];
    asked.push(path);
    if (path === 'repos/acme/api') return { stdout: '{"default_branch":"release/1"}' };
    if (path === 'repos/acme/api/branches/release%2F1') return { stdout: '{"protected":true}' };
    if (path.endsWith('/rules/branches/release%2F1')) return { stdout: '[{"type":"pull_request","parameters":{"required_approving_review_count":1}}]' };
    throw Object.assign(new Error('gh: Resource not accessible (HTTP 403)'), { stderr: 'HTTP 403' });
  };
  const read = await createGitHub({ repo: 'acme/api', run }).branchGuard();
  assert.deepEqual([read.branch, read.protected, read.rules.length, read.protection], ['release/1', true, 1, null]);
  assert.equal(judgeBranchGuard(read).status, 'protected');
  assert.ok(asked.includes('repos/acme/api/branches/release%2F1/protection'));
});

test('a failed read says it did not check, and a good one is kept for a while', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let at = 0;
    let calls = 0;
    const guard = createBranchGuard({ read: async () => { calls += 1; if (calls === 1) throw new Error('HTTP 502'); return read({ protected: true, rules: [pr(1)] }); }, now: () => at });
    assert.equal((await guard.of('api')).status, 'unverified', 'not kept');
    assert.equal((await guard.of('api')).status, 'protected');
    at += 60_000;
    assert.equal((await guard.of('api')).status, 'protected');
    assert.equal(calls, 2);
  } finally {
    console.warn = warn;
  }
});

test('a project the console does not have is not read, nor logged as a failed read', async () => {
  const guard = createBranchGuard({ known: (name) => name === 'api', read: async () => assert.fail('read') });
  assert.equal(await guard.of('nope'), null);
});

test('a ruleset on the branch counts even when its protected flag is false', () => {
  assert.equal(judgeBranchGuard(read({ protected: false, rules: [pr(1)] })).status, 'protected');
  assert.equal(judgeBranchGuard(read({ protected: false, rules: [{ type: 'deletion' }] })).status, 'weak');
});
