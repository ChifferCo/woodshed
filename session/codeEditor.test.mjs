import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { createCodeEditor, editorArgs } from './codeEditor.mjs';

function listening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

// The port named to the editor stands for the one the stand-in below got: a port picked here and let go could be another
// test's by the time the editor binds it, so the stand-in listens on one the system picks and writes it to `port` in its
// folder. `listening` asks that port when the named one is PORT.
const PORT = 7688;

function listeningIn(dir) {
  return async (port) => {
    if (port !== PORT) return listening(port);
    const got = Number(await fs.readFile(path.join(dir, 'port'), 'utf8').catch(() => ''));
    return got > 0 && listening(got);
  };
}

// A stand-in openvscode-server: answers on a port of the system's (the --port it is given is PORT), writes a line for
// each start, and its pid, since exec keeps the shell's.
async function fakeEditor(dir, { exits = false } = {}) {
  const bin = path.join(dir, 'openvscode-server');
  const portFile = path.join(dir, 'port');
  const body = exits ? 'exit 3' : `echo started >> '${path.join(dir, 'starts')}'
echo $$ > '${path.join(dir, 'pid')}'
exec node -e "const s = require('http').createServer((q, r) => r.end('editor')).listen(0, '127.0.0.1', () => require('fs').writeFileSync(process.argv[1], String(s.address().port)))" '${portFile}'`;
  await fs.writeFile(bin, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return bin;
}

test('editorArgs serves the editor under /__woodshed/code on loopback, on the checkout, with no token of its own', () => {
  const args = editorArgs({ port: 7688, repoDir: '/work/repo' });
  assert.deepEqual(args.slice(0, 6), ['--host', '127.0.0.1', '--port', '7688', '--server-base-path', '/__woodshed/code']);
  assert.ok(args.includes('--without-connection-token'));
  assert.equal(args[args.indexOf('--default-folder') + 1], '/work/repo');
});

test('ensure starts the editor once, for requests that arrive together, and waits until it answers', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-editor-'));
  const editor = createCodeEditor({ bin: await fakeEditor(dir), port: PORT, repoDir: dir, listening: listeningIn(dir), logFile: path.join(dir, 'log') });
  t.after(async () => {
    const pid = Number(await fs.readFile(path.join(dir, 'pid'), 'utf8').catch(() => ''));
    if (pid) process.kill(pid);
  });

  assert.deepEqual(await Promise.all([editor.ensure(), editor.ensure(), editor.ensure()]), [true, true, true]);
  const port = Number(await fs.readFile(path.join(dir, 'port'), 'utf8'));
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'editor');
  assert.equal(await editor.ensure(), true);
  editor.forget();
  assert.equal(await editor.ensure(), true, 'found answering again, not started twice');
  assert.equal((await fs.readFile(path.join(dir, 'starts'), 'utf8')).trim().split('\n').length, 1);
});

test('ensure is false when the image has no editor, or it exits before answering', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-editor-'));
  const none = createCodeEditor({ bin: path.join(dir, 'missing'), port: PORT, repoDir: dir, listening: listeningIn(dir) });
  assert.equal(await none.ensure(), false);
  const exits = createCodeEditor({ bin: await fakeEditor(dir, { exits: true }), port: PORT, repoDir: dir, listening: listeningIn(dir), logFile: path.join(dir, 'log'), timeoutMs: 5000 });
  const started = Date.now();
  assert.equal(await exits.ensure(), false);
  assert.ok(Date.now() - started < 4000, 'gives up when the process exits, not at the timeout');
});

test('ensure uses an editor already answering on the port, without starting another', async (t) => {
  const server = http.createServer((req, res) => res.end('already'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const editor = createCodeEditor({ bin: '/nonexistent', port: server.address().port, repoDir: '/', listening });
  assert.equal(await editor.ensure(), true);
});
