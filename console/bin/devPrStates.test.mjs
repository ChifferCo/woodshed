// The dev console's made-up pull request states (devPrStates.mjs): the stand-in gh's answer reads, through the console's
// own reader (prChips.mjs describePr), as the kind of pull request each preset is named for; and the made-up broker
// lends exactly what is asked, so the console takes its token.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describePr } from '../prChips.mjs';
import { PRESETS, answerFor, startDevPrStates } from './devPrStates.mjs';

test('each preset reads as its kind of pull request, and a number the file lacks as none', () => {
  const states = Object.fromEntries(Object.keys(PRESETS).map((preset, i) => [100 + i, { title: preset, preset }]));
  const query = `query { repository { ${Object.keys(states).map((n) => `pr${n}: pullRequest(number: ${n}) { number }`).join(' ')} pr999: pullRequest(number: 999) { number } } }`;
  const { repository } = answerFor(query, states).data;
  assert.equal(repository.pr999, null);
  const read = Object.fromEntries(Object.values(repository).filter(Boolean).map((raw) => [raw.title, describePr(raw)]));
  assert.deepEqual(Object.fromEntries(Object.entries(read).map(([k, pr]) => [k, [pr.state, pr.review, pr.checks?.fail ?? null, pr.checks?.pending ?? null]])), {
    draft: ['draft', null, 0, 15],
    running: ['open', 'pending', 0, 15],
    failing: ['open', 'pending', 2, 0],
    changes: ['open', 'changes', 0, 0],
    approved: ['open', 'approved', 0, 0],
    merged: ['merged', null, null, null],
  });
});

test('the made-up broker lends a token for exactly what was asked', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-pr-states-'));
  const states = await startDevPrStates(dir);
  t.after(() => {
    states.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const res = await fetch(states.env.WOODSHED_GITHUB_BROKER_URL, { method: 'POST', body: JSON.stringify({ repo: 'a/b', permissions: { pull_requests: 'read' } }) });
  const answer = await res.json();
  assert.deepEqual(answer.permissions, { pull_requests: 'read' });
  assert.ok(Date.parse(answer.expiresAt) > Date.now());
  assert.ok(JSON.parse(fs.readFileSync(states.statesFile, 'utf8'))['26340'], 'the file starts with the made-up sessions\' pull requests');
});
