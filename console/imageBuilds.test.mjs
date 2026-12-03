// A session's own repo's session image builds (sessionApi.mjs GET /image-builds) through a whole installation, as an
// embedding program passes its `imageBuilds` hook: the project it is asked about is the installation's own resolver's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createInstallation } from './installation.mjs';
import { sessionProjectStrict } from './projects.mjs';

const PROJECTS = [{ name: 'api', repo: 'acme/api', default: true }, { name: 'web', repo: 'acme/web', default: false }];

test('sessionProjectStrict never puts a session on a project it was not started on', () => {
  const config = { projects: PROJECTS };
  assert.equal(sessionProjectStrict(config, { project: 'web', repo: 'acme/web' }).name, 'web');
  assert.equal(sessionProjectStrict(config, { repo: 'ACME/web' }).name, 'web', 'by its repo, from before records named the project');
  assert.equal(sessionProjectStrict(config, {}).name, 'api', 'a record naming neither is on the default');
  assert.equal(sessionProjectStrict(config, { project: 'lib', repo: 'acme/lib' }), null, 'a project removed since');
  assert.equal(sessionProjectStrict(config, { repo: 'acme/lib' }), null, 'a repo removed since');
  assert.equal(sessionProjectStrict(config, { project: 'web', repo: 'acme/lib' }), null, 'a name now on another repo');
  assert.equal(sessionProjectStrict({ repo: 'acme/api' }, { repo: 'acme/api' }).repo, 'acme/api', 'a config made by hand');
});

test('after its repo was removed, a still-active session is told nothing, never the default repo\'s builds', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-builds-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  // The console restarted with acme/lib gone from its projects; lib's session is still running with its token.
  const store = {
    state: {
      sessions: [
        { id: '0a1b2c3d', kind: 'task', status: 'running', token: 'lib-token', project: 'lib', repo: 'acme/lib', startedBy: 'ana' },
        { id: '1b2c3d4e', kind: 'task', status: 'running', token: 'web-token', project: 'web', repo: 'acme/web', startedBy: 'ana' },
      ],
    },
    save() {},
  };
  const asked = [];
  const installation = await createInstallation({
    config: {
      host: '127.0.0.1', publicUrl: 'https://console.example', extraHosts: [], repo: 'acme/api', projects: PROJECTS, label: 'woodshed',
      maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 }, appDomain: 'woodshed.example', launcher: { kind: 'docker' }, localLogin: 'local',
      stateDir, sessionEnv: {}, sessionApi: { host: '127.0.0.1' },
    },
    store, provider: { name: 'test', launcher: {} },
    imageBuilds: async ({ repo }) => { asked.push(repo); return { repo, latest: { id: 'b-1', state: 'pushed' } }; },
  });
  const server = http.createServer((req, res) => { installation.sessionApi(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const get = async (token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/image-builds`, { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json() };
  };

  const removed = await get('lib-token');
  assert.equal(removed.status, 404);
  assert.match(removed.body.error, /no longer one of the console's/);
  const web = await get('web-token');
  assert.equal(web.status, 200);
  assert.equal(web.body.repo, 'acme/web');
  assert.deepEqual(asked, ['acme/web'], 'the hook was never asked about the default repo for the removed one');
});
