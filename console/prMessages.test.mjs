import assert from 'node:assert/strict';
import test from 'node:test';

import { feedbackFor } from './prMessages.mjs';

const REVIEW = { author: 'review-bot[bot]', workflow: '.github/workflows/review.yml', rerun: '[claude-review]' };
const SUITE = { name: 'playwright suite', workflow: '.github/workflows/playwright.yml', jobs: 'playwright', rerun: '[playwright-agent]' };

test('a skipped suite\'s empty commit carries every gate\'s tag, so the review runs on the new head too', () => {
  const told = feedbackFor({ number: 7, sha: 'abc1234', review: null, broken: [{ suite: SUITE, outcome: 'skipped' }], runs: [], gates: { review: REVIEW, suites: [SUITE] } });
  assert.match(told, /git commit --allow-empty -m "\[claude-review\]\[playwright-agent\] Run the playwright suite"/);
  assert.match(told, /whose subject does not have \[playwright-agent\]/, 'why it was skipped still names the suite\'s own tag');
});

test('a skipped suite with no review gate carries its own tag alone', () => {
  const told = feedbackFor({ number: 7, sha: 'abc1234', review: null, broken: [{ suite: SUITE, outcome: 'skipped' }], runs: [], gates: { review: null, suites: [SUITE] } });
  assert.match(told, /git commit --allow-empty -m "\[playwright-agent\] Run the playwright suite"/);
});
