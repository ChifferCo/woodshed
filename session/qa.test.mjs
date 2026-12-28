import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isolatedEnv } from '../test/isolatedEnv.mjs';

const HERE = import.meta.dirname;
const QA_SH = path.join(HERE, 'qa.sh');
const QA_MJS = path.join(HERE, '../shared/qa/qa.mjs');

// A fake claude: the planner writes the plan (or SKIP.md), the tests write the report, and each ends with its cost.
const FAKE_CLAUDE = `#!/bin/bash
# The secret screen over the run log: it answers with the line numbers FAKE_SCREEN names, or fails with FAKE_SCREEN=fail.
case " $* " in *" haiku "*)
  [ "\${FAKE_SCREEN:-}" = fail ] && exit 1
  echo "\${FAKE_SCREEN:-NONE}"; exit 0 ;;
esac
if [ -n "\${FAKE_NO_REPORT:-}" ] && [ -f .qa/plan/plan.md ]; then
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Opening the app"},{"type":"tool_use","name":"x"}]}}'
  echo '{"type":"result","subtype":"error_max_turns","is_error":false,"num_turns":200,"total_cost_usd":2}'
  exit 0
fi
if [ ! -f .qa/plan/plan.md ]; then
  if [ -n "\${FAKE_SKIP:-}" ]; then echo 'Docs only' > .qa/plan/SKIP.md; else echo '# Plan' > .qa/plan/plan.md; fi
  echo '{"type":"result","total_cost_usd":0.5}'
  [ -n "\${FAKE_LEAK:-}" ] && echo 'npm ERR! _authToken=abcdef1234567890'
  [ -n "\${FAKE_OPAQUE:-}" ] && echo 'registry said the credential is zzOpaque7788 for this user'
else
  printf '## TC-1: signs in ✅\\n## TC-2: saves ❌\\n' > .qa/report.md
  # The screenshots test.txt asks for, out of order, beside a file of another name and a link out of the checkout.
  for f in TC-2-final TC-10-final EC-1-final TC-2-FAILED TC-1-final; do printf '\\x89PNG\\r\\n\\x1a\\n%s' "$f" > ".qa/screenshots/$f.png"; done
  printf 'other' > .qa/screenshots/overview.png
  [ -n "\${FAKE_SHOT_LINK:-}" ] && ln -s "$FAKE_SHOT_LINK" .qa/screenshots/TC-3-final.png
  # More than the console takes: TC-11 to TC-30, which sort after the five above.
  [ -n "\${FAKE_SHOT_MANY:-}" ] && for n in $(seq 11 30); do printf '\x89PNG\r\n\x1a\nTC-%s' "$n" > ".qa/screenshots/TC-$n-final.png"; done
  # One byte over 2 MB.
  [ -n "\${FAKE_SHOT_BIG:-}" ] && { printf '\x89PNG\r\n\x1a\n' > .qa/screenshots/TC-3-final.png; truncate -s 2097153 .qa/screenshots/TC-3-final.png; }
  # The folder itself a link, to one outside the checkout that holds a screenshot of its own.
  [ -n "\${FAKE_SHOT_DIR_LINK:-}" ] && { mv .qa/screenshots "$FAKE_SHOT_DIR_LINK" && ln -s "$FAKE_SHOT_DIR_LINK" .qa/screenshots; }
  # The browser's recording, where the MCP config claude was given says to write it.
  for a in "$@"; do [ "\${prev:-}" = --mcp-config ] && cp "$a" .qa/mcp-seen.json; prev=$a; done
  # Playwright writes it only as the browser closes, which qaBrowser.mjs may still be doing after claude has gone: a
  # stand-in that carries the run's config in its command line, as the proxy does, and writes the video a second later.
  cfg=$(jq -r '.mcpServers.playwright.args[-1]' .qa/mcp-seen.json)
  nohup bash -c 'sleep 1; printf "\\x1a\\x45\\xdf\\xa3webm" > .qa/video/page@1.webm; sleep 0.1; [ -n "$FAKE_TWO" ] && printf "second" > .qa/video/page@2.webm' qaBrowser "$cfg" > /dev/null 2>&1 &
  echo '{"type":"result","total_cost_usd":1.25}'
fi
`;

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function runQa(t, { shotLink = null, shotMany = false, shotBig = false, shotDirLink = null, shotsKept = true, skip = false, app = 'running', noReport = false, leak = false, screen = null, opaque = false, pin = false, notes = null, planted = false, remuxFail = false, twoPages = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sh-'));
  const sessionDir = path.join(dir, 'session');
  const bin = path.join(dir, 'fakebin');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(sessionDir, 'bin'), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(sessionDir, 'bin', 'claude'), FAKE_CLAUDE, { mode: 0o755 });
  // A stand-in for gh that answers each question the context gathering asks, as its --jq would leave it.
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/bash
case "$*" in
  *closingIssuesReferences*) echo 12 ;;
  'pr view'*) echo "# Pull request: Add GTM" ;;
  'issue view 12'*) echo "# Linked issue: Track GTM on signup" ;;
  'pr diff'*) printf 'src/app.js\\nsrc/app.test.js\\ndocs/guide.md\\n' ;;
  'api repos/{owner}/{repo}/commits?path=src%2Fapp.js'*) echo "- fix: the app crashed on load" ;;
esac
`, { mode: 0o755 });
  // A stand-in for Playwright's ffmpeg: it logs each call, remuxes (-c copy) by writing the input behind a "remuxed:" mark
  // (or fails when FAKE_REMUX_FAIL is set), and writes a PNG where a still's last argument says.
  const ffmpeg = path.join(bin, 'ffmpeg-linux');
  fs.writeFileSync(ffmpeg, `#!/bin/bash
echo "$*" >> "${path.join(dir, 'ffmpeg-args')}"
if [[ " $* " == *" -c copy "* ]]; then
  [ -n "$FAKE_REMUX_FAIL" ] && exit 1
  [[ " $* " == *" -nostdin "* ]] || head -c 1 > /dev/null
  { printf 'remuxed:'; cat "\${@: -4:1}"; } > "\${@: -1}"
else
  printf '\\x89PNG\\r\\n\\x1a\\nstill' > "\${@: -1}"
fi
`, { mode: 0o755 });
  // The base is a branch the clone has never fetched, as for a stacked pull request.
  execFileSync('bash', ['-c', `git init -q -b main "${repo}" && cd "${repo}" && mkdir .woodshed docs && echo 'Sign in as demo.' > .woodshed/qa.md && echo 'Custom notes.' > docs/qa-notes.md &&
    git add -A && git -c user.email=t@t -c user.name=t commit -qm base && git init -q --bare "${dir}/origin.git" &&
    git push -q "${dir}/origin.git" HEAD:refs/heads/stacked-base && git remote add origin "${dir}/origin.git"`]);

  // A pull request that commits a .qa folder of its own, whose steps log is a link to a file outside the checkout.
  const outside = path.join(dir, 'outside.txt');
  if (planted) {
    fs.writeFileSync(outside, 'OUTSIDE-SENTINEL\n');
    execFileSync('bash', ['-c', `cd "${repo}" && mkdir -p .qa/logs && ln -s "${outside}" .qa/logs/steps.log && git add -f .qa && git -c user.email=t@t -c user.name=t commit -qm planted`]);
  }

  const statusdCalls = [];
  const statusd = await listen((req, res) => {
    statusdCalls.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    res.end(JSON.stringify(req.url === '/status' ? { app, appServers: { frontendPort: 3999 } } : { started: true }));
  });
  const reports = [];
  const videos = [];
  const logs = [];
  const shots = [];
  const consoleServer = await listen((req, res) => {
    const chunks = [];
    req.on('data', (c) => { chunks.push(c); });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.url === '/qa-video' || req.url === '/qa-poster') {
        videos.push({ path: req.url, authorization: req.headers.authorization, type: req.headers['content-type'], body, before: reports.length });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      if (req.url.startsWith('/qa-screenshot')) {
        shots.push({ url: req.url, authorization: req.headers.authorization, type: req.headers['content-type'], body: body.toString('latin1'), before: reports.length });
        res.writeHead(200, { 'content-type': 'application/json' }).end(shotsKept ? '{"saved":true}' : '{"saved":false,"why":"the QA comment on this repo names no console address"}');
        return;
      }
      if (req.url.startsWith('/qa-log')) {
        logs.push({ authorization: req.headers.authorization, type: req.headers['content-type'], text: body.toString('utf8'), reports: reports.length });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      reports.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(204).end();
    });
  });
  t.after(() => { statusd.close(); consoleServer.close(); });

  const env = {
    ...isolatedEnv(), PATH: `${bin}:${process.env.PATH}`, SESSION_DIR: sessionDir, REPO_DIR: repo, PR: '7', QA_BASE: 'stacked-base',
    SESSION_ID: '0a1b2c3d', SESSION_TOKEN: 'tok', WOODSHED_CONSOLE_URL: `http://127.0.0.1:${consoleServer.address().port}`,
    STATUSD_PORT: String(statusd.address().port), QA_SCRIPT: QA_MJS, QA_FFMPEG: ffmpeg, QA_APP_WAIT_SECONDS: '6', QA_RUNNING: path.join(dir, 'qa-running'), ...(skip ? { FAKE_SKIP: '1' } : {}), ...(noReport ? { FAKE_NO_REPORT: '1' } : {}), ...(leak ? { FAKE_LEAK: '1' } : {}), ...(screen ? { FAKE_SCREEN: screen } : {}), ...(opaque ? { FAKE_OPAQUE: '1' } : {}), ...(twoPages ? { FAKE_TWO: '1' } : {}), ...(shotLink ? { FAKE_SHOT_LINK: shotLink } : {}), ...(shotMany ? { FAKE_SHOT_MANY: '1' } : {}), ...(shotBig ? { FAKE_SHOT_BIG: '1' } : {}), ...(shotDirLink ? { FAKE_SHOT_DIR_LINK: shotDirLink } : {}), ...(remuxFail ? { FAKE_REMUX_FAIL: '1' } : {}), ...(notes ? { QA_NOTES: notes } : {}), ...(pin ? { REGISTRY_PIN: '3999', WOODSHED_INSTALL_SECRETS: 'REGISTRY_PIN' } : {}),
  };
  const output = await new Promise((resolve, reject) => {
    const child = spawn('bash', [QA_SH], { env });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`qa.sh exited ${code}: ${out}`))));
  });
  const ffmpegArgs = () => fs.readFileSync(path.join(dir, 'ffmpeg-args'), 'utf8').trim().split('\n');
  return { reports, videos, shots, logs, statusdCalls, output, repo, outside, ffmpegArgs, running: path.join(dir, 'qa-running') };
}

test('a QA run plans, starts the app, tests and sends the verdict, the report, the commit and the cost', async (t) => {
  const { reports, statusdCalls, repo, running } = await runQa(t);
  assert.equal(reports.length, 1);
  const [{ path: where, authorization, body }] = reports;
  assert.deepEqual([where, authorization], ['/qa-report', 'Bearer tok']);
  assert.equal(body.verdict.conclusion, 'failure');
  assert.equal(body.verdict.title, 'Fail: 1 of 2 test cases failed');
  assert.match(body.report, /## TC-2: saves ❌/);
  assert.equal(body.sha, execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  assert.equal(body.costUsd, 1.75);
  assert.ok(statusdCalls.includes('POST /app/start Bearer tok'));
  assert.match(fs.readFileSync(path.join(repo, '.qa', 'plan-prompt.md'), 'utf8'), /http:\/\/localhost:3999[\s\S]*Sign in as demo\./);
  assert.equal(fs.existsSync(running), false, 'the session reads as done');
});

test('the planner reads the pull request, the issues it closes and recent fixes to the code it changes', async (t) => {
  const { repo } = await runQa(t);
  const context = fs.readFileSync(path.join(repo, '.qa', 'logs', 'pr-context.md'), 'utf8');
  assert.match(context, /# Pull request: Add GTM[\s\S]*# Linked issue: Track GTM on signup/);
  assert.equal(fs.readFileSync(path.join(repo, '.qa', 'logs', 'past-fixes.md'), 'utf8'), '### src/app.js\n- fix: the app crashed on load\n\n',
    'tests and docs are left out');
  assert.match(fs.readFileSync(path.join(repo, '.qa', 'logs', 'steps.log'), 'utf8'), /Context: 1 linked issues, 1 past fixes/);
});

test('the tests run on a browser that records, and its video goes to the console before the report', async (t) => {
  const { reports, videos, repo, ffmpegArgs } = await runQa(t);
  const mcp = JSON.parse(fs.readFileSync(path.join(repo, '.qa', 'mcp-seen.json'), 'utf8')).mcpServers.playwright;
  assert.equal(mcp.command, 'node');
  assert.match(mcp.args[0], /qaBrowser\.mjs$/, 'behind the proxy that closes the browser, so the video is whole');
  assert.deepEqual(mcp.args.slice(1, 5), ['playwright-mcp', '--headless', '--browser', 'chromium']);
  const config = JSON.parse(fs.readFileSync(mcp.args.at(-1), 'utf8'));
  assert.equal(config.browser.contextOptions.recordVideo.dir, path.join(repo, '.qa', 'video'));
  assert.deepEqual(videos.map((v) => v.path), ['/qa-video', '/qa-poster'], 'the video, then a still from it');
  assert.deepEqual([videos[0].authorization, videos[0].type, videos[0].body.toString('latin1'), videos[0].before], ['Bearer tok', 'video/webm', 'remuxed:\x1a\x45\xdf\xa3webm', 0]);
  assert.deepEqual([videos[1].authorization, videos[1].type, videos[1].body.toString('latin1'), videos[1].before], ['Bearer tok', 'image/png', '\x89PNG\r\n\x1a\nstill', 0]);
  assert.equal(reports.length, 1);
});

test('each video is remuxed so it has a duration, the copy is sent, and the still is taken from the copy\'s last second', async (t) => {
  const { videos, repo, ffmpegArgs } = await runQa(t);
  const [remux, still] = ffmpegArgs();
  assert.match(remux, /-i \S+\/\.qa\/video\/page@1\.webm -c copy \S+\/\.qa\/remuxed\/page@1\.webm$/, 'streams copied, not re-encoded');
  assert.equal(videos[0].body.toString('latin1'), 'remuxed:\x1a\x45\xdf\xa3webm', 'the copy is what the console gets');
  assert.match(still, /-sseof -1 -i \S+\/\.qa\/remuxed\/page@1\.webm -frames:v 1/, 'the copy, so -sseof can find its end');
  assert.equal(fs.existsSync(path.join(repo, '.qa', 'video', 'page@1.webm')), true, 'the original stays');
});

test('the remux leaves the list of videos alone, so a run with two pages sends both', async (t) => {
  const { videos } = await runQa(t, { twoPages: true });
  assert.deepEqual(videos.map((v) => [v.path, v.body.toString('latin1')]), [
    ['/qa-video', 'remuxed:\x1a\x45\xdf\xa3webm'], ['/qa-video', 'remuxed:second'], ['/qa-poster', '\x89PNG\r\n\x1a\nstill'],
  ]);
});

test('a video that cannot be remuxed is sent as it was recorded, and its still comes from it', async (t) => {
  const { videos, output, ffmpegArgs } = await runQa(t, { remuxFail: true });
  assert.equal(videos[0].body.toString('latin1'), '\x1a\x45\xdf\xa3webm');
  assert.match(output, /Video not remuxed, sending it as it is: \S+page@1\.webm/);
  assert.match(ffmpegArgs().at(-1), /-sseof -1 -i \S+\/\.qa\/video\/page@1\.webm -frames:v 1/);
  assert.deepEqual(videos.map((v) => v.path), ['/qa-video', '/qa-poster']);
});

test('each test case\'s screenshots go to the console in the report\'s order, before the report; no other file, no link', async (t) => {
  const secret = path.join(os.tmpdir(), `qa-sh-outside-${process.pid}.png`);
  fs.writeFileSync(secret, '\x89PNG\r\n\x1a\noutside');
  t.after(() => fs.rmSync(secret, { force: true }));
  const { shots, reports, output } = await runQa(t, { shotLink: secret });
  assert.deepEqual(shots.map((s) => s.url), [
    '/qa-screenshot?name=TC-1-final', '/qa-screenshot?name=TC-2-FAILED', '/qa-screenshot?name=TC-2-final',
    '/qa-screenshot?name=TC-10-final', '/qa-screenshot?name=EC-1-final',
  ]);
  assert.deepEqual([shots[0].authorization, shots[0].type, shots[0].body, shots[0].before], ['Bearer tok', 'image/png', '\x89PNG\r\n\x1a\nTC-1-final', 0]);
  assert.ok(shots.every((s) => !s.body.includes('outside')), 'a link is not followed');
  assert.match(output, /Screenshot not sent, not a file: TC-3-final\.png/);
  assert.match(output, /Screenshot TC-1-final\.png sent to the console \(0 KB, status: 200\)/);
  assert.equal(reports.length, 1);
});

test('no more than 16 screenshots are sent, in the report\'s order, and the rest are named as left behind', async (t) => {
  const { shots, reports, output } = await runQa(t, { shotMany: true });
  const sent = shots.map((s) => s.url.replace('/qa-screenshot?name=', ''));
  assert.deepEqual(sent, ['TC-1-final', 'TC-2-FAILED', 'TC-2-final', 'TC-10-final', ...Array.from({ length: 12 }, (_, i) => `TC-${i + 11}-final`)]);
  for (let n = 23; n <= 30; n++) assert.match(output, new RegExp(`Screenshot not sent, past 16: TC-${n}-final\\.png`));
  assert.match(output, /Screenshot not sent, past 16: EC-1-final\.png/);
  assert.equal(reports.length, 1, 'the report still goes');
});

test('a screenshot over 2 MB stays in the session, and the others still go', async (t) => {
  const { shots, reports, output } = await runQa(t, { shotBig: true });
  assert.ok(!shots.some((s) => s.url.endsWith('TC-3-final')), 'the big one is not sent');
  assert.equal(shots.length, 5);
  assert.match(output, /Screenshot not sent, over 2 MB \(2097153 bytes\): TC-3-final\.png/);
  assert.equal(reports.length, 1);
});

test('a screenshots folder that is a link is not followed: nothing in it is sent, and the report still goes', async (t) => {
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sh-shots-')), 'elsewhere');
  t.after(() => fs.rmSync(path.dirname(outside), { recursive: true, force: true }));
  const { shots, reports, output } = await runQa(t, { shotDirLink: outside });
  assert.ok(fs.existsSync(path.join(outside, 'TC-1-final.png')), 'the link pointed at real screenshots');
  assert.deepEqual(shots, []);
  assert.match(output, /Screenshots not sent: their folder is a link/);
  assert.equal(reports.length, 1);
});

test('a console that keeps no screenshot for the repo gets no more after the first, and the report still goes', async (t) => {
  const { shots, reports, output } = await runQa(t, { shotsKept: false });
  assert.deepEqual(shots.map((s) => s.url), ['/qa-screenshot?name=TC-1-final']);
  assert.match(output, /Screenshots not sent: the console keeps none for this repo \(the QA comment on this repo names no console address\)/);
  assert.doesNotMatch(output, /Screenshot TC-1-final\.png sent/);
  assert.equal(reports.length, 1);
});

test('a plan with nothing to test sends a neutral verdict and never starts the app', async (t) => {
  const { reports, statusdCalls } = await runQa(t, { skip: true });
  assert.deepEqual([reports[0].body.verdict.conclusion, reports[0].body.verdict.status], ['neutral', '⏭️ **Not covered**: Docs only']);
  assert.equal(statusdCalls.some((c) => c.startsWith('POST /app/start')), false);
});

test('an app that fails to start is not covered, and says so', async (t) => {
  const { reports } = await runQa(t, { app: 'failed' });
  assert.equal(reports[0].body.verdict.title, 'Not covered: the app did not start');
});

test('the run log reaches the console after each pass and with the report, and says how the passes ended', async (t) => {
  const { logs } = await runQa(t);
  assert.equal(logs.length, 5, 'before the plan, after the plan, as the tests begin, after the tests, and as the run finishes');
  assert.deepEqual([logs[0].authorization, logs[0].type], ['Bearer tok', 'text/plain']);
  assert.deepEqual(logs.map((l) => l.reports), [0, 0, 0, 0, 0], 'each before the report');
  assert.match(logs[0].text, /Planning the tests[\s\S]*## plan\nStarted; its outcome is not known yet\./, 'a run stopped while its planner works still says so');
  assert.match(logs[0].text, /model check for secrets has not run on this log yet/, 'a checkpoint says it was not screened');
  assert.match(logs[2].text, /Test pass started; if the run is stopped now/);
  assert.match(logs[3].text, /## steps[\s\S]*Planning the tests[\s\S]*Running the tests/);
  assert.match(logs[3].text, /## plan\nEnded: finished/);
  assert.doesNotMatch(logs[3].text, /has not run on this log yet/, 'a pass\'s end is screened');
});

test('a test pass that runs out of turns with no report says so in the verdict and the log', async (t) => {
  const { reports, logs } = await runQa(t, { noReport: true });
  const { verdict } = reports[0].body;
  assert.equal(verdict.conclusion, 'neutral');
  assert.match(verdict.status, /the run ended without a QA report, because the test pass ran out of turns before it finished \(200 turns\)/);
  assert.match(logs.at(-1).text, /## test\nEnded: ran out of turns[\s\S]*Opening the app[\s\S]*No report\.md was written\./);
});

test('a credential a pass printed is taken out of the log the console keeps', async (t) => {
  const { logs } = await runQa(t, { leak: true });
  assert.ok(logs.length > 0);
  for (const l of logs) assert.doesNotMatch(l.text, /abcdef1234567890/);
  assert.match(logs.at(-1).text, /_authToken=\[redacted\]/);
});

test('the model\'s secret screen blanks the lines it names, and a screen that cannot run leaves a note', async (t) => {
  // An opaque value in prose, which no pattern knows: the screen names its line, and it is blanked.
  const first = await runQa(t, { opaque: true, screen: 'NONE' });
  assert.match(first.logs.at(-1).text, /zzOpaque7788/, 'a pattern cannot know it: only the screen can');
  const lineOf = (text) => text.split('\n').findIndex((l) => l.includes('zzOpaque7788')) + 1;
  const line = lineOf(first.logs.at(-1).text);
  assert.ok(line > 0);
  const second = await runQa(t, { opaque: true, screen: `${line}` });
  assert.doesNotMatch(second.logs.at(-1).text, /zzOpaque7788/);
  assert.match(second.logs.at(-1).text, /\[line removed: the secret screen found a secret in it\]/);
  const failed = await runQa(t, { screen: 'fail' });
  assert.match(failed.logs.at(-1).text, /model check for secrets did not run/);
});

test('a .qa folder the pull request commits, with a link in it to a file outside the checkout, is removed: the file is not written to or sent', async (t) => {
  const { logs, outside, repo } = await runQa(t, { planted: true });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE-SENTINEL\n', 'the file outside is untouched');
  assert.ok(logs.length > 0);
  for (const l of logs) assert.doesNotMatch(l.text, /OUTSIDE-SENTINEL/);
  assert.equal(fs.lstatSync(path.join(repo, '.qa', 'logs', 'steps.log')).isSymbolicLink(), false);
});
