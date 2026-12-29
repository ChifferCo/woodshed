// The woodshed command line's token (wsc_, cliSignIn.mjs) on the allowed session, config, and review routes acts as
// the person who approved the token. The separate /api/cli/settings routes
// (cliSettings.mjs) allow `woodshed settings` to reach that person's shared Claude settings and own files for their repos.
//
//   GET  /api/sessions                      woodshed session list, and the wait on a start: what that person sees
//                                           (its query narrows it: mine, kind, state, repo, since, limit; shared/sessionFilter.mjs)
//   GET  /api/my/projects                   the repos that person may start on, for --repo
//   GET  /api/my/pulls                      woodshed session list and review pulls: their open pull requests
//   POST /api/my/pulls/<number>/review      woodshed review start: the console's review of their own open pull
//                                           request, on a project they may start on (write access asked of GitHub),
//                                           refused where the repo's review does not run in a session
//   POST /api/my/sessions                   woodshed session new: a private session of theirs
//   POST /api/my/sessions/<id>/resume       woodshed session resume: one of their private sessions
//   POST /api/my/sessions/<id>/remove       woodshed session remove: one of their private sessions
//   POST /api/my/sessions/<id>/handoff      woodshed session handoff: one of their running private sessions, to another agent
//   POST /api/sessions/<id>/stop            woodshed session stop: a session they may stop on the console's page
//   POST /api/sessions/<id>/extend          woodshed session extend: its pause or stop an hour later, in its last minutes
//   POST /api/sessions/<id>/limits          woodshed session limits: its own pause and stop. These two are a private
//                                           session's owner's and a shared one's assignee's alone, as on the page
//   POST /api/sessions/<id>/send            woodshed session send: a message typed in at its agent's prompt, as the Chat
//                                           tab's Send does, held while it works (server.mjs, terminalAction)
//   GET  /api/sessions/<id>/transcript      woodshed session read and send --wait: its conversation, as the Chat tab
//                                           reads it. Never a session that has seen production data, whose conversation
//                                           is read on the console only, as `woodshed tunnel` never opens one
//   GET  /api/sessions/<id>/inbox           woodshed session inbox: what the session left for this very sign-in, and for
//   POST /api/sessions/<id>/inbox/confirm   no other of the person's (sessionInbox.mjs), and that it was read. The
//                                           token's alone: the page has no such route
//   POST /api/sessions/<id>/rename          woodshed session rename: the name every page shows, as the title's rename
//                                           (server.mjs, viewAction), for whoever can see the session
//   POST /api/sessions/<id>/app/start|stop  woodshed session app: Start app and Stop app, for whoever may on the page.
//                                           Not Set up app, which types into the session's agent
//   GET  /api/sessions/<id>/app-share       woodshed session app <id> share: who besides its owner may open a My Woodshed
//   POST /api/sessions/<id>/app-share/members, /links, /links/<link>/revoke   session's app, and its links, changed
//                                           as the page's Share the app does: the owner's alone, a private session's
//                                           alone, and never shared once it has seen production data (server.mjs,
//                                           appShareAction, the page's own check)
//   GET  /api/sessions/<id>/agents          woodshed session agents: the agents beside a private session's own
//   POST /api/sessions/<id>/agents          woodshed session agent: another started in it, as the page's + Another agent
//   POST /api/sessions/<id>/agents/<agent-N>/stop   woodshed session agent <id> stop: one of them ended. The owner's
//                                           alone, as on the page (server.mjs, agentAction)
//   POST /api/cli/show                      woodshed session show: a session they can open, as a tile on their open page,
//                                           beside its focused tile (pageLayout.mjs). The person's token alone: a page's
//                                           cookie never reaches it, since /api/cli/ is the command line's
//   GET  /api/review-readiness?repo=        woodshed review enable and status: whether a repo of theirs can be
//                                           reviewed in a session, and what is missing (reviewReadiness.mjs)
//   GET  /api/cli/config, and a few My settings writes   woodshed config: their choices, never a secret (cliConfig.mjs)
//   GET  /api/my/todos, /api/my/todos/<id>  woodshed todo list and show: their own todos (todos/api.mjs)
//   POST /api/my/todos                      woodshed todo add, marked `source: cli`
//   POST /api/my/todos/<id>/done|start      woodshed todo done and start: ticked off or opened again, and a private
//                                           session on it, as the todo's page does. Never its removal or hand-over,
//                                           which stay on the page
//   POST /api/my/agent-auth/<agent>         woodshed sign-in push, and setup: their own Grok Build or OpenCode sign-in
//                                           from this computer's file, saved as My settings' Save does (setAgentAuth,
//                                           its turn and checkSignIn). The token's own person's alone: the path names no
//                                           one. Never its removal, and never read back: the answer says whether one is
//                                           saved and when (CLI_AGENT_AUTH_RE, server.mjs cliWrite)
//   POST /api/my/claude-token               woodshed sign-in claude: their Claude token, from the setup-token the command
//                                           line ran, saved as My settings' Save does (setClaudeToken). The same rules.
//   POST /api/my/codex-auth                 woodshed sign-in codex: their Codex sign-in, from a login the command line ran
//                                           in a folder of its own, saved as My settings' Save does (setCodexAuth,
//                                           checkCodexAuth). The same rules: the token's own person's alone, never its
//                                           removal, never read back (CLI_CODEX_AUTH_PATH, server.mjs cliWrite)
//
// A review's calls, /reviews/claude-<id>/..., take the token too, for `woodshed review <id>`, through the review proxy's
// own gate (reviewProxy.mjs forCli): owner only, never a session that has seen production data.
//
// A terminal connected to a session never keeps it awake: more time is asked for, by the person or their agent, with
// extend or limits, and otherwise the session pauses and stops as its limits say.
//
// Each answers as it does the console's page, by the same code: a token is a sign-in, never more than the person's own.
// It is held to what a browser's sign-in is (auth.mjs) by cliSignIn.mjs's `authenticate`, the one check every route a
// token reaches goes through: its person must still be on People and still have write access on GitHub.
// The page's writes need `x-woodshed: 1` and the console's own Origin, which keep another site's form or script from
// riding the browser's cookie. A token is sent by the command line alone, never by a browser on its own, so neither is
// asked of it; a call that carries an Origin is a page's, and is refused.

import agents from '../shared/agents.cjs';
import { CONFIG_ROUTES } from './cliConfig.mjs';

/** The save of an own sign-in (shared/agents.cjs, OWN_SIGN_IN_AGENTS: Antigravity's from a file agy was told to keep), never its removal. */
export const CLI_AGENT_AUTH_RE = new RegExp(`^/api/my/agent-auth/(${agents.OWN_SIGN_IN_AGENTS.join('|')})$`);

/** The save of the token's own person's Codex sign-in (woodshed sign-in codex), never its removal. */
export const CLI_CODEX_AUTH_PATH = '/api/my/codex-auth';
/** The save of the token's own person's Claude token (woodshed sign-in claude), never its removal. */
export const CLI_CLAUDE_TOKEN_PATH = '/api/my/claude-token';

/** woodshed session show (pageLayout.mjs): the command line's token alone. */
export const CLI_SHOW_PATH = '/api/cli/show';

/** woodshed session inbox (sessionInbox.mjs): the command line's token alone. */
export const CLI_INBOX_RE = /^\/api\/sessions\/([0-9a-f]{8})\/inbox(\/confirm)?$/;

const ROUTES = [
  ['GET', /^\/api\/sessions\/[0-9a-f]{8}\/inbox$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/inbox\/confirm$/],
  ['POST', /^\/api\/cli\/show$/],
  ['GET', /^\/api\/sessions$/],
  ['GET', /^\/api\/my\/projects$/],
  ['GET', /^\/api\/my\/pulls$/],
  ['POST', /^\/api\/my\/pulls\/[1-9][0-9]{0,8}\/review$/],
  ['POST', /^\/api\/my\/sessions$/],
  ['POST', /^\/api\/my\/sessions\/[0-9a-f]{8}\/(resume|remove|handoff)$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/(stop|extend|limits|send|rename)$/],
  ['GET', /^\/api\/sessions\/[0-9a-f]{8}\/transcript$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/app\/(start|stop)$/],
  ['GET', /^\/api\/sessions\/[0-9a-f]{8}\/app-share$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/app-share\/(members|links|links\/[0-9a-f]{8}\/revoke)$/],
  ['GET', /^\/api\/sessions\/[0-9a-f]{8}\/agents$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/agents$/],
  ['POST', /^\/api\/sessions\/[0-9a-f]{8}\/agents\/agent-[2-9]\/stop$/],
  ['GET', /^\/api\/my\/todos(\/[0-9a-f]{8})?$/],
  ['POST', /^\/api\/my\/todos$/],
  ['POST', /^\/api\/my\/todos\/[0-9a-f]{8}\/(done|start)$/],
  ['GET', /^\/api\/review-readiness$/],
  ['POST', CLI_AGENT_AUTH_RE],
  ['POST', /^\/api\/my\/codex-auth$/],
  ['POST', /^\/api\/my\/claude-token$/],
  ...CONFIG_ROUTES,
];

/** @returns {boolean}  a route the command line's token may call */
export function cliMayCall(method, pathname) {
  return ROUTES.some(([m, re]) => m === method && re.test(pathname));
}

/** @returns {boolean}  the request signs in with a command line token, rather than a cookie */
export function carriesCliToken(headers) {
  return /^Bearer wsc_/.test(String(headers?.authorization ?? ''));
}

/**
 * A call on a session, config, or review route with a command line token.
 * @param {{req, res, url: URL, cli: ReturnType<typeof import('./cliSignIn.mjs').createCliSignIn>|null,
 *          reply: (res, status: number, body: object) => void,
 *          read: (req, res, url: URL, login: string|null) => unknown,
 *          write: (req, res, pathname: string, login: string|null) => unknown}} args
 *   `read` and `write` answer the route as the console's page would, past its sign-in and its browser checks
 */
export async function handleCliCall({ req, res, url, cli, reply, read, write }) {
  const { pathname } = url;
  if (!cli) return reply(res, 404, { error: 'this console has no command line sign-in' });
  if (req.headers.origin) {
    console.warn('cliSessions: refused, a browser\'s call', { path: pathname, origin: String(req.headers.origin).slice(0, 100) });
    return reply(res, 403, { error: 'a command line token is for the woodshed command line, not a page' });
  }
  if (!cliMayCall(req.method, pathname)) {
    console.warn('cliSessions: refused, not a route the command line may call', { method: req.method, path: pathname.slice(0, 100) });
    return reply(res, 403, { error: 'the command line\'s sign-in does not reach this: use the console' });
  }
  const { signedIn, error } = await cli.authenticate(req.headers);
  if (!signedIn) return reply(res, 401, { error });
  const { id, login } = signedIn;
  if (req.method === 'GET') return read(req, res, url, login, signedIn);
  // Writes only: the start's wait reads the list every few seconds.
  console.log('cliSessions: call', { login, token: id, path: pathname });
  // The sign-in itself too: a settings change waits on its person's yes, which names the sign-in that asked.
  return write(req, res, pathname, login, signedIn);
}
