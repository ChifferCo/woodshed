import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createCliSignIn } from '../console/cliSignIn.mjs';
import { createConsoleSettings } from '../console/consoleSettings.mjs';
import { createMembers } from '../console/members.mjs';
import { createProjectAccess } from '../console/projectAccess.mjs';
import { createHandler } from '../console/server.mjs';
import { createUserSettings } from '../console/userSettings.mjs';
import { createViewPrefs } from '../console/viewPrefs.mjs';
import { CONFIG_KEYS } from './config.mjs';
import { createCredentials } from './credentials.mjs';
import { EXIT, main } from './woodshed.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// A console's real handler, command line sign-in and My settings (userSettings.mjs) over a secret store that keeps
// nothing. mia-dev has a Claude token saved and GitHub connected unless the test says otherwise; the command line is
// signed in as her. `asked` is every path the command line called after it signed in. A set waits for her yes on a page:
// while it waits, she gives `answer` to every change of hers waiting (confirm or deny) from a page signed in as her, or
// none. `answered` is each change she was shown, and her answer.
async function consoleFor(t, { claudeToken = true, codexAuth = false, github = true, answer = 'confirm', previousReviewDefault = false, pendingGone = false, readMs = 0, admin = null, hostSettings = null } = {}) {
  const record = {
    ...(claudeToken ? { claudeTokenAt: '2026-11-01T00:00:00.000Z' } : {}),
    ...(codexAuth ? { codexAuthAt: '2026-11-01T00:00:00.000Z' } : {}),
    // Still on the review default from before every reviewer was in it (userSettings.mjs, reviewDefault).
    ...(previousReviewDefault ? { reviewDefault: 'legacy' } : {}),
    ...(github ? { github: { connectedAt: '2026-11-01T00:00:00.000Z', name: 'Mia Dev', email: 'mia@example.com', ...(typeof github === 'object' ? github : {}) } } : {}),
  };
  const store = { state: { people: { 'mia-dev': record } }, save() {} };
  const secrets = { read: async () => null, save: async () => {}, remove: async () => {}, configured: () => true };
  const userSettings = createUserSettings({ store, secrets });
  const cli = createCliSignIn({ store: { state: {}, save() {} } });
  const projects = [{ name: 'app', repo: 'acme/app', default: true }, { name: 'tools', repo: 'acme/tools', default: false }];
  const auth = { enabled: () => true, available: () => true, sessionFor: async (cookie) => { const login = /woodshed_session=([\w-]+)/.exec(cookie ?? '')?.[1]; return login ? { login } : null; }, canWrite: async () => true };
  const config = { host: '127.0.0.1', publicUrl: 'http://pending', extraHosts: [], repo: 'acme/app', projects, label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const viewPrefs = createViewPrefs(store);
  const projectAccess = createProjectAccess({ config, githubFor: () => auth, viewPrefs });
  // Console settings, and who is an admin of them: with `admin` set, a People list where mia-dev is one or is not
  // (octocat is the other member, an admin when she is not); with none, a console with no list, where everyone is.
  if (admin !== null) store.state.members = { 'mia-dev': { admin }, octocat: { admin: !admin } };
  const members = admin !== null ? createMembers({ store }) : null;
  config.limits = { idleMs: 3_600_000, lifetimeMs: 8 * 3_600_000 };
  const consoleSettings = createConsoleSettings({ store, config });
  const handle = createHandler({ config, fleet: { sessions: () => [], find: () => null }, auth, cli, userSettings, projectAccess, viewPrefs, consoleSettings, members, hostSettings });
  const server = http.createServer((req, res) => { handle(req, res); });
  const port = await listen(server);
  t.after(() => server.close());
  const origin = `http://localhost:${port}`;
  config.publicUrl = origin;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woodshed-cli-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const credentials = createCredentials({ platform: 'test', dir: path.join(dir, 'woodshed') });
  const asked = [];
  const answered = [];
  const page = { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1', 'content-type': 'application/json' };
  // Her page, between the command line's reads: the dialog's list, then her answer to each.
  const herPage = async () => {
    if (!answer) return;
    const { waiting } = await (await fetch(`${origin}/api/my/config-confirm`, { headers: page })).json();
    for (const change of waiting) {
      answered.push({ by: change.by, rows: change.rows, answer });
      await fetch(`${origin}/api/my/config-confirm/${change.id}/${answer}`, { method: 'POST', headers: page, body: '{}' });
    }
  };
  // The command line's clock: its pauses move it on, and so does each read of a change's answer by `readMs`, a slow
  // console's.
  let clock = Date.parse('2026-12-03T12:00:00Z');
  const run = async (args, { signedIn = true } = {}) => {
    let out = '';
    let err = '';
    const code = await main(args, {
      env: { XDG_CONFIG_HOME: signedIn ? dir : path.join(dir, 'nobody') }, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
      sleep: async (ms) => { clock += ms; await herPage(); }, now: () => clock, hostname: 'mia-laptop', platform: 'test', credentials,
      fetch: (url, init) => {
        asked.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
        if (new URL(url).pathname.startsWith('/api/cli/config/pending/')) clock += readMs;
        // A console restarted since the change was asked: it has none of that id (`pendingGone`).
        if (pendingGone && new URL(url).pathname.startsWith('/api/cli/config/pending/')) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'no such change: it was answered or expired more than 10 minutes ago, or it is not yours' }), { status: 404, headers: { 'content-type': 'application/json' } }));
        }
        return fetch(url, init);
      },
      openBrowser: (url) => { cli.decide({ code: new URL(url).searchParams.get('code'), login: 'mia-dev', approve: true }); },
    });
    return { code, out, err, lines: out.trim().split('\n').filter(Boolean).map((l) => (l.startsWith('{') ? JSON.parse(l) : l)) };
  };
  const signed = await run(['login', '--console', origin]);
  assert.equal(signed.code, EXIT.done, signed.err);
  asked.length = 0;
  return { origin, run, asked, answered, userSettings, projectAccess, consoleSettings, store };
}

test('config list and get print the person\'s choices, and --json gives every key', async (t) => {
  const c = await consoleFor(t);
  const listed = await c.run(['config', 'list']);
  assert.equal(listed.code, EXIT.done, listed.err);
  assert.match(listed.out, /^terminal {13}tmux\n/);
  assert.match(listed.out, /\nclaude-token-shared {2}on\n/);
  assert.match(listed.out, /\ndefault-repo {9}app\n/);
  assert.match(listed.out, /\ngithub-email {9}mia@example\.com\n$/);

  const json = await c.run(['config', 'list', '--json']);
  assert.deepEqual(json.lines, [{
    console: c.origin,
    config: { terminal: 'tmux', reviews: 'default', 'review-models': 'default', 'codex-reviews': 'off', 'grok-reviews': 'off', 'opencode-reviews': 'off', 'claude-token-shared': 'on', 'default-repo': 'app', 'github-name': 'Mia Dev', 'github-email': 'mia@example.com' },
  }]);
  assert.deepEqual(Object.keys(json.lines[0].config), Object.keys(CONFIG_KEYS));

  assert.equal((await c.run(['config', 'get', 'github-name'])).out, 'Mia Dev\n', 'the bare value, for a script');
  assert.deepEqual((await c.run(['config', 'get', 'reviews', '--json'])).lines, [{ key: 'reviews', value: 'default' }]);
  assert.deepEqual(c.asked, Array(4).fill('GET /api/cli/config'));
});

test('config set changes a choice through the page\'s route, and says when it reaches only new sessions', async (t) => {
  const c = await consoleFor(t);
  const terminal = await c.run(['config', 'set', 'terminal', 'herdr']);
  assert.equal(terminal.code, EXIT.done, terminal.err);
  assert.equal(terminal.out, 'terminal is herdr. Your next private session starts in it; running ones keep theirs.\n');
  assert.equal(c.userSettings.terminal('mia-dev'), 'herdr');
  assert.deepEqual(c.asked.map((a) => a.replace(/[0-9a-f]{32}$/, '<id>')), ['GET /api/cli/config', 'POST /api/my/terminal', 'GET /api/cli/config/pending/<id>'], 'asked, then her answer read');
  assert.deepEqual(c.answered, [{ by: 'mia-laptop', rows: [{ what: 'Agent terminal for new private sessions', now: 'tmux', after: 'herdr' }], answer: 'confirm' }], 'she was shown what the console read of it, and which sign-in asked');
  const again = await c.run(['config', 'set', 'terminal', 'herdr', '--json']);
  assert.deepEqual([again.lines.at(-1).event, again.lines.at(-1).value, again.lines.at(-1).changed, again.lines.at(-1).note], ['set', 'herdr', false, undefined], 'nothing changed, so nothing to say about new sessions');

  assert.equal((await c.run(['config', 'set', 'reviews', 'codex'])).code, EXIT.done);
  assert.equal(c.userSettings.reviewAgents('mia-dev'), 'codex');
  const reviews = await c.run(['config', 'set', 'reviews', 'default', '--json']);
  assert.equal(reviews.lines.at(-1).value, 'default');
  assert.equal(c.userSettings.reviewAgents('mia-dev'), null, 'default is the console\'s null: the most there is');

  const picked = await c.run(['config', 'set', 'review-models', 'claude=sonnet,codex=gpt-5.5']);
  assert.equal(picked.out, 'review-models is claude=sonnet codex=gpt-5.5. It applies to the next review.\n', picked.err);
  assert.deepEqual(c.userSettings.reviewModels('mia-dev'), { claude: 'sonnet', codex: 'gpt-5.5' });
  assert.equal(c.userSettings.reviewAgents('mia-dev'), null, 'the reviewer choice is as it was');
  const badModel = await c.run(['config', 'set', 'review-models', 'claude=gpt-5']);
  assert.equal(badModel.code, EXIT.refused, badModel.err);
  assert.match(badModel.err, /Claude Code's review model must be one of/);
  const bare = await c.run(['config', 'set', 'review-models', 'codex']);
  assert.equal(bare.code, EXIT.refused);
  assert.deepEqual(c.userSettings.reviewModels('mia-dev'), { claude: 'sonnet', codex: 'gpt-5.5' }, 'a typo clears nothing');
  assert.equal((await c.run(['config', 'set', 'review-models', ' , '])).code, EXIT.refused, 'separators alone are no pick');
  assert.deepEqual(c.userSettings.reviewModels('mia-dev'), { claude: 'sonnet', codex: 'gpt-5.5' });
  assert.equal((await c.run(['config', 'set', 'review-models', 'default', '--json'])).lines.at(-1).value, 'default');
  assert.deepEqual(c.userSettings.reviewModels('mia-dev'), {});

  assert.equal((await c.run(['config', 'set', 'claude-token-shared', 'off'])).out, 'claude-token-shared is off. It applies from now on to each shared session and Slack question you started, when it starts or is resumed, by you or anyone else; running ones keep theirs.\n');
  assert.equal(c.userSettings.usesOwnTokenForShared('mia-dev'), false);
  assert.equal((await c.run(['config', 'set', 'claude-token-shared', 'on'])).code, EXIT.done, 'and on again, with her token saved');
  assert.equal(c.userSettings.usesOwnTokenForShared('mia-dev'), true);

  const repo = await c.run(['config', 'set', 'default-repo', 'acme/tools', '--json']);
  assert.equal(repo.code, EXIT.done, repo.err);
  assert.equal(repo.lines.at(-1).value, 'tools', 'owner/name, as session new\'s --repo takes it, saved as the console\'s name');
  assert.equal((await c.projectAccess.view('mia-dev')).saved, true);
  assert.equal((await c.run(['config', 'get', 'default-repo'])).out, 'tools\n');
  assert.equal((await c.run(['config', 'set', 'default-repo', 'app'])).out, 'default-repo is app.\n');
  assert.equal((await c.projectAccess.view('mia-dev')).saved, false, 'choosing the installation default clears the personal override');
  assert.equal((await c.run(['config', 'get', 'default-repo'])).out, 'app\n');

  assert.equal((await c.run(['config', 'set', 'github-name', 'Mia D.'])).out, 'github-name is Mia D.. Your next session commits with it.\n');
  assert.equal((await c.run(['config', 'set', 'github-email', '--', 'mia@example.org'])).code, EXIT.done);
  assert.deepEqual(c.userSettings.gitIdentity('mia-dev'), { name: 'Mia D.', email: 'mia@example.org' }, 'the other half is kept');
  // A mark the terminal never sees is still kept as it was saved, when only the other half changes.
  await c.userSettings.setGitIdentity('mia-dev', { name: 'מיה\u200f Dev', email: 'mia@example.org' });
  assert.equal((await c.run(['config', 'set', 'github-email', 'mia@example.net'])).code, EXIT.done);
  assert.deepEqual(c.userSettings.gitIdentity('mia-dev'), { name: 'מיה\u200f Dev', email: 'mia@example.net' });
});

test('config set reports a change even when the printable value stays the same', async (t) => {
  const c = await consoleFor(t, { github: { name: 'מיה\u200fDev' } });
  const before = await c.run(['config', 'get', 'github-name', '--json']);
  const after = await c.run(['config', 'set', 'github-name', 'מיה Dev', '--json']);
  assert.equal(after.code, EXIT.done, after.err);
  assert.equal(c.userSettings.gitIdentity('mia-dev').name, 'מיה Dev');
  assert.deepEqual([after.lines.at(-1).value, after.lines.at(-1).changed, after.lines.at(-1).note], [before.lines[0].value, true, 'Your next session commits with it.']);
});

test('inherited names are usage errors whether signed in or signed out', async (t) => {
  const c = await consoleFor(t);
  for (const signedIn of [true, false]) {
    const out = await c.run(['config', 'constructor', '--console', c.origin, '--json'], { signedIn });
    assert.equal(out.code, EXIT.failed);
    assert.match(out.lines.at(-1).error, /^not a config command: use list, get or set$/);
  }
  assert.deepEqual(c.asked, []);
});

test('an unknown key, a bad value or a secret exits 3 and says what is valid, and a secret is never sent', async (t) => {
  const c = await consoleFor(t);
  const unknown = await c.run(['config', 'set', 'colour', 'blue']);
  assert.equal(unknown.code, EXIT.refused);
  assert.match(unknown.err, /not a config key\. Keys: terminal, reviews, review-models, codex-reviews, grok-reviews, opencode-reviews, claude-token-shared, default-repo, github-name, github-email/);

  const terminal = await c.run(['config', 'set', 'terminal', 'screen', '--json']);
  assert.equal(terminal.code, EXIT.refused);
  assert.deepEqual(terminal.lines, [{ event: 'error', status: 'refused', error: 'not a value terminal takes. Valid: tmux, herdr' }], 'a value of a fixed list is refused here, before anyone is asked to confirm it');
  assert.deepEqual(c.answered, [], 'nobody was asked');
  const reviews = await c.run(['config', 'set', 'reviews', 'everyone']);
  assert.equal(reviews.code, EXIT.refused);
  assert.match(reviews.err, /Valid: none, claude, codex, both, default/);
  assert.doesNotMatch(reviews.err, /Waiting for your yes/, 'refused before anyone is asked: a kept change is shown on any open page');
  assert.ok(!reviews.err.includes('everyone'), 'what was typed is not repeated');
  const onOff = await c.run(['config', 'set', 'codex-reviews', 'yes']);
  assert.equal(onOff.code, EXIT.refused);
  assert.match(onOff.err, /not a value codex-reviews takes\. Valid: on, off/);
  const repo = await c.run(['config', 'set', 'default-repo', 'acme/secret']);
  assert.equal(repo.code, EXIT.refused);
  assert.match(repo.err, /Valid: acme\/app, acme\/tools/);
  const email = await c.run(['config', 'set', 'github-email', 'not-an-email']);
  assert.equal(email.code, EXIT.refused);
  assert.match(email.err, /that is not an email address\. Valid: an email address/);

  // Nothing typed that could be a key is repeated: not a value in the wrong place, nor the words after a secret's key.
  // A credential with no prefix to tell it by, as an AWS secret key has none, pasted where a value or a key goes.
  const bare = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY01';
  for (const args of [['set', 'terminal', bare], ['set', 'default-repo', bare], ['set', 'github-email', bare], ['get', bare], [bare]]) {
    const out = await c.run(['config', ...args, '--json']);
    assert.notEqual(out.code, EXIT.done, args.join(' '));
    assert.ok(!(out.out + out.err).includes(bare), `${args.join(' ')}: ${out.out}${out.err}`);
  }
  const misplaced = await c.run(['config', 'set', 'terminal', 'sk-ant-oat01-abcdef']);
  assert.equal(misplaced.code, EXIT.refused);
  assert.ok(!misplaced.err.includes('sk-ant'), misplaced.err);
  assert.match(misplaced.err, /not a value terminal takes.*Valid: tmux, herdr/);
  const tooMany = await c.run(['config', 'set', 'terminal', 'tmux', 'ghp_abcdef']);
  assert.equal(tooMany.code, EXIT.failed);
  assert.ok(!tooMany.err.includes('ghp_'), tooMany.err);
  assert.equal((await c.run(['config', 'get', 'tunnel', '--json'])).code, EXIT.refused, 'a key named like a command is a key, not the tunnel');

  c.asked.length = 0;
  for (const args of [['set', 'claude-token', 'sk-ant-oat01-x'], ['get', 'claude-token'], ['set', 'codex-auth', 'sk-x'], ['get', 'tmux-conf'], ['set', 'env', 'A=1']]) {
    const out = await c.run(['config', ...args]);
    assert.equal(out.code, EXIT.refused, args.join(' '));
    assert.match(out.err, new RegExp(`${args[1]} is a secret, or holds one: woodshed config never reads or sets one\\. Save it on My settings: ${c.origin}/settings`));
  }
  const envLine = await c.run(['config', 'set', 'env', 'FIRST=sk-one', 'SECOND=sk-two', '--json']);
  assert.equal(envLine.code, EXIT.refused, 'a secret\'s key is refused before its words are counted');
  assert.ok(!envLine.out.includes('sk-') && !envLine.err.includes('sk-'), envLine.out + envLine.err);
  assert.deepEqual(c.asked, [], 'nothing was sent to the console');
});

test('a change My settings needs first exits 3 and points there; signed out exits 2', async (t) => {
  const c = await consoleFor(t, { claudeToken: false, github: false });
  assert.equal((await c.run(['config', 'get', 'claude-token-shared'])).out, 'off\n', 'a switch with no token saved has no effect');
  const shared = await c.run(['config', 'set', 'claude-token-shared', 'on']);
  assert.equal(shared.code, EXIT.refused);
  assert.equal(shared.err.split('\n').at(-2), `woodshed: save your Claude token first. On My settings: ${c.origin}/settings`, 'the route\'s own refusal, when she confirmed it');
  const codex = await c.run(['config', 'set', 'codex-reviews', 'on']);
  assert.equal(codex.code, EXIT.refused);
  assert.match(codex.err, /save your Codex sign-in first/);
  const name = await c.run(['config', 'set', 'github-name', 'Mia']);
  assert.equal(name.code, EXIT.refused);
  assert.match(name.err, /connect GitHub first/);
  assert.equal((await c.run(['config', 'get', 'github-name'])).out, '\n', 'none until GitHub is connected');

  const out = await c.run(['config', 'list', '--console', c.origin], { signedIn: false });
  assert.equal(out.code, EXIT.waiting);
  assert.match(out.out, /Not signed in/);
  assert.equal((await c.run(['config', 'set', 'terminal'])).code, EXIT.failed, 'a set with no value is a usage error');
  assert.match((await c.run(['config', '--help'])).out, /^Usage: woodshed config/);
});

test('a half of the git identity with no value yet is said as what is missing, not as the typed value\'s fault', async (t) => {
  const c = await consoleFor(t, { github: { email: null } });
  const out = await c.run(['config', 'set', 'github-name', 'Mia']);
  assert.equal(out.code, EXIT.refused);
  assert.equal(out.err, `woodshed: github-email has no value yet, and the name and email are saved together: set both on My settings: ${c.origin}/settings\n`);
});

test('with a Codex sign-in saved, codex-reviews turns off and on again', async (t) => {
  const c = await consoleFor(t, { codexAuth: true });
  assert.equal((await c.run(['config', 'get', 'codex-reviews'])).out, 'on\n', 'on once a sign-in is saved, as the page shows it');
  const off = await c.run(['config', 'set', 'codex-reviews', 'off']);
  assert.equal(off.code, EXIT.done, off.err);
  assert.equal(c.userSettings.usesOwnCodexForReviews('mia-dev'), false);
  const on = await c.run(['config', 'set', 'codex-reviews', 'on', '--json']);
  assert.equal(on.code, EXIT.done, on.err);
  assert.deepEqual([on.lines.at(-1).value, on.lines.at(-1).changed, on.lines.at(-1).note], ['on', true, 'It applies to the next review.']);
  assert.equal(c.userSettings.usesOwnCodexForReviews('mia-dev'), true);
});

test('config set waits for the person\'s yes: denied exits 3, --no-wait and a wait that runs out exit 2 with the link', async (t) => {
  const denied = await consoleFor(t, { answer: 'deny' });
  const no = await denied.run(['config', 'set', 'terminal', 'herdr', '--json']);
  assert.equal(no.code, EXIT.refused);
  assert.deepEqual(no.lines.at(-1), { event: 'error', status: 'refused', error: 'You said no on the console: nothing changed.' });
  assert.equal(denied.userSettings.terminal('mia-dev'), 'tmux');

  const c = await consoleFor(t, { answer: null });
  const later = await c.run(['config', 'set', 'terminal', 'herdr', '--no-wait', '--json']);
  assert.equal(later.code, EXIT.waiting);
  const [pending, waiting] = later.lines;
  assert.deepEqual([pending.event, pending.key, pending.settings], ['pending', 'terminal', ['Agent terminal for new private sessions']]);
  assert.match(pending.url, new RegExp(`^${c.origin}/settings\\?confirm=[0-9a-f]{32}$`));
  assert.deepEqual([waiting.event, waiting.status, waiting.url], ['waiting', 'confirm', pending.url], 'the link again, where an MCP client looks for one');
  assert.ok(!later.out.includes('herdr'), 'what was typed is not repeated');
  assert.deepEqual(c.asked, ['GET /api/cli/config', 'POST /api/my/terminal'], '--no-wait reads no answer');

  c.asked.length = 0;
  const waited = await c.run(['config', 'set', 'terminal', 'herdr']);
  assert.equal(waited.code, EXIT.waiting);
  assert.match(waited.err, /Not changed yet: confirm it at .*\/settings\?confirm=/);
  assert.equal(waited.err.match(/confirm=([0-9a-f]{32})/)[1], pending.url.match(/confirm=([0-9a-f]{32})/)[1], 'asked again, the same change: one yes for both');
  assert.equal(c.asked.filter((a) => a.startsWith('GET /api/cli/config/pending/')).length, 59, '2 minutes, a read every 2 s: the last pause ends at the deadline, with no time left to read');
  assert.equal(c.userSettings.terminal('mia-dev'), 'tmux');

  assert.equal((await c.run(['config', 'list', '--no-wait'])).code, EXIT.failed, '--no-wait goes with set');
});

test('a switch set off with no sign-in saved yet is kept, though it already reads off, and asks for the yes', async (t) => {
  const c = await consoleFor(t, { claudeToken: false });
  assert.equal((await c.run(['config', 'get', 'claude-token-shared'])).out, 'off\n', 'reads off: no token saved');
  const off = await c.run(['config', 'set', 'claude-token-shared', 'off']);
  assert.equal(off.code, EXIT.done, off.err);
  assert.deepEqual(c.answered.map((a) => a.rows), [[{ what: 'Shared sessions I start run on my own Claude token', now: 'off', after: 'off' }]], 'asked, as any change: what is stored is not what the switch reads');
  // Her token, saved later on My settings: her choice stays.
  await c.userSettings.setClaudeToken?.('mia-dev', 'sk-ant-oat01-made-up');
  c.userSettings.view('mia-dev');
  assert.equal(c.userSettings.usesOwnTokenForShared('mia-dev'), false, 'off, as she set it before she had a token');
});

test('reviews default is asked for once: after it is confirmed, the same set again is done at once, as setup sends it every run', async (t) => {
  const c = await consoleFor(t, { previousReviewDefault: true });
  const first = await c.run(['config', 'set', 'reviews', 'default']);
  assert.equal(first.code, EXIT.done, first.err);
  assert.equal(c.answered.length, 1, 'asked: saving default accepts the wider one');
  const again = await c.run(['config', 'set', 'reviews', 'default']);
  assert.equal(again.code, EXIT.done, again.err);
  assert.equal(c.answered.length, 1, 'not asked again: it is accepted already');
});

test('the git name and email asked for apart, then both confirmed, are both kept: neither undoes the other', async (t) => {
  const c = await consoleFor(t, { answer: null });
  assert.equal((await c.run(['config', 'set', 'github-name', 'Mia D.', '--no-wait'])).code, EXIT.waiting);
  assert.equal((await c.run(['config', 'set', 'github-email', 'mia@example.org', '--no-wait'])).code, EXIT.waiting);
  const page = { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1', 'content-type': 'application/json' };
  const { waiting } = await (await fetch(`${c.origin}/api/my/config-confirm`, { headers: page })).json();
  assert.equal(waiting.length, 2);
  for (const change of waiting) {
    const answered = await (await fetch(`${c.origin}/api/my/config-confirm/${change.id}/confirm`, { method: 'POST', headers: page, body: '{}' })).json();
    assert.equal(answered.state, 'confirmed');
  }
  assert.deepEqual(c.userSettings.gitIdentity('mia-dev'), { name: 'Mia D.', email: 'mia@example.org' }, 'the email\'s Confirm sent the name as it was then, not as it was asked');
});

test('a change the console no longer has (it restarted) says so, and how to see what is saved or ask again', async (t) => {
  const c = await consoleFor(t, { answer: null, pendingGone: true });
  const out = await c.run(['config', 'set', 'terminal', 'herdr', '--json']);
  assert.equal(out.code, EXIT.waiting);
  const last = out.lines.at(-1);
  assert.equal(last.status, 'confirm');
  assert.match(last.error, /no longer has this change/);
  assert.doesNotMatch(last.error, /from before woodshed config/, 'not taken for an old console');
});

test('the 2 minute wait is a deadline by the clock: a slow console gets fewer reads, never a longer wait', async (t) => {
  const c = await consoleFor(t, { answer: null, readMs: 1500 });
  const out = await c.run(['config', 'set', 'terminal', 'herdr', '--json']);
  assert.equal(out.code, EXIT.waiting);
  assert.equal(out.lines.at(-1).event, 'waiting', 'it ends still waiting, with the link');
  // Each round is a 2 s pause and a 1.5 s read: a read starts while time is left, at 2 s, 5.5 s, … 117.5 s (34 of them).
  assert.equal(c.asked.filter((a) => a.startsWith('GET /api/cli/config/pending/')).length, 34);
});

test('config --scope console reads and sets Console settings\' limits, for everyone, once the admin confirms', async (t) => {
  const c = await consoleFor(t, { admin: true });
  const listed = await c.run(['config', 'list', '--scope', 'console']);
  assert.equal(listed.code, EXIT.done, listed.err);
  assert.match(listed.out, /^max-running {15}5 sessions \(default\)\n/m);
  assert.match(listed.out, /^idle-hours {16}1 hour \(default\)\n/m);
  const json = await c.run(['config', 'list', '--scope', 'console', '--json']);
  assert.equal(json.lines[0].scope, 'console');
  assert.equal(json.lines[0].config['idle-hours'], 1);
  assert.ok(json.lines[0].settings.every((s) => !('id' in s)), 'the page\'s own names stay the console\'s');
  assert.equal((await c.run(['config', 'get', 'idle-hours', '--scope=console'])).out, '1\n');

  const set = await c.run(['config', 'set', 'idle-hours', '4', '--scope', 'console']);
  assert.equal(set.code, EXIT.done, set.err);
  assert.equal(set.out, `idle-hours is 4 hours, for everyone on ${c.origin}.\n`);
  assert.match(set.err, /Waiting for your yes on .* to change Console settings › Pause a session waiting for input after/);
  assert.deepEqual(c.answered.map((a) => a.rows), [[{ what: 'Console settings › Pause a session waiting for input after', now: '1 hour', after: '4 hours' }]], 'the page\'s words, saying it is the console\'s');
  assert.equal(c.consoleSettings.view().find((s) => s.key === 'idleHours').value, 4, 'made by the page\'s own save');
  assert.equal(c.store.state.settings.idleHours, 4);
  assert.deepEqual(c.asked.filter((a) => a.startsWith('POST')), ['POST /api/console-settings']);

  const again = await c.run(['config', 'set', 'idle-hours', '4', '--scope', 'console', '--json']);
  assert.deepEqual([again.code, again.lines.at(-1).changed], [EXIT.done, false], 'nothing to change, nothing to confirm');
  assert.equal(c.answered.length, 1);

  // The console's own bounds, before anyone is asked; and only its limits are keys here.
  const tooMany = await c.run(['config', 'set', 'idle-hours', '30', '--scope', 'console']);
  assert.equal(tooMany.code, EXIT.refused);
  assert.match(tooMany.err, /Pause a session waiting for input after must be from 0\.25 to 24 hours/);
  assert.equal((await c.run(['config', 'set', 'idle-hours', 'soon', '--scope', 'console'])).code, EXIT.refused);
  const unknown = await c.run(['config', 'set', 'slack-channel', 'C123', '--scope', 'console']);
  assert.equal(unknown.code, EXIT.refused);
  assert.match(unknown.err, /not a Console setting\. Keys: max-running, max-private-per-person, idle-hours/);
  assert.equal(c.answered.length, 1, 'none of those reached the person');
  const mine = await c.run(['config', 'list', '--scope', 'mine']);
  assert.equal(mine.code, EXIT.refused, 'a scope the console has not');
  assert.match(mine.err, /this console has no settings of the program it runs in: the scopes are my and console/);
  assert.equal((await c.run(['config', 'list', '--scope', 'Not a scope'])).code, EXIT.failed, 'not a scope\'s name');
});

test('Console settings are an admin\'s: someone else is refused, and an admin who stopped being one cannot confirm', async (t) => {
  const c = await consoleFor(t, { admin: false });
  const read = await c.run(['config', 'list', '--scope', 'console']);
  assert.equal(read.code, EXIT.refused);
  assert.match(read.err, /only an admin can do this: Console settings are an admin's/);
  const set = await c.run(['config', 'set', 'idle-hours', '4', '--scope', 'console']);
  assert.equal(set.code, EXIT.refused);
  assert.equal(c.answered.length, 0, 'never kept, so never shown');
  assert.equal(c.store.state.settings?.idleHours, undefined);

  // Asked as an admin, then the admin rights went before Confirm: the page's Confirm refuses it.
  c.store.state.members['mia-dev'].admin = true;
  c.store.state.members.octocat.admin = false;
  const asked = await c.run(['config', 'set', 'idle-hours', '4', '--scope', 'console', '--no-wait']);
  assert.equal(asked.code, EXIT.waiting, asked.err);
  c.store.state.members['mia-dev'].admin = false;
  c.store.state.members.octocat.admin = true;
  const page = { cookie: 'woodshed_session=mia-dev', 'x-woodshed': '1', 'content-type': 'application/json' };
  const { waiting } = await (await fetch(`${c.origin}/api/my/config-confirm`, { headers: page })).json();
  assert.equal(waiting[0].scope, 'console', 'the dialog says it is Console settings, everyone\'s');
  const answered = await (await fetch(`${c.origin}/api/my/config-confirm/${waiting[0].id}/confirm`, { method: 'POST', headers: page, body: '{}' })).json();
  assert.deepEqual([answered.state, answered.status, answered.error], ['refused', 403, 'only an admin can do this']);
  assert.equal(c.store.state.settings?.idleHours, undefined, 'not made');
});

// A program the console runs in, with settings of its own under the scope `org`: a name, and a switch. `owner` is who
// may change them, which its apply checks again; `applied` is each change it made.
function orgSettings({ owner = 'mia-dev' } = {}) {
  const org = { name: 'Acme', data: true };
  const applied = [];
  const shown = (message, status) => Object.assign(new Error(message), { shown: true, status });
  return {
    org, applied,
    hook: {
      scope: 'org', label: 'Organization settings', note: 'They apply to everyone in Acme.',
      list: async ({ login }) => (login ? [
        { key: 'org-name', label: 'Name', kind: 'text', value: org.name },
        { key: 'session-data', label: 'Sessions start from your data', kind: 'switch', value: org.data },
      ] : null),
      check: async ({ key, value }) => (key === 'org-name' && value.length < 2 ? 'a name is two characters or more' : null),
      apply: async ({ login, key, value }) => {
        if (login !== owner) throw shown('only an owner can change it', 403);
        if (key === 'org-name') org.name = value;
        else org.data = value === 'on';
        applied.push({ login, key, value });
      },
    },
  };
}

test('config --scope <the program\'s scope> reads and sets its settings, made by its apply once the person confirms', async (t) => {
  const o = orgSettings();
  const c = await consoleFor(t, { hostSettings: o.hook });
  const listed = await c.run(['config', 'list', '--scope', 'org']);
  assert.equal(listed.code, EXIT.done, listed.err);
  assert.equal(listed.out, 'org-name                  Acme\nsession-data              on\n');
  assert.equal((await c.run(['config', 'get', 'org-name', '--scope', 'org'])).out, 'Acme\n');

  const set = await c.run(['config', 'set', 'org-name', 'Acme Widgets', '--scope', 'org']);
  assert.equal(set.code, EXIT.done, set.err);
  assert.equal(set.out, 'org-name is Acme Widgets (Organization settings).\n');
  assert.deepEqual(c.answered.map((a) => a.rows), [[{ what: 'Organization settings › Name', now: 'Acme', after: 'Acme Widgets' }]]);
  assert.deepEqual(o.applied, [{ login: 'mia-dev', key: 'org-name', value: 'Acme Widgets' }], 'made by the program\'s apply, as the person');

  const off = await c.run(['config', 'set', 'session-data', 'off', '--scope', 'org', '--json']);
  assert.deepEqual([off.code, off.lines.at(-1).value, off.lines.at(-1).changed], [EXIT.done, 'off', true]);
  assert.equal(o.org.data, false);

  // Refused before anyone is asked: the program's own check, a switch's value, a key it has not, a key's shape.
  const short = await c.run(['config', 'set', 'org-name', 'A', '--scope', 'org']);
  assert.equal(short.code, EXIT.refused);
  assert.match(short.err, /a name is two characters or more/);
  assert.equal((await c.run(['config', 'set', 'session-data', 'maybe', '--scope', 'org'])).code, EXIT.refused);
  assert.match((await c.run(['config', 'set', 'billing', 'x', '--scope', 'org'])).err, /not one of Organization settings\. Keys: org-name, session-data/);
  const key = `xai-${'Ab1'.repeat(16)}`;
  const secret = await c.run(['config', 'set', 'org-name', key, '--scope', 'org']);
  assert.equal(secret.code, EXIT.refused);
  assert.ok(!(secret.out + secret.err).includes(key), 'never repeated');
  assert.equal(c.answered.length, 2, 'none of those reached the person');
});

test('the program\'s check may refuse someone before any dialog, in its own words and status', async (t) => {
  const o = orgSettings({ owner: 'octocat' });
  o.hook.check = async ({ login }) => {
    if (login !== 'octocat') throw Object.assign(new Error('Only an owner of Acme changes this.'), { shown: true, status: 403 });
    return null;
  };
  const c = await consoleFor(t, { hostSettings: o.hook });
  const set = await c.run(['config', 'set', 'org-name', 'Taken Over', '--scope', 'org']);
  assert.equal(set.code, EXIT.refused);
  assert.equal(set.err, 'woodshed: Only an owner of Acme changes this.\n', 'its words as they are, not as a value refused');
  assert.equal(c.answered.length, 0, 'no dialog');
  assert.equal(o.org.name, 'Acme');
  // A status the command line would misread is a 400: a 401 says its own sign-in ended, a 2xx that it was done.
  for (const status of [401, 200, 500, 'x']) {
    o.hook.check = async () => { throw Object.assign(new Error('No.'), { shown: true, status }); };
    const odd = await c.run(['config', 'set', 'org-name', 'Taken Over', '--scope', 'org']);
    assert.deepEqual([odd.code, odd.err], [EXIT.refused, 'woodshed: not a value org-name takes: No.\n'], String(status));
  }
});

test('the program\'s apply has the last word on Confirm: its refusal is the command line\'s, and nothing is made', async (t) => {
  const o = orgSettings({ owner: 'octocat' });
  const c = await consoleFor(t, { hostSettings: o.hook });
  const set = await c.run(['config', 'set', 'org-name', 'Taken Over', '--scope', 'org']);
  assert.equal(set.code, EXIT.refused);
  assert.match(set.err, /only an owner can change it/);
  assert.equal(o.org.name, 'Acme');
  assert.deepEqual(o.applied, []);
});
