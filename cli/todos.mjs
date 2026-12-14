// `woodshed todo`: your todos and the team's on a Woodshed console (console/todos.mjs), through the console's own todo
// routes (console/todosApi.mjs), signed in with the command line's token (console/cliSessions.mjs lists the routes it
// reaches). What is added here says it came from the command line (`source: cli`).
//
//   woodshed todo list [--team]
//   woodshed todo add "<title>" [--link <url>]... [--for <login> | --team] [--project <name>]
//   woodshed todo done <id> [--undo]
//   woodshed todo show <id>
//   woodshed todo start <id> [--agent <agent>] [--model <model>]

import { printable } from './sessions.mjs';

export const TODO_USAGE = `Usage: woodshed todo <command> [--console <url>] [--json]

Commands:
  list [--team]          your open and recently done todos, and the team's; --team: the team's alone
  add "<title>"          add a todo, yours unless you say whose
      --link <url>       a link it is about: an issue, a pull request, a Slack thread or any page; repeat it for more
      --for <login>      another member's todo instead
      --team             the team's, for anyone to take
      --project <name>   the repo it is about, by its project name
  done <id> [--undo]     mark it done; --undo opens it again
  show <id>              one todo: its notes, steps, links, the sessions started from it and what happened to it
  start <id>             start a private session on it, linked to it, as Start session on its page does
      --agent <agent>    the agent it runs: claude, codex, grok, opencode, antigravity (default claude)
      --model <model>    the agent's model (default the agent's own)

The id is the one todo list shows.`;

const ID_RE = /^[0-9a-f]{8}$/;
const LOGIN_RE = /^@?[A-Za-z0-9-]{1,39}$/;
const PATH = '/api/my/todos';
// What each command takes: options with a value, and flags.
const TAKES = {
  list: { values: [], flags: ['team'] },
  add: { values: ['link', 'for', 'project'], flags: ['team'] },
  done: { values: [], flags: ['undo'] },
  show: { values: [], flags: [] },
  start: { values: ['agent', 'model'], flags: [] },
};

/**
 * @param {string} sub
 * @param {string[]} words  what follows the command, `--` and the free text after it included
 * @returns {{words: string[], values: Record<string, string[]>, flags: Set<string>}}
 */
export function parseTodoArgs(sub, words, fail) {
  const takes = TAKES[sub];
  const out = { words: [], values: {}, flags: new Set() };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '--') {
      out.words.push(...words.slice(i + 1));
      break;
    }
    if (!word.startsWith('--')) {
      out.words.push(word);
      continue;
    }
    const eq = word.indexOf('=');
    const name = word.slice(2, eq === -1 ? undefined : eq);
    if (takes.flags.includes(name)) {
      if (eq !== -1) throw fail(`--${name} takes no value`);
      out.flags.add(name);
    } else if (takes.values.includes(name)) {
      const value = eq === -1 ? words[++i] : word.slice(eq + 1);
      if (value === undefined || value === '' || (eq === -1 && value.startsWith('--'))) throw fail(`--${name} needs a value`);
      out.values[name] = [...(out.values[name] ?? []), value];
    } else throw fail(`unknown option ${word} for woodshed todo ${sub}\n\n${TODO_USAGE}`);
  }
  for (const name of ['for', 'project', 'agent', 'model']) {
    if ((out.values[name]?.length ?? 0) > 1) throw fail(`--${name} is given once`);
  }
  return out;
}

/** @returns {string[]}  the lines `list` prints for one todo */
export function todoLines(t) {
  const whose = t.owner === null || t.owner === undefined ? 'team' : `@${printable(t.owner, 39)}`;
  const facts = [t.project ? printable(t.project, 100) : null, t.steps?.length ? `${t.steps.filter((s) => s.done).length}/${t.steps.length} steps` : null,
    t.sessions?.length ? `${t.sessions.length} session${t.sessions.length === 1 ? '' : 's'}` : null].filter(Boolean);
  const lines = [`${t.id}  ${t.doneAt ? 'done' : 'open'}  ${whose}  ${printable(t.title, 300)}`];
  if (facts.length) lines.push(`  ${facts.join(', ')}`);
  for (const link of t.links ?? []) lines.push(`  ${printable(link.url, 500)}`);
  return lines;
}

/** @returns {string[]}  everything `show` prints of one todo */
export function todoDetail(t, origin) {
  const lines = todoLines(t).slice(0, 1);
  const when = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : null);
  const from = t.source?.kind ? `from ${t.source.kind}${t.source.url ? ` (${printable(t.source.url, 500)})` : t.source.sessionId ? ` (session ${t.source.sessionId})` : ''}` : null;
  lines.push(`  added ${[when(t.createdAt), t.createdBy ? `by @${printable(t.createdBy, 39)}` : null, from].filter(Boolean).join(' ')}`);
  if (t.doneAt) lines.push(`  done ${[when(t.doneAt), t.doneBy ? `by @${printable(t.doneBy, 39)}` : null].filter(Boolean).join(' ')}`);
  if (t.project) lines.push(`  project: ${printable(t.project, 100)}`);
  if (t.notes) lines.push('', ...String(t.notes).split('\n').map((l) => `  ${printable(l, 1000)}`), '');
  for (const s of t.steps ?? []) lines.push(`  [${s.done ? 'x' : ' '}] ${printable(s.text, 500)}`);
  for (const link of t.links ?? []) lines.push(`  ${printable(link.label ?? link.kind, 200)}: ${printable(link.url, 500)}`);
  for (const view of t.sessionViews ?? []) {
    if (view?.id && ID_RE.test(view.id)) lines.push(`  session ${view.id}${view.status ? `  ${printable(view.status, 40)}` : ''}${view.title ? `  ${printable(view.title, 200)}` : ''}  ${origin}/s/${view.id}`);
  }
  const shownSessions = new Set((t.sessionViews ?? []).map((v) => v?.id));
  for (const id of t.sessions ?? []) if (!shownSessions.has(id) && ID_RE.test(id)) lines.push(`  session ${id}  ${origin}/s/${id}`);
  for (const h of (t.history ?? []).slice(-10)) lines.push(`  ${when(h.at) ?? ''}  ${h.by ? `@${printable(h.by, 39)} ` : ''}${printable(h.what, 300)}`);
  return lines;
}

export async function todoCommand({ origin, rest }, ctx) {
  const { call, say, emit, json, fail, EXIT } = ctx;
  const [sub, ...words] = rest;
  if (!sub || sub === 'help') {
    ctx.stdout.write(`${TODO_USAGE}\n`);
    return sub ? EXIT.done : EXIT.failed;
  }
  if (!TAKES[sub]) throw fail(`unknown command woodshed todo ${sub}\n\n${TODO_USAGE}`);
  const opts = parseTodoArgs(sub, words, fail);
  const id = ['done', 'show', 'start'].includes(sub) ? opts.words[0] : null;
  if (id !== null) {
    if (!ID_RE.test(id ?? '') || opts.words.length > 1) throw fail(`give one todo's id, as woodshed todo list shows it: woodshed todo ${sub} <id>`);
  } else if (sub === 'list' && opts.words.length) throw fail('woodshed todo list takes no words');
  const title = sub === 'add' ? opts.words.join(' ').trim() : null;
  if (sub === 'add') {
    if (!title) throw fail('give the todo\'s title: woodshed todo add "<title>"');
    if (opts.values.for && opts.flags.has('team')) throw fail('give --for <login> or --team, not both');
    if (opts.values.for && !LOGIN_RE.test(opts.values.for[0])) throw fail('--for is a GitHub login');
  }
  if (!ctx.token) {
    if (json) emit({ event: 'error', status: 'signed-out', error: `not signed in to ${origin}` });
    say(`Not signed in to ${origin}. Run: woodshed login --console ${origin}`);
    return EXIT.waiting;
  }

  // A call to the console, its refusals said as the command line's exit codes.
  async function ask(pathname, { method = 'GET', body } = {}) {
    const out = await call(origin, pathname, { method, body, token: ctx.token });
    const said = printable(out.body?.error, 300);
    if (out.status === 401) throw fail(`The sign-in to ${origin} ended: ${said ?? 'it was revoked, or it expired'}. Run: woodshed login --console ${origin}`, { code: EXIT.waiting, status: 'signed-out' });
    // A console from before todos, or from before the command line reached them.
    if (out.status === 403 && /does not reach this/.test(said ?? '')) throw fail(`${origin} does not let the command line reach todos: a console from before woodshed todo`, { code: EXIT.refused, status: 'refused' });
    if (out.status === 404 && !said) throw fail(`${origin} answered 404: a console from before todos`);
    if (out.status === 404 && /keeps no todos/.test(said)) throw fail(`${origin} keeps no todos`, { code: EXIT.refused, status: 'unavailable' });
    if (out.status === 403 || out.status === 409) throw fail(said ?? `${origin} refused that`, { code: EXIT.refused, status: 'refused' });
    if (out.status >= 400) throw Object.assign(fail(said ?? `${origin} answered ${out.status}`), { http: out.status });
    if (!out.body || typeof out.body !== 'object') throw fail(`${origin} answered ${out.status} with no JSON: not a Woodshed console`);
    return out.body;
  }

  if (sub === 'list') {
    const body = await ask(`${PATH}${opts.flags.has('team') ? '?scope=team' : ''}`);
    const todos = Array.isArray(body.todos) ? body.todos.filter((t) => t && ID_RE.test(t.id)) : [];
    if (json) emit({ event: 'todo-list', console: origin, todos });
    else say(todos.length ? todos.map((t) => todoLines(t).join('\n')).join('\n') : (opts.flags.has('team') ? 'The team has no todos.' : 'No todos. Add one with: woodshed todo add "<title>"'));
    return EXIT.done;
  }
  if (sub === 'add') {
    const owner = opts.flags.has('team') ? { owner: null } : opts.values.for ? { owner: opts.values.for[0].replace(/^@/, '') } : {};
    const todo = await ask(PATH, {
      method: 'POST',
      body: { title, ...owner, ...(opts.values.link ? { links: opts.values.link } : {}), ...(opts.values.project ? { project: opts.values.project[0] } : {}), source: 'cli' },
    });
    if (!ID_RE.test(todo.id ?? '')) throw fail(`${origin} did not say it added the todo: check with woodshed todo list`);
    if (json) emit({ event: 'todo-added', console: origin, todo });
    else say(`Added to ${todo.owner === null ? 'the team\'s todos' : `@${printable(todo.owner, 39)}'s todos`}: ${todo.id}  ${printable(todo.title, 300)}`);
    return EXIT.done;
  }
  if (sub === 'done') {
    const done = !opts.flags.has('undo');
    const todo = await ask(`${PATH}/${id}/done`, { method: 'POST', body: { done } });
    if (json) emit({ event: done ? 'todo-done' : 'todo-reopened', console: origin, todo });
    else say(`${done ? 'Done' : 'Open again'}: ${id}  ${printable(todo.title, 300)}`);
    return EXIT.done;
  }
  if (sub === 'show') {
    const todo = await ask(`${PATH}/${id}`);
    if (json) emit({ event: 'todo', console: origin, todo });
    else say(todoDetail(todo, origin).join('\n'));
    return EXIT.done;
  }
  // start: New session's own start, on the todo (console/todosApi.mjs `start`). Not waited for: woodshed session get
  // follows it, as after session new --no-wait.
  let body;
  try {
    body = await ask(`${PATH}/${id}/start`, { method: 'POST', body: { ...(opts.values.agent ? { agent: opts.values.agent[0] } : {}), ...(opts.values.model ? { model: opts.values.model[0] } : {}) } });
  } catch (err) {
    if (err.http === 404 && /cannot start a session from a todo/.test(err.message)) {
      throw fail(`${origin} cannot start a session from a todo yet. Start one with: woodshed session new, and name the todo in its prompt`, { code: EXIT.refused, status: 'unavailable' });
    }
    throw err;
  }
  const session = body.session && typeof body.session === 'object' ? body.session : body;
  if (!ID_RE.test(session.id ?? '')) throw fail(`${origin} did not name the session it started: check with woodshed session list`);
  if (json) emit({ event: 'todo-started', console: origin, todo: id, session: { id: session.id, status: session.status ?? null, url: `${origin}/s/${session.id}` } });
  else {
    say(`Started session ${session.id} on todo ${id}${session.status ? ` (${printable(session.status, 40)})` : ''}.`);
    say(`  ${origin}/s/${session.id}`);
    say(`Follow it with: woodshed session get ${session.id}`);
  }
  return EXIT.done;
}
