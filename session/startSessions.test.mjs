import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildsSettled, describe, imageLines, parseArgs, run } from './startSessions.mjs';

const TOKEN = `wst_${'a'.repeat(64)}`;

function io({ answers = [], files = {}, env = { WOODSHED_CONSOLE_URL: 'http://10.8.0.1:7691/' } } = {}) {
  const out = { stdout: '', stderr: '', calls: [] };
  const queue = [...answers];
  return {
    out,
    args: {
      env,
      stdout: { write: (t) => { out.stdout += t; } },
      stderr: { write: (t) => { out.stderr += t; } },
      tokenFile: '/tmp/token',
      readFile: (p) => {
        if (p in files) return files[p];
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      stdin: async () => 'Prompt from stdin',
      sleep: async () => {},
      fetch: async (url, init) => {
        out.calls.push({ url, method: init.method, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
        const [status, body] = queue.shift() ?? [500, null];
        return { status, json: async () => body };
      },
    },
  };
}

const started = { id: 'eb7082e2', title: 'CSV export', status: 'queued', branch: 'woodshed/joel-eb7082e2', url: 'https://console.example/s/eb7082e2' };

test('new reads the prompt from a file and posts it with its options, on the start token', async () => {
  const { out, args } = io({ files: { '/tmp/token': `${TOKEN}\n`, '/tmp/brief.md': 'Add CSV export.\nDone when it downloads.' }, answers: [[201, { session: started }]] });
  const code = await run({ ...args, argv: ['new', '--prompt-file', '/tmp/brief.md', '--branch', 'joel/csv', '--name', 'CSV export', '--repo', 'api'] });
  assert.equal(code, 0);
  assert.deepEqual(out.calls, [{
    url: 'http://10.8.0.1:7691/sessions', method: 'POST', auth: `Bearer ${TOKEN}`,
    body: { prompt: 'Add CSV export.\nDone when it downloads.', branch: 'joel/csv', project: 'api', name: 'CSV export' },
  }]);
  assert.match(out.stdout, /Started session eb7082e2: CSV export, as part of this session's work\n {2}https:\/\/console\.example\/s\/eb7082e2\n/);
  assert.match(out.stdout, /waiting in line/);
});

test('the prompt may be words or stdin, and is required', async () => {
  const words = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { session: started }]] });
  await run({ ...words.args, argv: ['new', 'Fix', 'the', 'export'] });
  assert.equal(words.out.calls[0].body.prompt, 'Fix the export');
  const piped = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { session: started }]] });
  await run({ ...piped.args, argv: ['new', '-'] });
  assert.equal(piped.out.calls[0].body.prompt, 'Prompt from stdin');
  const none = io({ files: { '/tmp/token': TOKEN } });
  assert.equal(await run({ ...none.args, argv: ['new'] }), 1);
  assert.match(none.out.stderr, /first prompt/);
  assert.equal(none.out.calls.length, 0);
});

test('--agent takes every agent New session offers, Grok Build, OpenCode and Antigravity too, and nothing else', async () => {
  for (const agent of ['claude', 'codex', 'grok', 'opencode', 'antigravity']) {
    const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { session: { ...started, agent } }]] });
    assert.equal(await run({ ...args, argv: ['new', '--agent', agent, 'Fix', 'it'] }), 0, agent);
    assert.equal(out.calls[0].body.agent, agent);
  }
  const { out, args } = io({ files: { '/tmp/token': TOKEN } });
  assert.equal(await run({ ...args, argv: ['new', '--agent', 'gemini', 'Fix', 'it'] }), 1);
  assert.match(out.stderr, /--agent is claude, codex, grok, opencode, antigravity/);
  assert.equal(out.calls.length, 0);
  assert.match(describe({ ...started, agent: 'grok' }).join('\n'), /^ {2}branch woodshed\/joel-eb7082e2, grok$/m);
});

test('without a start token it says why, and calls nothing', async () => {
  const { out, args } = io();
  assert.equal(await run({ ...args, argv: ['list'] }), 1);
  assert.match(out.stderr, /only a My Woodshed session can/);
  assert.equal(out.calls.length, 0);
});

test('list and get say how each is doing; the console\'s refusal is said as it is', async () => {
  const one = { ...started, status: 'running', state: 'done', prUrl: 'https://github.com/o/r/pull/7', lastMessage: 'Opened the PR.\nmore' };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [one] }], [404, { error: 'no session aaaa0000 that this session started' }]] });
  assert.equal(await run({ ...args, argv: ['list'] }), 0);
  assert.equal(out.stdout, `${describe(one).join('\n')}\n`);
  assert.match(out.stdout, /eb7082e2 {2}running, done {2}CSV export\n.*\n {2}branch woodshed\/joel-eb7082e2, PR https:\/\/github.com\/o\/r\/pull\/7\n {2}last: Opened the PR\.\n$/);
  assert.equal(await run({ ...args, argv: ['get', 'aaaa0000'] }), 1);
  assert.equal(out.stderr, 'woodshed-session: no session aaaa0000 that this session started\n');
});

test('parseArgs takes options before or after the words, and -- ends them', () => {
  assert.deepEqual(parseArgs(['new', '--branch', 'b', 'do', 'it', '--json']), { command: 'new', args: ['do', 'it'], flags: { json: true, branch: 'b' } });
  assert.deepEqual(parseArgs(['new', '--', '--not-an-option']).args, ['--not-an-option']);
  assert.throws(() => parseArgs(['new', '--wat']), /unknown option/);
  assert.throws(() => parseArgs(['new', '--branch']), /needs a value/);
});

test('send types a message in, and --wait prints what the other session said after it', async () => {
  const child = { ...started, id: 'c0c0c0c0', status: 'running', state: 'done', title: 'Move invoice totals' };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { sent: true, sentAt: '2026-11-24T12:00:00.000Z', session: child }],
    [200, { session: child, waiting: true }],
    [200, { session: { ...child, lastMessage: 'Totals are in cents.' } }],
    [200, { entries: [{ role: 'user', text: 'Use cents', at: '2026-11-24T12:00:01.000Z' }, { role: 'assistant', text: 'Totals are in cents.', at: '2026-11-24T12:03:00.000Z' }] }],
  ] });
  assert.equal(await run({ ...args, argv: ['send', 'c0c0c0c0', 'Use', 'cents', '--wait'] }), 0);
  assert.deepEqual(out.calls.map((c) => `${c.method} ${c.url.replace('http://10.8.0.1:7691', '')}`), [
    'POST /sessions/c0c0c0c0/messages', 'GET /sessions/c0c0c0c0/wait?for=reply', 'GET /sessions/c0c0c0c0/wait?for=reply',
    'GET /sessions/c0c0c0c0/transcript?limit=50&since=2026-11-24T12%3A00%3A00.000Z',
  ]);
  assert.deepEqual(out.calls[0].body, { text: 'Use cents' });
  assert.match(out.stdout, /^Sent to session c0c0c0c0\n/);
  assert.match(out.stdout, /\[said 12:03\] Totals are in cents\.\n$/);
  assert.doesNotMatch(out.stdout, /Use cents\n/, 'what it was asked is left out of the answer');
});

test('reply answers the session that started this one, and says when none did', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: { id: 'aaaa0001' } }], [200, { held: true, session: { status: 'running', state: 'working' } }]] });
  assert.equal(await run({ ...args, argv: ['reply', 'Done:', 'totals', 'are', 'in', 'cents'] }), 0);
  assert.equal(out.calls[1].url, 'http://10.8.0.1:7691/sessions/aaaa0001/messages');
  assert.deepEqual(out.calls[1].body, { text: 'Done: totals are in cents' });
  assert.match(out.stdout, /^Held for session aaaa0001: it gets it once it is at its prompt \(running, working\)/);

  const orphan = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: null }]] });
  assert.equal(await run({ ...orphan.args, argv: ['reply', 'hi'] }), 1);
  assert.match(orphan.out.stderr, /no session started this one, and your person has no orchestrator on: ask your person here/);
  assert.equal(orphan.out.calls.filter((c) => c.method === 'POST').length, 0);
});

test('reply from a session its person started goes to their orchestrator, a question too; a starter comes first', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { sessions: [], startedFrom: null, orchestrator: { id: '0c0c0c0c' } }], [200, { held: true, session: { status: 'stopped', state: null } }],
  ] });
  assert.equal(await run({ ...args, argv: ['reply', '--question', 'Merge', 'now', 'or', 'after', 'QA?'] }), 0);
  assert.equal(out.calls[1].url, 'http://10.8.0.1:7691/sessions/0c0c0c0c/messages');
  assert.deepEqual(out.calls[1].body, { text: 'Merge now or after QA?', question: true });
  assert.match(out.stdout, /^Held for your person's orchestrator \(session 0c0c0c0c\): it gets it once it is at its prompt \(stopped\)/);

  const both = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: { id: 'aaaa0001' }, orchestrator: { id: '0c0c0c0c' } }], [200, { sent: true }]] });
  assert.equal(await run({ ...both.args, argv: ['reply', 'Done'] }), 0);
  assert.equal(both.out.calls[1].url, 'http://10.8.0.1:7691/sessions/aaaa0001/messages');
  assert.match(both.out.stdout, /^Sent to session aaaa0001\n/);
});

test('reply --inbox answers the agent outside, and so does reply with no session to answer', async () => {
  const asked = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sentAt: 'x', inbox: true }]] });
  assert.equal(await run({ ...asked.args, argv: ['reply', '--inbox', '--question', 'Which', 'one?'] }), 0);
  assert.deepEqual(asked.out.calls.map((c) => [c.method, new URL(c.url).pathname, c.body]), [['POST', '/inbox', { text: 'Which one?', question: true }]]);
  assert.match(asked.out.stdout, /End your turn: its answer comes typed in here/);
  const plain = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: null, orchestrator: null, inbox: true }], [200, { inbox: true }]] });
  assert.equal(await run({ ...plain.args, argv: ['reply', 'Done'] }), 0);
  assert.equal(new URL(plain.out.calls[1].url).pathname, '/inbox');
  const wrong = io({ files: { '/tmp/token': TOKEN } });
  assert.notEqual(await run({ ...wrong.args, argv: ['reply', '--inbox', '--wait', 'x'] }), 0);
  assert.notEqual(await run({ ...wrong.args, argv: ['send', 'c0c0c0c0', '--inbox', 'x'] }), 0);
  assert.equal(wrong.out.calls.length, 0);
});

test('reply to an orchestrator that never ran goes to the console\'s own route, and names the one that started meanwhile', async () => {
  const unstarted = { id: null, title: 'Orchestrator', status: 'not started', notStarted: true };
  const held = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { sessions: [], startedFrom: null, orchestrator: unstarted }], [200, { held: true, notStarted: true, session: unstarted }],
  ] });
  assert.equal(await run({ ...held.args, argv: ['reply', '--question', 'Merge now?'] }), 0);
  assert.equal(held.out.calls[1].url, 'http://10.8.0.1:7691/orchestrator/messages');
  assert.deepEqual(held.out.calls[1].body, { text: 'Merge now?', question: true });
  assert.match(held.out.stdout, /^Held for your person's orchestrator, which has not run yet: it gets it as it starts\. Your question starts it/);

  // It started between the two calls: the console sent it to that one, and the command names it, never `session null`.
  const raced = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { sessions: [], startedFrom: null, orchestrator: unstarted }], [200, { sent: true, session: { id: '0e0e0e0e', status: 'running', state: 'done' } }],
  ] });
  assert.equal(await run({ ...raced.args, argv: ['reply', 'Done'] }), 0);
  assert.equal(raced.out.calls[1].url, 'http://10.8.0.1:7691/orchestrator/messages');
  assert.match(raced.out.stdout, /^Sent to your person's orchestrator \(session 0e0e0e0e\)\n/);
  assert.doesNotMatch(raced.out.stdout, /null/);
});

test('read prints the conversation, wait says when nothing took up a message, stop and resume say the state', async () => {
  const child = { ...started, id: 'c0c0c0c0', status: 'running', state: 'done' };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { entries: [{ role: 'user', text: 'Move the totals', at: '2026-11-24T11:00:00.000Z' }, { role: 'assistant', text: 'Done.', at: '2026-11-24T11:02:00.000Z' }] }],
    [200, { session: child, noReply: true }],
    [200, { session: { ...child, status: 'stopped' } }],
  ] });
  assert.equal(await run({ ...args, argv: ['read', 'c0c0c0c0', '--last', '2'] }), 0);
  assert.match(out.stdout, /^\[asked 11:00\] Move the totals\n\[said 11:02\] Done\.\n/);
  assert.equal(await run({ ...args, argv: ['wait', 'c0c0c0c0', '--reply'] }), 0);
  assert.match(out.stdout, /it did not take up what was sent/);
  assert.equal(await run({ ...args, argv: ['stop', 'c0c0c0c0'] }), 0);
  assert.match(out.stdout, /c0c0c0c0 {2}stopped/);
  assert.deepEqual(out.calls.map((c) => `${c.method} ${c.url.replace('http://10.8.0.1:7691', '')}`), [
    'GET /sessions/c0c0c0c0/transcript?limit=50', 'GET /sessions/c0c0c0c0/wait?for=reply', 'POST /sessions/c0c0c0c0/stop',
  ]);
});

test('rename names this session, or another when given its id', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { session: { id: 'aaaa0001', title: 'Billing page' } }], [200, { session: { id: 'c0c0c0c0', title: 'Totals in cents' } }]] });
  assert.equal(await run({ ...args, argv: ['rename', 'Billing', 'page'] }), 0);
  assert.equal(await run({ ...args, argv: ['rename', 'c0c0c0c0', 'Totals', 'in', 'cents'] }), 0);
  assert.deepEqual(out.calls.map((c) => [c.url.replace('http://10.8.0.1:7691', ''), c.body.name]), [['/rename', 'Billing page'], ['/sessions/c0c0c0c0/rename', 'Totals in cents']]);
  assert.match(out.stdout, /^Renamed aaaa0001: Billing page\nRenamed c0c0c0c0: Totals in cents\n$/);
});

test('a session that has seen production data is said to be so, with no last line', () => {
  const lines = describe({ id: 'c0c0c0c0', status: 'running', state: 'done', title: 'Prod check', url: 'https://console.example/s/c0c0c0c0', lastMessage: null, tainted: true });
  assert.deepEqual(lines.slice(2), ['  has seen production data: what it says stays on the console']);
});

test('a session done with its turn says what it waits on: a question, or a job; a tainted one only which', () => {
  const base = { id: 'c0c0c0c0', status: 'running', state: 'done', title: 'Orchestrator', url: 'https://console.example/s/c0c0c0c0', lastMessage: null };
  const asked = describe({ ...base, asks: true, question: 'Shall I start sessions to fix the flaky tests?' });
  assert.match(asked[0], /^c0c0c0c0 {2}running, asked a question {2}Orchestrator$/);
  assert.ok(asked.includes('  asked: Shall I start sessions to fix the flaky tests?'));
  const job = describe({ ...base, shells: 1, jobs: ['Run the test suite'] });
  assert.match(job[0], /running, waiting on a job/);
  assert.ok(job.includes('  running: Run the test suite'));
  const prod = describe({ ...base, asks: true, question: null, tainted: true });
  assert.match(prod[0], /running, asked a question/);
  assert.ok(!prod.some((l) => l.startsWith('  asked:')));
  assert.match(describe(base)[0], /running, done/);
});

test('new --separate asks for work of its own, and says so', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { session: { ...started, separate: true } }]] });
  assert.equal(await run({ ...args, argv: ['new', '--separate', 'Audit', 'the', 'refund', 'flow'] }), 0);
  assert.deepEqual(out.calls[0].body, { prompt: 'Audit the refund flow', separate: true });
  assert.match(out.stdout, /^Started session eb7082e2: CSV export, on its own\n/);
});

test('agent new --wait starts a helper beside this session\'s agent, waits for it to work and answer, and prints what it said', async () => {
  const sentAt = new Date(Date.now() - 1000).toISOString();
  const later = new Date(Date.now() + 60_000).toISOString();
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { agent: { id: 'agent-2', agent: 'claude' } }],
    [200, { agents: [{ id: 'agent-2', state: 'idle', heldIds: [] }] }],
    [200, { entries: [] }],
    [200, { agents: [{ id: 'agent-2', state: 'working', heldIds: [] }] }],
    [200, { agents: [{ id: 'agent-2', state: 'done', heldIds: [] }] }],
    [200, { entries: [{ role: 'user', text: 'Look into the flaky test', at: sentAt }, { role: 'tool', text: 'npm test', at: later }, { role: 'assistant', text: 'It races on the clock: fixed with a fake timer.', at: later }] }],
  ] });
  assert.equal(await run({ ...args, argv: ['agent', 'new', 'Look', 'into', 'the', 'flaky', 'test', '--wait'] }), 0);
  assert.deepEqual(out.calls.map((c) => `${c.method} ${c.url.replace('http://10.8.0.1:7691', '')}`), [
    'POST /agents', 'GET /agents', 'GET /agents/agent-2/transcript?limit=20', 'GET /agents', 'GET /agents', 'GET /agents/agent-2/transcript?limit=50',
  ]);
  assert.deepEqual(out.calls[0].body, { prompt: 'Look into the flaky test' });
  assert.match(out.stdout, /^Started agent-2: claude, beside this session's own agent, in this checkout\nagent-2 {2}done\n\[said \d\d:\d\d\] It races on the clock: fixed with a fake timer\.\n$/);
});

test('agent list, send, read and stop', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { agents: [{ id: 'agent-2', state: 'working', agent: 'codex', model: 'gpt-5' }] }],
    [200, { ok: true, held: true }],
    [200, { entries: [{ role: 'user', text: 'Write the tests', at: null }, { role: 'assistant', text: 'Wrote 3.', at: null }] }],
    [200, { ok: true }],
  ] });
  assert.equal(await run({ ...args, argv: ['agent', 'list'] }), 0);
  assert.equal(await run({ ...args, argv: ['agent', 'send', 'agent-2', 'Also', 'rounding'] }), 0);
  assert.equal(await run({ ...args, argv: ['agent', 'read', 'agent-2', '--last', '2'] }), 0);
  assert.equal(await run({ ...args, argv: ['agent', 'stop', 'agent-2'] }), 0);
  assert.equal(out.stdout, 'agent-2  working  codex gpt-5\nHeld for agent-2: it gets it once its turn ends\n[asked] Write the tests\n[said] Wrote 3.\nStopped agent-2\n');
  assert.deepEqual(out.calls[1].body, { text: 'Also rounding' });
  assert.equal(await run({ ...args, argv: ['agent', 'send', 'claude', 'x'] }), 1);
  assert.match(out.stderr, /give the agent's id/);
});

test('send --wait prints the other session\'s reply; a wait on one waiting on this says so; reply never waits; --help anywhere', async () => {
  const child = { ...started, id: 'c0c0c0c0', status: 'running', state: 'working', title: 'README summary' };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { sent: true, sentAt: '2026-11-24T17:10:00.000Z', session: child }],
    [200, { session: child, reply: { text: 'Developers or customers?', at: '2026-11-24T17:11:00.000Z' } }],
    [200, { session: { ...child, id: 'aaaa0001', title: 'Repo tour' }, waitingOnYou: true }],
    [200, { sessions: [], startedFrom: { id: 'aaaa0001' } }],
    [200, { sent: true, answeredWait: true, session: { id: 'aaaa0001' } }],
  ] });
  assert.equal(await run({ ...args, argv: ['send', 'c0c0c0c0', 'Ask', 'me', 'first', '--wait'] }), 0);
  assert.match(out.stdout, /\[replied 17:11\] Developers or customers\?\n$/);
  assert.equal(out.calls.filter((c) => c.url.includes('/transcript')).length, 0, 'the reply is the answer: nothing else to read');
  assert.equal(await run({ ...args, argv: ['wait', 'aaaa0001', '--reply'] }), 0);
  assert.match(out.stdout, /it is waiting on this session: answer it with woodshed-session send aaaa0001 "<answer>"/);
  const before = out.stdout.length;
  assert.equal(await run({ ...args, argv: ['reply', 'Customers.'] }), 0);
  assert.doesNotMatch(out.stdout.slice(before), /Wait for it with/, 'a reply may be what the other waits for: never waited on');
  const help = io();
  assert.equal(await run({ ...help.args, argv: ['new', '--help'] }), 0);
  assert.match(help.out.stdout, /^Usage: woodshed-session <command>/);
  assert.equal(help.out.calls.length, 0);
});

test('agent --wait sees a turn too short to be seen working by what it wrote since', async () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { ok: true }],
    [200, { agents: [{ id: 'agent-2', state: 'done', heldIds: [] }] }],
    [200, { entries: [{ role: 'assistant', text: 'Yes: 42.', at: later }] }],
    [200, { entries: [{ role: 'user', text: 'Is it 42?', at: later }, { role: 'assistant', text: 'Yes: 42.', at: later }] }],
  ] });
  assert.equal(await run({ ...args, argv: ['agent', 'send', 'agent-2', 'Is', 'it', '42?', '--wait'] }), 0);
  assert.doesNotMatch(out.stdout, /did not take it up/);
  assert.match(out.stdout, /\[said \d\d:\d\d\] Yes: 42\.\n$/);
});

test('reply --question sends it as a question', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: { id: 'aaaa0001' } }], [200, { sent: true }]] });
  assert.equal(await run({ ...args, argv: ['reply', '--question', 'Developers', 'or', 'customers?'] }), 0);
  assert.deepEqual(out.calls[1].body, { text: 'Developers or customers?', question: true });
});

test('a question ends the turn: --question with --wait is refused, and nothing is sent', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { sessions: [], startedFrom: { id: 'aaaa0001' } }]] });
  assert.equal(await run({ ...args, argv: ['reply', '--question', '--wait', 'Developers', 'or', 'customers?'] }), 1);
  assert.match(out.stderr, /--question asks and ends the turn/);
  assert.equal(out.calls.filter((c) => c.method === 'POST').length, 0);
});

const IMAGE_ENV = { WOODSHED_CONSOLE_URL: 'http://10.8.0.1:7691/', SESSION_TOKEN: 'session-token' };
const builds = (latest, more = {}) => ({
  project: 'app', repo: 'acme/app',
  builds: {
    current: { id: 'b-41', corePin: '0cc7d85a1b2c3d4e5f60718293a4b5c6d7e8f901', repoCommit: 'c0ffee1', pushedAt: '2026-12-03T09:00:00Z' },
    serving: { id: 'b-41', corePin: '0cc7d85', repoCommit: 'c0ffee1', pushedAt: '2026-12-03T09:00:00Z' },
    latest, newerWanted: false, ...more,
  },
});

test('image asks GET /image-builds on the session\'s own token, with the commit its image was built from, and needs no start token', async () => {
  const { out, args } = io({ env: IMAGE_ENV, files: { '/work/build-sha': 'c0ffee1aa\n' }, answers: [[200, builds({ id: 'b-42', state: 'building', corePin: 'b77e314a', repoCommit: 'c0ffee1', startedAt: '2026-12-03T10:12:00Z' }, { newerWanted: true })]] });
  assert.equal(await run({ ...args, argv: ['image'] }), 0);
  assert.deepEqual(out.calls, [{ url: 'http://10.8.0.1:7691/image-builds?builtFrom=c0ffee1aa', method: undefined, auth: 'Bearer session-token', body: null }]);
  assert.equal(out.stdout, [
    'Session image builds of acme/app',
    '  This session runs: build b-41 (core 0cc7d85a1b2c, repo c0ffee1, pushed 2026-12-03 09:00 UTC)',
    '  New sessions get: build b-41 (core 0cc7d85, repo c0ffee1, pushed 2026-12-03 09:00 UTC)',
    '  Newest build:      b-42, building (core b77e314a, repo c0ffee1, started 2026-12-03 10:12 UTC)',
    '  A newer image is wanted than the one new sessions get: sessions started now get the old one. Wait with woodshed-session image --wait.',
    '',
  ].join('\n'));
});

test('image --json prints the console\'s answer; no builds, a failed one and an image the console cannot place read plainly', async () => {
  const answer = builds({ id: 'b-42', state: 'failed', failure: 'npm ci: ERESOLVE\nmore lines' }, { current: null });
  const json = io({ env: IMAGE_ENV, answers: [[200, answer]] });
  assert.equal(await run({ ...json.args, argv: ['image', '--json'] }), 0);
  assert.deepEqual(JSON.parse(json.out.stdout), answer);
  assert.equal(json.out.calls[0].url, 'http://10.8.0.1:7691/image-builds', 'no build-sha file: no commit sent');
  const lines = imageLines(answer).join('\n');
  assert.match(lines, /This session runs: an image the console cannot place/);
  assert.match(lines, /Newest build: {6}b-42, failed\n {4}failed: npm ci: ERESOLVE$/);
  assert.deepEqual(imageLines({ repo: 'acme/web', builds: null }), ['No session image builds for acme/web: the console has none on record.']);
});

test('image says why when the console builds no images, predates the route, or the session has no session API', async () => {
  const none = io({ env: IMAGE_ENV, answers: [[404, { error: 'this console builds no session images: nothing to say about their builds' }]] });
  assert.equal(await run({ ...none.args, argv: ['image'] }), 1);
  assert.match(none.out.stderr, /builds no session images/);
  const old = io({ env: IMAGE_ENV, answers: [[404, { error: 'not found' }]] });
  assert.equal(await run({ ...old.args, argv: ['image'] }), 1);
  assert.match(old.out.stderr, /a console from before GET \/image-builds/);
  const bare = io({ env: { WOODSHED_CONSOLE_URL: 'http://10.8.0.1:7691' } });
  assert.equal(await run({ ...bare.args, argv: ['image'] }), 1);
  assert.match(bare.out.stderr, /SESSION_TOKEN/);
  assert.equal(bare.out.calls.length, 0);
  const words = io({ env: IMAGE_ENV });
  assert.equal(await run({ ...words.args, argv: ['image', '--timeout', '5'] }), 1);
  assert.match(words.out.stderr, /--timeout is for --wait/);
});

test('image --wait asks until the newest build is pushed with no newer one wanted, saying each change once', async () => {
  let clock = Date.parse('2026-12-03T10:00:00Z');
  const queued = builds({ id: 'b-42', state: 'queued' }, { newerWanted: true });
  const building = builds({ id: 'b-42', state: 'building' }, { newerWanted: true });
  const pushed = builds({ id: 'b-42', state: 'pushed', pushedAt: '2026-12-03T10:20:00Z' });
  const { out, args } = io({ env: IMAGE_ENV, answers: [[200, queued], [200, building], [200, building], [200, pushed]] });
  const slept = [];
  const code = await run({ ...args, argv: ['image', '--wait'], now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
  assert.equal(code, 0);
  assert.equal(out.calls.length, 4);
  assert.deepEqual(slept, [20_000, 20_000, 20_000]);
  assert.match(out.stdout, /^10:00 UTC {2}newest build b-42: queued, a newer image is wanted\n10:00 UTC {2}newest build b-42: building, a newer image is wanted\n10:01 UTC {2}newest build b-42: pushed\nSession image builds/);
  assert.match(out.stdout, /New sessions get the newest image\.\n$/);
});

test('image --wait ends at a failed build with 1, and gives up after --timeout', async () => {
  let clock = 0;
  const failed = io({ env: IMAGE_ENV, answers: [[200, builds({ id: 'b-42', state: 'building' })], [200, builds({ id: 'b-42', state: 'failed', failure: 'docker: no space left' })]] });
  assert.equal(await run({ ...failed.args, argv: ['image', '--wait', '--json'], now: () => clock, sleep: async (ms) => { clock += ms; } }), 1);
  assert.equal(JSON.parse(failed.out.stdout).waited, 'failed');
  clock = 0;
  const building = builds({ id: 'b-42', state: 'building' });
  const slow = io({ env: IMAGE_ENV, answers: Array.from({ length: 10 }, () => [200, building]) });
  assert.equal(await run({ ...slow.args, argv: ['image', '--wait', '--timeout', '1'], now: () => clock, sleep: async (ms) => { clock += ms; } }), 1);
  assert.equal(slow.out.calls.length, 3, 'asked at 0, 20 and 40 s: none once the minute is up');
  assert.match(slow.out.stdout, /Still not done after 1 min/);
  const none = io({ env: IMAGE_ENV, answers: [[200, { project: 'x', repo: 'acme/x', builds: null }]] });
  assert.equal(await run({ ...none.args, argv: ['image', '--wait'] }), 0, 'no builds: nothing to wait for');
  assert.equal(buildsSettled({ latest: { state: 'pushed' }, newerWanted: true }), null, 'pushed, but a newer one is wanted and not queued yet');
});

test('image --wait takes a console restart or a failing hook as a missed ask, and stops at once on a refusal', async () => {
  let clock = 0;
  const building = builds({ id: 'b-42', state: 'building' });
  const pushed = builds({ id: 'b-42', state: 'pushed' });
  const { out, args } = io({ env: IMAGE_ENV, answers: [[200, building], [502, { error: 'the console could not read its image builds: try again' }], [504, { error: 'slow' }], [200, pushed]] });
  assert.equal(await run({ ...args, argv: ['image', '--wait'], now: () => clock, sleep: async (ms) => { clock += ms; } }), 0);
  assert.equal(out.calls.length, 4);
  assert.match(out.stdout, /missed an ask: the console could not read its image builds: try again; asking again\n/);
  assert.match(out.stdout, /newest build b-42: pushed/);
  clock = 0;
  const gone = io({ env: IMAGE_ENV, answers: [[200, building], [401, { error: 'unauthorized' }]] });
  assert.equal(await run({ ...gone.args, argv: ['image', '--wait'], now: () => clock, sleep: async (ms) => { clock += ms; } }), 1);
  assert.match(gone.out.stderr, /no longer active/);
  const down = io({ env: IMAGE_ENV });
  down.args.fetch = async () => { throw Object.assign(new Error('fetch failed'), { cause: { message: 'connect ECONNREFUSED' } }); };
  assert.equal(await run({ ...down.args, argv: ['image', '--wait'] }), 1, 'a first ask that fails is no wait yet');
  assert.match(down.out.stderr, /ECONNREFUSED/);
});

test('image --wait asks nothing past its budget, and an answer with no newest build cannot end it with 0', async () => {
  let clock = 0;
  const timeouts = [];
  const { args } = io({ env: IMAGE_ENV, answers: Array.from({ length: 10 }, () => [200, builds({ id: 'b-42', state: 'building' })]) });
  const fetchFn = args.fetch;
  args.fetch = async (url, init) => { timeouts.push(init.signal); return fetchFn(url, init); };
  assert.equal(await run({ ...args, argv: ['image', '--wait', '--timeout', '1'], now: () => clock, sleep: async (ms) => { clock += ms; } }), 1);
  assert.equal(timeouts.length, 3, 'asked at 0, 20 and 40 s: none once the minute is up');
  const partial = io({ env: IMAGE_ENV, answers: [[200, { repo: 'acme/app', builds: { serving: { id: 'b-41' } } }]] });
  assert.equal(await run({ ...partial.args, argv: ['image', '--wait'] }), 1);
  assert.match(partial.out.stdout, /does not say the newest build's state/);
  assert.equal(buildsSettled({ serving: { id: 'b-41' }, newerWanted: true }), null, 'a newer image wanted is waited on');
  assert.equal(buildsSettled({ latest: { state: 'done' } }), 'unknown');
});

test('show opens a session beside this one on the person\'s page, on the start token, and says how many pages did', async () => {
  const files = { '/tmp/token': TOKEN };
  const { out, args } = io({ files, answers: [[200, { shown: 1, pages: 2 }]] });
  assert.equal(await run({ ...args, argv: ['show', 'c0c0c0c0', '--tab', 'review'] }), 0);
  assert.deepEqual(out.calls, [{ url: 'http://10.8.0.1:7691/sessions/show', method: 'POST', auth: `Bearer ${TOKEN}`, body: { id: 'c0c0c0c0', where: 'beside', tab: 'review' } }]);
  assert.equal(out.stdout, 'shown beside this session on 1 page\n');

  const below = io({ files, answers: [[200, { shown: 0, pages: 1 }]] });
  assert.equal(await run({ ...below.args, argv: ['show', 'c0c0c0c0', '--below'] }), 1);
  assert.deepEqual(below.out.calls[0].body, { id: 'c0c0c0c0', where: 'below' });
  assert.equal(below.out.stdout, 'not shown: no open page has this session\n');

  const none = io({ files, answers: [[200, { shown: 0, pages: 0 }]] });
  assert.equal(await run({ ...none.args, argv: ['show', 'c0c0c0c0', '--replace', '--json'] }), 1, 'not shown, as the words say');
  assert.deepEqual(JSON.parse(none.out.stdout), { shown: 0, pages: 0 });
  assert.equal(none.out.calls[0].body.where, 'replace');
});

test('show says when the person turned it off, and refuses what is not a show', async () => {
  const files = { '/tmp/token': TOKEN };
  const off = io({ files, answers: [[409, { off: true, error: '@joel turned off Let my sessions arrange my page on My settings: nothing was opened' }]] });
  assert.equal(await run({ ...off.args, argv: ['show', 'c0c0c0c0'] }), 1);
  assert.equal(off.out.stderr, 'woodshed-session: not shown: @joel turned off Let my sessions arrange my page on My settings: nothing was opened\n');
  for (const argv of [['show'], ['show', 'nope'], ['show', 'c0c0c0c0', 'babababa'], ['show', 'c0c0c0c0', '--tab', 'app'], ['show', 'c0c0c0c0', '--beside', '--below']]) {
    const { out, args } = io({ files });
    assert.notEqual(await run({ ...args, argv }), 0, argv.join(' '));
    assert.equal(out.calls.length, 0, argv.join(' '));
  }
});

test('a session out of memory says so, and what to do, in get, list, wait and read', async () => {
  const memory = { kind: 'killed', word: 'out of memory', at: '2026-11-24T11:05:00.000Z', kills: 1, said: 'Out of memory: a process in this session was killed.', next: 'Stop it and resume it.' };
  const child = { ...started, id: 'c0c0c0c0', status: 'running', state: 'working', memory };
  assert.match(describe(child)[0], /^c0c0c0c0 {2}running, out of memory {2}CSV export$/);
  assert.deepEqual(describe(child).slice(-2), ['  Out of memory: a process in this session was killed. (since 11:05 UTC)', '  next: Stop it and resume it.']);
  assert.match(describe({ ...child, status: 'stopped', memory: { ...memory, kind: 'container' } })[0], /^c0c0c0c0 {2}stopped, out of memory /);
  assert.deepEqual(describe({ ...child, memory: { ...memory, kind: 'near', word: null, said: 'Nearly out of memory: 7.6 GB of 8 GB in use.' } }).at(-2), '  Nearly out of memory: 7.6 GB of 8 GB in use. (since 11:05 UTC)');
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { entries: [{ role: 'assistant', text: 'Running the tests.', at: '2026-11-24T11:02:00.000Z' }], memory }],
    [200, { session: child, memory }],
    [409, { error: 'session c0c0c0c0 is not running: Out of memory: the session\'s container was killed. Resume it to read its conversation' }],
  ] });
  assert.equal(await run({ ...args, argv: ['read', 'c0c0c0c0'] }), 0);
  assert.match(out.stdout, /^Out of memory: a process in this session was killed\. \(since 11:05 UTC\)\nnext: Stop it and resume it\.\n\[said 11:02\] Running the tests\.\n/);
  assert.equal(await run({ ...args, argv: ['wait', 'c0c0c0c0'] }), 0);
  assert.match(out.stdout, /c0c0c0c0 {2}running, out of memory[\s\S]*next: Stop it and resume it/);
  assert.equal(await run({ ...args, argv: ['read', 'c0c0c0c0'] }), 1);
  assert.match(out.stderr, /container was killed\. Resume it/);
});

const aTodo = { id: '0a1b2c3d', owner: 'joel', title: 'Check the export', doneAt: null, links: [{ url: 'https://github.com/o/r/issues/12' }], sessions: [] };

test('todo add posts the title, its links and whose it is, on the start token', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { todo: aTodo }], [201, { todo: { ...aTodo, owner: 'mia' } }], [201, { todo: aTodo }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'add', 'Check', 'the export', '--link', 'https://github.com/o/r/issues/12', '--link', 'https://example.com/a'] }), 0);
  assert.deepEqual(out.calls[0], { url: 'http://10.8.0.1:7691/todos', method: 'POST', auth: `Bearer ${TOKEN}`, body: { title: 'Check the export', links: ['https://github.com/o/r/issues/12', 'https://example.com/a'] } });
  assert.match(out.stdout, /^Added to @joel's todos: 0a1b2c3d {2}Check the export\n$/);
  await run({ ...args, argv: ['todo', 'add', '--for', '@mia', 'Review it'] });
  assert.deepEqual(out.calls[1].body, { title: 'Review it', owner: 'mia' });
  await run({ ...args, argv: ['todo', 'add', 'Rotate the key', '--notes', 'before Friday'] });
  assert.deepEqual(out.calls[2].body, { title: 'Rotate the key', notes: 'before Friday' });
});

test('todo add needs a title and one owner, and todo list prints each todo', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { todos: [aTodo, { ...aTodo, id: '0a1b2c3e', title: 'Rotate', links: [], doneAt: 1 }] }], [404, { error: 'Todos are off for you: turn them on in My settings', off: true }], [403, { error: 'this session has seen production data: it sends nothing to, and starts nothing in, another session. Ask your person here' }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'add'] }), 1);
  assert.match(out.stderr, /give the todo's title/);
  assert.equal(await run({ ...args, argv: ['todo', 'add', 'x', '--team'] }), 2, 'there are no team todos');
  assert.match(out.stderr, /unknown option --team/);
  assert.equal(await run({ ...args, argv: ['todo', 'add', 'x', '--for', 'not a login'] }), 1);
  assert.equal(out.calls.length, 0);
  assert.equal(await run({ ...args, argv: ['todo', 'list'] }), 0);
  assert.equal(out.calls[0].url, 'http://10.8.0.1:7691/todos');
  assert.match(out.stdout, /^0a1b2c3d {2}open {2}@joel {2}Check the export\n {2}https:\/\/github.com\/o\/r\/issues\/12\n0a1b2c3e {2}done {2}@joel {2}Rotate\n$/);
  assert.equal(await run({ ...args, argv: ['todo', 'list'] }), 1, 'the person\'s Todos are off');
  assert.match(out.stderr, /Todos are off for you: turn them on in My settings/);
  assert.equal(await run({ ...args, argv: ['todo', 'add', 'x'] }), 1, 'a tainted session is refused by the console');
  assert.match(out.stderr, /production data/);
});

test('todo list and add print what a teammate typed with no control character, and --json as it is', async () => {
  const sly = { ...aTodo, owner: 'mi\u001b[2Ja', title: 'a\u001b]0;pwned\u0007b\nc\u202ed', links: [{ url: 'https://x.test/\u001b[2J' }] };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { todos: [sly] }], [200, { todos: [sly] }], [201, { todo: sly }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'list'] }), 0);
  assert.doesNotMatch(out.stdout, /[\u0000-\u0009\u000b-\u001f\u202e]/);
  assert.equal(out.stdout.split('\n').length, 3, 'its newline does not make a line of its own');
  out.stdout = '';
  assert.equal(await run({ ...args, argv: ['todo', 'list', '--json'] }), 0);
  assert.equal(JSON.parse(out.stdout).todos[0].title, sly.title);
  out.stdout = '';
  assert.equal(await run({ ...args, argv: ['todo', 'add', 'x'] }), 0);
  assert.doesNotMatch(out.stdout, /[\u0000-\u0009\u000b-\u001f\u202e]/);
});

test('todo done marks a todo done now, or ties it to this session with --when-merged, and needs an id', async () => {
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { todo: { ...aTodo, doneAt: 1 } }], [200, { todo: { ...aTodo, sessions: ['aaaa0001'] }, whenMerged: true }], [404, { error: 'no such todo' }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'done'] }), 1);
  assert.match(out.stderr, /give the todo's id/);
  assert.equal(await run({ ...args, argv: ['todo', 'done', 'nope'] }), 1);
  assert.equal(out.calls.length, 0);
  assert.equal(await run({ ...args, argv: ['todo', 'done', '0a1b2c3d'] }), 0);
  assert.deepEqual(out.calls[0], { url: 'http://10.8.0.1:7691/todos/0a1b2c3d/done', method: 'POST', auth: `Bearer ${TOKEN}`, body: { when: 'now' } });
  assert.match(out.stdout, /^Done: 0a1b2c3d {2}Check the export\n$/);
  out.stdout = '';
  assert.equal(await run({ ...args, argv: ['todo', 'done', '0a1b2c3d', '--when-merged'] }), 0);
  assert.deepEqual(out.calls[1].body, { when: 'merged' });
  assert.match(out.stdout, /^Tied to this session: 0a1b2c3d {2}Check the export\nThe console marks it done once this session's pull request merges\.\n$/);
  assert.equal(await run({ ...args, argv: ['todo', 'done', '0a1b2c3e'] }), 1);
  assert.match(out.stderr, /no such todo/);
});

test('todo show, edit, step, link, unlink, hand-over, reopen and remove call the todo\'s routes', async () => {
  const full = { ...aTodo, project: 'web', notes: 'Dates are off', steps: [{ text: 'Find it', done: false }, { text: 'Fix it', done: true }] };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [
    [200, { todo: full }], [200, { todo: full }], [200, { todo: full }], [200, { todo: full }],
    [200, { todo: full }], [200, { todo: full }], [200, { todo: { ...full, owner: 'mia' } }], [200, { todo: full }], [200, { removed: '0a1b2c3d' }],
  ] });
  const base = 'http://10.8.0.1:7691/todos/0a1b2c3d';
  assert.equal(await run({ ...args, argv: ['todo', 'show', '0a1b2c3d'] }), 0);
  assert.deepEqual([out.calls[0].method, out.calls[0].url], ['GET', base]);
  assert.match(out.stdout, /project: web\n.*\n {2}notes:\n {4}Dates are off\n {2}1\. \[ \] Find it\n {2}2\. \[x\] Fix it\n$/);
  assert.equal(await run({ ...args, argv: ['todo', 'edit', '0a1b2c3d', '--title', 'Fix the CSV export', '--project', ''] }), 0);
  assert.deepEqual(out.calls[1].body, { title: 'Fix the CSV export', project: null });
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'done', '1'] }), 0);
  assert.equal(out.calls[2].method, 'GET', 'reads the steps first');
  assert.deepEqual(out.calls[3], { url: `${base}/steps`, method: 'POST', auth: `Bearer ${TOKEN}`, body: { index: 0, text: 'Find it', done: true } }, 'that one step, with its text as read: never the whole list');
  assert.equal(await run({ ...args, argv: ['todo', 'link', '0a1b2c3d', 'https://example.com/a'] }), 0);
  assert.deepEqual([out.calls[4].url, out.calls[4].body], [`${base}/links`, { url: 'https://example.com/a' }]);
  assert.equal(await run({ ...args, argv: ['todo', 'unlink', '0a1b2c3d', 'https://example.com/a'] }), 0);
  assert.equal(out.calls[5].url, `${base}/links/remove`);
  out.stdout = '';
  assert.equal(await run({ ...args, argv: ['todo', 'hand-over', '0a1b2c3d', '@mia', '--note', 'yours now'] }), 0);
  assert.deepEqual([out.calls[6].url, out.calls[6].body], [`${base}/hand-over`, { to: 'mia', note: 'yours now' }]);
  assert.match(out.stdout, /^Handed to @mia: 0a1b2c3d {2}Check the export\n$/);
  out.stdout = '';
  assert.equal(await run({ ...args, argv: ['todo', 'reopen', '0a1b2c3d'] }), 0);
  assert.deepEqual([out.calls[7].url, out.calls[7].body], [`${base}/done`, { done: false }]);
  assert.match(out.stdout, /^Open again:/);
  assert.equal(await run({ ...args, argv: ['todo', 'remove', '0a1b2c3d'] }), 0);
  assert.equal(out.calls[8].url, `${base}/remove`);
});

test('todo step checks its number and verb, edit needs a field, and a bad id or verb calls nothing', async () => {
  const full = { ...aTodo, steps: [{ text: 'Find it', done: false }] };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { todo: full }], [200, { todo: full }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'edit', '0a1b2c3d'] }), 1);
  assert.match(out.stderr, /give --title, --notes or --project/);
  assert.equal(await run({ ...args, argv: ['todo', 'show', 'nope'] }), 1);
  assert.equal(await run({ ...args, argv: ['todo', 'frob', '0a1b2c3d'] }), 1);
  assert.equal(out.calls.length, 0);
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'done', '2'] }), 1);
  assert.match(out.stderr, /give the step's number, 1 to 1/);
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'frob'] }), 1);
  assert.equal(out.calls.length, 1, 'read, never written');
});

test('todo start starts a session on the todo with the given prompt and new\'s options', async () => {
  const session = { id: '5e550000', title: 'Fix the export', url: 'https://console.example/s/5e550000', status: 'queued' };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[201, { session, todo: aTodo }], [201, { session, todo: aTodo }]] });
  assert.equal(await run({ ...args, argv: ['todo', 'start', '0a1b2c3d'] }), 0);
  assert.deepEqual([out.calls[0].url, out.calls[0].body], ['http://10.8.0.1:7691/todos/0a1b2c3d/start', {}]);
  assert.match(out.stdout, /^Started session 5e550000 on the todo 0a1b2c3d: Fix the export, as part of this session's work\n/);
  assert.equal(await run({ ...args, argv: ['todo', 'start', '0a1b2c3d', 'Only the dates', '--separate', '--agent', 'codex'] }), 0);
  assert.deepEqual(out.calls[1].body, { prompt: 'Only the dates', agent: 'codex', separate: true });
});

test('todo step add sends the one step and reads nothing; remove and open send the step\'s number and text; a 409 is said', async () => {
  const full = { ...aTodo, steps: [{ text: 'Find it', done: true }, { text: 'Fix it', done: false }] };
  const { out, args } = io({ files: { '/tmp/token': TOKEN }, answers: [[200, { todo: full }], [200, { todo: full }], [200, { todo: full }], [200, { todo: full }], [409, { error: 'that step changed since it was read: read the todo again' }]] });
  const base = 'http://10.8.0.1:7691/todos/0a1b2c3d';
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'add', 'Ship', 'it'] }), 0);
  assert.deepEqual([out.calls[0].url, out.calls[0].body], [`${base}/steps`, { add: 'Ship it' }]);
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'remove', '2'] }), 0);
  assert.deepEqual(out.calls[2].body, { index: 1, text: 'Fix it', remove: true });
  assert.equal(await run({ ...args, argv: ['todo', 'step', '0a1b2c3d', 'open', '1'] }), 1);
  assert.deepEqual(out.calls[4].body, { index: 0, text: 'Find it', done: false });
  assert.match(out.stderr, /that step changed since it was read/);
});
