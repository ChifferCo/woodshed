import { test } from 'node:test';
import assert from 'node:assert/strict';

import { KILLED_SHOWN_MS, memoryAfterStatus, memoryContainerKilled, memoryUnanswered, memoryWords, shownMemory, sizeText } from './memoryNotice.mjs';

const GB = 1024 ** 3;
const T0 = '2026-12-10T12:00:00.000Z';
const later = (ms) => new Date(Date.parse(T0) + ms).toISOString();

test('a new kill is said with how many, the limit and what to do; the installation\'s way to raise it ends it', () => {
  const s = { status: 'running', startedAt: T0, memory: null };
  const { memory, newKills } = memoryAfterStatus(s, { memoryBytes: 7 * GB, memoryLimitBytes: 8 * GB, oomKills: 1 }, T0, { raise: 'An admin can raise it', agent: 'Codex' });
  assert.equal(newKills, 1);
  assert.equal(memory.kind, 'killed');
  assert.match(memory.said, /a process in this session was killed .* \(its limit is 8 GB\)\. It may have been Codex/);
  assert.match(memory.next, /^Ask Codex to run less at once.* An admin can raise it\.$/);
});

test('kills from the run before a Resume are not this run\'s', () => {
  const before = { status: 'running', startedAt: T0, memory: { kind: 'killed', kills: 3, at: T0, run: T0 } };
  const resumed = { ...before, startedAt: later(60_000) };
  assert.equal(memoryAfterStatus(before, { oomKills: 3 }, later(1000)).newKills, 0, 'the same count is no new kill');
  const { memory, newKills } = memoryAfterStatus(resumed, { oomKills: 1 }, later(70_000));
  assert.equal(newKills, 1, 'a fresh cgroup counts from 0');
  assert.equal(memory.run, resumed.startedAt);
});

test('a kill is shown for a while, then only counted', () => {
  const s = { status: 'running', startedAt: T0, memory: { kind: 'killed', kills: 1, at: T0, run: T0 } };
  assert.equal(shownMemory({ ...s, memory: memoryAfterStatus(s, { oomKills: 1 }, later(KILLED_SHOWN_MS - 1)).memory }).kind, 'killed');
  const gone = memoryAfterStatus(s, { oomKills: 1 }, later(KILLED_SHOWN_MS)).memory;
  assert.deepEqual(gone, { kind: null, kills: 1, run: T0 });
  assert.equal(shownMemory({ ...s, memory: gone }), null);
});

test('a statusd with no count (an older image, an old kernel) says nothing of kills', () => {
  const s = { status: 'running', startedAt: T0, memory: null };
  assert.equal(memoryAfterStatus(s, { memoryBytes: GB, memoryLimitBytes: 8 * GB }, T0).memory, null);
  assert.equal(memoryAfterStatus(s, null, T0).memory, null);
});

test('a stopped session shows only its container\'s kill, and a running one never an earlier run\'s', () => {
  const s = { status: 'running', startedAt: T0, usage: { memoryBytes: 8 * GB, memoryLimitBytes: 8 * GB } };
  const container = memoryContainerKilled(s, later(5000));
  assert.equal(shownMemory({ ...s, status: 'stopped', memory: container }).word, 'out of memory');
  assert.equal(shownMemory({ ...s, status: 'running', startedAt: later(60_000), memory: container }), null);
  const unanswered = memoryUnanswered(s, later(1000));
  assert.equal(shownMemory({ ...s, memory: unanswered }).word, 'not answering');
  assert.equal(shownMemory({ ...s, status: 'stopped', memory: unanswered }), null);
});

test('not answering names memory only when the last reading or a kill points at it', () => {
  const calm = memoryWords({ kind: 'unanswered', usedBytes: GB, limitBytes: 8 * GB, kills: 0 }, { raise: 'Raise it.' });
  assert.doesNotMatch(calm.said, /memory/);
  assert.doesNotMatch(calm.next, /Raise it/);
  const full = memoryWords({ kind: 'unanswered', usedBytes: 7.9 * GB, limitBytes: 8 * GB, kills: 0 }, { raise: 'Raise it.' });
  assert.match(full.said, /nearly full \(7\.9 GB of 8 GB\)/);
  assert.match(full.next, /Raise it\.$/);
});

test('sizes read as a person writes them', () => {
  assert.deepEqual([sizeText(8 * GB), sizeText(7.5 * GB), sizeText(512 * 1024 ** 2), sizeText(16 * GB), sizeText(null)], ['8 GB', '7.5 GB', '512 MB', '16 GB', '?']);
});

test('a notice says when the console raised it, and keeps that while it is the same notice', () => {
  const s = { status: 'running', startedAt: T0, usage: { memoryBytes: GB, memoryLimitBytes: 8 * GB } };
  const first = memoryUnanswered(s, T0, {}, later(60_000));
  assert.deepEqual([first.at, first.notedAt], [T0, later(60_000)]);
  assert.equal(memoryUnanswered({ ...s, memory: first }, T0, {}, later(90_000)).notedAt, later(60_000));
  assert.equal(shownMemory({ ...s, memory: first }).notedAt, later(60_000));
});
