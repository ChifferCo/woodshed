import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { memoryText, memoryWarning } from './memory.mjs';

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one warning at 90%, even when a hook and statusd race, until below 80%', (t) => {
  const marker = path.join(temporary(t), 'warning');
  const check = (memoryBytes, memoryLimitBytes = 100) => memoryWarning({ memoryBytes, memoryLimitBytes }, { file: marker });
  for (const limit of [null, 0, NaN, Infinity]) assert.equal(check(99, limit), null);
  assert.equal(check(89), null);
  const hook = check(90);
  const idle = check(91);
  assert.equal(hook.claim(), true);
  assert.equal(idle.claim(), false);
  for (const used of [100, null, NaN, 80, 91]) assert.equal(check(used), null);
  assert.equal(check(79), null);
  assert.equal(check(95).claim(), true);
  assert.match(memoryText({ memoryLimitBytes: null }), /No finite/);
});

test('the rules and both tool hooks use the session limit and leave out inactive file cache', (t) => {
  const dir = temporary(t);
  const GiB = 1024 ** 3;
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), String(value));
  write('cpu.stat', 'usage_usec 10');
  write('memory.max', 9 * GiB);
  write('memory.current', 8.5 * GiB);
  write('memory.stat', `inactive_file ${GiB}`);
  const run = (arg, mode = '') => execFileSync(process.execPath, [path.join(import.meta.dirname, 'memory.mjs'), arg], {
    encoding: 'utf8', input: '{}', env: { WOODSHED_CGROUP_ROOT: dir, WOODSHED_CLAUDE_STATE_FILE: path.join(dir, 'state'), SESSION_MODE: mode },
  }).trim();
  assert.equal(run('limit'), 'Session memory limit is 9 GiB.');
  assert.equal(run('hook'), '');
  write('memory.stat', 'inactive_file 0');
  for (const mode of ['ask', 'review', 'qa']) assert.equal(run('hook', mode), '');
  const { hookSpecificOutput } = JSON.parse(run('hook'));
  assert.equal(hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(hookSpecificOutput.additionalContext, /watch your memory! Session memory limit is 9 GiB. About 8.5 GiB used, 512 MiB remaining/);
  assert.equal(run('hook'), '');
  const config = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'codexHooks.json')));
  assert.ok(config.hooks.PostToolUse.some(group => group.hooks.some(h => h.command === 'node /opt/woodshed/session/memory.mjs hook')));
  const claude = (extra = {}) => execFileSync(process.execPath, [path.join(import.meta.dirname, 'hookState.mjs')], {
    encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PostToolUse', ...extra }),
    env: { WOODSHED_CGROUP_ROOT: dir, WOODSHED_CLAUDE_STATE_FILE: path.join(dir, 'claude') },
  }).trim();
  assert.equal(claude({ agent_id: 'subagent' }), '');
  assert.deepEqual(JSON.parse(claude()), { hookSpecificOutput });
  assert.equal(claude(), '');
});

test('an unavailable warning marker leaves the tool hook successful and stdout empty', (t) => {
  const root = temporary(t);
  fs.writeFileSync(path.join(root, 'cpu.stat'), 'usage_usec 0');
  fs.writeFileSync(path.join(root, 'memory.max'), '100');
  fs.writeFileSync(path.join(root, 'memory.current'), '95');
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname, 'memory.mjs'), 'hook'], {
    input: '{}', encoding: 'utf8',
    env: { WOODSHED_CGROUP_ROOT: root, WOODSHED_CLAUDE_STATE_FILE: path.join(root, 'missing', 'state') },
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /tool warning unavailable ENOENT/);
});
