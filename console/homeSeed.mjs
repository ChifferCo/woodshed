// The Claude home a shared session made from a private one starts from (fleet.mjs, makeShared): the conversation alone.
//
// A private session's saved home is its owner's whole ~/.claude: their Claude login and MCP sign-ins
// (.credentials.json), ~/.claude.json, memory, settings, plugins and every other conversation. None of that may reach a
// session every member opens. So the home is never copied: it is read here, entry by entry, and a new archive is written
// that holds one file only, the conversation's transcript, `.claude/projects/<checkout's folder>/<id>.jsonl`, as a
// regular file (a link of that name is left out: it could point anywhere in the owner's home) that reads as that
// conversation's (isTranscriptOf: a hard link stored under that name holds another file's bytes). claude reopens it
// with `--resume <id>` (session/entrypoint.sh, resumable).
//
// No tar program reads the owner's archive: what it would write for a link, a device or a `..` is never in question,
// since nothing is written to disk and only the bytes of a matching regular file are kept.
import { pipeline, Readable } from 'node:stream';
import { createGunzip, gzipSync } from 'node:zlib';

import { MAX_HOME_BYTES } from './homes.mjs';

const BLOCK = 512;
// The ids claude gives its conversations (UUIDs): nothing a path or a pattern reads otherwise.
const CONVERSATION_ID = /^[A-Za-z0-9-]{1,100}$/;
// A checkout's folder as claude names it: one path segment, never `.` or `..`.
const SEGMENT = /^(?!\.\.?$)[^/\0]{1,255}$/;
const REGULAR = new Set(['0', '\0', '7']);

function field(header, start, length) {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8');
}

// Octal, or GNU's base-256 for a size past 8 GB.
function number(header, start, length) {
  if (header[start] & 0x80) {
    let value = 0;
    for (let i = start + 1; i < start + length; i++) value = value * 256 + header[i];
    return value;
  }
  const text = field(header, start, length).trim();
  return text ? parseInt(text, 8) : 0;
}

function checksumOk(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum === number(header, 148, 8);
}

// A pax header's records: `<length> <key>=<value>\n`.
function paxRecords(body) {
  const out = {};
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space === -1) break;
    const length = parseInt(body.subarray(at, space).toString('ascii'), 10);
    if (!(length > 0)) break;
    const record = body.subarray(space + 1, at + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * The entries of a tar stream, one at a time: `keep(name, type)` says which bodies to hold, which are handed back
 * whole; every other body is passed over without being kept.
 * @param {AsyncIterable<Buffer>} source  the uncompressed tar
 * @param {(entry: {name: string, type: string, size: number}) => boolean} keep
 * @param {{maxBytes?: number}} [opts]  the most a kept body may hold
 * @returns {AsyncGenerator<{name: string, type: string, size: number, mtime: number, body: Buffer|null}>}
 */
export async function* tarEntries(source, keep, { maxBytes = MAX_HOME_BYTES } = {}) {
  // What has been read and not yet taken, as the chunks it came in: joined only for what is taken, so a large body is
  // copied once, not once for each chunk after it.
  const chunks = [];
  let length = 0;
  let ended = false;
  const iterator = source[Symbol.asyncIterator]();
  // Enough bytes for the next step, or fewer at the end of the stream.
  async function fill(count) {
    while (length < count && !ended) {
      const next = await iterator.next();
      if (next.done) ended = true;
      else if (next.value.length) {
        chunks.push(Buffer.from(next.value));
        length += next.value.length;
      }
    }
    return length >= count;
  }
  // The first `count` bytes, kept (a copy) or dropped.
  function take(count, kept = true) {
    const parts = [];
    let left = count;
    while (left > 0) {
      const head = chunks[0];
      if (head.length <= left) {
        if (kept) parts.push(head);
        chunks.shift();
        left -= head.length;
      } else {
        if (kept) parts.push(head.subarray(0, left));
        chunks[0] = head.subarray(left);
        left = 0;
      }
    }
    length -= count;
    return kept ? Buffer.concat(parts, count) : null;
  }
  async function skip(count) {
    let left = count;
    while (left > 0) {
      if (!length && !(await fill(1))) throw new Error('the archive ends in the middle of a file');
      const n = Math.min(left, length);
      take(n, false);
      left -= n;
    }
  }
  async function body(size) {
    if (!(await fill(size))) throw new Error('the archive ends in the middle of a file');
    const out = take(size);
    await skip((BLOCK - (size % BLOCK)) % BLOCK);
    return out;
  }
  let longName = null;
  let pax = {};
  for (;;) {
    if (!(await fill(BLOCK))) {
      if (length) throw new Error('the archive ends in the middle of a header');
      return;
    }
    const header = take(BLOCK);
    if (header.every((b) => b === 0)) return;
    if (!checksumOk(header)) throw new Error('not a tar archive: a header\'s checksum is wrong');
    const type = String.fromCharCode(header[156]);
    let size = number(header, 124, 12);
    // A name and size a GNU or pax header gave the entry after it.
    if (type === 'L' || type === 'x' || type === 'g' || type === 'K') {
      if (size > 1024 * 1024) throw new Error('not a tar archive: a header entry is too large');
      const meta = await body(size);
      if (type === 'L') longName = field(meta, 0, meta.length);
      else if (type === 'x') pax = paxRecords(meta);
      continue;
    }
    const magic = field(header, 257, 6);
    const prefix = magic.startsWith('ustar') ? field(header, 345, 155) : '';
    const shortName = field(header, 0, 100);
    const name = (pax.path ?? longName ?? (prefix ? `${prefix}/${shortName}` : shortName)).replace(/^(\.\/)+/, '');
    if (pax.size !== undefined) size = Number(pax.size);
    const mtime = pax.mtime !== undefined ? Math.floor(Number(pax.mtime)) : number(header, 136, 12);
    longName = null;
    pax = {};
    const entry = { name, type, size, mtime };
    if (keep(entry)) {
      if (size > maxBytes) throw new Error(`${name} is over ${Math.round(maxBytes / 1024 / 1024)} MB`);
      yield { ...entry, body: await body(size) };
    } else {
      await skip(size + ((BLOCK - (size % BLOCK)) % BLOCK));
      yield { ...entry, body: null };
    }
  }
}

function writeOctal(header, start, length, value) {
  header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, start, length, 'ascii');
}

function headerBlock({ name, size, mtime, type = '0', mode = 0o600 }) {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 100, 'utf8');
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, Math.max(0, Math.floor(mtime)));
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function padded(buffer) {
  const pad = (BLOCK - (buffer.length % BLOCK)) % BLOCK;
  return pad ? Buffer.concat([buffer, Buffer.alloc(pad)]) : buffer;
}

/**
 * A tar of regular files, each readable by its owner alone, with a pax header for a name longer than ustar holds.
 * @param {{name: string, body: Buffer, mtime: number}[]} files
 * @returns {Buffer}
 */
export function tarOf(files) {
  const parts = [];
  for (const file of files) {
    let name = file.name;
    if (Buffer.byteLength(name) > 100) {
      const record = (text) => {
        // The length counts the record whole, its own digits too.
        const rest = Buffer.byteLength(` ${text}\n`);
        let digits = 1;
        while (String(rest + digits).length !== digits) digits++;
        return `${rest + digits} ${text}\n`;
      };
      const meta = Buffer.from(record(`path=${name}`), 'utf8');
      parts.push(headerBlock({ name: 'PaxHeader', size: meta.length, mtime: file.mtime, type: 'x', mode: 0o644 }), padded(meta));
      name = name.slice(-99).replace(/^[^/]*\//, '') || 'file';
    }
    parts.push(headerBlock({ name, size: file.body.length, mtime: file.mtime }), padded(file.body));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

/**
 * Whether a file reads as claude's transcript of conversation `id`: lines of JSON objects, the conversation's id on
 * those that carry one (claude writes `sessionId` on each message), and on one at least.
 * @returns {boolean}
 */
export function isTranscriptOf(body, id) {
  let named = false;
  for (const line of body.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return false;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (entry.sessionId === undefined) continue;
    if (entry.sessionId !== id) return false;
    named = true;
  }
  return named;
}

/** @returns {RegExp}  the transcript of conversation `id`, in any checkout's folder */
function transcriptPattern(id) {
  return new RegExp(`^\\.claude/projects/([^/]+)/${id}\\.jsonl$`);
}

/**
 * The home a shared session starts from: the conversation's transcript from a private session's saved home, and nothing
 * else of it.
 * @param {import('node:stream').Readable|AsyncIterable<Buffer>} home  the private session's saved home, gzipped tar
 * @param {string} conversationId  claude's id for the conversation (the session's `claudeSession`)
 * @returns {Promise<{archive: Buffer, files: {name: string, bytes: number}[], skipped: number}>}  the gzipped archive;
 *   `files` what it holds, empty when the home has no such transcript; `skipped` how many entries were left out
 */
export async function transcriptOnlyHome(home, conversationId, { maxBytes = MAX_HOME_BYTES } = {}) {
  if (!CONVERSATION_ID.test(String(conversationId ?? ''))) throw new Error('not a conversation id');
  const pattern = transcriptPattern(conversationId);
  const wanted = ({ name, type }) => {
    const match = pattern.exec(name);
    return Boolean(match && SEGMENT.test(match[1]) && REGULAR.has(type));
  };
  // A read of the home that fails ends the gunzip with its error, which the loop below throws: never left unhandled.
  const input = Readable.from(home);
  const source = createGunzip();
  pipeline(input, source, () => {});
  const files = [];
  let skipped = 0;
  let total = 0;
  try {
    for await (const entry of tarEntries(source, wanted, { maxBytes })) {
      if (!entry.body) {
        skipped++;
        continue;
      }
      total += entry.body.length;
      if (total > maxBytes) throw new Error(`the conversation is over ${Math.round(maxBytes / 1024 / 1024)} MB`);
      // A name twice in one archive (appended to it): the last one is the one tar would leave.
      const at = files.findIndex((f) => f.name === entry.name);
      if (at !== -1) files.splice(at, 1);
      files.push({ name: entry.name, body: entry.body, mtime: entry.mtime });
    }
  } finally {
    source.destroy();
    input.destroy();
  }
  // A name says nothing of what is in the file: a hard link under the transcript's name holds whatever it links to (tar
  // stores the first name it meets as the file), and nothing stops a second copy in another folder. So one file alone,
  // and only one that reads as that conversation's transcript.
  if (files.length > 1) throw new Error('the home holds that conversation more than once');
  for (const f of files) {
    if (!isTranscriptOf(f.body, conversationId)) throw new Error(`${f.name} is not that conversation's transcript`);
  }
  return {
    archive: gzipSync(tarOf(files)),
    files: files.map((f) => ({ name: f.name, bytes: f.body.length })),
    skipped,
  };
}
