// `woodshed-session todo add --for <login>` through a whole installation (installation.mjs), so its wiring of the People
// list (peopleSpelling) is the real one, and not a test's stand-in.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createInstallation } from '../installation.mjs';
import { newStartToken, peopleSpelling, startTokenHash } from '../sessionStarts.mjs';
import { createMembers } from '../members.mjs';

test('peopleSpelling gives People\'s spelling, null for someone not on it, and the handle as typed with no list', () => {
  const members = createMembers({ store: { state: { members: { 'Mia-Dev': {}, ana: {} } }, save() {} } });
  assert.equal(peopleSpelling(members)('mia-dev'), 'Mia-Dev');
  assert.equal(peopleSpelling(members)('nobody'), null);
  assert.equal(peopleSpelling(null)('Whoever'), 'Whoever');
});

test('a session\'s todo for another member, through the installation\'s session API, goes to them as People spells them while their Todos are on', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-todos-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const token = newStartToken();
  // A private session of ana's on the default project, which carries no project of its own.
  const store = {
    state: {
      sessions: [{ id: '0a1b2c3d', kind: 'task', status: 'running', token: 'statusd-token', owner: 'ana', startTokenHash: startTokenHash(token) }],
      members: { ana: {}, 'Mia-Dev': {}, sam: {} },
      // Todos switches on My settings (viewPrefs.mjs): ana's and Mia's on, sam's off as it is by default.
      viewPrefs: { ana: { todos: true }, 'Mia-Dev': { todos: true } },
    },
    save() {},
  };
  const installation = await createInstallation({
    config: {
      host: '127.0.0.1', publicUrl: 'https://console.example', extraHosts: [], repo: 'acme/api', label: 'woodshed',
      maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 }, launcher: { kind: 'docker' }, localLogin: 'local',
      stateDir, sessionEnv: {}, sessionApi: { host: '127.0.0.1' },
    },
    store, provider: { name: 'test', launcher: {} },
  });
  const server = http.createServer((req, res) => { installation.sessionApi(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/todos`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.json() };
  };

  const forMia = await post({ title: 'Review the export', owner: 'mia-dev' });
  assert.equal(forMia.status, 201, JSON.stringify(forMia.body));
  assert.equal(forMia.body.todo.owner, 'Mia-Dev');
  assert.equal(forMia.body.todo.project, 'api', 'a session on the default project names it');
  const stranger = await post({ title: 'x', owner: 'nobody-here' });
  assert.equal(stranger.status, 400);
  assert.match(stranger.body.error, /not on this console's People list/);
  assert.equal((await post({ title: 'Mine' })).body.todo.owner, 'ana');
  const off = await post({ title: 'For sam', owner: 'sam' });
  assert.equal(off.status, 409, 'the installation\'s own switches are read');
  assert.equal(off.body.error, '@sam has Todos off: they turn them on in My settings');
});
