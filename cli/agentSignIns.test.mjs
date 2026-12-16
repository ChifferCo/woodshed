import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createCliSignIn } from '../console/cliSignIn.mjs';
import { cliMayCall } from '../console/cliSessions.mjs';
import { createProjectAccess } from '../console/projectAccess.mjs';
import { createHandler } from '../console/server.mjs';
import { createUserSettings } from '../console/userSettings.mjs';
import { createViewPrefs } from '../console/viewPrefs.mjs';
import { commandFor, readSignInFile, shownFile, signInFile, tokenFromRecord } from './agentSignIns.mjs';
import { createCredentials } from './credentials.mjs';
import { EXIT, main } from './woodshed.mjs';

const GROK_MARKER = 'GROKSECRETMARKER0123456789';
const OPENCODE_MARKER = 'OPENCODESECRETMARKER0123456789';
const GROK_LOGIN = { default: { key: GROK_MARKER, refresh: `${GROK_MARKER}-refresh` } };
const OPENCODE_LOGIN = { anthropic: { type: 'api', key: OPENCODE_MARKER } };
const CODEX_MARKER = 'CODEXSECRETMARKER0123456789';
const CODEX_LOGIN = { auth_mode: 'chatgpt', tokens: { access_token: CODEX_MARKER, refresh_token: `${CODEX_MARKER}-refresh`, account_id: 'acct' } };

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// A console's real handler, command line sign-in and My settings over an in-memory secret store, with two people on it.
// The command line is signed in as mia-dev, in a home of the test's own holding made-up sign-in files.
// `standIn(method, pathname, init)`: a Response in place of the console's own answer, for a gateway or another console.
async function consoleFor(t, { standIn = () => null } = {}) {
  const store = { state: { people: { 'mia-dev': { claudeTokenAt: '2026-11-01T00:00:00.000Z' }, 'ola-dev': {} } }, save() {} };
  const saved = new Map();
  const secrets = {
    read: async (name) => saved.get(name) ?? null, save: async (name, value) => { saved.set(name, value); },
    remove: async (name) => { saved.delete(name); }, configured: () => true,
  };
  const userSettings = createUserSettings({ store, secrets });
  const cli = createCliSignIn({ store: { state: {}, save() {} } });
  const projects = [{ name: 'app', repo: 'acme/app', default: true }];
  const auth = { enabled: () => true, available: () => true, sessionFor: async () => null, canWrite: async () => true };
  const config = { host: '127.0.0.1', publicUrl: 'http://pending', extraHosts: [], repo: 'acme/app', projects, label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const viewPrefs = createViewPrefs(store);
  const projectAccess = createProjectAccess({ config, githubFor: () => auth, viewPrefs });
  const handle = createHandler({ config, fleet: { sessions: () => [], find: () => null }, auth, cli, userSettings, projectAccess, viewPrefs });
  const server = http.createServer((req, res) => { handle(req, res); });
  const port = await listen(server);
  t.after(() => server.close());
  const origin = `http://localhost:${port}`;
  config.publicUrl = origin;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-cli-signin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const credentials = createCredentials({ platform: 'test', dir: path.join(dir, 'woodshed') });
  const asked = [];
  // `env`: more of the environment (a PATH holding stand-in agents); `ask` and `spawn` as main takes them.
  const run = async (args, { env: more = {}, ask, spawn, signals, exit, terminal = false, platform = 'test' } = {}) => {
    let out = '';
    let err = '';
    const code = await main(args, {
      env: { XDG_CONFIG_HOME: dir, ...more }, home, ask: ask ?? (async () => null), spawn, signals, exit, terminal, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
      sleep: async () => {}, hostname: 'mia-laptop', platform, credentials,
      fetch: (url, init) => {
        asked.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
        return standIn(init?.method ?? 'GET', new URL(url).pathname, init) ?? fetch(url, init);
      },
      openBrowser: (url) => { cli.decide({ code: new URL(url).searchParams.get('code'), login: 'mia-dev', approve: true }); },
    });
    assert.doesNotMatch(out + err, new RegExp(`${GROK_MARKER}|${OPENCODE_MARKER}|${CODEX_MARKER}`), 'never prints the file\'s content');
    return { code, out, err, lines: out.trim().split('\n').filter(Boolean).map((l) => (l.startsWith('{') ? JSON.parse(l) : l)) };
  };
  const signed = await run(['login', '--console', origin]);
  assert.equal(signed.code, EXIT.done, signed.err);
  asked.length = 0;
  const write = (rel, text) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o600 });
  };
  const token = credentials.storeFor(JSON.parse(fs.readFileSync(path.join(dir, 'woodshed', 'cli.json'), 'utf8')).consoles[origin].store).read(origin);
  return { origin, run, asked, saved, home, write, userSettings, token, dir };
}

// Each log line the console writes while `fn` runs, as its text and fields.
async function logged(fn) {
  const lines = [];
  const was = console.log;
  console.log = (...args) => { lines.push(args); };
  try {
    await fn();
  } finally {
    console.log = was;
  }
  return lines;
}

test('sign-in push saves this computer\'s file as the token\'s own person\'s sign-in, and nobody else\'s', async (t) => {
  const c = await consoleFor(t);
  c.write('.grok/auth.json', `${JSON.stringify(GROK_LOGIN, null, 2)}\n`);
  c.write('.local/share/opencode/auth.json', JSON.stringify(OPENCODE_LOGIN));
  let grok;
  const log = await logged(async () => { grok = await c.run(['sign-in', 'push', 'grok', '--console', c.origin]); });
  assert.equal(grok.code, EXIT.done, grok.err);
  assert.equal(grok.out, `Saved your Grok Build sign-in on ${c.origin}, from ${path.join('~', '.grok', 'auth.json')}. Your next Grok Build session uses it.\n`);
  assert.deepEqual(c.asked, ['GET /api/cli/me', 'POST /api/my/agent-auth/grok']);
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), JSON.stringify(GROK_LOGIN), 'saved as compact JSON, as My settings saves it');
  assert.deepEqual([...c.saved.keys()].filter((name) => name.startsWith('users/ola-dev/')), [], 'never another person\'s');
  assert.equal(c.userSettings.view('mia-dev').agentAuth.grok.set, true);
  assert.equal(c.userSettings.view('ola-dev').agentAuth.grok.set, false);
  const call = log.find(([text]) => text === 'cliSessions: call');
  assert.equal(call?.[1].login, 'mia-dev');
  assert.equal(call?.[1].path, '/api/my/agent-auth/grok');
  assert.ok(log.some(([text, fields]) => text === 'userSettings: Grok Build sign-in saved' && fields.login === 'mia-dev'));
  assert.doesNotMatch(JSON.stringify(log), new RegExp(GROK_MARKER), 'the console logs no value either');

  const opencode = await c.run(['sign-in', 'push', 'opencode', '--json', '--console', c.origin]);
  assert.equal(opencode.code, EXIT.done, opencode.err);
  const [entry] = opencode.lines;
  assert.deepEqual({ ...entry, savedAt: typeof entry.savedAt }, {
    event: 'sign-in', agent: 'opencode', file: path.join(c.home, '.local', 'share', 'opencode', 'auth.json'), console: c.origin,
    saved: true, replaced: false, savedAt: 'string',
  });
  assert.equal(c.saved.get('users/mia-dev/opencode-auth'), JSON.stringify(OPENCODE_LOGIN));
});

test('sign-in push replaces a saved sign-in only with --replace', async (t) => {
  const c = await consoleFor(t);
  c.write('.grok/auth.json', JSON.stringify(GROK_LOGIN));
  await c.userSettings.setAgentAuth('mia-dev', 'grok', 'xai-0123456789abcdefghij');
  const kept = await c.run(['sign-in', 'push', 'grok', '--console', c.origin]);
  assert.equal(kept.code, EXIT.refused);
  assert.match(kept.err, /has a Grok Build sign-in of yours saved already\. Nothing was sent: add --replace/);
  assert.ok(!c.asked.includes('POST /api/my/agent-auth/grok'));
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), 'xai-0123456789abcdefghij');

  const replaced = await c.run(['sign-in', 'push', 'grok', '--replace', '--console', c.origin]);
  assert.equal(replaced.code, EXIT.done, replaced.err);
  assert.match(replaced.out, /^Replaced your Grok Build sign-in/);
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), JSON.stringify(GROK_LOGIN));
});

test('sign-in push refuses a malformed or missing file here, and sends nothing', async (t) => {
  const c = await consoleFor(t);
  c.write('.grok/auth.json', `{"default": "${GROK_MARKER}"}`);
  const bad = await c.run(['sign-in', 'push', 'grok', '--console', c.origin]);
  assert.equal(bad.code, EXIT.refused);
  assert.match(bad.err, new RegExp(`${escaped(path.join('~', '.grok', 'auth.json'))} is not a Grok Build sign-in: that is not a Grok Build auth\\.json: run grok login, then paste ~/\\.grok/auth\\.json\\. Nothing was sent\\.`));
  c.write('.local/share/opencode/auth.json', `not json ${OPENCODE_MARKER}`);
  const badJson = await c.run(['sign-in', 'push', 'opencode', '--json', '--console', c.origin]);
  assert.equal(badJson.code, EXIT.refused);
  assert.equal(badJson.lines[0].status, 'refused');
  assert.deepEqual(c.asked, [], 'not even asked who is signed in');

  fs.rmSync(path.join(c.home, '.grok'), { recursive: true });
  const missing = await c.run(['sign-in', 'push', 'grok', '--console', c.origin]);
  assert.equal(missing.code, EXIT.waiting);
  assert.match(missing.err, new RegExp(`No Grok Build sign-in on this computer: ${escaped(path.join('~', '.grok', 'auth.json'))} is not there\\. Run grok login first\\.`));
  assert.deepEqual(c.saved.size, 0);
});

test('the command line\'s token reaches the sign-in save alone: never its removal, and never from a page', async (t) => {
  assert.ok(cliMayCall('POST', '/api/my/agent-auth/grok'));
  assert.ok(cliMayCall('POST', '/api/my/agent-auth/opencode'));
  assert.ok(cliMayCall('POST', '/api/my/codex-auth'));
  assert.ok(cliMayCall('POST', '/api/my/claude-token'));
  assert.ok(cliMayCall('POST', '/api/my/agent-auth/antigravity'));
  for (const [method, pathname] of [['POST', '/api/my/agent-auth/grok/remove'], ['POST', '/api/my/agent-auth/claude'], ['GET', '/api/my/agent-auth/grok'], ['POST', '/api/my/codex-auth/remove'], ['GET', '/api/my/codex-auth'], ['POST', '/api/my/claude-token/remove']]) {
    assert.equal(cliMayCall(method, pathname), false, `${method} ${pathname}`);
  }
  const c = await consoleFor(t);
  await c.userSettings.setAgentAuth('mia-dev', 'grok', 'xai-0123456789abcdefghij');
  const post = (pathname, headers = {}) => fetch(`${c.origin}${pathname}`, {
    method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ value: 'xai-abcdefghij0123456789' }),
  });
  const removed = await post('/api/my/agent-auth/grok/remove');
  assert.equal(removed.status, 403);
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), 'xai-0123456789abcdefghij');
  const fromPage = await post('/api/my/agent-auth/grok', { origin: c.origin });
  assert.equal(fromPage.status, 403);
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), 'xai-0123456789abcdefghij');
  // The answer says whether one is saved, and never the page's whole view or the value.
  const ok = await post('/api/my/agent-auth/grok');
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(Object.keys(body).sort(), ['agent', 'savedAt', 'set']);
  assert.equal(body.set, true);
  // The console's own check, as the page's: a value that is not a sign-in is refused with its words.
  const refused = await fetch(`${c.origin}/api/my/agent-auth/opencode`, {
    method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ value: 'nope' }),
  });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /paste the contents of ~\/\.local\/share\/opencode\/auth\.json/);

  // The Codex save: the same rules, with My settings' own check.
  const codex = (pathname, value, headers = {}) => fetch(`${c.origin}${pathname}`, {
    method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ value }),
  });
  const saved = await codex('/api/my/codex-auth', JSON.stringify(CODEX_LOGIN));
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.deepEqual(Object.keys(savedBody).sort(), ['agent', 'savedAt', 'set']);
  assert.deepEqual([savedBody.agent, savedBody.set], ['codex', true]);
  assert.equal((await codex('/api/my/codex-auth/remove', '')).status, 403);
  assert.equal((await codex('/api/my/codex-auth', 'sk-other', { origin: c.origin })).status, 403);
  assert.equal(c.saved.get('users/mia-dev/codex-auth'), JSON.stringify(CODEX_LOGIN));
  assert.equal((await codex('/api/my/codex-auth', 'nope')).status, 409);
});

test('each agent\'s file is where the agent keeps it', () => {
  const home = path.join(path.sep, 'home', 'mia');
  assert.equal(signInFile('grok', { env: {}, home }), path.join(home, '.grok', 'auth.json'));
  assert.equal(signInFile('grok', { env: { GROK_HOME: path.join(path.sep, 'g') }, home }), path.join(path.sep, 'g', 'auth.json'));
  assert.equal(signInFile('grok', { env: { GROK_HOME: path.join(path.sep, 'g'), GROK_AUTH_PATH: path.join(path.sep, 'a.json') }, home }), path.join(path.sep, 'a.json'));
  assert.equal(signInFile('grok', { env: { GROK_HOME: '' }, home }), path.join(home, '.grok', 'auth.json'), 'an empty one is unset, as grok reads it');
  assert.equal(signInFile('opencode', { env: {}, home }), path.join(home, '.local', 'share', 'opencode', 'auth.json'));
  assert.equal(signInFile('opencode', { env: { XDG_DATA_HOME: path.join(path.sep, 'd') }, home }), path.join(path.sep, 'd', 'opencode', 'auth.json'));
  assert.equal(shownFile(path.join(home, '.grok', 'auth.json'), home), path.join('~', '.grok', 'auth.json'));
  assert.equal(shownFile(path.join(path.sep, 'd', 'x'), home), path.join(path.sep, 'd', 'x'));
  assert.deepEqual(readSignInFile('grok', { env: {}, home: path.join(os.tmpdir(), 'woodshed-no-such-home') }).found, false);
});

// A gateway, or a console other than Woodshed's, that answers the save with what it was sent: the command line says only
// its own words for the status, so none of the sign-in reaches the output, in text or in --json, however short it is.
test('sign-in push never repeats anything of the console\'s answer, so an echoed sign-in is never shown', async (t) => {
  let answer = null;
  const standIn = (method, pathname, init) => {
    if (method !== 'POST' || !pathname.startsWith('/api/my/agent-auth/') || !answer) return null;
    const { value } = JSON.parse(init.body);
    const [status, body] = answer(value);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const c = await consoleFor(t);
  const echoing = await consoleFor(t, { standIn });
  // A short key, shorter than any run a check of the echo would look for, and a login.
  const SHORT = 'xai-shortkey12';
  echoing.write('.grok/auth.json', SHORT);
  echoing.write('.local/share/opencode/auth.json', JSON.stringify(OPENCODE_LOGIN));
  const never = (out, ...values) => {
    for (const v of values) assert.ok(!(out.out + out.err).includes(v), `${v.slice(0, 6)}… is never shown`);
  };
  const statuses = [[400, 'refused it (400). Its log says why; or save it on My settings.', EXIT.refused],
    [409, 'refused it (409). Its log says why; or save it on My settings.', EXIT.refused],
    [403, 'did not take it (403): a console from before the command line could save a sign-in. Save it on My settings.', EXIT.refused],
    [413, 'refused it (413): it is larger than the console takes. Save it on My settings.', EXIT.refused],
    [502, 'answered 502. Try again, or save it on My settings.', EXIT.failed]];
  for (const [status, words, code] of statuses) {
    // The key's part after `xai-`: shorter than a run a check of the echo would look for, and not the whole value.
    answer = (value) => [status, { error: `no: ${value.startsWith('xai-') ? value.slice(4) : value} \u001b[0m` }];
    const text = await echoing.run(['sign-in', 'push', 'grok', '--console', echoing.origin]);
    assert.equal(text.code, code, String(status));
    assert.equal(text.err.trim(), `woodshed: ${echoing.origin} ${words}`);
    never(text, SHORT.slice(4));
    const json = await echoing.run(['sign-in', 'push', 'opencode', '--json', '--console', echoing.origin]);
    assert.equal(json.code, code, `${status} --json`);
    assert.ok(JSON.stringify(json.lines).includes(words.replace(/\.$/, '')), `${status} --json says the command's words`);
    never(json, JSON.stringify(OPENCODE_LOGIN), OPENCODE_MARKER);
  }
  // A success that echoes it: savedAt is a timestamp or nothing.
  answer = (value) => [200, { agent: 'grok', set: true, savedAt: value }];
  const echoedOk = await echoing.run(['sign-in', 'push', 'grok', '--json', '--console', echoing.origin]);
  assert.equal(echoedOk.code, EXIT.done);
  assert.equal(echoedOk.lines[0].savedAt, null);
  never(echoedOk, SHORT);
  assert.equal(c.saved.size, 0);
});

// Stand-ins for each agent's own login, as small programs on a PATH of the test's own: each checks it was pointed at a
// folder of its own, writes there what the real one saves, and leaves where that folder was for the test to look at.
// `how`: 'ok', 'fail' (the login exits 1) or 'nothing' (it exits 0 having saved nothing).
function standInAgents(dir, how = 'ok') {
  const bin = path.join(dir, `bin-${how}`);
  const seen = path.join(dir, `seen-${how}`);
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(seen, { recursive: true });
  const write = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nset -e\n${body}\n`, { mode: 0o755 });
  const end = how === 'fail' ? 'echo "login refused" >&2; exit 1' : '';
  const save = (file, value) => (how === 'ok' ? `printf '%s' '${JSON.stringify(value)}' > "${file}"` : ':');
  write('codex', `[ "$1" = login ] || exit 9
grep -q 'cli_auth_credentials_store = "file"' "$CODEX_HOME/config.toml"
echo "$CODEX_HOME" > "${seen}/codex"
echo "Successfully logged in"
${end}
${save('$CODEX_HOME/auth.json', CODEX_LOGIN)}`);
  write('grok', `[ "$1" = login ] || exit 9
[ -z "$GROK_AUTH_PATH" ]
echo "$GROK_HOME" > "${seen}/grok"
${end}
${save('$GROK_HOME/auth.json', GROK_LOGIN)}`);
  write('opencode', `[ "$1 $2" = "auth login" ] || exit 9
echo "$XDG_DATA_HOME" > "${seen}/opencode"
mkdir -p "$XDG_DATA_HOME/opencode"
${end}
${save('$XDG_DATA_HOME/opencode/auth.json', OPENCODE_LOGIN)}`);
  const folder = (id) => fs.readFileSync(path.join(seen, id), 'utf8').trim();
  return { PATH: `${bin}:/usr/bin:/bin`, folder };
}

test('sign-in <agent> runs the agent\'s own login in a folder of its own, saves what it made, and keeps nothing', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t);
  const agentsOk = standInAgents(c.dir);
  // The person's own logins on this computer: never read, sent or changed.
  c.write('.codex/auth.json', '{"tokens":{"access_token":"the-laptop-own"}}');
  c.write('.grok/auth.json', '{"the-laptop":"own"}');
  const codex = await c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH: agentsOk.PATH, GROK_AUTH_PATH: path.join(c.home, '.grok', 'auth.json') } });
  assert.equal(codex.code, EXIT.done, codex.err);
  assert.equal(codex.out, `Signing ${c.origin} in to Codex with a login of its own. Your own Codex login on this computer is not touched.\nSaved your Codex sign-in on ${c.origin}. Nothing of it was kept on this computer.\n`);
  assert.deepEqual(c.asked, ['GET /api/cli/me', 'POST /api/my/codex-auth']);
  assert.equal(c.saved.get('users/mia-dev/codex-auth'), JSON.stringify(CODEX_LOGIN));
  assert.deepEqual([...c.saved.keys()].filter((name) => name.startsWith('users/ola-dev/')), [], 'never another person\'s');
  const folder = agentsOk.folder('codex');
  assert.ok(folder.startsWith(path.join(c.home, '.woodshed', 'sign-in-codex-')), 'a folder of its own, not the agent\'s own home');
  assert.equal((fs.statSync(path.dirname(folder)).mode & 0o777), 0o700);
  assert.equal(fs.existsSync(folder), false, 'deleted once sent');
  assert.equal(fs.readFileSync(path.join(c.home, '.codex', 'auth.json'), 'utf8'), '{"tokens":{"access_token":"the-laptop-own"}}');

  c.asked.length = 0;
  const again = await c.run(['sign-in', 'codex', '--json', '--console', c.origin], { env: { PATH: agentsOk.PATH } });
  assert.equal(again.code, EXIT.done, again.err);
  const [entry] = again.lines;
  assert.deepEqual({ ...entry, savedAt: typeof entry.savedAt }, { event: 'sign-in', agent: 'codex', console: c.origin, saved: true, replaced: true, savedAt: 'string', separateLogin: true });
  assert.equal(again.lines.length, 1, '--json prints its own line alone: the login\'s output goes to stderr');

  const grok = await c.run(['sign-in', 'grok', '--console', c.origin], { env: { PATH: agentsOk.PATH, GROK_AUTH_PATH: path.join(c.home, '.grok', 'auth.json') } });
  assert.equal(grok.code, EXIT.done, grok.err);
  assert.equal(c.saved.get('users/mia-dev/grok-auth'), JSON.stringify(GROK_LOGIN), 'the folder\'s login, not the one GROK_AUTH_PATH names');
  assert.equal(fs.readFileSync(path.join(c.home, '.grok', 'auth.json'), 'utf8'), '{"the-laptop":"own"}');
  assert.equal(fs.existsSync(agentsOk.folder('grok')), false);

  const opencode = await c.run(['sign-in', 'opencode', '--console', c.origin], { env: { PATH: agentsOk.PATH } });
  assert.equal(opencode.code, EXIT.done, opencode.err);
  assert.equal(c.saved.get('users/mia-dev/opencode-auth'), JSON.stringify(OPENCODE_LOGIN));
  assert.equal(fs.existsSync(agentsOk.folder('opencode')), false);
});

test('sign-in <agent> sends nothing when the login fails or saves nothing, and still deletes the folder', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t);
  for (const how of ['fail', 'nothing']) {
    const stand = standInAgents(c.dir, how);
    c.asked.length = 0;
    const out = await c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH: stand.PATH } });
    assert.equal(out.code, how === 'fail' ? EXIT.waiting : EXIT.failed, `${how}: ${out.err}`);
    assert.match(out.err, how === 'fail' ? /Codex's sign-in did not finish \(exit 1\)\. Nothing was sent\./ : /saved no sign-in where it was asked to\. Nothing was sent\./);
    assert.deepEqual(c.asked, ['GET /api/cli/me'], how);
    assert.equal(fs.existsSync(stand.folder('codex')), false, `${how}: the folder is deleted`);
  }
  assert.equal(c.saved.has('users/mia-dev/codex-auth'), false);
});

test('sign-in <agent> installs a missing agent only after a yes, with the command shown first', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t);
  const empty = path.join(c.dir, 'empty-bin');
  fs.mkdirSync(empty);
  const PATH = `${empty}:/usr/bin:/bin`;
  const install = 'curl -fsSL https://chatgpt.com/codex/install.sh | sh';

  // No terminal to ask on: the command to run, and nothing done.
  const none = await c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH } });
  assert.equal(none.code, EXIT.waiting);
  assert.equal(none.err.trim(), `woodshed: Codex is not installed on this computer. Install it with:\n  ${install}\nthen run this again.`);
  assert.deepEqual(c.asked, ['GET /api/cli/me'], 'nothing sent');

  // A no.
  const questions = [];
  const no = await c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH }, ask: async (q) => { questions.push(q); return false; } });
  assert.equal(no.code, EXIT.waiting);
  assert.match(no.err, /not installed on this computer, and nothing was installed/);
  assert.equal(questions[0], `Codex is not installed on this computer. Install it with its maker's installer?\n  ${install}\n[y/N] `);

  // A yes: the maker's installer runs (here, a stand-in that puts codex on the PATH), then the login.
  const stand = standInAgents(c.dir);
  const ran = [];
  const { spawn } = await import('node:child_process');
  const fakeSpawn = (file, args, opts) => {
    ran.push([file, ...args]);
    if (file === 'sh' && args[1] === install) return spawn('sh', ['-c', `cp ${path.join(path.dirname(stand.PATH.split(':')[0]), 'bin-ok', 'codex')} ${empty}/codex`], opts);
    return spawn(file, args, opts);
  };
  const yes = await c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH }, ask: async () => true, spawn: fakeSpawn });
  assert.equal(yes.code, EXIT.done, yes.err);
  assert.deepEqual(ran, [['sh', '-c', install], [path.join(empty, 'codex'), 'login']]);
  assert.equal(c.saved.get('users/mia-dev/codex-auth'), JSON.stringify(CODEX_LOGIN));
});

test('sign-in <agent> asks the console first: signed out, or a console that does not run the agent, runs nothing here', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t, { standIn: (method, pathname) => (pathname === '/api/cli/me' ? new Response(JSON.stringify({ login: 'mia-dev', sessionSignIns: { claude: true, codex: true } }), { status: 200, headers: { 'content-type': 'application/json' } }) : null) });
  const stand = standInAgents(c.dir);
  const grok = await c.run(['sign-in', 'grok', '--console', c.origin], { env: { PATH: stand.PATH } });
  assert.equal(grok.code, EXIT.refused);
  assert.match(grok.err, /does not run Grok Build sessions\. Nothing was sent\./);
  assert.equal(fs.existsSync(path.join(c.dir, 'seen-ok', 'grok')), false, 'the login never ran');
  const usage = await c.run(['sign-in', 'codex', 'extra', '--console', c.origin]);
  assert.equal(usage.code, EXIT.failed);
  assert.match(usage.err, /usage: woodshed sign-in <claude\|codex\|grok\|opencode\|antigravity>/);
});

test('a program is started by itself, never through a shell: on Windows a script is refused, and says why', () => {
  assert.deepEqual(commandFor('C:\\tools\\codex.exe', ['login'], { platform: 'win32' }), { file: 'C:\\tools\\codex.exe', args: ['login'] });
  for (const script of ['C:\\Users\\mia\\AppData\\Roaming\\npm\\codex.cmd', 'C:\\x&calc\\grok.BAT', 'C:\\tools\\opencode.ps1']) {
    assert.match(commandFor(script, ['login'], { platform: 'win32' }).refused, /is a script \(an install with npm\), which this command does not start/, script);
  }
  assert.deepEqual(commandFor('/usr/local/bin/codex', ['login'], { platform: 'linux' }), { file: '/usr/local/bin/codex', args: ['login'] });
});

test('sign-in <agent> removes its folder when stopped mid-login with Ctrl-C', { skip: process.platform === 'win32' }, async (t) => {
  const { EventEmitter } = await import('node:events');
  const c = await consoleFor(t);
  const bin = path.join(c.dir, 'bin-slow');
  const seen = path.join(c.dir, 'seen-slow');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\necho "$CODEX_HOME" > "${seen}"\nsleep 1\nprintf '{}' > "$CODEX_HOME/auth.json" 2>/dev/null || exit 1\n`, { mode: 0o755 });
  const signals = new EventEmitter();
  const exits = [];
  const ran = c.run(['sign-in', 'codex', '--console', c.origin], { env: { PATH: `${bin}:/usr/bin:/bin` }, signals, exit: (code) => { exits.push(code); } });
  while (!fs.existsSync(seen)) await new Promise((r) => setTimeout(r, 20));
  const folder = fs.readFileSync(seen, 'utf8').trim();
  assert.equal(fs.existsSync(folder), true, 'the login is running in it');
  signals.emit('SIGINT');
  assert.equal(fs.existsSync(folder), false, 'removed at once');
  assert.deepEqual(exits, [130]);
  const out = await ran;
  assert.notEqual(out.code, EXIT.done);
  assert.equal(c.saved.has('users/mia-dev/codex-auth'), false, 'nothing sent');
  assert.equal(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM'), 0, 'its handlers are gone once it ends');
});

test('sign-in claude runs setup-token in a recorded terminal and saves the token it printed, wrapped or not', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t);
  const bin = path.join(c.dir, 'bin-claude');
  fs.mkdirSync(bin);
  const TOKEN = `sk-ant-oat01-${'A1b2_C3d-'.repeat(10)}AA`;
  // As Claude Code draws it: colours, and the token broken across two lines with a cursor move, then a closing line.
  const half = TOKEN.length >> 1;
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
[ "$1" = setup-token ] || exit 9
printf 'Welcome to Claude Code\\r\\n\\033[32m✓\\033[0m Long-lived authentication token created:\\r\\n\\033[1m${TOKEN.slice(0, half)}\\r\\n\\033[2C${TOKEN.slice(half)}\\033[0m\\r\\n\\r\\nStore this token securely.\\r\\n'
`, { mode: 0o755 });
  // Off a terminal (output redirected, a pipe, an agent's capture): refused before anything runs.
  const piped = await c.run(['sign-in', 'claude', '--console', c.origin], { env: { PATH: `${bin}:/usr/bin:/bin` } });
  assert.equal(piped.code, EXIT.waiting);
  assert.match(piped.err, /runs in a terminal only, with nothing redirected/);
  assert.equal(c.saved.has('users/mia-dev/claude-token'), false);
  c.asked.length = 0;
  const out = await c.run(['sign-in', 'claude', '--console', c.origin], { env: { PATH: `${bin}:/usr/bin:/bin` }, terminal: true });
  assert.equal(out.code, EXIT.done, out.err);
  for (const piece of [TOKEN.slice(13, 30), TOKEN.slice(half, half + 17), TOKEN.slice(-12)]) {
    assert.ok(!out.out.includes(piece) && !out.err.includes(piece), `no piece of the token in what the command printed (${piece.slice(0, 4)}…)`);
  }
  assert.deepEqual(c.asked, ['GET /api/cli/me', 'POST /api/my/claude-token']);
  assert.equal(c.saved.get('users/mia-dev/claude-token'), TOKEN);
  assert.deepEqual(fs.readdirSync(path.join(c.home, '.woodshed')), [], 'the recording is deleted with its folder');

  // A setup-token that printed none: nothing sent.
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "Sign-in cancelled"\n', { mode: 0o755 });
  c.asked.length = 0;
  const none = await c.run(['sign-in', 'claude', '--console', c.origin], { env: { PATH: `${bin}:/usr/bin:/bin` }, terminal: true });
  assert.equal(none.code, EXIT.failed);
  assert.match(none.err, /saved no sign-in where it was asked to\. Nothing was sent\./);
  assert.deepEqual(c.asked, ['GET /api/cli/me']);
});

test('the Claude token is read from the record however it was drawn', () => {
  const TOKEN = `sk-ant-oat01-${'x'.repeat(90)}`;
  assert.equal(tokenFromRecord(`\u001b]8;;https://a\u0007link\u001b]8;;\u0007 ${TOKEN.slice(0, 40)}\u001b[1C${TOKEN.slice(40)}\r\n`), TOKEN);
  assert.equal(tokenFromRecord(`${TOKEN.slice(0, 50)}\r\n    ${TOKEN.slice(50)}\r\n\r\nStore this token securely.`), TOKEN, 'a wrap indented with spaces');
  assert.equal(tokenFromRecord(`${TOKEN}\r\n\r\nStore it`), TOKEN, 'the blank line after it ends it');
  assert.equal(tokenFromRecord('no token here'), null);
  assert.equal(tokenFromRecord('sk-ant-oat01-short'), null, 'a cut-off token is none');
});

test('sign-in antigravity runs agy with its home in a folder of its own and file storage, and saves the login it kept', { skip: process.platform === 'win32' }, async (t) => {
  const c = await consoleFor(t);
  const bin = path.join(c.dir, 'bin-agy');
  fs.mkdirSync(bin);
  const LOGIN = { token: { access_token: 'ya29.made-up', token_type: 'Bearer', refresh_token: '1//made-up-refresh', expiry: '2026-12-01T00:00:00Z' }, auth_method: 'consumer', id_token_email: 'someone@example.test' };
  fs.writeFileSync(path.join(bin, 'agy'), `#!/bin/sh
set -e
[ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = true ]
echo "$HOME" > "${c.dir}/agy-home"
mkdir -p "$HOME/.gemini/antigravity-cli"
printf '%s' '${JSON.stringify(LOGIN)}' > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"
`, { mode: 0o755 });
  const out = await c.run(['sign-in', 'antigravity', '--console', c.origin], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: c.home } });
  assert.equal(out.code, EXIT.done, out.err);
  assert.match(out.out, /choose Google OAuth, sign in with your personal Google account in the browser, then type \/exit/);
  assert.deepEqual(c.asked, ['GET /api/cli/me', 'POST /api/my/agent-auth/antigravity']);
  assert.equal(c.saved.get('users/mia-dev/antigravity-auth'), JSON.stringify(LOGIN));
  const home = fs.readFileSync(path.join(c.dir, 'agy-home'), 'utf8').trim();
  assert.ok(home.startsWith(path.join(c.home, '.woodshed', 'sign-in-antigravity-')), 'a home of its own, never the person\'s');
  assert.equal(fs.existsSync(home), false);
});

test('sign-in claude is refused on Windows, which has no script, before anything runs', async (t) => {
  const c = await consoleFor(t);
  // A Windows CLI keeps its sign-in under LOCALAPPDATA: the same folder as the one signed in above.
  const out = await c.run(['sign-in', 'claude', '--console', c.origin], { env: { PATH: '/nowhere', LOCALAPPDATA: c.dir }, terminal: true, platform: 'win32' });
  assert.equal(out.code, EXIT.waiting);
  assert.match(out.err, /runs on a Mac or Linux\. On Windows, sign in by hand on My settings/);
  assert.deepEqual(c.asked, ['GET /api/cli/me']);
});
