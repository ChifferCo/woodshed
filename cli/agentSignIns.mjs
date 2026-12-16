// `woodshed sign-in <claude|codex|grok|opencode|antigravity>`: signs the console in to the agent with a login of its own. The agent's own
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
  // Claude Code prints its token rather than saving it: setup-token runs in a terminal of `script`'s, which records what
  // it prints into the folder, and the token is read from that record (tokenFromRecord). The token is its own, apart
  // from the login Claude Code uses on this computer, so there is no home to move.
  claude: { bin: 'claude', args: ['setup-token'], record: true },
  codex: { bin: 'codex', args: ['login'], home: 'CODEX_HOME', file: ['auth.json'] },
  grok: { bin: 'grok', args: ['login'], home: 'GROK_HOME', file: ['auth.json'] },
  opencode: { bin: 'opencode', args: ['auth', 'login'], home: 'XDG_DATA_HOME', file: ['opencode', 'auth.json'] },
  // agy keeps its login in the operating system's keyring unless told to keep a file (AGY_CLI_FORCE_FILE_TOKEN_STORAGE),
  // under its home's .gemini, as a review runs it (session/review.sh).
  antigravity: { bin: 'agy', args: [], home: 'HOME', file: ['.gemini', 'antigravity-cli', 'antigravity-oauth-token'], env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' } },
});
export const LOGIN_AGENTS = Object.freeze(Object.keys(LOGIN));

// Codex keeps a login in the operating system's keyring when it can, which leaves no file to send: in the folder made
// for it, its config says to keep it in auth.json (codex's own setting, cli_auth_credentials_store).
const CODEX_CONFIG = 'cli_auth_credentials_store = "file"\n';
// As My settings takes it (console/userSettings.mjs, checkCodexAuth).
const MAX_CODEX_AUTH_CHARS = 20_000;

export const SIGN_IN_USAGE = `Usage: woodshed sign-in <${LOGIN_AGENTS.join('|')}> [--console <url>] [--json]
Usage: woodshed sign-in push <${agents.OWN_ONLY_AGENTS.join('|')}> [--replace] [--console <url>] [--json]

Signs Woodshed in to an agent with a login of its own. It installs the agent if it is missing
(it asks first), opens your browser on the maker's sign-in page, and saves the login on My settings.
Nothing is kept on this computer, and your own login for that agent here is not touched.

  woodshed sign-in claude        Claude Code, on your Claude plan
  woodshed sign-in codex         Codex, on your ChatGPT plan
  woodshed sign-in grok          Grok Build
  woodshed sign-in opencode      OpenCode
  woodshed sign-in antigravity   Antigravity CLI, on your Google plan

Already signed in to Grok Build or OpenCode on this computer, and want Woodshed to use that login?
  woodshed sign-in push grok  (or opencode; --replace replaces one saved already)
A first Grok Build or OpenCode sign-in leaves reviews of your pull requests off for it:
woodshed config set grok-reviews on (or opencode-reviews) turns them on.`;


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
  const pathname = id === 'codex' ? '/api/my/codex-auth' : id === 'claude' ? '/api/my/claude-token' : `/api/my/agent-auth/${id}`;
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
  // A script is found too, so that the command can say why it is not started (commandFor).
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

/**
 * How to start a program the PATH found, or why it is not started. Never through a shell: on Windows that is a real
 * program alone (.exe, .com). An agent installed with npm there is a `.cmd` script, which only cmd.exe runs, and a path
 * from PATH is never put on a command line; its maker's own installer installs a program instead.
 * @returns {{file: string, args: string[]}|{refused: string}}
 */
export function commandFor(bin, args, { platform = process.platform } = {}) {
  if (platform === 'win32' && !/\.(exe|com)$/i.test(bin)) return { refused: `${path.basename(bin)} is a script (an install with npm), which this command does not start` };
  return { file: bin, args };
}

function runInherited(spawn, bin, binArgs, { env, platform }) {
  const how = commandFor(bin, binArgs, { platform });
  if (how.refused) return Promise.resolve({ code: null, error: how.refused });
  const { file, args } = how;
  return new Promise((resolve) => {
    // Its output goes to stderr, so --json's stdout stays this command's own lines. A spawn that throws (a program
    // Windows will not start this way) is said as a login that did not finish, never as a raw error.
    let child;
    try {
      child = spawn(file, args, { env, stdio: ['inherit', 2, 'inherit'] });
    } catch (err) {
      resolve({ code: null, error: err.code ?? 'it could not be started' });
      return;
    }
    child.on('error', (err) => resolve({ code: null, error: err.code ?? 'error' }));
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
}

// The token setup-token printed, from `script`'s record of it. Never said.
function readRecordedToken(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { found: false, problem: `it could not be read (${err.code ?? 'error'})` };
  }
  const value = tokenFromRecord(text);
  return value ? { found: true, value } : { found: false };
}

// A sign-in file the agent saved where it was told to, checked with the registry's own check. Never said.
function readAgentFile(id, file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { found: err.code !== 'ENOENT' && err.code !== 'ENOTDIR', problem: `it could not be read (${err.code ?? 'error'})` };
  }
  try {
    return { found: true, value: agents.checkSignIn(id, text) };
  } catch (err) {
    return { found: true, problem: err?.shown ? err.message : `it is not ${aOr(agents.agent(id).product)} sign-in` };
  }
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
 * The Claude token in what `claude setup-token` printed, as `script` recorded it: escape sequences taken out, a line it
 * wrapped onto joined back to it (its indent too), and a blank line (which setup-token prints after the token) kept as a
 * break.
 * @returns {string|null}
 */
export function tokenFromRecord(text) {
  const plain = String(text).replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\u001b./g, '')
    // A blank line ends what was printed before it; a single line break inside the token is where it wrapped.
    .replace(/\r/g, '').replace(/\n[ \t]*\n\s*/g, ' ').replace(/\n[ \t]*/g, '');
  const found = plain.match(/sk-ant-oat01-[A-Za-z0-9_-]{20,}/g);
  return found ? found[found.length - 1] : null;
}

// `script`, which gives a program a terminal of its own and records what it prints: BSD's on a Mac, util-linux's on Linux.
function recorded(bin, args, file, platform) {
  if (platform === 'darwin') return ['script', ['-q', file, bin, ...args]];
  return ['script', ['-q', '-e', '-c', [bin, ...args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' '), file]];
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
  if (how.record) {
    // setup-token needs `script`, which Windows has not; and it shows the token on the terminal it runs in, which `script`
    // passes on as it is: on a terminal that is the screen, as Claude Code always shows it, but output sent to a file or a
    // pipe would keep a year-long token there. So it runs on a terminal alone.
    if (platform === 'win32') throw fail(`woodshed sign-in ${id} runs on a Mac or Linux. On Windows, sign in by hand on My settings (By hand on the ${product} card).`, { code: EXIT.waiting, status: 'not-here' });
    if (!ctx.terminal) throw fail(`woodshed sign-in ${id} runs in a terminal only, with nothing redirected: ${product} shows its token on the screen, which must not go to a file. Run it in a terminal, or sign in by hand on My settings.`, { code: EXIT.waiting, status: 'needs-terminal' });
  }

  let bin = onPath(how.bin, { env, platform });
  const install = agents.setupGuide(id, osOf(platform)).steps[1].command ?? null;
  // One this command will not start (an npm install's script on Windows): its maker's installer puts a program instead.
  const scriptOnly = bin && commandFor(bin, how.args, { platform }).refused;
  if (scriptOnly) {
    throw fail(`${product} is installed here as ${scriptOnly.replace(/^\S+ is /, '')}. Install it with its maker's installer${install ? `:\n  ${install}\n` : ' '}then run this again.`, { code: EXIT.waiting, status: 'not-installed' });
  }
  if (!bin) {
    if (!install) throw fail(`${product} is not installed on this computer. Install it from its maker's site, then run this again.`, { code: EXIT.waiting, status: 'not-installed' });
    const yes = ctx.ask ? await ctx.ask(`${product} is not installed on this computer. Install it with its maker's installer?\n  ${install}\n[y/N] `) : null;
    if (yes !== true) {
      throw fail(`${product} is not installed on this computer${yes === false ? ', and nothing was installed' : ''}. Install it with:\n  ${install}\nthen run this again.`, { code: EXIT.waiting, status: 'not-installed' });
    }
    // The registry's own installer line (shared/agents.cjs SETUP), never anything typed or found here.
    const shell = platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-Command', install]] : ['sh', ['-c', install]];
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
    const loginEnv = { ...env, ...(how.home ? { [how.home]: dir } : {}), ...how.env };
    // Grok reads a path of its own first: the folder's own file is the one wanted here.
    if (id === 'grok') delete loginEnv.GROK_AUTH_PATH;
    if (!json) say(`Signing ${origin} in to ${product} with a login of its own. Your own ${product} login on this computer is not touched.`);
    if (!json && id === 'antigravity') say('In agy: choose Google OAuth, sign in with your personal Google account in the browser, then type /exit.');
    const record = path.join(dir, 'record');
    const [file0, args0] = how.record ? recorded(bin, how.args, record, platform) : [bin, how.args];
    const ran = await runInherited(spawn, file0, args0, { env: loginEnv, platform });
    if (ran.code !== 0) throw fail(`${product}'s sign-in did not finish (${ran.error ?? `exit ${ran.code ?? ran.signal}`}). Nothing was sent.`, { code: EXIT.waiting, status: 'not-signed-in' });
    const read = how.record ? readRecordedToken(record) : id === 'codex' ? readCodexFile(path.join(dir, ...how.file))
      : id === 'antigravity' ? readAgentFile(id, path.join(dir, ...how.file)) : readSignInFile(id, { env: { [how.home]: dir }, home: dir });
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
