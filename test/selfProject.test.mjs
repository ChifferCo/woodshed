import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { parseProject } from '../shared/project.mjs';
import { parseYaml } from '../shared/yamlLite.mjs';
import { reviewSummaryOf, reviewVerdict } from '../console/pullGates.mjs';
import { reviewPrompt } from '../shared/codeReview/codeReview.mjs';

// Woodshed's own .woodshed/: nothing reads it while Woodshed is inside another repo, so this is what keeps it right for when
// woodshed/ is a repo of its own.
const WOODSHED = path.resolve(import.meta.dirname, '..');
const DOT = path.join(WOODSHED, '.woodshed');

function selfProject() {
  return parseProject(parseYaml(fs.readFileSync(path.join(DOT, 'project.yaml'), 'utf8')));
}

test('Woodshed\'s project file parses, with no dependencies or databases, and its rules file is there', () => {
  const project = selfProject();
  assert.deepEqual([project.dependencies, project.envFiles, project.databases],
    [{ installs: [] }, [], []]);
  assert.equal(project.editor, true);
  assert.equal(project.rules, '.woodshed/rules.md');
  assert.ok(fs.existsSync(path.join(WOODSHED, project.rules)), 'rules is a path from what will be the repo root');
});

test('Woodshed\'s pull requests wait for its Claude review, its Check suite\'s test job and the review\'s Merge risk', () => {
  // Which console does this repo's automatic work is .woodshed/'s alone to name.
  const { runsOn, ...gates } = selfProject().pullRequests;
  assert.match(runsOn, /^[a-z0-9-]+\[bot\]\/[a-z0-9][a-z0-9-]*$/);
  assert.deepEqual(gates, {
    review: {
      author: null, heading: '## Claude review', workflow: null,
      rerun: null, commentAuthor: null, runner: 'woodshed',
    },
    suites: [{ name: 'Check', workflow: '.github/workflows/check.yml', jobs: 'test', rerun: null }],
    qa: { check: 'QA', label: 'woodshed-qa', heading: '## QA', author: null, runner: 'woodshed', autoLabel: true, recordings: 'public' },
    mergeRisk: { check: 'Merge risk' },
    autoMerge: { enabled: true, tiers: ['Low'], paths: ['**/*.test.mjs', '**/README.md', 'docs/'] },
  });
});

test('the gates match what Woodshed\'s own review session and workflows post', () => {
  const { review, suites } = selfProject().pullRequests;
  const prompt = reviewPrompt({ dir: '/D', pr: 7, head: 'abc', server: 'https://github.com', repo: 'o/r' });
  assert.ok(prompt.includes(reviewSummaryOf(review)), 'the review\'s comment is folded under the heading\'s words');
  // The verdict's first line, as the console's reviewFinished writes it under the project file's heading.
  const verdict = { user: { login: 'woodshed-reviewer[bot]' }, state: 'APPROVED', body: `${review.heading} — APPROVE\n\nLooks right.` };
  assert.equal(reviewVerdict([verdict], { ...review, author: 'woodshed-reviewer[bot]' }), verdict);
  const reviewYml = parseYaml(fs.readFileSync(path.join(WOODSHED, '.github/workflows/review.yml'), 'utf8'));
  assert.deepEqual(Object.keys(reviewYml.on), ['workflow_call'], 'review.yml no longer reviews Woodshed\'s own pull requests');
  const [suite] = suites;
  const checkYml = parseYaml(fs.readFileSync(path.join(WOODSHED, suite.workflow), 'utf8'));
  assert.ok(checkYml.jobs[suite.jobs], 'check.yml has the suite\'s job');
  assert.equal(checkYml.jobs[suite.jobs].name, undefined, 'the job has no name, so its check run is named for its id');
});

test('Woodshed\'s app is the dev console, one server on both ports, started and stopped by its script', () => {
  const { app } = selfProject();
  const { howToProve, ...rest } = app;
  assert.deepEqual(rest, {
    start: 'bash scripts/devConsoleApp.sh start', stop: 'bash scripts/devConsoleApp.sh stop',
    frontendPort: 7690, backendPort: 7690, logs: { console: '~/.cache/woodshed-dev-console/console.log' },
    paths: ['console/public/'],
  });
  assert.match(howToProve, /scripts\/devConsoleApp\.sh start/);
  assert.ok(fs.existsSync(path.join(WOODSHED, 'scripts/devConsoleApp.sh')), 'the start script is a path from what will be the repo root');
  assert.ok(fs.existsSync(path.join(WOODSHED, 'console', 'public')), 'paths names a folder there is');
});

// What a repo's CI runs through .github/workflows/project-check.yml, run on Woodshed's own checkout.
test('Woodshed\'s project file passes its own check against this checkout', () => {
  const run = spawnSync(process.execPath, [path.join(WOODSHED, 'shared/project.mjs'), 'check'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, REPO_DIR: WOODSHED },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^pull requests: review in a session, suites 1 \(Check in \.github\/workflows\/check\.yml\)$/m);
});
