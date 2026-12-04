import { test } from 'node:test';
import assert from 'node:assert/strict';

import { settleLivePr } from './livePr.mjs';

const open = { number: 7, url: 'u', title: 't', state: 'open', review: 'approved', checks: null };

test('a header that said Open says Merged once the server does, with the review mark gone', () => {
  const merged = { ...open, state: 'merged', review: null };
  assert.deepEqual(settleLivePr(open, merged), merged);
});

test('nothing changed answers the very object held, so the page does not redraw', () => {
  assert.equal(settleLivePr(open, { ...open }), open);
});

test('a merge made in the page is not undone by a cached open read', () => {
  const merged = { ...open, state: 'merged', review: null };
  assert.equal(settleLivePr(merged, open), merged);
});

test('no answer, or another pull request\'s, leaves the header as it was', () => {
  assert.equal(settleLivePr(open, null), open);
  assert.equal(settleLivePr(open, { ...open, number: 8, state: 'merged' }), open);
  assert.equal(settleLivePr(null, open), null);
});

test('a pull request the page put in the merge queue stays queued while GitHub says open', () => {
  const queued = { ...open, queued: true };
  assert.equal(settleLivePr(queued, { ...open }), queued);
  assert.equal(settleLivePr(queued, { ...open, state: 'merged' }).state, 'merged');
});

test('a pull request that was closed and is reopened on GitHub replaces Closed; Merged stays final', () => {
  const closed = { ...open, state: 'closed', review: null };
  assert.equal(settleLivePr(closed, open).state, 'open');
  assert.equal(settleLivePr({ ...open, state: 'merged' }, open).state, 'merged');
});
