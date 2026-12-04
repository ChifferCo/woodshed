#!/usr/bin/env node
// Where a QA video's first drawn frame is (session/qa.sh, finalizeVideo). Playwright starts recording when the browser's
// page opens, blank, and the page stays blank until the app first paints: on a dev server that compiles on its first
// request that is often ten seconds, which a person watching the recording sits through before anything shows. qa.sh
// starts the video it sends from here instead.
//
// Playwright's ffmpeg is the only one in the image, and it is built with almost nothing: no scene or freeze filter, no
// raw output, PNG the only image it writes. So the frames are written as small PNGs and compared here, against the
// first: a blank page's frames differ by a level or two from VP8's own noise, so a frame counts as drawn only past
// CHANGED.
//
//   node qaVideoStart.mjs <ffmpeg> <video>   prints the second to start from, or nothing to keep the whole video
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

// Frames a second looked at, so the start is found to within a quarter of a second.
export const FPS = 4;
// Only the start is blank: a page that draws nothing for this long keeps its whole video.
const LOOK_SECONDS = 60;
// A blank lead shorter than this is not worth re-encoding the video for.
export const MIN_LEAD_SECONDS = 1;
// How much before the first drawn frame the video starts, so its first paint is seen happening.
export const BEFORE_SECONDS = 0.25;
// How far, out of 255, one sample must move for a frame to count as drawn: VP8 moves a blank page's by 1 or 2.
const CHANGED = 16;

/**
 * A PNG's samples, for the 8-bit, non-interlaced grey, RGB and RGBA PNGs ffmpeg writes.
 * @param {Buffer} png
 * @returns {Uint8Array|null}  the samples, row after row, or null for a PNG of another kind
 */
export function pngSamples(png) {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return null;
  let width = 0, height = 0, channels = 0;
  const data = [];
  for (let at = 8; at + 8 <= png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 0: 1, 2: 3, 6: 4 }[body[9]] ?? 0;
      if (body[8] !== 8 || body[12] !== 0) channels = 0;
    } else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!width || !height || !channels) return null;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(data));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[y * stride + x - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[(y - 1) * stride + x - channels] : 0;
      let add;
      if (filter === 0) add = 0;
      else if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else return null;
      out[y * stride + x] = (row[x] + add) & 0xff;
    }
  }
  return out;
}

/**
 * The index of the first frame that is drawn, against the first, or -1 when none is. The first must be blank, one colour
 * within VP8's noise, as the browser's new page is: a video that opens on a page already drawn has no blank lead, and
 * its next change is no first paint.
 * @param {(Uint8Array|null)[]} frames  each frame's samples, in order
 */
export function firstDrawn(frames) {
  const [first] = frames;
  if (!first || first.some((v) => Math.abs(v - first[0]) > CHANGED)) return -1;
  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame || frame.length !== first.length) return -1;
    for (let s = 0; s < frame.length; s++) if (Math.abs(frame[s] - first[s]) > CHANGED) return i;
  }
  return -1;
}

/**
 * The second the video should start from, or null to keep it whole: no blank lead worth cutting, or frames not read.
 * @param {(Uint8Array|null)[]} frames  sampled at FPS
 * @returns {number|null}
 */
export function startFrom(frames) {
  const drawn = firstDrawn(frames);
  if (drawn < 0 || drawn / FPS < MIN_LEAD_SECONDS) return null;
  return drawn / FPS - BEFORE_SECONDS;
}

function main([ffmpeg, video]) {
  if (!ffmpeg || !video) {
    console.error('usage: qaVideoStart.mjs <ffmpeg> <video>');
    return 2;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-video-start-'));
  try {
    execFileSync(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-t', String(LOOK_SECONDS), '-i', video,
      '-r', String(FPS), '-vf', 'scale=64:36', '-f', 'image2', path.join(dir, '%05d.png')], { stdio: ['ignore', 'ignore', 'pipe'] });
    const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()
      .map((f) => pngSamples(fs.readFileSync(path.join(dir, f))));
    const start = startFrom(frames);
    if (start !== null) process.stdout.write(`${start.toFixed(2)}\n`);
    return 0;
  } catch (err) {
    console.error(`qaVideoStart: frames not read: ${String(err?.stderr || err?.message || err).trim().split('\n')[0]}`);
    return 0;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
