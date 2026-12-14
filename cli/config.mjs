// `woodshed config`: your choices on the console's My settings page, read and set from the command line, through the
// page's own routes and their own checks (console/cliConfig.mjs lists the routes it reaches). Never a secret: the
// Claude token, the Codex sign-in, env values and your own files stay on My settings.
//
//   woodshed config list
//   woodshed config get <key>
//   woodshed config set <key> <value> [--no-wait]
//
// A set is never made by the command line's token alone: the console keeps it waiting for the person's own yes, in a
// dialog on any page of the console they have open, or at the link printed here (console/configConfirm.mjs). The token
// may be an agent's, and an agent's client may approve its own calls. set waits for the answer (2 minutes at most,
// --no-wait not at all), and exits 2 with the link while it is still waiting: once it is answered, `config get` says what
// was saved. The same set again before then waits on the same yes; after it, a switch or default-repo asks anew.

import { printable } from './sessions.mjs';

// `default` is every reviewer's own; else `claude=sonnet,codex=gpt-6.3-astra`, sent as the console's models object. A word that
// is not reviewer=model is sent as it is, for the console to refuse as it does the page's (it never echoes a value back).
function reviewModelsBody(value) {
  if (value === 'default') return {};
  const models = {};
  for (const word of String(value).split(/[\s,]+/).filter(Boolean)) {
    const at = word.indexOf('=');
    // A word with no model (`codex`) is a typo, not a reset: the console replaces every pick with what it is sent.
    if (at < 1 || at === word.length - 1) return null;
    models[word.slice(0, at)] = word.slice(at + 1);
  }
  // Nothing but separators is no pick: only `default` clears every one.
  return Object.keys(models).length ? models : null;
}

export const CONFIG_UNAVAILABLE = 'config-unavailable';
// A number with its unit: 1 hour, 4 hours (the console's units are plurals).
const withUnit = (value, unit) => `${value} ${Number(value) === 1 ? String(unit).replace(/s$/, '') : unit}`;
const CLI_CONSOLE_CONFIG_PATH = '/api/cli/config/console';
const CONSOLE_SETTINGS_PATH = '/api/console-settings';
const HOST_CONFIG_PATH = '/api/cli/config/host';
// What a config write sends to say it waits for the person's yes (console/configConfirm.mjs, CONFIRMS_HEADER).
const CONFIRMS_HEADER = 'x-woodshed-confirms';

// How long set waits for the person's yes, and how often it asks: an agent's call should not outlive its client's.
const CONFIRM_WAIT_MS = 120_000;
const CONFIRM_POLL_MS = 2000;
// What the console sends back as the change's own page, and nothing else is followed (an origin is never taken from it).
const PENDING_PATH_RE = /^\/settings\?confirm=([0-9a-f]{32})$/;

// Each key, the route that sets it, what it sends, and what it says after a change that does not reach a running
// session. `values` is what the command line offers; the console checks what it is sent, as it does the page's.
export const CONFIG_KEYS = Object.freeze({
  terminal: {
    values: ['tmux', 'herdr'],
    about: 'what your private sessions run their agent in',
    path: '/api/my/terminal',
    body: (value) => ({ terminal: value }),
    after: 'Your next private session starts in it; running ones keep theirs.',
  },
  reviews: {
    values: ['none', 'claude', 'codex', 'both', 'default'],
    about: 'who reviews your pull requests; default is every reviewer that can run here, Grok Build and OpenCode included when their sign-in is on for reviews, and reviewers joined with + (claude+grok) are your own choice. A sign-in saved before that default, or found in the secret store without a save on My settings since, stays out until this is set to default',
    path: '/api/my/reviews',
    body: (value) => ({ choice: value === 'default' ? null : value }),
    after: 'It applies to the next review.',
  },
  'review-models': {
    values: null,
    hint: 'default, or reviewer=model words such as claude=sonnet,codex=gpt-6.3-astra',
    about: 'the model each reviewer runs on in reviews of your pull requests; a reviewer you name no model for runs on its default (Claude Code on opus, the others on their own). Claude Code takes opus, sonnet, haiku or fable; the others a model name their sign-in has, OpenCode as provider/model',
    path: '/api/my/reviews',
    body: (value) => ({ models: reviewModelsBody(value) }),
    after: 'It applies to the next review.',
  },
  'codex-reviews': {
    values: ['on', 'off'],
    about: 'reviews of your pull requests run Codex on your own sign-in (saved on My settings)',
    path: '/api/my/codex-auth/reviews',
    body: (value) => ({ on: value === 'on' }),
    after: 'It applies to the next review.',
  },
  'grok-reviews': {
    values: ['on', 'off'],
    about: 'reviews of your pull requests may run Grok Build on your own sign-in (saved on My settings); the default includes it while this is on, except a sign-in saved before that default, or found in the secret store without a save on My settings since, which stays out until reviews is set to default. A sign-in first saved with woodshed sign-in push starts this off until you set it on. A saved choice that leaves it out does not unless none of that choice can run',
    path: '/api/my/agent-auth/grok/reviews',
    body: (value) => ({ on: value === 'on' }),
    after: 'It applies to the next review.',
  },
  'opencode-reviews': {
    values: ['on', 'off'],
    about: 'reviews of your pull requests may run OpenCode on your own API key (saved on My settings); the default includes it while this is on, except a sign-in saved before that default, or found in the secret store without a save on My settings since, which stays out until reviews is set to default. A sign-in first saved with woodshed sign-in push starts this off until you set it on. A saved choice that leaves it out does not unless none of that choice can run',
    path: '/api/my/agent-auth/opencode/reviews',
    body: (value) => ({ on: value === 'on' }),
    after: 'It applies to the next review.',
  },
  'claude-token-shared': {
    values: ['on', 'off'],
    about: 'shared sessions you start (from GitHub or the console), and questions you ask the bot in Slack, run on your own Claude token (saved on My settings)',
    path: '/api/my/claude-token/shared',
    body: (value) => ({ on: value === 'on' }),
    after: 'It applies from now on to each shared session and Slack question you started, when it starts or is resumed, by you or anyone else; running ones keep theirs.',
  },
  'default-repo': {
    values: null,
    hint: 'a repo you can start sessions on, as owner/name or its name on the console',
    about: 'the repo New session and woodshed session new open on',
    path: '/api/my/projects/default',
    body: (value) => ({ project: value }),
    after: null,
  },
  'github-name': {
    values: null,
    hint: 'one line, without < or >',
    about: 'the name your sessions\' commits say, once GitHub is connected on My settings',
    path: '/api/my/github/identity',
    body: (value, current) => ({ name: value, email: current['github-email'] }),
    after: 'Your next session commits with it.',
  },
  'github-email': {
    values: null,
    hint: 'an email address',
    about: 'the email your sessions\' commits say, once GitHub is connected on My settings',
    path: '/api/my/github/identity',
    body: (value, current) => ({ name: current['github-name'], email: value }),
    after: 'Your next session commits with it.',
  },
});

// What people may reach for that is, or holds, a secret: refused with a pointer to My settings, never sent.
const SECRET_KEYS = new Set([
  'claude-token', 'token', 'anthropic-api-key', 'codex-auth', 'codex-sign-in', 'codex', 'openai-api-key', 'gemini-api-key',
  'tmux-conf', 'tmux', 'env', 'env-files', 'files', 'own-files', 'instructions', 'repo-settings', 'tunnel-token',
]);

export const CONFIG_USAGE = `Usage: woodshed config <command> [--console <url>] [--json]

Your choices on the console's My settings page. Secrets (your Claude token, Codex sign-in, env values, files) are
never read or set here: save them on My settings.

Commands:
  list                    every choice and its value
  get <key>               one choice's value
  set <key> <value>       change it, once you confirm it on the console
      --no-wait           print the link to confirm it at, and do not wait

  --scope console         Console settings' limits and retention instead, for everyone on the console (an admin's):
                          config list --scope console names each, with its unit and whether it is its default

A set waits for your yes on the console: a dialog opens on any page of it you have open, or at the link it prints.
Nothing changes unless you confirm it there.

Keys:
${Object.entries(CONFIG_KEYS).map(([key, k]) => `  ${key.padEnd(21)}${k.values ? k.values.join(' | ') : k.hint}\n  ${''.padEnd(21)}${k.about}`).join('\n')}

Exit codes: 0 done, 2 not signed in or still waiting for your yes, 3 refused (an unknown key, a value that is not one,
a secret, a change My settings needs first, or one you denied), 1 anything else.`;

// No message repeats what was typed and refused, key or value: a token or key typed in the wrong place must never land
// in a terminal's scrollback or an agent's captured output. The keys and valid values are listed instead.

/**
 * @param {{origin: string|null, rest: string[]}} args
 * @param {{call: Function, token: string|null, stdout: {write: Function}, say: (text: string) => void,
 *          emit: (o: object) => void, json: boolean, fail: (message: string, opts?: object) => Error, EXIT: object}} ctx
 * @returns {Promise<number>}  the exit code
 */
export async function configCommand({ origin, rest }, ctx) {
  const { call, say, emit, json, fail, EXIT } = ctx;
  const sleep = ctx.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const tell = ctx.tell ?? say;
  const now = ctx.now ?? Date.now;
  // set's --no-wait, read by woodshed.mjs from the words before any `--` (a value after it that reads the same is a value).
  const noWait = ctx.noWait === true;
  const [sub, ...words] = rest;
  if (noWait && sub !== 'set') throw fail('--no-wait goes with config set');
  if (!sub || sub === 'help') {
    ctx.stdout.write(`${CONFIG_USAGE}\n`);
    return sub ? EXIT.done : EXIT.failed;
  }
  const refused = (message) => fail(message, { code: EXIT.refused, status: 'refused' });
  const settingsPage = () => `${origin}/settings`;
  const arity = { list: 0, get: 1, set: 2 };
  if (!Object.hasOwn(arity, sub)) throw fail(`not a config command: use list, get or set\n\n${CONFIG_USAGE}`);
  const shape = arity[sub];
  const [key, value] = words;
  // A secret's key first, before anything that could print what follows it: `config set env A=<key> B=<key>`.
  if (shape > 0 && key !== undefined && SECRET_KEYS.has(key.toLowerCase())) {
    throw refused(`${key.toLowerCase()} is a secret, or holds one: woodshed config never reads or sets one. Save it on My settings: ${settingsPage()}`);
  }
  if (words.length < shape) throw fail(`usage: woodshed config ${sub}${shape > 0 ? ' <key>' : ''}${shape > 1 ? ' <value>' : ''}`);
  if (words.length > shape) throw fail(`too many words for config ${sub}: put a value with spaces in quotes`);
  // --scope console: Console settings' limits and retention, an admin's, whose keys the console names (consoleConfig).
  const consoleScope = ctx.scope === 'console';
  // Any other scope is the program the console runs in, whose settings and keys it names (hostConfig).
  const hostScope = ctx.scope && !['my', 'console'].includes(ctx.scope) ? ctx.scope : null;
  const myScope = !consoleScope && !hostScope;
  if (myScope && key !== undefined && !Object.hasOwn(CONFIG_KEYS, key)) throw refused(`not a config key. Keys: ${Object.keys(CONFIG_KEYS).join(', ')}`);
  const spec = key && myScope ? CONFIG_KEYS[key] : null;
  const getCommand = `woodshed config get ${key}${myScope ? '' : ` --scope ${ctx.scope}`}`;
  // Set by a confirmed change's answer: whether its Confirm changed anything.
  let confirmedChanged = null;
  if (sub === 'set' && myScope && key === 'review-models' && reviewModelsBody(value) === null) {
    throw refused(`review-models takes default, or reviewer=model words such as claude=sonnet,codex=gpt-6.3-astra`);
  }
  // A switch's on or off is turned into true or false here, so it is checked here, and so is a value of a fixed list
  // (terminal): the person is never asked to confirm one the console would refuse. Every other value the console checks,
  // as it does the page's, when the person confirms it (reviews also takes reviewers joined with +).
  if (sub === 'set' && spec?.values && key !== 'reviews' && !spec.values.includes(value)) {
    throw refused(`not a value ${key} takes. Valid: ${spec.values.join(', ')}`);
  }
  if (!ctx.token) {
    if (json) emit({ event: 'error', status: 'signed-out', error: `not signed in to ${origin}` });
    say(`Not signed in to ${origin}. Run: woodshed login --console ${origin}`);
    return EXIT.waiting;
  }

  async function ask(pathname, { method = 'GET', body, timeoutMs } = {}) {
    // A write says this command line waits for the person's yes: a console answers one that does not say so (an older
    // woodshed) with a refusal and the link, never a 202 it would take for the change made.
    const headers = method === 'POST' ? { [CONFIRMS_HEADER]: '1' } : {};
    const out = await call(origin, pathname, { method, body, token: ctx.token, headers, ...(timeoutMs ? { timeoutMs } : {}) });
    const why = printable(out.body?.error);
    if (out.status === 401) {
      throw fail(`The sign-in to ${origin} ended: ${why ?? 'it was revoked, or it expired'}. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
    }
    // A change the console no longer has is no old console: the caller says what it means (confirmed below).
    if (out.status === 404 && pathname.startsWith('/api/cli/config/pending/')) return { refusal: { status: 404, error: why ?? 'no such change' } };
    // A scope this console has not: its answer names the ones it has. One from before the scopes answers no reason.
    if (out.status === 404 && pathname.startsWith(HOST_CONFIG_PATH) && why) return { refusal: { status: 404, error: why } };
    if (out.status === 404 && (method === 'GET' || !why)) throw fail(`${origin} answered 404: a console from before woodshed config`, { status: CONFIG_UNAVAILABLE });
    if (out.status === 403 && /does not reach this/.test(why ?? '')) throw fail(`${origin} does not let the command line change ${key ?? 'settings'}: a console from before woodshed config`);
    if (out.status >= 400) return { refusal: { status: out.status, error: why ?? `${origin} answered ${out.status}` } };
    if (!out.body || typeof out.body !== 'object') throw fail(`${origin} answered ${out.status} with no JSON: not a Woodshed console`);
    return { status: out.status, body: out.body };
  }

  // What the console says, made printable: a key it does not know is left out, so a console never adds lines here.
  const view = (body) => Object.fromEntries(Object.keys(CONFIG_KEYS).map((k) => [k, printable(body[k]) ?? null]));

  if (consoleScope) return consoleConfig();
  if (hostScope) return hostConfig();

  // The settings of the program the console runs in, under its scope: what its hook lists, each `on`/`off` or a line of
  // text, with the same yes on the console as any set. The program says who may read or change each.
  async function hostConfig() {
    const read = await ask(`${HOST_CONFIG_PATH}?scope=${encodeURIComponent(hostScope)}`);
    if (read.refusal) throw read.refusal.status === 404 || read.refusal.status === 403 ? refused(read.refusal.error) : fail(read.refusal.error);
    const label = printable(read.body.label) ?? hostScope;
    const list = (Array.isArray(read.body.settings) ? read.body.settings : []).map((s) => ({ key: printable(s.key), label: printable(s.label), kind: s.kind === 'switch' ? 'switch' : 'text', value: printable(s.value) ?? '' }));
    if (sub === 'list') {
      if (json) emit({ console: origin, scope: hostScope, label, config: Object.fromEntries(list.map((s) => [s.key, s.value])), settings: list });
      else for (const s of list) say(`${s.key.padEnd(26)}${s.value || '(none)'}`);
      return EXIT.done;
    }
    const setting = list.find((s) => s.key === key);
    if (!setting) throw refused(`not one of ${label}. Keys: ${list.map((s) => s.key).join(', ') || 'none'}`);
    if (sub === 'get') {
      if (json) emit({ key, scope: hostScope, value: setting.value });
      else say(setting.value);
      return EXIT.done;
    }
    if (setting.kind === 'switch' && !['on', 'off'].includes(value)) throw refused(`not a value ${key} takes. Valid: on, off`);
    const out = await ask(HOST_CONFIG_PATH, { method: 'POST', body: { scope: hostScope, key, value } });
    if (out.refusal) throw out.refusal.status >= 400 && out.refusal.status < 500 ? refused(out.refusal.status === 400 ? `not a value ${key} takes: ${out.refusal.error}` : out.refusal.error) : fail(out.refusal.error);
    const made = out.status === 202 ? await confirmed(out.body.pending) : out.body;
    if (typeof made === 'number') return made;
    const after = (Array.isArray(made.settings) ? made.settings : []).find((s) => s.key === key);
    const now = after ? printable(after.value) : null;
    if (json) emit({ event: 'set', scope: hostScope, key, value: now, changed: confirmedChanged ?? now !== setting.value });
    else say(`${key} is ${now ?? '(unknown)'} (${label}).`);
    return EXIT.done;
  }

  // Console settings' limits and retention, for an admin: everyone's, the same yes on the console as any set.
  async function consoleConfig() {
    const read = await ask(CLI_CONSOLE_CONFIG_PATH);
    if (read.refusal) throw read.refusal.status === 403 ? refused(`${read.refusal.error}: Console settings are an admin's`) : fail(read.refusal.error);
    const list = (Array.isArray(read.body.settings) ? read.body.settings : []).map((s) => ({
      key: printable(s.key), id: typeof s.id === 'string' ? s.id : null, label: printable(s.label), unit: printable(s.unit),
      value: Number(s.value), min: Number(s.min), max: Number(s.max), step: Number(s.step), set: s.set === true,
    }));
    if (sub === 'list') {
      if (json) emit({ console: origin, scope: 'console', config: Object.fromEntries(list.map((s) => [s.key, s.value])), settings: list.map(({ id, ...s }) => s) });
      else for (const s of list) say(`${s.key.padEnd(26)}${withUnit(s.value, s.unit)}${s.set ? '' : ' (default)'}`);
      return EXIT.done;
    }
    const setting = list.find((s) => s.key === key);
    if (!setting) throw refused(`not a Console setting. Keys: ${list.map((s) => s.key).join(', ')}`);
    if (sub === 'get') {
      if (json) emit({ key, scope: 'console', value: setting.value, unit: setting.unit });
      else say(String(setting.value));
      return EXIT.done;
    }
    // A number of its unit; its bounds and steps are the console's to check, as the page's are.
    const number = Number(String(value).trim());
    if (String(value).trim() === '' || !Number.isFinite(number)) throw refused(`${key} takes a number of ${setting.unit}, from ${setting.min} to ${setting.max}`);
    const out = await ask(CONSOLE_SETTINGS_PATH, { method: 'POST', body: { values: { [setting.id]: number } } });
    if (out.refusal) throw await refusalOf(out.refusal);
    const made = out.status === 202 ? await confirmed(out.body.pending) : out.body;
    if (typeof made === 'number') return made;
    const after = (Array.isArray(made.settings) ? made.settings : []).find((s) => s.key === key);
    const now = after ? Number(after.value) : null;
    if (json) emit({ event: 'set', scope: 'console', key, value: now, unit: setting.unit, changed: confirmedChanged ?? now !== setting.value });
    else say(`${key} is ${now === null ? '(unknown)' : withUnit(now, setting.unit)}, for everyone on ${origin}.`);
    return EXIT.done;
  }

  const read = await ask('/api/cli/config');
  if (read.refusal) throw fail(read.refusal.error);
  // A console from before model picks would take the models-only body as `choice: null` and reset who reviews.
  if (sub === 'set' && key === 'review-models' && !Object.hasOwn(read.body, 'review-models')) {
    throw fail(`${origin} is a console from before review models: it would reset who reviews. Update it first`);
  }
  const current = view(read.body);
  // What is sent back (the other half of the git identity) is the console's own text, never the printable copy: that
  // would save a mark printable() took out as a space.
  const stored = Object.fromEntries(Object.keys(CONFIG_KEYS).map((k) => [k, typeof read.body[k] === 'string' ? read.body[k] : null]));

  if (sub === 'list') {
    if (json) {
      emit({ console: origin, config: current });
      return EXIT.done;
    }
    for (const k of Object.keys(CONFIG_KEYS)) say(`${k.padEnd(21)}${current[k] ?? '(none)'}`);
    return EXIT.done;
  }
  if (sub === 'get') {
    if (json) emit({ key, value: current[key] });
    else say(current[key] ?? '');
    return EXIT.done;
  }

  // The git identity is saved whole: with no value yet for the other half, the person is never asked to confirm a change
  // the console would refuse.
  const otherHalf = { 'github-name': 'github-email', 'github-email': 'github-name' }[key];
  if (otherHalf && stored[otherHalf] === null) {
    // Neither half is what the console says until GitHub is connected.
    if (stored[key] === null) throw refused(`connect GitHub first, or set both the name and the email, on My settings: ${settingsPage()}`);
    throw refused(`${otherHalf} has no value yet, and the name and email are saved together: set both on My settings: ${settingsPage()}`);
  }
  let sent = value;
  if (key === 'default-repo') sent = await projectName(value);
  const out = await ask(spec.path, { method: 'POST', body: spec.body(sent, stored) });
  if (out.refusal) throw await refusalOf(out.refusal);
  // A console from before confirmation made the change and answered with the config; one since keeps it waiting (202).
  const made = out.status === 202 ? await confirmed(out.body.pending) : out.body;
  if (typeof made === 'number') return made;
  const after = view(made);
  const changed = confirmedChanged ?? (made[key] ?? null) !== stored[key];
  const note = changed ? spec.after : null;
  if (json) emit({ event: 'set', key, value: after[key], changed, ...(note ? { note } : {}), config: after });
  else say(`${key} is ${after[key] ?? '(none)'}.${note ? ` ${note}` : ''}`);
  return EXIT.done;

  // The change waits for its person's yes on the console: the config once they confirmed it, or the exit code to end
  // with (2 still waiting, with the link). What the console said of it is shown as it said it, made printable.
  async function confirmed(pending) {
    const match = PENDING_PATH_RE.exec(pending?.path ?? '');
    if (!match) throw fail(`${origin} kept the change waiting for your yes, but gave no link to it`);
    const [, id] = match;
    const url = `${origin}${pending.path}`;
    // Which settings, never their values: what was typed is not repeated here (above), and the dialog shows the person
    // the value, on the console.
    const settings = (Array.isArray(pending.rows) ? pending.rows : []).map((r) => printable(r?.what)).filter(Boolean);
    const expiresAt = printable(pending.expiresAt);
    if (json) emit({ event: 'pending', key, url, expiresAt, settings });
    // On stderr: stdout stays the value set, for a script.
    else tell(`Waiting for your yes on ${origin} to change ${settings.join(', ') || key}: a dialog asks on any page of it you have open, or open ${url}`);
    const stillWaiting = () => {
      if (json) emit({ event: 'waiting', status: 'confirm', key, url, expiresAt, error: `Not changed yet: it waits for your yes on the console until ${expiresAt}. Confirm it at ${url}; once you have, ${getCommand} shows what was saved.` });
      else tell(`Not changed yet: confirm it at ${url}. Once you have, ${getCommand} shows what was saved.`);
      return EXIT.waiting;
    };
    if (noWait) return stillWaiting();
    // By the clock, each pause and read held to what is left: the 2 minutes are a deadline a caller can count on (an
    // agent's tool call may have one of its own), however slow the console answers.
    const deadline = now() + CONFIRM_WAIT_MS;
    for (;;) {
      if (deadline - now() <= 0) break;
      await sleep(Math.min(CONFIRM_POLL_MS, deadline - now()));
      const left = deadline - now();
      if (left <= 0) break;
      let read;
      try {
        read = await ask(`/api/cli/config/pending/${id}`, { timeoutMs: left });
      } catch (err) {
        // A read cut by the deadline is the wait running out, not a failure: the change still waits on the console.
        if (deadline - now() <= 0) break;
        throw err;
      }
      // Kept in the console's memory alone: a restart forgets it, and it may or may not have been confirmed before.
      if (read.refusal?.status === 404) {
        throw fail(`${origin} no longer has this change (it restarted, or it was answered over 10 minutes ago). ${getCommand} shows what is saved; set it again to ask again.`, { code: EXIT.waiting, status: 'confirm' });
      }
      if (read.refusal) throw fail(read.refusal.error);
      const state = read.body.pending?.state;
      if (state === 'waiting') continue;
      if (state === 'confirmed' && read.body.config && typeof read.body.config === 'object') {
        // The console's word on whether this yes changed anything: another may have saved the same before it.
        if (typeof read.body.pending.changed === 'boolean') confirmedChanged = read.body.pending.changed;
        return read.body.config;
      }
      if (state === 'denied') throw refused('You said no on the console: nothing changed.');
      if (state === 'refused') throw await refusalOf({ status: Number(read.body.pending.status) || 400, error: printable(read.body.pending.error) ?? 'the console refused it' });
      if (state === 'expired') throw fail(`Not confirmed in time: nothing changed. Run the same set again to ask again.`, { code: EXIT.waiting, status: 'confirm' });
      throw fail(`${origin} answered a state set does not know: ${printable(state) ?? 'none'}`);
    }
    return stillWaiting();
  }

  // default-repo takes owner/name, as session new's --repo does, or the console's name for it.
  async function projectName(typed) {
    const projects = await ask('/api/my/projects');
    if (projects.refusal) throw fail(projects.refusal.error);
    const list = Array.isArray(projects.body.projects) ? projects.body.projects : [];
    const wanted = typed.toLowerCase();
    const found = list.find((p) => String(p.repo ?? '').toLowerCase() === wanted) ?? list.find((p) => String(p.name ?? '').toLowerCase() === wanted);
    if (found?.name) return found.name;
    const yours = list.map((p) => printable(p.repo ?? p.name, 100)).join(', ') || 'none';
    throw refused(`You cannot start sessions on that repo on ${origin}: it is not one of its repos, or you have no write access to it. Valid: ${yours}`);
  }

  // The console's refusal, with what is valid: a value it does not take (400), or a step My settings needs first (409:
  // a token or sign-in to save, GitHub to connect).
  async function refusalOf({ status, error }) {
    // A Console setting's: the console's reason as it is (its bounds, or that only an admin may).
    if (!spec) return status >= 400 && status < 500 ? refused(status === 400 ? `not a value ${key} takes: ${error}` : error) : fail(error);
    if (status === 400) {
      const valid = spec.values ? spec.values.join(', ') : spec.hint;
      // The git identity is saved whole: a half with no value yet is what was refused, not what was typed.
      const other = { 'github-name': 'github-email', 'github-email': 'github-name' }[key];
      if (other && stored[other] === null) return refused(`${other} has no value yet, and the name and email are saved together: set both on My settings: ${settingsPage()}`);
      return refused(`not a value ${key} takes: ${error}. Valid: ${valid}`);
    }
    if (status === 409) return refused(`${error}. On My settings: ${settingsPage()}`);
    if (status === 403) return refused(error);
    return fail(error);
  }
}
