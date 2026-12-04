import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { isolatedEnv } from '../test/isolatedEnv.mjs';
import { BEFORE_SECONDS, FPS, MIN_LEAD_SECONDS, firstDrawn, pngSamples, startFrom } from './qaVideoStart.mjs';

const SCRIPT = path.join(import.meta.dirname, 'qaVideoStart.mjs');

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

// A PNG of `rows` (arrays of samples), each row written with the filter `filters` names for it, as ffmpeg may.
function png(width, channels, rows, filters = rows.map(() => 0)) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 8;
  ihdr[9] = { 1: 0, 3: 2, 4: 6 }[channels];
  const raw = [];
  rows.forEach((row, y) => {
    const prev = rows[y - 1] ?? row.map(() => 0);
    const f = filters[y];
    raw.push(f, ...row.map((v, x) => {
      const left = x >= channels ? row[x - channels] : 0;
      const up = prev[x];
      const upLeft = x >= channels ? prev[x - channels] : 0;
      const p = left + up - upLeft;
      const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft) ? left
        : Math.abs(p - up) <= Math.abs(p - upLeft) ? up : upLeft;
      const by = [0, left, up, (left + up) >> 1, paeth][f];
      return (v - by + 256) & 0xff;
    }));
  });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}

test('a PNG is read back sample for sample, whatever filter each row was written with', () => {
  const rows = [[10, 200, 30, 40, 50, 60], [70, 80, 90, 250, 5, 120], [1, 2, 3, 4, 5, 6], [255, 0, 128, 64, 32, 16], [9, 99, 199, 0, 1, 2]];
  assert.deepEqual([...pngSamples(png(2, 3, rows, [0, 1, 2, 3, 4]))], rows.flat());
  assert.deepEqual([...pngSamples(png(3, 1, [[1, 2, 3], [4, 5, 6]], [4, 4]))], [1, 2, 3, 4, 5, 6], 'grey');
  assert.deepEqual([...pngSamples(png(1, 4, [[1, 2, 3, 4], [5, 6, 7, 8]], [1, 3]))], [1, 2, 3, 4, 5, 6, 7, 8], 'RGBA');
});

test('anything that is not a PNG ffmpeg writes reads as none', () => {
  assert.equal(pngSamples(Buffer.from('\x89PNG\r\n\x1a\nstill', 'latin1')), null);
  assert.equal(pngSamples(Buffer.from('not a png')), null);
  const sixteenBit = png(1, 3, [[1, 2, 3]]);
  sixteenBit[8 + 8 + 8] = 16;
  assert.equal(pngSamples(sixteenBit), null);
});

const blank = (v = 253) => new Uint8Array(12).fill(v);
const drawn = () => Uint8Array.from([253, 253, 253, 40, 40, 40, 253, 253, 253, 253, 253, 253]);

test('a blank page\'s noise is not drawing; the first frame that moves past it is', () => {
  assert.equal(firstDrawn([blank(), blank(254), blank(252), blank(), drawn(), blank()]), 4);
  assert.equal(firstDrawn([blank(), blank(254), blank()]), -1, 'never drawn');
  assert.equal(firstDrawn([]), -1);
  assert.equal(firstDrawn([null, drawn()]), -1, 'a first frame not read');
  assert.equal(firstDrawn([blank(), null, drawn()]), -1, 'a frame not read stops the look');
});

test('a video that opens on a page already drawn has no blank lead, whatever changes after', () => {
  assert.equal(firstDrawn([drawn(), drawn(), drawn(), drawn(), drawn(), blank()]), -1);
  assert.equal(startFrom([...Array(8).fill(0).map(() => drawn()), blank()]), null);
  assert.equal(firstDrawn([Uint8Array.from([253, 254, 252, 253]), Uint8Array.from([40, 253, 253, 253])]), 1, 'noise is still blank');
});

test('the video starts just before the first drawn frame, and only past a second of blank', () => {
  const lead = (frames) => [...Array(frames).fill(0).map(() => blank()), drawn()];
  assert.equal(startFrom(lead(26)), 26 / FPS - BEFORE_SECONDS);
  assert.equal(startFrom(lead(MIN_LEAD_SECONDS * FPS - 1)), null, 'under a second is kept whole');
  assert.equal(startFrom(lead(MIN_LEAD_SECONDS * FPS)), MIN_LEAD_SECONDS - BEFORE_SECONDS);
  assert.equal(startFrom([blank(), blank()]), null);
});

test('frames that cannot be read leave the video whole, and say why', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-video-start-test-'));
  const ffmpeg = path.join(dir, 'ffmpeg');
  fs.writeFileSync(ffmpeg, '#!/bin/bash\necho "no such video" >&2\nexit 1\n', { mode: 0o755 });
  const run = spawnSync('node', [SCRIPT, ffmpeg, path.join(dir, 'page.webm')], { encoding: 'utf8', env: isolatedEnv() });
  assert.deepEqual([run.status, run.stdout], [0, ''], 'no start, and qa.sh copies the video whole');
  assert.match(run.stderr, /qaVideoStart: frames not read: no such video/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Playwright's own ffmpeg, where its browsers are installed (the session image ships it).
const PLAYWRIGHT_FFMPEG = (() => {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const dir = fs.readdirSync(root).filter((d) => d.startsWith('ffmpeg-')).sort().at(-1);
    const bin = dir && path.join(root, dir, 'ffmpeg-linux');
    return bin && fs.existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
})();

// A page's recording by Playwright itself, cut short and made small: the browser's blank page for 2.5 s, then the app's
// first paint. Playwright's ffmpeg reads nothing but MJPEG and VP8, so a test cannot make one.
const RECORDING = path.join(import.meta.dirname, '../shared/__fixtures__/qa-blank-lead.webm');

test('on a recording Playwright made, the start is found to within a quarter second of the first paint', { skip: !PLAYWRIGHT_FFMPEG && 'no Playwright ffmpeg here' }, () => {
  const out = execFileSync('node', [SCRIPT, PLAYWRIGHT_FFMPEG, RECORDING], { encoding: 'utf8', env: isolatedEnv() }).trim();
  assert.ok(Math.abs(Number(out) - (2.5 - BEFORE_SECONDS)) <= 1 / FPS, `starts at ${out}`);
});
