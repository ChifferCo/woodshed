// What the session's container uses, for the console's CPU and memory badge: the shed sums its process tree from
// /proc, but here the container is the session, so its cgroup says it at once. cgroup v2 and v1 both, since which one
// Fargate mounts depends on its platform version. Memory leaves out the inactive file cache, as `docker stats` does:
// a big checkout fills the cache without anyone being short.

import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';

const ROOT = '/sys/fs/cgroup';

async function readOr(file, fallback = null) {
  return fs.readFile(file, 'utf8').then((s) => s.trim(), () => fallback);
}

function positive(text) {
  const n = Number(text ?? 'NaN');
  return Number.isFinite(n) && n > 0 ? n : null;
}

function statField(text, key) {
  const line = String(text ?? '').split('\n').find((l) => l.startsWith(`${key} `));
  return line ? Number(line.split(' ')[1]) : null;
}

// How many processes the kernel killed for going past the cgroup's memory limit since the container started: v2's
// memory.events and v1's memory.oom_control both have an `oom_kill` line (v1's since Linux 4.13). Null when neither says.
function oomKillsIn(text) {
  const n = statField(text, 'oom_kill');
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * @param {string} [root]  the cgroup's folder: /sys/fs/cgroup in a session's container
 * @returns {Promise<{cpuUsec: number|null, memoryBytes: number|null, memoryLimitBytes: number|null, memoryPeakBytes: number|null, cores: number|null,
 *   oomKills: number|null}>}
 *   `memoryPeakBytes` is the most the container has held since it started, file cache and all: the kernel keeps no
 *   peak without it. `oomKills`: processes killed for memory since it started (console/memoryNotice.mjs)
 */
export async function readUsage(root = ROOT) {
  const v2 = await readOr(`${root}/cpu.stat`);
  if (v2 !== null) {
    const current = Number(await readOr(`${root}/memory.current`, 'NaN'));
    const inactive = statField(await readOr(`${root}/memory.stat`), 'inactive_file') ?? 0;
    const max = await readOr(`${root}/memory.max`, 'max');
    const [quota, period] = String(await readOr(`${root}/cpu.max`, 'max 100000')).split(' ');
    return {
      cpuUsec: statField(v2, 'usage_usec'),
      memoryBytes: Number.isFinite(current) ? Math.max(0, current - inactive) : null,
      memoryLimitBytes: max === 'max' ? null : Number(max),
      memoryPeakBytes: positive(await readOr(`${root}/memory.peak`)),
      cores: quota === 'max' ? null : Number(quota) / Number(period),
      oomKills: oomKillsIn(await readOr(`${root}/memory.events`)),
    };
  }
  const cpuNs = Number(await readOr(`${root}/cpuacct/cpuacct.usage`, 'NaN'));
  const usage = Number(await readOr(`${root}/memory/memory.usage_in_bytes`, 'NaN'));
  const inactive = statField(await readOr(`${root}/memory/memory.stat`), 'total_inactive_file') ?? 0;
  const limit = Number(await readOr(`${root}/memory/memory.limit_in_bytes`, 'NaN'));
  const quota = Number(await readOr(`${root}/cpu/cpu.cfs_quota_us`, '-1'));
  const period = Number(await readOr(`${root}/cpu/cpu.cfs_period_us`, '100000'));
  return {
    cpuUsec: Number.isFinite(cpuNs) ? cpuNs / 1000 : null,
    memoryBytes: Number.isFinite(usage) ? Math.max(0, usage - inactive) : null,
    // v1 says "no limit" with a number near 2^63.
    memoryLimitBytes: Number.isFinite(limit) && limit < 2 ** 60 ? limit : null,
    memoryPeakBytes: positive(await readOr(`${root}/memory/memory.max_usage_in_bytes`)),
    cores: quota > 0 ? quota / period : null,
    oomKills: oomKillsIn(await readOr(`${root}/memory/memory.oom_control`)),
  };
}

/**
 * The memory the session can still take, in bytes: what is left under the container's own limit, or on its machine
 * where that is less or there is no limit. 0 when there is a limit and its use cannot be read. Synchronous, as a
 * review's job queue asks it while deciding what to start.
 * @param {string} [root]  the cgroup's folder
 * @param {() => number} [machineFree]
 */
export function readMemoryRoom(root = ROOT, machineFree = os.freemem) {
  const read = (file) => { try { return readFileSync(`${root}/${file}`, 'utf8').trim(); } catch { return null; } };
  const left = (limit, used, stat, inactive) => {
    const [max, now] = [positive(read(limit)), positive(read(used))];
    // v1 says "no limit" with a number near 2^63.
    if (max === null || max >= 2 ** 60) return Infinity;
    // A limit whose use cannot be read leaves no room anyone can vouch for.
    return now === null ? 0 : max - now + (statField(read(stat), inactive) ?? 0);
  };
  return Math.min(
    machineFree(),
    left('memory.max', 'memory.current', 'memory.stat', 'inactive_file'),
    left('memory/memory.limit_in_bytes', 'memory/memory.usage_in_bytes', 'memory/memory.stat', 'total_inactive_file'),
  );
}

/**
 * The disk the checkout is on: on Fargate the task's ephemeral storage, which a big build or a log can fill.
 * @param {string} dir
 * @returns {Promise<{diskUsedBytes: number|null, diskTotalBytes: number|null}>}
 */
export async function readDisk(dir) {
  try {
    const { blocks, bfree, bsize } = await fs.statfs(dir);
    return blocks > 0 ? { diskUsedBytes: (blocks - bfree) * bsize, diskTotalBytes: blocks * bsize } : { diskUsedBytes: null, diskTotalBytes: null };
  } catch {
    return { diskUsedBytes: null, diskTotalBytes: null };
  }
}

/**
 * @param {{cpuUsec: number|null, at: number}|null} prev  the last sample, or null for the first
 * @param {{cpuUsec: number|null, memoryBytes: number|null, memoryLimitBytes: number|null, memoryPeakBytes?: number|null, cores: number|null,
 *          diskUsedBytes?: number|null, diskTotalBytes?: number|null, oomKills?: number|null, at: number}} next
 * @returns {{cpuPercent: number|null, memoryBytes: number|null, memoryLimitBytes: number|null, memoryPeakBytes: number|null, cores: number|null,
 *            diskUsedBytes: number|null, diskTotalBytes: number|null, oomKills: number|null}}
 *   `cpuPercent` as the shed has it: 100 is one core busy, null until two samples are 2 s apart
 */
export function usageBetween(prev, next) {
  const elapsedMs = prev ? next.at - prev.at : 0;
  const busy = prev && elapsedMs >= 2000 && prev.cpuUsec !== null && next.cpuUsec !== null ? next.cpuUsec - prev.cpuUsec : null;
  return {
    cpuPercent: busy !== null && busy >= 0 ? Math.round((busy / 1000 / elapsedMs) * 1000) / 10 : null,
    memoryBytes: next.memoryBytes,
    memoryLimitBytes: next.memoryLimitBytes,
    memoryPeakBytes: next.memoryPeakBytes ?? null,
    cores: next.cores,
    diskUsedBytes: next.diskUsedBytes ?? null,
    diskTotalBytes: next.diskTotalBytes ?? null,
    oomKills: next.oomKills ?? null,
  };
}
