// `woodshed config`: a person's choices on My settings, read and set with the command line's token (cliSessions.mjs),
// through the page's own routes and their own checks. Never a secret: not the Claude token, the Codex sign-in, env
// values, files or tmux lines, which stay on My settings.
//
//   GET  /api/cli/config                     the choices below, and nothing else
//   POST /api/my/terminal                    terminal
//   POST /api/my/reviews                     reviews
//   POST /api/my/codex-auth/reviews          codex-reviews
//   POST /api/my/agent-auth/<agent>/reviews  grok-reviews and opencode-reviews (never the sign-in itself, which is the
//                                            same path without /reviews, and stays on My settings)
//   POST /api/my/claude-token/shared         claude-token-shared
//   POST /api/my/projects/default            default-repo
//   POST /api/my/github/identity             github-name and github-email
//
// The token never makes a write itself: each waits for its person's yes on a page (configConfirm.mjs), and Confirm runs
// it as the page's does, by the same code. What the command line gets back is this view alone, never the page's whole
// answer (myView, which says more of the person than the command line asks for).
//
//   GET  /api/cli/config/pending/<id>        a write's answer: waiting, confirmed (with the view), denied, refused, expired
//
// And Console settings' limits and retention, for an admin (`woodshed config --scope console`): the same yes, and the
// admin's rights checked when the change is asked and again when it is confirmed.
//
//   GET  /api/cli/config/console             every limit and retention setting (consoleSettings.mjs), its value and bounds
//   POST /api/console-settings               {values: {<setting>: <number>}}, the page's own save of them
//
// And the settings of a program the console is embedded in (its `hostSettings` hook, console/README.md, "Embedding the
// console"), under the scope it names (`woodshed config --scope <scope>`), with the same yes:
//
//   GET  /api/cli/config/host?scope=<scope>  its settings, as its hook lists them for the token's person
//   POST /api/cli/config/host                {scope, key, value}: kept for the yes, then made by the hook's `apply`

import agents from '../shared/agents.cjs';
import { secretContent } from '../shared/secretLike.mjs';
import { SETTINGS } from './consoleSettings.mjs';
import { TERMINALS } from './userSettings.mjs';

export const CLI_CONFIG_PATH = '/api/cli/config';
export const CLI_CONSOLE_CONFIG_PATH = '/api/cli/config/console';
export const CONSOLE_SETTINGS_PATH = '/api/console-settings';
export const HOST_CONFIG_PATH = '/api/cli/config/host';

const MY_WRITE_RE = /^\/api\/my\/(terminal|reviews|codex-auth\/reviews|agent-auth\/(?:grok|opencode)\/reviews|claude-token\/shared|projects\/default|github\/identity)$/;
const CONSOLE_WRITE_RE = /^\/api\/console-settings$/;
const HOST_RE = /^\/api\/cli\/config\/host$/;

export const CONFIG_ROUTES = Object.freeze([
  ['GET', /^\/api\/cli\/config$/],
  ['POST', MY_WRITE_RE],
  // A write's answer, once its person has said yes or no on the console (configConfirm.mjs).
  ['GET', /^\/api\/cli\/config\/pending\/[0-9a-f]{32}$/],
  // Console settings' limits and retention, for an admin (checked by the console, not here: a route this lists is
  // only one the token may reach). Not its other saves (the Slack channel, repos, webhooks): never reachable this way.
  ['GET', /^\/api\/cli\/config\/console$/],
  ['POST', CONSOLE_WRITE_RE],
  // An embedding program's own settings (hostSettings): read, and asked to change.
  ['GET', HOST_RE],
  ['POST', HOST_RE],
]);

/** @returns {boolean}  one of the writes above, each kept for its person's yes */
export function isConfigWrite(pathname) {
  return MY_WRITE_RE.test(pathname) || CONSOLE_WRITE_RE.test(pathname) || HOST_RE.test(pathname);
}

// An embedding program's settings, as the command line and the dialog take them: what its hook lists is checked here,
// and anything else of it is dropped, so a program's mistake never reaches a terminal or a page as it was.
export const HOST_SCOPE_RE = /^[a-z][a-z-]{0,19}$/;
const HOST_KEY_RE = /^[a-z][a-z0-9-]{0,63}$/;
const HOST_MAX = 50;
const oneLine = (v, most) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, most) : '');

/**
 * The program's scope as it declared it, or null when it declared none the command line can name.
 * @param {object|null} hostSettings  the hook
 * @returns {{scope: string, label: string, note: string}|null}
 */
export function hostScopeOf(hostSettings) {
  if (!hostSettings || typeof hostSettings.list !== 'function' || typeof hostSettings.apply !== 'function') return null;
  if (typeof hostSettings.scope !== 'string' || !HOST_SCOPE_RE.test(hostSettings.scope) || ['my', 'console'].includes(hostSettings.scope)) return null;
  return { scope: hostSettings.scope, label: oneLine(hostSettings.label, 60) || 'Settings', note: oneLine(hostSettings.note, 200) };
}

/**
 * What the program's `list` answered, made safe to hand on: each `{key, label, kind, value}`, a `kind` of `switch`
 * (`on`/`off`) or `text` (one line), and nothing that looks like a key or token (keyLike) as a value.
 * @returns {{key: string, label: string, kind: 'switch'|'text', value: string, help?: string}[]}
 */
export function hostSettingsView(listed) {
  if (!Array.isArray(listed)) return [];
  const out = [];
  for (const s of listed.slice(0, HOST_MAX)) {
    if (!s || typeof s !== 'object' || !HOST_KEY_RE.test(String(s.key ?? '')) || out.some((o) => o.key === s.key)) continue;
    const kind = s.kind === 'switch' ? 'switch' : 'text';
    const value = kind === 'switch' ? (s.value === true || s.value === 'on' ? 'on' : 'off') : oneLine(s.value ?? '', 200);
    if (kind === 'text' && keyLike(value)) continue;
    out.push({ key: s.key, label: oneLine(s.label, 100) || s.key, kind, value, ...(s.help ? { help: oneLine(s.help, 200) } : {}) });
  }
  return out;
}

/**
 * Why a value for one of the program's settings is never kept to confirm, or null. The program's own `check` follows.
 * @returns {string|null}
 */
export function hostValueProblem(setting, value) {
  if (typeof value !== 'string') return `${setting.key} takes ${setting.kind === 'switch' ? 'on or off' : 'one line of text'}`;
  if (setting.kind === 'switch') return ['on', 'off'].includes(value) ? null : `${setting.key} takes on or off`;
  // No control or format marks (a direction override, a zero-width space): the dialog is the person's guard, and shows
  // the value exactly as the program's apply gets it.
  if (!value.trim() || value.length > 200 || /[\p{Cc}\p{Cf}]/u.test(value)) return `${setting.key} takes one line of plain text, at most 200 characters`;
  const kind = secretContent(value);
  if (kind) return `that holds ${kind}: it is never sent here, nor shown to confirm`;
  if (keyLike(value)) return 'that looks like a key or token: it is never sent here, nor shown to confirm';
  return null;
}

// A number with its unit as the page says it: 1 hour, 4 hours (the units are plurals: hours, days, sessions).
export const withUnit = (value, unit) => `${value} ${Number(value) === 1 ? String(unit).replace(/s$/, '') : unit}`;

// A Console setting's name on the command line: maxRunning is max-running, idleHours idle-hours.
const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const BY_NAME = new Map(SETTINGS.map((s) => [kebab(s.key), s]));

/**
 * Console settings' limits and retention as the command line reads them: never another of the page's settings.
 * @param {{view: () => object[]}} consoleSettings  consoleSettings.mjs's
 * @returns {{settings: {key: string, id: string, label: string, unit: string, min: number, max: number, step: number,
 *   value: number, default: number, set: boolean}[]}}  `key` the command line's name, `id` the page's
 */
export function consoleConfigView(consoleSettings) {
  return {
    settings: consoleSettings.view().map((s) => ({
      key: kebab(s.key), id: s.key, label: s.label, unit: s.unit, min: s.min, max: s.max, step: s.step, value: s.value, default: s.defaultValue, set: s.set,
    })),
  };
}

/**
 * What a write to Console settings' limits would change, for the admin to confirm: a row each, in the page's words,
 * saying it is the console's (everyone's), not the admin's own.
 * @param {object} body  {values: {<setting>: <number>}}, as checked already (configWriteProblem)
 * @param {object[]} view  consoleSettings.view()
 * @returns {{key: string, what: string, now: string, after: string, same: boolean}[]|null}
 */
export function describeConsoleSettingsWrite(body, view) {
  const values = body?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) return null;
  const rows = [];
  for (const [id, raw] of Object.entries(values)) {
    const now = view.find((s) => s.key === id);
    if (!now) return null;
    const after = Number(raw);
    rows.push({ key: kebab(id), what: `Console settings › ${now.label}`, now: withUnit(now.value, now.unit), after: withUnit(after, now.unit), same: after === now.value });
  }
  return rows;
}

/** @returns {string|null}  a Console setting's page name for its command line name, null for none */
export function consoleSettingId(name) {
  return BY_NAME.get(name)?.key ?? null;
}

// What each write changes, as My settings names it: [the view's key, its label, the value the body sets, as the view
// would say it]. Read from the body the command line sent, which is what Confirm runs.
// The switches, whose value as configView reads it is not what is stored (above).
const SWITCHES = new Set(['codex-reviews', 'grok-reviews', 'opencode-reviews', 'claude-token-shared']);
const onOff = (on) => (on === true ? 'on' : on === false ? 'off' : undefined);
const text = (v) => (typeof v === 'string' || v === null ? v : undefined);
const WRITES = {
  '/api/my/terminal': (b) => [['terminal', 'Agent terminal for new private sessions', text(b.terminal)]],
  '/api/my/reviews': (b) => [
    ...(Object.hasOwn(b, 'choice') ? [['reviews', 'Who reviews my pull requests', b.choice === null ? 'default' : text(b.choice)]] : []),
    ...(Object.hasOwn(b, 'models') ? [['review-models', 'Review models', b.models === null || typeof b.models !== 'object' || Array.isArray(b.models) ? undefined : (agents.reviewModelsText(b.models) || 'default')]] : []),
  ],
  '/api/my/codex-auth/reviews': (b) => [['codex-reviews', 'Reviews run Codex on my own sign-in', onOff(b.on)]],
  '/api/my/agent-auth/grok/reviews': (b) => [['grok-reviews', 'Reviews may run Grok Build on my own sign-in', onOff(b.on)]],
  '/api/my/agent-auth/opencode/reviews': (b) => [['opencode-reviews', 'Reviews may run OpenCode on my own API key', onOff(b.on)]],
  '/api/my/claude-token/shared': (b) => [['claude-token-shared', 'Shared sessions I start run on my own Claude token', onOff(b.on)]],
  '/api/my/projects/default': (b) => [['default-repo', 'Default repo for new sessions', text(b.project)]],
  '/api/my/github/identity': (b) => [['github-name', 'Name on my commits', text(b.name)], ['github-email', 'Email on my commits', text(b.email)]],
};

// Whether a text holds a key or token: a known kind (secretLike.mjs), or a word that looks like one (agents.cjs).
const keyLike = (text) => Boolean(secretContent(text)) || text.split(/[\s,;:=]+/).some((word) => agents.looksLikeSecret(word));

// A value as the dialog shows it: one line, no control or direction marks, and not a page long; and never a key, which
// a value saved before may be (a commit name, say): the dialog is drawn unasked on any open page, a shared screen's too.
const shown = (v) => {
  if (v === null || v === undefined) return '(none)';
  const text = String(v);
  return keyLike(text) ? '(hidden: it looks like a key or token)' : text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200);
};

// The review models configView says (`claude=sonnet codex=gpt-5.5`, or `default`), as reviewer to model.
const modelsOf = (text) => Object.fromEntries(String(text ?? '').split(/\s+/).map((w) => w.split('=')).filter(([id, m]) => id && m));

// Every text a body holds, however deep: what is checked for a credential's shape before anything is kept.
const textsOf = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(textsOf) : []);

/**
 * Why a command line write is never kept to confirm, or null: a value that holds a credential, or one no form of the
 * setting takes. Kept, it would be shown, unasked, in the dialog of any page of the person's that is open, a shared
 * screen's too. The reason names the kind or the form, never what was sent.
 * @param {string} pathname  one of CONFIG_ROUTES' writes
 * @param {object} body
 * @param {{projects: string[], checkModels?: (models: object) => void}} p  the repos the person may pick (by name), and
 *   the console's own check of review models (userSettings.mjs, checkReviewModels), which throws the reason
 * @returns {string|null}
 */
export function configWriteProblem(pathname, body, { projects = [], checkModels = null, checkConsole = null }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'not a change the console can show you to confirm: the command line sent something it does not read';
  if (CONSOLE_WRITE_RE.test(pathname)) {
    // The limits alone: the page's save also takes the Slack channel, which the command line never sets.
    if (Object.keys(body).some((k) => k !== 'values') || !body.values || typeof body.values !== 'object' || Array.isArray(body.values) || !Object.keys(body.values).length) {
      return 'a Console settings change from the command line is {values: {<setting>: <number>}} and nothing else';
    }
    if (Object.values(body.values).some((v) => typeof v !== 'number')) return 'a Console setting\'s value is a number';
    try {
      checkConsole?.(body.values);
    } catch (err) {
      return err?.shown ? err.message : 'not values Console settings takes';
    }
    return null;
  }
  const texts = textsOf(body);
  const kind = texts.map((t) => secretContent(t)).find(Boolean);
  if (kind) return `that holds ${kind}: it is never sent here, nor shown to confirm. Save a credential on My settings`;
  // A kind no list names yet looks like one all the same: a known key's start, or a long mixed run no setting's value is.
  if (texts.some(keyLike)) {
    return 'that looks like a key or token: it is never sent here, nor shown to confirm. Save a credential on My settings';
  }
  if (pathname === '/api/my/terminal' && !TERMINALS.includes(body.terminal)) return `the terminal must be one of ${TERMINALS.join(', ')}`;
  if (pathname === '/api/my/reviews') {
    if (Object.hasOwn(body, 'choice') && body.choice !== null && !agents.reviewersOf(body.choice)) {
      return `reviews must be one of ${Object.keys(agents.REVIEW_PRESETS).join(', ')}, or reviewers joined with + (${agents.REVIEW_AGENT_IDS.join(', ')}), such as claude+grok`;
    }
    if (Object.hasOwn(body, 'models') && checkModels) {
      try {
        checkModels(body.models);
      } catch (err) {
        return err?.shown ? err.message : 'not review models the console takes';
      }
    }
  }
  if (pathname === '/api/my/projects/default' && !projects.includes(body.project)) return 'that is not a repo you can start sessions on';
  if (pathname === '/api/my/github/identity') {
    if (typeof body.email === 'string' && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(body.email)) return 'that is not an email address';
    if (typeof body.name === 'string' && (/[<>\r\n]/.test(body.name) || body.name.length > 200)) return 'a name is one line, without < or >';
  }
  return null;
}

/**
 * What a command line write would change, read by the console from what was sent, for the person to confirm.
 * @param {string} pathname  one of CONFIG_ROUTES' writes
 * @param {unknown} body  what the command line sent
 * @param {Record<string, string|null>} before  configView's answer now
 * @param {{wideDefaultAccepted?: boolean}} [opts]  whether the person saved the wider review default already (not just
 *   uses it: one who never chose has it recorded only by that save, which a sign-in found later depends on)
 * @returns {{key: string, what: string, now: string, after: string, same: boolean}[]|null}  every row, the unchanged ones too, or null for a body
 *   the console cannot read as a change (the page's route would refuse it as well)
 */
export function describeConfigWrite(pathname, body, before, { wideDefaultAccepted = false } = {}) {
  const rowsOf = WRITES[pathname];
  if (!rowsOf || !body || typeof body !== 'object' || Array.isArray(body)) return null;
  const rows = rowsOf(body);
  if (!rows.length || rows.some(([, , after]) => after === undefined)) return null;
  // `same` is told by the values themselves, never by what is shown: a mark the dialog leaves out is still a change.
  // Saving `default` for who reviews is never nothing, though it reads the same: it accepts the wider default for someone
  // still on the previous one (cli/README.md, setup's reviews). Nor is a switch: it reads `off` wherever it has no effect
  // (no token or sign-in saved), while what is stored may be on, and an off saved then is kept for the one saved later.
  // Once the wider default is accepted, `default` again is nothing: else setup, which sends it every run, asks every run.
  // The default repo neither: the one in effect may be the installation's while a personal one is still stored (one the
  // person cannot open now), and saving the installation's clears it.
  const accepts = pathname === '/api/my/reviews' && body.choice === null && !wideDefaultAccepted;
  const unknown = (key) => SWITCHES.has(key) || key === 'default-repo' || (accepts && key === 'reviews');
  // `same` is told by the values themselves, never by what is shown: a mark the dialog leaves out is still a change.
  const read = rows.map(([key, what, after]) => ({ key, what, now: shown(before[key]), after: shown(after), same: !unknown(key) && (before[key] ?? null) === after }));
  // Review models, a row for each reviewer saved or picked: several long model names would be cut in one row, and every
  // model confirmed is shown. Whether it is a change at all is the whole value's, above.
  const models = read.findIndex((r) => r.key === 'review-models');
  if (models === -1) return read;
  const was = modelsOf(before['review-models']);
  // As sent, which is what Confirm sends (checked before it was kept): an empty pick is the reviewer's default.
  const picks = Object.fromEntries(Object.entries(body.models ?? {}).filter(([, m]) => typeof m === 'string' && m));
  const ids = agents.REVIEW_AGENT_IDS.filter((id) => Object.hasOwn(was, id) || Object.hasOwn(picks, id));
  const each = (ids.length ? ids : [null]).map((id) => ({
    key: 'review-models', what: id ? `Review model: ${agents.agent(id).product}` : 'Review models',
    now: shown(id ? was[id] ?? 'default' : 'default'), after: shown(id ? picks[id] ?? 'default' : 'default'), same: read[models].same,
  }));
  return [...read.slice(0, models), ...each, ...read.slice(models + 1)];
}

/**
 * The choices, as My settings shows them: a switch reads on only where it has effect (a token or sign-in saved), as the
 * page draws it.
 * @param {{userSettings: object|null, projectsView: (login: string) => Promise<{defaultProject: string|null}>}} deps
 * @returns {Promise<Record<string, string|null>>}
 */
export async function configView({ userSettings, projectsView }, login) {
  const github = userSettings?.view(login).github ?? null;
  const { defaultProject } = await projectsView(login);
  return {
    terminal: userSettings ? userSettings.terminal(login) : 'tmux',
    reviews: userSettings?.reviewAgents(login) ?? 'default',
    'review-models': userSettings?.reviewModels ? (agents.reviewModelsText(userSettings.reviewModels(login)) || 'default') : 'default',
    'codex-reviews': userSettings?.usesOwnCodexForReviews(login) ? 'on' : 'off',
    'grok-reviews': userSettings?.usesOwnAgentForReviews?.(login, 'grok') ? 'on' : 'off',
    'opencode-reviews': userSettings?.usesOwnAgentForReviews?.(login, 'opencode') ? 'on' : 'off',
    'claude-token-shared': userSettings?.usesOwnTokenForShared(login) ? 'on' : 'off',
    'default-repo': defaultProject ?? null,
    'github-name': github?.connected ? github.name ?? null : null,
    'github-email': github?.connected ? github.email ?? null : null,
  };
}

/**
 * Runs a page's write, then answers with the view instead of what the write answered: its refusal (status and error)
 * as it was, or the view on success.
 * @param {(held: {writeHead: Function, end: Function}) => Promise<unknown>} run  the write, replying into `held`
 * @param {() => Promise<object>} view
 * @param {(res, status: number, body: object) => void} reply
 */
export async function answerWithView(res, run, view, reply) {
  const held = {
    status: 0,
    body: '',
    writeHead(status) { this.status = status; return this; },
    setHeader() {},
    end(body) { this.body = body === undefined ? '' : String(body); },
  };
  await run(held);
  if (held.status >= 200 && held.status < 300) return reply(res, 200, await view());
  let error = null;
  try {
    error = JSON.parse(held.body)?.error ?? null;
  } catch {
    // Not JSON: said as the status alone.
  }
  return reply(res, held.status || 500, { error: typeof error === 'string' ? error : `the console answered ${held.status}` });
}
