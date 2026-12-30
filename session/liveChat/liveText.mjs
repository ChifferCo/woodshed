// The message claude is writing, from the API's stream (relay.mjs) to Chat's read of the conversation
// (session/sessionTranscript.mjs), until the transcript holds it. The two are matched by Anthropic's own message id,
// which claude keeps on every line of the message it files. Each conversation has a file of its own, named as its
// transcript is, so an agent beside the session's own, or a claude it runs, never replaces another's.

import fs from 'node:fs';
import path from 'node:path';

// A compaction's answer is a summary for claude itself, in these tags: never shown, from its first character.
const SUMMARY_TAGS = ['<summary>', '<analysis>'];
const isSummary = (text) => SUMMARY_TAGS.some((tag) => text.startsWith(tag) || tag.startsWith(text));

/**
 * Reads one answer's server-sent events.
 * @param {{session: string|null, onMessage: (message: {id: string, session: string|null, at: number, blocks: {type: 'text'|'thinking', text: string}[], done: boolean}) => void}} opts
 *   blocks: the message's words so far, in order: its text, and the summaries claude may give of its thinking, which
 *   can be all it says before a tool call. Thinking sent with no words, and tool calls, are left out
 * @returns {(chunk: Buffer) => void}
 */
export function createStreamReader({ session, onMessage }) {
  // Bytes, not text: a chunk may end inside a character.
  let rest = Buffer.alloc(0);
  let message = null;
  const parts = new Map();
  const said = (done = false) => {
    const blocks = [...parts.values()].filter((b) => b.text.trim()).map((b) => ({ ...b }));
    const first = blocks.find((b) => b.type === 'text');
    // A compaction's thinking may have been told before its tag was seen: taken back.
    const compaction = Boolean(first) && isSummary(first.text.trimStart());
    if (compaction && !message.blocks.length) return;
    message.blocks = compaction ? [] : blocks;
    message.done = done;
    if (blocks.length) onMessage({ ...message });
  };
  const event = (e) => {
    if (e.type === 'message_start') message = { id: e.message.id, session, at: Date.now(), blocks: [], done: false };
    if (!message) return;
    const { type } = e.content_block ?? {};
    if (e.type === 'content_block_start' && (type === 'text' || type === 'thinking')) parts.set(e.index, { type, text: e.content_block[type] ?? '' });
    if (e.type === 'content_block_delta' && (e.delta?.type === 'text_delta' || e.delta?.type === 'thinking_delta')) {
      const kind = e.delta.type === 'text_delta' ? 'text' : 'thinking';
      const part = parts.get(e.index) ?? { type: kind, text: '' };
      part.text += e.delta[kind] ?? '';
      parts.set(e.index, part);
      said();
    }
    if (e.type === 'message_stop') said(true);
  };
  return (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    let end;
    while ((end = rest.indexOf(0x0a)) !== -1) {
      const line = rest.toString('utf8', 0, end).trimEnd();
      rest = rest.subarray(end + 1);
      if (line.startsWith('data:')) event(JSON.parse(line.slice(5)));
    }
  };
}

const SESSION_RE = /^[\w-]{1,64}$/;
const fileOf = (dir, session) => path.join(dir, `${session}.json`);

/** Keeps each conversation's newest message in `dir`, whole each time, at most every `everyMs`. */
export function createLiveWriter(dir, { everyMs = 200 } = {}) {
  // What waits to be written, by conversation.
  const waiting = new Map();
  const write = (session) => {
    const message = waiting.get(session);
    waiting.delete(session);
    const file = fileOf(dir, session);
    try {
      fs.writeFileSync(`${file}.new`, JSON.stringify(message), { mode: 0o600 });
      fs.renameSync(`${file}.new`, file);
    } catch (err) {
      console.warn('liveChat: live text not kept', { error: err.code ?? err.name });
    }
  };
  return (message) => {
    // A name in a header, and here a file's.
    if (!SESSION_RE.test(message.session)) return;
    if (!waiting.has(message.session)) setTimeout(write, everyMs, message.session);
    waiting.set(message.session, message);
  };
}

/** @returns {{message: object, mtimeMs: number}|null}  what is kept of the conversation of that transcript */
export function readLive(dir, transcript) {
  const file = fileOf(dir, path.basename(transcript, '.jsonl'));
  try {
    const { mtimeMs } = fs.statSync(file);
    return { message: JSON.parse(fs.readFileSync(file, 'utf8')), mtimeMs };
  } catch {
    return null;
  }
}

/**
 * The entries a transcript lacks of the message being written: none once it holds a line of that message, and none
 * of one the transcript has moved on from (a turn cut short with Esc).
 * @param {{message: object}|null} live  readLive()'s answer
 * @param {{buf: Buffer, entries: {at: string|null}[]}} transcript
 */
export function unfiledEntries(live, { buf, entries }) {
  const m = live?.message;
  if (!m?.id || !Array.isArray(m.blocks)) return [];
  if (buf.includes(m.id)) return [];
  if (entries.some((e) => Date.parse(e.at ?? '') > m.at)) return [];
  const at = new Date(m.at).toISOString();
  return m.blocks.map(({ type, text }) => ({ ...(type === 'thinking' ? { role: 'event', event: 'thinking' } : { role: 'assistant' }), text: text.trim(), at, unfiled: true }));
}
