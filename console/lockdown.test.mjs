import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { LEVELS, isLockedDown, isTainted, levelOf, rank, tighter } from './lockdown.mjs';

describe('lockdown levels', () => {
  it('order open, limited, sealed, and only ever tighten', () => {
    assert.deepEqual(LEVELS, ['open', 'limited', 'sealed']);
    assert.equal(tighter('open', 'limited'), 'limited');
    assert.equal(tighter('sealed', 'limited'), 'sealed');
    assert.equal(tighter('limited', 'limited'), 'limited');
    assert.equal(rank('nonsense'), 2);
  });

  it('counts a taint as sealed, whatever else is recorded', () => {
    assert.equal(levelOf({ taintedAt: '2026-01-01T00:00:00Z' }), 'sealed');
    assert.equal(levelOf({ taintedAt: '2026-01-01T00:00:00Z', lockedAt: '2026-01-01T00:00:00Z', lockLevel: 'limited' }), 'sealed');
    assert.equal(isLockedDown({ taintedAt: '2026-01-01T00:00:00Z' }), true);
  });

  it('is open for a session with no lockdown, and reads a recorded one', () => {
    assert.equal(levelOf({}), 'open');
    assert.equal(levelOf(null), 'open');
    assert.equal(isLockedDown({}), false);
    assert.equal(levelOf({ lockedAt: 'x', lockLevel: 'limited' }), 'limited');
    // A level it does not know is the strictest.
    assert.equal(levelOf({ lockedAt: 'x', lockLevel: '???' }), 'sealed');
    assert.equal(isTainted({ lockedAt: 'x', lockLevel: 'sealed' }), false);
  });
});
