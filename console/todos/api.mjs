// The todos' routes (store.mjs), for the page's Todos drawer and a todo's own page, and through cliSessions.mjs the
// command line's `woodshed todo`. Every route is the signed-in person's, for their own todos, and only while their
// Todos switch on My settings is on (off by default): off, each answers 404 saying so.
//
//   GET  /api/my/todos                         {todos: [...]}, each with its sessions' state (`sessionViews`)
//   POST /api/my/todos                         {title, owner?: login, notes?, project?, links?: [url], steps?}
//   GET  /api/my/todos/<id>                    one todo
//   POST /api/my/todos/<id>                    {title?, notes?, project?, steps?}
//   POST /api/my/todos/<id>/links              {url}            /links/remove {url}
//   POST /api/my/todos/<id>/hand-over          {to: login, note?}   another person's own, if their Todos are on
//   POST /api/my/todos/<id>/done               {done: true|false}
//   POST /api/my/todos/<id>/remove
//   POST /api/my/todos/<id>/start              {project?, agent?, model?, effort?, permissionMode?, prompt?}  a private
//                                              session on it, linked to it (startSession)

export const TODOS_PATH = '/api/my/todos';
const MAX_PROMPT = 20_000;

// What a session read from each kind of link, for its prompt: it reads the link itself, with what it has.
const HOW_TO_READ = {
  github: (l) => `GitHub ${l.ref.type === 'pull' ? 'pull request' : 'issue'} ${l.label}: read it and its comments with \`gh ${l.ref.type === 'pull' ? 'pr' : 'issue'} view ${l.ref.number} --repo ${l.ref.repo} --comments\``,
  slack: (l) => `Slack thread: ${l.url} (you cannot read Slack: ask your person if it matters)`,
  notion: (l) => `Notion page: ${l.url} (read it with the Notion MCP server if you have one signed in)`,
  web: (l) => `Link: ${l.url}`,
};

/**
 * The first prompt of a session started from a todo: what the person typed, else the todo itself, then its steps and
 * links, and a line saying a todo started it, which `Closes #n` in its pull request ties back.
 * @param {object} todo
 * @param {string} [typed]  the prompt the person wrote in Start session's dialog
 * @throws a shown 400 when it would pass MAX_PROMPT: never cut, since its end says how to read the links and close
 *   the issues
 */
export function todoPrompt(todo, typed = '') {
  const lines = [typed.trim() || todo.title];
  if (!typed.trim() && todo.notes) lines.push('', todo.notes);
  const open = todo.steps.filter((st) => !st.done);
  if (open.length) lines.push('', 'Steps still open:', ...open.map((st) => `- ${st.text}`));
  if (todo.links.length) lines.push('', 'Linked:', ...todo.links.map((l) => `- ${(HOW_TO_READ[l.kind] ?? HOW_TO_READ.web)(l)}`));
  const issues = todo.links.filter((l) => l.kind === 'github' && l.ref.type === 'issue');
  lines.push('', `This session was started from the todo "${todo.title}" (${todo.id}). The console marks it done once a pull request of this session's merges; if the work ends with nothing to merge, mark it done yourself with \`woodshed-session todo done ${todo.id}\` once it is done.${issues.length ? ` If your pull request fixes ${issues.map((l) => l.label).join(', ')}, say so in its body (\`${issues.map((l) => `Closes ${l.ref.repo}#${l.ref.number}`).join(', ')}\`: GitHub needs the word before each).` : ''}`);
  const prompt = lines.join('\n');
  if (prompt.length > MAX_PROMPT) {
    throw Object.assign(new Error(`the todo, its steps and its links make a prompt of ${prompt.length} characters, over ${MAX_PROMPT}: shorten what you typed, its notes or its steps, or remove a link`), { shown: true, status: 400 });
  }
  return prompt;
}
const ROUTE_RE = /^\/api\/my\/todos(?:\/([0-9a-f]{8})(?:\/(links|links\/remove|hand-over|done|remove|start))?)?$/;

/** @returns {{id: string|null, action: string|null}|null}  the route a path names, or null for any other path */
export function todosRoute(pathname) {
  const m = ROUTE_RE.exec(pathname);
  return m ? { id: m[1] ?? null, action: m[2] ?? null } : null;
}

/**
 * @param {{todos: ReturnType<import('./store.mjs').createTodos>,
 *          sessionView?: (id: string, login: string|null) => object|null,
 *          startSession?: (login: string, todo: object, body: object) => Promise<{status: number, body: object}>,
 *          personLogin?: (typed: string) => string|null,
 *          isOn?: (login: string|null) => boolean,
 *          readJson: (req: import('node:http').IncomingMessage) => Promise<any>,
 *          reply: (res: import('node:http').ServerResponse, code: number, body: any) => void}} deps
 *   sessionView: what a todo shows of a session linked to it, or null for one the person cannot see (or gone)
 *   startSession: New session's own start for the person, with the todo's prompt; its answer as the route's
 *   personLogin: a typed handle as the console knows the person (People's own case), or null for nobody it knows: a todo
 *     kept under another case of the handle would be seen by nobody
 *   isOn: whether a person's Todos switch is on (viewPrefs.mjs, todos): the routes answer only while the asker's is, and
 *     a todo goes to another person only while theirs is
 */
export function createTodosApi({ todos, sessionView = () => null, startSession = null, personLogin = (typed) => typed, isOn = () => true, readJson, reply }) {
  const shownError = (message, status) => Object.assign(new Error(message), { shown: true, status });

  // A person a todo is for or handed to, as People has the handle, whose Todos are on.
  function personOf(typed, what, { optional = false } = {}) {
    if ((typed === null || typed === undefined) && optional) return undefined;
    if (typeof typed !== 'string' || !typed.trim()) throw shownError(`${what} is a GitHub handle`, 400);
    const handle = typed.trim().replace(/^@/, '').slice(0, 39);
    const known = personLogin(handle);
    if (!known) throw shownError(`@${handle} is not on this console's People list`, 400);
    if (!isOn(known)) throw shownError(`@${known} has Todos off: they turn them on in My settings`, 409);
    return known;
  }

  function withSessions(todo, login) {
    // Only the sessions this person may open: one started before the todo was handed to them may be its starter's alone.
    const sessionViews = todo.sessions.map((id) => sessionView(id, login)).filter(Boolean);
    // The pull requests that ticked it are the console's own record: one may be of a session the reader cannot open.
    const { tickedPrs, ...shown } = todo;
    return { ...shown, sessions: sessionViews.map((s) => s.id), sessionViews };
  }

  async function body(req, res) {
    let parsed;
    try {
      parsed = await readJson(req);
    } catch (err) {
      reply(res, 400, { error: err.message });
      return null;
    }
    // JSON's own null (or a list, or a word) is no body for these routes: answered here, never left hanging.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reply(res, 400, { error: 'the body is a JSON object' });
      return null;
    }
    return parsed;
  }

  function refused(res, err) {
    if (!err?.shown) throw err;
    return reply(res, err.status ?? 400, { error: err.message });
  }

  /**
   * @param {{req, res, route: {id: string|null, action: string|null}, login: string|null}} call
   */
  async function handle({ req, res, route, login }) {
    const { id, action } = route;
    if (!isOn(login)) return reply(res, 404, { error: 'Todos are off for you: turn them on in My settings', off: true });
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (action) return reply(res, 405, { error: 'method not allowed' });
        if (id) return reply(res, 200, withSessions(todos.get(id, login), login));
        return reply(res, 200, { todos: todos.list(login).map((t) => withSessions(t, login)) });
      }
      if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' });
      const b = await body(req, res);
      if (b === null) return undefined;
      if (!id) {
        const todo = todos.add({
          by: login, owner: personOf(b.owner, 'owner', { optional: true }), title: b.title, notes: b.notes, project: b.project, links: b.links, steps: b.steps,
          source: { kind: b.source === 'cli' ? 'cli' : 'console' },
        });
        return reply(res, 201, withSessions(todo, login));
      }
      let todo;
      switch (action) {
        case null: todo = todos.update(id, login, b); break;
        case 'links': todo = todos.addLink(id, login, b.url); break;
        case 'links/remove': todo = todos.removeLink(id, login, b.url); break;
        case 'hand-over': todo = todos.handOver(id, login, personOf(b.to, 'to'), { note: b.note ?? '' }); break;
        case 'done': todo = todos.setDone(id, login, b.done); break;
        case 'remove': return reply(res, 200, todos.remove(id, login));
        case 'start': {
          if (!startSession) return reply(res, 404, { error: 'this console cannot start a session from a todo' });
          const answer = await startSession(login, todos.get(id, login), b);
          // The todo as this person may see it: its other sessions may be an earlier owner's alone.
          const shown = answer.body?.todo ? { ...answer.body, todo: withSessions(answer.body.todo, login) } : answer.body;
          return reply(res, answer.status, shown);
        }
        default: return reply(res, 404, { error: 'not found' });
      }
      return reply(res, 200, withSessions(todo, login));
    } catch (err) {
      return refused(res, err);
    }
  }

  return { handle };
}
