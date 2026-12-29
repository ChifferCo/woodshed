// claudeRelay: claude's calls to Anthropic, passed on as they are, with a copy of what it is writing kept for Chat.
// claude files a message in its transcript only once it is over, tool calls and all, so Chat, which reads that file,
// shows a line said before a long edit only when the edit is written. The API's stream has the text as it comes.
//
// claude is pointed here by ANTHROPIC_BASE_URL (a trial: the dev console's DEV_CONSOLE_CLAUDE_RELAY=1; no session runs
// it). It listens on loopback alone. Every request goes to api.anthropic.com and nowhere else, its headers and body
// untouched, but for asking for a stream that is not compressed. The credential passes through and is never logged or
// kept, nor is any of the request, read only to tell a turn from a side call; what is kept, in one file, is the text of
// the message being written (liveText.mjs).
//
// claude's own call never waits on the copy: a copy that fails is dropped, and the bytes go on.
//
//   node claudeRelay.mjs   CLAUDE_RELAY_PORT, CLAUDE_RELAY_FILE

import http from 'node:http';
import https from 'node:https';

import { isMain } from '../shared/isMain.mjs';
import { createLiveWriter, createStreamReader } from './liveText.mjs';

// The connection's own, each way: never passed on.
const HOP_BY_HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
const passedOn = (headers, also = []) => Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name) && !also.includes(name)));

/**
 * @returns {boolean}  a call that may write a message of the conversation: claude names its session in a header, which
 *   a command it runs that calls Anthropic itself does not, and a subagent's names its agent too
 */
function mayBeTurn(req) {
  return req.method === 'POST' && /^\/v1\/messages(\?|$)/.test(req.url)
    && Boolean(req.headers['x-claude-code-session-id']) && !req.headers['x-claude-code-agent-id'];
}

/**
 * Whether a call's body is a turn of the conversation, which offers claude its own tools. The calls claude makes on the
 * side do not: the session's title has none, and a web search's has Anthropic's search tool alone (measured on Claude
 * Code 2.1.358). A compaction's does, and is told by what it writes (liveText.mjs).
 * @param {string} body
 */
export function isTurn(body) {
  try {
    const { tools } = JSON.parse(body);
    return Array.isArray(tools) && tools.some((t) => t?.input_schema);
  } catch {
    return false;
  }
}

/**
 * @param {{upstream?: string, onMessage: (message: object) => void, log?: Console}} opts
 *   onMessage: each change to the message being written (createStreamReader)
 * @returns {import('node:http').Server}
 */
export function createClaudeRelay({ upstream = 'https://api.anthropic.com', onMessage, log = console }) {
  const to = new URL(upstream);
  const client = to.protocol === 'http:' ? http : https;
  const agent = new client.Agent({ keepAlive: true });
  return http.createServer((req, res) => {
    const copied = mayBeTurn(req);
    const sent = [];
    if (copied) req.on('data', (chunk) => sent.push(chunk));
    const out = client.request({
      hostname: to.hostname, port: to.port || undefined, method: req.method, path: req.url, agent,
      headers: { ...passedOn(req.headers, copied ? ['accept-encoding'] : []), host: to.host },
    }, (answer) => {
      res.writeHead(answer.statusCode, passedOn(answer.headers));
      if (copied && answer.statusCode === 200 && /^text\/event-stream/.test(answer.headers['content-type'] ?? '') && isTurn(Buffer.concat(sent).toString())) {
        const read = createStreamReader({ session: req.headers['x-claude-code-session-id'], onMessage });
        let broken = false;
        answer.on('data', (chunk) => {
          if (broken) return;
          try {
            read(chunk);
          } catch (err) {
            broken = true;
            // Its class alone: a JSON error's message quotes the answer.
            log.warn('claudeRelay: copy dropped, the call goes on', { error: err.name });
          }
        });
      }
      answer.pipe(res);
      // Cut short by Anthropic: claude must see it cut, never a whole answer.
      answer.on('error', () => res.destroy());
    });
    out.on('error', (err) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      log.warn('claudeRelay: Anthropic not reached', { message: err.message });
      res.writeHead(502, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'the session\'s relay could not reach Anthropic' } }));
    });
    res.on('close', () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  });
}

if (isMain(import.meta.url)) {
  const port = Number(process.env.CLAUDE_RELAY_PORT);
  const file = process.env.CLAUDE_RELAY_FILE;
  if (!port || !file) throw new Error('set CLAUDE_RELAY_PORT and CLAUDE_RELAY_FILE');
  const server = createClaudeRelay({ onMessage: createLiveWriter(file) });
  // A long turn is one request: no limit of Node's cuts it.
  server.requestTimeout = 0;
  server.listen(port, '127.0.0.1', () => console.log('claudeRelay: listening', { port }));
}
