import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { ACTIONS_ISSUER, createActionsVerifier } from './actionsOidc.mjs';
import { jwkOf, signJwt } from './oidcIssuer.mjs';
import { createWorkflowRuns, parseWorkflowReport } from './workflowRuns.mjs';

const AUDIENCE = 'https://woodshed.example';
const NOW = Date.parse('2026-10-21T10:00:00.000Z');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = jwkOf(publicKey);
const jwks = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });

const FILE = '.github/workflows/post-deploy-qa.yml';
const REF = `o/r/${FILE}@refs/heads/main`;
let jti = 0;
function token(claims = {}, { key = privateKey } = {}) {
  const seconds = NOW / 1000;
  return signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: jwk.kid },
    payload: {
      iss: ACTIONS_ISSUER, aud: AUDIENCE, repository: 'o/r', job_workflow_ref: REF, workflow_ref: REF, event_name: 'workflow_run',
      actor: 'someone-gone', run_id: '42', jti: `t${jti += 1}`, nbf: seconds - 10, exp: seconds + 300, ...claims,
    },
    privateKey: key,
  });
}

const ENTRY = { workflow: FILE, events: ['workflow_run'], prompt: '.woodshed/qa.md', maxUsd: 10, perDay: 3, whenRunning: 'refuse' };

async function setup(t, { entry = ENTRY, entries = [entry], consoleLinks = true } = {}) {
  const sessions = [];
  const stopped = [];
  const store = { state: {}, save() {} };
  const fleet = {
    sessions: () => sessions,
    find: (id) => sessions.find((s) => s.id === id) ?? null,
    async createSession(args) {
      const session = { id: `0000000${sessions.length + 1}`, repo: args.project.repo, status: 'starting', workflow: args.workflow, startedBy: args.startedBy, args };
      sessions.push(session);
      return session;
    },
    async stop(session, reason) {
      stopped.push([session.id, reason]);
      Object.assign(session, { status: 'stopped', stopReason: reason });
    },
  };
  const runs = createWorkflowRuns({
    config: { publicUrl: AUDIENCE }, store, fleet, projects: () => [{ name: 'r', repo: 'o/r' }],
    workflowsOf: async () => entries, defaultBranchOf: async () => 'main', consoleLinksOf: async () => consoleLinks,
    verify: createActionsVerifier({ fetchImpl: jwks, now: () => NOW }), now: () => NOW,
  });
  const server = http.createServer((req, res) => runs.handle(req, res, new URL(req.url, 'http://c').pathname));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const call = async (method, path, { bearer, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const start = (claims, input = { commit: 'abc', pullRequests: [1, 2] }) => call('POST', '/api/workflow-runs', { bearer: token(claims), body: { input } });
  return { call, start, sessions, stopped, store, fleet };
}

test('a listed workflow on the default branch starts a session of its own, and reads its result', async (t) => {
  const { call, start, sessions } = await setup(t);
  const started = await start();
  assert.equal(started.status, 202);
  assert.deepEqual(started.body, { id: '00000001', status: 'starting', url: `${AUDIENCE}/s/00000001` });
  const [session] = sessions;
  assert.equal(session.startedBy, 'workflow:post-deploy-qa', 'never the run\'s actor');
  assert.equal(session.args.kind, 'task');
  assert.deepEqual(session.workflow, {
    file: FILE, prompt: '.woodshed/qa.md', maxUsd: 10, input: '{"commit":"abc","pullRequests":[1,2]}', event: 'workflow_run', runUrl: 'https://github.com/o/r/actions/runs/42',
  });

  const running = await call('GET', '/api/workflow-runs/00000001', { bearer: token() });
  assert.deepEqual([running.status, running.body.status, running.body.conclusion], [200, 'starting', null]);
  Object.assign(session.workflow, { reported: true, conclusion: 'success', report: 'All good.', costUsd: 0.5 });
  const done = await call('GET', '/api/workflow-runs/00000001', { bearer: token() });
  assert.deepEqual(done.body, { id: '00000001', status: 'done', conclusion: 'success', report: 'All good.', costUsd: 0.5, url: `${AUDIENCE}/s/00000001` });
});

test('an entry\'s Slack channel goes with its run', async (t) => {
  const { start, sessions } = await setup(t, { entry: { ...ENTRY, slack: 'engineering' } });
  await start();
  assert.equal(sessions[0].workflow.slack, 'engineering');
});

test('a run that ended without a report reads as no result', async (t) => {
  const { call, start, sessions } = await setup(t, { consoleLinks: false });
  const started = await start();
  assert.equal(started.body.url, null, 'consoleLinks: false names no console address');
  Object.assign(sessions[0], { status: 'failed', error: 'the image was not found\nmore' });
  const res = await call('GET', '/api/workflow-runs/00000001', { bearer: token() });
  assert.deepEqual([res.body.status, res.body.conclusion, res.body.report], ['done', 'error', 'The session failed to start. The console shows why.']);
  Object.assign(sessions[0], { status: 'stopped', stopReason: 'idle' });
  assert.equal((await call('GET', '/api/workflow-runs/00000001', { bearer: token() })).body.report, 'The run ended without a report: idle');
});

test('only the listed file, on the default branch, for a listed event, with GitHub\'s own token', async (t) => {
  const { call, start, sessions } = await setup(t);
  const refused = async (claims, status, pattern) => {
    const res = await start(claims);
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.match(res.body.error, pattern);
  };
  const onBranch = `o/r/${FILE}@refs/heads/evil`;
  await refused({ job_workflow_ref: onBranch, workflow_ref: onBranch }, 403, /names no workflow session/);
  const other = 'o/r/.github/workflows/other.yml@refs/heads/main';
  await refused({ job_workflow_ref: other, workflow_ref: other }, 403, /names no workflow session/);
  // Another workflow calling the listed one as a reusable workflow.
  await refused({ workflow_ref: 'o/r/.github/workflows/evil.yml@refs/heads/evil' }, 403, /names no workflow session/);
  await refused({ job_workflow_ref: `evil/r/${FILE}@refs/heads/main` }, 403, /names no workflow session/);
  await refused({ event_name: 'push' }, 403, /not push/);
  await refused({ repository: 'o/elsewhere' }, 403, /not one of this console's repos/);
  await refused({ aud: 'https://other.example' }, 401, /audience/);
  await refused({ exp: NOW / 1000 - 3600 }, 401, /expired/);
  await refused({ iss: 'https://evil.example' }, 401, /not GitHub Actions/);
  const forged = await call('POST', '/api/workflow-runs', { bearer: token({}, { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }) });
  assert.deepEqual([forged.status, forged.body.error], [401, 'the token\'s signature is not GitHub\'s']);
  assert.equal((await call('POST', '/api/workflow-runs')).status, 401);
  assert.equal(sessions.length, 0);
});

test('one token starts one run, one run at a time, and so many a day', async (t) => {
  const { call, start, sessions, store } = await setup(t);
  const bearer = token();
  assert.equal((await call('POST', '/api/workflow-runs', { bearer })).status, 202);
  const busy = await start();
  assert.deepEqual([busy.status, busy.body.id], [409, '00000001']);
  sessions[0].status = 'stopped';
  assert.match((await call('POST', '/api/workflow-runs', { bearer })).body.error, /already started a run/);
  for (const n of [2, 3]) {
    assert.equal((await start()).status, 202, `run ${n}`);
    sessions.at(-1).status = 'stopped';
  }
  const capped = await start();
  assert.equal(capped.status, 429);
  // Yesterday's runs no longer count.
  for (const run of store.state.workflowRuns) run.at = new Date(NOW - 25 * 3_600_000).toISOString();
  assert.equal((await start()).status, 202);
});

test('two calls at once start one run, and whenRunning: replace stops the running one', async (t) => {
  const once = await setup(t);
  const both = await Promise.all([once.start(), once.start()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  const replacing = await setup(t, { entry: { ...ENTRY, whenRunning: 'replace' } });
  await replacing.start();
  assert.equal((await replacing.start()).status, 202);
  assert.deepEqual(replacing.stopped, [['00000001', 'Replaced by a newer run of its workflow']]);
});

test('another workflow cannot read a run, and the input is bounded', async (t) => {
  const nightly = '.github/workflows/nightly.yml';
  const { call, start } = await setup(t, { entries: [ENTRY, { ...ENTRY, workflow: nightly }] });
  await start();
  const ref = `o/r/${nightly}@refs/heads/main`;
  assert.equal((await call('GET', '/api/workflow-runs/00000001', { bearer: token({ job_workflow_ref: ref, workflow_ref: ref }) })).status, 404);
  assert.equal((await start({ job_workflow_ref: ref, workflow_ref: ref }, { x: 'y'.repeat(3000) })).status, 400);
  assert.equal((await call('POST', '/api/workflow-runs', { bearer: token({ job_workflow_ref: ref, workflow_ref: ref }), body: 'nope' })).status, 400);
});

test('parseWorkflowReport takes a conclusion, a report and a cost', () => {
  assert.deepEqual(parseWorkflowReport('{"conclusion":"success","report":"ok","costUsd":null}'), { conclusion: 'success', report: 'ok', costUsd: null });
  assert.throws(() => parseWorkflowReport('{"conclusion":"pass","report":""}'), /conclusion/);
  assert.ok(parseWorkflowReport(JSON.stringify({ conclusion: 'error', report: 'x'.repeat(70_000) })).report.length < 60_100);
});

const TICKETS = { workflow: FILE, events: ['workflow_run'], issues: true, perDay: 3, whenRunning: 'refuse' };

async function issueSetup(t, { entry = TICKETS } = {}) {
  const made = await setup(t, { entry });
  Object.assign(made.fleet, {
    async issueForWorkflow({ number }) {
      if (number === 9) throw Object.assign(new Error('#9 is closed'), { shown: true });
      return { title: `Issue ${number}`, resumeBranch: null };
    },
    async startIssueForWorkflow({ project, number, title, startedBy, workflowIssue }) {
      const session = { id: `0000000${made.sessions.length + 1}`, repo: project.repo, number, title, status: 'starting', startedBy, workflowIssue };
      made.sessions.push(session);
      return session;
    },
  });
  const ask = (body) => made.call('POST', '/api/workflow-runs', { bearer: token(), body });
  return { ...made, ask };
}

test('with issues: true a workflow starts an issue session, one at a time, and reads how it is', async (t) => {
  const { call, ask, sessions, stopped, store } = await issueSetup(t);
  const started = await ask({ issue: 7 });
  assert.deepEqual([started.status, started.body], [202, { id: '00000001', status: 'starting', url: `${AUDIENCE}/s/00000001`, issue: 7 }]);
  assert.deepEqual([sessions[0].startedBy, sessions[0].workflowIssue], ['workflow:post-deploy-qa', { file: FILE, event: 'workflow_run', runUrl: 'https://github.com/o/r/actions/runs/42' }]);
  const read = await call('GET', '/api/workflow-runs/00000001', { bearer: token() });
  assert.deepEqual(read.body, { id: '00000001', status: 'starting', conclusion: null, report: null, costUsd: null, url: `${AUDIENCE}/s/00000001`, issue: 7 });
  const busy = await ask({ issue: 8 });
  assert.deepEqual([busy.status, busy.body.id], [409, '00000001']);
  // Resumed by a person after its run was over: not waited for.
  sessions[0].workflowIssue.over = true;
  assert.equal((await ask({ issue: 8 })).status, 202);
  sessions[1].status = 'stopped';
  assert.equal((await ask({ issue: 10 })).status, 202);
  sessions[2].status = 'stopped';
  assert.equal((await ask({ issue: 11 })).status, 429);
  assert.deepEqual(stopped, []);
  assert.equal(store.state.workflowRuns.length, 3);
});

test('issue is refused without issues: true, and a refused issue stops no running session', async (t) => {
  const plain = await issueSetup(t, { entry: ENTRY });
  const no = await plain.ask({ issue: 7 });
  assert.equal(no.status, 403);
  assert.match(no.body.error, /issues: true/);
  assert.equal(plain.sessions.length, 0);

  const { ask, stopped, sessions } = await issueSetup(t, { entry: { ...TICKETS, whenRunning: 'replace' } });
  assert.match((await ask({ input: {} })).body.error, /names no prompt/);
  for (const issue of ['7', 'o/other#7', 0, 1.5, -1]) assert.equal((await ask({ issue })).status, 400, String(issue));
  assert.equal((await ask({ issue: 7, input: {} })).status, 400);
  assert.equal((await ask({ issue: 7 })).status, 202);
  const closed = await ask({ issue: 9 });
  assert.deepEqual([closed.status, closed.body.error], [409, '#9 is closed']);
  assert.deepEqual(stopped, []);
  assert.equal((await ask({ issue: 8 })).status, 202);
  assert.deepEqual(stopped, [['00000001', 'Replaced by a newer run of its workflow']]);
  assert.equal(sessions.length, 2);
});

test('replace keeps an issue session whose work cannot be pushed, and leaves one a person has', async (t) => {
  const { ask, sessions, stopped, fleet } = await issueSetup(t, { entry: { ...TICKETS, whenRunning: 'replace', perDay: 5 } });
  assert.equal((await ask({ issue: 7 })).status, 202);
  sessions[0].status = 'running';
  const stop = fleet.stop;
  const asked = [];
  fleet.stop = async (session, reason, opts) => {
    asked.push(opts);
    throw Object.assign(new Error('its work could not be pushed (remote: refused)'), { shown: true });
  };
  const kept = await ask({ issue: 8 });
  assert.deepEqual([kept.status, kept.body], [409, { error: 'the running session\'s work could not be pushed, so it keeps running and nothing new started', id: '00000001' }]);
  assert.deepEqual(asked, [{ requireCheckpoint: true }]);
  assert.deepEqual([sessions.length, sessions[0].status], [1, 'running']);

  fleet.stop = stop;
  sessions[0].assignee = 'joel';
  assert.equal((await ask({ issue: 8 })).status, 202);
  assert.deepEqual(stopped, []);
});
