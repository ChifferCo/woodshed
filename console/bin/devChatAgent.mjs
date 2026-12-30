// A stand-in agent for the dev console's chat sessions (devChatSession.mjs), run in the tmux pane where a session runs
// claude or codex. It writes the agent's own record of the conversation, as the real one does: codex's rollout
// ($CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl) or claude's transcript (~/.claude/projects/<repo>/<id>.jsonl),
// and draws what statusd reads a codex pane by (session/codexState.mjs): `esc to interrupt` while it works, `Would you
// like to run` while it asks, and the `› ` composer once its turn is over.
// A message is typed in and Enter ends it. It answers each with a turn of a few tool calls and a reply: a read, the
// tests, an edit of one line (codex's apply_patch, claude's Edit with its result's hunk), and a new file (a patch in
// codex 0.167's exec script, claude's Write), each turn's its own, for the Chat's per-turn diffs. A message that
// says "fail" has a tool call fail, one that says "memory" runs a real process that allocates until the stand-in
// cgroup kills it (runOutOfMemory, devCgroup.mjs), "nearly" and "memory" one that holds just under the limit, and one that says "background" ends its turn with a test run still going, one that says "question" ends it on a question, "remark" on a question with a remark after it, "rhetorical" on one it answers itself, and one that says "ask" waits on an approval first: ↑/↓ and Enter in the TUI tab,
// y or n, or the Chat tab's Approve and Deny (session/panePrompt.mjs reads it as it reads codex's). Esc stops the turn.
// For claude, "ask" draws claude's own permission dialog as Claude Code 2.1.341 draws it (its key hint ends `esc to
// cancel`: shared/__fixtures__/pane-permission-bash-2.1.341.txt), "ask" and "mcp" an MCP tool's dialog as Claude Code
// 2.1.346 draws it under an ask rule, taller than the pane so its top scrolls off
// (shared/__fixtures__/pane-permission-mcp-tall-2.1.346-whole.txt), "plan" has it write a plan (ExitPlanMode) and wait on
// its plan approval (shared/__fixtures__/pane-plan-approval.txt: Esc keeps it planning, rows 1 and 2 go ahead),
// "question" has it ask claude's AskUserQuestion, one question of three options, in claude's own picker
// (shared/__fixtures__/claudePicker.mjs): the Chat tab's open question card, whose picks statusd types into it, and
// "/compact" compacts the conversation as claude does: a compact_boundary record, then the summary filed as the
// person's message, in the same transcript.
// The approval is a stand-in: its words are codex 0.167's own (its title and options, from the strings in the codex
// binary: `Would you like to run the following command?`, `Yes, just this once`, `Yes, and don't ask again for this
// command in this session`, `No, and tell Codex what to do differently`, `Press enter to confirm or esc to cancel`), and
// its layout (the `›` on the highlighted row, the numbers, each option's key after it) is how codex's list draws them,
// as far as could be told without a signed-in codex to capture.
// For Grok Build (`grok`) it appends ACP updates to ~/.grok/sessions/<repo, URL-encoded>/<id>/updates.jsonl, and for
// OpenCode (`opencode`) it writes OpenCode 1.19's SQLite database (~/.local/share/opencode/opencode.db: its session,
// message and part tables), each as session/sessionTranscript.mjs reads them; for both, <record dir> is the home. Their
// screens are drawn after each agent's own words as their source and docs give them (no signed-in Grok Build or OpenCode
// was captured): OpenCode's `esc interrupt` footer and `△ Permission required` panel with `Allow once  Allow always
// Reject`, Grok Build's `Allow …?` with its numbered options and ctrl+c to cancel a turn.
// Usage: node devChatAgent.mjs codex|claude|grok|opencode <record dir> <repo dir> [flags]
// Of the flags an agent started beside the session's (session/agents.mjs) is given, it reads claude's --session-id, which
// names its transcript as claude's does; codex's rollout is held open while it runs, as codex's is, which is how
// agents.mjs finds a codex's own.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createPicker } from '../../shared/__fixtures__/claudePicker.mjs';

const [format, dir, repo, ...flags] = process.argv.slice(2);
// How far back the seeded conversation is written: yesterday, this morning, then a few minutes ago, so Chat draws its
// day and pause lines over it. What the pane writes as it runs is now.
let backdate = 0;
const nowMs = () => Date.now() - backdate;
const now = () => new Date(nowMs()).toISOString();
const named = flags.indexOf('--session-id');
const id = named !== -1 && /^[0-9a-f-]{36}$/.test(flags[named + 1] ?? '') ? flags[named + 1] : crypto.randomUUID();
let file;
let oc = null;
if (format === 'grok') {
  // Grok Build's folder for a checkout: its path as Rust's urlencoding encodes it (sessionTranscript.mjs, grokFolderName).
  const folder = [...Buffer.from(repo, 'utf8')].map((b) => (/[A-Za-z0-9\-_.~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`)).join('');
  const own = path.join(dir, '.grok', 'sessions', folder, id);
  fs.mkdirSync(own, { recursive: true });
  file = path.join(own, 'updates.jsonl');
} else if (format === 'opencode') {
  // node:sqlite warns that it is experimental as it loads: not on the pane's screen.
  const emit = process.emitWarning;
  process.emitWarning = (warning, ...rest) => (/SQLite/i.test(String(warning)) ? undefined : emit.call(process, warning, ...rest));
  const { DatabaseSync } = await import('node:sqlite');
  process.emitWarning = emit;
  const dbFile = process.env.OPENCODE_DB || path.join(dir, '.local', 'share', 'opencode', 'opencode.db');
  const dbDir = path.dirname(dbFile);
  fs.mkdirSync(dbDir, { recursive: true });
  const db = new DatabaseSync(dbFile);
  // OpenCode's own journal mode: readers (statusd) never wait on its writes.
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT,
      time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);`);
  const sessionId = `ses_${id.replace(/-/g, '')}`;
  db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?)').run(sessionId, 'dev', null, repo, 'stand-in', Date.now(), Date.now(), null);
  let n = 0;
  // Ids that sort in the order written, as OpenCode's own do.
  const next = (prefix) => `${prefix}_${String(Date.now()).padStart(15, '0')}${String(++n).padStart(6, '0')}`;
  oc = { db, sessionId, next, message: null };
} else if (format === 'codex') {
  const d = new Date();
  const day = path.join(dir, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  fs.mkdirSync(day, { recursive: true });
  file = path.join(day, `rollout-${d.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
} else {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, `${id}.jsonl`);
}
// codex keeps its rollout open; claude and Grok Build append to theirs.
const held = format === 'codex' ? fs.openSync(file, 'a') : null;
const write = (record) => (held !== null ? fs.writeSync(held, `${JSON.stringify(record)}\n`) : fs.appendFileSync(file, `${JSON.stringify(record)}\n`));
// A Grok Build update, in its envelope.
const update = (u) => write({ timestamp: nowMs() / 1000, method: 'session/update', params: { sessionId: id, update: u } });
// OpenCode's rows: a message, a part of the newest one, and the session's last change.
function ocMessage(role, extra = {}) {
  const t = nowMs();
  oc.message = oc.next('msg');
  oc.db.prepare('INSERT INTO message VALUES (?,?,?,?,?)').run(oc.message, oc.sessionId, t, t, JSON.stringify({ role, time: { created: t }, ...extra }));
  oc.db.prepare('UPDATE session SET time_updated = ? WHERE id = ?').run(t, oc.sessionId);
}
function ocPart(data) {
  if (!oc.message) ocMessage('assistant');
  const t = nowMs();
  oc.db.prepare('INSERT INTO part VALUES (?,?,?,?,?,?)').run(oc.next('prt'), oc.message, oc.sessionId, t, t, JSON.stringify(data));
  oc.db.prepare('UPDATE session SET time_updated = ? WHERE id = ?').run(t, oc.sessionId);
}

// ---- One record line for each thing said or run, in the agent's own shape.
let call = 0;
function said(role, text) {
  if (format === 'grok') {
    // In chunks, as the agent streams them: the Chat joins them.
    const half = Math.ceil(text.length / 2);
    for (const chunk of [text.slice(0, half), text.slice(half)]) if (chunk) update({ sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: chunk } });
  } else if (format === 'opencode') {
    if (role === 'user' || !oc.message) ocMessage(role);
    ocPart({ type: 'text', text, time: { start: nowMs(), end: nowMs() } });
    // The person's next message starts the agent's reply in a message of its own.
    if (role === 'user') oc.message = null;
  } else if (format === 'codex') {
    write({ timestamp: now(), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
  } else {
    write({ type: role, timestamp: now(), uuid: crypto.randomUUID(), message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } });
  }
}
// What claude says before a tool call as thinking in words, with no text block (session/liveChat): claude's record alone.
function thought(thinking) {
  if (format === 'claude') write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'thinking', thinking, signature: 'dev' }] } });
}
// An edit: a file, the line it starts at, and the line it replaces with another, with a line of context each side.
const FILE = 'console/webhookDispatch.mjs';
const edit = (from, to) => ({ file: FILE, at: 12, before: '// How long each retry waits.', old: `const BACKOFF_MS = ${from};`, new: `const BACKOFF_MS = ${to};`, after: '' });
const patchOf = (e) => `*** Begin Patch\n*** Update File: ${e.file}\n@@ ${e.before}\n-${e.old}\n+${e.new}\n*** End Patch\n`;
const applied = (files) => JSON.stringify({ output: `Success. Updated the following files:\n${files.join('\n')}\n`, metadata: { exit_code: 0, duration_seconds: 0 } });

function ran(tool, input, failed = false) {
  const callId = `call_${++call}`;
  if (format === 'grok') {
    // ACP kinds, with an edit's diff as the update's content.
    const kind = tool === 'Read' ? 'read' : tool === 'Edit' || tool === 'Script' ? 'edit' : 'execute';
    const filePath = typeof input === 'object' ? path.join(repo, input.file) : null;
    const rawInput = tool === 'Read' ? { path: path.join(repo, input) } : filePath ? { path: filePath } : { command: input };
    update({ sessionUpdate: 'tool_call', toolCallId: callId, title: kind === 'execute' ? 'bash' : `${kind} ${filePath ?? input}`, kind, status: 'pending', rawInput });
    const diff = tool === 'Edit' ? [{ type: 'diff', path: filePath, oldText: `${input.before}\n${input.old}\n`, newText: `${input.before}\n${input.new}\n` }]
      : tool === 'Script' ? [{ type: 'diff', path: filePath, oldText: null, newText: `${input.lines.join('\n')}\n` }] : [];
    update({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: failed ? 'failed' : 'completed', content: [...diff, { type: 'content', content: { type: 'text', text: failed ? '1 failing' : 'ok' } }] });
    return;
  }
  if (format === 'opencode') {
    const filePath = typeof input === 'object' ? path.join(repo, input.file) : null;
    const [name, args] = tool === 'Read' ? ['read', { filePath: path.join(repo, input) }]
      : tool === 'Edit' ? ['edit', { filePath, oldString: input.old, newString: input.new }]
        : tool === 'Script' ? ['write', { filePath, content: `${input.lines.join('\n')}\n` }]
          : ['bash', { command: input, description: 'Run the tests' }];
    const t = nowMs();
    ocPart({ type: 'tool', tool: name, callID: callId, state: failed
      ? { status: 'error', input: args, error: 'exit code 1', time: { start: t, end: t } }
      : { status: 'completed', input: args, output: 'ok', title: name, metadata: {}, time: { start: t, end: t } } });
    return;
  }
  if (format === 'codex') {
    // codex edits with apply_patch, a custom tool whose input is the patch, and reads with a shell command.
    if (tool === 'Edit') {
      write({ timestamp: now(), type: 'response_item', payload: { type: 'custom_tool_call', status: 'completed', name: 'apply_patch', call_id: callId, input: patchOf(input) } });
      write({ timestamp: now(), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: callId, output: failed ? 'Exit code: 1' : applied([`M ${input.file}`]) } });
      return;
    }
    // codex 0.167 runs tools from an `exec` script: here, one that adds a file with a patch, then runs a command.
    if (tool === 'Script') {
      const patch = `*** Begin Patch\n*** Add File: ${input.file}\n${input.lines.map((l) => `+${l}`).join('\n')}\n*** End Patch\n`;
      const script = `const patched = await tools.apply_patch(${JSON.stringify(patch)});\ntext(patched);\ntext(await tools.exec_command({cmd:"node --test console/webhookDispatch.test.mjs"}));\n`;
      write({ timestamp: now(), type: 'response_item', payload: { type: 'custom_tool_call', status: 'completed', name: 'exec', call_id: callId, input: script } });
      write({ timestamp: now(), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: callId, output: [
        { type: 'input_text', text: 'Script completed\nWall time 0.6 seconds\nOutput:\n' },
        { type: 'input_text', text: `Success. Updated the following files:\nA ${input.file}\n` },
        { type: 'input_text', text: JSON.stringify({ chunk_id: 'a1', wall_time_seconds: 0.5, exit_code: 0, original_token_count: 3, output: 'ok\n' }) },
      ] } });
      return;
    }
    const command = tool === 'Read' ? `sed -n '1,120p' ${input}` : input;
    write({ timestamp: now(), type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: callId, arguments: JSON.stringify({ command: ['bash', '-lc', command] }) } });
    write({ timestamp: now(), type: 'response_item', payload: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ output: failed ? '1 failing' : 'ok', metadata: { exit_code: failed ? 1 : 0 } }) } });
  } else {
    if (tool === 'Edit') {
      // claude's Edit, and its result as Claude Code writes it: toolUseResult's structuredPatch holds the real hunk.
      const filePath = path.join(repo, input.file);
      write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Edit', input: { file_path: filePath, old_string: input.old, new_string: input.new, replace_all: false } }] } });
      write({ type: 'user', timestamp: now(),
        toolUseResult: { filePath, oldString: input.old, newString: input.new, originalFile: '', replaceAll: false, userModified: false,
          structuredPatch: [{ oldStart: input.at - 1, oldLines: 3, newStart: input.at - 1, newLines: 3, lines: [` ${input.before}`, `-${input.old}`, `+${input.new}`, ` ${input.after}`] }] },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, is_error: failed, content: failed ? 'String to replace not found' : `The file ${filePath} has been updated successfully.` }] } });
      return;
    }
    if (tool === 'Script') {
      // claude writes a new file with Write: a create's result has no hunks, so the content is the file.
      const filePath = path.join(repo, input.file);
      const content = `${input.lines.join('\n')}\n`;
      write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Write', input: { file_path: filePath, content } }] } });
      write({ type: 'user', timestamp: now(), toolUseResult: { type: 'create', filePath, content, structuredPatch: [], originalFile: null, userModified: false },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: `File created successfully at: ${filePath}` }] } });
      return;
    }
    const args = tool === 'Read' ? { file_path: input } : { command: input };
    write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: tool, input: args }] } });
    write({ type: 'user', timestamp: now(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, is_error: failed, content: failed ? 'Exit code 1' : 'ok' }] } });
  }
}

// Seed a primary pane's example conversation. A fresh session or an extra pane starts with its own first message.
const fresh = process.env.DEV_CHAT_AGENT_FRESH === '1' || Boolean(process.env.WOODSHED_AGENT_ID);
if (format === 'codex' && !fresh) write({ timestamp: now(), type: 'session_meta', payload: { id, cwd: repo } });
if (!fresh && Number(process.env.DEV_CHAT_AGENT_LONG) > 0) longHistory(Number(process.env.DEV_CHAT_AGENT_LONG));
if (!fresh) pastConversation();
// A long conversation before the example one (DEV_CHAT_AGENT_LONG turns, devChatSession.mjs's `longHistory`): five
// entries a turn, the person's message, three tool calls and a reply, from six days ago up to the example's start. Past
// the newest 300 entries a read answers, for the Chat's Load earlier messages.
function longHistory(turns) {
  const from = 6 * 24 * 3_600_000;
  const to = 27 * 3_600_000;
  for (let n = 1; n <= turns; n++) {
    backdate = from - ((from - to) * (n - 1)) / turns;
    said('user', `Turn ${n}: check delivery ${n}'s retries`);
    ran('Read', 'console/webhookDispatch.mjs');
    ran('Bash', `rg -n "delivery-${n}" console/webhookDispatch.mjs`);
    ran('Bash', `node --test console/webhookDispatch.test.mjs --test-name-pattern=delivery-${n}`);
    said('assistant', `Turn ${n}: delivery ${n} retries as it should.`);
  }
}
function pastConversation() {
  backdate = 26 * 3_600_000;
  said('user', 'Why do webhook deliveries fail after a deploy?');
  ran('Read', 'console/webhookDispatch.mjs');
  ran('Bash', 'rg -n "retry" console/webhookDispatch.mjs');
  ran('Bash', 'node --test console/webhookDispatch.test.mjs', true);
  ran('Bash', 'node --test console/webhookDispatch.test.mjs');
  said('assistant', [
    '## What happens',
    '',
    'A deploy stops the console for **a few seconds**, and the first retry lands while it is away:',
    '',
    '1. The delivery fails with `ECONNREFUSED`.',
    '2. The retry waits 2 s, then 4 s, then 8 s.',
    '3. It gives up after the fifth try.',
    '',
    '| Try | Wait | Console up? |',
    '| --- | ---: | --- |',
    '| 1 | 2 s | no |',
    '| 2 | 4 s | no |',
    '| 3 | 8 s | yes |',
    '',
    'The backoff is in `console/webhookDispatch.mjs`:',
    '',
    '```js',
    '// Each wait is how long the dispatcher sleeps before it tries the same delivery again, so a console that is away for a deploy is back before the last try.',
    'const BACKOFF_MS = [2_000, 4_000, 8_000];',
    'await sleep(BACKOFF_MS[attempt] ?? BACKOFF_MS.at(-1));',
    '```',
    '',
    'See https://docs.github.com/en/webhooks for how GitHub retries on its side.',
  ].join('\n'));
  backdate = 3 * 3_600_000;
  said('user', 'Make it back off for longer');
  thought('The delays are one constant, so I\'ll change `BACKOFF_MS` and run the tests again.');
  ran('Edit', edit('[2_000, 4_000, 8_000]', '[5_000, 15_000, 45_000]'));
  ran('Bash', 'node --test console/webhookDispatch.test.mjs');
  said('assistant', 'Changed the backoff to 5 s, 15 s and 45 s (`console/webhookDispatch.mjs:42`). The tests pass.');
  backdate = 5 * 60_000;
  said('user', 'how does the redaction in the other PR work?');
  ran('Bash', 'gh pr view 128 --repo example-org/example-repo');
  // A long reply as agents write them: bold leads, a link inside bold, a list nested under an item, code in prose.
  said('assistant', [
    'It is [example-org/example-repo#128](https://github.com/example-org/example-repo/pull/128). **It is open, approved, and its checks passed.**',
    '',
    '**What it does:** the agent can still read env files and variables, but secret values are swapped for `[redacted NAME]` before they reach the conversation or the saved transcript.',
    '',
    '- **An output hook on every tool** (`.claude/hooks/redactSecrets.mjs`) redacts what the tool printed before the agent sees it. It treats these as secrets:',
    '  - values from the repo\'s real env files, such as `api/.env`, but not the `.example` files;',
    '  - environment variables with secret-style names (`*TOKEN*`, `*SECRET*`, `*_KEY`);',
    '  - passwords inside URLs, and known token shapes such as `sk-ant-…` and PEM private keys.',
    '- **A hook before each Bash command** adds `echo "[exit status $?]"` to the end. Without it, the output of a command that fails would skip the output hook.',
    '- It blocks nothing and adds no deny rules.',
    '',
    '**The proof in the PR:** real `claude -p` runs used a fake token. On main the token appeared in the transcript; on the branch it appeared 0 times. See **[the proof section](https://github.com/example-org/example-repo/pull/128)** for the runs.',
    '',
    '**What it doesn\'t do:**',
    '',
    '- It doesn\'t rotate the key; that\'s still yours to do.',
    '- It isn\'t the complete fix. The agent can still *use* the key, for example by sending it somewhere.',
    '',
    'Should I start the session for the proxy, so the key never enters a session at all?',
  ].join('\n'));
  // A session that ends on a question it asks (devChatSession.mjs, lastSaid), as Home's Needs you shows one.
  if (process.env.DEV_CHAT_AGENT_LAST_SAID) said('assistant', process.env.DEV_CHAT_AGENT_LAST_SAID);
  backdate = 0;
}

// ---- The pane.
const out = (s) => process.stdout.write(s);
let screen = 'idle';
// codex's approval options, each with its key, and the one highlighted.
const APPROVAL = [['Yes, just this once', 'y'], ['Yes, and don\'t ask again for this command in this session', 'a'], ['No, and tell Codex what to do differently', 'esc']];
// OpenCode's panel, its choice shown by its colour alone (Enter confirms it, Esc rejects), and Grok Build's numbered rows.
const OC_APPROVAL = ['Allow once', 'Allow always', 'Reject'];
const GROK_APPROVAL = ['Yes, and don\'t ask again for anything (always-approve mode)', 'Yes, proceed', 'Always allow: npm run', 'No, reject (type to add feedback)'];
const approvalRows = () => (screen === 'plan' ? PLAN_ROWS : format === 'opencode' ? OC_APPROVAL : format === 'grok' ? GROK_APPROVAL : format === 'claude' ? (tall ? MCP_APPROVAL : CLAUDE_APPROVAL) : APPROVAL);
let approvalAt = 0;
// claude's own: its permission dialog's rows, and its plan approval's.
const CLAUDE_APPROVAL = ['Yes', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'];
const MCP_APPROVAL = ['Yes', 'Yes, and don\'t ask again for this tool in this project', 'No'];
// Whether claude's dialog is the MCP tool's, taller than the pane.
let tall = false;
const PLAN_ROWS = ['Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change'];
const PLAN = ['# Plan: back off for longer', '', '## Steps', '', '1. Change `BACKOFF_MS` in `console/webhookDispatch.mjs`.', '2. Run its tests.'];
// The ExitPlanMode call waiting on the plan approval.
let planCall = null;
// claude's AskUserQuestion, for a message that says "question": the call waiting on it, and its picker in the pane
// (shared/__fixtures__/claudePicker.mjs, drawn as Claude Code draws it, so statusd types the Chat tab's answers into it).
const QUESTIONS = [{
  question: 'Which backoff should the dispatcher use?', header: 'Backoff', multiSelect: false,
  // The descriptions the stand-in picker draws under each label, so statusd's check of the screen against the record
  // (panePrompt.mjs, matchQuestion) finds the same options.
  options: ['5 s, 15 s, 45 s', '2 s, 4 s, 8 s', 'Exponential with jitter'].map((label) => ({ label, description: `${label} is one of the options` })),
}];
let askCall = null;
let picker = null;
let started = 0;
let typed = '';
let timers = [];
let clock = null;
// Messages typed while it works, taken in order once the turn ends, as claude queues them.
const queue = [];
let turns = 0;
function draw() {
  out('\x1b[2J\x1b[H');
  out(`stand-in ${format} (dev console)\n\n`);
  if (screen === 'working' && format === 'claude') {
    // claude's own working screen: its box between rules, the turn's line under them, as statusd reads claude's pane.
    const rule = `\x1b[38;5;244m${'─'.repeat(60)}\x1b[39m`;
    out(`\n${rule}\n❯\u00a0\n${rule}\n  ✻ Working… (${Math.round((Date.now() - started) / 1000)}s · esc to interrupt)\n`);
  } else if (screen === 'working' && format === 'opencode') out(`\n  ⠋ Build  ${Math.round((Date.now() - started) / 1000)}s   esc interrupt\n`);
  else if (screen === 'working' && format === 'grok') out(`\n  ⠋ Thinking… (${Math.round((Date.now() - started) / 1000)}s · ctrl+c to cancel)\n`);
  else if (screen === 'working') out(`• Working (${Math.round((Date.now() - started) / 1000)}s • esc to interrupt)\n`);
  if (screen === 'asking' && format === 'opencode') {
    out('┃ △ Permission required\n┃   # Shell command\n┃   $ npm run migrate\n┃\n');
    out(`┃ ${OC_APPROVAL.map((label, i) => (i === approvalAt ? `\x1b[7m ${label} \x1b[0m` : ` ${label} `)).join(' ')}      ⇆ select  enter confirm\n`);
  } else if (screen === 'asking' && format === 'grok') {
    out('Allow `npm`?\n\n  $ npm run migrate\n\n');
    GROK_APPROVAL.forEach((label, i) => out(`${i === approvalAt ? '❯' : ' '} ${i + 1}. ${label}\n`));
  } else if (screen === 'asking' && format === 'claude' && tall) {
    // Its arguments grow with the pane, so the dialog stays some lines taller than it: its top, the rule over it, and
    // the composer under it are off screen, as claude scrolls a dialog that does not fit.
    const rule = '─'.repeat(80);
    const dashes = '╌'.repeat(80);
    const filler = Array.from({ length: Math.max(4, (process.stdout.rows || 30) - 20) }, (_, i) => `   │   field${i + 1}: { $exists: true },`);
    out(`● Calling prod-mcp-example… (ctrl+o to expand)\n\n${rule}\n Tool use\n prod-mcp-example — Example Find Tool: (MCP)\n${dashes}\n`
      + ` collection: "accounts"\n filter:\n   │ {\n${filler.join('\n')}\n   │   status: "active"\n   │ }\n limit: 1\n${dashes}\n`
      + ' About the prod-mcp-example — Example Find Tool:\n │ MongoDB (example): Find documents in an allowlisted collection.\n (ctrl+o to expand description)\n\n'
      + ' Rule mcp__prod-mcp-example from command line arguments overrides auto mode.\n /permissions to let auto mode decide\n\n'
      + ' │ This tool: prod-mcp-example — Example Find\n Do you want to proceed?\n');
    MCP_APPROVAL.forEach((label, i) => out(`${i === approvalAt ? ' ❯' : '  '} ${i + 1}. ${label}\n`));
    out(' ↑ 7 more lines\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel\n');
  } else if (screen === 'asking' && format === 'claude') {
    const rule = '─'.repeat(60);
    const dashes = '╌'.repeat(60);
    out(`${rule}\n Bash command\n Run the migration\n${dashes}\n │ npm run migrate\n${dashes}\n Do you want to proceed?\n`);
    CLAUDE_APPROVAL.forEach((label, i) => out(`${i === approvalAt ? ' ❯' : '  '} ${i + 1}. ${label}\n`));
    out(' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel\n');
  } else if (screen === 'question') {
    out(`${picker.render()}\n`);
  } else if (screen === 'plan') {
    const rule = '─'.repeat(60);
    const dashes = '╌'.repeat(60);
    out(`${rule}\n Ready to code?\n Here is Claude's plan:\n\n${dashes}\n${PLAN.map((l) => ` ${l.replace(/[#`]/g, '').trim()}`).join('\n')}\n${dashes}\n\n${rule}\n Would you like to proceed?\n\n`);
    PLAN_ROWS.forEach((label, i) => out(`${i === approvalAt ? ' ❯' : '  '} ${i + 1}. ${label}\n`));
    out('      shift+tab to approve with this feedback\n\n esc to cancel\n');
  } else if (screen === 'asking') {
    out('Would you like to run the following command?\n\n  Reason: the tests need the new column\n\n  $ npm run migrate\n\n');
    APPROVAL.forEach(([label, key], i) => out(`${i === approvalAt ? '›' : ' '} ${i + 1}. ${label} (${key})\n`));
    out('\n  Press enter to confirm or esc to cancel\n');
  }
  // Each agent's input box as it draws it: claude's `❯` between rules, codex's `›`, the hint in an empty one dim
  // (SGR 2), as statusd reads it (composerEmpty, session/panePrompt.mjs).
  const hint = (text) => `\x1b[2m${text}\x1b[0m`;
  if (screen === 'idle' && format === 'claude') {
    // Its rules in claude's grey, as statusd tells a rule from a row of dashes in a draft.
    const rule = `\x1b[38;5;244m${'─'.repeat(60)}\x1b[39m`;
    out(`\n${rule}\n❯\u00a0${typed || hint('Try "fix lint errors"')}\n${rule}\n  ⏵⏵ auto mode on (shift+tab to cycle)\n`);
  } else if (screen === 'idle' && format === 'opencode') out(`\n┃ ${typed || hint('Ask anything... "Fix a TODO in the codebase"')}\n┃\n┃  Build · \x1b[37mstand-in/model\x1b[0m\n\n  ${repo}                    tab agents  ctrl+p commands\n`);
  else if (screen === 'idle' && format === 'grok') out(`\n╭──────────────────────────────────────╮\n│ ❯ ${typed}\n╰──────────────────────────────────────╯\n  stand-in grok-build · ${repo}\n`);
  else if (screen === 'idle') out(`\n\x1b[1m›\x1b[0m ${typed || hint('Ask anything')}\n\n  stand-in codex · /tmp/fx/repo\n`);
}

// claude's hooks, as a session's fire them (session/claudeHooks.json): the same hookState.mjs, given the event on its
// stdin, writing the state file the dev session names (WOODSHED_CLAUDE_STATE_FILE). statusd then reads its state from
// the hooks as in a session, and tells the console of each change when it has the console's address
// (session/stateAnnounce.mjs). Only for the claude a dev session starts, which names its own state file.
const HOOK_STATE = path.join(import.meta.dirname, '..', '..', 'session', 'hookState.mjs');
// One at a time, in the order they fire, as claude runs them: UserPromptSubmit then PermissionRequest started together
// could write working over needs-you.
let hooks = Promise.resolve();
function hook(event, extra = {}) {
  if (format !== 'claude' || !process.env.WOODSHED_CLAUDE_STATE_FILE) return;
  hooks = hooks.then(() => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK_STATE], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('exit', resolve);
    child.on('error', resolve);
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: id, ...extra }));
  }));
}

function after(ms, step) {
  timers.push(setTimeout(step, ms));
}

// `interrupted`: cut short by Esc, which fires no hook in claude (hookState.mjs): statusd reads it from the transcript's
// interrupt record, and the console at its own reads.
// `tasks`: the background tasks claude's Stop carries, such as a test run it left going.
function stop({ next = true, interrupted = false, tasks = [] } = {}) {
  if (screen !== 'idle' && !interrupted) hook('Stop', tasks.length ? { background_tasks: tasks } : {});
  for (const t of timers) clearTimeout(t);
  timers = [];
  clearInterval(clock);
  screen = 'idle';
  draw();
  if (!next) queue.length = 0;
  else if (queue.length) submit(queue.shift());
}

// A test run that keeps allocating, for a message that says "memory": a real process whose memory grows until the
// session's limit, where the dev console's stand-in cgroup (devCgroup.mjs) kills it as the kernel would. It stops
// growing at 2 GB by itself, so with no stand-in it ends at once rather than filling this machine.
// One that says "nearly" stops at 640 MB and holds it for a minute: near the stand-in's 768 MB, not past it.
const hog = (most, holdMs) => `const a = []; const t = setInterval(() => { if (a.length < ${most}) a.push(Buffer.alloc(32 << 20, 1)); else { clearInterval(t); setTimeout(() => process.exit(0), ${holdMs}); } }, 150);`;
function runOutOfMemory(text) {
  const nearly = /nearly/i.test(text);
  after(2000, () => ran('Read', 'console/webhookDispatch.mjs'));
  after(3000, () => {
    const child = spawn(process.execPath, ['-e', nearly ? hog(20, 60_000) : hog(64, 0)], { stdio: 'ignore' });
    child.on('exit', (code, signal) => {
      const killed = signal === 'SIGKILL';
      ran('Bash', 'npm test -- --runInBand', killed);
      said('assistant', killed
        ? `The test run was killed (SIGKILL, exit 137) before it finished: it ran out of memory.\n\nYou asked: _${text.split('\n')[0]}_`
        : `The test run finished.\n\nYou asked: _${text.split('\n')[0]}_`);
      stop();
    });
  });
}

function work(text) {
  screen = 'working';
  started = Date.now();
  clock = setInterval(draw, 1000);
  draw();
  if (/memory/i.test(text)) return runOutOfMemory(text);
  // A message that says "background" ends its turn with a test run still going in a background shell, and one that
  // says "question" ends it on one, for what a done session waits on (statusd's `jobs` and `question`).
  if (/\bbackground\b/i.test(text)) {
    after(2000, () => {
      said('assistant', 'The whole suite takes a few minutes, so it runs in the background. I will read its result when it ends.');
      stop({ tasks: [{ id: 'b1', type: 'shell', status: 'running', command: "node --test $(git ls-files '*.test.mjs')", description: 'Run the whole test suite' }] });
    });
    return;
  }
  if (/\bquestion\b/i.test(text)) {
    after(2000, () => {
      said('assistant', 'Two tests fail now and then on CI: `chatScroll.test.mjs` and `fleet.test.mjs`.\n\nShall I start sessions to fix the flaky tests?');
      stop();
    });
    return;
  }
  // "remark" ends it on a question to the person with a remark after it, which waits on them all the same, and
  // "rhetorical" on one the message answers, which does not (shared/sessionState.mjs, questionOf).
  if (/\b(?:remark|rhetorical)\b/i.test(text)) {
    after(2000, () => {
      said('assistant', /\bremark\b/i.test(text)
        ? 'The retry fix is pushed and reviewed.\n\nShall I merge it? CI is green.'
        : 'I looked into the failed delivery.\n\nWhy did it fail? The token expired, and the next delivery went through.');
      stop();
    });
    return;
  }
  const fail = /fail/i.test(text);
  after(3000, () => ran('Read', 'console/webhookDispatch.mjs'));
  after(6000, () => thought('The backoff is one constant. I\'ll run its tests before changing it.'));
  after(7000, () => ran('Bash', 'node --test console/webhookDispatch.test.mjs', fail));
  // Each turn changes the backoff again and adds a note of its own, so a turn's diff is its own.
  turns++;
  after(9000, () => ran('Edit', edit(`[${turns + 4}_000, 15_000, 45_000]`, `[${turns + 5}_000, 15_000, 45_000]`)));
  after(11000, () => ran('Script', { file: `docs/notes/turn-${turns}.md`, lines: [`# Turn ${turns}`, '', `You asked: ${text.split('\n')[0]}`] }));
  after(16000, () => {
    said('assistant', fail
      ? `One test failed on the first run (\`webhookDispatch.test.mjs\`), so I fixed the edit and ran it again: it passes now.\n\nYou asked: _${text.split('\n')[0]}_`
      : `Done. You asked:\n\n> ${text.split('\n')[0]}\n\nI read the dispatcher, ran its tests and made the change.`);
    stop();
  });
}

// claude's /compact, as Claude Code 2.1.341 writes it: the boundary, the summary as the person's message, then the
// command the person typed.
function compact() {
  write({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, timestamp: now(), uuid: crypto.randomUUID(),
    compactMetadata: { trigger: 'manual', preTokens: 180000 } });
  write({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: now(), uuid: crypto.randomUUID(),
    message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n1. Primary Request and Intent: back off for longer after a deploy.' } });
  write({ type: 'user', timestamp: now(), uuid: crypto.randomUUID(), message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>' } });
}

function submit(text) {
  if (!text.trim()) return;
  if (format === 'claude' && text.trim() === '/compact') {
    compact();
    return;
  }
  said('user', text);
  hook('UserPromptSubmit');
  if (format === 'claude' && /\bplan\b/i.test(text)) {
    planCall = `call_${++call}`;
    write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'tool_use', id: planCall, name: 'ExitPlanMode', input: { plan: PLAN.join('\n') } }] } });
    hook('PermissionRequest');
    screen = 'plan';
    approvalAt = 0;
    draw();
    return;
  }
  if (format === 'claude' && /\bquestion\b/i.test(text)) {
    askCall = `call_${++call}`;
    write({ type: 'assistant', timestamp: now(), message: { role: 'assistant', content: [{ type: 'tool_use', id: askCall, name: 'AskUserQuestion', input: { questions: QUESTIONS } }] } });
    hook('PermissionRequest');
    picker = createPicker({ questions: QUESTIONS.map((q) => ({ ...q, options: q.options.map((o) => o.label) })) });
    screen = 'question';
    draw();
    return;
  }
  if (/\bask\b/i.test(text)) {
    hook('PermissionRequest');
    screen = 'asking';
    tall = format === 'claude' && /\bmcp\b/i.test(text);
    // Grok Build's highlight starts on `Yes, proceed`, past its always-approve row.
    approvalAt = format === 'grok' ? 1 : 0;
    draw();
    return;
  }
  work(text);
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
// claude's picker takes its keys as Claude Code's does; once it closes, the answer (or Esc) is the call's result.
const PICKER_KEYS = { '\x1b[A': 'Up', '\x1b[B': 'Down', '\x1b[C': 'Right', '\x1b[D': 'Left', '\x1bOA': 'Up', '\x1bOB': 'Down', '\x1bOC': 'Right', '\x1bOD': 'Left', '\r': 'Enter', '\t': 'Tab', '\x1b': 'Escape' };
function questionKeys(chunk) {
  for (const seq of chunk.match(/\x1b\[[A-D]|\x1bO[A-D]|[\s\S]/g) ?? []) {
    if (PICKER_KEYS[seq] || /^[0-9]$/.test(seq)) picker.press(PICKER_KEYS[seq] ?? seq);
    else picker.type(seq);
    const done = picker.state.done;
    if (!done) continue;
    if (done.cancelled) {
      write({ type: 'user', timestamp: now(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: askCall, is_error: true, content: 'The user doesn\'t want to proceed with this tool use.' }] } });
      said('user', '[Request interrupted by user for tool use]');
      stop({ next: false, interrupted: true });
    } else {
      const answers = QUESTIONS.map((q, i) => {
        const p = picker.state.picks[i];
        const words = p === 'own' ? picker.state.typed[i] : Array.isArray(p) ? p.map((n) => q.options[n]?.label).join(', ') : q.options[p]?.label;
        return `"${q.question}"="${words ?? ''}"`;
      }).join(', ');
      write({ type: 'user', timestamp: now(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: askCall, content: `User has answered your questions: ${answers}. You can now continue with the user's answers in mind.` }] } });
      hook('PostToolUse');
      work('Use the backoff picked');
    }
    return;
  }
  draw();
}

process.stdin.on('data', (chunk) => {
  if (screen === 'question') return questionKeys(chunk);
  for (let i = 0; i < chunk.length; i++) {
    const c = chunk[i];
    // Ctrl+C cancels Grok Build's turn (Esc never does); at a prompt, as anywhere else, it ends the stand-in.
    if (c === '\x03' && format === 'grok' && screen !== 'idle') {
      stop({ next: false });
      continue;
    }
    if (c === '\x03') process.exit(0);
    if (c === '\x1b') {
      // A key's sequence (an arrow, a paste's bracket) is not a lone Esc. ↑ and ↓ move the approval's highlight, ← and →
      // OpenCode's.
      if (chunk[i + 1] === '[' || chunk[i + 1] === 'O') {
        i += 2;
        while (i < chunk.length && !/[A-Za-z~]/.test(chunk[i])) i++;
        const step = format === 'opencode' ? { C: 1, D: -1 }[chunk[i]] : { B: 1, A: -1 }[chunk[i]];
        if ((screen === 'asking' || screen === 'plan') && step) {
          approvalAt = Math.max(0, Math.min(approvalRows().length - 1, approvalAt + step));
          draw();
        }
        continue;
      }
      if (format === 'grok' && screen === 'working') continue;
      if (screen === 'plan') {
        // Esc at the plan approval: the plan is not approved, and claude waits for the person.
        write({ type: 'user', timestamp: now(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: planCall, is_error: true, content: 'The user doesn\'t want to proceed with this tool use.' }] } });
        said('user', '[Request interrupted by user for tool use]');
        stop({ next: false, interrupted: true });
        continue;
      }
      if (screen !== 'idle') {
        if (format === 'claude') said('user', '[Request interrupted by user]');
        if (format === 'opencode' && screen === 'working') ocMessage('assistant', { error: { name: 'MessageAbortedError', data: {} } });
        stop({ next: false, interrupted: true });
      }
      continue;
    }
    if (screen === 'plan') {
      if (c !== '\r' || approvalAt > 1) continue;
      write({ type: 'user', timestamp: now(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: planCall, content: 'User has approved your plan. You can now start coding.' }] } });
      hook('PostToolUse');
      work('Back off for longer');
      continue;
    }
    if (screen === 'asking') {
      const rows = approvalRows();
      const reject = rows.length - 1;
      const picked = c === '\r' ? approvalAt
        : format === 'grok' ? (/[1-9]/.test(c) && Number(c) <= rows.length ? Number(c) - 1 : null)
          : format === 'opencode' ? null
            : c === 'y' ? 0 : c === 'a' ? 1 : c === 'n' ? 2 : null;
      if (picked === reject) {
        stop({ next: false });
      } else if (picked !== null) {
        // The approved tool runs, and claude's PostToolUse for it says it works again.
        hook('PostToolUse');
        work('Run the migration');
      }
      continue;
    }
    if (screen === 'working' && c === '\r') {
      if (typed.trim()) queue.push(typed);
      typed = '';
      continue;
    }
    if (screen === 'working') {
      if (c !== '\x7f') typed += c;
      continue;
    }
    if (c === '\r') {
      const text = typed;
      typed = '';
      submit(text);
      if (screen === 'idle') draw();
    } else if (c === '\x7f') {
      typed = typed.slice(0, -1);
      draw();
    } else {
      typed += c;
      draw();
    }
  }
});
// The tall dialog keeps taller than the pane when the TUI tab resizes it.
process.stdout.on('resize', () => { if (screen === 'asking' && tall) draw(); });
draw();
// The first message, as the real agents take it: the last word of the command line, after the flags and their values.
const explicitPrompt = flags.find((flag) => flag.startsWith('--prompt='))?.slice('--prompt='.length);
const first = explicitPrompt ?? (flags.length && !flags.at(-1).startsWith('-') && !['--session-id', '--model', '--effort', '--permission-mode', '-c', '--add-dir', '--sandbox', '--ask-for-approval'].includes(flags.at(-2)) ? flags.at(-1) : '');
if (first.trim()) submit(first);
