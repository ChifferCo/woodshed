import { test } from 'node:test';
import assert from 'node:assert/strict';

import { qaReportFrom } from './decisionBrief.mjs';
import { MAX_REPORT_CHARS, SPINNER_HTML, finishedComment, isWebm, parseQaReport, runningComment, videoLine, withScreenshots } from './qaSessions.mjs';

const VERDICT = { conclusion: 'neutral', title: 'Not covered: nothing to test', status: '⏭️ **Not covered**: Docs only', total: 0 };
const SHA = 'c'.repeat(40);

test('the QA comment says it is running, then gives the verdict, the report when it has test cases, and the session', () => {
  assert.equal(runningComment({ heading: '## QA', sessionUrl: null }), `## QA\n\n**Running** in a Woodshed session: planning the tests, then running them in a browser, which it records. ${SPINNER_HTML}\n`);
  const skipped = finishedComment({ heading: '## QA', verdict: VERDICT, report: '', sessionUrl: 'https://c/s/1' });
  assert.equal(skipped, '## QA\n\n⏭️ **Not covered**: Docs only\n\n---\n\nRun in [a Woodshed session](https://c/s/1), whose terminal shows the run.\n');
  const passed = finishedComment({ heading: '## QA', verdict: { ...VERDICT, total: 1, status: '✅ **Pass**' }, report: '## TC-1: a ✅\n', sessionUrl: null });
  assert.equal(passed, '## QA\n\n✅ **Pass**\n\n## TC-1: a ✅\n\n');
});

test('the finished QA comment shows a still of the recording, linked to it on the console, ahead of the report', () => {
  const one = [{ url: 'https://console.example/qa/ab12cd34/video/1', bytes: 3 * 1024 * 1024 }];
  assert.equal(videoLine(one), '🎥 **Recording** of the browser during the tests, on the console for 14 days (sign in to watch): [watch](https://console.example/qa/ab12cd34/video/1) (3.0 MB)');
  const poster = 'https://console.example/qa-poster/ab12cd34/' + 'f'.repeat(32) + '.png';
  assert.equal(videoLine(one, poster), `[![The QA run's recording](${poster})](https://console.example/qa/ab12cd34/video/1)\n\n${videoLine(one)}`, 'the still opens the first video');
  assert.match(videoLine([...one, { url: 'u2', bytes: 512 * 1024 }]), /a video for each page it opened, .*\[page 1\]\(https:\/\/console.example\/qa\/ab12cd34\/video\/1\) \(3.0 MB\) · \[page 2\]\(u2\) \(0.5 MB\)$/);
  assert.equal(videoLine([]), '');
  assert.equal(videoLine([], poster), '', 'no still without a video to open');
  const open = [{ url: `https://console.example/qa-video/ab12cd34/${'c'.repeat(32)}/1.webm`, bytes: 3 * 1024 * 1024 }];
  assert.equal(videoLine(open, null, true), `🎥 **Recording** of the browser during the tests, on the console for 14 days: [watch](${open[0].url}) (3.0 MB)`, 'a public repo\'s needs no sign-in');
  const passed = finishedComment({ heading: '## QA', verdict: { ...VERDICT, total: 1, status: '✅ **Pass**' }, report: '## TC-1: a ✅\n', sessionUrl: null, videos: one, poster });
  assert.equal(passed, `## QA\n\n✅ **Pass**\n\n${videoLine(one, poster)}\n\n## TC-1: a ✅\n\n`);
});

const shot = (name) => ({ name, url: `https://console.example/qa-poster/ab12cd34/${name}.png` });
const img = (name) => `<img src="${shot(name).url}" width="420"`;

test('each test case\'s screenshots are shown at the end of its own section, a failure\'s first', () => {
  const report = '## TC-1: signs in ✅\n\nOpened the page.\n\n| Check | Expected | Result |\n|---|---|---|\n| a | b | c |\n\n## TC-2: saves ❌\n\nSaved.\n\n## EC-1: empty name ⚠️\n\nTyped nothing.\n\n## Findings\n\n- None.\n- **Untested:** nothing; every test case ran.';
  const out = withScreenshots(report, [shot('TC-1-final'), shot('TC-2-final'), shot('TC-2-FAILED'), shot('EC-1-final')]);
  const sections = out.split(/^## /m);
  assert.ok(sections[1].startsWith('TC-1') && sections[1].includes(img('TC-1-final')) && !sections[1].includes('TC-2'), out);
  assert.ok(sections[2].indexOf(img('TC-2-FAILED')) < sections[2].indexOf(img('TC-2-final')), 'the failure first');
  assert.match(sections[2], /alt="TC-2 at the failure"/);
  assert.ok(sections[3].startsWith('EC-1') && sections[3].includes(img('EC-1-final')));
  assert.doesNotMatch(sections[4], /<img/, 'nothing under Findings');
  assert.ok(out.includes(`<a href="${shot('TC-1-final').url}">`), 'each opens at full size');
  // The brief reads the comment's headings and the Untested line as it did before.
  assert.deepEqual(qaReportFrom(out), qaReportFrom(report));
  assert.deepEqual(qaReportFrom(out).cases.map((c) => c.mark), ['✅', '❌']);
  assert.equal(withScreenshots(report, []), report);
});

test('a screenshot whose case the report has no section for is folded after it; the comment is kept under GitHub\'s cap', () => {
  const out = withScreenshots('## TC-1: a ✅\n', [shot('TC-4-final')]);
  assert.match(out, /^## TC-1: a ✅\n\n<details><summary>📸 Screenshots<\/summary>\n\nTC-4 at the end: <a href=/);
  assert.match(out, /<\/details>$/);
  const verdict = { ...VERDICT, total: 1, status: '✅ **Pass**' };
  const shots = [shot('TC-1-final'), shot('TC-1-FAILED')];
  const comment = finishedComment({ heading: '## QA', verdict, report: '## TC-1: a ✅\n', sessionUrl: null, screenshots: shots });
  assert.ok(comment.includes(img('TC-1-FAILED')) && comment.includes(img('TC-1-final')));
  const big = finishedComment({ heading: '## QA', verdict, report: `## TC-1: a ✅\n\n${'x'.repeat(64_700)}`, sessionUrl: null, screenshots: shots });
  assert.ok(big.length <= 65_000, String(big.length));
  assert.ok(big.includes(img('TC-1-FAILED')) && !big.includes(img('TC-1-final')), 'the last ones go first');
  assert.doesNotMatch(finishedComment({ heading: '## QA', verdict, report: '## TC-1: a ✅', sessionUrl: null, screenshots: [{ name: 'evil" onerror="x', url: 'u' }] }), /onerror/, 'only names it knows');
});

test('a QA video must be WebM', () => {
  assert.equal(isWebm(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])), true);
  assert.equal(isWebm(Buffer.from('<html>')), false);
  assert.equal(isWebm(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), false, 'a header alone is no video');
});

test('a QA report must carry a known conclusion and the commit it tested; the report is cut to fit a comment', () => {
  const body = (over) => JSON.stringify({ verdict: VERDICT, report: 'r', sha: SHA, costUsd: 0.4, ...over });
  assert.deepEqual(parseQaReport(body()), { verdict: VERDICT, report: 'r', sha: SHA, costUsd: 0.4 });
  assert.equal(parseQaReport(body({ costUsd: 'free' })).costUsd, null);
  assert.equal(parseQaReport(body({ report: 'x'.repeat(MAX_REPORT_CHARS + 10) })).report.length, MAX_REPORT_CHARS);
  assert.throws(() => parseQaReport('nope'), /body must be JSON/);
  assert.throws(() => parseQaReport(body({ verdict: { ...VERDICT, conclusion: 'cancelled' } })), /conclusion must be/);
  assert.throws(() => parseQaReport(body({ verdict: { conclusion: 'success' } })), /title, a status and a total/);
  assert.throws(() => parseQaReport(body({ sha: 'main' })), /sha must be a commit/);
});
