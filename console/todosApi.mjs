// The todos' routes (todos.mjs), for the page's Todos drawer and a todo's own page, and through cliSessions.mjs the
// command line's `woodshed todo`. Every route is the signed-in person's: they see their own todos and the team's.
//
//   GET  /api/my/todos[?scope=mine|team]       {todos: [...]}, each with its sessions' state (`sessionViews`)
//   POST /api/my/todos                         {title, owner?: login|null, notes?, project?, links?: [url], steps?}
//   GET  /api/my/todos/<id>                    one todo
//   POST /api/my/todos/<id>                    {title?, notes?, project?, steps?}
//   POST /api/my/todos/<id>/links              {url}            /links/remove {url}
//   POST /api/my/todos/<id>/hand-over          {to: login|null, note?}
//   POST /api/my/todos/<id>/take               a team todo becomes yours
//   POST /api/my/todos/<id>/done               {done: true|false}
//   POST /api/my/todos/<id>/remove
//   POST /api/my/todos/<id>/start              {project?, agent?, model?, effort?, permissionMode?, prompt?}  a private
//                                              session on it, linked to it (startSession)

export const TODOS_PATH = '/api/my/todos';
const ROUTE_RE = /^\/api\/my\/todos(?:\/([0-9a-f]{8})(?:\/(links|links\/remove|hand-over|take|done|remove|start))?)?$/;

/** @returns {{id: string|null, action: string|null}|null}  the route a path names, or null for any other path */
export function todosRoute(pathname) {
  const m = ROUTE_RE.exec(pathname);
  return m ? { id: m[1] ?? null, action: m[2] ?? null } : null;
}

/**
 * @param {{todos: ReturnType<import('./todos.mjs').createTodos>,
 *          sessionView?: (id: string, login: string|null) => object|null,
 *          startSession?: (login: string, todo: object, body: object) => Promise<{status: number, body: object}>,
 *          readJson: (req: import('node:http').IncomingMessage) => Promise<any>,
 *          reply: (res: import('node:http').ServerResponse, code: number, body: any) => void}} deps
 *   sessionView: what a todo shows of a session linked to it, or null for one the person cannot see (or gone)
 *   startSession: New session's own start for the person, with the todo's prompt; its answer as the route's
 */
export function createTodosApi({ todos, sessionView = () => null, startSession = null, readJson, reply }) {
  function withSessions(todo, login) {
    return { ...todo, sessionViews: todo.sessions.map((id) => sessionView(id, login)).filter(Boolean) };
  }

  async function body(req, res) {
    try {
      return await readJson(req);
    } catch (err) {
      reply(res, 400, { error: err.message });
      return null;
    }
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
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (action) return reply(res, 405, { error: 'method not allowed' });
        if (id) return reply(res, 200, withSessions(todos.get(id, login), login));
        const scope = new URL(req.url || '/', 'http://app.invalid').searchParams.get('scope') ?? 'all';
        if (!['mine', 'team', 'all'].includes(scope)) return reply(res, 400, { error: 'scope is mine, team or all' });
        return reply(res, 200, { todos: todos.list(login, { scope }).map((t) => withSessions(t, login)) });
      }
      if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' });
      const b = await body(req, res);
      if (b === null) return undefined;
      if (!id) {
        const todo = todos.add({
          by: login, owner: b.owner, title: b.title, notes: b.notes, project: b.project, links: b.links, steps: b.steps,
          source: { kind: b.source === 'cli' ? 'cli' : 'console' },
        });
        return reply(res, 201, withSessions(todo, login));
      }
      let todo;
      switch (action) {
        case null: todo = todos.update(id, login, b); break;
        case 'links': todo = todos.addLink(id, login, b.url); break;
        case 'links/remove': todo = todos.removeLink(id, login, b.url); break;
        case 'hand-over': todo = todos.handOver(id, login, b.to ?? null, { note: b.note ?? '' }); break;
        case 'take': todo = todos.take(id, login); break;
        case 'done': todo = todos.setDone(id, login, b.done); break;
        case 'remove': return reply(res, 200, todos.remove(id, login));
        case 'start': {
          if (!startSession) return reply(res, 404, { error: 'this console cannot start a session from a todo' });
          const answer = await startSession(login, todos.get(id, login), b);
          return reply(res, answer.status, answer.body);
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
