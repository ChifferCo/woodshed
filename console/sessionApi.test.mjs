import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createAsks } from './asks.mjs';
import { MAX_QA_POSTER_BYTES } from './qaRecordings.mjs';
import { MAX_QA_VIDEOS, MAX_QA_VIDEO_BYTES } from './qaSessions.mjs';
import { createSessionApi, sessionForAuthorization } from './sessionApi.mjs';
import { createUserSettings } from './userSettings.mjs';
import agents from '../shared/agents.cjs';
import { readRepoSettings, writeEnvFiles } from '../shared/project.mjs';
import { MAX_CONVERSATION_BYTES } from '../shared/savedConversation.mjs';

const SESSIONS = [
  { id: 'aaaaaaaa', status: 'running', token: 'live-token' },
  { id: 'bbbbbbbb', status: 'stopped', token: 'old-token' },
  { id: 'cccccccc', status: 'starting', token: 'new-token' },
];

test('sessionForAuthorization accepts only an active session\'s own token', () => {
  assert.equal(sessionForAuthorization('Bearer live-token', SESSIONS)?.id, 'aaaaaaaa');
  assert.equal(sessionForAuthorization('Bearer new-token', SESSIONS)?.id, 'cccccccc');
  assert.equal(sessionForAuthorization('Bearer old-token', SESSIONS), null, 'a stopped session gets nothing');
  assert.equal(sessionForAuthorization('Bearer live-tokenX', SESSIONS), null);
  assert.equal(sessionForAuthorization('live-token', SESSIONS), null);
  assert.equal(sessionForAuthorization(undefined, SESSIONS), null);
  assert.equal(sessionForAuthorization('Bearer x', [{ id: 'dddddddd', status: 'running' }]), null, 'a session without a token never matches');
});

function request(port, { method = 'POST', path = '/github-token', authorization, body, headers: extra = {} }) {
  return new Promise((resolve, reject) => {
    const headers = { ...(authorization ? { authorization } : {}), ...extra };
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the session API hands an active session a token, and nothing to anyone else', async (t) => {
  let minted = 0;
  const tokens = { token: async () => { minted++; return { token: 'ghs_abc', expiresAt: Date.parse('2026-10-22T11:00:00Z') }; } };
  const handle = createSessionApi({ fleet: { sessions: () => SESSIONS }, tokens });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.deepEqual(await request(port, { authorization: 'Bearer live-token' }), {
    status: 200, body: { token: 'ghs_abc', expiresAt: '2026-10-22T11:00:00.000Z' },
  });
  assert.equal((await request(port, { authorization: 'Bearer old-token' })).status, 401);
  assert.equal((await request(port, {})).status, 401);
  assert.equal((await request(port, { method: 'GET', authorization: 'Bearer live-token' })).status, 404);
  assert.equal((await request(port, { path: '/api/sessions', authorization: 'Bearer live-token' })).status, 404);
  assert.equal(minted, 1, 'only the authorised request minted');
});

test('a private session gets its own owner\'s settings and Claude token, and a shared one nothing', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'shared-token', owner: null },
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'starting', token: 'mia-token', owner: 'mia-dev' },
  ];
  const asked = [];
  const userSettings = {
    claudeToken: async (login) => { asked.push(login); return login === 'octocat' ? 'sk-ant-joel' : null; },
    ownFiles: async (login) => ({ 'tmux-conf': `set -g mouse on # ${login}` }),
    gitIdentity: (login) => (login === 'octocat' ? { name: 'Mona Octocat', email: '1+octocat@users.noreply.github.com' } : null),
  };
  // The owner's whole files are the session's own repo's (repoSettings.filesForSession), chosen by the session.
  const repoSettings = { filesForSession: async (session) => ({ 'app/.env.production': `NOTION_TOKEN=x # ${session.owner} ${session.id}` }) };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings, repoSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const settings = (authorization) => request(port, { path: '/settings', authorization });

  assert.deepEqual(await settings('Bearer joel-token'), {
    status: 200,
    body: {
      files: { 'tmux-conf': 'set -g mouse on # octocat' },
      ownFiles: { 'app/.env.production': 'NOTION_TOKEN=x # octocat bbbbbbbb' },
      git: { name: 'Mona Octocat', email: '1+octocat@users.noreply.github.com' }, database: null, claudeToken: 'sk-ant-joel',
      terminal: 'tmux',
    },
  });
  assert.equal((await settings('Bearer shared-token')).status, 404, 'a shared session has no owner to ask for');
  assert.equal((await settings('Bearer mia-token')).status, 409, 'an owner with no token saved');
  assert.equal((await settings('Bearer nobody')).status, 401);
  assert.deepEqual(asked, ['octocat', 'mia-dev'], 'each session asked for its own owner, and only its own');
});

test('a private session gets the terminal its own owner picked on My settings, and tmux when they picked none', async (t) => {
  const sessions = [
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
  ];
  const userSettings = {
    claudeToken: async () => 'sk-ant-x', ownFiles: async () => ({}), gitIdentity: () => null,
    terminal: (login) => (login === 'octocat' ? 'herdr' : 'tmux'),
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal((await request(port, { path: '/settings', authorization: 'Bearer joel-token' })).body.terminal, 'herdr');
  assert.equal((await request(port, { path: '/settings', authorization: 'Bearer mia-token' })).body.terminal, 'tmux');
});

test('a private session gets its owner\'s own databases, and none until they are ready', async (t) => {
  const sessions = [
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
  ];
  const userSettings = { claudeToken: async () => 'sk-ant-x', ownFiles: async () => ({}), gitIdentity: () => null };
  const databases = {
    available: true,
    credentials: async (login) => (login === 'octocat' ? { user: 'woodshed_octocat', password: 'ab12', name: 'woodshed_octocat' } : null),
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings, databases });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const joel = await request(port, { path: '/settings', authorization: 'Bearer joel-token' });
  assert.deepEqual(joel.body.database, { user: 'woodshed_octocat', password: 'ab12', name: 'woodshed_octocat' });
  const mia = await request(port, { path: '/settings', authorization: 'Bearer mia-token' });
  assert.equal(mia.status, 409, 'the private task definition holds no database password, so a session without its own must not start');
  assert.match(mia.body.error, /mia-dev's own databases are not ready/);
});

test('a shared session gets its own databases and nothing else, waiting while they are copied', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'starting', token: 'ready-token', owner: null },
    { id: 'bbbbbbbb', status: 'starting', token: 'copying-token', owner: null },
    { id: 'cccccccc', status: 'starting', token: 'failed-token', owner: null },
  ];
  const records = {
    aaaaaaaa: { status: 'ready', database: { user: 'woodshed__aaaaaaaa', password: 'cd34', name: 'woodshed__aaaaaaaa' }, error: null },
    bbbbbbbb: { status: 'working', database: null, error: null },
    cccccccc: { status: 'failed', database: null, error: 'the task exited with 1' },
  };
  const databases = { available: true, sessionDatabase: async (id) => records[id] };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const settings = (token) => request(port, { path: '/settings', authorization: `Bearer ${token}` });

  assert.deepEqual(await settings('ready-token'), { status: 200, body: { database: records.aaaaaaaa.database } }, 'no Claude token, files or git identity');
  assert.equal((await settings('copying-token')).status, 503, 'the entrypoint asks again');
  const failed = await settings('failed-token');
  assert.equal(failed.status, 409);
  assert.match(failed.body.error, /could not be made: the task exited with 1/);

  const without = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases: { available: false } });
  const plain = http.createServer((req, res) => { without(req, res); });
  await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
  t.after(() => plain.close());
  assert.equal((await request(plain.address().port, { path: '/settings', authorization: 'Bearer ready-token' })).status, 404,
    'where the console makes no databases, the environment names one');
});

test('a shared session gets its starter\'s plan from a console that makes no databases, and a 404 on the team key', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'starting', token: 'allen-plan', owner: null, startedBy: 'allen', plan: 'allen' },
    { id: 'bbbbbbbb', status: 'starting', token: 'team-key', owner: null, startedBy: 'mia', plan: null },
    { id: 'cccccccc', status: 'starting', token: 'switched-off', owner: null, startedBy: 'ana', plan: 'ana' },
  ];
  const tokens = { allen: 'sk-ant-oat01-allen', ana: 'sk-ant-oat01-ana' };
  const userSettings = { claudeToken: async (login) => tokens[login] ?? null, usesOwnTokenForShared: (login) => login !== 'ana' };
  for (const databases of [{ available: false }, null]) {
    const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases, userSettings });
    const server = http.createServer((req, res) => { handle(req, res); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const settings = (token, headers = { 'x-woodshed-plan-only': '1' }) => request(server.address().port, { path: '/settings', authorization: `Bearer ${token}`, headers });
    assert.deepEqual(await settings('allen-plan'), { status: 200, body: { plan: 'allen' } }, 'the plan, no database');
    assert.equal((await settings('team-key')).status, 404, 'no plan: the 404 an older image reads as the environment\'s databases');
    assert.equal((await settings('switched-off')).status, 404, 'switched off since the launch: the team key');
    // An image from before the header stops on a 200 with no database (`the console sent no database user`).
    assert.equal((await settings('allen-plan', {})).status, 404, 'an entrypoint that does not say it reads a plan alone gets the 404 it knows');
  }
});

test('a private session whose owner connected GitHub gets their own token; anyone else the installation token', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'shared-token', owner: null },
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
    { id: 'dddddddd', status: 'running', token: 'sam-token', owner: 'sam-ops' },
  ];
  const tokens = { token: async () => ({ token: 'ghs_installation', expiresAt: Date.parse('2026-10-23T11:00:00Z') }) };
  const githubUser = {
    tokenFor: async (login) => {
      if (login === 'octocat') return { token: 'ghu_joel', expiresAt: Date.parse('2026-10-23T18:00:00Z') };
      if (login === 'sam-ops') throw Object.assign(new Error('GitHub no longer accepts @sam-ops\'s authorization'), { shown: true });
      return null;
    },
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens, githubUser });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const token = async (auth) => (await request(port, { authorization: `Bearer ${auth}` }));

  assert.deepEqual((await token('joel-token')).body, { token: 'ghu_joel', expiresAt: '2026-10-23T18:00:00.000Z' });
  assert.equal((await token('mia-token')).body.token, 'ghs_installation', 'not connected: the App, as before');
  assert.equal((await token('shared-token')).body.token, 'ghs_installation', 'a shared session never asks for anyone\'s own');
  assert.deepEqual(await token('sam-token'), { status: 409, body: { error: 'GitHub no longer accepts @sam-ops\'s authorization' } },
    'a revoked authorization stops the push rather than pushing as the App');
});

test('a private session saves its own Claude home and its owner\'s, a resume restores its own, and a shared one keeps its own', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'shared-token', owner: null },
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
    { id: 'dddddddd', status: 'running', token: 'joel-new', owner: 'octocat' },
    { id: 'eeeeeeee', status: 'running', token: 'joel-resumed', owner: 'octocat', resumeClaude: 'a-conversation' },
  ];
  const kept = new Map();
  const noted = [];
  const homes = {
    put: async (login, stream) => { const chunks = []; for await (const c of stream) chunks.push(c); kept.set(login, Buffer.concat(chunks)); return kept.get(login).length; },
    get: async (login) => (kept.has(login) ? { stream: (await import('node:stream')).Readable.from([kept.get(login)]), bytes: kept.get(login).length } : null),
    copy: async (from, to) => { kept.set(to, kept.get(from)); },
  };
  const removed = new Set(['mia-dev']);
  const userSettings = { noteHome: (login, bytes) => noted.push([login, bytes]), view: (login) => ({ setUp: !removed.has(login) }) };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings, homes });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const call = (path, token, body) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });

  assert.equal((await call('/home/restore', 'joel-token')).status, 404, 'a first session has nothing to restore');
  assert.equal((await call('/home', 'joel-token', 'joel-tarball')).status, 200);
  assert.deepEqual(noted, [['octocat', 12]]);
  assert.equal(kept.get('octocat/sessions/bbbbbbbb').toString(), 'joel-tarball', 'the session\'s own, for its Resume');
  assert.equal(kept.get('octocat').toString(), 'joel-tarball', 'and the owner\'s, for their next new session');
  const restored = await call('/home/restore', 'joel-new');
  assert.equal(restored.status, 200);
  assert.equal(await restored.text(), 'joel-tarball', 'a new session starts from the owner\'s latest');

  // Another of Joel's sessions stops after; a resume of the first reopens its own home, not the latest one.
  assert.equal((await call('/home?why=periodic', 'joel-new', 'mid-run-tarball')).status, 200);
  assert.equal(kept.get('octocat/sessions/dddddddd').toString(), 'mid-run-tarball', 'a periodic save keeps the session\'s own');
  assert.equal(kept.get('octocat').toString(), 'joel-tarball', 'and leaves the owner\'s to the saves at stop');
  assert.equal((await call('/home?why=stop', 'joel-new', 'newer-tarball')).status, 200);
  assert.equal(kept.get('octocat').toString(), 'newer-tarball');
  kept.set('octocat/sessions/eeeeeeee', Buffer.from('its-own-tarball'));
  assert.equal(await (await call('/home/restore', 'joel-resumed')).text(), 'its-own-tarball');
  kept.delete('octocat/sessions/eeeeeeee');
  assert.equal(await (await call('/home/restore', 'joel-resumed')).text(), 'newer-tarball', 'one saved before sessions kept their own');
  assert.equal((await call('/home/restore', 'mia-token')).status, 404, 'a teammate\'s session gets nothing of Joel\'s');
  assert.equal((await call('/home', 'mia-token', 'mia-tarball')).status, 409, 'nothing kept for someone who removed My Woodshed');
  assert.equal(kept.has('mia-dev'), false);
  assert.equal((await call('/home/restore', 'shared-token')).status, 404, 'a shared session\'s first run has nothing to restore');
  assert.equal((await call('/home', 'shared-token', 'shared-tarball')).status, 200);
  assert.equal(kept.get('_sessions/aaaaaaaa').toString(), 'shared-tarball', 'kept under the session, never under a login');
  assert.equal(await (await call('/home/restore', 'shared-token')).text(), 'shared-tarball');
  assert.deepEqual(noted, [['octocat', 12], ['octocat', 13]], 'nobody\'s My settings counts it');
  assert.equal((await call('/home', 'nobody', 'x')).status, 401);
});

test('a shared session is told it runs on its starter\'s plan only when it does, and never gets the token', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'starting', token: 'joel-plan', owner: null, startedBy: 'joel', plan: 'joel' },
    { id: 'bbbbbbbb', status: 'starting', token: 'team-key', owner: null, startedBy: 'mia', plan: null },
    { id: 'cccccccc', status: 'starting', token: 'mismatch', owner: null, startedBy: 'mia', plan: 'joel' },
    { id: 'dddddddd', status: 'starting', token: 'gone', owner: null, startedBy: 'sam', plan: 'sam' },
    { id: 'eeeeeeee', status: 'starting', token: 'switched-off', owner: null, startedBy: 'ana', plan: 'ana' },
  ];
  const ready = { status: 'ready', database: { user: 'u', password: 'p', name: 'woodshed__x' }, error: null };
  const databases = { available: true, sessionDatabase: async () => ready };
  const tokens = { joel: 'sk-ant-oat01-joel', mia: 'sk-ant-oat01-mia', ana: 'sk-ant-oat01-ana' };
  const userSettings = { claudeToken: async (login) => tokens[login] ?? null, usesOwnTokenForShared: (login) => login !== 'ana' };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const settings = (token) => request(port, { path: '/settings', authorization: `Bearer ${token}` });

  assert.deepEqual((await settings('joel-plan')).body, { database: ready.database, plan: 'joel' });
  assert.deepEqual((await settings('team-key')).body, { database: ready.database }, 'the team key: no token');
  assert.deepEqual((await settings('mismatch')).body, { database: ready.database }, 'a plan that is not the starter\'s gets nothing');
  assert.deepEqual((await settings('gone')).body, { database: ready.database }, 'a token removed since the launch: the team key');
  assert.deepEqual((await settings('switched-off')).body, { database: ready.database }, 'switched off since the launch: the team key');
});

test('a session reports its start steps; anything else is refused', async (t) => {
  const reported = [];
  const fleet = { sessions: () => SESSIONS, startStep: (session, step) => reported.push([session.id, step]) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const call = (token, body) => fetch(`http://127.0.0.1:${port}/progress`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });

  assert.equal((await call('new-token', '{"step":"branch"}')).status, 204);
  assert.equal((await call('new-token', '{"step":"rm -rf"}')).status, 400);
  assert.equal((await call('new-token', 'not json')).status, 400);
  assert.equal((await call('new-token', JSON.stringify({ step: 'x'.repeat(400) }))).status, 413);
  assert.equal((await call('old-token', '{"step":"branch"}')).status, 401);
  assert.deepEqual(reported, [['cccccccc', 'branch']]);
});

test('a session says its agent changed state with its own token alone, and the console reads it', async (t) => {
  const told = [];
  const fleet = { sessions: () => SESSIONS, stateChanged: (session) => told.push(session.id) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const call = (token, method = 'POST') => fetch(`http://127.0.0.1:${port}/state-changed`, { method, headers: { authorization: `Bearer ${token}` } });

  assert.equal((await call('new-token')).status, 204);
  assert.equal((await call('old-token')).status, 401, 'a stopped session\'s token');
  assert.equal((await call('nobody')).status, 401);
  assert.equal((await call('new-token', 'GET')).status, 404);
  assert.deepEqual(told, ['cccccccc']);
});

test('an ask session gets a read-only token, and posts its answer through /answer; no other session can', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'ask-token', kind: 'ask', slack: { channel: 'C1', threadTs: '1.1' } },
    { id: 'bbbbbbbb', status: 'running', token: 'issue-token', kind: 'issue' },
  ];
  const minted = [];
  const tokens = { token: async () => { minted.push('write'); return { token: 'ghs_write', expiresAt: 0 }; } };
  const askTokens = { token: async () => { minted.push('read'); return { token: 'ghs_read', expiresAt: 0 }; } };
  const answers = [];
  const asks = { async answer(session, text) { answers.push({ id: session.id, text }); return true; } };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens, askTokens, asks });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.equal((await request(port, { authorization: 'Bearer ask-token' })).body.token, 'ghs_read');
  assert.equal((await request(port, { authorization: 'Bearer issue-token' })).body.token, 'ghs_write');
  assert.deepEqual(minted, ['read', 'write']);

  const answer = (authorization, body) => request(port, { path: '/answer', authorization, body });
  assert.deepEqual(await answer('Bearer ask-token', JSON.stringify({ text: 'It retries.' })), { status: 200, body: { posted: true } });
  assert.equal((await answer('Bearer issue-token', JSON.stringify({ text: 'x' }))).status, 404);
  assert.equal((await answer('Bearer ask-token', 'not json')).status, 400);
  assert.equal((await answer('Bearer ask-token', JSON.stringify({ text: 7 }))).status, 400);
  assert.deepEqual(answers, [{ id: 'aaaaaaaa', text: 'It retries.' }]);

  // A character split across two chunks of the body arrives whole.
  const bytes = Buffer.from(JSON.stringify({ text: 'Não é.' }));
  const cut = bytes.indexOf(0xc3) + 1;
  const split = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/answer', headers: { authorization: 'Bearer ask-token' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(bytes.subarray(0, cut));
    setTimeout(() => req.end(bytes.subarray(cut)), 50);
  });
  assert.equal(split, 200);
  assert.equal(answers.at(-1).text, 'Não é.');
});

test('a QA session gets a read-only token, and sends its report once through /qa-report; no other session can', async (t) => {
  const qa = { id: 'aaaaaaaa', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } };
  const sessions = [qa, { id: 'bbbbbbbb', status: 'running', token: 'pr-token', kind: 'pr', number: 7 }];
  const tokens = { token: async () => ({ token: 'ghs_write', expiresAt: 0 }) };
  const askTokens = { token: async () => ({ token: 'ghs_read', expiresAt: 0 }) };
  const finished = [];
  const fleet = {
    sessions: () => sessions,
    async qaFinished(session, result) { finished.push({ id: session.id, ...result }); session.qa.conclusion = result.verdict.conclusion; },
  };
  const handle = createSessionApi({ fleet, tokens, askTokens });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.equal((await request(port, { authorization: 'Bearer qa-token' })).body.token, 'ghs_read');
  assert.equal((await request(port, { authorization: 'Bearer pr-token' })).body.token, 'ghs_write');

  const report = (authorization, body) => request(port, { path: '/qa-report', authorization, body: JSON.stringify(body) });
  const verdict = { conclusion: 'failure', title: 'Fail: 1 of 2 test cases failed', status: '❌ **Fail**', total: 2 };
  const sha = 'b'.repeat(40);
  assert.equal((await report('Bearer pr-token', { verdict, report: 'r', sha })).status, 404);
  assert.equal((await report('Bearer qa-token', { verdict: { ...verdict, conclusion: 'skipped' }, report: 'r', sha })).status, 400);
  assert.equal((await report('Bearer qa-token', { verdict, report: 'r', sha: 'HEAD' })).status, 400);
  assert.equal((await report('Bearer qa-token', { verdict, report: '## TC-1: a ❌', sha, costUsd: 2.25 })).status, 204);
  assert.equal((await report('Bearer qa-token', { verdict, report: 'again', sha })).status, 409);
  assert.deepEqual(finished, [{ id: 'aaaaaaaa', verdict, report: '## TC-1: a ❌', sha, costUsd: 2.25 }]);
});

test('a QA session sends its run log through /qa-log, as often as it likes and even after its report; nothing else, and no other session, can', async (t) => {
  const qa = { id: 'aaaaaaaa', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main', conclusion: 'neutral' } };
  const sessions = [qa, { id: 'bbbbbbbb', status: 'running', token: 'pr-token', kind: 'pr', number: 7 }];
  const kept = [];
  const fleet = { sessions: () => sessions, qaLog: (session, text) => kept.push({ id: session.id, text }) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({ token: 'ghs', expiresAt: 0 }) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const send = (authorization, body, headers = {}) => request(port, { path: '/qa-log', authorization, body, headers });

  assert.equal((await send('Bearer pr-token', 'x')).status, 404, 'only a QA session has a run log');
  assert.equal((await send('Bearer qa-token', '## plan\nEnded: finished\n')).status, 200);
  assert.equal((await send('Bearer qa-token', '## plan\nEnded: finished\n## test\nEnded: ran out of turns\n')).status, 200);
  // Last: a body that says it is too big is refused before it is read, and leaves its connection waiting for the rest.
  assert.equal((await send('Bearer qa-token', 'x', { 'content-length': String(1024 * 1024) })).status, 413);
  assert.deepEqual(kept.map((k) => k.id), ['aaaaaaaa', 'aaaaaaaa']);
  assert.match(kept[1].text, /ran out of turns/);
});

test('a review session sends its run log through /review-log, as a QA run does, and no other session can', async (t) => {
  const review = { id: 'aaaaaaaa', status: 'running', token: 'rv-token', kind: 'pr', number: 7, review: { base: 'main' } };
  const sessions = [review, { id: 'bbbbbbbb', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } }];
  const kept = [];
  const fleet = { sessions: () => sessions, reviewLog: (session, text) => kept.push({ id: session.id, text }) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({ token: 'ghs', expiresAt: 0 }) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const send = (authorization, body) => request(port, { path: '/review-log', authorization, body });

  assert.equal((await send('Bearer qa-token', 'x')).status, 404, 'a QA session has none to send here');
  assert.equal((await send('Bearer rv-token', 'what the agents said')).status, 200);
  assert.deepEqual(kept.map((k) => [k.id, k.text]), [['aaaaaaaa', 'what the agents said']]);
});

test('a QA session sends its WebM videos through /qa-video before its report; nothing else, and no other session, can', async (t) => {
  const qa = { id: 'aaaaaaaa', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } };
  const sessions = [qa, { id: 'bbbbbbbb', status: 'running', token: 'pr-token', kind: 'pr', number: 7 }];
  const saved = [];
  let refuse = false;
  const fleet = {
    sessions: () => sessions,
    async qaVideo(session, video) {
      if (refuse) throw new Error('HTTP 403: Resource not accessible by integration');
      saved.push(video);
      session.qa.videos = [...(session.qa.videos ?? []), { url: `u${saved.length}`, bytes: video.length }];
      return { url: `u${saved.length}` };
    },
  };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({ token: 'ghs', expiresAt: 0 }) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(1000, 7)]);
  const send = (authorization, body, headers = {}) => request(port, { path: '/qa-video', authorization, body, headers });

  assert.equal((await send('Bearer pr-token', webm)).status, 404, 'only a QA session has videos');
  assert.equal((await send('Bearer qa-token', Buffer.from('<html>not a video</html>'))).status, 400);
  // Said up front, refused before a byte is read: the client never has to send it all.
  const tooBig = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/qa-video',
      headers: { authorization: 'Bearer qa-token', 'content-length': String(MAX_QA_VIDEO_BYTES + 1) } }, (res) => {
      resolve(res.statusCode);
      req.destroy();
    });
    req.on('error', reject);
    req.write(webm);
  });
  assert.equal(tooBig, 413);
  assert.deepEqual(await send('Bearer qa-token', webm), { status: 200, body: { url: 'u1' } });
  assert.ok(saved[0].equals(webm), 'the bytes as sent');
  refuse = true;
  assert.equal((await send('Bearer qa-token', webm)).status, 502, 'GitHub refusing it is the console\'s failure');
  refuse = false;
  qa.qa.videos = Array.from({ length: MAX_QA_VIDEOS }, () => ({ url: 'u', bytes: 1 }));
  assert.equal((await send('Bearer qa-token', webm)).status, 409, 'at most MAX_QA_VIDEOS');
  qa.qa.videos = [];
  qa.qa.conclusion = 'success';
  assert.equal((await send('Bearer qa-token', webm)).status, 409, 'not once the report is in');
});

test('a QA session sends one PNG still through /qa-poster; nothing else, and not twice', async (t) => {
  const qa = { id: 'aaaaaaaa', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } };
  const posters = [];
  const fleet = {
    sessions: () => [qa, { id: 'bbbbbbbb', status: 'running', token: 'pr-token', kind: 'pr', number: 7 }],
    qaVideo: async () => ({ n: 1 }),
    async qaPoster(session, png) { posters.push(png); session.qa.poster = '/qa-poster/aaaaaaaa/x.png'; return { saved: true }; },
  };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({ token: 'ghs', expiresAt: 0 }) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
  const send = (authorization, body) => request(port, { path: '/qa-poster', authorization, body });

  assert.equal((await send('Bearer pr-token', png)).status, 404, 'only a QA session');
  assert.equal((await send('Bearer qa-token', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5]))).status, 400, 'a still is a PNG');
  assert.equal((await send('Bearer qa-token', Buffer.alloc(MAX_QA_POSTER_BYTES + 1, 0x89))).status, 413);
  assert.deepEqual(await send('Bearer qa-token', png), { status: 200, body: { saved: true } });
  assert.ok(posters[0].equals(png));
  assert.equal((await send('Bearer qa-token', png)).status, 409, 'one still for a run');
  assert.equal(posters.length, 1);
});

// A slow upload, its head and first bytes sent, held open until `finish` sends the rest.
function startUpload(port, token, body) {
  let finish;
  const done = new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/qa-video',
      headers: { authorization: `Bearer ${token}`, 'content-length': String(body.length) } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.write(body.subarray(0, 10));
    finish = () => req.end(body.subarray(10));
  });
  return { done, finish: () => finish() };
}

test('a QA session sends one video at a time, and one that lands after its report is refused', async (t) => {
  const qa = { id: 'aaaaaaaa', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } };
  const saved = [];
  const fleet = {
    sessions: () => [qa],
    async qaVideo(session, video) {
      saved.push(video);
      session.qa.videos = [...(session.qa.videos ?? []), { url: `u${saved.length}`, bytes: video.length }];
      return { url: `u${saved.length}` };
    },
  };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({ token: 'ghs', expiresAt: 0 }) } });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(1000, 7)]);
  const send = (body) => request(port, { path: '/qa-video', authorization: 'Bearer qa-token', body });

  // While one is on its way, the next is refused before its body is read: sent at once, they could pass MAX_QA_VIDEOS
  // together and fill the console's memory.
  const first = startUpload(port, 'qa-token', webm);
  await new Promise((r) => setTimeout(r, 50));
  const second = await send(webm);
  assert.equal(second.status, 409);
  assert.match(second.body.error, /one at a time/);
  first.finish();
  assert.deepEqual(await first.done, { status: 200, body: { url: 'u1' } });
  assert.equal((await send(webm)).status, 200, 'the next one goes once the first is in');

  // The report comes in while a video is on its way: its comment is written, so the video is not kept.
  const late = startUpload(port, 'qa-token', webm);
  await new Promise((r) => setTimeout(r, 50));
  qa.qa.conclusion = 'success';
  late.finish();
  assert.equal((await late.done).status, 409);
  assert.equal(saved.length, 2, 'never committed');
});

test('a review session gets a read-only token, and sends its verdict once through /review-report', async (t) => {
  const review = { id: 'rrrrrrrr', status: 'running', token: 'review-token', kind: 'pr', number: 7, review: { base: 'main' } };
  const sessions = [review, { id: 'bbbbbbbb', status: 'running', token: 'pr-token', kind: 'pr', number: 7 }];
  const tokens = { token: async () => ({ token: 'ghs_write', expiresAt: 0 }) };
  const askTokens = { token: async () => ({ token: 'ghs_read', expiresAt: 0 }) };
  const finished = [];
  const fleet = {
    sessions: () => sessions,
    async reviewFinished(session, result) { finished.push({ id: session.id, ...result }); session.review.reported = true; },
  };
  const handle = createSessionApi({ fleet, tokens, askTokens });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.equal((await request(port, { authorization: 'Bearer review-token' })).body.token, 'ghs_read', 'the review session cannot push or approve as the App');
  assert.equal((await request(port, { authorization: 'Bearer pr-token' })).body.token, 'ghs_write');

  const sha = 'b'.repeat(40);
  const send = (authorization, over) => request(port, {
    path: '/review-report', authorization,
    body: JSON.stringify({ conclusion: 'APPROVE', summary: 'ok', comment: '> ok', mergeRisk: { tier: 'Low', reason: 'r', summary: 'LOW' }, sha, costUsd: 0.3, ...over }),
  });
  assert.equal((await send('Bearer pr-token', {})).status, 404, 'only a review session has a verdict to send');
  assert.equal((await send('Bearer review-token', { conclusion: 'LGTM' })).status, 400);
  assert.equal((await send('Bearer review-token', {})).status, 204);
  assert.equal((await send('Bearer review-token', {})).status, 409, 'only once');
  assert.deepEqual(finished.map((f) => [f.id, f.conclusion, f.mergeRisk.tier]), [['rrrrrrrr', 'APPROVE', 'Low']]);
});

test('a private session syncs its owner\'s shared Claude settings; a shared one, or one whose owner removed My Woodshed, cannot', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'shared-token', owner: null },
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
  ];
  const synced = [];
  const claudeSettings = { sync: async (args) => { synced.push(args); return { version: 1 }; } };
  const userSettings = { view: (login) => ({ setUp: login !== 'mia-dev' }) };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings, claudeSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const call = (token, body) => fetch(`http://127.0.0.1:${port}/claude-settings`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });
  const change = JSON.stringify({ version: 0, changed: { '.claude/CLAUDE.md': 'eA==' }, removed: [] });

  const ok = await call('joel-token', change);
  assert.deepEqual([ok.status, await ok.json()], [200, { version: 1 }]);
  assert.deepEqual(synced, [{ login: 'octocat', sessionId: 'bbbbbbbb', version: 0, changed: { '.claude/CLAUDE.md': 'eA==' }, removed: [] }],
    'the owner is the session\'s, whatever the body says');
  assert.equal((await call('shared-token', change)).status, 404, 'a shared session has no owner to share with');
  assert.equal((await call('mia-token', change)).status, 409);
  assert.equal((await call('joel-token', '{"version":"1"}')).status, 400);
  assert.equal((await call('joel-token', '{"version":0,"changed":{"x":1}}')).status, 400, 'every item is a string');
  assert.equal((await call('nobody', change)).status, 401);
  assert.equal(synced.length, 1);
});

test('a session gets the files attached to it as a tar, and 204 when it has none', async (t) => {
  const sent = [];
  const attachments = {
    has: async (id) => id === 'aaaaaaaa',
    send: async (id, res) => { sent.push(id); res.writeHead(200, { 'content-type': 'application/x-tar' }); res.end('tar'); },
  };
  const sessions = [...SESSIONS, { id: 'dddddddd', status: 'running', token: 'other-token' }];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: null, attachments });
  const server = http.createServer((req, res) => { handle(req, res); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  t.after(() => server.close());
  const status = (authorization) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/attachments', headers: authorization ? { authorization } : {} }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await status('Bearer live-token'), 200);
  assert.equal(await status('Bearer other-token'), 204);
  assert.equal(await status('Bearer old-token'), 401, 'a stopped session gets nothing');
  assert.deepEqual(sent, ['aaaaaaaa']);
});

test('a private Codex session needs no Claude token, gets its owner\'s Codex sign-in, and can keep a refreshed one', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'own-token', owner: 'joel', options: { agent: 'codex' } },
    { id: 'bbbbbbbb', status: 'running', token: 'team-token', owner: 'mia', options: { agent: 'codex' } },
    { id: 'cccccccc', status: 'running', token: 'claude-token', owner: 'joel', options: { agent: 'claude' } },
  ];
  const saved = [];
  const userSettings = {
    claudeToken: async () => null,
    codexAuth: async (login) => (login === 'joel' ? '{"tokens":{"refresh_token":"rt"}}' : null),
    setCodexAuth: async (login, text) => { saved.push([login, text]); },
    ownFiles: async () => ({}),
    gitIdentity: () => null,
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const own = await request(port, { path: '/settings', authorization: 'Bearer own-token' });
  assert.equal(own.body.codexAuth, '{"tokens":{"refresh_token":"rt"}}');
  const team = await request(port, { path: '/settings', authorization: 'Bearer team-token' });
  assert.equal(team.status, 200);
  assert.equal(team.body.codexAuth, null, 'with none saved the session goes through the console\'s proxy');
  assert.equal((await request(port, { path: '/settings', authorization: 'Bearer claude-token' })).status, 409, 'a Claude session still needs its token');

  const back = await request(port, { path: '/codex-auth', authorization: 'Bearer own-token', body: '{"tokens":{"refresh_token":"rt2"}}' });
  assert.equal(back.status, 200);
  assert.deepEqual(saved, [['joel', '{"tokens":{"refresh_token":"rt2"}}']]);
  const older = await request(port, { path: '/codex-auth', authorization: 'Bearer own-token', body: '{"last_refresh":"2026-01-01T00:00:00Z","tokens":{"refresh_token":"old"}}' });
  assert.equal(older.status, 200, 'no last_refresh on the saved copy: nothing to compare, so it is kept');
  userSettings.codexAuth = async (login) => login !== 'joel' ? null : '{"last_refresh":"2026-02-01T00:00:00Z","tokens":{"refresh_token":"new"}}';
  const stale = await request(port, { path: '/codex-auth', authorization: 'Bearer own-token', body: '{"last_refresh":"2026-01-01T00:00:00Z","tokens":{"refresh_token":"old"}}' });
  assert.equal(stale.status, 409, 'an older login never replaces a newer one');
  assert.equal(saved.length, 2);
  assert.equal((await request(port, { path: '/codex-auth', authorization: 'Bearer team-token', body: '{}' })).status, 409, 'no sign-in saved, nothing to replace');
  assert.equal((await request(port, { path: '/codex-auth', authorization: 'Bearer claude-token', body: '{}' })).status, 404, 'not a Codex session');
});

test('a private Antigravity session runs on its owner\'s own sign-in when they saved one, and on the team key without one', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...a) => { logs.push(a); });
  t.mock.method(console, 'warn', () => {});
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'own-token', owner: 'joel', options: { agent: 'antigravity' } },
    { id: 'bbbbbbbb', status: 'running', token: 'team-token', owner: 'mia', options: { agent: 'antigravity' } },
  ];
  const login = JSON.stringify({ token: { access_token: 'ya29.secret', refresh_token: '1//secret', expiry: '2026-12-01T00:00:00Z' } });
  const userSettings = {
    claudeToken: async () => { throw new Error('never asked for a Claude token'); },
    agentAuth: async (who, id) => (who === 'joel' && id === 'antigravity' ? login : null),
    ownFiles: async () => ({}),
    gitIdentity: () => null,
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const own = await request(port, { path: '/settings', authorization: 'Bearer own-token' });
  assert.equal(own.status, 200);
  assert.deepEqual([own.body.agentAuth, own.body.claudeToken, own.body.codexAuth], [login, null, undefined]);
  // No sign-in saved: not refused as Grok Build and OpenCode are, and no `agentAuth` in the answer: the session reads that as the team key.
  const team = await request(port, { path: '/settings', authorization: 'Bearer team-token' });
  assert.equal(team.status, 200);
  assert.equal('agentAuth' in team.body, false);
  assert.equal(team.body.claudeToken, null);
  // agy refreshes its own login and its refresh token stays the same: nothing is sent back, and nothing is kept.
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer own-token', body: login })).status, 404, 'a login that does not rotate is not written back');
  const said = logs.map((a) => a.join(' ')).join('\n');
  assert.match(said, /Antigravity CLI sign-in handed out/);
  assert.match(said, /Antigravity CLI runs on the team key, the owner saved no sign-in/);
  assert.ok(!said.includes('ya29') && !said.includes('1//secret'), 'never the sign-in');
});

test('a run is handed only the personal credentials its first answer handed out: none saved since, which the repo\'s code could ask for with the session token', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...a) => { logs.push(a); });
  t.mock.method(console, 'warn', (...a) => { logs.push(a); });
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'agy-token', owner: 'joel', options: { agent: 'antigravity' } },
    { id: 'bbbbbbbb', status: 'running', token: 'agy-own-token', owner: 'mia', options: { agent: 'antigravity' } },
    { id: 'cccccccc', status: 'running', token: 'codex-token', owner: 'joel', options: { agent: 'codex' } },
    { id: 'dddddddd', status: 'running', token: 'claude-token', owner: 'ana', options: { agent: 'claude' } },
    { id: 'eeeeeeee', status: 'running', token: 'late-db-token', owner: 'joel', options: { agent: 'antigravity' }, ownDatabases: true },
  ];
  const google = JSON.stringify({ token: { access_token: 'ya29.dummy-not-real', refresh_token: '1//dummy-not-real' } });
  const codexLogin = '{"tokens":{"refresh_token":"dummy-codex-not-real"}}';
  const saved = { google: new Set(['mia']), codex: new Set(), claude: new Set(['ana']) };
  let copying = true;
  const userSettings = {
    claudeToken: async (who) => (saved.claude.has(who) ? 'sk-ant-oat01-dummy-not-real' : null),
    codexAuth: async (who) => (saved.codex.has(who) ? codexLogin : null),
    agentAuth: async (who) => (saved.google.has(who) ? google : null),
    ownFiles: async () => ({}),
    gitIdentity: () => null,
  };
  const databases = { available: true, sessionDatabase: async () => (copying ? { status: 'working' } : { status: 'ready', database: { name: 'd' } }), credentials: async () => ({ name: 'd' }) };
  // As the fleet keeps it: the first answer of a run stands, on the session's own record.
  const fleet = { sessions: () => sessions, rememberCredentials: (session, given) => (session.credentialsGiven ??= given) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, userSettings, databases });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const ask = (token) => request(port, { path: '/settings', authorization: `Bearer ${token}` });
  const said = () => logs.map((a) => a.join(' ')).join('\n');
  // These sessions have no databases of their own to wait for, except the last.
  databases.available = false;

  // An Antigravity run on the team key: a login saved after is not handed to it.
  assert.equal('agentAuth' in (await ask('agy-token')).body, false);
  saved.google.add('joel');
  const later = await ask('agy-token');
  assert.equal(later.status, 200);
  assert.equal('agentAuth' in later.body, false, 'not handed to a run that started on the team key');
  assert.ok(!JSON.stringify(later).includes('1//dummy-not-real'));
  assert.match(said(), /a agent sign-in saved since is not handed out, this run started without it/);
  // A Codex run on the team key, then a Codex sign-in saved: the same.
  assert.equal((await ask('codex-token')).body.codexAuth, null, 'no Codex sign-in saved at the start: the run is on the team key');
  saved.codex.add('joel');
  const codex = await ask('codex-token');
  assert.equal(codex.body.codexAuth, null, 'a Codex sign-in saved after is not handed to a run on the team key');
  assert.ok(!JSON.stringify(codex).includes('dummy-codex-not-real'));
  // A run that started with a Claude token has it again if it asks again, and a run that holds none is not given one.
  assert.equal((await ask('claude-token')).body.claudeToken, 'sk-ant-oat01-dummy-not-real');
  assert.equal((await ask('claude-token')).body.claudeToken, 'sk-ant-oat01-dummy-not-real');
  // Mia's run started on her login: it gets it again if a retried start asks.
  assert.equal((await ask('agy-own-token')).body.agentAuth, google);
  assert.equal((await ask('agy-own-token')).body.agentAuth, google);
  // A new run of the same session is a new decision (fleet.resumePrivate clears it).
  sessions[0].credentialsGiven = null;
  assert.equal((await ask('agy-token')).body.agentAuth, google);

  // An answer that failed decides nothing: its databases are still being copied, the owner saves a login during the retry, and
  // the run that finally starts gets it, as it would have had it asked later.
  databases.available = true;
  saved.google.delete('joel');
  assert.equal((await ask('late-db-token')).status, 503);
  assert.equal(sessions[4].credentialsGiven, undefined, 'a 503 recorded nothing');
  saved.google.add('joel');
  copying = false;
  assert.equal((await ask('late-db-token')).body.agentAuth, google);
  assert.ok(!said().includes('1//dummy-not-real'), 'never the sign-in in a log');
});

test('a private Grok Build or OpenCode session runs on its owner\'s own sign-in alone, and can keep a refreshed login', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'grok-token', owner: 'joel', options: { agent: 'grok' } },
    { id: 'bbbbbbbb', status: 'running', token: 'none-token', owner: 'mia', options: { agent: 'opencode' } },
    { id: 'cccccccc', status: 'running', token: 'codex-token', owner: 'joel', options: { agent: 'codex' } },
    { id: 'dddddddd', status: 'running', token: 'oc-token', owner: 'joel', options: { agent: 'opencode' } },
  ];
  const own = {
    grok: JSON.stringify({ scope: { key: 'at', refresh_token: 'rt', expires_at: '2026-12-01T00:00:00Z' } }),
    opencode: JSON.stringify({ openai: { type: 'oauth', refresh: 'r', access: 'a', expires: 2_000 } }),
  };
  const saved = [];
  const userSettings = {
    claudeToken: async () => { throw new Error('never asked for a Claude token'); },
    agentAuth: async (login, id) => (login === 'joel' ? own[id] : null),
    setAgentAuth: async (login, id, text) => { saved.push([login, id, text]); },
    ownFiles: async () => ({}),
    gitIdentity: () => null,
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const grok = await request(port, { path: '/settings', authorization: 'Bearer grok-token' });
  assert.equal(grok.status, 200);
  assert.deepEqual([grok.body.agentAuth, grok.body.claudeToken, grok.body.codexAuth], [own.grok, null, undefined]);
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer none-token' }),
    { status: 409, body: { error: '@mia has no OpenCode sign-in saved on My settings' } });

  const given = (text) => ({ 'x-woodshed-given-sign-in': agents.signInDigest(text) });
  const newer = JSON.stringify({ scope: { key: 'at2', refresh_token: 'rt2', expires_at: '2026-12-02T00:00:00Z' } });
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer grok-token', body: newer })).status, 409, 'a session that does not say which sign-in it was given keeps nothing');
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer grok-token', body: newer, headers: given(` ${JSON.stringify(JSON.parse(own.grok), null, 2)}\n`) })).status, 200,
    'the one it was given, whatever its spacing');
  assert.deepEqual(saved, [['joel', 'grok', newer]]);
  // A key saved on My settings while the session ran: a key has no expiry, so only which sign-in it was tells them apart.
  const given0 = own.grok;
  own.grok = 'xai-replacement-key-0123456789';
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer grok-token', body: newer, headers: given(given0) })).status, 409, 'a sign-in saved since is never written over');
  assert.equal(own.grok, 'xai-replacement-key-0123456789');
  const older = JSON.stringify({ openai: { type: 'oauth', refresh: 'r0', access: 'a0', expires: 1_000 } });
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer oc-token', body: older, headers: given(own.opencode) })).status, 409, 'an older login never replaces a newer one');
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer codex-token', body: older })).status, 404, 'not an agent of its own sign-in');
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer none-token', body: older })).status, 409, 'no sign-in saved, nothing to replace');
  assert.equal((await request(port, { path: '/agent-auth', authorization: 'Bearer grok-token', body: 'x'.repeat(20_001) })).status, 413);
  assert.equal(saved.length, 1, 'only the refresh of the sign-in it was given');
});

test('a Codex agent beside claude sends a refreshed sign-in back, and a tainted session never does', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'beside', owner: 'joel', extraAgents: ['codex'] },
    { id: 'bbbbbbbb', status: 'running', token: 'none-started', owner: 'joel', extraAgents: ['claude'] },
    { id: 'cccccccc', status: 'running', token: 'tainted', owner: 'joel', extraAgents: ['codex'], taintedAt: '2026-11-23T10:00:00Z' },
    { id: 'dddddddd', status: 'running', token: 'locking', owner: 'joel', extraAgents: ['codex'] },
  ];
  const saved = [];
  const userSettings = {
    claudeToken: async () => 'sk-ant',
    codexAuth: async (login) => (login === 'joel' ? '{"tokens":{"refresh_token":"rt"}}' : null),
    setCodexAuth: async (login, text) => { saved.push([login, text]); },
    ownFiles: async () => ({}),
    gitIdentity: () => null,
  };
  const fleet = { sessions: () => sessions, isLocked: (s) => s.id === 'dddddddd' };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const back = (token) => request(port, { path: '/codex-auth', authorization: `Bearer ${token}`, body: '{"tokens":{"refresh_token":"rt2"}}' });

  assert.equal((await back('beside')).status, 200);
  assert.deepEqual(saved, [['joel', '{"tokens":{"refresh_token":"rt2"}}']]);
  assert.equal((await back('none-started')).status, 404);
  assert.equal((await back('tainted')).status, 404, 'a tainted session sends nothing back to the owner\'s saved sign-in');
  assert.equal((await back('locking')).status, 404, 'nor one whose lockdown is under way');
  assert.equal(saved.length, 1);
  assert.equal((await request(port, { path: '/codex-sign-in', authorization: 'Bearer beside' })).status, 404, 'a session never asks for the sign-in');
  assert.equal((await request(port, { path: '/settings', authorization: 'Bearer beside' })).body.codexAuth, undefined, 'nor gets it with its settings');
});

test('a session gets the token of the project it runs on', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'on-app', project: 'app', repo: 'acme/app' },
    { id: 'bbbbbbbb', status: 'running', token: 'on-tools', project: 'tools', repo: 'other/tools' },
    { id: 'cccccccc', status: 'running', token: 'asking-tools', project: 'tools', repo: 'other/tools', kind: 'ask' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const byProject = {
    app: { project: 'app', sessions: source('ghs_app'), asks: source('ghs_app_read') },
    tools: { project: 'tools', sessions: source('ghs_tools'), asks: source('ghs_tools_read') },
  };
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), askTokens: source('unused'), tokensFor: (session) => byProject[session.project],
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.equal((await request(port, { authorization: 'Bearer on-app' })).body.token, 'ghs_app');
  assert.equal((await request(port, { authorization: 'Bearer on-tools' })).body.token, 'ghs_tools');
  assert.equal((await request(port, { authorization: 'Bearer asking-tools' })).body.token, 'ghs_tools_read', 'an ask session gets its project\'s read-only one');
});

test('with no project file read, an owner\'s sessions push as them: their own token on the default project, scoped on another', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'mine-on-app', owner: 'mia', project: 'app', repo: 'acme/app' },
    { id: 'bbbbbbbb', status: 'running', token: 'mine-on-tools', owner: 'mia', project: 'tools', repo: 'other/tools' },
    { id: 'cccccccc', status: 'running', token: 'shared-on-tools', project: 'tools', repo: 'other/tools' },
    { id: 'dddddddd', status: 'running', token: 'anas-on-tools', owner: 'ana', project: 'tools', repo: 'other/tools' },
    { id: 'eeeeeeee', status: 'running', token: 'gone-on-tools', owner: 'gone', project: 'tools', repo: 'other/tools' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const permissions = { contents: 'write', pull_requests: 'write' };
  const byProject = {
    app: { project: 'app', default: true, repo: 'acme/app', permissions, sessions: source('ghs_app'), asks: source('ghs_app_read') },
    tools: { project: 'tools', default: false, repo: 'other/tools', permissions, sessions: source('ghs_tools'), asks: source('ghs_tools_read') },
  };
  const asked = [];
  const scopedAsks = [];
  const githubUser = {
    tokenFor: async (login) => { asked.push(login); return { token: `ghu_${login}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }; },
    scopedTokenFor: async (login, scope) => {
      scopedAsks.push([login, scope]);
      if (login === 'ana') return null;
      if (login === 'gone') throw Object.assign(new Error('GitHub no longer accepts @gone\'s authorization'), { shown: true });
      return { token: `ghu_${login}_scoped`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: (session) => byProject[session.project] });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  assert.equal((await request(port, { authorization: 'Bearer mine-on-app' })).body.token, 'ghu_mia', 'the default project: the owner\'s own, as before');
  assert.equal((await request(port, { authorization: 'Bearer mine-on-tools' })).body.token, 'ghu_mia_scoped', 'another project: the owner\'s, scoped to its repo');
  assert.deepEqual(scopedAsks[0], ['mia', { repo: 'other/tools', permissions }]);
  assert.deepEqual(asked, ['mia'], 'the full token is only read for the default project');
  assert.equal((await request(port, { authorization: 'Bearer shared-on-tools' })).body.token, 'ghs_tools', 'a shared session: the project\'s App token');
  assert.equal((await request(port, { authorization: 'Bearer anas-on-tools' })).body.token, 'ghs_tools', 'no scoped token: the project\'s App token, never the full one');
  const refused = await request(port, { authorization: 'Bearer gone-on-tools' });
  assert.equal(refused.status, 409, 'an owner GitHub no longer accepts is told so, as on the default project');
  assert.match(refused.body.error, /no longer accepts/);
});

test('the project file\'s githubAccess decides how far a private session\'s token reaches, on any project', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'on-app', owner: 'mia', project: 'app', repo: 'acme/app' },
    { id: 'bbbbbbbb', status: 'running', token: 'on-tools', owner: 'mia', project: 'tools', repo: 'other/tools' },
    { id: 'cccccccc', status: 'running', token: 'on-locked', owner: 'mia', project: 'locked', repo: 'other/locked' },
    { id: 'dddddddd', status: 'running', token: 'on-unread', owner: 'mia', project: 'unread', repo: 'other/unread' },
    { id: 'eeeeeeee', status: 'running', token: 'shared-on-locked', project: 'locked', repo: 'other/locked' },
    { id: 'ffffffff', status: 'running', token: 'ask-on-locked', project: 'locked', repo: 'other/locked', kind: 'ask' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const permissions = { contents: 'write' };
  const project = (name, isDefault, repo) => ({ project: name, default: isDefault, repo, permissions, sessions: source(`ghs_${name}`), asks: source(`ghs_${name}_read`) });
  const byProject = { app: project('app', true, 'acme/app'), tools: project('tools', false, 'other/tools'), locked: project('locked', false, 'other/locked'), unread: project('unread', false, 'other/unread') };
  // tools leaves githubAccess out (full); locked says repo; unread's file cannot be read.
  const files = { app: 'full', tools: 'full', locked: 'repo', unread: null };
  const githubUser = {
    tokenFor: async (login) => ({ token: `ghu_${login}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }),
    scopedTokenFor: async (login, scope) => ({ token: `ghu_${login}_scoped_${scope.repo}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }),
  };
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: (session) => byProject[session.project],
    githubAccess: async (name) => files[name],
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async (bearer) => (await request(port, { authorization: `Bearer ${bearer}` })).body.token;

  assert.equal(await tokenOf('on-app'), 'ghu_mia', 'the default project, full: the owner\'s own token');
  assert.equal(await tokenOf('on-tools'), 'ghu_mia', 'another project, githubAccess left out: full, the owner\'s own token');
  assert.equal(await tokenOf('on-locked'), 'ghu_mia_scoped_other/locked', 'githubAccess: repo scopes it to the project\'s repo');
  assert.equal(await tokenOf('on-unread'), 'ghu_mia_scoped_other/unread', 'a file that cannot be read errs toward repo off the default project');
  files.app = 'repo';
  assert.equal(await tokenOf('on-app'), 'ghu_mia_scoped_acme/app', 'repo applies on the default project too');
  assert.equal(await tokenOf('shared-on-locked'), 'ghs_locked', 'a shared session: the App\'s token, whatever the file says');
  assert.equal(await tokenOf('ask-on-locked'), 'ghs_locked_read', 'a question: the read-only App token');
});

test('a project file saying githubWorkflows: write gives its coding sessions\' tokens workflows, and no one else\'s', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'mia-on-ci', owner: 'mia', project: 'ci', repo: 'acme/ci' },
    { id: 'bbbbbbbb', status: 'running', token: 'shared-on-ci', project: 'ci', repo: 'acme/ci' },
    { id: 'cccccccc', status: 'running', token: 'ask-on-ci', project: 'ci', repo: 'acme/ci', kind: 'ask' },
    { id: 'dddddddd', status: 'running', token: 'mia-on-plain', owner: 'mia', project: 'plain', repo: 'acme/plain' },
    { id: 'eeeeeeee', status: 'running', token: 'shared-on-plain', project: 'plain', repo: 'acme/plain' },
    { id: 'ffffffff', status: 'running', token: 'shared-on-unread', project: 'unread', repo: 'acme/unread' },
    { id: 'abababab', status: 'running', token: 'ana-on-ci', owner: 'ana', project: 'ci', repo: 'acme/ci' },
    { id: 'cdcdcdcd', status: 'running', token: 'shared-on-ungranted', project: 'ungranted', repo: 'acme/ungranted' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const permissions = { contents: 'write' };
  const workflowPermissions = { contents: 'write', workflows: 'write' };
  const ownOf = (session) => ({
    project: session.project, default: false, repo: session.repo, permissions, workflowPermissions,
    sessions: source(`ghs_${session.project}`), asks: source(`ghs_${session.project}_read`),
    // An installation not granted workflows: GitHub refuses the wider token.
    workflowSessions: session.project === 'ungranted'
      ? { token: async () => { throw new Error('GitHub refused an installation token (sessions+workflows): HTTP 422 The permissions requested are not granted to this installation.'); } }
      : source(`ghs_${session.project}_workflows`),
  });
  const files = { ci: 'write', plain: 'none', unread: null, ungranted: 'write' };
  const scopedAsks = [];
  const githubUser = {
    tokenFor: async (login) => ({ token: `ghu_${login}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }),
    scopedTokenFor: async (login, scope) => {
      scopedAsks.push([login, scope.permissions]);
      return login === 'ana' ? null : { token: `ghu_${login}_scoped${scope.permissions.workflows ? '_workflows' : ''}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  const logged = [];
  const warned = [];
  t.mock.method(console, 'log', (message, fields) => { if (message.startsWith('sessionApi: github')) logged.push([message, fields]); });
  t.mock.method(console, 'warn', (message, fields) => { warned.push([message, fields]); });
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: ownOf,
    githubAccess: async () => 'repo', githubWorkflows: async (name) => files[name],
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async (bearer) => (await request(port, { authorization: `Bearer ${bearer}` })).body.token;

  assert.equal(await tokenOf('mia-on-ci'), 'ghu_mia_scoped_workflows', 'the owner\'s scoped token');
  assert.deepEqual(scopedAsks.at(-1), ['mia', workflowPermissions], 'GitHub is asked to scope it with workflows: write');
  assert.equal(await tokenOf('ana-on-ci'), 'ghs_ci_workflows', 'no scoped token: the App\'s, with workflows');
  assert.equal(await tokenOf('shared-on-ci'), 'ghs_ci_workflows', 'a shared coding session: the App\'s, with workflows');
  assert.equal(await tokenOf('ask-on-ci'), 'ghs_ci_read', 'a question stays read-only');
  assert.equal(await tokenOf('mia-on-plain'), 'ghu_mia_scoped');
  assert.deepEqual(scopedAsks.at(-1), ['mia', permissions], 'githubWorkflows: none leaves workflows out');
  assert.equal(await tokenOf('shared-on-plain'), 'ghs_plain');
  assert.equal(await tokenOf('shared-on-unread'), 'ghs_unread', 'a file that cannot be read gives no workflows');
  assert.equal(await tokenOf('shared-on-ungranted'), 'ghs_ungranted', 'an App not granted workflows: the token without, not none');
  assert.ok(warned.some(([m]) => m === 'sessionApi: no token with workflows, the session gets one without'));
  assert.ok(warned.some(([m, f]) => m === 'sessionApi: project file not read, no workflows for the session' && f.project === 'unread'));
  const decided = logged.filter(([m]) => m === 'sessionApi: github workflows for a session').map(([, f]) => [f.sessionId, f.workflows]);
  assert.deepEqual(decided, [['aaaaaaaa', 'write'], ['abababab', 'write'], ['bbbbbbbb', 'write'], ['dddddddd', 'none'], ['eeeeeeee', 'none'], ['ffffffff', 'none'], ['cdcdcdcd', 'write']]);
  const handedOut = logged.filter(([m]) => m === 'sessionApi: github token handed out').map(([, f]) => [f.sessionId, f.workflows]);
  assert.deepEqual(handedOut, [['abababab', 'write'], ['bbbbbbbb', 'write'], ['cccccccc', undefined], ['eeeeeeee', undefined], ['ffffffff', undefined], ['cdcdcdcd', 'refused']]);
});

test('a token with workflows reaches the opted-in repo alone, keeps its owner when GitHub refuses it, and a refusal is not asked again at once', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'mia-on-a', owner: 'mia', project: 'a', repo: 'acme/a' },
    { id: 'bbbbbbbb', status: 'running', token: 'ana-on-a', owner: 'ana', project: 'a', repo: 'acme/a' },
    { id: 'cccccccc', status: 'running', token: 'shared-on-ungranted', project: 'ungranted', repo: 'acme/ungranted' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  let appWorkflowAsks = 0;
  const ownOf = (session) => ({
    project: session.project, default: false, repo: session.repo, permissions: { contents: 'write' }, workflowPermissions: { contents: 'write', workflows: 'write' },
    sessions: source(`ghs_${session.project}`), asks: source('ghs_read'),
    workflowSessions: { token: async () => { appWorkflowAsks += 1; throw new Error('HTTP 422 not granted'); } },
  });
  const scopedAsks = [];
  const githubUser = {
    tokenFor: async () => { throw new Error('the full token is never asked for behind a host'); },
    scopedTokenFor: async (login, scope, outcome = {}) => {
      scopedAsks.push([login, scope]);
      // ana's authorization was not granted workflows: GitHub refuses the token with them.
      if (login === 'ana' && scope.permissions.workflows) {
        Object.assign(outcome, { why: 'refused', status: 422 });
        return null;
      }
      return { token: `ghu_${login}${scope.permissions.workflows ? '_workflows' : ''}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  t.mock.method(console, 'log', () => {});
  const warned = [];
  t.mock.method(console, 'warn', (message) => { warned.push(message); });
  const consoleRepos = ['acme/a', 'acme/b'];
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: ownOf,
    githubAccess: async () => 'full', githubWorkflows: async () => 'write', ownerTokenRepos: () => consoleRepos,
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async (bearer) => (await request(port, { authorization: `Bearer ${bearer}` })).body.token;

  assert.equal(await tokenOf('mia-on-a'), 'ghu_mia_workflows');
  assert.deepEqual(scopedAsks.at(-1), ['mia', { repo: 'acme/a', permissions: { contents: 'write', workflows: 'write' } }], 'its own repo alone, not acme/b, which did not opt in');

  scopedAsks.length = 0;
  assert.equal(await tokenOf('ana-on-a'), 'ghu_ana', 'refused with workflows: the owner\'s scoped token without, never the App\'s');
  assert.deepEqual(scopedAsks.map(([, scope]) => scope), [
    { repo: 'acme/a', permissions: { contents: 'write', workflows: 'write' } },
    { repo: 'acme/a', permissions: { contents: 'write' }, repos: consoleRepos },
  ], 'the one without reaches what it did before');
  assert.equal(await tokenOf('ana-on-a'), 'ghu_ana');
  assert.equal(scopedAsks.filter(([, scope]) => scope.permissions.workflows).length, 1, 'the refusal is not asked again on the next call');
  assert.equal(warned.filter((m) => m === 'sessionApi: no scoped owner token with workflows, one without instead').length, 1);

  assert.equal(await tokenOf('shared-on-ungranted'), 'ghs_ungranted');
  assert.equal(await tokenOf('shared-on-ungranted'), 'ghs_ungranted');
  assert.equal(appWorkflowAsks, 1, 'an installation that refused is not asked again on the next call');
});

test('a failure that was not a refusal of workflows is tried again after a minute, a refusal after ten', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-10T12:00:00Z') });
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'shared-on-flaky', project: 'flaky', repo: 'acme/flaky' },
    { id: 'bbbbbbbb', status: 'running', token: 'shared-on-ungranted', project: 'ungranted', repo: 'acme/ungranted' },
    { id: 'cccccccc', status: 'running', token: 'mia-on-flaky', owner: 'mia', project: 'flaky', repo: 'acme/flaky' },
    { id: 'dddddddd', status: 'running', token: 'ben-on-flaky', owner: 'ben', project: 'flaky', repo: 'acme/flaky' },
    { id: 'eeeeeeee', status: 'running', token: 'shared-on-limited', project: 'limited', repo: 'acme/limited' },
    { id: 'ffffffff', status: 'running', token: 'cal-on-flaky', owner: 'cal', project: 'flaky', repo: 'acme/flaky' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const asks = { flaky: 0, ungranted: 0, limited: 0 };
  const ownOf = (session) => ({
    project: session.project, default: false, repo: session.repo, permissions: { contents: 'write' }, workflowPermissions: { contents: 'write', workflows: 'write' },
    sessions: source(`ghs_${session.project}`), asks: source('ghs_read'),
    workflowSessions: { token: async () => {
      asks[session.project] += 1;
      if (session.project === 'limited') throw new Error('GitHub refused an installation token (sessions+workflows): HTTP 403 API rate limit exceeded for installation ID 7.');
      throw new Error(session.project === 'flaky' ? 'githubBroker: host not reached (fetch failed)' : 'GitHub refused an installation token (sessions+workflows): HTTP 422 The permissions requested are not granted to this installation.');
    } },
  });
  let scopedWithWorkflows = 0;
  let benWithWorkflows = 0;
  let calWithWorkflows = 0;
  let githubDown = true;
  const githubUser = {
    tokenFor: async () => null,
    scopedTokenFor: async (login, scope, outcome = {}) => {
      if (login === 'cal') {
        // A rate limit's 403 for the token with workflows, while the one without comes from the cache.
        if (!scope.permissions.workflows) return { token: 'ghu_cal', expiresAt: Date.parse('2026-11-10T13:00:00Z') };
        calWithWorkflows += 1;
        if (calWithWorkflows > 1) return { token: 'ghu_cal_workflows', expiresAt: Date.parse('2026-11-10T13:00:00Z') };
        Object.assign(outcome, { why: 'refused', status: 403, rateLimited: true });
        return null;
      }
      if (login === 'ben') {
        // GitHub answers 502 for the token with workflows, while the one without comes from the cache.
        if (!scope.permissions.workflows) return { token: 'ghu_ben', expiresAt: Date.parse('2026-11-10T13:00:00Z') };
        benWithWorkflows += 1;
        if (benWithWorkflows > 1) return { token: 'ghu_ben_workflows', expiresAt: Date.parse('2026-11-10T13:00:00Z') };
        Object.assign(outcome, { why: 'refused', status: 502 });
        return null;
      }
      if (scope.permissions.workflows) scopedWithWorkflows += 1;
      return githubDown ? null : { token: `ghu_${login}${scope.permissions.workflows ? '_workflows' : ''}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: ownOf,
    githubAccess: async () => 'repo', githubWorkflows: async () => 'write',
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async (bearer) => (await request(port, { authorization: `Bearer ${bearer}` })).body.token;

  for (const bearer of ['shared-on-flaky', 'shared-on-ungranted', 'mia-on-flaky']) await tokenOf(bearer);
  assert.deepEqual([asks.flaky, asks.ungranted, scopedWithWorkflows], [1, 1, 1], 'mia\'s call fell through to the App\'s, held off already');
  await tokenOf('shared-on-limited');
  await tokenOf('shared-on-limited');
  assert.equal(asks.limited, 1, 'a rate limit is held off too');
  assert.equal(await tokenOf('ben-on-flaky'), 'ghu_ben', 'a 502 for the token with workflows: the owner\'s without');
  assert.equal(await tokenOf('ben-on-flaky'), 'ghu_ben');
  assert.equal(benWithWorkflows, 1, 'not asked again at once');
  assert.equal(await tokenOf('cal-on-flaky'), 'ghu_cal');
  assert.equal(await tokenOf('cal-on-flaky'), 'ghu_cal');
  assert.equal(calWithWorkflows, 1);
  t.mock.timers.tick(30_000);
  for (const bearer of ['shared-on-flaky', 'shared-on-ungranted', 'mia-on-flaky']) await tokenOf(bearer);
  assert.deepEqual([asks.flaky, asks.ungranted, scopedWithWorkflows], [1, 1, 1], 'none asked again within the minute');
  t.mock.timers.tick(31_000);
  githubDown = false;
  assert.equal(await tokenOf('mia-on-flaky'), 'ghu_mia_workflows', 'GitHub back: the owner\'s token with workflows a minute later');
  assert.equal(await tokenOf('cal-on-flaky'), 'ghu_cal_workflows', 'a rate limit\'s 403 is no refusal of the permission: tried again a minute later');
  assert.equal(await tokenOf('ben-on-flaky'), 'ghu_ben_workflows', 'a 502 is no refusal of the permission, though the token without was cached: tried again a minute later');
  await tokenOf('shared-on-ungranted');
  assert.equal(asks.ungranted, 1, 'a refusal of the permission is not asked again for ten minutes');
  await tokenOf('shared-on-flaky');
  assert.equal(asks.flaky, 2, 'the broker not answering is tried again after a minute');
  await tokenOf('shared-on-limited');
  assert.equal(asks.limited, 2, 'a 403 for a rate limit is no refusal of the permission: tried again after a minute');
  t.mock.timers.tick(9 * 60_000);
  await tokenOf('shared-on-ungranted');
  assert.equal(asks.ungranted, 2);
});

test('behind a host every private session\'s owner token is scoped, to the console\'s repos or its own, never the full one', async (t) => {
  // A host's App is installed on other consoles' repos too: the person's own token would reach them all.
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'on-app', owner: 'mia', project: 'app', repo: 'acme/app' },
    { id: 'bbbbbbbb', status: 'running', token: 'on-locked', owner: 'mia', project: 'locked', repo: 'acme/locked' },
    { id: 'cccccccc', status: 'running', token: 'on-unread', owner: 'mia', project: 'unread', repo: 'acme/unread' },
    { id: 'dddddddd', status: 'running', token: 'ana-on-app', owner: 'ana', project: 'app', repo: 'acme/app' },
    { id: 'eeeeeeee', status: 'running', token: 'shared-on-app', project: 'app', repo: 'acme/app' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const permissions = { contents: 'write', pull_requests: 'write' };
  const ownOf = (session) => ({ project: session.project, default: session.project === 'app', repo: session.repo, permissions, sessions: source(`ghs_${session.project}`), asks: source('ghs_read') });
  const files = { app: 'full', locked: 'repo' };
  const fullAsked = [];
  const scopedAsks = [];
  const githubUser = {
    tokenFor: async (login) => { fullAsked.push(login); return { token: `ghu_${login}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }; },
    scopedTokenFor: async (login, scope) => {
      scopedAsks.push([login, scope]);
      return login === 'ana' ? null : { token: `ghu_${login}_scoped_${scope.repo}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  const consoleRepos = ['acme/app', 'acme/locked', 'acme/unread'];
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: ownOf,
    githubAccess: async (name) => files[name] ?? null, ownerTokenRepos: () => consoleRepos,
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async (bearer) => (await request(port, { authorization: `Bearer ${bearer}` })).body.token;

  assert.equal(await tokenOf('on-app'), 'ghu_mia_scoped_acme/app', 'githubAccess full: scoped all the same');
  assert.deepEqual(scopedAsks.at(-1), ['mia', { repo: 'acme/app', permissions, repos: consoleRepos }], 'to every repo of the console');
  assert.equal(await tokenOf('on-locked'), 'ghu_mia_scoped_acme/locked');
  assert.deepEqual(scopedAsks.at(-1), ['mia', { repo: 'acme/locked', permissions }], 'githubAccess repo: its own repo alone');
  assert.equal(await tokenOf('on-unread'), 'ghu_mia_scoped_acme/unread');
  assert.deepEqual(scopedAsks.at(-1), ['mia', { repo: 'acme/unread', permissions }], 'a file that cannot be read: its own repo alone');
  assert.equal(await tokenOf('ana-on-app'), 'ghs_app', 'no scoped token: the App\'s, never the full one');
  assert.equal(await tokenOf('shared-on-app'), 'ghs_app', 'a shared session: the App\'s');
  assert.deepEqual(fullAsked, [], 'the full token is never asked for');
});

test('a private session\'s GitHub access is logged when decided and when it changes, not on every token', async (t) => {
  const sessions = [{ id: 'aaaaaaaa', status: 'running', token: 'on-app', owner: 'mia', project: 'app', repo: 'acme/app' }];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const own = { project: 'app', default: true, repo: 'acme/app', permissions: { contents: 'write' }, sessions: source('ghs_app'), asks: source('ghs_app_read') };
  const files = { app: 'full' };
  const githubUser = {
    tokenFor: async (login) => ({ token: `ghu_${login}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }),
    scopedTokenFor: async (login, scope) => ({ token: `ghu_${login}_scoped_${scope.repo}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }),
  };
  const logged = [];
  t.mock.method(console, 'log', (message, fields) => { if (message === 'sessionApi: github access for a private session') logged.push(fields.access); });
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: () => own, githubAccess: async (name) => files[name],
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const tokenOf = async () => (await request(port, { authorization: 'Bearer on-app' })).body.token;

  await tokenOf();
  await tokenOf();
  await tokenOf();
  assert.deepEqual(logged, ['full'], 'three tokens, one line');
  files.app = 'repo';
  assert.equal(await tokenOf(), 'ghu_mia_scoped_acme/app');
  await tokenOf();
  assert.deepEqual(logged, ['full', 'repo'], 'a changed decision is logged again, once');
});

test('a review session gets the plan from /settings, no database, and the team key when the starter has none', async (t) => {
  const sessions = [
    { id: 'rrrrrrrr', status: 'running', token: 'review-plan', kind: 'pr', number: 7, review: { base: 'main' }, plan: 'joel', startedBy: 'joel' },
    { id: 'tttttttt', status: 'running', token: 'review-team', kind: 'pr', number: 8, review: { base: 'main' }, plan: null, startedBy: 'joel' },
  ];
  const userSettings = { usesOwnTokenForShared: () => true, claudeToken: async () => 'sk-ant-joel' };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases: { available: true }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer review-plan' }), { status: 200, body: { plan: 'joel' } }, 'the plan, no database');
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer review-team' }), { status: 200, body: {} }, 'no plan recorded, so the team key');
});

test('a review started on its author\'s Antigravity login is handed it by /settings, only while the switch is on', async (t) => {
  t.mock.method(console, 'log', () => {});
  const sessions = [
    { id: 'a9a9a9a9', status: 'running', token: 'review-agy', kind: 'pr', number: 7, review: { base: 'main', ownSignIns: { antigravity: { login: 'joel' } } }, startedBy: 'joel' },
    { id: 'b9b9b9b9', status: 'running', token: 'review-team-agy', kind: 'pr', number: 8, review: { base: 'main' }, startedBy: 'joel' },
    { id: 'c9c9c9c9', status: 'running', token: 'ask-agy', kind: 'ask', startedBy: 'slack:U1', plan: null },
  ];
  let on = true;
  const given = [];
  const fleet = { sessions: () => sessions, rememberCredentials: (session, g) => { session.credentialsGiven = session.credentialsGiven ?? g; given.push(session.id); }, registerReviewLogin: (s, hash) => { if (s.review.loginNonce) return false; s.review.loginNonce = hash; return true; } };
  const userSettings = { usesOwnTokenForShared: () => false, claudeToken: async () => null, usesOwnAgentForReviews: (login, id) => on && login === 'joel' && id === 'antigravity', agentAuth: async () => '{"token":{"refresh_token":"made-up"}}' };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, databases: { available: true }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const ask = (token, nonce = 'review-sh-secret') => request(port, { path: '/settings', authorization: `Bearer ${token}`, headers: { 'x-woodshed-review-login': '1', 'x-woodshed-review-nonce': nonce } });
  const register = (token, nonce) => request(port, { path: '/settings', authorization: `Bearer ${token}`, headers: { 'x-woodshed-review-login': 'register', 'x-woodshed-review-nonce': nonce } });
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer review-agy' }), { status: 200, body: {} }, 'the start\'s own read never gets it');
  assert.deepEqual(await ask('review-agy', 'guess'), { status: 200, body: {} }, 'no secret registered yet: the session\'s token alone gets nothing');
  assert.equal((await register('review-agy', 'review-sh-secret')).status, 200);
  assert.equal((await register('review-agy', 'an-injected-reviewers')).status, 409, 'the first registration stands, and a loser is told so');
  assert.deepEqual(await ask('review-agy', 'an-injected-reviewers'), { status: 200, body: {} }, 'a process with the token but not the secret gets nothing');
  assert.deepEqual(await ask('review-agy'), { status: 200, body: { agentAuth: '{"token":{"refresh_token":"made-up"}}' } });
  assert.deepEqual(await ask('review-agy'), { status: 200, body: {} }, 'handed once: another reviewer asking with the session\'s token gets none');
  assert.deepEqual(await ask('review-team-agy'), { status: 200, body: {} }, 'a review on the team key gets none');
  assert.deepEqual(await ask('ask-agy'), { status: 200, body: {} }, 'a question never does');
  sessions[0].credentialsGiven = null;
  on = false;
  assert.deepEqual(await ask('review-agy'), { status: 200, body: {} }, 'switched off since the launch');
});

test('two overlapping asks for a review\'s Antigravity login: only one is handed it', async (t) => {
  t.mock.method(console, 'log', () => {});
  const sessions = [{ id: 'd9d9d9d9', status: 'running', token: 'review-race', kind: 'pr', number: 9, review: { base: 'main', ownSignIns: { antigravity: { login: 'joel' } } }, startedBy: 'joel' }];
  const fleet = { sessions: () => sessions, rememberCredentials: (session, g) => { session.credentialsGiven = session.credentialsGiven ?? g; }, registerReviewLogin: (s, hash) => { if (s.review.loginNonce) return false; s.review.loginNonce = hash; return true; } };
  const userSettings = { usesOwnTokenForShared: () => false, claudeToken: async () => null, usesOwnAgentForReviews: () => true, agentAuth: async () => { await new Promise((r) => setTimeout(r, 30)); return '{"token":{"refresh_token":"made-up"}}'; } };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, databases: { available: true }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  await request(port, { path: '/settings', authorization: 'Bearer review-race', headers: { 'x-woodshed-review-login': 'register', 'x-woodshed-review-nonce': 'n' } });
  const ask = () => request(port, { path: '/settings', authorization: 'Bearer review-race', headers: { 'x-woodshed-review-login': '1', 'x-woodshed-review-nonce': 'n' } });
  const answers = await Promise.all([ask(), ask(), ask()]);
  assert.equal(answers.filter((a) => a.body.agentAuth).length, 1, 'one of three got the login');
});

test('a question from Slack gets its asker\'s plan from /settings, no database, and nothing for any other plan', async (t) => {
  const sessions = [
    { id: 'a1a1a1a1', status: 'running', token: 'ask-plan', kind: 'ask', startedBy: 'slack:U1', askerLogin: 'joel', plan: 'joel' },
    { id: 'a2a2a2a2', status: 'running', token: 'ask-team', kind: 'ask', startedBy: 'slack:U1', askerLogin: null, plan: null },
    { id: 'a3a3a3a3', status: 'running', token: 'ask-mismatch', kind: 'ask', startedBy: 'slack:U1', askerLogin: 'mia', plan: 'joel' },
    { id: 'a4a4a4a4', status: 'running', token: 'ask-starter', kind: 'ask', startedBy: 'joel', plan: 'joel' },
  ];
  const userSettings = { usesOwnTokenForShared: () => true, claudeToken: async () => 'sk-ant-joel' };
  // Databases the console makes for shared sessions: an ask still never waits on them.
  const databases = { available: true, sessionDatabase: async () => ({ status: 'working' }) };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, databases, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer ask-plan' }), { status: 200, body: { plan: 'joel' } }, 'the plan, no database');
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer ask-team' }), { status: 200, body: {} }, 'no plan, so the team key');
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer ask-mismatch' }), { status: 200, body: {} }, 'a plan not its asker\'s');
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer ask-starter' }), { status: 200, body: {} }, 'startedBy is no asker');
  userSettings.usesOwnTokenForShared = () => false;
  assert.deepEqual(await request(port, { path: '/settings', authorization: 'Bearer ask-plan' }), { status: 200, body: {} }, 'switched off since the launch');
});

test('/repo-settings answers for the calling session\'s own project, a private one with its owner\'s layer, an ask session nothing', async (t) => {
  const { createRepoSettings } = await import('./repoSettings.mjs');
  const values = new Map([
    ['repos/app/env/api-env', 'API_URL=http://app\n'], ['repos/tools/env/api-env', 'API_URL=http://tools\n'],
    ['users/sam-ops/repos/app/env/api-env', 'LOG_LEVEL=debug\n'], ['repos/app/instructions', 'Be brief.\n'],
  ]);
  const secrets = { read: async (name) => values.get(name) ?? null, save: async () => {}, remove: async () => {} };
  const record = { savedAt: 'x', bytes: 1, keys: [] };
  const store = {
    state: {
      repoSettings: { app: { env: { 'api-env': record }, instructions: record }, tools: { env: { 'api-env': record } } },
      people: { 'sam-ops': { repos: { app: { env: { 'api-env': record } } } } },
    },
    save() {},
  };
  const config = { projects: [{ name: 'app', repo: 'acme/app', default: true }, { name: 'tools', repo: 'acme/tools', default: false }] };
  const repoSettings = createRepoSettings({ store, secrets, config, readerOf: () => null });
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'private', owner: 'sam-ops', project: 'app' },
    { id: 'bbbbbbbb', status: 'running', token: 'shared', owner: null, project: 'app' },
    { id: 'cccccccc', status: 'running', token: 'qa', owner: null, project: 'app', qa: { number: 7 } },
    { id: 'dddddddd', status: 'running', token: 'ask', owner: null, kind: 'ask' },
    { id: 'eeeeeeee', status: 'running', token: 'tools', owner: 'sam-ops', project: 'tools' },
  ];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: null, repoSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  // The body is ignored: a session cannot name another project.
  const ask = (token) => request(port, { path: '/repo-settings', authorization: `Bearer ${token}`, body: JSON.stringify({ project: 'tools' }) });

  assert.deepEqual(await ask('private'), {
    status: 200,
    body: {
      project: 'app', envFiles: { 'api-env': { installation: 'API_URL=http://app\n', personal: 'LOG_LEVEL=debug\n' } },
      instructions: { installation: 'Be brief.\n', personal: null }, personalFor: 'sam-ops',
    },
  });
  const shared = {
    status: 200,
    body: { project: 'app', envFiles: { 'api-env': { installation: 'API_URL=http://app\n', personal: null } }, instructions: { installation: 'Be brief.\n', personal: null }, personalFor: null },
  };
  assert.deepEqual(await ask('shared'), shared);
  assert.deepEqual(await ask('qa'), shared);
  assert.equal((await ask('ask')).status, 404);
  assert.deepEqual((await ask('tools')).body.envFiles, { 'api-env': { installation: 'API_URL=http://tools\n', personal: null } });
  assert.equal((await ask('nobody')).status, 401);

  secrets.read = async () => { throw new Error('ThrottlingException'); };
  assert.equal((await ask('private')).status, 503, 'the entrypoint tries again');
});

test('two repos that both have an api-env: each session writes its own repo\'s repo settings, and never a Terraform secret in its environment', async (t) => {
  const { createRepoSettings } = await import('./repoSettings.mjs');
  const values = new Map();
  const secrets = { read: async (name) => values.get(name) ?? null, save: async (name, value) => { values.set(name, value); }, remove: async (name) => { values.delete(name); } };
  const store = { state: {}, save() {} };
  const config = { projects: [{ name: 'app', repo: 'acme/app', default: true }, { name: 'api', repo: 'acme/api', default: false }] };
  const project = { envFiles: [{ path: 'api/.env', secret: 'api-env', key: 'api-env', overrides: ['PORT=8080'] }], env: {} };
  const userSettings = createUserSettings({ store, secrets });
  const repoSettings = createRepoSettings({ store, secrets, config, readerOf: () => ({ repoLayer: async () => project }) });
  await userSettings.setClaudeToken('mia', 'sk-ant-oat01-mia');
  await repoSettings.saveInstallation({ project: 'api', key: 'api-env', text: 'FROM=api-settings', by: 'mia' });
  await repoSettings.saveOwn({ login: 'mia', project: 'api', key: 'api-env', text: 'MINE=api-settings' });
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'on-app', owner: 'mia', repo: 'acme/app', project: 'app' },
    { id: 'bbbbbbbb', status: 'running', token: 'on-api', owner: 'mia', repo: 'acme/api', project: 'api' },
  ];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings, repoSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  // What the entrypoint does: /repo-settings, then writeEnvFiles, with a task definition from before that still passes API_ENV.
  const envFileOn = async (token) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'two-repos-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { body: answer } = await request(port, { path: '/repo-settings', authorization: `Bearer ${token}` });
    fs.writeFileSync(path.join(dir, 'answer.json'), JSON.stringify(answer));
    const settings = readRepoSettings(path.join(dir, 'answer.json'));
    writeEnvFiles({ project, repoDir: dir, env: { API_ENV: 'FROM=terraform' }, settings });
    return fs.readFileSync(path.join(dir, 'api/.env'), 'utf8');
  };
  assert.equal(await envFileOn('on-api'), 'FROM=api-settings\n\n# Your own lines, from My settings\nMINE=api-settings\n\n# Woodshed overrides\nPORT=8080\n');
  const onApp = await envFileOn('on-app');
  assert.equal(onApp.includes('api-settings'), false, 'the other repo\'s session never gets them');
  assert.equal(onApp.includes('FROM=terraform'), false, 'nor the Terraform secret');
});

test('a review whose Codex runs on its author\'s sign-in is never handed that sign-in, and cannot replace it', async (t) => {
  const sessions = [
    { id: 'rrrrrrrr', status: 'running', token: 'review-own', kind: 'pr', number: 7, review: { base: 'main', agents: ['claude', 'codex'], codexLogin: 'ana', codexVia: 'chatgpt' }, plan: null, startedBy: 'ana' },
  ];
  const saved = [];
  const userSettings = {
    usesOwnTokenForShared: () => false, claudeToken: async () => null, usesOwnCodexForReviews: () => true,
    codexAuth: async () => '{"tokens":{"access_token":"at","refresh_token":"rt","account_id":"acct-ana"}}',
    setCodexAuth: async (login, text) => { saved.push([login, text]); },
  };
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const settings = await request(port, { path: '/settings', authorization: 'Bearer review-own' });
  assert.equal(settings.status, 200);
  assert.ok(!JSON.stringify(settings.body).includes('rt'), 'the console\'s proxy adds it to the calls instead');
  assert.equal((await request(port, { path: '/codex-auth', authorization: 'Bearer review-own', body: '{"tokens":{"refresh_token":"x"}}' })).status, 404);
  assert.deepEqual(saved, []);
});

test('a save on My settings that lands while a session\'s refresh is being written back is never written over', async (t) => {
  t.mock.method(console, 'log', () => {});
  // The real settings, on a store that holds back the write-back's save until the test lets it go: the save on My
  // settings comes after the write-back read and compared, and before it wrote.
  const values = new Map();
  let held = null;
  let wroteBack = () => {};
  const reachedSave = new Promise((resolve) => { wroteBack = resolve; });
  const secrets = {
    read: async (name) => values.get(name) ?? null,
    save: async (name, value) => {
      if (value.includes('rt2')) { wroteBack(); await held; }
      values.set(name, value);
    },
    remove: async (name) => { values.delete(name); },
  };
  const userSettings = createUserSettings({ store: { state: {}, save() {} }, secrets });
  const login = JSON.stringify({ scope: { key: 'at', refresh_token: 'rt', expires_at: '2026-12-01T00:00:00Z' } });
  await userSettings.setAgentAuth('joel', 'grok', login);
  const sessions = [{ id: 'aaaaaaaa', status: 'running', token: 'grok-token', owner: 'joel', options: { agent: 'grok' } }];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  let release;
  held = new Promise((resolve) => { release = resolve; });
  const refreshed = JSON.stringify({ scope: { key: 'at2', refresh_token: 'rt2', expires_at: '2026-12-02T00:00:00Z' } });
  const back = request(port, { path: '/agent-auth', authorization: 'Bearer grok-token', body: refreshed, headers: { 'x-woodshed-given-sign-in': agents.signInDigest(login) } });
  await reachedSave;
  // Read and compared, not yet written: a key saved on My settings now.
  const saved = userSettings.setAgentAuth('joel', 'grok', 'xai-replacement-key-0123456789');
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await saved;
  assert.equal((await back).status, 200);
  // The save waited for the write-back's turn and went after it: the key is what is kept, not the refresh.
  assert.equal(await userSettings.agentAuth('joel', 'grok'), 'xai-replacement-key-0123456789');
});

test('an ask session opens issues through /issues with the console\'s App; every other refusal says why', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'ask-token', kind: 'ask', slack: { channel: 'C1', threadTs: '1.1', user: 'U1' } },
    { id: 'a2a2a2a2', status: 'running', token: 'stranger-token', kind: 'ask', slack: { channel: 'C1', threadTs: '2.2', user: 'U2' } },
    { id: 'a3a3a3a3', status: 'running', token: 'reader-token', kind: 'ask', slack: { channel: 'C1', threadTs: '3.3', user: 'U3' } },
    { id: 'bbbbbbbb', status: 'running', token: 'issue-token', kind: 'issue' },
    { id: 'cccccccc', status: 'running', token: 'review-token', kind: 'pr', number: 7, review: { base: 'main' } },
    { id: 'dddddddd', status: 'running', token: 'qa-token', kind: 'pr', number: 7, qa: { base: 'main' } },
  ];
  const opened = [];
  const replies = [];
  const gh = {
    async canWrite(login) { return login !== 'reader'; },
    async labelNames() { return ['bug', 'Docs']; },
    async createIssue(issue) { opened.push(issue); return { number: 40 + opened.length, url: `https://github.com/o/r/issues/${40 + opened.length}` }; },
  };
  const links = { U1: 'ana', U3: 'reader' };
  const asks = createAsks({
    store: { state: {}, save() {} }, fleet: { sessions: () => sessions }, slack: { reply: async (a) => { replies.push(a); return true; } }, publicUrl: 'https://console.test',
    issues: { projectForRepo: (repo) => (repo.toLowerCase() === 'o/r' ? { repo: 'o/r' } : null), githubOf: () => gh, loginFor: (id) => links[id] ?? null },
  });
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, asks });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const file = (token, body) => request(port, { path: '/issues', authorization: `Bearer ${token}`, body: JSON.stringify({ repo: 'o/r', title: 'Retry loops', body: 'It retries forever.', ...body }) });

  const ok = await file('ask-token', { labels: ['BUG', 'nope'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { number: 41, url: 'https://github.com/o/r/issues/41', labels: ['bug'], labelsIgnored: ['nope'] });
  assert.equal(opened[0].body, 'It retries forever.');
  assert.deepEqual(replies, [{ channel: 'C1', threadTs: '1.1', markdown: 'Opened [o/r#41](https://github.com/o/r/issues/41): Retry loops' }]);
  assert.deepEqual(opened[0].labels, ['bug']);

  // Not an ask session: refused with 404, and nothing opened.
  for (const token of ['issue-token', 'review-token', 'qa-token']) assert.equal((await file(token, {})).status, 404);
  // No link on People, no write access, a repo the console lacks.
  const unlinked = await file('stranger-token', {});
  assert.equal(unlinked.status, 403);
  assert.match(unlinked.body.error, /not linked/);
  assert.match((await file('reader-token', {})).body.error, /@reader has no write access to o\/r/);
  assert.match((await file('ask-token', { repo: 'x/y' })).body.error, /x\/y is not one of this console's repos/);
  assert.equal((await file('ask-token', { title: '' })).status, 403);
  assert.equal(opened.length, 1);

  // No limit: a fourth for the same question opens too.
  for (let i = 0; i < 4; i++) assert.equal((await file('ask-token', {})).status, 200);
  assert.equal(opened.length, 5);

  // A session that has seen production data opens none.
  sessions[0].taintedAt = '2026-11-24T10:00:00.000Z';
  assert.match((await file('ask-token', {})).body.error, /production/);
});

test('a session\'s conversation is kept beside its own home, never a tainted one\'s, and only in the shape the Chat reads', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'stopping', token: 'shared-token', owner: null },
    { id: 'bbbbbbbb', status: 'running', token: 'joel-token', owner: 'Octocat' },
    { id: 'cccccccc', status: 'running', token: 'mia-token', owner: 'mia-dev' },
    { id: 'dddddddd', status: 'running', token: 'tainted-token', owner: 'octocat', taintedAt: '2026-11-25T10:00:00Z' },
    { id: 'eeeeeeee', status: 'running', token: 'locking-token', owner: 'octocat' },
    { id: 'ffffffff', status: 'running', token: 'ask-token', owner: null, kind: 'ask' },
    { id: '0a0a0a0a', status: 'stopping', token: 'removed-token', owner: 'octocat' },
  ];
  const texts = new Map();
  const marked = [];
  const homes = {
    putText: async (key, text) => {
      texts.set(key, text);
      // Removed while its write was on its way.
      if (key.includes('0a0a0a0a')) sessions.splice(sessions.findIndex((s) => s.id === '0a0a0a0a'), 1);
    },
    removeKey: async (key) => { texts.delete(key); },
  };
  const userSettings = { view: (login) => ({ setUp: login !== 'mia-dev' }) };
  const fleet = { sessions: () => sessions, isLocked: (s) => s.id === 'eeeeeeee', conversationSaved: (s, at) => marked.push([s.id, at]) };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, userSettings, homes });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const send = (token, body) => request(port, { path: '/conversation', authorization: `Bearer ${token}`, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const good = { agent: 'claude', entries: [{ role: 'user', text: 'Fix it' }, { role: 'assistant', text: 'Fixed.' }], partial: false, writtenAt: 1764064800000, savedAt: '2000-01-01T00:00:00Z' };

  assert.equal((await send('joel-token', good)).status, 204);
  const kept = JSON.parse(texts.get('octocat/sessions/bbbbbbbb/conversation.json'));
  assert.deepEqual(kept.entries, good.entries, 'beside its own home, under its owner\'s login as the stores keep it');
  assert.notEqual(kept.savedAt, good.savedAt, 'when the console kept it, not what the session said');
  assert.deepEqual(marked.map(([id]) => id), ['bbbbbbbb'], 'the session is marked, for its page');
  assert.equal(marked[0][1], kept.savedAt);
  assert.equal((await send('shared-token', good)).status, 204, 'a shared session\'s, during its stop');
  assert.ok(texts.has('_sessions/aaaaaaaa/conversation.json'));

  assert.equal((await send('tainted-token', good)).status, 409, 'never a tainted session\'s');
  assert.equal((await send('locking-token', good)).status, 409, 'nor one whose lockdown began as it came in');
  assert.equal((await send('mia-token', good)).status, 409, 'nor for someone who removed My Woodshed');
  assert.equal((await send('ask-token', good)).status, 404, 'nor a question from Slack\'s');
  assert.equal((await send('removed-token', good)).status, 409, 'one removed as it came in');
  assert.ok(!texts.has('octocat/sessions/0a0a0a0a/conversation.json'), 'leaves no copy behind');
  assert.ok(![...texts.keys()].some((k) => /dddddddd|eeeeeeee|ffffffff|mia-dev/.test(k)));

  for (const bad of ['not json', { ...good, agent: 'gemini' }, { ...good, entries: [] }, { ...good, entries: [{ role: 'system', text: 'x' }] },
    { ...good, entries: [{ role: 'user', text: 3 }] }, { ...good, writtenAt: 'soon' }]) {
    assert.equal((await send('joel-token', bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  const huge = { ...good, entries: [{ role: 'user', text: 'x'.repeat(MAX_CONVERSATION_BYTES) }] };
  assert.equal((await send('joel-token', huge)).status, 413);
  assert.equal((await send('nobody', good)).status, 401);
  assert.equal(marked.length, 2, 'only what was kept is marked');
});

test('a different primary agent cannot save a rotated login even after launching an extra agent', async (t) => {
  const session = { id: 'aaaaaaaa', status: 'running', token: 'beside', owner: 'joel', options: { agent: 'claude' } };
  const saved = [];
  const before = {
    grok: JSON.stringify({ scope: { key: 'original', refresh_token: 'refresh' } }),
    opencode: JSON.stringify({ openai: { type: 'oauth', access: 'original', refresh: 'refresh', expires: 1000 } }),
  };
  const after = {
    grok: JSON.stringify({ scope: { key: 'updated', refresh_token: 'new-refresh' } }),
    opencode: JSON.stringify({ openai: { type: 'oauth', access: 'updated', refresh: 'new-refresh', expires: 2000 } }),
  };
  const handle = createSessionApi({
    fleet: { sessions: () => [session] },
    userSettings: {
      agentAuth: async (owner, id) => owner === 'joel' ? before[id] : null,
      setAgentAuth: async (...args) => { saved.push(args); },
    },
  });
  const server = http.createServer(handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  for (const id of ['grok', 'opencode']) {
    const rotate = () => request(server.address().port, {
      path: `/agent-auth?agent=${id}`, authorization: 'Bearer beside', body: after[id],
      headers: { 'x-woodshed-given-sign-in': agents.signInDigest(before[id]) },
    });
    session.extraAgents = [];
    assert.equal((await rotate()).status, 404);
    session.extraAgents = [id];
    assert.equal((await rotate()).status, 404);
    session.taintedAt = '2026-11-23T10:00:00Z';
    assert.equal((await rotate()).status, 404);
    delete session.taintedAt;
  }
  assert.deepEqual(saved, []);
});

test('/repo-settings hands out the typed values, and logs none of it, when a program\'s source answers something that throws as it is read', async (t) => {
  const { createRepoSettings } = await import('./repoSettings.mjs');
  // What a secret manager's client might put in an error: it must reach no console method.
  const MARK = 'sk-live-zq9-getter-not-for-logs';
  const boom = () => { throw new Error(`401: token ${MARK} was refused`); };
  const answers = {
    'a value\'s getter throws': () => ({ get 'api-env'() { return boom(); } }),
    'a later value\'s getter throws': () => Object.defineProperty({ 'api-env': 'API_URL=http://vault\n' }, 'web-env', { enumerable: true, get: boom }),
    'listing its keys throws': () => new Proxy({}, { ownKeys: boom }),
    'reading any of it throws': () => new Proxy({ 'api-env': 'A=1' }, { get: boom, getOwnPropertyDescriptor: boom }),
    'it throws what is no error, and throws again when asked what it is': () => { throw new Proxy({}, { getPrototypeOf: boom, get: boom }); },
    'it throws a string': () => { throw MARK; },
    'it rejects with an error whose name and code are the text': () => Promise.reject(Object.assign(new Error(MARK), { name: MARK, code: MARK })),
    'its answer is a thenable that throws': () => ({ get then() { return boom(); } }),
  };
  let answer = null;
  const values = new Map([['repos/app/env/api-env', 'API_URL=http://typed\n']]);
  const secrets = { read: async (name) => values.get(name) ?? null, save: async () => {}, remove: async () => {} };
  const store = { state: { repoSettings: { app: { env: { 'api-env': { savedAt: 'x', bytes: 1, keys: [] } } } } }, save() {} };
  const config = { projects: [{ name: 'app', repo: 'acme/app', default: true }] };
  const repoSettings = createRepoSettings({
    store, secrets, config, readerOf: () => ({ repoLayer: async () => ({ envFiles: [], env: {}, rules: null, setup: null }) }),
    envSources: { view: async () => null, forSession: () => answer() },
  });
  const sessions = [{ id: 'aaaaaaaa', status: 'running', token: 'shared', owner: null, project: 'app' }];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: null, repoSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const said = [];
  const saved = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    saved[level] = console[level];
    console[level] = (...args) => said.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  }
  t.after(() => Object.assign(console, saved));
  for (const [what, make] of Object.entries(answers)) {
    said.length = 0;
    answer = make;
    const got = await request(port, { path: '/repo-settings', authorization: 'Bearer shared' });
    assert.equal(got.status, 200, `${what}: the start is not failed`);
    assert.deepEqual(got.body.envFiles, { 'api-env': { installation: 'API_URL=http://typed\n', personal: null } }, `${what}: the typed values`);
    assert.ok(said.some((l) => l.startsWith('repoSettings: env sources not read, the typed values handed out')), `${what}: said so`);
    assert.ok(said.every((l) => !l.includes(MARK) && !l.includes('was refused')), `${what}: ${said.filter((l) => l.includes(MARK) || l.includes('was refused')).join(' | ').replaceAll(MARK, '<the text>')}`);
    assert.ok(said.every((l) => !l.startsWith('sessionApi: repo settings not read')), `${what}: nothing left for the session API to catch and log`);
  }
});

test('a Grok session starting while the console refreshes its owner\'s login is handed the refreshed one, read in the sign-in\'s turn', async (t) => {
  t.mock.method(console, 'log', () => {});
  const order = [];
  let current = 'old-login';
  const userSettings = {
    claudeToken: async () => { throw new Error('never asked for a Claude token'); },
    agentAuth: async () => { throw new Error('read outside the turn'); },
    agentAuthTurn: async (login, id, fn) => {
      order.push(`turn ${login}/${id}`);
      return fn({ read: async () => current });
    },
    ownFiles: async () => ({}), gitIdentity: () => null,
  };
  const sessions = [{ id: 'aaaaaaaa', status: 'starting', token: 'grok-token', owner: 'joel', options: { agent: 'grok' } }];
  const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  current = 'refreshed-login';
  const got = await request(server.address().port, { path: '/settings', authorization: 'Bearer grok-token' });
  assert.equal(got.body.agentAuth, 'refreshed-login');
  assert.deepEqual(order, ['turn joel/grok']);
});

test('GET /image-builds answers the program\'s builds of the session\'s own project alone, on its own token', async (t) => {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'live-token', owner: 'octocat', project: 'api', startedAt: '2026-12-03T10:00:00.000Z' },
    { id: 'cccccccc', status: 'starting', token: 'new-token', project: 'web' },
    { id: 'bbbbbbbb', status: 'stopped', token: 'old-token', project: 'api' },
  ];
  const projects = { api: { name: 'api', repo: 'acme/api' }, web: { name: 'web', repo: 'acme/web' } };
  const asked = [];
  const builds = {
    current: { id: 'b-41', corePin: 'b77e314a', repoCommit: 'c0ffee1', pushedAt: '2026-12-03T09:00:00Z' },
    latest: { id: 'b-42', state: 'building', corePin: '0cc7d85', repoCommit: 'c0ffee1' },
    newerWanted: true,
  };
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) },
    projectOf: (s) => projects[s.project],
    imageBuilds: async (args) => {
      asked.push(args);
      return args.repo === 'acme/api' ? builds : null;
    },
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const get = (token, path = '/image-builds') => request(port, { method: 'GET', path, authorization: `Bearer ${token}` });

  assert.deepEqual(await get('live-token', '/image-builds?builtFrom=c0ffee1&repo=acme/web'), { status: 200, body: { project: 'api', repo: 'acme/api', builds } });
  assert.deepEqual(asked[0], {
    session: { id: 'aaaaaaaa', owner: 'octocat', kind: 'private', startedAt: '2026-12-03T10:00:00.000Z', builtFrom: 'c0ffee1' },
    project: 'api', repo: 'acme/api',
  }, 'asked of its own project whatever the query names, and never handed its token');
  assert.deepEqual(await get('new-token', '/image-builds?builtFrom=%24(rm%20-rf)'), { status: 200, body: { project: 'web', repo: 'acme/web', builds: null } }, 'no builds of that repo');
  assert.equal(asked[1].session.builtFrom, null, 'a commit that is no commit is not handed on');
  assert.equal(asked[1].session.kind, 'shared');
  assert.equal((await get('old-token')).status, 401, 'a stopped session\'s token');
  assert.equal((await get('nobody')).status, 401);
  assert.equal((await request(port, { path: '/image-builds', authorization: 'Bearer live-token' })).status, 404, 'a read, never a POST');
  assert.equal(asked.length, 2);
});

test('GET /image-builds is 404 where the console builds no images, and 502 or 504 when the program fails', async (t) => {
  const sessions = [{ id: 'aaaaaaaa', status: 'running', token: 'live-token', project: 'api' }];
  const serve = async (opts) => {
    const handle = createSessionApi({ fleet: { sessions: () => sessions }, tokens: { token: async () => ({}) }, projectOf: () => ({ name: 'api', repo: 'acme/api' }), ...opts });
    const server = http.createServer((req, res) => { handle(req, res); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return (await request(server.address().port, { method: 'GET', path: '/image-builds', authorization: 'Bearer live-token' }));
  };
  const none = await serve({});
  assert.equal(none.status, 404);
  assert.match(none.body.error, /builds no session images/);
  const threw = await serve({ imageBuilds: async () => { throw new Error('mongo: secret detail'); } });
  assert.equal(threw.status, 502);
  assert.doesNotMatch(threw.body.error, /secret detail/);
  assert.equal((await serve({ imageBuilds: async () => ({ repo: 'other/repo', latest: { state: 'pushed' } }) })).status, 502, 'another repo\'s builds are never passed on');
  assert.equal((await serve({ imageBuilds: async () => ['not', 'an', 'object'] })).status, 502);
  assert.equal((await serve({ imageBuilds: async () => ({ log: 'x'.repeat(70_000) }) })).status, 502, 'too large');
  assert.equal((await serve({ imageBuilds: async () => ({ repo: 'ACME/api', latest: null }) })).status, 200, 'its own repo, in any case');
  const slow = await serve({ imageBuilds: () => new Promise(() => {}), imageBuildsTimeoutMs: 50 });
  assert.equal(slow.status, 504);
});

test('a report that carries its author\'s Google login is refused, whoever sends it', async () => {
  const { reportCarriesLogin } = await import('./sessionApi.mjs');
  const login = JSON.stringify({ token: { access_token: 'ya29.made-up-access-token-0123456789', refresh_token: '1//made-up-refresh-token-0123456789' } });
  assert.equal(reportCarriesLogin('fine: nothing here', login), false);
  assert.equal(reportCarriesLogin('quoting 1//made-up-refresh-token-0123456789 now', login), true);
  assert.equal(reportCarriesLogin('a refreshed one ya29.someOtherAccessTokenAgyGot123456 here', login), true, 'a token of Google\'s shape, not the one given');
  assert.equal(reportCarriesLogin('fine', null), false);
  const { decodedStrings } = await import('./sessionApi.mjs');
  const escaped = '{"summary":"x 1//\\u006dade-up-refresh-token-0123456789"}';
  assert.equal(reportCarriesLogin(escaped, login), false, 'the wire text hides it');
  assert.equal(reportCarriesLogin(decodedStrings(escaped), login), true, 'the decoded strings do not');
});

test('a console restart during a review does not let another holder of the session token register for the login', async (t) => {
  t.mock.method(console, 'log', () => {});
  const sessions = [{ id: 'e9e9e9e9', status: 'running', token: 'review-restart', kind: 'pr', number: 9, review: { base: 'main', ownSignIns: { antigravity: { login: 'joel' } } }, startedBy: 'joel' }];
  // The fleet keeps the registration on the session record, as fleet.registerReviewLogin does, so a new api over it sees it.
  const fleet = { sessions: () => sessions, rememberCredentials: (s, g) => { s.credentialsGiven = s.credentialsGiven ?? g; }, registerReviewLogin: (s, hash) => { if (s.review.loginNonce) return false; s.review.loginNonce = hash; return true; } };
  const userSettings = { usesOwnTokenForShared: () => false, claudeToken: async () => null, usesOwnAgentForReviews: () => true, agentAuth: async () => '{"token":{"refresh_token":"made-up"}}' };
  const serve = async () => {
    const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, databases: { available: true }, userSettings });
    const server = http.createServer((req, res) => { handle(req, res); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return server.address().port;
  };
  const h = (login, nonce) => ({ 'x-woodshed-review-login': login, 'x-woodshed-review-nonce': nonce });
  const first = await serve();
  await request(first, { path: '/settings', authorization: 'Bearer review-restart', headers: h('register', 'review-sh') });
  const second = await serve(); // the console restarted: new process, same session record
  await request(second, { path: '/settings', authorization: 'Bearer review-restart', headers: h('register', 'injected') });
  assert.deepEqual(await request(second, { path: '/settings', authorization: 'Bearer review-restart', headers: h('1', 'injected') }), { status: 200, body: {} }, 'a later registration is refused');
  assert.equal((await request(second, { path: '/settings', authorization: 'Bearer review-restart', headers: h('1', 'review-sh') })).body.agentAuth !== undefined, true, 'review.sh\'s own secret still works');
});

test('a review\'s kept log holds no token of its author\'s login', async () => {
  const { redactLogin } = await import('./sessionApi.mjs');
  const login = JSON.stringify({ token: { access_token: 'ya29.made-up-access-token-0123456789', refresh_token: '1//made-up-refresh-token-0123456789' } });
  const out = redactLogin('a 1//made-up-refresh-token-0123456789 b ya29.anotherAccessTokenFromAGoogleRefresh01 c', login);
  assert.equal(out, 'a [removed: a login] b [removed: a login] c');
  assert.equal(redactLogin('nothing here', null), 'nothing here');
});

// Through the real routes: a review holding its author's login, a fleet that records what it is given.
async function reviewRoutes(t) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const login = JSON.stringify({ token: { access_token: 'ya29.made-up-access-token-0123456789', refresh_token: '1//made-up-refresh-token-0123456789' } });
  const session = { id: 'f9f9f9f9', status: 'running', token: 'review-routes', kind: 'pr', number: 11, review: { base: 'main', ownSignIns: { antigravity: { login: 'joel' } } }, startedBy: 'joel' };
  const finished = [];
  const logs = [];
  const fleet = { sessions: () => [session], reviewFinished: async (s, r) => { finished.push(r); }, reviewLog: (s, text) => { logs.push(text); } };
  const userSettings = { usesOwnTokenForShared: () => false, claudeToken: async () => null, agentAuth: async () => login };
  const handle = createSessionApi({ fleet, tokens: { token: async () => ({}) }, databases: { available: true }, userSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { port: server.address().port, finished, logs };
}

test('/review-report refuses a report that carries the login, in any encoding, and publishes nothing', async (t) => {
  const { port, finished } = await reviewRoutes(t);
  const report = (summary) => JSON.stringify({ conclusion: 'APPROVE', agents: ['antigravity'], summary, mergeRisk: 'LOW' });
  for (const summary of ['plain 1//made-up-refresh-token-0123456789 here', 'escaped 1//\u006dade-up-refresh-token-0123456789 here', 'shape ya29.aRefreshedTokenAgyWroteSomewhere12345 here']) {
    const r = await request(port, { path: '/review-report', authorization: 'Bearer review-routes', body: report(summary) });
    assert.equal(r.status, 422, summary);
  }
  assert.deepEqual(finished, [], 'the publisher was never called');
});

test('/review-log keeps no token of the login, plain or encoded', async (t) => {
  const { port, logs } = await reviewRoutes(t);
  const send = (text) => request(port, { path: '/review-log', authorization: 'Bearer review-routes', body: text, headers: { 'content-type': 'text/plain' } });
  await send('ok line\nplain 1//made-up-refresh-token-0123456789 end');
  await send('{"msg":"1//\\u006dade-up-refresh-token-0123456789"}');
  await send('a clean log');
  assert.equal(logs.length, 3);
  for (const kept of logs) assert.doesNotMatch(kept, /made-up-refresh-token|\\u006dade-up/, 'nothing recoverable is kept');
  assert.equal(logs[2], 'a clean log');
});
