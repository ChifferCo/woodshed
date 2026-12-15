import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';

import { SILENT_TURN_MS, STARTING_MS, codexState, herdrState, qaState, stateReader, withHerdr } from './agentState.mjs';

const NOW = 10 * 60_000;
// claude at its prompt, between turns, as tmux and Herdr both read it (the mode footer under the box).
const CLAUDE_AT_PROMPT = ['╭───╮', '❯ ', '╰───╯', '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
const CODEX_WORKING = ['• Working (3s • esc to interrupt)', '', '› ', ''].join('\n');
const SHELL = 'woodshed@abc:/work/app$ ';
const input = (over = {}) => ({
  paneText: CLAUDE_AT_PROMPT, hook: null, interruptedAt: null, transcriptAt: null, openTools: 0, now: NOW, startedAt: 0,
  qaRunning: false, herdrStatus: null, ...over,
});
const hook = (state, event = state === 'done' ? 'Stop' : 'PreToolUse') => ({ state, event, at: NOW - 1000 });
// hc's status for its terminal: the agent's last OSC 7501 record (claude names itself claude-code).
const herdr = (state, app = 'claude-code') => ({ app, state });

test('Herdr\'s agent states are statusd\'s: idle and done are done, working is working, blocked needs a person', () => {
  assert.deepEqual(herdrState(input({ herdrStatus: herdr('idle') })), { state: 'done', source: 'herdr' });
  assert.deepEqual(herdrState(input({ herdrStatus: herdr('done') })), { state: 'done', source: 'herdr' });
  assert.deepEqual(herdrState(input({ herdrStatus: herdr('working') })), { state: 'working', source: 'herdr' });
  assert.deepEqual(herdrState(input({ herdrStatus: herdr('blocked') })), { state: 'needs-you', source: 'herdr' });
});

test('Herdr says nothing when no agent reported, or one said it failed', () => {
  assert.equal(herdrState(input({ herdrStatus: herdr('error') })), null, 'an error is not a person needed');
  assert.equal(herdrState(input({ herdrStatus: null })), null, 'a shell, or codex, which sends no records');
  assert.equal(herdrState(input({ herdrStatus: { app: 'claude-code' } })), null);
  assert.equal(herdrState(input({ herdrStatus: herdr('asleep') })), null, 'a word of a later agent\'s');
});

test('Herdr\'s reading wins unless the agent\'s own says more: a person needed, then work going on', () => {
  const own = (state) => ({ state, source: 'hook' });
  const fromHerdr = (state) => ({ state, source: 'herdr' });
  assert.deepEqual(withHerdr(fromHerdr('working'), own('done')), fromHerdr('working'), 'a turn Herdr sees going');
  assert.deepEqual(withHerdr(fromHerdr('needs-you'), own('working')), fromHerdr('needs-you'), 'a prompt Herdr knows');
  assert.deepEqual(withHerdr(fromHerdr('done'), own('done')), fromHerdr('done'));
  assert.deepEqual(withHerdr(fromHerdr('done'), own('needs-you')), own('needs-you'), 'a prompt Herdr does not know yet');
  assert.deepEqual(withHerdr(fromHerdr('done'), own('working')), own('working'), 'a background agent after claude\'s Stop');
  assert.deepEqual(withHerdr(null, own('starting')), own('starting'), 'no agent yet: the agent\'s own reader alone');
  assert.deepEqual(withHerdr(fromHerdr('done'), own('not-running')), fromHerdr('done'));
});

test('a session in tmux reads claude from its hooks and codex from its pane, as before Herdr', () => {
  const claude = stateReader({});
  assert.deepEqual(claude(input({ hook: hook('working') })), { state: 'working', source: 'hook' });
  assert.deepEqual(claude(input({ hook: hook('working'), herdrStatus: herdr('blocked') })), { state: 'working', source: 'hook' }, 'tmux never asks Herdr');
  const codex = stateReader({ codex: true });
  assert.deepEqual(codex(input({ paneText: CODEX_WORKING })), { state: 'working', source: 'pane' });
});

test('an agent in Herdr is read by Herdr first, with its own reader behind it', () => {
  const claude = stateReader({ terminal: 'herdr' });
  assert.deepEqual(claude(input({ hook: hook('done'), herdrStatus: herdr('blocked') })), { state: 'needs-you', source: 'herdr' });
  assert.deepEqual(claude(input({ hook: hook('working'), herdrStatus: herdr('working') })), { state: 'working', source: 'herdr' });
  assert.deepEqual(claude(input({ hook: hook('needs-you', 'PermissionRequest'), herdrStatus: herdr('idle') })), { state: 'needs-you', source: 'hook' });
  assert.deepEqual(claude(input({ hook: hook('done'), herdrStatus: herdr('error') })), { state: 'done', source: 'hook' });
  // claude still opening: a shell on screen, no hook, and nothing on the pane Herdr knows as an agent.
  assert.deepEqual(claude(input({ paneText: SHELL, now: STARTING_MS - 1 })), { state: 'starting', source: 'pane' });
  assert.deepEqual(claude(input({ paneText: SHELL, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
  // Esc ended the turn: claude's transcript says so, and Herdr sees it idle.
  const interrupted = input({ hook: hook('working'), interruptedAt: NOW - 500, herdrStatus: herdr('idle') });
  assert.deepEqual(claude(interrupted), { state: 'done', source: 'herdr' });
  const silent = input({ hook: { state: 'working', event: 'UserPromptSubmit', at: NOW - SILENT_TURN_MS - 1 }, herdrStatus: herdr('idle') });
  assert.deepEqual(claude(silent), { state: 'done', source: 'herdr' });

  const codex = stateReader({ codex: true, terminal: 'herdr' });
  assert.deepEqual(codex(input({ paneText: CODEX_WORKING, herdrStatus: herdr('blocked', 'codex') })), { state: 'needs-you', source: 'herdr' });
  assert.deepEqual(codex(input({ paneText: SHELL, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
});

test('claude in Herdr at its prompt with a background shell running is done, not working', () => {
  // Measured on Claude Code 2.1.346: its Stop hook says done, its record `working` with "1 shell still running", and its
  // screen shows its prompt, the footer saying `1 shell · ↓ to manage`.
  const record = { app: 'claude-code', state: 'working', msg: '1 shell still running' };
  const atPrompt = [...CLAUDE_AT_PROMPT.split('\n').slice(0, -1), '  ⏵⏵ auto mode on · 1 shell · ↓ to manage'].join('\n');
  const claude = stateReader({ terminal: 'herdr' });
  assert.deepEqual(claude(input({ paneText: atPrompt, hook: hook('done'), herdrStatus: record })), { state: 'done', source: 'hook' });
  // A turn going draws `esc to interrupt`: Herdr's working stands, whatever hook was last.
  const working = readFileSync(new URL('../shared/__fixtures__/pane-working.txt', import.meta.url), 'utf8');
  assert.deepEqual(claude(input({ paneText: working, hook: hook('done'), herdrStatus: record })), { state: 'working', source: 'herdr' });
  // A turn its hook says is going, and a done that came from the pane alone (no hook yet), are not claude's own done.
  assert.deepEqual(claude(input({ paneText: atPrompt, hook: hook('working'), herdrStatus: record })), { state: 'working', source: 'herdr' });
  assert.deepEqual(claude(input({ paneText: atPrompt, hook: null, herdrStatus: record })), { state: 'working', source: 'herdr' });
  // Only claude's reader reads it so: withHerdr alone, with no screen, keeps Herdr's working.
  assert.deepEqual(withHerdr({ state: 'working', source: 'herdr' }, { state: 'done', source: 'hook' }), { state: 'working', source: 'herdr' });
});

test('a QA run is read from its marker, whatever the terminal', () => {
  for (const terminal of ['tmux', 'herdr']) {
    const qa = stateReader({ qa: true, terminal });
    assert.deepEqual(qa(input({ qaRunning: true, herdrStatus: herdr('idle') })), { state: 'working', source: 'qa' });
    assert.deepEqual(qa(input({ qaRunning: false })), { state: 'done', source: 'qa' });
  }
  assert.deepEqual(qaState({ qaRunning: true }), { state: 'working', source: 'qa' });
});

test('codex with nothing on its pane is starting for its first minutes, then not running', () => {
  assert.deepEqual(codexState(input({ paneText: SHELL, now: 1000 })), { state: 'starting', source: 'pane' });
  assert.deepEqual(codexState(input({ paneText: SHELL, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
});

test('Grok Build: its hooks, its pane for an approval and before the first hook, and whether it runs at all', () => {
  const grok = stateReader({ agent: 'grok' });
  const pane = (name) => readFileSync(new URL(`../shared/__fixtures__/${name}`, import.meta.url), 'utf8');
  assert.deepEqual(grok(input({ paneText: SHELL, agentOpen: false, startedAt: NOW - 1000 })), { state: 'starting', source: 'pane' });
  assert.deepEqual(grok(input({ paneText: SHELL, agentOpen: false, startedAt: 0, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
  assert.deepEqual(grok(input({ paneText: pane('pane-grok-working.txt'), agentOpen: true })), { state: 'working', source: 'pane' });
  assert.deepEqual(grok(input({ paneText: pane('pane-grok-idle.txt'), agentOpen: true, hook: hook('working') })), { state: 'working', source: 'hook' });
  assert.deepEqual(grok(input({ paneText: pane('pane-grok-approval.txt'), agentOpen: true, hook: hook('working') })), { state: 'needs-you', source: 'pane' });
  // An earlier Grok's last hook, before this statusd started, says nothing.
  assert.deepEqual(grok(input({ paneText: 'grok', agentOpen: true, hook: hook('working'), startedAt: NOW })), { state: 'done', source: 'pane' });
});

test('OpenCode: its pane, while it runs', () => {
  const oc = stateReader({ agent: 'opencode' });
  const pane = (name) => readFileSync(new URL(`../shared/__fixtures__/${name}`, import.meta.url), 'utf8');
  assert.deepEqual(oc(input({ paneText: pane('pane-opencode-working.txt'), agentOpen: true })), { state: 'working', source: 'pane' });
  assert.deepEqual(oc(input({ paneText: pane('pane-opencode-approval.txt'), agentOpen: true })), { state: 'needs-you', source: 'pane' });
  assert.deepEqual(oc(input({ paneText: pane('pane-opencode-idle.txt'), agentOpen: true })), { state: 'done', source: 'pane' });
  assert.deepEqual(oc(input({ paneText: SHELL, agentOpen: false, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
});

test('Antigravity CLI: its screen first, its hooks where the screen says nothing, and whether it runs at all', () => {
  const agy = stateReader({ agent: 'antigravity' });
  const pane = (name) => readFileSync(new URL(`../shared/__fixtures__/${name}`, import.meta.url), 'utf8');
  assert.deepEqual(agy(input({ paneText: SHELL, agentOpen: false, startedAt: NOW - 1000 })), { state: 'starting', source: 'pane' });
  assert.deepEqual(agy(input({ paneText: SHELL, agentOpen: false, startedAt: 0, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' });
  assert.deepEqual(agy(input({ paneText: pane('pane-agy-working.txt'), agentOpen: true })), { state: 'working', source: 'pane' });
  assert.deepEqual(agy(input({ paneText: pane('pane-agy-idle.txt'), agentOpen: true })), { state: 'done', source: 'pane' });
  // Esc ends a turn with no hook, so the last one still says working: the screen at its prompt says it is done.
  assert.deepEqual(agy(input({ paneText: pane('pane-agy-idle.txt'), agentOpen: true, hook: hook('working') })), { state: 'done', source: 'pane' });
  // PreToolUse fires before the approval does, and the hook still says working under it.
  for (const name of ['approval-command', 'approval-create', 'approval-edit', 'question']) {
    assert.deepEqual(agy(input({ paneText: pane(`pane-agy-${name}.txt`), agentOpen: true, hook: hook('working') })), { state: 'needs-you', source: 'pane' }, name);
  }
  // A screen this cannot read (a trace in the scrollback, a dialog of its own): the hook's word, if it is this run's.
  assert.deepEqual(agy(input({ paneText: 'agy is drawing', agentOpen: true, hook: hook('working') })), { state: 'working', source: 'hook' });
  assert.deepEqual(agy(input({ paneText: 'agy is drawing', agentOpen: true, hook: hook('working'), startedAt: NOW })), { state: 'done', source: 'pane' });
});

// A message is taken once claude's transcript holds it: a slash command it runs itself (/compact, /model) fires no hook
// and may show no turn, and without this the next message waited out TAKEN_MS.
test('takenInRecord: a message or command of the person\'s recorded since the Enter, and nothing older', async () => {
  const { takenInRecord } = await import('./agentState.mjs');
  const sentAt = Date.parse('2026-12-11T10:00:00.000Z');
  const record = (at, content) => JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content } });
  const compact = '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>';
  assert.equal(takenInRecord({ text: record('2026-12-11T10:00:00.400Z', compact), partial: false }, sentAt), true);
  assert.equal(takenInRecord({ text: record('2026-12-11T10:00:01.000Z', 'Make it faster'), partial: false }, sentAt), true);
  // The previous turn's message, and claude's own bookkeeping after it, are not this one.
  const older = [record('2026-12-11T09:58:00.000Z', 'Earlier message'),
    JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: '2026-12-11T10:00:00.500Z' })].join('\n');
  assert.equal(takenInRecord({ text: older, partial: false }, sentAt), false);
  assert.equal(takenInRecord(null, sentAt), false);
  // The previous message, recorded a moment before this one was typed, is not this one.
  assert.equal(takenInRecord({ text: record('2026-12-11T09:59:59.500Z', 'Earlier message'), partial: false }, sentAt), false);
});

// A claude waiting on a dialog taller than its pane (shared/__fixtures__/pane-permission-mcp-tall-2.1.346.txt): the
// state the card, the pane bar and Chat's Needs you line read, after the lockdown's reopen as at any other time.
test('claude on a dialog whose top scrolled off needs its person, and is not exited', () => {
  const claude = stateReader({});
  const tall = readFileSync(new URL('../shared/__fixtures__/pane-permission-mcp-tall-2.1.346.txt', import.meta.url), 'utf8');
  // The reopened claude's hooks: SessionStart, the lockdown's message, the tool call, then its permission request.
  assert.deepEqual(claude(input({ paneText: tall, hook: hook('needs-you', 'PermissionRequest') })), { state: 'needs-you', source: 'hook' });
  // Once claude is on screen its hooks decide: PreToolUse comes 30 ms before PermissionRequest (hookState.mjs).
  assert.deepEqual(claude(input({ paneText: tall, hook: hook('working') })), { state: 'working', source: 'hook' }, 'on screen, not exited');
  assert.deepEqual(claude(input({ paneText: tall, hook: null, startedAt: 0, now: STARTING_MS + 1 })), { state: 'needs-you', source: 'pane' });
});

test('a screen that reads as no claude is exited only once claude is gone from its pane', () => {
  const claude = stateReader({});
  const unknown = 'something claude draws that no reader knows';
  assert.deepEqual(claude(input({ paneText: unknown, hook: hook('needs-you', 'PermissionRequest'), agentOpen: true })), { state: 'needs-you', source: 'hook' });
  assert.deepEqual(claude(input({ paneText: unknown, hook: hook('working'), agentOpen: true })), { state: 'working', source: 'hook' });
  // Its shell left behind: tmux names no agent, and the last hook of the claude that exited says nothing.
  assert.deepEqual(claude(input({ paneText: SHELL, hook: hook('needs-you', 'PermissionRequest'), agentOpen: false })), { state: 'not-running', source: 'pane' });
  assert.deepEqual(claude(input({ paneText: SHELL, hook: hook('working'), agentOpen: null })), { state: 'not-running', source: 'pane' }, 'not told: the screen decides, as before');
  assert.deepEqual(claude(input({ paneText: unknown, hook: null, agentOpen: true, now: STARTING_MS + 1 })), { state: 'not-running', source: 'pane' }, 'no hook to go on');
});
