import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMergeDecision, otherChecks } from './autoMerge.mjs';

const ON = { enabled: true, tiers: ['Low'], paths: [] };
const file = (filename, extra = {}) => ({ filename, status: 'modified', patch: '', ...extra });
const BASE = { autoMerge: ON, tier: 'Low', qaConfigured: false, qaConclusion: null, files: [file('a.js')], failing: 0, running: 0 };
const decide = (over) => autoMergeDecision({ ...BASE, ...over });

test('it merges a Low-risk pull request with QA passed and no path rules', () => {
  const d = decide({ qaConfigured: true, qaConclusion: 'success' });
  assert.deepEqual(d, { merge: true, reason: 'Low merge risk, within the auto-merge rules', retry: false });
});

test('it holds when off, outside the tiers, with no tier, or when QA has not passed', () => {
  assert.equal(decide({ autoMerge: { ...ON, enabled: false } }).reason, 'auto-merge is off');
  assert.equal(decide({ autoMerge: null }).reason, 'auto-merge is off');
  assert.equal(decide({ tier: 'Medium' }).reason, 'Medium merge risk is not in the auto-merge tiers');
  assert.equal(decide({ tier: null }).reason, 'no trusted merge-risk tier');
  assert.equal(decide({ qaConfigured: true, qaConclusion: 'failure' }).reason, 'QA has not passed');
  assert.equal(decide({ qaConfigured: true, qaConclusion: undefined }).reason, 'QA has not passed');
});

test('a failing check holds for good, and one still running holds to be decided again', () => {
  assert.deepEqual(decide({ failing: 1 }), { merge: false, reason: 'a check is failing', retry: false });
  assert.deepEqual(decide({ running: 1 }), { merge: false, reason: 'a check is still running', retry: true });
  // A rule that holds for good wins over a check still running: deciding again would change nothing.
  assert.equal(decide({ running: 1, tier: 'High' }).retry, false);
});

test('otherChecks counts failed and running checks, leaving out the ones the decision reads itself', () => {
  const runs = [
    { name: 'test', status: 'completed', conclusion: 'success' },
    { name: 'lint', status: 'completed', conclusion: 'failure' },
    { name: 'e2e', status: 'in_progress', conclusion: null },
    { name: 'QA', status: 'in_progress', conclusion: null },
    { name: 'Merge risk', status: 'completed', conclusion: 'neutral' },
    { name: 'docs', status: 'completed', conclusion: 'skipped' },
  ];
  assert.deepEqual(otherChecks(runs, ['QA', 'Merge risk']), { failing: 1, running: 1 });
  assert.deepEqual(otherChecks(null, []), { failing: 0, running: 0 });
});

test('paths take directories, prefixes, globs and exact paths, and a rename\'s old path counts', () => {
  const am = { ...ON, paths: ['docs/', 'src/gen*', '**/*.test.ts', 'README.md'] };
  const ok = (...names) => decide({ autoMerge: am, files: names.map((n) => file(n)) }).merge;
  assert.equal(ok('docs/a.md', 'src/generated.js', 'src/x/y.test.ts', 'README.md'), true);
  assert.equal(ok('docs'), true);
  assert.equal(ok('docsx/a.md'), false);
  assert.equal(ok('src/x/y.ts'), false);
  assert.equal(ok('README.md.bak'), false);
  assert.equal(decide({ autoMerge: am, files: [file('docs/a.md', { previousFilename: 'src/auth.mjs' })] }).reason, 'a changed file is outside the allowed paths');
  assert.equal(decide({ files: null }).reason, 'too many files to check');
});

test('a change to CI, the project file or agent instructions always waits for a person', () => {
  for (const name of ['.github/workflows/ci.yml', '.woodshed/project.yaml', '.claude/settings.json', 'CLAUDE.md', 'web/CLAUDE.md', 'AGENTS.md', '.agents/x/SKILL.md']) {
    assert.equal(decide({ files: [file(name)] }).reason, 'a changed file always needs a person', name);
  }
  assert.equal(decide({ files: [file('docs/x.md', { previousFilename: 'CLAUDE.md' })] }).reason, 'a changed file always needs a person');
  assert.equal(decide({ autoMerge: { ...ON, holdPaths: [] }, files: [file('.github/x.yml')] }).merge, true);
  assert.equal(decide({ autoMerge: { ...ON, holdPaths: ['infra/'] }, files: [file('infra/main.tf')] }).merge, false);
});

test('it holds a pull request that deletes, skips or weakens tests', () => {
  assert.equal(decide({ files: [file('src/a.test.ts', { status: 'removed' })] }).reason, 'it deletes a test file');
  assert.equal(decide({ files: [file('src/a.mjs', { status: 'removed' })] }).merge, true);
  for (const line of ["+  it.skip('x', () => {", "+test.only('x'", "+  describe.fixme('x'", "+  xit('x'"]) {
    assert.equal(decide({ files: [file('a.test.ts', { patch: `@@ -1 +1 @@\n${line}` })] }).reason, 'it adds a skipped or focused test', line);
  }
  // A skip the pull request removes is not one it adds.
  assert.equal(decide({ files: [file('a.test.ts', { patch: "-  it.skip('x', () => {\n+  it('x', () => {" })] }).merge, true);
  const fewer = '-  expect(a).toBe(1);\n-  expect(b).toBe(2);\n+  expect(a).toBe(1);';
  assert.equal(decide({ files: [file('a.test.ts', { patch: fewer })] }).reason, 'it removes more assertions than it adds');
  assert.equal(decide({ files: [file('a.test.ts', { patch: '-  expect(a).toBe(1);\n+  expect(a).toBe(2);' })] }).merge, true);
});

test('QA finding nothing to test counts only where the skip paths confine the change', () => {
  const skipped = { qaConfigured: true, qaConclusion: 'neutral', qaTitle: 'Not covered: nothing to test' };
  assert.equal(decide({ ...skipped, autoMerge: { ...ON, paths: ['docs/'] }, files: [file('docs/a.md')] }).merge, true);
  assert.equal(decide({ ...skipped }).reason, 'QA has not passed');
  assert.equal(decide({ ...skipped, autoMerge: { ...ON, qaSkipPaths: ['**/*.md'] }, files: [file('x/a.md')] }).merge, true);
  assert.equal(decide({ ...skipped, autoMerge: { ...ON, qaSkipPaths: ['**/*.md'] }, files: [file('x/a.ts')] }).reason, 'QA has not passed');
  assert.equal(decide({ ...skipped, qaTitle: 'Not covered: no QA report', autoMerge: { ...ON, qaSkipPaths: ['**/*.md'] }, files: [file('a.md')] }).merge, false);
});

test('node:assert lines count as assertions, as expect( lines do', () => {
  const fewer = '-  assert.equal(a, 1);\n-  assert.deepEqual(b, []);\n-  assert(c);\n+  assert.equal(a, 1);';
  assert.equal(decide({ files: [file('a.test.mjs', { patch: fewer })] }).reason, 'it removes more assertions than it adds');
  const moved = '-  assert.strict.equal(a, 1);\n+  assert.equal(a, 1);';
  assert.equal(decide({ files: [file('a.test.mjs', { patch: moved })] }).merge, true);
  assert.equal(decide({ files: [file('a.mjs', { patch: '-  const assertion = make();\n-  assertion(x);' })] }).merge, true, 'assertion( is not an assertion line');
});
