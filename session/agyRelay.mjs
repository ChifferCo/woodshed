// The proxy a review's Antigravity CLI reaches Google through, on 127.0.0.1, when it reviews on its author's own Google
// login (session/review.sh, REVIEW_ANTIGRAVITY_AUTH=own). agy signed in with Google calls a few Google hosts over https and
// honours HTTPS_PROXY (measured with agy 1.5.18). Those calls need the author's access token, which the console holds and
// adds (console/antigravityLoginProxy.mjs): here, a CONNECT to one of the hosts it serves is answered with a certificate
// review.sh made for this run (agy trusts only that CA, by SSL_CERT_FILE), and each call inside goes on to the console as
// it came, at /antigravity/<host><path>, with the session's own token as its bearer. Any other host is tunnelled as it
// is, so agy's other traffic (telemetry, a picture) goes where it would without a proxy. Nothing here holds more than the
// session's token, which the calls already carry: the login itself never reaches the session.
//
//   node agyRelay.mjs <cert.pem> <key.pem> <console url>   prints the port it listens on, then serves until killed
//   SESSION_TOKEN in the environment: the bearer

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { isMain } from '../shared/isMain.mjs';

// The hosts the console serves (console/antigravityLoginProxy.mjs, HOSTS): the ones whose calls carry the login.
export const HOSTS = ['daily-cloudcode-pa.googleapis.com', 'aicode.googleapis.com', 'www.googleapis.com'];
// The connection's own headers, and the credential: never passed on (the console sets its own bearer).
const HOP_HEADERS = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'upgrade', 'transfer-encoding', 'authorization']);

/**
 * @param {{cert: string|Buffer, key: string|Buffer, consoleUrl: string, token: string}} opts
 * @returns {http.Server}  not yet listening
 */
export function createAgyRelay({ cert, key, consoleUrl, token }) {
  const target = new URL(consoleUrl);
  const transport = target.protocol === 'https:' ? https : http;
  const base = target.pathname.replace(/\/$/, '');
  const secureContext = tls.createSecureContext({ cert, key });

  // One server for the decrypted calls of every intercepted connection: the host is the one the connection asked for.
  const inner = (host) => http.createServer((req, res) => {
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!HOP_HEADERS.has(name)) headers[name] = value;
    Object.assign(headers, { host: target.host, authorization: `Bearer ${token}` });
    const out = transport.request({
      protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method,
      path: `${base}/antigravity/${host}${req.url}`, headers,
    }, (answer) => {
      const back = { ...answer.headers };
      delete back.connection;
      delete back['transfer-encoding'];
      res.writeHead(answer.statusCode, back);
      answer.pipe(res);
      // The console cutting a stream partway ends the call to agy too.
      answer.on('error', () => res.destroy());
      answer.on('aborted', () => res.destroy());
    });
    out.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `the console was not reached: ${err.message}` } }));
      } else res.destroy();
    });
    // agy cancels a turn by closing its request: the call to the console goes with it.
    res.on('close', () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  });

  const proxy = http.createServer((req, res) => {
    // A plain http request through the proxy is not something agy makes for Google: nothing here carries it.
    res.writeHead(502).end();
  });
  proxy.on('connect', (req, client, head) => {
    const [host, portText] = String(req.url).split(':');
    const port = Number(portText) || 443;
    client.on('error', () => client.destroy());
    if (HOSTS.includes(host.toLowerCase())) {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      const secure = new tls.TLSSocket(client, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] });
      secure.on('error', () => secure.destroy());
      inner(host.toLowerCase()).emit('connection', secure);
      return;
    }
    const upstream = net.connect(port, host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });
  return proxy;
}

if (isMain(import.meta.url)) {
  const [certFile, keyFile, consoleUrl] = process.argv.slice(2);
  const token = process.env.SESSION_TOKEN;
  if (!certFile || !keyFile || !consoleUrl || !token) {
    console.error('usage: SESSION_TOKEN=… agyRelay.mjs <cert.pem> <key.pem> <console url>');
    process.exit(2);
  }
  const relay = createAgyRelay({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile), consoleUrl, token });
  relay.listen(0, '127.0.0.1', () => { process.stdout.write(`${relay.address().port}\n`); });
}
