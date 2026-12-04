import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPTS, builtinPrompt, promptIdsFor } from '../shared/prompts.mjs';

// Repository-level: the prompts live in session/ and shared/, so this needs the whole checkout (shared/prompts.test.mjs
// runs with shared/ alone).
test('every prompt names a built-in file this repo carries, and only the coding rules may be a person\'s own', () => {
  for (const p of PROMPTS) assert.ok(builtinPrompt(p.id)?.trim(), `${p.id}: ${p.file}`);
  assert.deepEqual(PROMPTS.filter((p) => p.personal).map((p) => p.id), ['session-rules']);
  assert.deepEqual(promptIdsFor('qa'), ['qa-plan', 'qa-test', 'qa-rubric']);
  assert.equal(builtinPrompt('nothing'), null);
});
