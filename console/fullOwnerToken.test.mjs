import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadConfig } from './config.mjs';
import { createSessionApi } from './sessionApi.mjs';

test('WOODSHED_FULL_OWNER_TOKEN is off unless set to 1, and refuses anything but 0 or 1', () => {
  const base = { GH_TOKEN: 'x' };
  assert.equal(loadConfig(base).fullOwnerToken, false);
  assert.equal(loadConfig({ ...base, WOODSHED_FULL_OWNER_TOKEN: '1' }).fullOwnerToken, true);
  assert.equal(loadConfig({ ...base, WOODSHED_FULL_OWNER_TOKEN: '0' }).fullOwnerToken, false);
  assert.throws(() => loadConfig({ ...base, WOODSHED_FULL_OWNER_TOKEN: 'yes' }), /WOODSHED_FULL_OWNER_TOKEN is 1/);
});

function post(port, bearer) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/github-token', headers: { authorization: `Bearer ${bearer}` } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end();
  });
}

// What installation.mjs hands the session API: the console's repos as `ownerTokenRepos` behind a host or without
// WOODSHED_FULL_OWNER_TOKEN=1, none otherwise.
async function serve(t, { fullOwnerToken }) {
  const sessions = [
    { id: 'aaaaaaaa', status: 'running', token: 'mia-on-a', owner: 'mia', project: 'a', repo: 'acme/a' },
    { id: 'bbbbbbbb', status: 'running', token: 'mia-on-b', owner: 'mia', project: 'b', repo: 'acme/b' },
  ];
  const source = (token) => ({ token: async () => ({ token, expiresAt: Date.parse('2026-11-10T13:00:00Z') }) });
  const permissions = { contents: 'write' };
  const ownOf = (session) => ({
    project: session.project, default: session.project === 'a', repo: session.repo, permissions, widerPermissions: () => ({ ...permissions, workflows: 'write' }),
    sessions: source(`ghs_${session.project}`), asks: source('ghs_read'), widerSessions: () => source(`ghs_${session.project}_workflows`),
  });
  const asked = [];
  const githubUser = {
    tokenFor: async (login) => { asked.push(['full', login]); return { token: `ghu_${login}_as_issued`, expiresAt: Date.parse('2026-11-10T13:00:00Z') }; },
    scopedTokenFor: async (login, scope) => {
      asked.push(['scoped', scope]);
      return { token: `ghu_${login}_scoped${scope.permissions.workflows ? '_workflows' : ''}`, expiresAt: Date.parse('2026-11-10T13:00:00Z') };
    },
  };
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const handle = createSessionApi({
    fleet: { sessions: () => sessions }, tokens: source('unused'), githubUser, tokensFor: ownOf,
    // Both say full; only a opts in to workflows.
    githubAccess: async () => 'full', githubWorkflows: async (name) => (name === 'a' ? 'write' : 'none'),
    ownerTokenRepos: fullOwnerToken ? null : () => ['acme/a', 'acme/b'],
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { port: server.address().port, asked };
}

test('without WOODSHED_FULL_OWNER_TOKEN, githubAccess: full never hands out the owner\'s token as issued: two repos, one opted in', async (t) => {
  const { port, asked } = await serve(t, { fullOwnerToken: false });
  assert.equal((await post(port, 'mia-on-b')).token, 'ghu_mia_scoped', 'b did not opt in: a scoped token without workflows');
  assert.deepEqual(asked.at(-1), ['scoped', { repo: 'acme/b', permissions: { contents: 'write' }, repos: ['acme/a', 'acme/b'] }]);
  assert.equal((await post(port, 'mia-on-a')).token, 'ghu_mia_scoped_workflows', 'a opted in: workflows, on a alone');
  assert.deepEqual(asked.at(-1), ['scoped', { repo: 'acme/a', permissions: { contents: 'write', workflows: 'write' } }]);
  assert.equal(asked.some(([kind]) => kind === 'full'), false, 'the token as GitHub issued it is never asked for');
});

test('with WOODSHED_FULL_OWNER_TOKEN=1, githubAccess: full hands out the owner\'s token as issued, as before', async (t) => {
  const { port, asked } = await serve(t, { fullOwnerToken: true });
  assert.equal((await post(port, 'mia-on-b')).token, 'ghu_mia_as_issued');
  assert.deepEqual(asked, [['full', 'mia']]);
});
