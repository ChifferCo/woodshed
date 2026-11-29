import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createOidcIssuer } from './oidcIssuer.mjs';
import { createMcpRelay } from './mcpRelay.mjs';
import { checkServer, createMcpServers, mcpSettings } from './mcpServers.mjs';
import { createToolApprovals, mayDecide } from './mcpApprovals.mjs';
import { checkToolRules, createToolRules, decide, readRequest } from './mcpToolRules.mjs';

const quietly = (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
};

test('rules are checked, and none at all is no rules', () => {
  assert.equal(checkToolRules(null), null);
  assert.equal(checkToolRules({ tools: {} }), null, 'nothing set is no rules, so the server behaves as before');
  assert.equal(checkToolRules({ mode: 'log' }), null);
  assert.deepEqual(checkToolRules({ tools: { get_issue: 'allow' } }), { mode: 'enforce', tools: { get_issue: 'allow' }, repos: {} });
  assert.throws(() => checkToolRules({ tools: { x: 'maybe' } }), /allow, ask or block/);
  assert.equal(checkToolRules({ tools: { x: 'ask' }, askMinutes: 5 }).askMinutes, 5);
  assert.throws(() => checkToolRules({ tools: { x: 'ask' }, askMinutes: 90 }), /1 to 60/);
  assert.throws(() => checkToolRules({ tools: { 'a*b': 'allow' } }), /not a tool name/);
  assert.throws(() => checkToolRules({ mode: 'dry' }), /enforce or log/);
  assert.throws(() => checkToolRules({ default: 'maybe', tools: {} }), /allow, ask or block/);
  assert.throws(() => checkToolRules({ repos: { nonsense: { tools: { a: 'allow' } } } }), /not a repo/);
  assert.deepEqual(checkToolRules({ tools: { Delete: 'allow', delete: 'block' } }).tools, { Delete: 'block' }, 'a name typed in two cases is one rule, the stricter');
  assert.deepEqual(checkToolRules({ default: 'block', tools: {}, repos: { 'O/R': { default: 'allow', tools: {} } } }).repos, { 'o/r': { default: 'allow', tools: {} } });
});

test('a tool no rule names is blocked unless the rules say allow, an exact rule beats a prefix and the strictest prefix wins', () => {
  const rules = checkToolRules({ tools: { 'get_*': 'allow', 'get_secret*': 'block', 'delete_*': 'block', 'delete_comment': 'allow', Close_Issue: 'block' } });
  assert.equal(decide(rules, 'o/r', 'get_issue').action, 'allow');
  assert.equal(decide(rules, 'o/r', 'get_secret_value').action, 'block', 'a stricter prefix is not undone by a looser one');
  assert.equal(decide(rules, 'o/r', 'delete_issue').action, 'block');
  assert.equal(decide(rules, 'o/r', 'delete_comment').action, 'allow', 'an exact name beats a prefix');
  assert.equal(decide(rules, 'o/r', 'CLOSE_ISSUE').action, 'block', 'matched without case');
  const unlisted = decide(rules, 'o/r', 'brand_new_tool');
  assert.deepEqual([unlisted.action, unlisted.layer], ['block', 'default'], 'a tool that appeared after the rules were set is blocked');
  assert.equal(decide({ ...rules, default: 'allow' }, 'o/r', 'brand_new_tool').action, 'allow', 'unless the admin chose allow');
});

test('a repo\'s rules are read before the server\'s', () => {
  const rules = checkToolRules({ tools: { 'get_*': 'allow', close_issue: 'block' }, repos: { 'acme/api': { tools: { close_issue: 'allow' }, default: 'allow' } } });
  assert.deepEqual(decide(rules, 'Acme/API', 'close_issue'), { action: 'allow', rule: 'close_issue', layer: 'repo' });
  assert.equal(decide(rules, 'acme/web', 'close_issue').action, 'block');
  assert.equal(decide(rules, 'acme/api', 'anything_else').action, 'allow', 'the repo\'s default');
  assert.equal(decide(rules, 'acme/web', 'anything_else').action, 'block');
  assert.equal(decide(rules, null, 'get_x').action, 'allow');
});

test('a request is read as JSON-RPC, a batch included, and what is not understood is refused', () => {
  const body = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x));
  assert.deepEqual(readRequest(body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'a' } })).calls.map((c) => c.tool), ['a']);
  const batch = readRequest(body([{ id: 1, method: 'tools/list' }, { id: 2, method: 'tools/call', params: { name: 'b' } }, { method: 'notifications/initialized' }]));
  assert.equal(batch.batch, true);
  assert.deepEqual(batch.calls.map((c) => c.tool), ['b']);
  assert.equal(readRequest(body('nope')).ok, false);
  assert.equal(readRequest(body([])).ok, false);
  assert.equal(readRequest(body([1])).ok, false);
  assert.equal(readRequest(body({ id: 1, method: 'tools/call', params: {} })).ok, false, 'a call naming no tool');
  assert.equal(readRequest(body({ id: 1, method: 'tools/call', params: { name: ['a'] } })).ok, false);
  assert.equal(readRequest(body({ id: 1, method: 'tasks/run', params: {} })).ok, false, 'a method it does not know');
  assert.equal(readRequest(body({ id: 1, method: 7 })).ok, false);
  assert.equal(readRequest(body({ id: 1 })).ok, false);
  assert.equal(readRequest(body({ id: 1, result: {} })).ok, true, 'a client\'s answer to the server runs no tool');
});

test('rules are kept by server name, logged with who changed them, and go with their server', (t) => {
  const logged = [];
  t.mock.method(console, 'log', (...a) => logged.push(a));
  const store = { state: {}, saved: 0, save() { this.saved += 1; } };
  const rules = createToolRules({ store });
  assert.equal(rules.get('linear'), null);
  rules.set({ name: 'linear', rules: { tools: { 'get_*': 'allow', delete_issue: 'block' } }, by: 'ana' });
  assert.equal(rules.get('linear').tools.delete_issue, 'block');
  assert.equal(rules.all().linear.updatedBy, 'ana');
  assert.match(logged[0][0], /rules set/);
  assert.equal(logged[0][1].by, 'ana');
  assert.ok(logged[0][1].changes.includes('server delete_issue: none -> block'));
  rules.set({ name: 'linear', rules: { mode: 'log', tools: { delete_issue: 'block' } }, by: 'joel' });
  assert.match(logged[1][0], /rules changed/);
  assert.ok(logged[1][1].changes.includes('server get_*: allow -> none'));
  assert.throws(() => rules.set({ name: 'linear', rules: { tools: { x: 'nope' } }, by: 'a' }), /allow, ask or block/);
  assert.equal(rules.get('linear').mode, 'log', 'a refused change leaves the rules as they were');
  rules.forget('linear', 'ana');
  assert.equal(rules.get('linear'), null);
  rules.set({ name: 'linear', rules: null, by: 'ana' });
  assert.equal(rules.get('linear'), null);
});

// A relay in front of a recording upstream MCP server.
async function relayWith(t, rules, { repo = 'o/r', noted = [], production = false, taint = async () => {}, approvals = null, status = 'running', told = [] } = {}) {
  quietly(t);
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      seen.push({ method: req.method, url: req.url, body, length: req.headers['content-length'] });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ran: true } }));
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const issuer = createOidcIssuer({ issuer: 'https://c.test', keyFile: path.join(dir, 'k.pem') });
  const store = { state: { mcpServers: [checkServer({ name: 'linear', url: `http://127.0.0.1:${upstream.address().port}/mcp`, shared: !production, production })] }, save() {} };
  const servers = createMcpServers({ store, settings: mcpSettings({}, 'https://c.test'), lockdown: () => ({ available: true }) });
  const toolRules = createToolRules({ store });
  if (rules) toolRules.set({ name: 'linear', rules, by: 'admin' });
  const session = { ...(production ? { id: 's1', kind: 'task', owner: 'ana' } : { id: 's1', kind: 'issue' }), status };
  let nextId = 0;
  const settled = [];
  const relay = createMcpRelay({ servers, toolRules, approvals, notifyAsk: (s, a) => told.push(a), issuer, repoOf: () => repo,
    fleet: { taint, noteToolCall: (s, e) => { noted.push(e); nextId += 1; return `e${nextId}`; }, settleToolCall: (s, id, outcome, by) => settled.push([id, outcome, by]) } });
  const front = http.createServer((req, res) => relay.handle(req, res, session));
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => front.close());
  const base = `http://127.0.0.1:${front.address().port}`;
  const post = (body, { path: p = '/mcp/linear', headers = {}, method = 'POST', signal } = {}) => fetch(`${base}${p}`, { signal, method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : body });
  return { seen, post, toolRules, noted, relay, settled };
}

const call = (name, id = 1) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
const RULES = { tools: { 'get_*': 'allow', delete_issue: 'block' } };

test('a server with no rules is relayed as it always was, its body untouched', async (t) => {
  const { seen, post } = await relayWith(t, null);
  const body = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delete_issue","name":"x"}}';
  assert.equal((await post(body)).status, 200);
  assert.equal(seen[0].body, body);
});

test('an allowed call goes on, a blocked one does not and the agent is told why, and an unlisted one is blocked', async (t) => {
  const noted = [];
  const { seen, post } = await relayWith(t, RULES, { noted });
  assert.equal((await post(call('get_issue'))).status, 200);
  assert.equal(seen.length, 1);
  const blocked = await (await post(call('delete_issue', 7))).json();
  assert.equal(blocked.id, 7);
  assert.equal(blocked.result.isError, true);
  assert.match(blocked.result.content[0].text, /did not run delete_issue.*admin of this console blocked it on linear/);
  const unlisted = await (await post(call('brand_new', 8))).json();
  assert.match(unlisted.result.content[0].text, /rules do not list it/);
  assert.equal(seen.length, 1, 'neither reached the server');
  assert.deepEqual(noted.map((n) => [n.tool, n.outcome, n.rule, n.layer]), [['delete_issue', 'blocked', 'delete_issue', 'server'], ['brand_new', 'blocked', null, 'default']]);
});

test('no request shape gets a blocked tool through: batches, case, odd encodings, other paths, methods and bodies', async (t) => {
  const { seen, post } = await relayWith(t, RULES);
  const batch = JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_issue' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_issue' } }]);
  const answers = await (await post(batch)).json();
  assert.equal(answers.length, 2);
  assert.match(answers[0].result.content[0].text, /another call in the same request was refused/);
  assert.match(answers[1].result.content[0].text, /delete_issue/);
  assert.equal((await post(call('DELETE_ISSUE'))).status, 200, 'answered');
  assert.equal(seen.length, 0, 'a batch with a blocked call runs none of it, and case is no way round');
  // a notification is no way round either
  const note = await post(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'delete_issue' } }));
  assert.equal(note.status, 403);
  // a method this code does not know
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tasks/run', params: { name: 'delete_issue' } }))).status, 400);
  // not JSON, compressed, another path, another method, too big, a call with no tool
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(call('get_issue'), { headers: { 'content-encoding': 'gzip' } })).status, 415);
  assert.equal((await post(call('get_issue'), { path: '/mcp/linear/messages' })).status, 403);
  assert.equal((await post(call('get_issue'), { method: 'PUT' })).status, 405);
  assert.equal((await post(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_issue","pad":"${'a'.repeat(1024 * 1024)}"}}`)).status, 413);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }))).status, 400);
  assert.equal(seen.length, 0);
  const why = await (await post('{not json')).json();
  assert.match(why.error.message, /not JSON the console can read/);
});

test('a duplicate key cannot show the console one tool and the server another: what is sent is what was read', async (t) => {
  const { seen, post } = await relayWith(t, RULES);
  const sneaky = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delete_issue","name":"get_issue"}}';
  assert.equal((await post(sneaky)).status, 200);
  assert.equal(JSON.parse(seen[0].body).params.name, 'get_issue');
  assert.equal(seen[0].body, JSON.stringify(JSON.parse(sneaky)));
  assert.equal(seen[0].length, String(Buffer.byteLength(seen[0].body)));
  const first = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_issue","name":"delete_issue"}}';
  assert.match((await (await post(first)).json()).result.content[0].text, /delete_issue/);
  assert.equal(seen.length, 1);
});

test('the server\'s stream and the end of its MCP session pass, and the other requests of the protocol do', async (t) => {
  const { seen, post } = await relayWith(t, RULES);
  assert.equal((await post(undefined, { method: 'GET' })).status, 200);
  assert.equal((await post(undefined, { method: 'DELETE' })).status, 200);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }))).status, 200);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }))).status, 200);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 200);
  assert.deepEqual(seen.map((s) => s.method), ['GET', 'DELETE', 'POST', 'POST', 'POST']);
});

test('a repo\'s rules apply to its sessions alone', async (t) => {
  const rules = { tools: { delete_issue: 'block' }, repos: { 'o/r': { tools: { delete_issue: 'allow' } } } };
  const mine = await relayWith(t, rules, { repo: 'o/r' });
  assert.equal((await mine.post(call('delete_issue'))).status, 200);
  assert.equal(mine.seen.length, 1);
  const other = await relayWith(t, rules, { repo: 'o/other' });
  assert.equal((await other.post(call('delete_issue'))).headers.get('content-type'), 'application/json');
  assert.equal(other.seen.length, 0);
});

test('log only lets every call through, and records what the rules would have refused', async (t) => {
  const noted = [];
  const { seen, post } = await relayWith(t, { ...RULES, mode: 'log' }, { noted });
  const body = call('delete_issue');
  assert.equal((await (await post(body)).json()).result.ran, true);
  assert.equal(seen[0].body, body, 'sent as it came');
  assert.equal((await post('{not json')).status, 200, 'and what it cannot read goes too, with a warning');
  assert.equal(seen.length, 2);
  assert.deepEqual(noted.map((n) => [n.tool, n.outcome]), [['delete_issue', 'would-block']]);
});

test('rules changed apply from the next call', async (t) => {
  const { seen, post, toolRules } = await relayWith(t, RULES);
  assert.equal((await post(call('get_issue'))).status, 200);
  toolRules.set({ name: 'linear', rules: { tools: { get_issue: 'block' } }, by: 'a' });
  assert.match((await (await post(call('get_issue'))).json()).result.content[0].text, /did not run get_issue/);
  assert.equal(seen.length, 1);
});

test('a production server is tainted first whatever its rules say, and a taint that fails sends nothing', async (t) => {
  const tainted = [];
  const ok = await relayWith(t, RULES, { production: true, taint: async (s, o) => { tainted.push(o.why); s.taintedAt = 'now'; } });
  assert.match((await (await ok.post(call('delete_issue'))).json()).result.content[0].text, /did not run delete_issue/);
  assert.equal(tainted.length, 1, 'a refused call still taints, as any first call does');
  assert.equal(ok.seen.length, 0);
  assert.equal((await ok.post(call('get_issue'))).status, 200);
  assert.equal(tainted.length, 1);
  const failing = await relayWith(t, RULES, { production: true, taint: async () => { throw Object.assign(new Error('no lockdown'), { shown: true }); } });
  assert.equal((await failing.post(call('get_issue'))).status, 503);
  assert.equal(failing.seen.length, 0);
});

const ASKING = { tools: { 'get_*': 'allow', close_issue: 'ask', delete_issue: 'block' } };
const waitFor = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn(), 'timed out waiting'); };

test('a tool set to ask is held until a person approves it, then goes on, and the person is told', async (t) => {
  const approvals = createToolApprovals();
  const noted = [];
  const told = [];
  const { seen, post, settled } = await relayWith(t, ASKING, { approvals, noted, told });
  const waiting = post(call('close_issue', 3)).then((r) => r.json());
  await waitFor(() => noted.some((n) => n.outcome === 'asked'));
  assert.equal(seen.length, 0, 'nothing is sent while it waits');
  assert.deepEqual(told, [{ server: 'linear', tool: 'close_issue' }]);
  const asked = noted.find((n) => n.outcome === 'asked');
  assert.equal(approvals.decide({ sessionId: 'other', id: asked.approval, approve: true, by: 'x' }), false, 'only for its own session');
  assert.equal(approvals.decide({ sessionId: 's1', id: asked.approval, approve: true, by: 'ana' }), true);
  assert.equal((await waiting).result.ran, true);
  assert.equal(seen.length, 1);
  assert.deepEqual(settled, [['e1', 'approved', 'ana']]);
  assert.equal(approvals.decide({ sessionId: 's1', id: asked.approval, approve: false, by: 'ana' }), false, 'a call is decided once');
});

test('a denied call, one nobody decides, and one whose agent hangs up are refused and never sent', async (t) => {
  const timers = [];
  const approvals = createToolApprovals({ setTimer: (fn) => { timers.push(fn); return { unref() {} }; }, clearTimer() {} });
  const noted = [];
  const { seen, post, settled } = await relayWith(t, ASKING, { approvals, noted });
  const denied = post(call('close_issue', 1)).then((r) => r.json());
  await waitFor(() => noted.length === 1);
  approvals.decide({ sessionId: 's1', id: noted[0].approval, approve: false, by: 'ana' });
  assert.match((await denied).result.content[0].text, /@ana denied it/);
  const late = post(call('close_issue', 2)).then((r) => r.json());
  await waitFor(() => noted.length === 2);
  timers.at(-1)();
  assert.match((await late).result.content[0].text, /nobody approved it in time/);
  assert.equal(seen.length, 0);
  assert.deepEqual(settled.map((s) => s[1]), ['denied', 'timed-out']);
});

test('an agent that hangs up while its call waits ends the wait', async (t) => {
  const approvals = createToolApprovals();
  const noted = [];
  const { post, settled } = await relayWith(t, ASKING, { approvals, noted });
  const controller = new AbortController();
  const req = post(call('close_issue', 1), { signal: controller.signal }).catch(() => {});
  await waitFor(() => noted.length === 1);
  assert.equal(approvals.pendingOf('s1'), 1);
  controller.abort();
  await req;
  await waitFor(() => settled.length === 1);
  assert.equal(approvals.pendingOf('s1'), 0, 'no call is left waiting for a person');
  assert.deepEqual(settled.map((s) => s[1]), ['abandoned']);
});

test('a session that is not running, or has too many waiting, is refused at once; so is a lockdown', async (t) => {
  const approvals = createToolApprovals();
  const stopped = await relayWith(t, ASKING, { approvals, status: 'stopping' });
  assert.match((await (await stopped.post(call('close_issue'))).json()).result.content[0].text, /not one anyone is watching/);
  assert.equal(stopped.seen.length, 0);
  const noted = [];
  const busy = await relayWith(t, ASKING, { approvals: createToolApprovals(), noted });
  const held = Array.from({ length: 5 }, (_, i) => busy.post(call('close_issue', i)).then((r) => r.json()));
  await waitFor(() => noted.length === 5);
  assert.match((await (await busy.post(call('close_issue', 9))).json()).result.content[0].text, /too many calls waiting/);
  busy.relay.cut('s1');
  for (const h of await Promise.all(held)) assert.match(h.result.content[0].text, /locked down while it waited/);
  assert.equal(busy.seen.length, 0);
});

test('a batch with a blocked call asks nobody, and one with only asks waits for all of them', async (t) => {
  const approvals = createToolApprovals();
  const noted = [];
  const { seen, post } = await relayWith(t, ASKING, { approvals, noted });
  const withBlocked = JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_issue' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_issue' } }]);
  assert.equal((await (await post(withBlocked)).json()).length, 2);
  assert.equal(noted.filter((n) => n.outcome === 'asked').length, 0);
  const asks = JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_issue' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_x' } }]);
  const waiting = post(asks);
  await waitFor(() => noted.some((n) => n.outcome === 'asked'));
  approvals.decide({ sessionId: 's1', id: noted.find((n) => n.outcome === 'asked').approval, approve: true, by: 'ana' });
  assert.equal((await waiting).status, 200);
  assert.equal(seen.length, 1);
  assert.equal(JSON.parse(seen[0].body).length, 2, 'both sent once approved');
});

test('log only records what would have been asked and lets it through', async (t) => {
  const noted = [];
  const { seen, post } = await relayWith(t, { ...ASKING, mode: 'log' }, { approvals: createToolApprovals(), noted });
  assert.equal((await post(call('close_issue'))).status, 200);
  assert.equal(seen.length, 1);
  assert.deepEqual(noted.map((n) => n.outcome), ['would-ask']);
});

test('a relay with nobody to ask refuses what asks', async (t) => {
  const { seen, post } = await relayWith(t, ASKING);
  assert.match((await (await post(call('close_issue'))).json()).result.content[0].text, /nobody could be asked/);
  assert.equal(seen.length, 0);
});

test('who may decide: an admin, the owner, and a shared session\'s assignee or starter', () => {
  assert.equal(mayDecide({ owner: 'Ana' }, 'ana', false), true);
  assert.equal(mayDecide({ owner: 'ana' }, 'joel', false), false, 'not another member, on a private session');
  assert.equal(mayDecide({ owner: 'ana' }, 'joel', true), true);
  assert.equal(mayDecide({ assignee: 'joel', startedBy: 'ana' }, 'joel', false), true);
  assert.equal(mayDecide({ assignee: 'joel', startedBy: 'ana' }, 'ana', false), true);
  assert.equal(mayDecide({ assignee: 'joel', startedBy: 'ana' }, 'mia', false), false);
  assert.equal(mayDecide({ owner: 'ana' }, null, true), false);
});
