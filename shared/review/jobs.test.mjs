// node --test review/jobs.test.mjs
//
// The memory budget: two `claude` children, one for background work (the analysis, the Q&A) and one for what someone is
// waiting on (an explain, a chat turn), and a third only where there is memory for the Q&A beside the analysis. Counted per kind, each new kind was a third process beside them,
// about 400 MB that the box's sessions and apps were counting on.
//
// `claude` here is a stand-in that sleeps, found first on the PATH: this is about how many run at once, not what any
// of them says, so nothing a model returns is faked.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-jobs-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
process.env.WOODSHED_REVIEWS = path.join(dir, 'reviews');

/** Runs `check` with a `claude` that sleeps, then stops every job it started, those the stops launch included. */
async function withSleepers(session, check) {
  const { startJob, jobCounts, cancelJobsForSession } = await import('./jobs.mjs');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  const start = (kind, opts) => {
    const started = startJob({ kind, session, argv: ['-p', 'x'], cwd: dir, log: () => {}, ...opts });
    assert.equal(started.ok, true, kind);
    return started.job;
  };
  try {
    await check({ start, jobCounts });
  } finally {
    for (let n = jobCounts(); n.running + n.queued; n = jobCounts()) {
      cancelJobsForSession(session);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    process.env.PATH = oldPath;
  }
}

for (const [why, memoryRoom] of [
  ['little memory is left', () => 1024 ** 3],
  ['nothing says how much is left', undefined],
  ['the reading fails', () => { throw new Error('no cgroup'); }],
]) {
  test(`the Q&A waits for the analysis when ${why}, and the chat for an explain, so two claude run at most`, () => withSleepers('claude-1b1b1b1b', ({ start, jobCounts }) => {
    const started = Object.fromEntries(['analysis', 'explain', 'qa', 'chat'].map((kind) => [kind, start(kind, { memoryRoom })]));
    assert.deepEqual(jobCounts(), { running: 2, queued: 2 });
    assert.equal(started.analysis.phase, 'running');
    assert.equal(started.explain.phase, 'running');
    assert.equal(started.qa.phase, 'queued', 'the Q&A waits for the analysis');
    assert.equal(started.chat.phase, 'queued', 'a chat turn waits for the explain, not for the Q&A');
  }));
}

test('with memory to spare the Q&A runs beside the analysis, one of each at most', () => withSleepers('claude-2b2b2b2b', ({ start, jobCounts }) => {
  const memoryRoom = () => 8 * 1024 ** 3;
  assert.equal(start('analysis', { memoryRoom }).phase, 'running');
  assert.equal(start('qa', { memoryRoom }).phase, 'running');
  assert.equal(start('qa', { memoryRoom }).phase, 'queued', 'a second Q&A waits for the first');
  assert.equal(start('analysis', { memoryRoom }).phase, 'queued', 'and a second analysis for the first');
  assert.deepEqual(jobCounts(), { running: 2, queued: 2 });
}));

test('a job queued for memory starts once the one it waited for ends, and brings the next with it', () => withSleepers('claude-3b3b3b3b', async ({ start }) => {
  let room = 0;
  const memoryRoom = () => room;
  const first = start('analysis', { memoryRoom });
  const waiting = [start('analysis', { memoryRoom }), start('qa', { memoryRoom })];
  assert.deepEqual(waiting.map((j) => j.phase), ['queued', 'queued']);
  room = 8 * 1024 ** 3;
  first.child.kill();
  await first.done;
  assert.deepEqual(waiting.map((j) => j.phase), ['running', 'running']);
}));

test('a Codex review uses the selected model and reads the final answer from JSONL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-codex-test-'));
  const oldPath = process.env.PATH;
  try {
    fs.writeFileSync(path.join(dir, 'codex'), `#!/bin/sh
model=
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--model" ]; then shift; model=$1; fi
  shift
done
grep -q 'Explain the change' || exit 1
printf '{"type":"item.completed","item":{"type":"agent_message","text":"Answer from %s"}}\\n' "$model"
printf '{"type":"turn.completed"}\\n'
`, { mode: 0o755 });
    process.env.PATH = `${dir}:${oldPath}`;
    const { startJob } = await import('./jobs.mjs');
    const { extractAnswer } = await import('./explain.mjs');
    const started = startJob({
      kind: 'chat', session: 'claude-c0de5e55', cwd: dir, argv: ['-p', 'Explain the change'],
      agent: 'codex', model: 'test-codex-model', log: () => {},
    });
    assert.equal(started.ok, true);
    const job = await started.job.done;
    assert.equal(extractAnswer(job).text, 'Answer from test-codex-model');
    assert.equal(fs.existsSync(job.scratch), false);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
