import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { tarEntries, tarOf, transcriptOnlyHome } from './homeSeed.mjs';

const ID = '0b7c9a52-3f1e-4d2a-9c11-5e6f7a8b9c0d';
const CHECKOUT = '-work-acme';

// A private session's home as statusd saves it (session/statusd.mjs, homeArchiveArgs): ~/.claude and ~/.claude.json,
// with what must never reach a shared session beside the one transcript that may.
function ownersHome({ format = null, checkout = CHECKOUT, extra = () => {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-seed-'));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  write('.claude/.credentials.json', '{"claudeAiOauth":{"accessToken":"sk-ant-oat-SECRET"},"mcpOAuth":{"slack":{"accessToken":"xoxe-SECRET"}}}');
  write('.claude.json', '{"oauthAccount":{"emailAddress":"owner@example.com"},"mcpServers":{"x":{}}}');
  write('.claude/settings.json', '{"model":"opus"}');
  write('.claude/CLAUDE.md', 'MEMORY: the owner\'s own notes');
  write(`.claude/projects/${checkout}/memory/MEMORY.md`, 'MEMORY: project memory');
  write(`.claude/projects/${checkout}/${ID}.jsonl`, '{"type":"user","message":"fix the bug"}\n{"type":"assistant","message":"done"}\n');
  write(`.claude/projects/${checkout}/11111111-2222-3333-4444-555555555555.jsonl`, '{"type":"user","message":"another conversation"}\n');
  write(`.claude/projects/${checkout}/${ID}/subagents/agent-1.jsonl`, '{"type":"user","message":"a subagent"}\n');
  write(`.claude/projects/other-checkout/${ID}.jsonl.bak`, 'not the transcript\n');
  write('.claude/plugins/installed_plugins.json', '{}');
  extra(home, write);
  const archive = path.join(home, '..', `${path.basename(home)}.tgz`);
  execFileSync('tar', ['czf', archive, ...(format ? [`--format=${format}`] : []), '-C', home, '.claude', '.claude.json']);
  return { home, archive };
}

function listed(gz) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'home-seed-out-')), 'seed.tgz');
  fs.writeFileSync(file, gz);
  return { file, names: execFileSync('tar', ['tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean) };
}

test('the shared home holds the transcript and nothing else of the owner\'s home', async () => {
  const { archive } = ownersHome();
  const seed = await transcriptOnlyHome(fs.createReadStream(archive), ID);
  assert.deepEqual(seed.files.map((f) => f.name), [`.claude/projects/${CHECKOUT}/${ID}.jsonl`]);
  assert.ok(seed.skipped > 5);
  const { file, names } = listed(seed.archive);
  assert.deepEqual(names, [`.claude/projects/${CHECKOUT}/${ID}.jsonl`]);
  // Unpacked by tar, as a session's restore does (entrypoint.sh, restoreHome): the transcript, byte for byte.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'home-seed-unpacked-'));
  execFileSync('tar', ['xzf', file, '-C', out]);
  assert.equal(fs.readFileSync(path.join(out, '.claude/projects', CHECKOUT, `${ID}.jsonl`), 'utf8'),
    '{"type":"user","message":"fix the bug"}\n{"type":"assistant","message":"done"}\n');
  // No credentials, ~/.claude.json, memory, settings, plugins, other conversations or subagents.
  assert.ok(!fs.existsSync(path.join(out, '.claude/.credentials.json')));
  assert.ok(!fs.existsSync(path.join(out, '.claude.json')));
  assert.ok(!fs.existsSync(path.join(out, '.claude/CLAUDE.md')));
  assert.ok(!fs.existsSync(path.join(out, '.claude/settings.json')));
  assert.ok(!fs.existsSync(path.join(out, '.claude/projects', CHECKOUT, 'memory')));
  assert.ok(!fs.existsSync(path.join(out, '.claude/projects', CHECKOUT, ID)));
  const raw = execFileSync('tar', ['xzOf', file], { encoding: 'utf8' });
  for (const secret of ['SECRET', 'owner@example.com', 'MEMORY', 'another conversation', 'a subagent', 'opus']) {
    assert.ok(!raw.includes(secret), `the shared home holds ${secret}`);
  }
});

test('a link named as the transcript is left out: it could point at the owner\'s credentials', async () => {
  const { archive } = ownersHome({
    checkout: 'linked',
    extra: (home, write) => {
      fs.rmSync(path.join(home, `.claude/projects/linked/${ID}.jsonl`));
      fs.symlinkSync('../../.credentials.json', path.join(home, `.claude/projects/linked/${ID}.jsonl`));
      // A hard link to the credentials under the transcript's name, in a second folder.
      fs.mkdirSync(path.join(home, '.claude/projects/hard'), { recursive: true });
      fs.linkSync(path.join(home, '.claude/.credentials.json'), path.join(home, `.claude/projects/hard/${ID}.jsonl`));
      write('.claude/zz', '');
    },
  });
  const seed = await transcriptOnlyHome(fs.createReadStream(archive), ID);
  // tar stores the second name of a hard link as a link to the first ('1'), which is not a file of its own.
  for (const f of seed.files) assert.ok(!/SECRET/.test(f.name));
  const names = seed.files.map((f) => f.name);
  assert.ok(!names.includes(`.claude/projects/linked/${ID}.jsonl`));
  const raw = seed.files.length ? execFileSync('tar', ['xzOf', listed(seed.archive).file], { encoding: 'utf8' }) : '';
  assert.ok(!raw.includes('SECRET'));
});

test('a checkout folder too long for ustar is read from GNU and pax headers alike, and written so tar reads it', async () => {
  const long = `-work-${'very-long-folder-name-'.repeat(6)}repo`;
  for (const format of ['gnu', 'pax']) {
    const { archive } = ownersHome({ format, checkout: long });
    const seed = await transcriptOnlyHome(fs.createReadStream(archive), ID);
    const name = `.claude/projects/${long}/${ID}.jsonl`;
    assert.deepEqual(seed.files.map((f) => f.name), [name], format);
    assert.deepEqual(listed(seed.archive).names, [name], format);
  }
});

test('a home with no such conversation gives an empty archive, and an id that is no id is refused', async () => {
  const { archive } = ownersHome();
  const seed = await transcriptOnlyHome(fs.createReadStream(archive), '99999999-0000-0000-0000-000000000000');
  assert.deepEqual(seed.files, []);
  assert.deepEqual(listed(seed.archive).names, []);
  await assert.rejects(transcriptOnlyHome(fs.createReadStream(archive), '../.credentials'), /not a conversation id/);
  await assert.rejects(transcriptOnlyHome(fs.createReadStream(archive), '.*'), /not a conversation id/);
});

test('what is not a gzipped tar is refused, not read as an empty home', async () => {
  const { gzipSync } = await import('node:zlib');
  await assert.rejects(transcriptOnlyHome([gzipSync(Buffer.alloc(512, 7))], ID), /checksum/);
  await assert.rejects(transcriptOnlyHome([Buffer.from('plain text')], ID));
  // Cut short in the middle of the transcript.
  const whole = tarOf([{ name: `.claude/projects/x/${ID}.jsonl`, body: Buffer.alloc(2000, 65), mtime: 0 }]);
  await assert.rejects(transcriptOnlyHome([gzipSync(whole.subarray(0, 1200))], ID), /ends in the middle/);
});

test('a transcript over the limit is refused', async () => {
  const { gzipSync } = await import('node:zlib');
  const tar = tarOf([{ name: `.claude/projects/x/${ID}.jsonl`, body: Buffer.alloc(4096, 65), mtime: 0 }]);
  await assert.rejects(transcriptOnlyHome([gzipSync(tar)], ID, { maxBytes: 1000 }), /over/);
});

test('tarEntries hands back only the bodies asked for', async () => {
  const tar = tarOf([
    { name: 'a.txt', body: Buffer.from('aaa'), mtime: 1 },
    { name: 'b.txt', body: Buffer.from('b'.repeat(700)), mtime: 2 },
  ]);
  const seen = [];
  for await (const e of tarEntries(Readable.from([tar.subarray(0, 100), tar.subarray(100, 900), tar.subarray(900)]), ({ name }) => name === 'b.txt')) {
    seen.push([e.name, e.body?.toString()]);
  }
  assert.deepEqual(seen, [['a.txt', undefined], ['b.txt', 'b'.repeat(700)]]);
});
