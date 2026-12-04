import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

import { createAgyRelay, HOSTS } from './agyRelay.mjs';
import { HOSTS as CONSOLE_HOSTS } from '../console/antigravityLoginProxy.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

function certs(dir) {
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=test CA', '-keyout', 'ca-key.pem', '-out', 'ca.pem');
  run('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=relay', '-keyout', 'key.pem', '-out', 'r.csr');
  fs.writeFileSync(path.join(dir, 'ext.cnf'), `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(',')}\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  run('x509', '-req', '-in', 'r.csr', '-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-CAcreateserial', '-days', '1', '-extfile', 'ext.cnf', '-out', 'cert.pem');
  return { ca: fs.readFileSync(path.join(dir, 'ca.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')), key: fs.readFileSync(path.join(dir, 'key.pem')) };
}

test('the relay serves the hosts the console serves', () => {
  assert.deepEqual([...HOSTS].sort(), [...CONSOLE_HOSTS].sort());
});

test('a call to a Google host goes to the console with the session\'s token, and any other host is tunnelled', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-relay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ca, cert, key } = certs(dir);
  const seen = [];
  const consoleServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, host: req.headers.host, body }); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: hi\n\n'); });
  });
  const consolePort = await listen(consoleServer);
  const relay = createAgyRelay({ cert, key, consoleUrl: `http://127.0.0.1:${consolePort}`, token: 'session-tok' });
  const relayPort = await listen(relay);
  const echo = net.createServer((s) => s.on('data', (d) => s.write(`echo:${d}`)));
  const echoPort = await listen(echo);
  t.after(() => { relay.close(); consoleServer.close(); echo.close(); });

  const connect = (target) => new Promise((resolve, reject) => {
    const sock = net.connect(relayPort, '127.0.0.1', () => sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    sock.once('data', (d) => (String(d).startsWith('HTTP/1.1 200') ? resolve(sock) : reject(new Error(String(d)))));
    sock.once('error', reject);
  });

  const raw = await connect('daily-cloudcode-pa.googleapis.com:443');
  const secure = tls.connect({ socket: raw, servername: 'daily-cloudcode-pa.googleapis.com', ca });
  const answer = await new Promise((resolve, reject) => {
    let got = '';
    secure.on('data', (d) => { got += d; if (got.includes('data: hi')) resolve(got); });
    secure.on('error', reject);
    secure.write('POST /v1internal:streamGenerateContent?alt=sse HTTP/1.1\r\nHost: daily-cloudcode-pa.googleapis.com\r\nAuthorization: Bearer woodshed-stand-in\r\nContent-Type: application/json\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{"a":1}');
  });
  assert.match(answer, /^HTTP\/1.1 200/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/antigravity/daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse');
  assert.equal(seen[0].auth, 'Bearer session-tok', 'the stand-in is replaced by the session\'s own token');
  assert.equal(seen[0].body, '{"a":1}');

  const tunnel = await connect(`127.0.0.1:${echoPort}`);
  const echoed = await new Promise((resolve) => { tunnel.once('data', resolve); tunnel.write('ping'); });
  assert.equal(String(echoed), 'echo:ping');
  tunnel.destroy();
});
