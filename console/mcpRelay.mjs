// The console's MCP relay: a session's claude reaches each MCP server the console hands it (mcpServers.mjs) here, with
// its own session token, and the console sends the call on with what the server takes, which the session never sees.
//
//   *  /mcp/<name>[/...]   Authorization: Bearer <SESSION_TOKEN>  ->  the server's URL[/...], Streamable HTTP, with
//                          the server's auth: a token the console signs (oidc, audience as set, sub private:<login> or
//                          session:<id>), a header from the secret store (header), or nothing (none)
//   *  /prod-mcp[/...]     the same, for the installation's environment's server (woodshed-prod)
//
// A production server's first call from a session, of any kind (initialize and tools/list included), taints the
// session before the call goes on: the fleet locks its network down and only then is the call forwarded (fleet.taint).
// A session that cannot be locked down is refused and stays untainted. Nothing ever makes a session untainted again,
// and a tainted session's calls to any other server are refused.

import http from 'node:http';
import https from 'node:https';

import { ENVIRONMENT_SERVER_NAME, isLinkLocal, mcpLookup, serverEligibility } from './mcpServers.mjs';
import { DEFAULT_ASK_MINUTES, previewArgs } from './mcpApprovals.mjs';
import { decide, readRequest, refusalText } from './mcpToolRules.mjs';

const PREFIX = '/mcp/';
const LEGACY = '/prod-mcp';
// Each token lasts this long; the relay makes a new one when less than a minute is left.
const TOKEN_TTL_SECONDS = 5 * 60;
const TOKEN_MARGIN_MS = 60_000;
// A header's value is read from the secret store at most this often.
const HEADER_CACHE_MS = 60_000;
// What a call may carry on to the MCP server and what comes back: Streamable HTTP's own headers, never the session's
// Authorization, a cookie or anything hop-by-hop.
const REQUEST_HEADERS = ['accept', 'content-type', 'content-length', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'user-agent'];
// A server with tool rules has each request read before it goes on: one bigger than this, or slower, is refused.
const MAX_SCREENED_BYTES = 1024 * 1024;
const SCREEN_TIMEOUT_MS = 30_000;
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
 *          repoOf: (session: object) => string|null, approvals?: ReturnType<typeof import('./mcpApprovals.mjs').createToolApprovals>|null,
 *          notifyAsk?: (session: object, ask: {server: string, tool: string}) => unknown, toolRules?: ReturnType<typeof import('./mcpToolRules.mjs').createToolRules>|null,
 *          now?: () => number}} opts
 *   `repoOf` names the session's project's repo; `fleet.taint` locks the session down and marks it, or throws;
 *   `fleet.noteToolCall` (optional) keeps what a rule refused on the session's record; `toolRules` says what each
 *   server's tools may do, and a server it has none for is relayed as it always was
 */
export function createMcpRelay({ servers, issuer, fleet, repoOf, toolRules = null, approvals = null, notifyAsk = null, now = Date.now }) {
  const tokens = new Map();
  const headers = new Map();
  // The first relayed call of each session to each server, logged once.
  const relayed = new Set();
  // Each session's calls to ordinary servers in flight, cut the moment its lockdown starts (cut).
  const ordinary = new Map();

  /** Cuts a session's calls to ordinary servers, open or opening: called as its lockdown starts. */
  function cut(sessionId) {
    approvals?.cut(sessionId);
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
    if (server.auth === 'oidc') return { authorization: `Bearer ${await tokenFor(session, server)}` };
    if (server.auth === 'header') {
      const value = await headerFor(server);
      if (!value) throw Object.assign(new Error(`${server.name}'s ${server.header} header has no value yet: an admin sets it on Console settings`), { shown: true, status: 503 });
      return { [server.header]: value };
    }
    return {};
  }

  const textResult = (text) => ({ isError: true, content: [{ type: 'text', text }] });

  /**
   * The relay's own answer to a request it refused for a tool rule: one the agent can read as a tool's result, or for a
   * request that was no call, an HTTP error with the reason.
   */
  function answerRefused(res, read, refusals, others) {
    if (!read || !read.ok) return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `${others} The console relays only what it can read while this server's tools have rules.` } });
    const byTool = new Map(refusals.map((r) => [r.id, r]));
    const answers = read.messages.filter((m) => m.id !== undefined && m.method !== undefined).map((m) => {
      const refusal = m.method === 'tools/call' ? byTool.get(m.id) : null;
      if (refusal) return { jsonrpc: '2.0', id: m.id, result: textResult(refusal.text) };
      if (m.method === 'tools/call') return { jsonrpc: '2.0', id: m.id, result: textResult('The console did not run this call: another call in the same request was refused by a tool rule, so none of them ran.') };
      return { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'The console did not run this request: another call in the same request was refused by a tool rule.' } };
    });
    if (!answers.length) return reply(res, 403, { error: refusals[0]?.text ?? others });
    return reply(res, 200, read.batch ? answers : answers[0]);
  }

  /** Reads a request body, within the limit and the time. @returns {Promise<Buffer|null>}  null when it was too big or slow or cut off */
  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      const timer = setTimeout(() => done(null), SCREEN_TIMEOUT_MS);
      function done(value) {
        clearTimeout(timer);
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', onError);
        req.off('aborted', onError);
        resolve(value);
      }
      const onData = (chunk) => {
        size += chunk.length;
        if (size > MAX_SCREENED_BYTES) {
          req.resume();
          return done(null);
        }
        chunks.push(chunk);
      };
      const onEnd = () => done(Buffer.concat(chunks));
      const onError = () => done(null);
      req.on('data', onData);
      req.on('end', onEnd);
      req.on('error', onError);
      req.on('aborted', onError);
    });
  }

  /**
   * A server with tool rules: what the request asks is read before it goes on, and what is sent is what was read (parsed
   * and written again, so no duplicate key or odd encoding can be one thing to the console and another to the server).
   * @returns {Promise<{answered: true}|{answered: false, body?: Buffer}>}  answered when the relay replied itself
   */
  async function screen(req, res, session, server, suffix, rules) {
    const repo = repoOf(session);
    const enforcing = rules.mode !== 'log';
    // A request it cannot read is refused when the rules are enforced. In log mode it goes on as it came (`raw` when it
    // was read already), and is logged.
    const stop = (code, error, why, raw = null) => {
      console.warn('mcpRelay: the request cannot be read under tool rules', { sessionId: session.id, server: server.name, why, mode: rules.mode });
      if (!enforcing) return { answered: false, ...(raw && { body: raw }) };
      req.resume();
      reply(res, code, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `${error} The console relays only what it can read while ${server.name}'s tools have rules.` } });
      return { answered: true };
    };
    // Streamable HTTP has one endpoint, `url` itself. Another path (a legacy SSE transport's /messages, say) carries calls
    // the console would not read.
    if (suffix !== '' && suffix !== '/') {
      return stop(403, `${server.name} has tool rules, and this path is not its MCP endpoint.`, 'path');
    }
    if (req.method === 'GET' || req.method === 'DELETE' || req.method === 'HEAD') {
      // The server's own stream to the client, or the end of the MCP session: no tool is called by either.
      req.resume();
      return { answered: false };
    }
    if (req.method !== 'POST') return stop(405, `${req.method} is not a method the console relays to ${server.name}.`, 'method');
    const encoding = String(req.headers['content-encoding'] ?? '').trim().toLowerCase();
    if (encoding && encoding !== 'identity') return stop(415, 'The request is compressed.', 'content-encoding');
    const raw = await readBody(req);
    if (!raw) {
      // Whatever was read is gone: even in log mode there is nothing left to send on.
      req.resume();
      console.warn('mcpRelay: the request cannot be read under tool rules', { sessionId: session.id, server: server.name, why: 'body not read', mode: rules.mode });
      reply(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `The request was too big, too slow or cut off. The console reads at most ${MAX_SCREENED_BYTES / 1024} KB of a request while ${server.name}'s tools have rules.` } });
      return { answered: true };
    }
    const read = readRequest(raw);
    if (!read.ok) return stop(400, `${read.why}.`, read.why, raw);
    const refusals = [];
    const asks = [];
    const note = (call, verdict, outcome, extra = {}) => {
      const entry = { server: server.name, tool: call.tool, rule: verdict.rule, layer: verdict.layer };
      const id = fleet.noteToolCall?.(session, { ...entry, outcome, ...(outcome === 'asked' && { args: previewArgs(call.args) }), ...extra });
      console.warn({ blocked: 'mcpRelay: tool refused by a rule', 'would-block': 'mcpRelay: tool would be refused by a rule (log only)', asked: 'mcpRelay: tool held for a person', 'would-ask': 'mcpRelay: tool would be held for a person (log only)' }[outcome],
        { sessionId: session.id, owner: session.owner ?? null, repo, ...entry });
      return { entry, entryId: id };
    };
    for (const call of read.calls) {
      const verdict = decide(rules, repo, call.tool);
      if (verdict.action === 'allow') continue;
      if (verdict.action === 'ask') {
        if (!enforcing) {
          note(call, verdict, 'would-ask');
          continue;
        }
        // A relay with nobody to ask refuses what asks.
        if (!approvals) {
          refusals.push({ id: call.id, text: refusalText({ server: server.name, tool: call.tool, why: 'nobody' }) });
          note(call, verdict, 'blocked');
          continue;
        }
        asks.push({ call, verdict });
        continue;
      }
      refusals.push({ id: call.id, text: refusalText({ server: server.name, tool: call.tool, why: verdict.layer === 'default' ? 'default' : 'rule' }) });
      note(call, verdict, enforcing ? 'blocked' : 'would-block');
    }
    // A request with a blocked call asks nobody about the others: none of it runs.
    if (enforcing && !refusals.length && asks.length) {
      const closed = { value: false };
      res.on('close', () => { closed.value = true; });
      const answers = await Promise.all(asks.map(async ({ call, verdict }) => {
        const refuse = (why, by = null) => ({ id: call.id, text: refusalText({ server: server.name, tool: call.tool, why, by }) });
        // Nobody watches a session that is not running: nothing is held for a person who may never come.
        if (session.status !== 'running') {
          note(call, verdict, 'blocked');
          return refuse('nobody');
        }
        const held = approvals.request({ sessionId: session.id, minutes: rules.askMinutes ?? DEFAULT_ASK_MINUTES });
        if (!held) {
          note(call, verdict, 'blocked');
          return refuse('busy');
        }
        const { entryId } = note(call, verdict, 'asked', { approval: held.id, expiresInMinutes: rules.askMinutes ?? DEFAULT_ASK_MINUTES });
        res.on('close', () => approvals.drop(held.id, 'abandoned'));
        if (closed.value) approvals.drop(held.id, 'abandoned');
        try {
          notifyAsk?.(session, { server: server.name, tool: call.tool });
        } catch (err) {
          console.warn('mcpRelay: the person asking was not told', { sessionId: session.id, message: err?.message });
        }
        const done = await held.decision;
        fleet.settleToolCall?.(session, entryId, done.outcome, done.by, { dropArgs: server.production });
        console.log('mcpRelay: held tool settled', { sessionId: session.id, server: server.name, tool: call.tool, outcome: done.outcome, by: done.by });
        return done.outcome === 'approved' ? null : refuse(done.outcome === 'denied' ? 'denied' : done.outcome === 'timed-out' ? 'timed-out' : done.outcome === 'cut' ? 'cut' : 'timed-out', done.by);
      }));
      for (const refusal of answers) if (refusal) refusals.push(refusal);
      // The agent hung up, or the session was locked down, while it waited: nothing goes on.
      if (closed.value) return { answered: true };
    }
    if (!enforcing) return { answered: false, body: raw };
    if (refusals.length) {
      answerRefused(res, read, refusals, 'A tool call was refused by a rule.');
      return { answered: true };
    }
    return { answered: false, body: Buffer.from(JSON.stringify(read.batch ? read.messages : read.messages[0])) };
  }

  function forward(req, res, session, server, suffix, added, screened = null) {
    const target = new URL(server.url);
    const transport = target.protocol === 'http:' ? http : https;
    const url = new URL(req.url, 'http://console');
    // The server's own query (a tenant, say) is kept; the client's parameters are added, never over one of its.
    const query = new URLSearchParams(target.search);
    for (const [key, value] of url.searchParams) if (!query.has(key)) query.append(key, value);
    const search = query.size ? `?${query}` : '';
    const out = {};
    for (const name of REQUEST_HEADERS) if (req.headers[name] !== undefined) out[name] = req.headers[name];
    if (screened) out['content-length'] = String(screened.length);
    Object.assign(out, added);
    out.host = target.host;
    if (isLinkLocal(target.hostname)) {
      req.resume();
      console.warn('mcpRelay: refused, a link-local address', { sessionId: session.id, server: server.name });
      return reply(res, 502, { error: `${server.name}'s address is link-local, which the console never calls` });
    }
    const call = transport.request({
      lookup: mcpLookup,
      protocol: target.protocol, hostname: target.hostname, port: target.port || undefined,
      method: req.method, path: `${`${target.pathname.replace(/\/+$/, '')}${suffix}` || '/'}${search}`, headers: out,
    }, (answer) => {
      const back = {};
      for (const [name, value] of Object.entries(answer.headers)) if (!RESPONSE_DROPPED.has(name)) back[name] = value;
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
    if (screened) call.end(screened);
    else req.pipe(call);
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
    const server = path ? servers.get(path.name) : null;
    if (!server) return refuse(404, `this console has no MCP server called ${path?.name ?? ''}`, { message: 'mcpRelay: refused, no such server', fields: { sessionId: session.id, server: path?.name ?? null } });
    const allowed = serverEligibility(server, session, repoOf(session));
    if (!allowed.ok) {
      return refuse(403, allowed.why, { message: 'mcpRelay: refused', fields: { sessionId: session.id, server: server.name, production: server.production, owner: session.owner ?? null, why: allowed.why } });
    }
    // An ordinary server while the session's lockdown is under way: it is as good as tainted.
    if (!server.production && fleet.isLocked?.(session)) {
      return refuse(403, 'this session is being locked down for production data, so only its production servers are open to it',
        { message: 'mcpRelay: refused', fields: { sessionId: session.id, server: server.name, production: false, owner: session.owner ?? null, why: 'locking down' } });
    }
    // A production server's taint comes first, whatever the call: the body is not read until the session is locked down.
    if (server.production && !session.taintedAt) {
      try {
        await fleet.taint(session, { why: `production MCP call (${server.name})` });
      } catch (err) {
        const why = err?.shown ? err.message : 'the session could not be locked down';
        if (!err?.shown) console.error('mcpRelay: taint failed', { sessionId: session.id, message: err?.message });
        return refuse(503, `${why}. Production access needs the session locked down first, so this call was not sent.`,
          { message: 'mcpRelay: refused, the session was not locked down', fields: { sessionId: session.id, server: server.name, owner: session.owner, why } });
      }
    }
    // A server with tool rules: the request is read, and refused if a rule says so, before anything is made for it.
    const rules = toolRules?.get(server.name) ?? null;
    let screened = null;
    if (rules) {
      const out = await screen(req, res, session, server, path.suffix, rules);
      if (out.answered) return undefined;
      screened = out.body ?? null;
    }
    let added;
    try {
      added = await authOf(session, server);
    } catch (err) {
      return refuse(err?.status ?? 503, err?.shown ? err.message : `the console could not make what ${server.name} takes`,
        { message: 'mcpRelay: auth not added', fields: { sessionId: session.id, server: server.name, auth: server.auth, message: err?.message } });
    }
    const key = `${session.id}\n${server.name}`;
    if (!relayed.has(key)) {
      if (relayed.size >= 5000) relayed.clear();
      relayed.add(key);
      console.log('mcpRelay: first call relayed', { sessionId: session.id, server: server.name, production: server.production, owner: session.owner ?? null, repo: repoOf(session), taintedAt: session.taintedAt ?? null });
    }
    // A lockdown that started while the auth was made: the call does not go.
    if (!server.production && (session.taintedAt || fleet.isLocked?.(session))) {
      return refuse(403, 'this session is being locked down for production data, so only its production servers are open to it');
    }
    // The server changed while the auth was made (made production, moved, its auth changed): the call was decided on a
    // record that is no longer it, and does not go. The next one is decided on the new record.
    const latest = servers.get(server.name);
    const fields = (s) => s && JSON.stringify([s.url, s.production, s.shared, s.people, s.repos, s.auth, s.audience, s.header, s.headerSavedAt ?? null]);
    if (fields(latest) !== fields(server)) {
      return refuse(409, `${server.name} changed while this call was made: try it again`,
        { message: 'mcpRelay: refused, the server changed during the call', fields: { sessionId: session.id, server: server.name } });
    }
    if (JSON.stringify(toolRules?.get(server.name) ?? null) !== JSON.stringify(rules)) {
      return refuse(409, `${server.name}'s tool rules changed while this call was made: try it again`,
        { message: 'mcpRelay: refused, the tool rules changed during the call', fields: { sessionId: session.id, server: server.name } });
    }
    return forward(req, res, session, server, path.suffix, added, screened);
  }

  return { isProxyPath: isMcpPath, handle, cut };
}
