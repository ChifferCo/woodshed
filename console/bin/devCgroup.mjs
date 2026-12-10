// A stand-in cgroup for a made-up session of the dev console, which runs on this machine with no container of its own:
// a folder with the files statusd reads a session's cgroup by (session/usage.mjs), kept current from the processes
// under the session's tmux server, and a stand-in of the kernel's out-of-memory killer. When what they hold together
// goes past the limit, it kills the biggest of them with SIGKILL and counts it in memory.events' oom_kill, as the
// kernel does in a session's container. statusd reads it through WOODSHED_CGROUP_ROOT.
//
// Memory is each process's resident set from /proc (VmRSS), which is what the kernel charges for anonymous memory; the
// file cache is left out, as statusd leaves out inactive_file. Linux only: elsewhere it reports nothing.

import fs from 'node:fs';
import path from 'node:path';

const EVERY_MS = 200;

function readProc(pid, file) {
  try {
    return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8');
  } catch {
    return null;
  }
}

/** @returns {Map<number, number>}  each process's parent, for every process this machine shows */
function parents() {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync('/proc');
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const stat = readProc(name, 'stat');
    // The command name may hold spaces and parentheses: the fields after its closing one are fixed.
    const after = stat?.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (after) out.set(Number(name), Number(after[1]));
  }
  return out;
}

/** @returns {number[]}  the roots and every process under them */
export function treeOf(roots, parentOf) {
  const children = new Map();
  for (const [pid, ppid] of parentOf) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const seen = new Set();
  const todo = [...roots];
  while (todo.length) {
    const pid = todo.pop();
    if (seen.has(pid) || !parentOf.has(pid)) continue;
    seen.add(pid);
    todo.push(...(children.get(pid) ?? []));
  }
  return [...seen];
}

function rssBytes(pid) {
  const kb = /^VmRSS:\s+(\d+) kB/m.exec(readProc(pid, 'status') ?? '')?.[1];
  return kb ? Number(kb) * 1024 : 0;
}

/**
 * @param {{dir: string, limitBytes: number, roots: () => number[], spare?: () => number[]}} opts  `roots`: the
 *   processes whose trees are the session; `spare`: ones never killed (its statusd, whose death is the container's)
 * @returns {{dir: string, close: () => void, kills: () => number}}
 */
export function startDevCgroup({ dir, limitBytes, roots, spare = () => [] }) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  let peak = 0;
  let kills = 0;
  let maxHits = 0;
  let cpuUsec = 0;
  write('memory.max', String(limitBytes));
  write('cpu.max', '200000 100000');
  write('memory.stat', 'anon 0\ninactive_file 0\n');
  const events = () => write('memory.events', `low 0\nhigh 0\nmax ${maxHits}\noom ${kills}\noom_kill ${kills}\noom_group_kill 0\n`);
  function sample() {
    const pids = treeOf(roots().filter(Boolean), parents());
    const sizes = pids.map((pid) => ({ pid, bytes: rssBytes(pid) }));
    let used = sizes.reduce((sum, x) => sum + x.bytes, 0);
    if (used > limitBytes) {
      maxHits += 1;
      // The kernel picks the biggest: here too, among those it may kill.
      const spared = new Set(spare());
      const victim = sizes.filter((x) => !spared.has(x.pid)).sort((a, b) => b.bytes - a.bytes)[0];
      if (victim) {
        try {
          process.kill(victim.pid, 'SIGKILL');
          kills += 1;
          used -= victim.bytes;
          console.log('dev cgroup: killed for memory', { pid: victim.pid, mb: Math.round(victim.bytes / 1024 / 1024), limitMb: Math.round(limitBytes / 1024 / 1024), kills });
        } catch {
          // Gone already.
        }
      }
    }
    peak = Math.max(peak, used);
    cpuUsec += EVERY_MS * 100;
    write('memory.current', String(used));
    write('memory.peak', String(peak));
    write('cpu.stat', `usage_usec ${cpuUsec}\n`);
    events();
  }
  events();
  sample();
  const timer = setInterval(sample, EVERY_MS);
  timer.unref?.();
  return {
    dir,
    kills: () => kills,
    close() {
      clearInterval(timer);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
