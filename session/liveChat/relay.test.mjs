import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createRelay } from './relay.mjs';
import { createLiveWriter, createStreamReader, readLive, unfiledEntries } from './liveText.mjs';
import { MAX_REPLY, readSessionTranscript } from '../sessionTranscript.mjs';

const quiet = { log() {}, warn() {} };
const event = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
const START = event({ type: 'message_start', message: { id: 'msg_1' } });
const say = (text, index = 1) => event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const think = (thinking, index = 0) => event({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } });
const text = (...texts) => texts.map((t) => ({ type: 'text', text: t }));
const STOP = event({ type: 'message_stop' });
const TURN = { stream: true, tools: [{ name: 'Bash', input_schema: {} }], messages: [] };

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

async function relayTo(t, answer, log = quiet) {
  const calls = [];
  const upstream = await listen(t, http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, url: req.url, headers: req.headers, body });
    answer(req, res);
  }));
  const messages = [];
  const url = await listen(t, createRelay({ upstream, onMessage: (m) => messages.push(m), log }));
  const post = (body, headers = {}) => fetch(`${url}/v1/messages?beta=true`, {
    method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer made-up', 'content-type': 'application/json', 'x-claude-code-session-id': 's1', ...headers },
  });
  return { url, upstream, calls, messages, post };
}
const stream = (...parts) => (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'r1' });
  for (const part of parts) res.write(part);
  res.end();
};

test('a turn goes to Anthropic and back as it was, and its text is copied as it comes', async (t) => {
  const { upstream, calls, messages, post } = await relayTo(t, stream(START, say('One'), say(' two'), STOP));
  const res = await post(TURN);
  assert.equal(res.headers.get('request-id'), 'r1');
  assert.equal(await res.text(), START + say('One') + say(' two') + STOP);
  assert.deepEqual([calls[0].method, calls[0].url, calls[0].headers.authorization, calls[0].headers.host], ['POST', '/v1/messages?beta=true', 'Bearer made-up', new URL(upstream).host]);
  assert.deepEqual(JSON.parse(calls[0].body), TURN);
  assert.deepEqual(messages.map((m) => [m.id, m.session, m.blocks, m.done]), [['msg_1', 's1', text('One'), false], ['msg_1', 's1', text('One two'), false], ['msg_1', 's1', text('One two'), true]]);
  assert.ok(!JSON.stringify(messages).includes('made-up'));
});

test('a subagent, a command\'s own call, the title, a web search and a compaction are passed on and never copied', async (t) => {
  const { messages, post } = await relayTo(t, stream(START, say('text'), STOP));
  for (const [body, headers] of [
    [TURN, { 'x-claude-code-agent-id': 'a1' }],
    [TURN, { 'x-claude-code-session-id': '' }],
    [{ ...TURN, tools: undefined }],
    [{ ...TURN, tools: [{ type: 'web_search_20250305', name: 'web_search' }] }],
  ]) assert.match(await (await post(body, headers)).text(), /message_stop/);
  assert.deepEqual(messages, []);
  const summary = await relayTo(t, stream(START, say('<sum'), say('mary>1. '), STOP));
  await (await summary.post(TURN)).text();
  assert.deepEqual(summary.messages, []);
  const thought = await relayTo(t, stream(START, think('Summing up'), say('<summary>1. '), STOP));
  await (await thought.post(TURN)).text();
  assert.deepEqual(thought.messages.at(-1).blocks, [], 'its thinking is taken back once its tag is seen');
});

test('an error of Anthropic\'s, a broken stream, and Anthropic not reached all reach claude as they are', async (t) => {
  const busy = await relayTo(t, (req, res) => res.writeHead(529, { 'retry-after': '3' }).end('{"type":"error"}'));
  const res = await busy.post(TURN);
  assert.deepEqual([res.status, res.headers.get('retry-after'), await res.text()], [529, '3', '{"type":"error"}']);
  const logged = [];
  const odd = await relayTo(t, stream('data: not json\n\n', STOP), { warn: (...args) => logged.push(args) });
  assert.equal(await (await odd.post(TURN)).text(), `data: not json\n\n${STOP}`, 'a copy that fails is dropped, never the call');
  assert.deepEqual(logged, [['liveChat: copy dropped, the call goes on', { error: 'SyntaxError' }]], 'and nothing of the answer is logged');
  const cut = await relayTo(t, (req, r) => { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write(START); setTimeout(() => r.destroy(), 20); });
  await assert.rejects(async () => (await cut.post(TURN)).text());
  const url = await listen(t, createRelay({ upstream: 'http://127.0.0.1:1', onMessage() {}, log: quiet }));
  assert.equal((await fetch(`${url}/v1/messages`, { method: 'POST', body: '{}' })).status, 502);
});

test('claude hanging up ends the call to Anthropic', async (t) => {
  let ended;
  const gone = new Promise((resolve) => { ended = resolve; });
  const { url } = await relayTo(t, (req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(START); res.on('close', ended); });
  const stop = new AbortController();
  await fetch(`${url}/v1/messages`, { method: 'POST', body: JSON.stringify(TURN), signal: stop.signal });
  stop.abort();
  await gone;
});

test('what claude says as thinking before a tool call is copied, and thinking with no words is not', () => {
  const seen = [];
  const read = createStreamReader({ session: 's1', onMessage: (m) => seen.push(m) });
  const open = (type, index) => event({ type: 'content_block_start', index, content_block: { type, [type]: '' } });
  read(Buffer.from(START + open('thinking', 0) + think('') + open('thinking', 1) + think('I will', 1)));
  assert.deepEqual(seen.map((m) => m.blocks), [[{ type: 'thinking', text: 'I will' }]]);
  read(Buffer.from(think(' run it.', 1) + open('text', 2) + say('Running.', 2) + STOP));
  assert.deepEqual(seen[0].blocks, [{ type: 'thinking', text: 'I will' }], 'one told stays as it was');
  assert.deepEqual(seen.at(-1).blocks, [{ type: 'thinking', text: 'I will run it.' }, { type: 'text', text: 'Running.' }]);
  assert.deepEqual(unfiledEntries({ message: seen.at(-1) }, { buf: Buffer.alloc(0), entries: [] }).map((e) => [e.role, e.event, e.text, e.unfiled]),
    [['event', 'thinking', 'I will run it.', true], ['assistant', undefined, 'Running.', true]]);
});

test('a character cut between two chunks is whole', () => {
  const seen = [];
  const read = createStreamReader({ session: 's1', onMessage: (m) => seen.push(m.blocks[0].text) });
  const bytes = Buffer.from(START + say('né → ✓'));
  for (const byte of bytes) read(Buffer.from([byte]));
  assert.deepEqual(seen, ['né → ✓']);
});

test('Chat has the message being written until the transcript holds it, and none of another conversation\'s', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 's1.jsonl');
  const live = path.join(dir, 'live');
  fs.mkdirSync(live);
  const file = (o) => fs.appendFileSync(transcript, `${JSON.stringify({ timestamp: new Date().toISOString(), ...o })}\n`);
  const read = (since) => readSessionTranscript({ agent: 'claude', claudeDir: dir, codexHome: dir, live, ...(since && { since }) });
  const write = (o, session = 's1') => fs.writeFileSync(path.join(live, `${session}.json`), JSON.stringify({ id: 'msg_1', at: Date.now(), blocks: text('One', 'Two'), done: false, ...o }));
  file({ type: 'user', timestamp: new Date(Date.now() - 1000).toISOString(), message: { role: 'user', content: 'Go' } });
  const before = await read();
  assert.equal((await read(before.writtenAt)).unchanged, true);
  write({});
  const during = await read(before.writtenAt);
  assert.deepEqual(during.entries.slice(1).map((e) => [e.role, e.text, e.unfiled, e.id]), [['assistant', 'One', true, undefined], ['assistant', 'Two', true, undefined]]);
  assert.equal((await read(during.writtenAt)).unchanged, true);
  file({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'One' }] } });
  const filed = await read(during.writtenAt);
  assert.deepEqual(filed.entries.map((e) => [e.text, e.unfiled]), [['Go', undefined], ['One', undefined]]);
  write({ id: 'msg_2' }, 'another');
  assert.equal((await read()).entries.length, 2);
  // As long as a filed reply is kept, and no longer.
  write({ id: 'msg_4', at: Date.now(), blocks: text('x'.repeat(MAX_REPLY + 10)) });
  assert.equal((await read()).entries.at(-1).text.length, MAX_REPLY + 1);
  // Cut short: the transcript has something newer, and never this.
  write({ id: 'msg_3', at: Date.now() - 500 });
  file({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
  assert.equal((await read()).entries.at(-1).text, '[Request interrupted by user]');
  assert.deepEqual(unfiledEntries(readLive(path.join(dir, 'none'), transcript), { buf: Buffer.alloc(0), entries: [] }), []);
});

test('a transcript and a copy written at the same time are not taken for either one read alone', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 's1.jsonl');
  const live = path.join(dir, 'live');
  const copy = path.join(live, 's1.json');
  fs.mkdirSync(live);
  const now = Math.floor(Date.now() / 1000);
  const line = (o) => `${JSON.stringify({ timestamp: new Date((now - 1) * 1000).toISOString(), ...o })}\n`;
  const read = (since) => readSessionTranscript({ agent: 'claude', claudeDir: dir, codexHome: dir, live, ...(since && { since }) });
  const texts = (answer) => answer.entries?.map((e) => e.text);
  fs.writeFileSync(transcript, line({ type: 'user', message: { role: 'user', content: 'Go' } }));
  fs.utimesSync(transcript, now, now);
  const before = await read();
  // The copy lands at the transcript's time.
  fs.writeFileSync(copy, JSON.stringify({ id: 'msg_1', at: now * 1000, blocks: text('One'), done: true }));
  fs.utimesSync(copy, now, now);
  assert.deepEqual(texts(await read(before.writtenAt)), ['Go', 'One']);
  // The transcript lands at the copy's.
  fs.utimesSync(transcript, now - 1, now - 1);
  const during = await read();
  fs.appendFileSync(transcript, line({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'One, filed' }] } }));
  fs.utimesSync(transcript, now, now);
  const filed = await read(during.writtenAt);
  assert.deepEqual(texts(filed), ['Go', 'One, filed']);
  assert.equal((await read(filed.writtenAt)).unchanged, true, 'and the next read costs a stat again');
});

test('a message filed as Chat reads is shown from the transcript, not left as the copy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 's1.jsonl');
  const live = path.join(dir, 'live');
  fs.mkdirSync(live);
  const file = (o) => fs.appendFileSync(transcript, `${JSON.stringify({ timestamp: new Date().toISOString(), ...o })}\n`);
  file({ type: 'user', timestamp: new Date(Date.now() - 1000).toISOString(), message: { role: 'user', content: 'Go' } });
  fs.writeFileSync(path.join(live, 's1.json'), JSON.stringify({ id: 'msg_1', at: Date.now(), blocks: text('One'), done: true }));
  const readFileSync = fs.readFileSync.bind(fs);
  // claude files the message just as the live file is read.
  t.mock.method(fs, 'readFileSync', (name, ...rest) => {
    const text = readFileSync(name, ...rest);
    if (name === path.join(live, 's1.json')) file({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'One' }] } });
    return text;
  });
  const { entries } = await readSessionTranscript({ agent: 'claude', claudeDir: dir, codexHome: dir, live });
  assert.deepEqual(entries.map((e) => [e.text, e.unfiled]), [['Go', undefined], ['One', undefined]]);
});

test('each conversation has a file of its own, and a name that is no conversation\'s none', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keep = createLiveWriter(dir, { everyMs: 5 });
  keep({ id: 'm1', session: 'one', blocks: ['a'] });
  keep({ id: 'm2', session: 'two', blocks: ['b'] });
  keep({ id: 'm1', session: 'one', blocks: ['a b'] });
  keep({ id: 'm3', session: '../out', blocks: ['c'] });
  await new Promise((resolve) => { setTimeout(resolve, 60); });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['one.json', 'two.json']);
  assert.deepEqual([readLive(dir, '/x/one.jsonl').message.blocks, readLive(dir, '/x/two.jsonl').message.blocks], [['a b'], ['b']]);
});
