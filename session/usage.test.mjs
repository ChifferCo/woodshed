import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { readDisk, readMemoryRoom, readUsage, usageBetween } from './usage.mjs';

async function tree(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'woodshed-cgroup-'));
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return root;
}

test('cgroup v2 and v1 give the same answer, the inactive file cache left out', async (t) => {
  const GB = 1024 ** 3;
  const v2 = await tree({
    'cpu.stat': 'usage_usec 5000000\nuser_usec 4000000\n', 'memory.current': String(3 * GB), 'memory.stat': `anon 1\ninactive_file ${GB}\n`,
    'memory.max': String(8 * GB), 'cpu.max': '200000 100000', 'memory.peak': String(5 * GB),
    'memory.events': 'low 0\nhigh 0\nmax 41\noom 2\noom_kill 2\noom_group_kill 0\n',
  });
  const v1 = await tree({
    'cpuacct/cpuacct.usage': '5000000000', 'memory/memory.usage_in_bytes': String(3 * GB), 'memory/memory.stat': `total_inactive_file ${GB}\n`,
    'memory/memory.limit_in_bytes': String(8 * GB), 'cpu/cpu.cfs_quota_us': '200000', 'cpu/cpu.cfs_period_us': '100000',
    'memory/memory.max_usage_in_bytes': String(5 * GB), 'memory/memory.oom_control': 'oom_kill_disable 0\nunder_oom 0\noom_kill 2\n',
  });
  t.after(() => Promise.all([v2, v1].map((d) => fs.rm(d, { recursive: true, force: true }))));
  const expected = { cpuUsec: 5_000_000, memoryBytes: 2 * GB, memoryLimitBytes: 8 * GB, memoryPeakBytes: 5 * GB, cores: 2, oomKills: 2 };
  assert.deepEqual(await readUsage(v2), expected);
  assert.deepEqual(await readUsage(v1), expected);

  const unlimited = await tree({ 'cpu.stat': 'usage_usec 1\n', 'memory.current': '100', 'memory.max': 'max', 'cpu.max': 'max 100000' });
  t.after(() => fs.rm(unlimited, { recursive: true, force: true }));
  assert.deepEqual(await readUsage(unlimited), { cpuUsec: 1, memoryBytes: 100, memoryLimitBytes: null, memoryPeakBytes: null, cores: null, oomKills: null });
});

test('the kills for memory are read from v2\'s memory.events and v1\'s memory.oom_control, and passed on', async (t) => {
  const none = await tree({ 'cpu.stat': 'usage_usec 1\n', 'memory.current': '100', 'memory.max': '1000', 'memory.events': 'max 0\noom 0\noom_kill 0\n' });
  const v1Old = await tree({ 'cpuacct/cpuacct.usage': '1', 'memory/memory.oom_control': 'oom_kill_disable 0\nunder_oom 0\n' });
  t.after(() => Promise.all([none, v1Old].map((d) => fs.rm(d, { recursive: true, force: true }))));
  assert.equal((await readUsage(none)).oomKills, 0);
  // A kernel before 4.13 keeps no count: nothing is said, rather than a 0 that would hide a kill.
  assert.equal((await readUsage(v1Old)).oomKills, null);
  assert.equal(usageBetween(null, { cpuUsec: 0, memoryBytes: 5, memoryLimitBytes: 10, cores: 2, oomKills: 3, at: 1 }).oomKills, 3);
});

test('CPU is per core between two samples 2 s apart, and unknown before', () => {
  const at = 1_000_000;
  const first = { cpuUsec: 0, memoryBytes: 5, memoryLimitBytes: 10, cores: 2, at };
  assert.equal(usageBetween(null, first).cpuPercent, null);
  // 3 s of one core busy over 2 s is 150%.
  assert.equal(usageBetween(first, { ...first, cpuUsec: 3_000_000, at: at + 2000 }).cpuPercent, 150);
  assert.equal(usageBetween(first, { ...first, cpuUsec: 3_000_000, at: at + 1000 }).cpuPercent, null, 'too close');
  assert.equal(usageBetween(first, { ...first, cpuUsec: -5, at: at + 5000 }).cpuPercent, null, 'a counter that went back');
});

test('the checkout\'s disk is read from its file system, and unknown for a path that is not there', async () => {
  const disk = await readDisk(os.tmpdir());
  assert.ok(disk.diskTotalBytes > 0 && disk.diskUsedBytes >= 0 && disk.diskUsedBytes <= disk.diskTotalBytes);
  assert.deepEqual(await readDisk('/no/such/dir'), { diskUsedBytes: null, diskTotalBytes: null });
});

test('the peak and the disk pass through, null from a reading without them', () => {
  const next = { cpuUsec: 0, memoryBytes: 5, memoryLimitBytes: 10, memoryPeakBytes: 8, cores: 2, diskUsedBytes: 3, diskTotalBytes: 20, at: 1 };
  assert.deepEqual(usageBetween(null, next), { cpuPercent: null, memoryBytes: 5, memoryLimitBytes: 10, memoryPeakBytes: 8, cores: 2, diskUsedBytes: 3, diskTotalBytes: 20, oomKills: null });
  const old = usageBetween(null, { cpuUsec: 0, memoryBytes: 5, memoryLimitBytes: 10, cores: 2, at: 1 });
  assert.equal(old.memoryPeakBytes, null);
  assert.equal(old.diskTotalBytes, null);
});

test('the room left is under the container\'s limit or the machine\'s, whichever is less, the inactive file cache counted as free', async (t) => {
  const GB = 1024 ** 3;
  const v2 = await tree({ 'memory.max': `${8 * GB}`, 'memory.current': `${7 * GB}`, 'memory.stat': `anon 1\ninactive_file ${2 * GB}\n` });
  const v1 = await tree({
    'memory/memory.limit_in_bytes': `${8 * GB}`, 'memory/memory.usage_in_bytes': `${7 * GB}`, 'memory/memory.stat': `total_inactive_file ${2 * GB}\n`,
  });
  const unlimited = await tree({ 'memory.max': 'max', 'memory.current': `${7 * GB}` });
  const v2Unread = await tree({ 'memory.max': `${GB}` });
  const v1Unread = await tree({ 'memory/memory.limit_in_bytes': `${GB}` });
  t.after(() => Promise.all([v2, v1, unlimited, v2Unread, v1Unread].map((d) => fs.rm(d, { recursive: true, force: true }))));
  assert.equal(readMemoryRoom(v2, () => 100 * GB), 3 * GB);
  assert.equal(readMemoryRoom(v1, () => 100 * GB), 3 * GB);
  assert.equal(readMemoryRoom(v2, () => GB), GB, 'the machine has less than the limit leaves');
  assert.equal(readMemoryRoom(unlimited, () => 5 * GB), 5 * GB);
  assert.equal(readMemoryRoom(v2Unread, () => 5 * GB), 0, 'a limit whose use cannot be read');
  assert.equal(readMemoryRoom(v1Unread, () => 5 * GB), 0);
  assert.equal(readMemoryRoom('/no/such/dir', () => 5 * GB), 5 * GB);
});
