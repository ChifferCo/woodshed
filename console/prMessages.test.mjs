import assert from 'node:assert/strict';
import test from 'node:test';

import { feedbackFor } from './prMessages.mjs';

const REVIEW = { author: 'review-bot[bot]', workflow: '.github/workflows/review.yml', rerun: '[review]' };
const SUITE = { name: 'e2e suite', workflow: '.github/workflows/e2e.yml', jobs: 'e2e run', rerun: '[e2e]' };

test('a skipped suite\'s empty commit carries every gate\'s tag, so the review runs on the new head too', () => {
  const told = feedbackFor({ number: 7, sha: 'abc1234', review: null, broken: [{ suite: SUITE, outcome: 'skipped' }], runs: [], gates: { review: REVIEW, suites: [SUITE] } });
  assert.match(told, /git commit --allow-empty -m "\[review\]\[e2e\] Run the e2e suite"/);
  assert.match(told, /whose subject does not have \[e2e\]/, 'why it was skipped still names the suite\'s own tag');
});

test('a skipped suite with no review gate carries its own tag alone', () => {
  const told = feedbackFor({ number: 7, sha: 'abc1234', review: null, broken: [{ suite: SUITE, outcome: 'skipped' }], runs: [], gates: { review: null, suites: [SUITE] } });
  assert.match(told, /git commit --allow-empty -m "\[e2e\] Run the e2e suite"/);
});
