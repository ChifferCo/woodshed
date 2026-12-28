import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { TYPED_WHOLE_CHARS, createSessionStarts, isStartsPath, newStartToken, startTokenHash, startedSummary, typedMessage } from './sessionStarts.mjs';
import { MESSAGE_FILE_MARK } from './sessions.mjs';
import agents from '../shared/agents.cjs';
import { createTodos } from './todos/store.mjs';
import { createTodoWatch } from './todos/watch.mjs';

const NOW = Date.parse('2026-11-23T12:00:00.000Z');

// A console's session API with only these routes: a made-up fleet, and New session's start as a stand-in that records
// what it was asked and answers as server.mjs's startMine does.
async function serve({ sessions, startMine = null, allowed = () => true, canWrite = () => true, send = null, statusd = null, resumeMine = null, agentAction = null, show = null, waitMs = 60_000, noReplyMs = 60_000, orchestratorOf = undefined, orchestratorOn = undefined, todos = null, memberLogin = null, todosOn = undefined, prView = undefined } = {}) {
  const asked = [];
  const fleet = {
    sessions: () => sessions,
    find: (id) => sessions.find((s) => s.id === id) ?? null,
    sent: [],
    stopped: [],
    questions: [],
    noted: [],
    noteMessage({ from, to, text, question, unconfirmed }) { fleet.noted.push([from.id, to.id, text, Boolean(question), ...(unconfirmed ? ['unconfirmed'] : [])]); },
    noteQuestion(session, { to }) { fleet.questions.push(['asked', session.id, to]); session.askedAt = 'now'; },
    holdForOrchestrator(session, message) { session.forOrchestrator = [...(session.forOrchestrator ?? []), message]; },
    clearQuestion(session) { if (session.askedAt) fleet.questions.push(['answered', session.id]); session.askedAt = null; },
    // As the fleet's send: a message that went in, or is held to, answers a question it asked; one left in its box not.
    answerOnSend(session, outcome) { if (outcome !== 'in-box') fleet.clearQuestion(session); },
    async send(session, text, { whole = null, fileName = null } = {}) {
      fleet.sent.push({ id: session.id, text, ...(whole ? { whole, fileName } : {}) });
      const outcome = send ? await send(session, text) : 'sent';
      fleet.answerOnSend(session, outcome);
      return outcome;
    },
    rename(session, name) {
      if (!name.trim()) throw Object.assign(new Error('a name cannot be empty'), { shown: true });
      session.title = name.trim();
      return session;
    },
    async stop(session, reason, { by }) {
      fleet.stopped.push({ id: session.id, reason, by });
      session.status = 'stopped';
    },
  };
  let next = 0;
  const starts = createSessionStarts({
    fleet, config: { publicUrl: 'https://console.example' }, allowed, canWrite, statusd, resumeMine, agentAction, show, waitMs, noReplyMs, pollMs: 10, orchestratorOf, orchestratorOn, todos, memberLogin, todosOn, prView,
    startMine: startMine ?? (async (login, body) => {
      asked.push({ login, body });
      const made = { id: `5e55${String(next++).padStart(4, '0')}`, owner: login, title: body.name || 'Named from the prompt', status: 'queued', branch: body.workOn || `woodshed/${login}-x`,
        project: body.project, startedFrom: body.startedFrom, createdAt: new Date(NOW).toISOString(), options: { agent: body.agent, permissionMode: body.permissionMode } };
      sessions.push(made);
      return { status: 201, body: made };
    }),
  });
  const server = http.createServer((req, res) => starts.handle(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const call = async (method, path, { token, body, origin, cookie } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { call, asked, starts, fleet, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function holder(extra = {}) {
  const token = newStartToken();
  return {
    token,
    session: {
      id: 'aaaa0001', owner: 'joel', status: 'running', kind: 'task', project: 'web', branch: 'woodshed/joel-aaaa0001',
      options: { agent: 'claude', permissionMode: 'acceptEdits' }, startTokenHash: startTokenHash(token),
      createdAt: new Date(NOW - 3 * 3_600_000).toISOString(), ...extra,
    },
  };
}

test('a session starts a session of its person\'s, as New session does, with startedFrom and no looser mode', async (t) => {
  const { token, session } = holder();
  const api = await serve({ sessions: [session] });
  t.after(api.close);
  const out = await api.call('POST', '/sessions', { token, body: { prompt: '  Add CSV export to invoices.  ', name: 'CSV export', branch: 'joel/csv' } });
  assert.equal(out.status, 201);
  assert.deepEqual(api.asked, [{ login: 'joel', body: {
    prompt: 'Add CSV export to invoices.', name: 'CSV export', workOn: 'joel/csv', agent: 'claude', model: '', effort: '', permissionMode: 'acceptEdits',
    project: 'web', startedFrom: 'aaaa0001',
  } }]);
  assert.equal(out.body.session.url, `https://console.example/s/${out.body.session.id}`);
  assert.equal(out.body.session.branch, 'joel/csv');

  await api.call('POST', '/sessions', { token, body: { prompt: 'Try it in codex', agent: 'codex', project: 'api' } });
  assert.equal(api.asked[1].body.permissionMode, 'plan', 'codex has no acceptEdits, and its own policy runs commands unasked: it gets its read-only mode');
  assert.equal(api.asked[1].body.project, 'api', 'another of the console\'s repos, which New session\'s own check decides');
});

test('a session starts Grok Build and OpenCode sessions as New session does, and no agent it does not know', async (t) => {
  const { token, session } = holder();
  const api = await serve({ sessions: [session] });
  t.after(api.close);
  const grok = await api.call('POST', '/sessions', { token, body: { prompt: 'Try it in grok', agent: 'grok', model: 'grok-build', effort: 'high' } });
  assert.equal(grok.status, 201);
  assert.equal(grok.body.session.agent, 'grok');
  assert.deepEqual([api.asked[0].body.agent, api.asked[0].body.model, api.asked[0].body.effort, api.asked[0].body.permissionMode], ['grok', 'grok-build', 'high', 'acceptEdits'],
    'Grok Build has acceptEdits; its sign-in is startMine\'s check, as New session\'s');
  const opencode = await api.call('POST', '/sessions', { token, body: { prompt: 'Try it in opencode', agent: 'opencode' } });
  assert.equal(opencode.body.session.agent, 'opencode');
  assert.equal(api.asked[1].body.permissionMode, 'acceptEdits', 'OpenCode\'s acceptEdits asks before commands, as Claude Code\'s does');
  for (const agent of ['gemini', 'constructor', 7]) {
    const refused = await api.call('POST', '/sessions', { token, body: { prompt: 'go', agent } });
    assert.equal(refused.status, 400, String(agent));
    assert.match(refused.body.error, /claude, codex, grok, opencode/);
  }
  assert.equal(api.asked.length, 2);

  // Its own sign-in, refused by New session's check, is refused here the same.
  const unsaved = await serve({ sessions: [session], startMine: async () => ({ status: 409, body: { error: 'save your OpenCode sign-in on My settings first' } }) });
  t.after(unsaved.close);
  assert.deepEqual(await unsaved.call('POST', '/sessions', { token, body: { prompt: 'go', agent: 'opencode' } }), { status: 409, body: { error: 'save your OpenCode sign-in on My settings first' } });
});

test('a started session\'s mode is never looser than its starter\'s, for every pair of agents and every mode', async (t) => {
  // What each mode lets an agent do unasked (shared/agents.cjs, RANKS), written out here rather than read from the
  // registry, so a change to a rank there has to change this too.
  const unasked = {
    claude: { plan: 0, default: 1, acceptEdits: 2, auto: 4 },
    codex: { plan: 0, default: 3, auto: 4 },
    grok: { plan: 0, default: 1, acceptEdits: 2, auto: 4 },
    opencode: { plan: 0, default: 1, acceptEdits: 2, auto: 4 },
  };
  const want = {
    claude: { auto: ['auto', 'auto', 'auto', 'auto'], acceptEdits: ['acceptEdits', 'plan', 'acceptEdits', 'acceptEdits'], default: ['default', 'plan', 'default', 'default'], plan: ['plan', 'plan', 'plan', 'plan'] },
    codex: { auto: ['auto', 'auto', 'auto', 'auto'], default: ['acceptEdits', 'default', 'acceptEdits', 'acceptEdits'], plan: ['plan', 'plan', 'plan', 'plan'] },
    grok: { auto: ['auto', 'auto', 'auto', 'auto'], acceptEdits: ['acceptEdits', 'plan', 'acceptEdits', 'acceptEdits'], default: ['default', 'plan', 'default', 'default'], plan: ['plan', 'plan', 'plan', 'plan'] },
    opencode: { auto: ['auto', 'auto', 'auto', 'auto'], acceptEdits: ['acceptEdits', 'plan', 'acceptEdits', 'acceptEdits'], default: ['default', 'plan', 'default', 'default'], plan: ['plan', 'plan', 'plan', 'plan'] },
  };
  const ids = ['claude', 'codex', 'grok', 'opencode'];
  for (const fromAgent of ids) {
    assert.deepEqual(Object.keys(want[fromAgent]).sort(), [...agents.agent(fromAgent).permissionModes].sort(), `${fromAgent}: every mode it offers`);
    for (const fromMode of Object.keys(want[fromAgent])) {
      const { token, session } = holder({ options: { agent: fromAgent, permissionMode: fromMode } });
      const api = await serve({ sessions: [session] });
      t.after(api.close);
      for (const [i, agent] of ids.entries()) {
        const out = await api.call('POST', '/sessions', { token, body: { prompt: 'go', agent } });
        assert.equal(out.status, 201);
        const got = api.asked.at(-1).body.permissionMode;
        assert.equal(got, want[fromAgent][fromMode][i], `${fromAgent} ${fromMode} starting ${agent}`);
        assert.ok(agents.agent(agent).permissionModes.includes(got), `${agent} offers ${got}`);
        assert.ok(unasked[agent][got] <= unasked[fromAgent][fromMode], `${fromAgent} ${fromMode} -> ${agent} ${got} is no looser`);
        assert.equal(agents.agent(agent).modeRanks[got], unasked[agent][got], `${agent} ${got}: the registry's rank`);
      }
    }
  }
  // A starter with no mode recorded ran in auto; one with a mode its agent does not have counts as read-only.
  for (const [options, mode] of [[{ agent: 'claude' }, 'auto'], [{ agent: 'codex', permissionMode: 'acceptEdits' }, 'plan'], [{ agent: 'opencode', permissionMode: 'bypassPermissions' }, 'plan']]) {
    const { token, session } = holder({ options });
    const api = await serve({ sessions: [session] });
    t.after(api.close);
    await api.call('POST', '/sessions', { token, body: { prompt: 'go', agent: 'claude' } });
    assert.equal(api.asked[0].body.permissionMode, mode, JSON.stringify(options));
  }
});

test('it lists the sessions it started, and reads another of its person\'s too', async (t) => {
  const { token, session } = holder();
  const mine = { id: 'bbbb0002', owner: 'joel', status: 'running', state: 'done', startedFrom: session.id, title: 'CSV export', createdAt: new Date(NOW).toISOString(), lastMessage: { role: 'claude', text: 'Done.\nThe export downloads.' } };
  const other = { id: 'cccc0003', owner: 'joel', status: 'running', title: 'Another of joel\'s', createdAt: new Date(NOW).toISOString() };
  const api = await serve({ sessions: [session, mine, other] });
  t.after(api.close);
  const list = await api.call('GET', '/sessions', { token });
  assert.deepEqual(list.body.sessions.map((s) => s.id), ['bbbb0002']);
  assert.equal(list.body.sessions[0].lastMessage, 'Done.\nThe export downloads.', 'statusd\'s {role, text}, as its text');
  assert.equal(list.body.sessions[0].token, undefined);
  assert.equal((await api.call('GET', '/sessions/bbbb0002', { token })).body.session.state, 'done');
  assert.equal((await api.call('GET', '/sessions/cccc0003', { token })).status, 200, 'another private session of the person\'s, which it did not start');
});

test('it refuses what it must', async (t) => {
  const { token, session } = holder();
  const sessions = [session];
  const api = await serve({ sessions });
  t.after(api.close);
  const start = (body, opts = {}) => api.call('POST', '/sessions', { token, body, ...opts });

  assert.equal((await start({ prompt: 'x' }, { origin: 'https://evil.example' })).status, 403, 'never a browser\'s call');
  assert.equal((await api.call('GET', '/sessions', { token: 'wst_nope' })).status, 401);
  assert.equal((await api.call('GET', '/sessions', { token: session.startTokenHash })).status, 401, 'the hash is no token');
  assert.equal((await start({ prompt: '   ' })).status, 400);
  assert.match((await start({ prompt: 'x', branch: session.branch })).body.error, /this session's own branch/);
  assert.equal(api.asked.length, 0, 'nothing refused reached New session\'s start');

  // No cap of its own: past the person's limit the start is New session's, which puts it in line. Six in a row all start.
  for (let i = 0; i < 6; i++) assert.equal((await start({ prompt: `piece ${i}` })).status, 201, `start ${i + 1}`);
  sessions.splice(1);


  const gone = await serve({ sessions: [session], allowed: () => false });
  t.after(gone.close);
  assert.equal((await gone.call('POST', '/sessions', { token, body: { prompt: 'x' } })).status, 403, 'someone taken off the console starts nothing');

  // Still on People, but GitHub took their write access: on the default project, which New session's project check
  // asks nothing of, the start is refused here.
  const noWrite = await serve({ sessions: [session], canWrite: (login) => login !== 'joel' });
  t.after(noWrite.close);
  const lost = await noWrite.call('POST', '/sessions', { token, body: { prompt: 'x' } });
  assert.deepEqual([lost.status, lost.body.error], [403, '@joel no longer has write access to the repo on GitHub']);
  assert.equal(noWrite.asked.length, 0, 'it never reached New session\'s start');

  const refused = await serve({ sessions: [session], startMine: async () => ({ status: 409, body: { error: 'save your Claude token on My settings first' } }) });
  t.after(refused.close);
  const why = await refused.call('POST', '/sessions', { token, body: { prompt: 'x' } });
  assert.deepEqual([why.status, why.body.error], [409, 'save your Claude token on My settings first'], 'New session\'s refusal, as it is');
});

test('only a running session of a person\'s own, never tainted, a question, review or QA run, starts sessions', async (t) => {
  for (const [extra, why] of [
    [{ status: 'stopped' }, 'stopped'],
    [{ owner: null }, 'shared'],
    [{ kind: 'ask' }, 'a question'],
    [{ review: { base: 'main' } }, 'a review'],
    [{ qa: { base: 'main' } }, 'a QA run'],
  ]) {
    const { token, session } = holder(extra);
    const api = await serve({ sessions: [session] });
    t.after(api.close);
    assert.equal((await api.call('GET', '/sessions', { token })).status, 401, why);
    assert.equal(api.starts.owns(token), false, why);
  }
  const { token, session } = holder();
  const api = await serve({ sessions: [session] });
  t.after(api.close);
  assert.equal(api.starts.owns(token), true, 'a host routes the call to its installation by it (ownsSessionToken)');

  // Tainted: every route refused, in words that say why, and still routed to its installation to say them.
  const tainted = holder({ taintedAt: new Date(NOW).toISOString() });
  const other = { id: 'babababa', owner: 'joel', status: 'running', state: 'done', createdAt: new Date(NOW).toISOString() };
  const refusing = await serve({ sessions: [tainted.session, other] });
  t.after(refusing.close);
  for (const [method, path] of [['GET', '/sessions'], ['POST', '/sessions'], ['POST', `/sessions/${other.id}/messages`], ['GET', `/sessions/${other.id}/transcript`], ['POST', '/rename']]) {
    const out = await refusing.call(method, path, { token: tainted.token, ...(method === 'POST' ? { body: { text: 'x', prompt: 'x', name: 'x' } } : {}) });
    assert.equal(out.status, 403, `${method} ${path}`);
    assert.match(out.body.error, /has seen production data/);
  }
  assert.equal(refusing.fleet.sent.length + refusing.asked.length, 0);
  assert.equal(refusing.starts.owns(tainted.token), true);
});

// The session started from the holder, and one more of the same person's that neither started.
function family() {
  const { token, session } = holder({ title: 'Plan the billing page' });
  const child = { id: 'c0c0c0c0', owner: 'joel', status: 'running', state: 'done', title: 'Move invoice totals', startedFrom: session.id, endpoint: { host: 'h', statusPort: 1 }, createdAt: new Date(NOW).toISOString() };
  const sibling = { id: 'babababa', owner: 'joel', status: 'running', state: 'done', title: 'Another of joel\'s', createdAt: new Date(NOW).toISOString() };
  const strangers = { id: 'dededede', owner: 'mia', status: 'running', state: 'done', startedFrom: session.id, createdAt: new Date(NOW).toISOString() };
  return { token, session, child, sibling, strangers, sessions: [session, child, sibling, strangers] };
}

test('a session messages the sessions it started, and they answer it, with who sent it and how to answer on top', async (t) => {
  const { token, session, child, sessions } = family();
  const api = await serve({ sessions });
  t.after(api.close);
  const sent = await api.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: '  Use cents, not floats.  ' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.sent, true);
  assert.deepEqual(api.fleet.sent, [{ id: child.id, text: `[Message from session ${session.id} "Plan the billing page", which started this session. Answer it with: woodshed-session reply "<answer>"]\nIts page: https://console.example/s/${session.id}\n\nUse cents, not floats.` }]);

  // The started session answers with its own start token, to the session that started it.
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  const listed = await api.call('GET', '/sessions', { token: childToken });
  assert.equal(listed.body.startedFrom.id, session.id, 'it is told which session started it');
  await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Done: totals are in cents.' } });
  assert.match(api.fleet.sent[1].text, /^\[Message from session c0c0c0c0 "Move invoice totals", which this session started\. Answer it with: woodshed-session send c0c0c0c0 "<answer>"\]\nIts page: https:\/\/console\.example\/s\/c0c0c0c0\n\nDone: totals are in cents\.$/);

  const held = await serve({ sessions, send: async () => 'queued' });
  t.after(held.close);
  assert.equal((await held.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'later' } })).body.held, true, 'held while it works or waits');
  assert.equal((await api.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: '  ' } })).status, 400);
});

test('it reaches every private session of its person\'s, and never anyone else\'s, a shared one, a question, review or QA run', async (t) => {
  const { token, session, sibling, strangers, sessions } = family();
  const shared = { id: '5a5a5a5a', owner: null, status: 'running', state: 'done', createdAt: new Date(NOW).toISOString() };
  const ask = { id: 'a5a5a5a5', owner: 'joel', kind: 'ask', status: 'running', state: 'done', createdAt: new Date(NOW).toISOString() };
  const qa = { id: 'abcdabcd', owner: 'joel', qa: { base: 'main' }, status: 'running', state: 'done', createdAt: new Date(NOW).toISOString() };
  sessions.push(shared, ask, qa);
  const api = await serve({ sessions });
  t.after(api.close);
  const sent = await api.call('POST', `/sessions/${sibling.id}/messages`, { token, body: { text: 'Are you touching invoices too?' } });
  assert.equal(sent.status, 200, 'another session of the person\'s, which neither started');
  assert.equal(api.fleet.sent[0].text, `[Message from session ${session.id} "Plan the billing page", another session of your person's. Answer it with: woodshed-session send ${session.id} "<answer>"]\nIts page: https://console.example/s/${session.id}\n\nAre you touching invoices too?`);
  const all = await api.call('GET', '/sessions?all=1', { token });
  assert.deepEqual(all.body.sessions.map((s) => s.id).sort(), ['babababa', 'c0c0c0c0'], 'list --all: its person\'s private sessions but itself');
  api.fleet.sent.length = 0;
  for (const other of [strangers, shared, ask, qa]) {
    for (const [method, path] of [['POST', 'messages'], ['GET', 'wait'], ['GET', 'transcript'], ['POST', 'stop'], ['POST', 'resume'], ['GET', '']]) {
      const out = await api.call(method, `/sessions/${other.id}${path ? `/${path}` : ''}`, { token, ...(method === 'POST' ? { body: { text: 'x' } } : {}) });
      assert.equal(out.status, 404, `${other.id} ${path}`);
    }
  }
  assert.equal(api.fleet.sent.length + api.fleet.stopped.length, 0);
});

test('wait answers once it worked on what was sent and is done, or says nothing took it up', async (t) => {
  const { token, child, sessions } = family();
  const api = await serve({ sessions, noReplyMs: 150 });
  t.after(api.close);
  child.state = 'done';
  setTimeout(() => { child.state = 'working'; }, 40);
  setTimeout(() => { child.state = 'done'; child.lastMessage = { role: 'claude', text: 'Totals are in cents now.' }; }, 90);
  const replied = await api.call('GET', `/sessions/${child.id}/wait?for=reply`, { token });
  assert.equal(replied.body.session.lastMessage, 'Totals are in cents now.');
  assert.equal(replied.body.noReply, undefined);

  const none = await api.call('GET', `/sessions/${child.id}/wait?for=reply`, { token });
  assert.equal(none.body.noReply, true, 'never seen working, with nothing held');

  child.pendingMessages = ['held'];
  const quick = await serve({ sessions, waitMs: 60 });
  t.after(quick.close);
  assert.equal((await quick.call('GET', `/sessions/${child.id}/wait?for=reply`, { token })).body.waiting, true, 'answered in time, to ask again');
  child.pendingMessages = [];
  child.status = 'stopped';
  assert.equal((await api.call('GET', `/sessions/${child.id}/wait`, { token })).body.session.status, 'stopped', 'a stopped one ends the wait');
});

test('a message held behind a turn is answered by the turn after it, not by the one it waited for', async (t) => {
  const { token, child, sessions } = family();
  const api = await serve({ sessions, noReplyMs: 5000 });
  t.after(api.close);
  // Working on the last thing it was told, with this message held for after.
  Object.assign(child, { state: 'working', pendingMessages: ['held'], lastMessage: null });
  const steps = [
    () => Object.assign(child, { state: 'done', lastMessage: { role: 'claude', text: 'The turn it was held behind.', at: new Date().toISOString() } }),
    () => Object.assign(child, { pendingMessages: [] }),
    () => Object.assign(child, { state: 'working' }),
    () => Object.assign(child, { state: 'done', lastMessage: { role: 'claude', text: 'Its answer.', at: new Date().toISOString() } }),
  ];
  steps.forEach((step, i) => setTimeout(step, 60 * (i + 1)));
  const out = await api.call('GET', `/sessions/${child.id}/wait?for=reply`, { token });
  assert.equal(out.body.session.lastMessage, 'Its answer.');
  assert.ok(out.body.deliveredAt, 'it says from when to read its answer');
});

test('read gives what was asked and said, never a tainted session\'s', async (t) => {
  const { token, child, sessions } = family();
  const asked = [];
  const statusd = async (session, method, path) => {
    asked.push([session.id, method, path]);
    return { entries: [
      { role: 'user', text: 'Move the totals', at: '2026-11-23T11:00:00.000Z' },
      { role: 'tool', tool: 'Bash', text: 'npm test', at: '2026-11-23T11:01:00.000Z' },
      { role: 'assistant', text: 'Done.', at: '2026-11-23T11:02:00.000Z' },
    ] };
  };
  const api = await serve({ sessions, statusd });
  t.after(api.close);
  const all = await api.call('GET', `/sessions/${child.id}/transcript?limit=20`, { token });
  assert.deepEqual(all.body.entries.map((e) => [e.role, e.text]), [['user', 'Move the totals'], ['assistant', 'Done.']], 'tools left out');
  assert.deepEqual(asked, [[child.id, 'GET', '/transcript?limit=20']]);
  const since = await api.call('GET', `/sessions/${child.id}/transcript?since=2026-11-23T11:00:30.000Z`, { token });
  assert.deepEqual(since.body.entries.map((e) => e.text), ['Done.']);

  child.taintedAt = new Date(NOW).toISOString();
  assert.equal((await api.call('GET', `/sessions/${child.id}/transcript`, { token })).status, 403);
  assert.equal(asked.length, 2, 'its statusd never asked');
});

test('stop and resume, as the page\'s, and only while the person may still', async (t) => {
  const { token, session, child, sessions } = family();
  const resumed = [];
  const resumeMine = async (login, id) => {
    resumed.push([login, id]);
    sessions.find((s) => s.id === id).status = 'queued';
    return { status: 201, body: {} };
  };
  const api = await serve({ sessions, resumeMine });
  t.after(api.close);
  assert.equal((await api.call('POST', `/sessions/${child.id}/stop`, { token, body: {} })).body.session.status, 'stopped');
  assert.deepEqual(api.fleet.stopped, [{ id: child.id, reason: `stopped by session ${session.id}`, by: 'joel' }]);
  const back = await api.call('POST', `/sessions/${child.id}/resume`, { token, body: {} });
  assert.deepEqual([back.status, back.body.session.status, resumed], [201, 'queued', [['joel', child.id]]]);

  const gone = await serve({ sessions, canWrite: () => false, resumeMine });
  t.after(gone.close);
  assert.equal((await gone.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'x' } })).status, 403);
  assert.equal(gone.fleet.sent.length, 0);
});

test('a session renames itself, and another of its person\'s, as the page does', async (t) => {
  const { token, session, child, strangers, sessions } = family();
  const api = await serve({ sessions });
  t.after(api.close);
  const self = await api.call('POST', '/rename', { token, body: { name: 'Billing page: plan and split' } });
  assert.deepEqual([self.status, session.title], [200, 'Billing page: plan and split']);
  assert.equal((await api.call('POST', `/sessions/${child.id}/rename`, { token, body: { name: 'Invoice totals in cents' } })).body.session.title, 'Invoice totals in cents');
  assert.equal((await api.call('POST', '/rename', { token, body: { name: '  ' } })).status, 400);
  assert.equal((await api.call('POST', `/sessions/${strangers.id}/rename`, { token, body: { name: 'x' } })).status, 404);
});

test('of a session that has seen production data, no route hands over what its agent wrote', async (t) => {
  const { token, child, sibling, sessions } = family();
  for (const s of [child, sibling]) Object.assign(s, { taintedAt: new Date(NOW).toISOString(), state: 'done', lastMessage: { role: 'claude', text: 'Customer 4411 owes 1,204.50.', at: new Date(NOW).toISOString() } });
  const api = await serve({ sessions });
  t.after(api.close);
  const answers = [
    (await api.call('GET', `/sessions/${sibling.id}`, { token })).body.session,
    ...(await api.call('GET', '/sessions?all=1', { token })).body.sessions,
    ...(await api.call('GET', '/sessions', { token })).body.sessions,
    (await api.call('GET', `/sessions/${sibling.id}/wait`, { token })).body.session,
  ];
  assert.equal(answers.length, 5);
  for (const one of answers) assert.deepEqual([one.lastMessage, one.tainted], [null, true], one.id);
  assert.doesNotMatch(JSON.stringify(answers), /4411/);
});

test('a separate start is its own work: marked so, and out of the starting session\'s list', async (t) => {
  const { token, session } = holder();
  const sessions = [session];
  const api = await serve({ sessions });
  t.after(api.close);
  const part = await api.call('POST', '/sessions', { token, body: { prompt: 'A piece of this work' } });
  const apart = await api.call('POST', '/sessions', { token, body: { prompt: 'Something else', separate: true } });
  assert.equal(api.asked[0].body.startedApart, undefined);
  assert.equal(api.asked[1].body.startedApart, true);
  sessions.find((s) => s.id === apart.body.session.id).startedApart = true;
  assert.equal(part.body.session.separate, undefined);
  const list = await api.call('GET', '/sessions', { token });
  assert.deepEqual(list.body.sessions.map((s) => s.id), [part.body.session.id], 'list follows the pieces of its own work');
  const all = await api.call('GET', '/sessions?all=1', { token });
  assert.deepEqual(all.body.sessions.find((s) => s.id === apart.body.session.id).separate, true);
});

test('a session starts, messages, reads and stops the agents beside its own, through the page\'s route', async (t) => {
  const { token, session } = holder();
  const asked = [];
  // The page's + Another agent route (server.mjs agentAction): what it was given, and statusd's kind of answer.
  const agentAction = async (req, res, route, login, { body } = {}) => {
    asked.push({ method: req.method, url: req.url, route: route.slice(1), login, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(route[2] ? { ok: true } : { agents: [], agent: { id: 'agent-2', agent: body?.agent ?? null } }));
  };
  const api = await serve({ sessions: [session], agentAction });
  t.after(api.close);
  assert.equal((await api.call('POST', '/agents', { token, body: { prompt: 'Write the tests for totals.ts', agent: 'codex', model: 'gpt-5' } })).status, 200);
  await api.call('POST', '/agents/agent-2/send', { token, body: { text: 'Also the rounding case.' } });
  await api.call('GET', '/agents/agent-2/transcript?limit=20', { token });
  await api.call('GET', '/agents', { token });
  await api.call('POST', '/agents/agent-2/stop', { token, body: {} });
  assert.deepEqual(asked.map((a) => [a.method, a.url, a.route.join(','), a.login]), [
    ['POST', '/agents', `${session.id},,`, 'joel'],
    ['POST', '/agents/agent-2/send', `${session.id},agent-2,send`, 'joel'],
    ['GET', '/agents/agent-2/transcript?limit=20', `${session.id},agent-2,transcript`, 'joel'],
    ['GET', '/agents', `${session.id},,`, 'joel'],
    ['POST', '/agents/agent-2/stop', `${session.id},agent-2,stop`, 'joel'],
  ]);
  assert.deepEqual(asked[0].body, { agent: 'codex', model: 'gpt-5', effort: '', permissionMode: agents.modeForStartedSession('claude', 'acceptEdits', 'codex'), prompt: '[From this session\'s own agent]\n\nWrite the tests for totals.ts' },
    'never looser than the calling session, by the rule a session it starts gets (shared/agents.cjs)');
  assert.deepEqual(asked[1].body, { text: '[Message from this session\'s own agent]\n\nAlso the rounding case.' }, 'headed, so the agent and its Chat tell it from the person');
  assert.equal((await api.call('POST', '/agents', { token, body: { prompt: '  ' } })).status, 400);

  const gone = await serve({ sessions: [session], agentAction, canWrite: () => false });
  t.after(gone.close);
  const before = asked.length;
  assert.equal((await gone.call('POST', '/agents', { token, body: { prompt: 'x' } })).status, 403);
  assert.equal(asked.length, before, 'refused before the page\'s route');
  assert.equal((await api.call('GET', '/agents', { token: 'wst_nope' })).status, 401);
});

test('a message from the session waited on answers the wait, and is not typed in behind it', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  Object.assign(child, { state: 'working' });
  const api = await serve({ sessions, noReplyMs: 60_000 });
  t.after(api.close);
  // The main session waits on the child (send --wait), and the child answers with woodshed-session reply.
  const waiting = api.call('GET', `/sessions/${child.id}/wait?for=reply`, { token });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(api.starts.openWaits(), 1);
  const replied = await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'For customers, I think.' } });
  assert.deepEqual([replied.status, replied.body.sent, replied.body.answeredWait], [200, true, true]);
  const answer = await waiting;
  assert.equal(answer.body.reply.text, 'For customers, I think.');
  assert.equal(answer.body.session.id, child.id);
  assert.deepEqual(api.fleet.sent, [], 'handed to the wait, never typed in behind it');
  assert.equal(api.starts.openWaits(), 0, 'the wait is gone once answered');

  // With nobody waiting, a message is typed in as before.
  await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'One more thing.' } });
  assert.equal(api.fleet.sent.length, 1);
});

test('a wait on a session that waits on this one answers at once, and a wait whose caller went is cleared', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  child.state = 'working';
  const api = await serve({ sessions, waitMs: 60_000 });
  t.after(api.close);
  const ac = new AbortController();
  const first = fetch(`${api.base}/sessions/${child.id}/wait?for=reply`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal }).catch(() => null);
  await new Promise((r) => setTimeout(r, 40));
  const back = await api.call('GET', `/sessions/${session.id}/wait?for=reply`, { token: childToken });
  assert.deepEqual([back.status, back.body.waitingOnYou, back.body.session.id], [200, true, session.id]);
  assert.equal(api.starts.openWaits(), 1, 'the answered-at-once wait never opened');
  ac.abort();
  await first;
  for (let i = 0; i < 50 && api.starts.openWaits(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(api.starts.openWaits(), 0, 'gone once its caller went');
});

test('a reply to a wait whose command went is typed in, not lost', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  Object.assign(child, { state: 'working', pendingMessages: [] });
  const api = await serve({ sessions });
  t.after(api.close);
  // The waiting command goes (Ctrl-C, its own timeout) before any reply.
  const gone = new AbortController();
  const waiting = fetch(`${api.base}/sessions/${child.id}/wait?for=reply`, { headers: { authorization: `Bearer ${token}` }, signal: gone.signal }).catch(() => null);
  await new Promise((r) => setTimeout(r, 50));
  gone.abort();
  await waiting;
  await new Promise((r) => setTimeout(r, 50));
  const sent = await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Done: totals in cents.' } });
  assert.equal(sent.body.answeredWait, undefined);
  assert.equal(sent.body.sent, true);
  assert.equal(api.fleet.sent.length, 1, 'typed in at the session\'s prompt as any message');
  assert.equal(api.starts.openWaits(), 0);
});

test('a reply taken by a wait whose command goes in the same moment is typed in, not dropped', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  Object.assign(child, { state: 'working', pendingMessages: [] });
  const api = await serve({ sessions, waitMs: 60_000 });
  t.after(api.close);
  const gone = new AbortController();
  const waiting = fetch(`${api.base}/sessions/${child.id}/wait?for=reply`, { headers: { authorization: `Bearer ${token}` }, signal: gone.signal }).catch(() => null);
  await new Promise((r) => setTimeout(r, 50));
  // The reply is taken, and the command goes before the wait wakes to hand it over.
  const sending = api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Done: totals in cents.' } });
  gone.abort();
  const sent = await sending;
  await waiting;
  await new Promise((r) => setTimeout(r, 100));
  // Whichever won the race, the reply reached the session once: typed in, since nobody is left to print it.
  assert.equal(sent.status, 200);
  assert.equal(api.fleet.sent.length, 1, `typed in once (${sent.body.answeredWait ? 'taken by the wait, then typed in' : 'typed in at once'})`);
  assert.equal(api.starts.openWaits(), 0);
});

test('a session waiting on two at once gets each one\'s reply in its own wait', async (t) => {
  const { token, session, child, sibling, sessions } = family();
  const tokens = {};
  for (const s of [child, sibling]) {
    tokens[s.id] = newStartToken();
    s.startTokenHash = startTokenHash(tokens[s.id]);
    Object.assign(s, { state: 'working', pendingMessages: [] });
  }
  const api = await serve({ sessions });
  t.after(api.close);
  const waitOn = (s) => fetch(`${api.base}/sessions/${s.id}/wait?for=reply`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
  const onChild = waitOn(child);
  const onSibling = waitOn(sibling);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(api.starts.openWaits(), 2);
  await api.call('POST', `/sessions/${session.id}/messages`, { token: tokens[sibling.id], body: { text: 'From the sibling.' } });
  await api.call('POST', `/sessions/${session.id}/messages`, { token: tokens[child.id], body: { text: 'From the child.' } });
  assert.equal((await onChild).reply.text, 'From the child.');
  assert.equal((await onSibling).reply.text, 'From the sibling.');
  assert.equal(api.fleet.sent.length, 0, 'neither held to be typed in');
  assert.equal(api.starts.openWaits(), 0);
});

test('a reply sent as a question leaves its sender asking, and the answer it gets clears it', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  const api = await serve({ sessions });
  t.after(api.close);
  await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Developers or customers?', question: true } });
  await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'NOTES.md is pushed.' } });
  assert.deepEqual(api.fleet.questions, [['asked', child.id, session.id]], 'only the one sent as a question');
  await api.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'Customers.' } });
  assert.deepEqual(api.fleet.questions.at(-1), ['answered', child.id]);
  assert.equal(child.askedAt, null);
});

test('an answer handed to the asking session\'s own wait answers its question too', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  Object.assign(session, { state: 'working', pendingMessages: [] });
  const api = await serve({ sessions });
  t.after(api.close);
  // The child asked, then waits on the session that started it for the answer.
  await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Developers or customers?', question: true } });
  assert.ok(child.askedAt);
  const waiting = api.call('GET', `/sessions/${session.id}/wait?for=reply`, { token: childToken });
  await new Promise((r) => setTimeout(r, 50));
  const sentBefore = api.fleet.sent.length;
  const answer = await api.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'Customers.' } });
  assert.equal(answer.body.answeredWait, true);
  assert.equal((await waiting).body.reply.text, 'Customers.');
  assert.equal(api.fleet.sent.length, sentBefore, 'handed to its wait, not typed in');
  assert.equal(child.askedAt, null, 'and its question answered');
  assert.deepEqual(api.fleet.questions.at(-1), ['answered', child.id]);
});

test('each message between sessions is noted, by whichever way it reaches the other', async (t) => {
  const { token, session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  const api = await serve({ sessions });
  t.after(api.close);
  await api.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'Use cents.' } });
  // One handed straight to the waiting session's wait.
  Object.assign(child, { state: 'working', pendingMessages: [] });
  const waiting = api.call('GET', `/sessions/${child.id}/wait?for=reply`, { token });
  await new Promise((r) => setTimeout(r, 50));
  const answered = await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: 'Developers or customers?', question: true } });
  assert.equal(answered.body.answeredWait, true, 'handed to the open wait');
  await waiting;
  assert.deepEqual(api.fleet.noted, [[session.id, child.id, 'Use cents.', false], [child.id, session.id, 'Developers or customers?', true]]);

  // One the console did not hear back about is noted as unconfirmed.
  const unknown = await serve({ sessions, send: async () => 'unknown' });
  t.after(unknown.close);
  await unknown.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'Maybe.' } });
  assert.deepEqual(unknown.fleet.noted, [[session.id, child.id, 'Maybe.', false, 'unconfirmed']]);
});

test('a message left unsent in the other\'s box is not noted, so sending it again lists it once', async (t) => {
  const { token, child, sessions } = family();
  const inBox = await serve({ sessions, send: async () => 'in-box' });
  t.after(inBox.close);
  assert.equal((await inBox.call('POST', `/sessions/${child.id}/messages`, { token, body: { text: 'Use cents.' } })).status, 409);
  assert.deepEqual(inBox.fleet.noted, []);
});

// woodshed-session show: the page's arrangement, as the calling session's owner, beside the calling session.
function shows() {
  const asked = [];
  return { asked, show: async (login, caller, body) => { asked.push({ login, caller: caller.id, body }); return { status: 200, body: { shown: 1, pages: 1 } }; } };
}

test('a session shows another on its person\'s page, as its owner and beside itself', async (t) => {
  const { token, session } = holder();
  const { asked, show } = shows();
  const api = await serve({ sessions: [session], show });
  t.after(api.close);
  const answer = await api.call('POST', '/sessions/show', { token, body: { id: 'bbbb2222', where: 'beside', tab: 'review' } });
  assert.deepEqual([answer.status, answer.body], [200, { shown: 1, pages: 1 }]);
  assert.deepEqual(asked, [{ login: 'joel', caller: 'aaaa0001', body: { id: 'bbbb2222', where: 'beside', tab: 'review' } }]);
  assert.equal((await api.call('GET', '/sessions/show', { token })).status, 404, 'a write alone');
});

test('the show route takes the start token alone: never the session token, a page\'s cookie or a browser\'s call', async (t) => {
  const { token, session } = holder();
  const { asked, show } = shows();
  // The session's other token, SESSION_TOKEN, which its app's environment holds: the console knows it, not here.
  session.token = 'c0ffee'.repeat(10);
  const api = await serve({ sessions: [session], show });
  t.after(api.close);
  const body = { id: 'bbbb2222' };
  assert.equal((await api.call('POST', '/sessions/show', { token: session.token, body })).status, 401, 'the session token');
  assert.equal((await api.call('POST', '/sessions/show', { cookie: 'woodshed_session=abc', body })).status, 401, 'a page\'s cookie');
  assert.equal((await api.call('POST', '/sessions/show', { token: 'wsc_0123456789abcdef', body })).status, 401, 'a command line token');
  assert.equal((await api.call('POST', '/sessions/show', { token, body, origin: 'https://console.example' })).status, 403, 'a browser\'s call, even with the token');
  assert.deepEqual(asked, [], 'none reached the page');

  const gone = await serve({ sessions: [session], show, allowed: () => false });
  t.after(gone.close);
  assert.equal((await gone.call('POST', '/sessions/show', { token, body })).status, 403, 'someone taken off the console arranges nothing');
  const noWrite = await serve({ sessions: [session], show, canWrite: () => false });
  t.after(noWrite.close);
  assert.equal((await noWrite.call('POST', '/sessions/show', { token, body })).status, 403, 'nor someone who no longer writes to the repo');
  assert.deepEqual(asked, []);
});

test('a session with no start token cannot show: shared, a question, a review, a QA run, or one that saw production', async (t) => {
  for (const [extra, why] of [
    [{ owner: null }, 'shared'],
    [{ kind: 'ask' }, 'a question'],
    [{ review: { base: 'main' } }, 'a review'],
    [{ qa: { base: 'main' } }, 'a QA run'],
    [{ taintedAt: new Date(NOW).toISOString() }, 'tainted'],
    [{ status: 'stopped' }, 'stopped'],
  ]) {
    const { token, session } = holder(extra);
    const { asked, show } = shows();
    const api = await serve({ sessions: [session], show });
    t.after(api.close);
    assert.equal((await api.call('POST', '/sessions/show', { token, body: { id: 'bbbb2222' } })).status, why === 'tainted' ? 403 : 401, why);
    assert.deepEqual(asked, [], why);
  }
});

test('a long message is typed as its start and the path of a file that holds all of it, never as a wall of text', async (t) => {
  const { session, child, sessions } = family();
  const childToken = newStartToken();
  child.startTokenHash = startTokenHash(childToken);
  const api = await serve({ sessions });
  t.after(api.close);
  const said = ['Done: totals are in cents.', '', ...Array.from({ length: 30 }, (_, i) => `- change ${i}: ${'detail '.repeat(8).trim()}`)].join('\n');
  const sent = await api.call('POST', `/sessions/${session.id}/messages`, { token: childToken, body: { text: said } });
  assert.equal(sent.status, 200);
  const [typed] = api.fleet.sent;
  assert.ok(typed.text.length < 900, `typed short (${typed.text.length} characters)`);
  assert.match(typed.text, /^\[Message from session c0c0c0c0 "Move invoice totals", which this session started\. Answer it with: woodshed-session send c0c0c0c0 "<answer>"\]\nIts page: https:\/\/console\.example\/s\/c0c0c0c0\n\nDone: totals are in cents\.\n/);
  assert.ok(typed.text.includes(`(The whole message, ${said.length} characters, is in ${MESSAGE_FILE_MARK}: read all of it before you answer.)`), 'it names the file');
  assert.ok(typed.whole.endsWith(`\n\n${said}`), 'all of it goes to the file, under the same head');
  assert.ok(typed.whole.startsWith(typed.text.split('\n\n')[0]), 'the file starts with the same head');
  assert.equal(typed.fileName, 'message-from-c0c0c0c0.md');
});

test('typedMessage types a message whole up to its limits, and cuts a long first line at a word', () => {
  const from = { id: 'c0c0c0c0', title: 'Move invoice totals', startedFrom: 'b0b0b0b0' };
  const to = { id: 'b0b0b0b0' };
  const short = typedMessage({ from, to, said: 'x '.repeat(TYPED_WHOLE_CHARS / 2).trim(), publicUrl: '' });
  assert.equal(short.whole, undefined, 'at the limit, whole');
  assert.ok(!short.text.includes('Its page:'), 'no link with no public address');
  const eight = typedMessage({ from, to, said: Array.from({ length: 9 }, () => 'a').join('\n'), publicUrl: '' });
  assert.ok(eight.whole, 'past the lines, short');
  const long = typedMessage({ from, to, said: 'word '.repeat(400).trim(), publicUrl: '' });
  const start = long.text.split('\n\n')[1];
  assert.match(start, /^(word )+word …$/, 'cut at a word, with an ellipsis');
  assert.ok(start.length <= 310);
});

// Out of memory (memoryNotice.mjs): what another session reads of one, so an agent following it can tell its person.
test('get, wait and read say a session ran out of memory, with what to do', async (t) => {
  const { token, child, sessions } = family();
  const statusd = async () => ({ entries: [{ role: 'assistant', text: 'Running the tests.', at: '2026-11-23T11:02:00.000Z' }] });
  const api = await serve({ sessions, statusd });
  t.after(api.close);
  const killed = (at) => ({ kind: 'killed', at, kills: 1, run: child.startedAt ?? null, usedBytes: 7e9, limitBytes: 8e9, said: 'Out of memory: a process in this session was killed.', next: 'Stop it and resume it.' });
  child.state = 'working';
  setTimeout(() => { child.memory = killed(new Date().toISOString()); }, 40);
  const waited = await api.call('GET', `/sessions/${child.id}/wait?for=settled`, { token });
  assert.equal(waited.body.memory.word, 'out of memory', 'the wait ends on it, though the session still works');
  assert.equal(waited.body.session.memory.said, 'Out of memory: a process in this session was killed.');
  assert.equal((await api.call('GET', `/sessions/${child.id}`, { token })).body.session.memory.next, 'Stop it and resume it.');
  const read = await api.call('GET', `/sessions/${child.id}/transcript`, { token });
  assert.equal(read.body.memory.kind, 'killed');

  Object.assign(child, { status: 'stopped', memory: { ...killed(new Date().toISOString()), kind: 'container', said: 'Out of memory: the session\'s container was killed.' } });
  const stopped = await api.call('GET', `/sessions/${child.id}/transcript`, { token });
  assert.equal(stopped.status, 409);
  assert.match(stopped.body.error, /is not running: Out of memory: the session's container was killed\. Resume it/);
});

test('a wait ends on a not-answering notice raised after it began, though the notice is dated to a minute before', async (t) => {
  const { token, child, sessions } = family();
  const api = await serve({ sessions });
  t.after(api.close);
  child.state = 'working';
  setTimeout(() => {
    const now = Date.now();
    child.memory = { kind: 'unanswered', at: new Date(now - 60_000).toISOString(), notedAt: new Date(now).toISOString(), kills: 0, run: null, said: 'Not answering: …', next: 'Stop it and resume it.' };
  }, 40);
  const waited = await api.call('GET', `/sessions/${child.id}/wait?for=settled`, { token });
  assert.equal(waited.body.memory?.word, 'not answering');
});

// A person's orchestrator, on (orchestratorOf answers it) or off (null), beside a session they started themselves.
function withOrchestrator(extra = {}) {
  const { token, session } = holder({ title: 'Fix the sync', ...extra });
  const orchestrator = { id: '0c0c0c0c', owner: 'joel', orchestrator: true, status: 'stopped', state: null, title: 'Orchestrator', createdAt: new Date(NOW - 86_400_000).toISOString() };
  const theirs = { id: '0d0d0d0d', owner: 'mia', orchestrator: true, status: 'running', state: 'done', title: 'Orchestrator', createdAt: new Date(NOW).toISOString() };
  const on = new Map([['joel', orchestrator], ['mia', theirs]]);
  return { token, session, orchestrator, theirs, sessions: [session, orchestrator, theirs], orchestratorOf: (login) => on.get(login) ?? null, on };
}

test('a session its person started replies to their orchestrator while it is on, a question too', async (t) => {
  const { token, session, orchestrator, sessions, orchestratorOf, on } = withOrchestrator();
  const api = await serve({ sessions, orchestratorOf, send: async () => 'queued' });
  t.after(api.close);
  const listed = await api.call('GET', '/sessions', { token });
  assert.equal(listed.body.startedFrom, null);
  assert.equal(listed.body.orchestrator.id, orchestrator.id, 'no starter: its person\'s orchestrator');
  const sent = await api.call('POST', `/sessions/${orchestrator.id}/messages`, { token, body: { text: 'Merge now, or after QA?', question: true } });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.held, true, 'held for a stopped orchestrator, typed in once it is at its prompt');
  assert.deepEqual(api.fleet.sent, [{ id: orchestrator.id, text: `[Message from session ${session.id} "Fix the sync", another session of your person's. Answer it with: woodshed-session send ${session.id} "<answer>"]\nIts page: https://console.example/s/${session.id}\n\nMerge now, or after QA?` }]);
  assert.deepEqual(api.fleet.questions, [['asked', session.id, orchestrator.id]], 'the session reads as asking, and the watch wakes the orchestrator for it');

  // Off: none named, so `reply` says what it always said.
  on.delete('joel');
  assert.equal((await api.call('GET', '/sessions', { token })).body.orchestrator, null);
});

test('an orchestrator on but never run is named with no id; a message for it waits on the session, a question noted', async (t) => {
  const { token, session, sessions, on } = withOrchestrator();
  on.delete('joel');
  const turnedOn = new Set(['joel']);
  const api = await serve({ sessions, orchestratorOf: (login) => on.get(login) ?? null, orchestratorOn: (login) => turnedOn.has(login), send: async () => 'queued' });
  t.after(api.close);
  const listed = await api.call('GET', '/sessions', { token });
  assert.deepEqual(listed.body.orchestrator, { id: null, title: 'Orchestrator', status: 'not started', notStarted: true });

  const asked = await api.call('POST', '/orchestrator/messages', { token, body: { text: 'Merge now, or after QA?', question: true } });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.notStarted, true);
  assert.deepEqual(api.fleet.sent, [], 'nothing to type it into yet');
  assert.deepEqual(api.fleet.questions, [['asked', session.id, 'orchestrator']], 'asked of the one to come, which the watch starts');
  assert.equal(session.forOrchestrator.length, 1);
  assert.match(session.forOrchestrator[0].text, new RegExp(`^\\[Message from session ${session.id} "Fix the sync", another session of your person's\\.`));
  assert.deepEqual([session.forOrchestrator[0].said, session.forOrchestrator[0].question], ['Merge now, or after QA?', true]);

  for (let i = 1; i < 5; i += 1) assert.equal((await api.call('POST', '/orchestrator/messages', { token, body: { text: `Note ${i}` } })).status, 200);
  const more = await api.call('POST', '/orchestrator/messages', { token, body: { text: 'One too many' } });
  assert.equal(more.status, 429, 'five at most wait on one session');

  // Once one runs, the same route sends to it as to any session.
  const o = { id: '0e0e0e0e', owner: 'joel', orchestrator: true, status: 'running', state: 'done', title: 'Orchestrator', createdAt: new Date(NOW).toISOString() };
  sessions.push(o);
  on.set('joel', o);
  assert.equal((await api.call('POST', '/orchestrator/messages', { token, body: { text: 'Done.' } })).status, 200);
  assert.equal(api.fleet.sent.at(-1).id, o.id);

  // Off: neither named nor sent to.
  on.delete('joel');
  turnedOn.delete('joel');
  assert.equal((await api.call('GET', '/sessions', { token })).body.orchestrator, null);
  assert.equal((await api.call('POST', '/orchestrator/messages', { token, body: { text: 'x' } })).status, 404);
});

test('POST /orchestrator/messages: only the person\'s own untainted private session reaches it, their orchestrator alone', async (t) => {
  const { token, session, sessions, on } = withOrchestrator();
  // Neither person's orchestrator has run yet.
  on.delete('joel');
  on.delete('mia');
  const turnedOn = new Set(['joel', 'mia']);
  const call = (api, tok, body = { text: 'Merge now?', question: true }) => api.call('POST', '/orchestrator/messages', { token: tok, body });
  // Each kind of session that gets no start token (a shared one, a question from Slack, a review, a QA run) holds none
  // that works: as with a token the console never made, or none at all.
  const shared = { id: 'bbbb0001', status: 'running', kind: 'task', startTokenHash: startTokenHash(newStartToken()), createdAt: new Date(NOW).toISOString() };
  const askToken = newStartToken();
  const ask = { id: 'bbbb0002', owner: 'joel', status: 'running', kind: 'ask', startTokenHash: startTokenHash(askToken), createdAt: new Date(NOW).toISOString() };
  const reviewToken = newStartToken();
  const review = { id: 'bbbb0003', owner: 'joel', status: 'running', kind: 'task', trigger: 'review', review: { pr: 3 }, startTokenHash: startTokenHash(reviewToken), createdAt: new Date(NOW).toISOString() };
  const qaToken = newStartToken();
  const qa = { id: 'bbbb0004', owner: 'joel', status: 'running', kind: 'task', trigger: 'qa', qa: { pr: 3 }, startTokenHash: startTokenHash(qaToken), createdAt: new Date(NOW).toISOString() };
  const stoppedToken = newStartToken();
  const stopped = { id: 'bbbb0005', owner: 'joel', status: 'stopped', kind: 'task', startTokenHash: startTokenHash(stoppedToken), createdAt: new Date(NOW).toISOString() };
  const taintedToken = newStartToken();
  const tainted = { id: 'bbbb0006', owner: 'joel', status: 'running', kind: 'task', taintedAt: new Date(NOW).toISOString(), startTokenHash: startTokenHash(taintedToken), createdAt: new Date(NOW).toISOString() };
  // Mia's own session, whose person has an orchestrator on too.
  const miaToken = newStartToken();
  const mias = { id: 'bbbb0007', owner: 'mia', status: 'running', kind: 'task', startTokenHash: startTokenHash(miaToken), createdAt: new Date(NOW).toISOString() };
  sessions.push(shared, ask, review, qa, stopped, tainted, mias);
  const api = await serve({ sessions, orchestratorOf: (login) => on.get(login) ?? null, orchestratorOn: (login) => turnedOn.has(login), send: async () => 'queued' });
  t.after(api.close);

  for (const [who, tok] of [['no token', null], ['a token the console never made', newStartToken()], ['a shared session', null], ['a question from Slack', askToken],
    ['a review', reviewToken], ['a QA run', qaToken], ['a stopped session', stoppedToken]]) {
    const out = await call(api, tok);
    assert.equal(out.status, 401, who);
  }
  const refused = await call(api, taintedToken);
  assert.equal(refused.status, 403, 'a tainted session');
  assert.match(refused.body.error, /has seen production data/);
  for (const s of [shared, ask, review, qa, stopped, tainted]) assert.equal(s.forOrchestrator, undefined, `nothing held on ${s.id}`);
  assert.deepEqual(api.fleet.questions, [], 'nothing noted as asked');

  // Its person's own private session: held on it, for its own person's orchestrator.
  assert.equal((await call(api, token)).status, 200);
  assert.equal(session.forOrchestrator.length, 1);
  // Mia's, held on hers, and her orchestrator, once it runs, is the one it reaches: never joel's.
  assert.equal((await call(api, miaToken)).status, 200);
  assert.equal(mias.forOrchestrator.length, 1);
  const theirs = sessions.find((s) => s.id === '0d0d0d0d');
  on.set('mia', theirs);
  assert.equal((await call(api, miaToken, { text: 'Done.' })).status, 200);
  assert.deepEqual(api.fleet.sent.map((m) => m.id), [theirs.id]);
  // An orchestrator of another person's handed over by mistake is never reached.
  on.set('joel', theirs);
  assert.equal((await call(api, token, { text: 'x' })).status, 404);
  assert.deepEqual(api.fleet.sent.map((m) => m.id), [theirs.id]);
});

test('a session with a starter replies to it; the orchestrator itself, and another person\'s, are never named', async (t) => {
  const { token, session, orchestrator, theirs, sessions, orchestratorOf, on } = withOrchestrator();
  const starter = { id: 'eeee0001', owner: 'joel', status: 'running', state: 'done', title: 'Plan', createdAt: new Date(NOW).toISOString() };
  sessions.push(starter);
  session.startedFrom = starter.id;
  const api = await serve({ sessions, orchestratorOf });
  t.after(api.close);
  const listed = await api.call('GET', '/sessions', { token });
  assert.equal(listed.body.startedFrom.id, starter.id);
  assert.equal(listed.body.orchestrator, null, 'its starter follows it');

  // A starter gone from the list: back to the orchestrator.
  session.startedFrom = 'ffff0001';
  assert.equal((await api.call('GET', '/sessions', { token })).body.orchestrator.id, orchestrator.id);

  // Another person's orchestrator, even handed over by mistake, is not reached.
  on.set('joel', theirs);
  assert.equal((await api.call('GET', '/sessions', { token })).body.orchestrator, null);
  assert.equal((await api.call('POST', `/sessions/${theirs.id}/messages`, { token, body: { text: 'x' } })).status, 404);
  // A session of the person's that is not their orchestrator is not taken for it.
  on.set('joel', starter);
  assert.equal((await api.call('GET', '/sessions', { token })).body.orchestrator, null);

  // The orchestrator replies to nobody: it has no orchestrator of its own.
  on.set('joel', orchestrator);
  const orchestratorToken = newStartToken();
  Object.assign(orchestrator, { status: 'running', state: 'done', startTokenHash: startTokenHash(orchestratorToken) });
  assert.equal((await api.call('GET', '/sessions', { token: orchestratorToken })).body.orchestrator, null);
  assert.equal(api.fleet.sent.length, 0);
});

test('a tainted session sends its person\'s orchestrator nothing, a reply or a question', async (t) => {
  const { token, orchestrator, sessions, orchestratorOf } = withOrchestrator({ taintedAt: new Date(NOW).toISOString() });
  const api = await serve({ sessions, orchestratorOf });
  t.after(api.close);
  assert.equal((await api.call('GET', '/sessions', { token })).status, 403, '`reply` cannot even learn where it would go');
  for (const body of [{ text: 'The prod row says 42' }, { text: 'Is 42 right?', question: true }]) {
    const out = await api.call('POST', `/sessions/${orchestrator.id}/messages`, { token, body });
    assert.equal(out.status, 403);
    assert.match(out.body.error, /has seen production data/);
  }
  assert.deepEqual(api.fleet.sent, []);
  assert.deepEqual(api.fleet.questions, []);
});

test('a session the orchestrator started, separate or not, replies to it as any started session does', async (t) => {
  const { orchestrator, sessions, orchestratorOf } = withOrchestrator();
  Object.assign(orchestrator, { status: 'running', state: 'done' });
  const childToken = newStartToken();
  const apart = { id: 'c1c1c1c1', owner: 'joel', status: 'running', state: 'done', title: 'Its own work', startedFrom: orchestrator.id, startedApart: true,
    startTokenHash: startTokenHash(childToken), createdAt: new Date(NOW).toISOString() };
  sessions.push(apart);
  const api = await serve({ sessions, orchestratorOf });
  t.after(api.close);
  const listed = await api.call('GET', '/sessions', { token: childToken });
  assert.equal(listed.body.startedFrom.id, orchestrator.id, '--separate keeps startedFrom: reply reaches the orchestrator');
  await api.call('POST', `/sessions/${orchestrator.id}/messages`, { token: childToken, body: { text: 'PR #12 is open.' } });
  assert.match(api.fleet.sent[0].text, /^\[Message from session c1c1c1c1 "Its own work", which this session started\. Answer it with: woodshed-session send c1c1c1c1 "<answer>"\]/);
});

// `woodshed-session todo`: the person's todos, as the session's person, with the session as the source.
test('a session adds a todo for its person or another member, and lists theirs', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  todos.add({ by: 'mia', owner: 'mia', title: 'Mia\'s own' });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);
  const mine = await api.call('POST', '/todos', { token, body: { title: 'Check the export on staging', links: ['https://github.com/acme/web/issues/12'] } });
  assert.equal(mine.status, 201);
  assert.equal(mine.body.todo.owner, 'joel');
  assert.equal(mine.body.todo.project, 'web', 'on the session\'s own project');
  assert.deepEqual(mine.body.todo.source, { kind: 'session', sessionId: 'aaaa0001' });
  assert.deepEqual(mine.body.todo.links.map((l) => l.url), ['https://github.com/acme/web/issues/12']);
  const forMia = await api.call('POST', '/todos', { token, body: { title: 'Review the export', owner: 'mia' } });
  assert.equal(forMia.body.todo.owner, 'mia');
  assert.equal(forMia.body.todo.createdBy, 'joel');
  const own = await api.call('POST', '/todos', { token, body: { title: 'Rotate the key', owner: null } });
  assert.equal(own.body.todo.owner, 'joel', 'no owner is the person\'s own: there are no team todos');

  const listed = await api.call('GET', '/todos', { token });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.todos.map((x) => x.title).sort(), ['Check the export on staging', 'Rotate the key'], 'joel\'s own, never Mia\'s');
  assert.equal((await api.call('POST', '/todos', { token, body: { title: '  ' } })).status, 400, 'the store\'s own checks answer');
  assert.equal((await api.call('POST', '/todos', { token, body: { title: 'x', links: ['ftp://nope'] } })).status, 400);
});

test('an orchestrator\'s todo says it came from the orchestrator', async (t) => {
  const { token, session } = holder({ orchestrator: true });
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);
  const out = await api.call('POST', '/todos', { token, body: { title: 'Remind joel to call the bank' } });
  assert.deepEqual(out.body.todo.source, { kind: 'orchestrator', sessionId: 'aaaa0001' });
});

test('a tainted session, or a person no longer allowed, adds no todo; a console with none says so', async (t) => {
  const tainted = holder({ taintedAt: new Date(NOW).toISOString() });
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const api = await serve({ sessions: [tainted.session], todos });
  t.after(api.close);
  const refused = await api.call('POST', '/todos', { token: tainted.token, body: { title: 'x' } });
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /production data/);
  assert.equal((await api.call('GET', '/todos', { token: tainted.token })).status, 403);

  const gone = holder();
  const api2 = await serve({ sessions: [gone.session], todos, canWrite: () => false });
  t.after(api2.close);
  assert.equal((await api2.call('POST', '/todos', { token: gone.token, body: { title: 'x' } })).status, 403);
  assert.equal(todos.list('joel').length, 0);

  const none = holder();
  const api3 = await serve({ sessions: [none.session] });
  t.after(api3.close);
  const out = await api3.call('GET', '/todos', { token: none.token });
  assert.equal(out.status, 404);
  assert.match(out.body.error, /keeps no todos/);
});

test('a session whose person can no longer use the console lists no todos', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  todos.add({ by: 'joel', title: 'Added before they left' });
  let member = true;
  const api = await serve({ sessions: [session], todos, allowed: () => member });
  t.after(api.close);
  assert.equal((await api.call('GET', '/todos', { token })).body.todos.length, 1);
  member = false;
  const out = await api.call('GET', '/todos', { token });
  assert.equal(out.status, 403);
  assert.equal(out.body.todos, undefined);
});

test('a session locked down or tainted while its todo was on its way adds nothing', async (t) => {
  // Its lockdown starts during the access checks: the fleet calls it locked from then on (fleet.isLocked).
  const locking = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const locked = new Set();
  const api = await serve({ sessions: [locking.session], todos, canWrite: async () => { locked.add(locking.session.id); return true; } });
  t.after(api.close);
  api.fleet.isLocked = (s) => Boolean(s.taintedAt) || locked.has(s.id);
  const out = await api.call('POST', '/todos', { token: locking.token, body: { title: 'what it saw' } });
  assert.equal(out.status, 403);
  assert.match(out.body.error, /production data/);

  // Tainted outright while its body was read.
  const tainted = holder();
  const api2 = await serve({ sessions: [tainted.session], todos, canWrite: async () => { tainted.session.taintedAt = new Date(NOW).toISOString(); return true; } });
  t.after(api2.close);
  assert.equal((await api2.call('POST', '/todos', { token: tainted.token, body: { title: 'what it saw' } })).status, 403);
  assert.equal(todos.list('joel').length, 0, 'no todo was added');
});

test('a todo for another person goes to them as People spells them, and to nobody not on People', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const people = ['joel', 'Mia-Dev'];
  const api = await serve({ sessions: [session], todos, memberLogin: (login) => people.find((p) => p.toLowerCase() === login.toLowerCase()) ?? null });
  t.after(api.close);
  const out = await api.call('POST', '/todos', { token, body: { title: 'Review the export', owner: 'mia-dev' } });
  assert.equal(out.status, 201);
  assert.equal(out.body.todo.owner, 'Mia-Dev');
  assert.equal(todos.list('Mia-Dev').length, 1, 'Mia sees it');
  const stranger = await api.call('POST', '/todos', { token, body: { title: 'x', owner: 'nobody-here' } });
  assert.equal(stranger.status, 400);
  assert.match(stranger.body.error, /@nobody-here is not on this console's People list/);
  assert.equal((await api.call('POST', '/todos', { token, body: { title: 'mine' } })).body.todo.owner, 'joel');
  assert.equal((await api.call('POST', '/todos', { token, body: { title: 'mine too', owner: 'JOEL' } })).body.todo.owner, 'joel');
});

test('woodshed-session todo answers only while the person\'s Todos are on, and adds for another only while theirs are', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const on = new Set(['mia']);
  const api = await serve({ sessions: [session], todos, todosOn: (login) => on.has(login) });
  t.after(api.close);
  for (const [method, body] of [['GET', undefined], ['POST', { title: 'x' }]]) {
    const off = await api.call(method, '/todos', { token, body });
    assert.equal(off.status, 404, method);
    assert.deepEqual(off.body, { error: 'Todos are off for you: turn them on in My settings', off: true }, 'the Todos routes\' own words');
  }
  on.add('joel');
  on.delete('mia');
  const theirs = await api.call('POST', '/todos', { token, body: { title: 'Review it', owner: 'mia' } });
  assert.equal(theirs.status, 409);
  assert.equal(theirs.body.error, '@mia has Todos off: they turn them on in My settings');
  assert.equal(todos.list('mia').length + todos.list('joel').length, 0, 'nothing was added');
  assert.equal((await api.call('POST', '/todos', { token, body: { title: 'mine' } })).status, 201);
});

test('another session sees what one waits on, and of a tainted one only that it asks or runs a job', () => {
  const base = { id: 'bbbb0002', owner: 'joel', status: 'running', state: 'done', asks: true, question: 'Shall I fix the flaky tests?', shells: 1, jobs: ['Run the tests'] };
  const seen = startedSummary(base, { publicUrl: 'https://console.example' });
  assert.deepEqual([seen.state, seen.asks, seen.question, seen.jobs], ['done', true, 'Shall I fix the flaky tests?', ['Run the tests']]);
  const tainted = startedSummary({ ...base, taintedAt: new Date(NOW).toISOString() }, { publicUrl: 'https://console.example' });
  assert.deepEqual([tainted.asks, tainted.question, tainted.jobs], [true, null, []]);
  assert.ok(!JSON.stringify(tainted).includes('flaky'));
  const working = startedSummary({ ...base, state: 'working' }, { publicUrl: 'https://console.example' });
  assert.deepEqual([working.asks, working.question, working.jobs], [false, null, []], 'only a finished turn waits on anything');
});

test('a session marks one of its person\'s todos done, now or once its pull request merges, and nobody else\'s', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const now = todos.add({ by: 'joel', title: 'Rotate the key' });
  const later = todos.add({ by: 'joel', title: 'Fix the export' });
  const mias = todos.add({ by: 'mia', title: 'Mia\'s own' });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);

  const done = await api.call('POST', `/todos/${now.id}/done`, { token, body: {} });
  assert.equal(done.status, 200);
  assert.ok(done.body.todo.doneAt);
  assert.equal(done.body.todo.doneBy, 'joel');
  assert.equal(done.body.todo.history.at(-1).what, 'done: a session marked it done', 'the history never names the session');

  const tied = await api.call('POST', `/todos/${later.id}/done`, { token, body: { when: 'merged' } });
  assert.equal(tied.status, 200);
  assert.equal(tied.body.whenMerged, true);
  assert.equal(tied.body.todo.doneAt, null, 'not done yet: its pull request has not merged');
  assert.deepEqual(todos.get(later.id, 'joel').sessions, ['aaaa0001'], 'tied to the session, which the watch ticks it from');
  assert.equal(todos.openWithSessions()[0].id, later.id);

  const again = await api.call('POST', `/todos/${now.id}/done`, { token, body: { when: 'merged' } });
  assert.equal(again.status, 200);
  assert.deepEqual(todos.get(now.id, 'joel').sessions, [], 'a todo done already is not tied');

  const other = await api.call('POST', `/todos/${mias.id}/done`, { token, body: {} });
  assert.equal(other.status, 404, 'another person\'s todo is one that does not exist');
  assert.equal(todos.get(mias.id, 'mia').doneAt, null);
  assert.equal((await api.call('POST', '/todos/0000beef/done', { token, body: {} })).status, 404);
  assert.equal((await api.call('POST', `/todos/${later.id}/done`, { token, body: { when: 'tomorrow' } })).status, 400);
  assert.equal((await api.call('GET', `/todos/${later.id}/done`, { token })).status, 404);
});

test('a tainted session, a person no longer allowed, or one with Todos off marks no todo done', async (t) => {
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Rotate the key' });

  const tainted = holder({ taintedAt: new Date(NOW).toISOString() });
  const api = await serve({ sessions: [tainted.session], todos });
  t.after(api.close);
  assert.equal((await api.call('POST', `/todos/${todo.id}/done`, { token: tainted.token, body: {} })).status, 403);

  const locking = holder();
  const locked = new Set();
  const api2 = await serve({ sessions: [locking.session], todos, canWrite: async () => { locked.add(locking.session.id); return true; } });
  t.after(api2.close);
  api2.fleet.isLocked = (s) => locked.has(s.id);
  const out = await api2.call('POST', `/todos/${todo.id}/done`, { token: locking.token, body: { when: 'merged' } });
  assert.equal(out.status, 403);
  assert.match(out.body.error, /production data/);

  const gone = holder();
  const api3 = await serve({ sessions: [gone.session], todos, canWrite: () => false });
  t.after(api3.close);
  assert.equal((await api3.call('POST', `/todos/${todo.id}/done`, { token: gone.token, body: {} })).status, 403);

  const off = holder();
  const api4 = await serve({ sessions: [off.session], todos, todosOn: () => false });
  t.after(api4.close);
  const refused = await api4.call('POST', `/todos/${todo.id}/done`, { token: off.token, body: {} });
  assert.equal(refused.status, 404);
  assert.equal(refused.body.off, true);

  const kept = todos.get(todo.id, 'joel');
  assert.equal(kept.doneAt, null);
  assert.deepEqual(kept.sessions, []);
});

test('a session does to its person\'s todo what the Todos drawer does: edit, steps, links, reopen, hand over, remove', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  const people = ['joel', 'Mia-Dev'];
  const api = await serve({ sessions: [session], todos, memberLogin: (l) => people.find((p) => p.toLowerCase() === l.toLowerCase()) ?? null });
  t.after(api.close);

  for (const path of [`/todos/${todo.id}`, `/todos/${todo.id}/links`, `/todos/${todo.id}/links/remove`, `/todos/${todo.id}/hand-over`, `/todos/${todo.id}/remove`, `/todos/${todo.id}/start`, `/todos/${todo.id}/done`]) {
    assert.ok(isStartsPath(path), `the server sends ${path} here`);
  }
  assert.equal(isStartsPath(`/todos/${todo.id}/nope`), false);

  assert.equal((await api.call('GET', `/todos/${todo.id}`, { token })).body.todo.title, 'Fix the export');
  const edited = await api.call('POST', `/todos/${todo.id}`, { token, body: { title: 'Fix the CSV export', notes: 'Dates are off', steps: ['Find it', { text: 'Fix it', done: true }] } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.todo.title, 'Fix the CSV export');
  assert.deepEqual(edited.body.todo.steps, [{ text: 'Find it', done: false }, { text: 'Fix it', done: true }]);
  assert.equal((await api.call('POST', `/todos/${todo.id}`, { token, body: {} })).status, 400, 'the store\'s own checks answer');

  const linked = await api.call('POST', `/todos/${todo.id}/links`, { token, body: { url: 'https://github.com/acme/web/issues/12' } });
  assert.deepEqual(linked.body.todo.links.map((l) => l.label), ['acme/web #12']);
  const unlinked = await api.call('POST', `/todos/${todo.id}/links/remove`, { token, body: { url: 'https://github.com/acme/web/issues/12' } });
  assert.deepEqual(unlinked.body.todo.links, []);

  assert.ok((await api.call('POST', `/todos/${todo.id}/done`, { token, body: {} })).body.todo.doneAt);
  const reopened = await api.call('POST', `/todos/${todo.id}/done`, { token, body: { done: false } });
  assert.equal(reopened.body.todo.doneAt, null);
  assert.equal((await api.call('POST', `/todos/${todo.id}/done`, { token, body: { done: false, when: 'merged' } })).status, 400);

  const stranger = await api.call('POST', `/todos/${todo.id}/hand-over`, { token, body: { to: 'nobody-here' } });
  assert.equal(stranger.status, 400);
  const handed = await api.call('POST', `/todos/${todo.id}/hand-over`, { token, body: { to: '@mia-dev', note: 'yours now' } });
  assert.equal(handed.status, 200);
  assert.equal(handed.body.todo.owner, 'Mia-Dev', 'as People spells them');
  assert.equal((await api.call('GET', `/todos/${todo.id}`, { token })).status, 404, 'handed over, it is no longer the person\'s');

  const other = todos.add({ by: 'joel', title: 'Gone soon' });
  assert.deepEqual((await api.call('POST', `/todos/${other.id}/remove`, { token, body: {} })).body, { removed: other.id });
  assert.equal(todos.list('joel').length, 0);
});

test('a session hands a todo over only to a member whose Todos are on', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  const api = await serve({ sessions: [session], todos, todosOn: (login) => login === 'joel' });
  t.after(api.close);
  const out = await api.call('POST', `/todos/${todo.id}/hand-over`, { token, body: { to: 'mia' } });
  assert.equal(out.status, 409);
  assert.match(out.body.error, /@mia has Todos off/);
  assert.equal(todos.get(todo.id, 'joel').owner, 'joel');
});

test('a session starts a session on a todo: nested under it, with the todo\'s prompt, and linked to the todo', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export', project: 'api', steps: ['Find it'] });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);
  const out = await api.call('POST', `/todos/${todo.id}/start`, { token, body: { prompt: 'Only the dates' } });
  assert.equal(out.status, 201);
  const [{ body }] = api.asked;
  assert.match(body.prompt, /^Only the dates\n\nSteps still open:\n- Find it\n/);
  assert.match(body.prompt, new RegExp(`started from the todo "Fix the export" \\(${todo.id}\\)`));
  assert.equal(body.name, 'Fix the export');
  assert.equal(body.project, 'api', 'on the todo\'s project');
  assert.equal(body.startedFrom, 'aaaa0001', 'nested under the session that started it');
  assert.equal(body.permissionMode, 'acceptEdits', 'no looser than it');
  assert.deepEqual(out.body.todo.sessions, [out.body.session.id]);
  assert.deepEqual(todos.get(todo.id, 'joel').sessions, [out.body.session.id]);

  const refused = await serve({ sessions: [session], todos, startMine: async () => ({ status: 409, body: { error: 'save your Claude token on My settings first' } }) });
  t.after(refused.close);
  const no = await refused.call('POST', `/todos/${todo.id}/start`, { token, body: {} });
  assert.equal(no.status, 409);
  assert.equal(todos.get(todo.id, 'joel').sessions.length, 1, 'a refused start links nothing');
});

test('a todo a session tied with when: merged is ticked by the watch once that session\'s pull request merges', async (t) => {
  const { token, session } = holder({ prUrl: 'https://github.com/acme/web/pull/7' });
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);
  await api.call('POST', `/todos/${todo.id}/done`, { token, body: { when: 'merged' } });
  let state = 'open';
  const watch = createTodoWatch({ todos, find: (id) => api.fleet.find(id), prView: () => ({ state }) });
  assert.deepEqual(watch.tick(), [], 'open: not yet');
  state = 'merged';
  assert.deepEqual(watch.tick(), [todo.id]);
  assert.ok(todos.get(todo.id, 'joel').doneAt);
});

test('a todo handed over shows its new owner\'s session none of the earlier owner\'s private sessions, nor what merged', async (t) => {
  // Mia's private session merged a pull request that ticked the todo; she opened it again and handed it to Joel.
  const mias = { id: 'aaaa00f1', owner: 'mia', status: 'running', prUrl: 'https://github.com/acme/web/pull/7' };
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'mia', title: 'Fix the export' });
  todos.linkSession(todo.id, 'mia', mias.id);
  todos.setDone(todo.id, null, true, { system: true, prs: [mias.prUrl] });
  todos.setDone(todo.id, 'mia', false);
  todos.handOver(todo.id, 'mia', 'joel');
  const api = await serve({ sessions: [session, mias], todos, startMine: null });
  t.after(api.close);

  const seen = [];
  seen.push((await api.call('GET', '/todos', { token })).body.todos[0]);
  seen.push((await api.call('GET', `/todos/${todo.id}`, { token })).body.todo);
  seen.push((await api.call('POST', `/todos/${todo.id}`, { token, body: { notes: 'mine now' } })).body.todo);
  seen.push((await api.call('POST', `/todos/${todo.id}/done`, { token, body: { when: 'merged' } })).body.todo);
  seen.push((await api.call('POST', `/todos/${todo.id}/start`, { token, body: {} })).body.todo);
  for (const shown of seen) {
    const text = JSON.stringify(shown);
    assert.doesNotMatch(text, /aaaa00f1/, 'no session of Mia\'s');
    assert.doesNotMatch(text, /pull\/7/, 'no pull request that ticked it');
    assert.equal(shown.tickedPrs, undefined);
  }
  assert.deepEqual(seen.at(-1).sessions, ['aaaa0001', seen.at(-1).sessions[1]], 'Joel\'s own sessions are shown');
  assert.equal(seen.at(-1).sessions.length, 2);
  assert.ok(todos.get(todo.id, 'joel').sessions.includes('aaaa00f1'), 'the store keeps it: only what is shown leaves it out');
});

test('a session tied with when: merged after an earlier merge waits for a new one', async (t) => {
  const { token, session } = holder({ prUrl: 'https://github.com/acme/web/pull/9', prUrls: ['https://github.com/acme/web/pull/7', 'https://github.com/acme/web/pull/9'] });
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  const states = { 'https://github.com/acme/web/pull/7': 'merged', 'https://github.com/acme/web/pull/9': 'open' };
  const prView = (url) => (states[url] ? { state: states[url] } : null);
  const api = await serve({ sessions: [session], todos, prView });
  t.after(api.close);
  const tied = await api.call('POST', `/todos/${todo.id}/done`, { token, body: { when: 'merged' } });
  assert.equal(tied.body.todo.history.at(-1).what, 'tied a session to it, done when its pull request merges');
  const watch = createTodoWatch({ todos, find: (id) => api.fleet.find(id), prView });
  assert.deepEqual(watch.tick(), [], '#7 merged before the tie: it does not tick it');
  states['https://github.com/acme/web/pull/9'] = 'merged';
  assert.deepEqual(watch.tick(), [todo.id], '#9, the todo\'s own, does');
});

test('a session changes one step on the todo as it is now: a step the drawer added or ticked meanwhile is kept', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export', steps: ['Find it', 'Fix it'] });
  const api = await serve({ sessions: [session], todos });
  t.after(api.close);
  assert.ok(isStartsPath(`/todos/${todo.id}/steps`));
  // The session read the two steps; the drawer then ticks "Fix it" and adds a third.
  todos.update(todo.id, 'joel', { steps: [{ text: 'Find it' }, { text: 'Fix it', done: true }, { text: 'Test it' }] });
  const ticked = await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { index: 0, text: 'Find it', done: true } });
  assert.equal(ticked.status, 200);
  assert.deepEqual(ticked.body.todo.steps, [{ text: 'Find it', done: true }, { text: 'Fix it', done: true }, { text: 'Test it', done: false }], 'the drawer\'s changes are kept');
  const added = await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { add: 'Ship it' } });
  assert.deepEqual(added.body.todo.steps.map((st) => st.text), ['Find it', 'Fix it', 'Test it', 'Ship it']);
  // The drawer removes "Find it": step 1 the session read is now another step, so it is refused, not changed.
  todos.update(todo.id, 'joel', { steps: added.body.todo.steps.slice(1) });
  const moved = await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { index: 0, text: 'Find it', remove: true } });
  assert.equal(moved.status, 409);
  assert.match(moved.body.error, /changed since it was read/);
  assert.equal(todos.get(todo.id, 'joel').steps.length, 3, 'nothing removed');
  const removed = await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { index: 2, text: 'Ship it', remove: true } });
  assert.deepEqual(removed.body.todo.steps.map((st) => st.text), ['Fix it', 'Test it']);
  assert.equal((await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { index: 0, text: 'Fix it' } })).status, 400, 'add, done or remove');
  assert.equal((await api.call('POST', `/todos/${todo.id}/steps`, { token, body: { add: '  ' } })).status, 400);
});

test('a todo handed over while its session launched: the session still started, and its id is in the answer', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  const sessions = [session];
  const api = await serve({ sessions, todos, startMine: async (login, body) => {
    todos.handOver(todo.id, 'joel', 'mia');
    const made = { id: '5e550009', owner: login, title: body.name, status: 'queued', startedFrom: body.startedFrom, createdAt: new Date(NOW).toISOString(), options: {} };
    sessions.push(made);
    return { status: 201, body: made };
  } });
  t.after(api.close);
  const out = await api.call('POST', `/todos/${todo.id}/start`, { token, body: {} });
  assert.equal(out.status, 201);
  assert.equal(out.body.session.id, '5e550009');
  assert.equal(out.body.todo, null);
  assert.match(out.body.notLinked, /not linked to the todo: no such todo/);
  assert.deepEqual(todos.get(todo.id, 'mia').sessions, [], 'Mia\'s todo gets no session of Joel\'s');
});

test('a start whose session\'s lockdown began during its checks starts nothing, from a todo or not', async (t) => {
  const { token, session } = holder();
  const todos = createTodos({ state: {}, save() {} }, { now: () => NOW });
  const todo = todos.add({ by: 'joel', title: 'Fix the export' });
  let checks = 0;
  const locked = new Set();
  // The route's own checks pass first; the lockdown begins at the start's own write-access check.
  const api = await serve({ sessions: [session], todos, canWrite: async () => { if (++checks > 1) locked.add(session.id); return true; } });
  t.after(api.close);
  api.fleet.isLocked = (s) => locked.has(s.id);
  const out = await api.call('POST', `/todos/${todo.id}/start`, { token, body: {} });
  assert.equal(out.status, 403);
  assert.match(out.body.error, /production data/);
  assert.equal(api.asked.length, 0, 'nothing launched');
  const plain = await api.call('POST', '/sessions', { token, body: { prompt: 'what it saw' } });
  assert.equal(plain.status, 403);
  assert.equal(api.asked.length, 0);
});
