// The same working set as the console's meter (usage.mjs). free and /proc/meminfo can describe the host.
import fs from 'node:fs';
import { isMain } from '../shared/isMain.mjs';
import { readUsage } from './usage.mjs';

export const memoryMarker = (stateFile) => stateFile + '.memory-warning';
const marker = memoryMarker(process.env.WOODSHED_CLAUDE_STATE_FILE || '/tmp/woodshed');
const size = (bytes) => bytes >= 1024 ** 3 ? `${+(bytes / 1024 ** 3).toFixed(2)} GiB` : `${Math.round(bytes / 1024 ** 2)} MiB`;

export function memoryText({ memoryBytes: used, memoryLimitBytes: limit }) {
  if (!Number.isFinite(limit) || limit <= 0) return 'No finite session memory limit reported by the cgroup.';
  const usage = Number.isFinite(used) ? ` About ${size(used)} used, ${size(Math.max(0, limit - used))} remaining.` : '';
  return `Session memory limit is ${size(limit)}.${usage}`;
}

function clearWarning(file) {
  try { fs.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
}

// A tool finishing and statusd seeing the agent idle can race. Only one may claim the warning.
// Re-arm below 80% so a job hovering around the console's 90% threshold gets just one message.
export function memoryWarning(sample, { file = marker, extraMarkers = [] } = {}) {
  const { memoryBytes: used, memoryLimitBytes: limit } = sample;
  if (!Number.isFinite(used) || used < 0 || !Number.isFinite(limit) || limit <= 0) return null;
  if (used / limit < 0.8) {
    // An extra agent may make no tool calls while memory recovers. The daemon sees recovery for all of them.
    for (const path of [file, ...extraMarkers]) if (fs.existsSync(path)) clearWarning(path);
  }
  if (used / limit < 0.9 || fs.existsSync(file)) return null;
  return {
    text: `[Woodshed] watch your memory! ${memoryText(sample)} free -h can show host memory. Avoid starting more heavy jobs, reduce parallelism and stop only your own unused processes.`,
    release: () => clearWarning(file),
    claim() {
      try {
        fs.writeFileSync(file, '', { flag: 'wx' });
        return true;
      } catch (err) {
        if (err.code === 'EEXIST') return false;
        throw err;
      }
    },
  };
}

// Give a working agent context with a tool result, without an Enter that might answer a permission dialog.
export async function warnAfterTool() {
  if (process.env.SESSION_MODE || process.env.WOODSHED_ORCHESTRATOR === '1') return;
  try {
    const warning = memoryWarning(await readUsage(process.env.WOODSHED_CGROUP_ROOT || undefined));
    if (warning?.claim()) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: warning.text } }));
  } catch (err) {
    // A failed memory check must not fail the tool hook or put diagnostics in the model's context.
    console.warn('memory: tool warning unavailable', err.code ?? 'unknown error');
  }
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === 'hook') {
    process.stdin.resume();
    await warnAfterTool();
  } else {
    const sample = await readUsage(process.env.WOODSHED_CGROUP_ROOT || undefined);
    console.log(memoryText(process.argv[2] === 'limit' ? { memoryLimitBytes: sample.memoryLimitBytes } : sample));
  }
}
