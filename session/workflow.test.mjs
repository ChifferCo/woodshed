import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isolatedEnv } from '../test/isolatedEnv.mjs';

const WORKFLOW_SH = path.join(import.meta.dirname, 'workflow.sh');
const RUN_LOG = path.join(import.meta.dirname, '../shared/qa/runLog.mjs');

const FAKE_CLAUDE = `#!/bin/bash
printf '%s\\n' "$@" > "$FAKE_ARGS"
case "$FAKE" in
  budget) echo '{"type":"result","subtype":"error_max_budget_usd","is_error":true,"total_cost_usd":2.5}'; exit 1 ;;
  silent) echo '{"type":"result","subtype":"success","is_error":false,"result":"Looked, wrote nothing.","total_cost_usd":0.1}' ;;
  long) { printf 'x%.0s' $(seq 1 59990); printf '%s\\n' "$SESSION_TOKEN"; } > .workflow/report.md
     echo success > .workflow/conclusion
     echo '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.1}' ;;
  *) printf 'Cart total is wrong. token=%s\\n' "$SESSION_TOKEN" > .workflow/report.md
     echo failure > .workflow/conclusion
     echo '{"type":"result","subtype":"success","is_error":false,"result":"done","total_cost_usd":1.5}' ;;
esac
`;

async function run(t, { fake = '', promptFile = '.woodshed/qa.md' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-sh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const env = isolatedEnv({ HOME: dir });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { env, stdio: 'pipe' });
  fs.mkdirSync(path.join(repo, '.woodshed'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
  fs.writeFileSync(path.join(repo, '.woodshed/qa.md'), 'Test the cart.\n');
  git('add', '-A');
  git('-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qm', 'x');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.mkdirSync(path.join(dir, 'session/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'session/bin/claude'), FAKE_CLAUDE, { mode: 0o755 });
  const sent = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { sent.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); res.writeHead(204).end(); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const running = path.join(dir, 'running');
  const child = spawn('bash', [WORKFLOW_SH], {
    env: {
      ...env, SESSION_DIR: path.join(dir, 'session'), REPO_DIR: repo, DEFAULT_BRANCH: 'main', WORKFLOW_PROMPT_FILE: promptFile,
      WORKFLOW_MAX_USD: '2', WORKFLOW_INPUT: '{"commit":"abc"}', WORKFLOW_RUN_LOG: RUN_LOG, WORKFLOW_RUNNING: running,
      SESSION_TOKEN: 'session-token-0123456789abcdef', WOODSHED_CONSOLE_URL: `http://127.0.0.1:${server.address().port}`,
      FAKE: fake, FAKE_ARGS: path.join(dir, 'args'),
    },
    stdio: 'ignore',
  });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0);
  assert.equal(fs.existsSync(running), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/workflow-report');
  const args = fs.existsSync(path.join(dir, 'args')) ? fs.readFileSync(path.join(dir, 'args'), 'utf8') : '';
  return { report: sent[0].body, args };
}

test('the run gives claude the prompt, the input and the budget, and sends its report scrubbed', async (t) => {
  const { report, args } = await run(t);
  assert.match(args, /Test the cart\.[\s\S]*\{"commit":"abc"\}/);
  assert.match(args, /--max-budget-usd\n2\n/);
  assert.equal(report.conclusion, 'failure');
  assert.equal(report.costUsd, 1.5);
  assert.match(report.report, /Cart total is wrong/);
  assert.doesNotMatch(report.report, /session-token-0123456789abcdef/);
});

test('a secret across the report\'s size limit is scrubbed before the cut', async (t) => {
  const { report } = await run(t, { fake: 'long' });
  assert.equal(report.report.length <= 60_000, true);
  assert.doesNotMatch(report.report, /session-to/);
});

test('a run over its budget, one with no conclusion, and a missing prompt are no result', async (t) => {
  const budget = await run(t, { fake: 'budget' });
  assert.deepEqual([budget.report.conclusion, budget.report.costUsd], ['error', 2.5]);
  assert.match(budget.report.report, /cost budget of \$2/);
  const silent = await run(t, { fake: 'silent' });
  assert.equal(silent.report.conclusion, 'error');
  assert.match(silent.report.report, /Looked, wrote nothing\.[\s\S]*wrote no conclusion/);
  const missing = await run(t, { promptFile: '.woodshed/none.md' });
  assert.match(missing.report.report, /not on main/);
  assert.equal(missing.args, '', 'claude was not run');
});
