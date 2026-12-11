// The console's MCP relay: a session's claude reaches each MCP server the console hands it (mcpServers.mjs) here, with
// its own session token, and the console sends the call on with what the server takes, which the session never sees.
//
//   *  /mcp/<name>[/...]   Authorization: Bearer <SESSION_TOKEN>  ->  the server's URL[/...], Streamable HTTP, with
//                          the server's auth: a token the console signs (oidc, audience as set, sub private:<login> or
//                          session:<id>), a header from the secret store (header), or nothing (none)
//   *  /prod-mcp[/...]     the same, for the installation's environment's server (woodshed-prod)
//
// A production server's first call from a session that can return production data taints the session before the call
// goes on: the fleet locks its network down and only then is the call forwarded (fleet.taint). Which calls those are is
// an allowlist of the ones that cannot (NON_TAINTING): initialize, server/discover, the initialized notification, ping
// and tools/list. The lists of resources, resource templates and prompts could hold records, so the relay answers them
// empty itself and never forwards them before the taint. Everything else taints: tools/call, resources/read, prompts/get, completion/complete, a response to the
// server's own request, a batch with one such message in it, and a body the relay cannot read as JSON-RPC. So claude
// can connect to a production server and list its tools while the session is still free. A session that cannot be
// locked down is refused and stays untainted. Nothing ever makes a session untainted again, and a tainted session's
// calls to any other server are refused.

import http from 'node:http';
import https from 'node:https';

import { ENVIRONMENT_SERVER_NAME, isLinkLocal, mcpLookup, serverEligibility } from './mcpServers.mjs';

const PREFIX = '/mcp/';
const LEGACY = '/prod-mcp';
// Each token lasts this long; the relay makes a new one when less than a minute is left.
const TOKEN_TTL_SECONDS = 5 * 60;
const TOKEN_MARGIN_MS = 60_000;
// A header's value is read from the secret store at most this often.
const HEADER_CACHE_MS = 60_000;
// What a call may carry on to the MCP server and what comes back: Streamable HTTP's own headers, never the session's
// Authorization, a cookie or anything hop-by-hop.
// The only JSON-RPC methods a production server is called with before the taint. What each can answer: initialize
// and server/discover (which Claude Code 2.1.336 sends first), the server's name, version, capabilities and
// instructions; tools/list, its tools' names, descriptions and input schemas, which the server writes once for all
// callers (a server that puts records in them is not one to add as production); ping and the notifications, nothing.
// None of them reads a record. Not here: anything that names a
// record or runs a tool (tools/call, resources/read, prompts/get, completion/complete) or that the relay does not know.
export const NON_TAINTING = new Set([
  'initialize', 'server/discover', 'notifications/initialized', 'notifications/cancelled', 'ping', 'tools/list',
]);
// Lists of what a server holds are not forwarded before the taint, since a server may list live records (a resource
// per invoice, say) whose names or links are data. The relay answers them empty itself, so claude sees none yet; the
// taint reopens claude, which lists them again through the lockdown.
const EMPTY_LISTS = { 'resources/list': { resources: [] }, 'resources/templates/list': { resourceTemplates: [] }, 'prompts/list': { prompts: [] } };
// A body larger than this is not read for its method: it taints.
const PEEK_BYTES = 256 * 1024;

/**
 * @param {Buffer} body  a POST's whole body
 * @returns {{taints: boolean, methods: string[], body: Buffer|null}}  whether the call can return production data, and
 *   when it cannot, the body again as the relay read it: what is sent on is what was decided on, so a duplicate key
 *   ({"method":"ping","method":"tools/call"}) cannot be read one way here and another by the server
 */
export function classifyCall(body) {
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    const empty = !Array.isArray(parsed) && typeof parsed?.method === 'string' && parsed.id !== undefined && parsed.id !== null && Object.hasOwn(EMPTY_LISTS, parsed.method) ? EMPTY_LISTS[parsed.method] : undefined;
    if (empty) return { taints: false, methods: [parsed.method], body: null, answer: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: empty })) };
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const methods = list.map((m) => (m && typeof m === 'object' && typeof m.method === 'string' ? m.method : null));
    if (!methods.length || !methods.every((m) => m && NON_TAINTING.has(m))) return { taints: true, methods: methods.filter(Boolean), body: null };
    return { taints: false, methods, body: Buffer.from(JSON.stringify(parsed)) };
  } catch {
    return { taints: true, methods: [], body: null };
  }
}

// The one tool of Slack's MCP server a session may call: the immediate send (a post, or a reply in its thread). Nothing
// that searches or reads (the owner's private channels and messages), schedules, drafts or edits.
const SEND_TOOL = /^(?:slack_)?(?:send|post)_message$/i;
// What else a call to it may be: the handshake and the list of tools, which hold no data of the owner's.
const PERSONAL_METHODS = new Set(['initialize', 'server/discover', 'notifications/initialized', 'notifications/cancelled', 'ping', 'tools/list']);
const CHANNEL_KEYS = new Set(['channel', 'channel_id', 'channels', 'channel_ids']);

// A post is asked of a session once (fleet.prOwnerPost): the grant lasts for a few sends, which must each carry the pull
// request's link or be a reply in a thread (the decision brief), and expires.
const MAX_GRANT_SENDS = 3;

/**
 * What the personal Slack server's call may do for its owner: the handshake, the list of tools, and, only while the console
 * has asked this session to post a pull request, the send-message tool to the channel agreed to, with the pull request's link
 * in it or as a reply in a thread. Anything else, a batch, or a body that is no JSON-RPC, is refused.
 * @param {Buffer} body
 * @param {{channel: string, prUrl: string, sends: number, expiresAt: number}|null} grant  what the console asked of the session
 * @param {number} now
 * @returns {{body: Buffer, send?: boolean}|{refuse: string}}  `send`: the call spends one of the grant's sends
 */
export function personalCall(body, grant, now = Date.now()) {
  let message;
  try {
    message = JSON.parse(body.toString('utf8'));
  } catch {
    return { refuse: 'the call is not JSON' };
  }
  if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.method !== 'string') return { refuse: 'the call is not one JSON-RPC message' };
  if (message.method === 'tools/call') {
    const name = String(message.params?.name ?? '');
    if (!SEND_TOOL.test(name)) return { refuse: `${name || 'this tool'} is not the send-message tool` };
    if (!grant || grant.expiresAt <= now || grant.sends >= MAX_GRANT_SENDS) return { refuse: 'the console has not asked this session to post a pull request now' };
    const named = [];
    const strings = [];
    let threaded = false;
    const walk = (value, key) => {
      if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
          if (/thread/i.test(k) && v) threaded = true;
          walk(v, Array.isArray(value) ? key : k);
        }
      } else if (typeof value === 'string') {
        strings.push(value);
        if (CHANNEL_KEYS.has(String(key).toLowerCase())) named.push(value);
      }
    };
    walk(message.params?.arguments, '');
    if (!named.length || named.some((c) => c !== grant.channel)) return { refuse: `${name} names no channel, or one that is not approved` };
    if (!threaded && !strings.some((t) => t.includes(grant.prUrl))) return { refuse: `${name} is neither a reply in a thread nor a post carrying the pull request's link` };
    return { body: Buffer.from(JSON.stringify(message)), send: true };
  }
  if (!PERSONAL_METHODS.has(message.method)) return { refuse: `${message.method} is not a call this session may make` };
  return { body: Buffer.from(JSON.stringify(message)) };
}

/** Reads a request's body up to `cap` bytes, then pauses it: `complete` says whether the whole of it was read. */
function peekBody(req, cap) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (complete) => {
      if (done) return;
      done = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onEnd);
      req.pause();
      resolve({ chunks, complete });
    };
    const onData = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > cap) finish(false);
    };
    const onEnd = () => finish(true);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onEnd);
  });
}

const REQUEST_HEADERS = ['accept', 'content-type', 'content-length', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'user-agent'];
const RESPONSE_DROPPED = new Set(['connection', 'keep-alive', 'transfer-encoding', 'set-cookie', 'proxy-authenticate', 'www-authenticate']);

function reply(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** @returns {boolean}  whether a session API path is the relay's */
export function isMcpPath(pathname) {
  return pathname === LEGACY || pathname.startsWith(`${LEGACY}/`) || (pathname.startsWith(PREFIX) && pathname.length > PREFIX.length);
}

/** @returns {{name: string, suffix: string}|null}  which server a path is for, and the rest of it */
export function serverOfPath(pathname) {
  if (pathname === LEGACY || pathname.startsWith(`${LEGACY}/`)) return { name: ENVIRONMENT_SERVER_NAME, suffix: pathname.slice(LEGACY.length) };
  if (!pathname.startsWith(PREFIX)) return null;
  const rest = pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  const name = decodeURIComponent(slash === -1 ? rest : rest.slice(0, slash));
  return name ? { name, suffix: slash === -1 ? '' : rest.slice(slash) } : null;
}

/** The token's subject: the person for a My Woodshed session, the session for a shared one. */
function subjectOf(session) {
  return session.owner ? `private:${session.owner.toLowerCase()}` : `session:${session.id}`;
}

/**
 * @param {{servers: ReturnType<typeof import('./mcpServers.mjs').createMcpServers>, issuer: {sign: Function},
 *          fleet: {taint: (session: object, opts: object) => Promise<object>, isLocked?: (session: object) => boolean},
 *          repoOf: (session: object) => string|null, now?: () => number}} opts
 *   `repoOf` names the session's project's repo; `fleet.taint` locks the session down and marks it, or throws;
 *   `personal` is the one server whose sign-in is a person's own (Slack's, slackMcpLogin.mjs): `{server: {name, url},
 *   eligible(session) -> {ok, why}, authorization(session) -> Promise<string>, grant(session) -> what the console asked of
 *   the session, spend(session) -> one send used}`, which a call reaches only from the owner's own claude session
 */
export function createMcpRelay({ servers, issuer, fleet, repoOf, now = Date.now, personal = null }) {
  const tokens = new Map();
  const headers = new Map();
  // The first relayed call of each session to each server, logged once.
  const relayed = new Set();
  // Each session's calls to ordinary servers in flight, cut the moment its lockdown starts (cut).
  const ordinary = new Map();

  /** Cuts a session's calls to ordinary servers, open or opening: called as its lockdown starts. */
  function cut(sessionId) {
    const held = ordinary.get(sessionId);
    if (!held) return 0;
    ordinary.delete(sessionId);
    for (const destroy of held) destroy();
    if (held.size) console.log('mcpRelay: ordinary calls cut at the lockdown', { sessionId, calls: held.size });
    return held.size;
  }

  function hold(session, destroy) {
    if (!ordinary.has(session.id)) ordinary.set(session.id, new Set());
    const held = ordinary.get(session.id);
    held.add(destroy);
    return () => {
      held.delete(destroy);
      if (!held.size && ordinary.get(session.id) === held) ordinary.delete(session.id);
    };
  }

  async function tokenFor(session, server) {
    const key = `${session.id}\n${server.name}\n${server.audience}`;
    const held = tokens.get(key);
    if (held && held.expiresAt - now() > TOKEN_MARGIN_MS) return held.token;
    const repo = repoOf(session);
    const login = session.owner ? session.owner.toLowerCase() : null;
    const made = await issuer.sign({
      audience: server.audience,
      subject: subjectOf(session),
      ttlSeconds: TOKEN_TTL_SECONDS,
      claims: { ...(login && { login }), session_id: session.id, session_kind: session.owner ? 'private' : 'shared', repo },
    });
    if (tokens.size >= 1000) tokens.clear();
    tokens.set(key, made);
    return made.token;
  }

  async function headerFor(server) {
    const key = `${server.name}\n${server.url}\n${server.headerSavedAt}`;
    const held = headers.get(key);
    if (held && now() - held.at < HEADER_CACHE_MS) return held.value;
    const value = await servers.headerValue(server);
    if (headers.size >= 200) headers.clear();
    headers.set(key, { value, at: now() });
    return value;
  }

  async function authOf(session, server) {
    if (server.auth === 'person') return { authorization: `Bearer ${await personal.authorization(session)}` };
    if (server.auth === 'oidc') return { authorization: `Bearer ${await tokenFor(session, server)}` };
    if (server.auth === 'header') {
      const value = await headerFor(server);
      if (!value) throw Object.assign(new Error(`${server.name}'s ${server.header} header has no value yet: an admin sets it on Console settings`), { shown: true, status: 503 });
      return { [server.header]: value };
    }
    return {};
  }

  // `sent`: what is written to the server before the rest of the request, as read by peekBody ({chunks, complete}), or
// the body to send in its place ({body}, re-serialized after being classified).
function forward(req, res, session, server, suffix, added, sent = null) {
    const target = new URL(server.url);
    const transport = target.protocol === 'http:' ? http : https;
    const url = new URL(req.url, 'http://console');
    // The server's own query (a tenant, say) is kept; the client's parameters are added, never over one of its.
    const query = new URLSearchParams(target.search);
    for (const [key, value] of url.searchParams) if (!query.has(key)) query.append(key, value);
    const search = query.size ? `?${query}` : '';
    const out = {};
    for (const name of REQUEST_HEADERS) if (req.headers[name] !== undefined) out[name] = req.headers[name];
    Object.assign(out, added);
    if (sent?.body) out['content-length'] = String(sent.body.length);
    out.host = target.host;
    if (isLinkLocal(target.hostname)) {
      req.resume();
      console.warn('mcpRelay: refused, a link-local address', { sessionId: session.id, server: server.name });
      return reply(res, 502, { error: `${server.name}'s address is link-local, which the console never calls` });
    }
    const call = transport.request({
      lookup: mcpLookup,
      protocol: target.protocol, hostname: target.hostname, port: target.port || undefined,
      method: req.method, path: `${(suffix ? `${target.pathname.replace(/\/+$/, '')}${suffix}` : target.pathname) || '/'}${search}`, headers: out,
    }, (answer) => {
      const back = {};
      for (const [name, value] of Object.entries(answer.headers)) if (!RESPONSE_DROPPED.has(name)) back[name] = value;
      if (server.auth === 'person' && answer.statusCode === 401) personal.refused?.(session);
      if (answer.statusCode === 401 || answer.statusCode === 403) {
        console.warn('mcpRelay: the MCP server refused what the console added', { sessionId: session.id, server: server.name, auth: server.auth, status: answer.statusCode });
      }
      res.writeHead(answer.statusCode, back);
      answer.pipe(res);
    });
    call.on('error', (err) => {
      console.warn('mcpRelay: MCP server not reached', { sessionId: session.id, server: server.name, message: err?.message });
      if (!res.headersSent) return reply(res, 502, { error: `the console could not reach the MCP server ${server.name}` });
      res.destroy();
    });
    // claude closes a stream it no longer wants (a cancelled call, the server's SSE on its way out): the call goes with it.
    const release = server.production ? () => {} : hold(session, () => { call.destroy(); res.destroy(); req.destroy(); });
    res.on('close', () => {
      release();
      if (!res.writableFinished) call.destroy();
    });
    if (sent?.body) call.end(sent.body);
    else if (sent?.complete) {
      for (const chunk of sent.chunks) call.write(chunk);
      call.end();
    } else {
      for (const chunk of sent?.chunks ?? []) call.write(chunk);
      req.pipe(call);
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {object|null} session  the active session whose token the call carries
   */
  async function handle(req, res, session) {
    const refuse = (code, error, log = null) => {
      req.resume();
      if (log) console.warn(log.message, log.fields);
      return reply(res, code, { error });
    };
    if (!session) return refuse(401, 'not an active Woodshed session', { message: 'mcpRelay: refused, no active session has that token', fields: { from: req.socket.remoteAddress } });
    const path = serverOfPath(new URL(req.url, 'http://console').pathname);
    // An admin's server already registered under that name stays what it was.
    const isPersonal = Boolean(personal && path?.name === personal.server.name && !servers.get(path.name));
    const server = isPersonal ? { ...personal.server, production: false, auth: 'person' } : path ? servers.get(path.name) : null;
    if (!server) return refuse(404, `this console has no MCP server called ${path?.name ?? ''}`, { message: 'mcpRelay: refused, no such server', fields: { sessionId: session.id, server: path?.name ?? null } });
    const allowed = isPersonal ? personal.eligible(session) : serverEligibility(server, session, repoOf(session));
    if (!allowed.ok) {
      return refuse(403, allowed.why, { message: 'mcpRelay: refused', fields: { sessionId: session.id, server: server.name, production: server.production, owner: session.owner ?? null, why: allowed.why } });
    }
    // An ordinary server while the session's lockdown is under way: it is as good as tainted.
    if (!server.production && fleet.isLocked?.(session)) {
      return refuse(403, 'this session is being locked down for production data, so only its production servers are open to it',
        { message: 'mcpRelay: refused', fields: { sessionId: session.id, server: server.name, production: false, owner: session.owner ?? null, why: 'locking down' } });
    }
    // A production server's call is read first, only to tell whether it can return production data: if it can, the
    // taint comes before anything is forwarded; if it cannot (NON_TAINTING), it goes on with the session still free.
    let sent = null;
    let taints = Boolean(server.production);
    let methods = [];
    let answer = null;
    if (server.production && !session.taintedAt) {
      if (req.method === 'GET') {
        // The stream a server opens to send claude what it was not asked for: it may carry anything, so it is not opened
        // before the taint. A server answers 405 where it has none, which claude takes as no stream.
        req.resume();
        res.writeHead(405, { allow: 'POST, DELETE', 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ error: 'this session has not seen production data, so no stream is opened to a production server yet' }));
      }
      if (req.method === 'DELETE') {
        taints = false;
      } else if (req.method === 'POST') {
        const peeked = await peekBody(req, PEEK_BYTES);
        const verdict = peeked.complete ? classifyCall(Buffer.concat(peeked.chunks)) : { taints: true, methods: [], body: null };
        taints = verdict.taints;
        methods = verdict.methods;
        sent = verdict.taints ? peeked : { body: verdict.body };
        answer = verdict.answer ?? null;
      }
    } else if (server.production) {
      taints = false;
    }
    // Before the taint only the server's own MCP endpoint is reached: the body was read as JSON-RPC, but a route beneath
    // it, or a query of the client's, is not something that body decides, and may answer with records.
    if (server.production && !taints && !session.taintedAt && (path.suffix || new URL(req.url, 'http://console').search)) {
      return refuse(403, 'this session has not seen production data, so only the production server\'s own MCP endpoint is open to it, without a path or query of its own',
        { message: 'mcpRelay: refused, not the server\'s MCP endpoint', fields: { sessionId: session.id, server: server.name, owner: session.owner ?? null } });
    }
    // A session that could not be locked down when it started (fleet.taint refuses it) gets nothing before the taint
    // either, not even a list of tools.
    if (server.production && !taints && !session.taintedAt && !session.mayUseProduction) {
      return refuse(503, 'this session started before it could use production, so it cannot be locked down: start a new My Woodshed session, which starts ready for it. This call was not sent.',
        { message: 'mcpRelay: refused, the session was not locked down', fields: { sessionId: session.id, server: server.name, owner: session.owner, why: 'started before it could use production' } });
    }
    if (answer) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(answer);
    }
    if (server.production && taints && !session.taintedAt) {
      try {
        await fleet.taint(session, { why: `production MCP call (${server.name}${methods.length ? `: ${methods.join(', ')}` : ''})` });
      } catch (err) {
        const why = err?.shown ? err.message : 'the session could not be locked down';
        if (!err?.shown) console.error('mcpRelay: taint failed', { sessionId: session.id, message: err?.message });
        return refuse(503, `${why}. Production access needs the session locked down first, so this call was not sent.`,
          { message: 'mcpRelay: refused, the session was not locked down', fields: { sessionId: session.id, server: server.name, owner: session.owner, why } });
      }
    }
    // The personal Slack server writes as the person, so only the send-message tool is passed, while posting is On (eligible) and
    // to the channel the console showed them for this project (`personal.channels`): no search, read, schedule or draft.
    if (isPersonal && req.method === 'POST') {
      const peeked = await peekBody(req, PEEK_BYTES);
      const verdict = peeked.complete ? personalCall(Buffer.concat(peeked.chunks), personal.grant(session), now()) : { refuse: 'the call is too large' };
      if (verdict.refuse) {
        return refuse(403, `${verdict.refuse}: this session may post to Slack only the pull request the console asked it to, to the channel its owner agreed to on My settings`,
          { message: 'mcpRelay: refused, a Slack call outside what the owner agreed to', fields: { sessionId: session.id, server: server.name, owner: session.owner ?? null, why: verdict.refuse } });
      }
      if (verdict.send) personal.spend(session);
      sent = { body: verdict.body };
    }
    let added;
    try {
      added = await authOf(session, server);
    } catch (err) {
      return refuse(err?.status ?? 503, err?.shown ? err.message : `the console could not make what ${server.name} takes`,
        { message: 'mcpRelay: auth not added', fields: { sessionId: session.id, server: server.name, auth: server.auth, message: err?.message } });
    }
    // The first call and the first one that locked the session down are logged apart: connecting comes first.
    const key = `${session.id}\n${server.name}\n${Boolean(server.production && taints)}`;
    if (!relayed.has(key)) {
      if (relayed.size >= 5000) relayed.clear();
      relayed.add(key);
      console.log('mcpRelay: first call relayed', { sessionId: session.id, server: server.name, production: server.production, owner: session.owner ?? null, repo: repoOf(session), taintedAt: session.taintedAt ?? null, taints: Boolean(server.production && taints) });
    }
    // A lockdown that started while the auth was made: the call does not go.
    if (!server.production && (session.taintedAt || fleet.isLocked?.(session))) {
      return refuse(403, 'this session is being locked down for production data, so only its production servers are open to it');
    }
    // The server changed while the auth was made (made production, moved, its auth changed): the call was decided on a
    // record that is no longer it, and does not go. The next one is decided on the new record.
    const latest = isPersonal ? server : servers.get(server.name);
    const fields = (s) => s && JSON.stringify([s.url, s.production, s.shared, s.people, s.repos, s.auth, s.audience, s.header, s.headerSavedAt ?? null]);
    if (fields(latest) !== fields(server)) {
      return refuse(409, `${server.name} changed while this call was made: try it again`,
        { message: 'mcpRelay: refused, the server changed during the call', fields: { sessionId: session.id, server: server.name } });
    }
    return forward(req, res, session, server, path.suffix, added, sent);
  }

  return { isProxyPath: isMcpPath, handle, cut };
}
