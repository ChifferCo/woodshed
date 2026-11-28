// An Antigravity-only review run for real, where the real agy is installed (the session image, or a Woodshed session):
//   node woodshed/providers/aws/bin/antigravityReviewInImage.mjs
// Real session/review.sh, the real session/bin/agy wrapper and agy, and the console's real Gemini proxy (geminiProxy.mjs)
// in front of a recording stand-in for Google that has agy write the review files. Nothing of anyone's: made-up keys. It prints
// the review's log, the calls Google saw (each must carry the team key and no Authorization) and the report that would be
// sent (its agents must be antigravity), with the tokens scrubbed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { createGeminiProxy } from '../../../console/geminiProxy.mjs';
const W = path.resolve(import.meta.dirname, '../../..');
const TEAM = 'team-key-made-up-0123456789';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-review-'));
const google = [];
let turn = 0;
const googleServer = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; });
  req.on('end', () => {
    google.push({ path: req.url.split('?')[0], teamKey: req.headers['x-goog-api-key'] === TEAM, auth: Boolean(req.headers.authorization) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let j = {}; try { j = JSON.parse(b); } catch {}
    const text = JSON.stringify(j.contents ?? []);
    const done = /functionResponse/.test(text);
    const m = /([\w\/.-]+)\/context\.md/.exec(text.replace(/\\\//g, '/'));
    let parts;
    if (!req.url.includes('streamGenerateContent') ) parts = [{ text: 'ok' }];
    else if (!done && m && !/\bnamed\b/.test(String(j.systemInstruction ?? '')) ) {
      turn += 1;
      const d = m[1];
      const writes = [['verdict.txt', 'APPROVE\n'], ['summary.md', 'Fine by Antigravity.\n'], ['merge-risk.md', 'LOW\nDocs only.\n']];
      parts = writes.map(([f, c]) => ({ functionCall: { name: 'write_file', args: { Path: `${d}/${f}`, Content: c, Overwrite: true } } }));
    } else parts = [{ text: 'Review written.' }];
    res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } })}\n\n`);
  });
});
await new Promise((r) => googleServer.listen(0, '127.0.0.1', r));
const SESSION = { id: 'rev1', token: 'sess-token-abc', review: { agents: ['antigravity'] } };
const proxy = createGeminiProxy({ teamKey: TEAM, upstream: `http://127.0.0.1:${googleServer.address().port}` });
const reports = [];
const consoleServer = http.createServer((req, res) => {
  if (req.url.startsWith('/gemini')) {
    const key = req.headers['x-goog-api-key'];
    proxy.handle(req, res, key === SESSION.token ? SESSION : null); return;
  }
  let b = ''; req.on('data', (c) => { b += c; });
  req.on('end', () => { if (req.url === '/review-report') reports.push(JSON.parse(b)); res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); });
});
await new Promise((r) => consoleServer.listen(0, '127.0.0.1', r));
const repo = path.join(dir, 'repo');
const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\necho "# Pull request: Add docs"\n', { mode: 0o755 });
execFileSync('bash', ['-c', `git init -q -b main "${repo}" && cd "${repo}" && echo hi > README.md && git add -A && git -c user.email=t@t -c user.name=t commit -qm base && git remote add origin https://github.com/Acme/widgets.git`]);
const env = { PATH: `${bin}:${process.env.PATH}`, HOME: path.join(dir, 'home'), SESSION_DIR: `${W}/session`, REPO_DIR: repo, PR: '7', REVIEW_BASE: 'main',
  SESSION_ID: 'rev1', SESSION_TOKEN: SESSION.token, WOODSHED_CONSOLE_URL: `http://127.0.0.1:${consoleServer.address().port}`, REVIEW_SCRIPT: `${W}/shared/codeReview/codeReview.mjs`,
  REVIEW_RUNNING: path.join(dir, 'running'), REVIEW_AUTHOR: 'rev[bot]', REVIEW_AGENTS: 'antigravity', REVIEW_AGENT_MINUTES: '3', GIT_ALLOW_PROTOCOL: 'file', LANG: 'C.UTF-8' };
fs.mkdirSync(env.HOME);
let out = '';
const child = spawn('bash', [`${W}/session/review.sh`], { env });
child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
await new Promise((r) => child.on('close', r));
const scrub = (t) => t.replaceAll(SESSION.token, '<session token>').replaceAll(TEAM, '<team key>').replaceAll(dir, '<tmp>');
console.log(scrub(out.split('\n').filter((l) => /\[review|Antigravity|exit=/.test(l)).join('\n')));
console.log('--- Google saw:', google.map((c) => `${c.path} teamKey=${c.teamKey} authorization=${c.auth}`).join('; '));
const r = reports.at(-1);
console.log('--- report:', JSON.stringify({ conclusion: r?.conclusion, agents: r?.agents, mergeRisk: r?.mergeRisk, summary: r?.summary }));
process.exit(0);
