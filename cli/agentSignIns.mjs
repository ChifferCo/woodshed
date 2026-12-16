// `woodshed sign-in <codex|grok|opencode>`: signs the console in to the agent with a login of its own. The agent's own
// login command runs here, on the person's computer, with the agent's home pointed at a folder made for this alone
// (CODEX_HOME, GROK_HOME, XDG_DATA_HOME), so the login it makes is not the one the person uses on this computer: neither
// renews, and so ends, the other's. What it saved there is checked and sent as My settings' Save would, and the folder
// is deleted, whatever happened. An agent that is not installed here is offered its maker's own installer first (the
// same one-line installers My settings' guides give, shared/agents.cjs SETUP), run only after the person says yes on a
// terminal, with the command shown first; without a terminal the command says what to run and sends nothing.
//
// `woodshed sign-in push <grok|opencode> [--replace]`: this computer's own sign-in for Grok Build or OpenCode, from the
// file the agent's own login saved, sent to the console as My settings' Save would (POST /api/my/agent-auth/<agent>,
// console/cliSessions.mjs). `woodshed setup` offers it, and asks first (setup.mjs).
//
// The file's content is read, checked with the registry's checkSignIn (shared/agents.cjs) and sent over the command
// line's sign-in, and nothing else: it is never printed, logged or put in an error, here or in --json. A file that is
// not a sign-in is refused before anything is sent. One already saved on the console is replaced only with --replace.
// A first save leaves that agent's reviews switch off: woodshed config set grok-reviews on (or opencode-reviews) turns
// it on. Replacing a sign-in already saved leaves the switch as it is.
//
// Where each agent keeps it, as the agent itself finds it:
//   Grok Build  $GROK_AUTH_PATH when set, else $GROK_HOME/auth.json, else <home>/.grok/auth.json, the home being HOME on
//               Unix and USERPROFILE on Windows (xai-org/grok-build: xai-dirs, and xai-grok-login's storage.rs)
//   OpenCode    $XDG_DATA_HOME/opencode/auth.json, else <home>/.local/share/opencode/auth.json, on macOS and Windows
//               too (anomalyco/opencode: packages/util/src/global-roots.ts)

import { spawn as childSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import agents from '../shared/agents.cjs';

/**
 * The agents `woodshed sign-in <agent>` signs in, and how: the command and its arguments, the variable that moves its
 * home to the folder made for it, and where in that folder its login lands.
 */
export const LOGIN = Object.freeze({
  codex: { bin: 'codex', args: ['login'], home: 'CODEX_HOME', file: ['auth.json'] },
  grok: { bin: 'grok', args: ['login'], home: 'GROK_HOME', file: ['auth.json'] },
  opencode: { bin: 'opencode', args: ['auth', 'login'], home: 'XDG_DATA_HOME', file: ['opencode', 'auth.json'] },
});
export const LOGIN_AGENTS = Object.freeze(Object.keys(LOGIN));

// Codex keeps a login in the operating system's keyring when it can, which leaves no file to send: in the folder made
// for it, its config says to keep it in auth.json (codex's own setting, cli_auth_credentials_store).
const CODEX_CONFIG = 'cli_auth_credentials_store = "file"\n';
// As My settings takes it (console/userSettings.mjs, checkCodexAuth).
const MAX_CODEX_AUTH_CHARS = 20_000;

export const SIGN_IN_USAGE = `Usage: woodshed sign-in <${LOGIN_AGENTS.join('|')}> [--console <url>] [--json]
Usage: woodshed sign-in push <${agents.OWN_ONLY_AGENTS.join('|')}> [--replace] [--console <url>] [--json]

woodshed sign-in <agent> signs the console in to that agent with a login of its own: it runs the agent's own
login here (your browser opens the maker's sign-in page), in a folder made for it alone, sends what it saved
as your sign-in on My settings, and deletes the folder. Your own login on this computer is not touched, and
nothing is printed. An agent that is not installed here is offered its maker's installer first, on a terminal.
It replaces a sign-in the console has saved already.

woodshed sign-in push <agent>:

Sends this computer's own sign-in for ${agents.OWN_ONLY_AGENTS.map((id) => agents.agent(id).product).join(' or ')} to the console, as
your sign-in for that agent's private sessions, from the file its own login saved:
${agents.OWN_ONLY_AGENTS.map((id) => `  ${id.padEnd(9)}${agents.agent(id).signIn.steps[0].command} saves it in ${defaultFileText(id)}`).join('\n')}
It is checked here first, and never printed. --replace replaces one the console has already.
A first save leaves reviews of your pull requests off for that agent until you turn them on
(woodshed config set grok-reviews on, or opencode-reviews). Replacing a saved sign-in leaves that switch as it is.`;

function defaultFileText(id) {
  return id === 'grok' ? '~/.grok/auth.json (or $GROK_HOME/auth.json)' : '~/.local/share/opencode/auth.json (or $XDG_DATA_HOME/opencode/auth.json)';
}

/** "a Grok Build", "an OpenCode". */
export const aOr = (word) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

const nonEmpty = (value) => (typeof value === 'string' && value ? value : null);

/**
 * The file an agent's own login saves its sign-in in, on this computer.
 * @param {string} id  grok or opencode
 * @param {{env: object, home: string}} where  `home`: HOME on Unix, USERPROFILE on Windows (os.homedir())
 * @returns {string}
 */
export function signInFile(id, { env = {}, home }) {
  if (id === 'grok') {
    if (nonEmpty(env.GROK_AUTH_PATH)) return path.resolve(env.GROK_AUTH_PATH);
    return path.join(nonEmpty(env.GROK_HOME) ? path.resolve(env.GROK_HOME) : path.join(home, '.grok'), 'auth.json');
  }
  if (id === 'opencode') return path.join(nonEmpty(env.XDG_DATA_HOME) ?? path.join(home, '.local', 'share'), 'opencode', 'auth.json');
  throw new Error(`${id} has no sign-in file`);
}

/** The file as the person reads it: ~ for their home. */
export function shownFile(file, home) {
  const rel = path.relative(home, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join('~', rel) : file;
}

/**
 * Reads and checks the sign-in file, never saying what is in it.
 * @returns {{file: string, found: false} | {file: string, found: true, value: string} | {file: string, found: true, problem: string}}
 *   `value`: as checkSignIn makes it, for the console alone. `problem`: why it is not one, in words of the registry's own
 */
export function readSignInFile(id, { env = {}, home }) {
  const file = signInFile(id, { env, home });
  const product = agents.agent(id).product;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { file, found: false };
    return { file, found: true, problem: `it could not be read (${err.code ?? 'error'})` };
  }
  if (!stat.isFile()) return { file, found: true, problem: 'it is not a file' };
  // Characters are at most 4 bytes each: anything larger is over the agent's limit whatever it holds.
  if (stat.size > agents.agent(id).signIn.maxChars * 4) return { file, found: true, problem: `that is too long for ${aOr(product)} sign-in` };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { file, found: true, problem: `it could not be read (${err.code ?? 'error'})` };
  }
  try {
    return { file, found: true, value: agents.checkSignIn(id, text) };
  } catch (err) {
    // checkSignIn's messages are its own fixed words, never the value: anything else is said by its kind alone.
    return { file, found: true, problem: err?.shown ? err.message : `it is not ${aOr(product)} sign-in` };
  }
}

/**
 * @param {{rest: string[], origin: string, token: string|null, env: object, home: string, json: boolean,
 *          call: Function, say: Function, emit: Function, EXIT: object, fail: Function,
 *          platform?: string, ask?: (question: string) => Promise<boolean|null>, spawn?: Function, stderr?: object}} ctx
 * @returns {Promise<number>}
 */
export async function signInCommand(ctx) {
  const { rest, EXIT, fail, say } = ctx;
  const words = rest.filter((word) => word !== '--replace');
  const [sub] = words;
  if (sub === 'help' || !sub) {
    say(SIGN_IN_USAGE);
    return sub ? EXIT.done : EXIT.failed;
  }
  if (LOGIN_AGENTS.includes(sub)) {
    if (words.length > 1 || rest.length !== words.length || words.some((w) => w.startsWith('-'))) throw fail(`usage: woodshed sign-in <${LOGIN_AGENTS.join('|')}>`);
    return loginCommand(ctx, sub);
  }
  return pushCommand(ctx);
}

async function pushCommand(ctx) {
  const { rest, origin, token, env, home, EXIT, fail } = ctx;
  const words = rest.filter((word) => word !== '--replace');
  const replace = rest.includes('--replace');
  const [sub, id, ...extra] = words;
  if (sub !== 'push' || !agents.OWN_ONLY_AGENTS.includes(id) || extra.length || words.some((w) => w.startsWith('-'))) {
    throw fail(`usage: woodshed sign-in <${LOGIN_AGENTS.join('|')}>, or woodshed sign-in push <${agents.OWN_ONLY_AGENTS.join('|')}> [--replace]`);
  }
  const { product } = agents.agent(id);
  const read = readSignInFile(id, { env, home });
  const shown = shownFile(read.file, home);
  if (!read.found) {
    throw fail(`No ${product} sign-in on this computer: ${shown} is not there. Run ${agents.agent(id).signIn.steps[0].command} first.`, { code: EXIT.waiting, status: 'no-file' });
  }
  if (read.problem) {
    throw fail(`${shown} is not ${aOr(product)} sign-in: ${read.problem}. Nothing was sent.`, { code: EXIT.refused, status: 'refused' });
  }
  if (!token) throw fail(`Not signed in to ${origin}. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
  const saved = await savedAlready(ctx, id);
  if (saved && !replace) {
    throw fail(`${origin} has ${aOr(product)} sign-in of yours saved already. Nothing was sent: add --replace to replace it with ${shown}.`, { code: EXIT.refused, status: 'saved-already' });
  }
  const savedAt = await send(ctx, id, read.value);
  if (ctx.json) ctx.emit({ event: 'sign-in', agent: id, file: read.file, console: origin, saved: true, replaced: saved, savedAt });
  ctx.say(`${saved ? 'Replaced' : 'Saved'} your ${product} sign-in on ${origin}, from ${shown}. Your next ${product} session uses it.`);
  return EXIT.done;
}

// Whether the console runs the agent, and has a sign-in of the person's saved for it already.
async function savedAlready({ origin, token, call, EXIT, fail }, id) {
  const { product } = agents.agent(id);
  const me = await call(origin, '/api/cli/me', { token });
  if (me.status === 401) throw fail(`The sign-in to ${origin} ended. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
  if (me.status !== 200 || !me.body) throw fail(`${origin} answered ${me.status} for who is signed in. Nothing was sent.`);
  const saved = me.body.sessionSignIns?.[id];
  if (typeof saved !== 'boolean') throw fail(`${origin} does not run ${product} sessions. Nothing was sent.`, { code: EXIT.refused, status: 'refused' });
  return saved;
}

// Sends a checked sign-in as My settings' Save does. Each status gets words of this command's own, and nothing of the
// console's answer: a gateway, or a console other than Woodshed's, could echo the sign-in back in its error, and no
// check of the echo catches a short key for certain. The console's own log says why it refused.
// @returns {Promise<string|null>}  when the console says it was saved: a timestamp, or nothing, never other text
async function send({ origin, token, call, EXIT, fail }, id, value) {
  const pathname = id === 'codex' ? '/api/my/codex-auth' : `/api/my/agent-auth/${id}`;
  const sent = await call(origin, pathname, { method: 'POST', token, body: { value } });
  if (sent.status === 401) throw fail(`The sign-in to ${origin} ended. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
  if (sent.status === 403 || sent.status === 404) {
    throw fail(`${origin} did not take it (${sent.status}): a console from before the command line could save a sign-in. Save it on My settings.`, { code: EXIT.refused, status: 'refused' });
  }
  if (sent.status === 413) throw fail(`${origin} refused it (413): it is larger than the console takes. Save it on My settings.`, { code: EXIT.refused, status: 'refused' });
  if (sent.status === 429) throw fail(`${origin} refused it (429): too many calls just now. Try again in a minute.`, { code: EXIT.refused, status: 'refused' });
  if (sent.status >= 400 && sent.status < 500) throw fail(`${origin} refused it (${sent.status}). Its log says why; or save it on My settings.`, { code: EXIT.refused, status: 'refused' });
  if (sent.status !== 200 || sent.body?.set !== true) throw fail(`${origin} answered ${sent.status}. Try again, or save it on My settings.`);
  return typeof sent.body.savedAt === 'string' && ISO_TIME.test(sent.body.savedAt) ? sent.body.savedAt : null;
}

/** The computer, as the setup guides name it (shared/agents.cjs SETUP_OS), from Node's own platform. */
export function osOf(platform) {
  return platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : 'mac';
}

/**
 * Where a command is, as the shell would find it on this PATH, or null.
 * @param {string} bin @param {{env: object, platform: string}} where
 */
export function onPath(bin, { env = {}, platform = process.platform }) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  // Programs and cmd.exe scripts only: a PowerShell script is not one this command starts.
  const exts = platform === 'win32' ? String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter((e) => /^\.(exe|cmd|bat|com)$/i.test(e)) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, bin + ext.toLowerCase());
      try {
        if (fs.statSync(file).isFile()) {
          if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
          return file;
        }
      } catch { /* not here */ }
    }
  }
  return null;
}

// A path cmd.exe reads as nothing but a path: letters, digits, spaces and the few marks Windows paths use. Anything
// cmd.exe treats as its own (& | < > ^ % ! " and the rest) is refused, so a folder on PATH named to look like a command
// can never add one.
const PLAIN_WINDOWS_PATH = /^[A-Za-z]:\\[A-Za-z0-9 _.\-()\\]+$/;

/**
 * How to start a program the PATH found. On Windows an agent installed with npm is a `.cmd` (or `.bat`) script, which
 * only cmd.exe runs: spawn starts it by itself no more (EINVAL). Its arguments are this file's own fixed words (LOGIN),
 * never anything typed, and its path must be a plain one (PLAIN_WINDOWS_PATH) to go on cmd.exe's command line.
 * @returns {{file: string, args: string[], options: object}|{refused: string}}
 */
export function commandFor(bin, args, { platform = process.platform, env = {} } = {}) {
  const ext = platform === 'win32' ? path.extname(bin).toLowerCase() : '';
  if (ext === '.cmd' || ext === '.bat') {
    if (!PLAIN_WINDOWS_PATH.test(bin) || !args.every((a) => /^[a-z]+$/.test(a))) return { refused: `its path has characters cmd.exe would read as its own: ${bin}` };
    return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `""${bin}" ${args.join(' ')}"`], options: { windowsVerbatimArguments: true } };
  }
  return { file: bin, args, options: {} };
}

function runInherited(spawn, bin, binArgs, { env, platform }) {
  const how = commandFor(bin, binArgs, { platform, env });
  if (how.refused) return Promise.resolve({ code: null, error: how.refused });
  const { file, args, options } = how;
  return new Promise((resolve) => {
    // Its output goes to stderr, so --json's stdout stays this command's own lines. A spawn that throws (a program
    // Windows will not start this way) is said as a login that did not finish, never as a raw error.
    let child;
    try {
      child = spawn(file, args, { env, stdio: ['inherit', 2, 'inherit'], ...options });
    } catch (err) {
      resolve({ code: null, error: err.code ?? 'it could not be started' });
      return;
    }
    child.on('error', (err) => resolve({ code: null, error: err.code ?? 'error' }));
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
}

// What codex saved in the folder: its login, or an API key it was given, checked as My settings checks it. Never said.
function readCodexFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    return { found: err.code !== 'ENOENT' && err.code !== 'ENOTDIR', problem: `it could not be read (${err.code ?? 'error'})` };
  }
  if (text.length > MAX_CODEX_AUTH_CHARS) return { found: true, problem: 'that is too long for a Codex sign-in' };
  try {
    const auth = JSON.parse(text);
    if (typeof auth?.tokens?.access_token === 'string' || typeof auth?.OPENAI_API_KEY === 'string') return { found: true, value: text };
  } catch { /* said below */ }
  return { found: true, problem: 'it is not a Codex sign-in' };
}

/**
 * `woodshed sign-in <agent>`: the agent's own login, in a folder of its own, sent to the console. See the top of this file.
 */
async function loginCommand(ctx, id) {
  const { origin, token, env, json, say, emit, EXIT, fail } = ctx;
  const platform = ctx.platform ?? process.platform;
  const spawn = ctx.spawn ?? childSpawn;
  const how = LOGIN[id];
  const { product } = agents.agent(id);
  if (!token) throw fail(`Not signed in to ${origin}. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
  // Asked before anything runs here: a console that does not run the agent gets no login made for it.
  const saved = await savedAlready(ctx, id);

  let bin = onPath(how.bin, { env, platform });
  if (!bin) {
    const install = agents.setupGuide(id, osOf(platform)).steps[1].command ?? null;
    if (!install) throw fail(`${product} is not installed on this computer. Install it from its maker's site, then run this again.`, { code: EXIT.waiting, status: 'not-installed' });
    const yes = ctx.ask ? await ctx.ask(`${product} is not installed on this computer. Install it with its maker's installer?\n  ${install}\n[y/N] `) : null;
    if (yes !== true) {
      throw fail(`${product} is not installed on this computer${yes === false ? ', and nothing was installed' : ''}. Install it with:\n  ${install}\nthen run this again.`, { code: EXIT.waiting, status: 'not-installed' });
    }
    const shell = platform === 'win32' ? ['powershell', ['-NoProfile', '-Command', install]] : ['sh', ['-c', install]];
    const ran = await runInherited(spawn, shell[0], shell[1], { env, platform });
    if (ran.code !== 0) throw fail(`${product}'s installer did not finish (${ran.error ?? `exit ${ran.code ?? ran.signal}`}). Nothing was sent.`, { status: 'install-failed' });
    bin = onPath(how.bin, { env, platform });
    if (!bin) throw fail(`${product} is installed, but this terminal does not find ${how.bin} yet. Open a new terminal and run this again.`, { code: EXIT.waiting, status: 'not-on-path' });
  }

  // The folder only this login uses, removed whatever happens below. Under ~/.woodshed, readable by the person alone, and
  // not in the system's temporary folder, where codex will not make its helpers and warns that it did not.
  const base = path.join(ctx.home ?? os.homedir(), '.woodshed');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(base, `sign-in-${id}-`));
  // Ctrl-C while the login runs reaches this command too, which would end before the finally below: the folder is
  // removed first, then the command ends as an interrupted one does.
  const signals = ctx.signals ?? process;
  const ended = (code) => () => {
    fs.rmSync(dir, { recursive: true, force: true });
    (ctx.exit ?? process.exit)(code);
  };
  const onInt = ended(130);
  const onTerm = ended(143);
  signals.once('SIGINT', onInt);
  signals.once('SIGTERM', onTerm);
  try {
    fs.chmodSync(dir, 0o700);
    if (id === 'codex') fs.writeFileSync(path.join(dir, 'config.toml'), CODEX_CONFIG, { mode: 0o600 });
    const loginEnv = { ...env, [how.home]: dir };
    // Grok reads a path of its own first: the folder's own file is the one wanted here.
    if (id === 'grok') delete loginEnv.GROK_AUTH_PATH;
    if (!json) say(`Signing ${origin} in to ${product} with a login of its own. Your own ${product} login on this computer is not touched.`);
    const ran = await runInherited(spawn, bin, how.args, { env: loginEnv, platform });
    if (ran.code !== 0) throw fail(`${product}'s sign-in did not finish (${ran.error ?? `exit ${ran.code ?? ran.signal}`}). Nothing was sent.`, { code: EXIT.waiting, status: 'not-signed-in' });
    const file = path.join(dir, ...how.file);
    const read = id === 'codex' ? readCodexFile(file) : readSignInFile(id, { env: { [how.home]: dir }, home: dir });
    if (!read.found) throw fail(`${product} said it signed in, but saved no sign-in where it was asked to. Nothing was sent.`, { status: 'no-file' });
    if (read.problem) throw fail(`What ${product} saved is not ${aOr(product)} sign-in: ${read.problem}. Nothing was sent.`, { code: EXIT.refused, status: 'refused' });
    const savedAt = await send(ctx, id, read.value);
    if (json) emit({ event: 'sign-in', agent: id, console: origin, saved: true, replaced: saved, savedAt, separateLogin: true });
    say(`${saved ? 'Replaced' : 'Saved'} your ${product} sign-in on ${origin}. Nothing of it was kept on this computer.`);
    return EXIT.done;
  } finally {
    signals.removeListener('SIGINT', onInt);
    signals.removeListener('SIGTERM', onTerm);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
