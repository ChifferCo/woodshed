// Prompt overrides: the texts that replace Woodshed's built-in prompts (shared/prompts.mjs lists them), kept in the
// console's state, in two layers, a person's winning over the installation's:
//
//   team      `state.promptOverrides.<id>`           {text, savedAt, by}: an admin's, for every session that reads the prompt
//   personal  `state.people.<login>.prompts.<id>`    {text, savedAt}: one person's, for their private sessions, and only
//                                                    for a prompt that says `personal` (the coding rules): a review's
//                                                    and QA's prompts decide an approval and a check, so an author cannot
//                                                    soften them for their own pull request
//
// An override replaces the whole built-in text (the session still fills in the placeholders it kept), and saving
// nothing clears it, which puts the built-in back. The texts are not secrets, but they are the installation's and the
// person's own: nobody reads another person's layer, admins included. Logs say the id, who and the size, never a text.
import logins from './public/logins.cjs';
import { isAsk, isQa, isReview } from './sessions.mjs';
import { PROMPTS, PROMPT_MAX_BYTES, builtinPrompt, placeholdersOf, promptNamed, promptIdsFor, promptProblem } from '../shared/prompts.mjs';
const { loginKey } = logins;

const shown = (message, status = 400) => Object.assign(new Error(message), { shown: true, status });
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (records, name) => (isRecord(records) && Object.hasOwn(records, name) ? records[name] : undefined);

/** @returns {'coding'|'ask'|'review'|'qa'}  which of the prompts' `sessions` a session reads */
export function promptKindOf(session) {
  if (isAsk(session)) return 'ask';
  if (isQa(session)) return 'qa';
  if (isReview(session)) return 'review';
  return 'coding';
}

/** The text to keep: Windows line endings made Unix ones. Empty clears. */
function checkText(id, text) {
  if (typeof text !== 'string') throw shown('the prompt must be text');
  const value = text.replace(/\r\n?/g, '\n');
  if (!value.trim()) return '';
  const problem = promptProblem(id, value);
  if (problem) throw shown(problem, problem.startsWith('A prompt is at most') ? 413 : 400);
  return value;
}

export function createPromptOverrides({ store, now = Date.now }) {
  const teamRecords = () => (isRecord(store.state.promptOverrides) ? store.state.promptOverrides : {});
  const personalRecords = (login) => own(own(store.state.people, loginKey(login)), 'prompts');

  function record(source, id) {
    const found = source === 'team' ? own(teamRecords(), id) : own(personalRecords(source.login), id);
    return isRecord(found) && typeof found.text === 'string' && found.text ? found : null;
  }

  function write({ login = null, id, text, by }) {
    if (login) {
      const people = (store.state.people ??= {});
      if (!isRecord(own(people, loginKey(login)))) people[loginKey(login)] = {};
      const mine = (people[loginKey(login)].prompts ??= {});
      if (text) mine[id] = { text, savedAt: new Date(now()).toISOString() };
      else delete mine[id];
      if (!Object.keys(mine).length) delete people[loginKey(login)].prompts;
    } else {
      const team = (store.state.promptOverrides = { ...teamRecords() });
      if (text) team[id] = { text, savedAt: new Date(now()).toISOString(), by };
      else delete team[id];
      if (!Object.keys(team).length) delete store.state.promptOverrides;
    }
    store.save();
  }

  /** The installation's override of a prompt: `text` empty clears it, which puts the built-in back. */
  function saveTeam({ id, text, by }) {
    if (!promptNamed(id)) throw shown(`there is no prompt called ${String(id).slice(0, 40)}`, 404);
    const value = checkText(id, text);
    write({ id, text: value, by });
    console.log(value ? 'promptOverrides: team prompt saved' : 'promptOverrides: team prompt cleared', { id, by, ...(value && { bytes: Buffer.byteLength(value) }) });
  }

  /** A person's own override, for a prompt that may have one. */
  function saveMine({ login, id, text }) {
    const prompt = promptNamed(id);
    if (!prompt) throw shown(`there is no prompt called ${String(id).slice(0, 40)}`, 404);
    if (!prompt.personal) throw shown(`${prompt.title} is the installation's alone: only an admin replaces it, for everyone`, 403);
    const value = checkText(id, text);
    write({ login, id, text: value });
    console.log(value ? 'promptOverrides: own prompt saved' : 'promptOverrides: own prompt cleared', { id, login, ...(value && { bytes: Buffer.byteLength(value) }) });
  }

  /**
   * What the page shows a person: every prompt with its built-in text, the installation's override, and their own.
   * The installation's texts go to every member, as the session's rules do: what a session is told is not hidden from
   * the person who starts it. Another person's layer never does.
   */
  function view({ login }) {
    return {
      maxBytes: PROMPT_MAX_BYTES,
      prompts: PROMPTS.map((p) => {
        const team = record('team', p.id);
        const mine = login && p.personal ? record({ login }, p.id) : null;
        const builtin = builtinPrompt(p.id);
        return {
          id: p.id, title: p.title, about: p.about, sessions: p.sessions, personal: p.personal,
          placeholders: placeholdersOf(builtin),
          builtin,
          team: team && { text: team.text, savedAt: team.savedAt, by: team.by ?? null, bytes: Buffer.byteLength(team.text) },
          mine: mine && { text: mine.text, savedAt: mine.savedAt, bytes: Buffer.byteLength(mine.text) },
        };
      }),
    };
  }

  /**
   * The overrides a session is handed: only the prompts its kind reads, the person's own over the installation's, and
   * the person's own only in a private coding session of theirs.
   * @returns {{prompts: Record<string, string>, sources: Record<string, 'team'|'personal'>}}
   */
  function forSession(session) {
    const kind = promptKindOf(session);
    const prompts = {};
    const sources = {};
    for (const id of promptIdsFor(kind)) {
      const mine = kind === 'coding' && session.owner && promptNamed(id).personal ? record({ login: session.owner }, id) : null;
      const found = mine ?? record('team', id);
      if (!found) continue;
      prompts[id] = found.text;
      sources[id] = mine ? 'personal' : 'team';
    }
    return { prompts, sources };
  }

  return { view, saveTeam, saveMine, forSession };
}

const TEAM_RE = /^\/api\/console-settings\/prompts\/([a-z][a-z-]*)$/;
const MINE_RE = /^\/api\/my\/prompts\/([a-z][a-z-]*)$/;

/** @returns {{scope: 'team'|'mine', id: string}|{scope: 'view'}|null} */
export function promptsRoute(pathname) {
  if (pathname === '/api/prompts') return { scope: 'view' };
  const team = TEAM_RE.exec(pathname);
  if (team) return { scope: 'team', id: team[1] };
  const mine = MINE_RE.exec(pathname);
  return mine ? { scope: 'mine', id: mine[1] } : null;
}

async function readText(req) {
  let raw = '';
  // A stream of text, so a character split between two chunks is decoded whole.
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > PROMPT_MAX_BYTES * 8) throw shown('the text is too long for a prompt', 413);
  }
  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    throw shown('body must be JSON');
  }
  if (!isRecord(body)) throw shown('body must be a JSON object');
  return body.text;
}

/**
 * The JSON API behind the Prompts page. The server has already checked the host, for a write the origin and
 * `x-woodshed`, and that an admin calls `/api/console-settings/...`.
 *
 *   GET  /api/prompts                                the view above, for whoever asks (their own layer only)
 *   POST /api/console-settings/prompts/<id>          {"text"}  the installation's override; "" clears. Admins only
 *   POST /api/my/prompts/<id>                        {"text"}  your own, for a prompt that allows one; "" clears
 *
 * A write answers with the view again.
 */
export function createPromptsApi({ promptOverrides }) {
  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  return async function handle(req, res, { route, login }) {
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    if ((route.scope === 'view') !== (req.method === 'GET')) return send(res, 405, { error: 'method not allowed' });
    try {
      if (route.scope === 'team') promptOverrides.saveTeam({ id: route.id, text: await readText(req), by: login ?? 'console' });
      else if (route.scope === 'mine') {
        if (!login) { req.resume(); return send(res, 409, { error: 'My Woodshed needs GitHub sign-in, which this console does not have' }); }
        promptOverrides.saveMine({ login, id: route.id, text: await readText(req) });
      }
      return send(res, 200, promptOverrides.view({ login }));
    } catch (err) {
      if (err.shown) return send(res, err.status ?? 400, { error: err.message });
      throw err;
    }
  };
}
