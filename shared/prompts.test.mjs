import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROMPTS, PROMPT_MAX_BYTES, builtinPrompt, placeholdersOf, promptIdsFor, promptProblem, readPrompt } from './prompts.mjs';
import { promptFor, writePrompts } from './qa/qa.mjs';
import { reviewPrompt } from './codeReview/codeReview.mjs';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-prompts-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('every prompt names a built-in file this repo carries, and only the coding rules may be a person\'s own', () => {
  for (const p of PROMPTS) assert.ok(builtinPrompt(p.id)?.trim(), `${p.id}: ${p.file}`);
  assert.deepEqual(PROMPTS.filter((p) => p.personal).map((p) => p.id), ['session-rules']);
  assert.deepEqual(promptIdsFor('qa'), ['qa-plan', 'qa-test', 'qa-rubric']);
  assert.equal(builtinPrompt('nothing'), null);
});

test('a replacement may keep the built-in\'s placeholders and no others, and holds no credential', () => {
  assert.deepEqual(placeholdersOf('{{BASE}} and {{BASE}} and {{APP_URL}} {{x}}'), ['{{BASE}}', '{{APP_URL}}']);
  assert.equal(promptProblem('qa-plan', 'Test {{APP_URL}} against {{BASE}}.'), null);
  assert.equal(promptProblem('qa-rubric', 'No placeholders at all.'), null);
  assert.match(promptProblem('qa-rubric', 'Use {{BASE}}'), /\{\{BASE\}\} is not filled in .* \(it fills none\)/);
  assert.match(promptProblem('qa-plan', '{{NOPE}} {{ALSO}}'), /\{\{NOPE\}\}, \{\{ALSO\}\} are not filled in .* \(it fills \{\{APP_URL\}\}, \{\{BASE\}\}, \{\{RUBRIC\}\}\)/);
  assert.match(promptProblem('qa-plan', 'key sk-ant-abcdefgh12345'), /looks like an Anthropic key/);
  assert.doesNotMatch(promptProblem('qa-plan', 'key sk-ant-abcdefgh12345'), /sk-ant/);
  assert.match(promptProblem('qa-plan', 'x'.repeat(PROMPT_MAX_BYTES + 1)), /at most 48 KB/);
  assert.match(promptProblem('nothing', 'x'), /no prompt called nothing/);
});

test('readPrompt reads the handed-out text before the built-in, and ignores a blank or absent one', (t) => {
  const dir = tmp(t);
  assert.equal(readPrompt('qa-rubric', { dir }), builtinPrompt('qa-rubric'));
  fs.writeFileSync(path.join(dir, 'qa-rubric.txt'), '   \n');
  assert.equal(readPrompt('qa-rubric', { dir }), builtinPrompt('qa-rubric'));
  fs.writeFileSync(path.join(dir, 'qa-rubric.txt'), 'Our rubric');
  assert.equal(readPrompt('qa-rubric', { dir }), 'Our rubric');
  assert.equal(readPrompt('qa-rubric', { dir: undefined }), builtinPrompt('qa-rubric'));
  assert.throws(() => readPrompt('qa-rubric', { dir: undefined, root: dir }), /the built-in prompt qa-rubric is missing/, 'a file that is gone is not papered over');
  // A name outside the list never reaches the folder.
  fs.writeFileSync(path.join(dir, 'other.txt'), 'x');
  assert.throws(() => readPrompt('other', { dir }));
});

test('QA and the review build their prompts from the replaced text in the session\'s prompts folder', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'qa-plan.txt'), 'PLAN {{APP_URL}} vs {{BASE}} per {{RUBRIC}}');
  fs.writeFileSync(path.join(dir, 'qa-rubric.txt'), 'OUR RUBRIC');
  fs.writeFileSync(path.join(dir, 'review.txt'), 'REVIEW #{{PR}} at {{HEAD_SHA}} in {{DIR}} by {{AGENT}}');
  const saved = process.env.WOODSHED_PROMPTS_DIR;
  process.env.WOODSHED_PROMPTS_DIR = dir;
  t.after(() => { if (saved === undefined) delete process.env.WOODSHED_PROMPTS_DIR; else process.env.WOODSHED_PROMPTS_DIR = saved; });
  assert.equal(promptFor({ kind: 'plan', appUrl: 'http://app', base: 'main', rubric: '/r.md', notes: null }).split('\n')[0], 'PLAN http://app vs main per /r.md');
  // The test pass has no replacement: the built-in, filled in as ever.
  assert.match(promptFor({ kind: 'test', appUrl: 'http://app', base: 'main', rubric: '/r.md', notes: null }), /http:\/\/app/);
  const out = path.join(dir, 'out');
  writePrompts({ dir: out, appUrl: 'http://app', base: 'main', notes: null });
  assert.equal(fs.readFileSync(path.join(out, 'rubric.md'), 'utf8'), 'OUR RUBRIC');
  assert.equal(reviewPrompt({ dir: '/d', pr: 7, head: 'abc', server: 's', repo: 'o/r' }), 'REVIEW #7 at abc in /d by Claude');
});
