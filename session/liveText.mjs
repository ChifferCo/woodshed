// liveText: the message claude is writing, from the API's stream (claudeRelay.mjs) to Chat's read of the conversation
// (sessionTranscript.mjs), until the transcript holds it. The two are matched by Anthropic's own message id, which
// claude keeps on every line of the message it files.

import fs from 'node:fs';
import path from 'node:path';

// A compaction's answer is a summary for claude itself, in these tags: never shown, from its first character.
const SUMMARY_TAGS = ['<summary>', '<analysis>'];
const isSummary = (text) => SUMMARY_TAGS.some((tag) => text.startsWith(tag) || tag.startsWith(text));

/**
 * Reads one answer's server-sent events.
 * @param {{session: string|null, onMessage: (message: {id: string, session: string|null, at: number, blocks: string[], done: boolean}) => void}} opts
 *   blocks: the message's text blocks so far, in order; its thinking and tool calls are left out
 * @returns {(chunk: Buffer) => void}
 */
export function createStreamReader({ session, onMessage }) {
  // Bytes, not text: a chunk may end inside a character.
  let rest = Buffer.alloc(0);
  let message = null;
  const texts = new Map();
  const said = (done = false) => {
    message.blocks = [...texts.values()].filter((t) => t.trim());
    message.done = done;
    if (message.blocks.length && !isSummary(message.blocks[0].trimStart())) onMessage({ ...message });
  };
  const event = (e) => {
    if (e.type === 'message_start') message = { id: e.message.id, session, at: Date.now(), blocks: [], done: false };
    if (!message) return;
    if (e.type === 'content_block_start' && e.content_block?.type === 'text') texts.set(e.index, e.content_block.text ?? '');
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
      texts.set(e.index, (texts.get(e.index) ?? '') + e.delta.text);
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

/** Keeps the newest message in `file`, whole each time, at most every `everyMs`. */
export function createLiveWriter(file, { everyMs = 200 } = {}) {
  let latest = null;
  let timer = null;
  const write = () => {
    timer = null;
    const tmp = `${file}.${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      console.warn('claudeRelay: live text not kept', { message: err.message });
    }
  };
  return (message) => {
    latest = message;
    timer ??= setTimeout(write, everyMs);
  };
}

/** @returns {{message: object, mtimeMs: number}|null}  what the file holds now */
export function readLive(file) {
  try {
    const { mtimeMs } = fs.statSync(file);
    return { message: JSON.parse(fs.readFileSync(file, 'utf8')), mtimeMs };
  } catch {
    return null;
  }
}

/**
 * The entries a transcript lacks of the message being written: none once it holds a line of that message, none of
 * another conversation's, and none of one the transcript has moved on from (a turn cut short with Esc).
 * @param {{message: object}|null} live  readLive()'s answer
 * @param {{file: string, buf: Buffer, entries: {at: string|null}[]}} transcript
 */
export function unfiledEntries(live, { file, buf, entries }) {
  const m = live?.message;
  if (!m?.id || !Array.isArray(m.blocks) || m.session !== path.basename(file, '.jsonl')) return [];
  if (buf.includes(m.id)) return [];
  if (entries.some((e) => Date.parse(e.at ?? '') > m.at)) return [];
  return m.blocks.map((text) => ({ role: 'assistant', text: text.trim(), at: new Date(m.at).toISOString(), unfiled: true }));
}
