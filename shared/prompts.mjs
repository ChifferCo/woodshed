// The prompts Woodshed's own agents start from, and what may replace them. Each is a text file in this repo (the
// session's rules, the Slack question's, the code review's, QA's plan, test and rubric); an installation's admins may
// replace any of them for everyone, and a person may replace the coding session rules for their own private sessions
// (console/promptOverrides.mjs keeps the texts, the session API hands them out, and each consumer reads `<id>` from the
// prompts folder before it reads the built-in file: session/entrypoint.sh, shared/qa/qa.mjs, shared/codeReview).
//
// An override replaces the whole built-in text, so it keeps the `{{NAME}}` placeholders it still wants filled in:
// the same ones the built-in has, never a new one, since nothing would fill it. Pure but for reading the built-in files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialShape } from './repoSettings.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The most a replaced prompt may hold: the largest built-in is 14 KB, and a secret in the store holds 64 KB. */
export const PROMPT_MAX_BYTES = 48 * 1024;

/**
 * `sessions` says whose sessions read it: `coding` (shared and My Woodshed), `ask` (a question from Slack), `review`
 * (a review session) and `qa` (a QA session). `personal` says whether a person may replace it for themselves: only
 * where the session is their own and nothing gates on it. A review's verdict is the pull request's approval and QA's
 * a check on it, so an author cannot soften either for their own pull request.
 */
export const PROMPTS = Object.freeze([
  { id: 'session-rules', title: 'Coding session rules', file: 'session/prompt.md', sessions: 'coding', personal: true,
    about: 'Woodshed\'s own rules at the top of a coding session\'s system prompt: the branch, the pull request, what to prove. The project\'s rules, its notes and the instructions for the repo follow it.' },
  { id: 'ask-rules', title: 'Slack question rules', file: 'session/ask.md', sessions: 'ask', personal: false,
    about: 'The rules of a read-only session that answers a question asked in Slack.' },
  { id: 'review', title: 'Code review', file: 'shared/codeReview/prompt.txt', sessions: 'review', personal: false,
    about: 'What a review session is told to do, how it reaches a verdict and how it rates merge risk. The repo\'s own review instructions come in through it.' },
  { id: 'qa-plan', title: 'QA: plan', file: 'shared/qa/plan.txt', sessions: 'qa', personal: false,
    about: 'The first QA pass: reads the pull request and writes the test plan.' },
  { id: 'qa-test', title: 'QA: test', file: 'shared/qa/test.txt', sessions: 'qa', personal: false,
    about: 'The second QA pass: runs the plan against the app and writes the report.' },
  { id: 'qa-rubric', title: 'QA: rubric', file: 'shared/qa/rubric.txt', sessions: 'qa', personal: false,
    about: 'What counts as a pass, a failure and an edge case, read by both QA passes.' },
]);

export const PROMPT_IDS = Object.freeze(PROMPTS.map((p) => p.id));
const byId = new Map(PROMPTS.map((p) => [p.id, p]));

export const promptNamed = (id) => (typeof id === 'string' ? byId.get(id) ?? null : null);

/** @returns {string[]}  the ids a session of that kind (`coding`, `ask`, `review`, `qa`) reads */
export const promptIdsFor = (sessions) => PROMPTS.filter((p) => p.sessions === sessions).map((p) => p.id);

/** @returns {string|null}  the built-in text, or null where this install does not carry the file */
export function builtinPrompt(id, root = ROOT) {
  const prompt = promptNamed(id);
  if (!prompt) return null;
  try {
    return fs.readFileSync(path.join(root, prompt.file), 'utf8');
  } catch {
    return null;
  }
}

/** @returns {string[]}  the `{{NAME}}` placeholders a text holds, once each, in the order they first appear */
export function placeholdersOf(text) {
  return [...new Set(String(text ?? '').match(/\{\{[A-Z_]+\}\}/g) ?? [])];
}

/**
 * Why a text cannot replace the prompt, or null: too long, a placeholder the built-in does not have (nothing would fill
 * it), or what looks like a credential, since an agent reads it and may quote it in a pull request.
 * @param {string} id
 * @param {string} text
 * @returns {string|null}
 */
export function promptProblem(id, text, root = ROOT) {
  const prompt = promptNamed(id);
  if (!prompt) return `there is no prompt called ${String(id).slice(0, 40)}`;
  const bytes = Buffer.byteLength(String(text));
  if (bytes > PROMPT_MAX_BYTES) return `A prompt is at most ${PROMPT_MAX_BYTES / 1024} KB (this is ${Math.ceil(bytes / 1024)} KB)`;
  const found = credentialShape(text);
  if (found) return `A prompt is read by an agent and may be quoted in a pull request: this looks like ${found}`;
  const known = placeholdersOf(builtinPrompt(id, root));
  const unknown = placeholdersOf(text).filter((name) => !known.includes(name));
  if (unknown.length) return `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not filled in by Woodshed for this prompt${known.length ? ` (it fills ${known.join(', ')})` : ' (it fills none)'}`;
  return null;
}

/**
 * The prompt a consumer reads: the override the session was handed when `dir` holds one, else the built-in.
 * `dir/<id>.txt` is written by the session's start from the console's answer (session/entrypoint.sh, fetchPrompts).
 */
export function readPrompt(id, { dir = process.env.WOODSHED_PROMPTS_DIR, root = ROOT } = {}) {
  if (dir && promptNamed(id)) {
    try {
      const text = fs.readFileSync(path.join(dir, `${id}.txt`), 'utf8');
      if (text.trim()) return text;
    } catch { /* none handed out */ }
  }
  const text = builtinPrompt(id, root);
  if (text === null) throw new Error(`the built-in prompt ${id} is missing`);
  return text;
}
