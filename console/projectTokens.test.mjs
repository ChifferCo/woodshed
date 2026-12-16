import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { SESSION_PERMISSIONS, createProjectTokens, sessionPermissions } from './projectTokens.mjs';
import { loadProjects } from './projects.mjs';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

function fakeGitHub() {
  const asked = [];
  async function fetchImpl(url, { body }) {
    const { repositories, permissions } = JSON.parse(body);
    asked.push({ installation: url.match(/installations\/(\d+)\//)[1], repositories, permissions: permissions ?? null });
    return { ok: true, json: async () => ({ token: `ghs_${repositories[0]}_${asked.length}`, expires_at: '2026-11-10T13:00:00Z' }) };
  }
  return { asked, fetchImpl };
}

const now = () => Date.parse('2026-11-10T12:00:00Z');

test('without a GitHub App there are no tokens', () => {
  assert.equal(createProjectTokens({ config: { repo: 'acme/app' }, privateKey }), null);
});

test('each project\'s tokens reach its repo alone, from its own installation', async () => {
  const projects = loadProjects({ WOODSHED_PROJECTS: '[{"name":"app","repo":"acme/app","default":true},{"name":"tools","repo":"other/tools","installationId":"42"}]' });
  const github = fakeGitHub();
  const tokens = createProjectTokens({ config: { projects, githubApp: { appId: '1', installationId: '7' } }, privateKey, fetchImpl: github.fetchImpl, now });

  const onTools = tokens.forSession({ project: 'tools', repo: 'other/tools' });
  assert.equal(onTools.project, 'tools');
  assert.equal((await onTools.sessions.token()).token, 'ghs_tools_1');
  assert.deepEqual(github.asked[0], {
    installation: '42', repositories: ['tools'],
    permissions: { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read', checks: 'read', actions: 'write', statuses: 'read' },
  });

  const onApp = tokens.forSession({ repo: 'acme/app' });
  assert.equal(onApp.project, 'app', 'a record with no project is on the one with its repo');
  assert.equal(await onApp.asks.token(), await tokens.asks.token(), 'the default project\'s sources are the ones the console already had: one token, minted once');
  assert.deepEqual(github.asked[1], { installation: '7', repositories: ['app'], permissions: { contents: 'read', pull_requests: 'read', issues: 'read', metadata: 'read' } });

  await tokens.console.token();
  assert.deepEqual(github.asked[2], { installation: '7', repositories: ['app'], permissions: null }, 'the console\'s own token, on the default project');
  assert.equal(tokens.forSession({ project: 'tools' }).sessions, onTools.sessions, 'a project\'s sources are made once, so its token is cached');
});

test('a coding session on a project that allows workflows gets a token GitHub is asked to give workflows: write', async () => {
  const projects = loadProjects({ WOODSHED_PROJECTS: '[{"name":"app","repo":"acme/app","default":true}]' });
  const github = fakeGitHub();
  const tokens = createProjectTokens({ config: { projects, githubApp: { appId: '1', installationId: '7' } }, privateKey, fetchImpl: github.fetchImpl, now });
  const onApp = tokens.forSession({ project: 'app' });
  assert.deepEqual(onApp.widerPermissions({ workflows: true }), { ...onApp.permissions, workflows: 'write' });
  assert.equal(onApp.permissions.workflows, undefined, 'the ordinary session token still leaves workflows out');

  await onApp.widerSessions({ workflows: true }).token();
  assert.deepEqual(github.asked[0], {
    installation: '7', repositories: ['app'],
    permissions: { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read', checks: 'read', actions: 'write', statuses: 'read', workflows: 'write' },
  });
  await onApp.sessions.token();
  assert.equal(github.asked[1].permissions.workflows, undefined);
  assert.notEqual(onApp.widerSessions({ workflows: true }), onApp.sessions, 'each is minted and cached apart');
});

test('a session\'s wider permissions are built from the settings its project asked for, one source for each set', async () => {
  assert.deepEqual(sessionPermissions(), SESSION_PERMISSIONS);
  assert.deepEqual(sessionPermissions({ workflows: false, projects: false }), SESSION_PERMISSIONS);
  assert.deepEqual(sessionPermissions({ projects: true }), { ...SESSION_PERMISSIONS, organization_projects: 'write' });
  assert.deepEqual(sessionPermissions({ workflows: true, projects: true }), { ...SESSION_PERMISSIONS, workflows: 'write', organization_projects: 'write' });
  assert.equal(SESSION_PERMISSIONS.organization_projects, undefined, 'the ordinary session token leaves project boards out');

  const projects = loadProjects({ WOODSHED_PROJECTS: '[{"name":"app","repo":"acme/app","default":true}]' });
  const github = fakeGitHub();
  const tokens = createProjectTokens({ config: { projects, githubApp: { appId: '1', installationId: '7' } }, privateKey, fetchImpl: github.fetchImpl, now });
  const onApp = tokens.forSession({ project: 'app' });
  assert.deepEqual(onApp.widerPermissions({ projects: true }), { ...onApp.permissions, organization_projects: 'write' });
  await onApp.widerSessions({ projects: true }).token();
  assert.deepEqual(github.asked.at(-1).permissions, { ...SESSION_PERMISSIONS, organization_projects: 'write' });
  await onApp.widerSessions({ workflows: true, projects: true }).token();
  assert.deepEqual(github.asked.at(-1).permissions, { ...SESSION_PERMISSIONS, workflows: 'write', organization_projects: 'write' });
  const sources = [onApp.sessions, onApp.widerSessions({ workflows: true }), onApp.widerSessions({ projects: true }), onApp.widerSessions({ workflows: true, projects: true })];
  assert.equal(new Set(sources).size, 4, 'each set is minted and cached apart');
  assert.equal(tokens.forSession({ project: 'app' }).widerSessions({ projects: true, workflows: true }), sources[3], 'the same set is the same source, whatever order it is asked in');
  assert.equal(onApp.widerSessions({}), onApp.sessions, 'nothing wider asked for: the ordinary source');
});
