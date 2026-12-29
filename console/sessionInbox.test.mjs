import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createCliSignIn } from './cliSignIn.mjs';
import { createHandler } from './server.mjs';
import { MAX_INBOX, SENT_HEAD, STARTED_NOTE, TAKES_UP_MS, createSessionInbox } from './sessionInbox.mjs';
import { createSessionStarts, newStartToken, startTokenHash } from './sessionStarts.mjs';
import { publicSession } from './sessions.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://localhost:${server.address().port}`)));

// The console's real handler, command line sign-in, session API routes and inbox over a made-up fleet. mia has two
// sign-ins (two MCP clients, say) and octocat one.
async function consoleFor(t) {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const now = () => clock;
  const store = { state: {}, save() {} };
  const locking = new Set();
  const startTokens = {};
  const session = (id, owner, extra = {}) => {
    startTokens[id] = newStartToken();
    return { id, owner, kind: 'task', title: id, status: 'running', state: 'done', safeSend: true, endpoint: { host: '127.0.0.1', statusPort: 1 }, token: 'secret', startTokenHash: startTokenHash(startTokens[id]), ...extra };
  };
  const sessions = [session('aaaa0001', 'mia'), session('bbbb0002', 'octocat'), session('cccc0003', null)];
  const sent = [];
  const fleet = {
    sessions: () => sessions, find: (id) => sessions.find((s) => s.id === id) ?? null,
    isLocked: (s) => locking.has(s.id),
    setInbox: (s, inbox) => { s.inbox = inbox; },
    noteQuestion: (s, { to }) => { s.askedOf = to; },
    send: async (s, text) => { sent.push([s.id, text]); return 'sent'; },
    startPrivate: async (args) => { const s = session('dddd0004', args.owner, { prompt: args.prompt }); sessions.push(s); return s; },
  };
  const cli = createCliSignIn({ store, now, allowed: () => true, canWrite: async () => true });
  const inbox = createSessionInbox({ fleet, cli, now });
  const auth = { enabled: () => true, available: () => true, canWrite: async () => true, sessionFor: async (cookie) => (cookie ? { login: 'mia' } : null) };
  const config = { host: '127.0.0.1', publicUrl: 'http://pending', extraHosts: [], repo: 'acme/app', label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const userSettings = { view: () => ({ claudeToken: { set: true } }), refresh: async () => {}, limitsFor: () => ({ idleMs: 1, lifetimeMs: 1 }) };
  const handle = createHandler({ config, fleet, auth, cli, userSettings, sessionInbox: inbox });
  const page = http.createServer((req, res) => { handle(req, res); });
  const origin = await listen(page);
  config.publicUrl = origin;
  const starts = createSessionStarts({ fleet, config, startMine: null, inbox, now });
  const api = http.createServer((req, res) => { starts.handle(req, res); });
  const apiOrigin = await listen(api);
  t.after(() => { page.close(); api.close(); });
  const signIn = (login) => {
    const { deviceCode, userCode } = cli.start({ name: 'client' });
    cli.decide({ code: userCode, login, approve: true });
    const { token, id } = cli.poll(deviceCode);
    return { token, id };
  };
  const request = async (base, pathname, token, body, headers = {}) => {
    const res = await fetch(`${base}${pathname}`, {
      method: body ? 'POST' : 'GET', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    sessions, sent, cli, locking, fleet, first: signIn('mia'), second: signIn('mia'), other: signIn('octocat'),
    call: (signedIn, pathname, body, headers) => request(origin, pathname, signedIn?.token, body, headers),
    leave: (id, body) => request(apiOrigin, '/inbox', startTokens[id], body),
    replyTargets: (id) => request(apiOrigin, '/sessions', startTokens[id]),
    signIn,
    pass: (ms) => { clock += ms; },
  };
}
const INBOX = '/api/sessions/aaaa0001/inbox';
const texts = (answer) => answer.body.messages.map((m) => m.text);

test('a session answers the sign-in that wrote to it, which reads the message until it says it has it', async (t) => {
  const c = await consoleFor(t);
  assert.equal((await c.leave('aaaa0001', { text: 'early' })).status, 404, 'nobody outside waits on it yet');
  assert.equal((await c.replyTargets('aaaa0001')).body.inbox, undefined);
  assert.equal((await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'Which port?', inbox: true })).status, 200);
  assert.deepEqual(c.sent, [['aaaa0001', `${SENT_HEAD}Which port?`]]);
  assert.equal((await c.replyTargets('aaaa0001')).body.inbox, true);
  assert.equal((await c.leave('aaaa0001', { text: '7690' })).status, 200);
  await c.leave('aaaa0001', { text: 'Shall I change it?', question: true });
  assert.equal(c.sessions[0].askedOf, 'inbox');
  assert.deepEqual(texts(await c.call(c.first, INBOX)), ['7690', 'Shall I change it?']);
  assert.deepEqual(texts(await c.call(c.first, INBOX)), ['7690', 'Shall I change it?'], 'a read drops nothing: its answer may be lost');
  assert.deepEqual((await c.call(c.first, `${INBOX}/confirm`, { upTo: 1 })).body, { confirmed: 1 });
  assert.deepEqual(texts(await c.call(c.first, INBOX)), ['Shall I change it?']);
});

test('no other sign-in reads, drops or learns of a message: the same person\'s, another person\'s, the page\'s', async (t) => {
  const c = await consoleFor(t);
  await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true });
  await c.leave('aaaa0001', { text: 'for the first alone' });
  assert.deepEqual((await c.call(c.second, INBOX)).body, { messages: [], open: false, status: 'running', state: 'done' });
  assert.deepEqual((await c.call(c.second, `${INBOX}/confirm`, { upTo: 99 })).body, { confirmed: 0 });
  assert.equal((await c.call(c.other, INBOX)).status, 404);
  assert.equal((await c.call(c.other, `${INBOX}/confirm`, { upTo: 99 })).status, 404);
  assert.equal((await c.call(c.other, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true })).status, 404);
  // Naming the sign-in in the call changes nothing.
  assert.deepEqual((await c.call(c.second, `${INBOX}?tokenId=${c.first.id}&to=${c.first.id}`)).body.messages, []);
  assert.equal((await c.call({ token: `wsc_${'0'.repeat(64)}` }, INBOX)).status, 401);
  assert.equal((await c.call(c.first, INBOX, undefined, { origin: 'https://evil.example' })).status, 403);
  const page = await c.call(null, INBOX, undefined, { cookie: '__Host-woodshed_session=mia' });
  assert.equal(page.body?.messages, undefined, 'the page has no such route');
  assert.equal('inbox' in publicSession(c.sessions[0]), false, 'nor does the list carry it');
  assert.deepEqual(texts(await c.call(c.first, INBOX)), ['for the first alone']);
});

test('the last sign-in to ask is answered, and what was left for the one before stays that one\'s', async (t) => {
  const c = await consoleFor(t);
  await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'one', inbox: true });
  await c.leave('aaaa0001', { text: 'to the first', to: c.other.id });
  // Not while the session may still be answering the first: what it says would go to the second.
  const takeOver = () => c.call(c.second, '/api/sessions/aaaa0001/send', { text: 'two', inbox: true });
  assert.equal((await takeOver()).status, 409, 'just typed in, not shown as working yet');
  c.pass(TAKES_UP_MS);
  for (const busy of [{ state: 'working' }, { state: 'needs-you' }, { pendingMessages: [{ text: 'held' }] }]) {
    Object.assign(c.sessions[0], busy);
    assert.equal((await takeOver()).status, 409, JSON.stringify(busy));
    Object.assign(c.sessions[0], { state: 'done', pendingMessages: [] });
  }
  assert.equal(c.sent.length, 1, 'and none of them was typed in');
  assert.equal((await takeOver()).status, 200);
  await c.leave('aaaa0001', { text: 'to the second' });
  assert.deepEqual(texts(await c.call(c.first, INBOX)), ['to the first']);
  assert.deepEqual(texts(await c.call(c.second, INBOX)), ['to the second']);
  await c.call(c.second, '/api/sessions/aaaa0001/send', { text: 'three' });
  assert.equal(c.sent.at(-1)[1], 'three', 'a message without --inbox is typed as it is');
});

test('a revoked sign-in\'s messages are deleted and its address is gone; an expired one\'s is no address', async (t) => {
  const c = await consoleFor(t);
  await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true });
  await c.leave('aaaa0001', { text: 'secret plan' });
  c.cli.revoke('mia', c.first.id);
  assert.deepEqual([c.sessions[0].inbox.to, c.sessions[0].inbox.messages], [null, []]);
  assert.equal((await c.call(c.first, INBOX)).status, 401);
  assert.equal((await c.leave('aaaa0001', { text: 'more' })).status, 404);
  c.pass(TAKES_UP_MS);
  await c.call(c.second, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true });
  await c.leave('aaaa0001', { text: 'numbered on' });
  assert.equal((await c.call(c.second, INBOX)).body.messages[0].n, 2, 'a number is never used twice: an old --after would drop it unread');
  c.pass(91 * 86_400_000);
  assert.equal((await c.leave('aaaa0001', { text: 'more' })).status, 404);
});

test('a sign-in that ends with its request under way hands no answer to the next one', async (t) => {
  for (const ends of ['revoked', 'expired']) {
    const c = await consoleFor(t);
    const asker = c.first;
    // The next one's sign-in is newer, so that it lives on when the asker's expires.
    await c.call(asker, '/api/sessions/aaaa0001/send', { text: 'one', inbox: true });
    c.pass(TAKES_UP_MS);
    const next = ends === 'revoked' ? c.second : (c.pass(89 * 86_400_000), c.signIn('mia'));
    if (ends === 'revoked') c.cli.revoke('mia', asker.id); else c.pass(2 * 86_400_000);
    const claim = () => c.call(next, '/api/sessions/aaaa0001/send', { text: 'two', inbox: true });
    for (const busy of [{ pendingMessages: [{ text: 'one' }] }, { state: 'working' }, { state: 'needs-you' }, { leftInBox: 'one' }]) {
      Object.assign(c.sessions[0], busy);
      assert.equal((await claim()).status, 409, `${ends}: ${JSON.stringify(busy)}`);
      assert.equal((await c.leave('aaaa0001', { text: 'for the one that left' })).status, 404, 'its answer goes to nobody');
      Object.assign(c.sessions[0], { state: 'done', pendingMessages: [], leftInBox: null });
    }
    assert.equal((await claim()).status, 200, 'free once nothing is under way');
    await c.leave('aaaa0001', { text: 'for the next' });
    assert.deepEqual(texts(await c.call(next, INBOX)), ['for the next']);
  }
});

test('a session that has seen production data, or is being locked down, neither leaves a message nor is read', async (t) => {
  const c = await consoleFor(t);
  await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true });
  await c.leave('aaaa0001', { text: 'before' });
  c.locking.add('aaaa0001');
  assert.equal((await c.leave('aaaa0001', { text: 'rows' })).status, 403);
  assert.equal((await c.call(c.first, INBOX)).status, 409);
  c.locking.clear();
  c.sessions[0].taintedAt = '2026-12-01T10:00:00Z';
  assert.equal((await c.leave('aaaa0001', { text: 'rows' })).status, 403);
  assert.equal((await c.call(c.first, INBOX)).status, 409);
  assert.equal((await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true })).status, 409);
  assert.equal(c.sent.length, 1);
});

test('a session started with an inbox is told how to answer; a page and a shared session get none', async (t) => {
  const c = await consoleFor(t);
  const started = await c.call(c.first, '/api/my/sessions', { prompt: 'Fix the export', inbox: true });
  assert.equal(started.status, 201);
  assert.equal('inbox' in started.body, false);
  assert.equal(c.fleet.find('dddd0004').prompt, `Fix the export${STARTED_NOTE}`);
  await c.leave('dddd0004', { text: 'Done' });
  assert.deepEqual(texts(await c.call(c.first, '/api/sessions/dddd0004/inbox')), ['Done']);
  assert.deepEqual(texts(await c.call(c.second, '/api/sessions/dddd0004/inbox')), []);
  assert.equal((await c.call(c.first, '/api/my/sessions', { prompt: ' ', inbox: true })).status, 400);
  assert.equal((await c.call(c.first, '/api/sessions/cccc0003/send', { text: 'hi', inbox: true })).status, 404);
});

test('an unread inbox is bounded, and a message has its bounds too', async (t) => {
  const c = await consoleFor(t);
  await c.call(c.first, '/api/sessions/aaaa0001/send', { text: 'hi', inbox: true });
  assert.equal((await c.leave('aaaa0001', { text: ' ' })).status, 400);
  assert.equal((await c.leave('aaaa0001', { text: 'x'.repeat(7501) })).status, 400);
  for (let i = 0; i < MAX_INBOX; i++) assert.equal((await c.leave('aaaa0001', { text: `m${i}` })).status, 200);
  assert.equal((await c.leave('aaaa0001', { text: 'one more' })).status, 429);
  await c.call(c.first, `${INBOX}/confirm`, { upTo: 5 });
  assert.equal((await c.leave('aaaa0001', { text: 'one more' })).status, 200);
  assert.equal((await c.call(c.first, `${INBOX}?after=x`)).status, 400);
  assert.equal((await c.call(c.first, `${INBOX}/confirm`, { upTo: 0 })).status, 400);
});
