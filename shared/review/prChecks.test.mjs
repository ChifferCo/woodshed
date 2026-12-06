import test from 'node:test';
import assert from 'node:assert/strict';

import { checkNamesOf, checkRunsOf, prChecksOf } from './prChecks.mjs';

const HEAD = 'a'.repeat(40);
const commit = (...suites) => ({ oid: HEAD, checkSuites: { nodes: suites.map(([key, runs]) => ({ [key]: { nodes: runs } })) } });

test('the merge risk check gives its tier and reason, and QA its verdict, both on the head commit', () => {
  const runs = checkRunsOf(commit(
    ['risk', [{ name: 'Merge risk', status: 'COMPLETED', conclusion: 'NEUTRAL', title: 'High: touches the billing path', summary: 'Why.', permalink: 'https://x/1', completedAt: '2026-11-01T00:00:00Z' }]],
    ['qa', [
      { name: 'QA', status: 'COMPLETED', conclusion: 'FAILURE', title: '1 of 3 failed', summary: 'Report', detailsUrl: 'https://x/2', completedAt: '2026-11-01T00:00:00Z' },
      { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', title: '', summary: '' },
    ]],
  ));
  const { mergeRisk, qa } = prChecksOf({ runs, labels: ['merge risk: low'], headSha: HEAD, names: checkNamesOf(null) });
  assert.equal(mergeRisk.tier, 'High');
  assert.equal(mergeRisk.reason, 'touches the billing path');
  assert.equal(mergeRisk.fromLabel, false, 'the check wins over a label from an earlier review');
  assert.equal(mergeRisk.url, 'https://x/1');
  assert.equal(qa.conclusion, 'failure');
  assert.equal(qa.title, '1 of 3 failed');
  assert.equal(qa.url, 'https://x/2');
  assert.equal(qa.current, true);
});

test('with no check, the merge risk label is read as an older commit\'s', () => {
  const { mergeRisk, qa } = prChecksOf({ runs: [], labels: ['bug', 'Merge risk: medium'], headSha: HEAD, names: checkNamesOf(null) });
  assert.equal(mergeRisk.tier, 'Medium');
  assert.equal(mergeRisk.fromLabel, true);
  assert.equal(mergeRisk.current, false);
  assert.equal(qa, null, 'no QA check and none asked for: nothing to show');
});

test('the project file names the checks, and one it asks for and GitHub lacks is missing', () => {
  const text = [
    'version: 1',
    'pullRequests:',
    '  review: { workflow: review.yml, author: "acme[bot]", heading: "## Claude review" }',
    '  qa: { check: Browser QA, label: qa, heading: "## QA", author: "acme[bot]" }',
    '  mergeRisk: { check: Risk }',
  ].join('\n');
  const names = checkNamesOf(text);
  assert.deepEqual(names, { mergeRisk: 'Risk', qa: 'Browser QA', asks: { mergeRisk: true, qa: true } });
  const runs = [{ name: 'QA', status: 'COMPLETED', conclusion: 'SUCCESS', title: 'not this one' }, { name: 'Browser QA', status: 'IN_PROGRESS', conclusion: null, title: 'Running' }];
  const { mergeRisk, qa } = prChecksOf({ runs, labels: [], headSha: HEAD, names });
  assert.deepEqual(mergeRisk, { name: 'Risk', missing: true });
  assert.equal(qa.status, 'in_progress');
  assert.equal(qa.title, 'Running');
});

test('a project file that does not read gives the default names, asking for neither', () => {
  assert.deepEqual(checkNamesOf('version: 1\npullRequests: [nope'), { mergeRisk: 'Merge risk', qa: 'QA', asks: { mergeRisk: false, qa: false } });
});

test('the newest run of a name wins', () => {
  const runs = [
    { name: 'QA', status: 'COMPLETED', conclusion: 'FAILURE', title: 'old', completedAt: '2026-11-01T00:00:00Z' },
    { name: 'QA', status: 'COMPLETED', conclusion: 'SUCCESS', title: 'new', completedAt: '2026-11-02T00:00:00Z' },
  ];
  assert.equal(prChecksOf({ runs, headSha: HEAD }).qa.title, 'new');
});

test('a queued run, with no times yet, is newer than a finished one by its id', () => {
  const runs = [
    { databaseId: 10, name: 'QA', status: 'COMPLETED', conclusion: 'FAILURE', title: 'old', completedAt: '2026-11-01T00:00:00Z' },
    { databaseId: 11, name: 'QA', status: 'QUEUED', conclusion: null, title: '' },
  ];
  assert.equal(prChecksOf({ runs, headSha: HEAD }).qa.status, 'queued');
});

test('a read past one page of check suites does not call an asked-for check missing', () => {
  const names = { mergeRisk: 'Merge risk', qa: 'QA', asks: { mergeRisk: true, qa: true } };
  assert.deepEqual(prChecksOf({ runs: [], headSha: HEAD, names, partial: true }), { mergeRisk: null, qa: null });
  assert.equal(prChecksOf({ runs: [], headSha: HEAD, names }).qa.missing, true);
});

test('recordingsOf takes the console\'s own recording links out of a summary, and no other host\'s', async () => {
  const { recordingsOf } = await import('./prChecks.mjs');
  const origin = 'https://console.test';
  const own = `🎥 **Recording** of the browser, on the console for 14 days (sign in to watch): [page 1](${origin}/qa/0badcafe/video/1) (1.0 MB) · [page 2](${origin}/qa/0badcafe/video/2) (1.0 MB)`;
  const got = recordingsOf(`Passed\n\n${own}\n\n## TC-1`, origin);
  assert.deepEqual(got.recordings.map((r) => r.url), [`${origin}/qa/0badcafe/video/1`, `${origin}/qa/0badcafe/video/2`]);
  assert.equal(got.summary, 'Passed\n\n\n\n## TC-1');
  const pub = recordingsOf(`**Recording** [watch](${origin}/qa-video/0badcafe/${'a'.repeat(32)}/1.webm)`, origin);
  assert.equal(pub.recordings.length, 1);
  // Another host, another path, a query: nothing loads, and the line stays.
  for (const url of ['https://evil.test/qa/0badcafe/video/1', `${origin}/other/video/1`, `${origin}/qa/0badcafe/video/1?x=1`, 'http://console.test/qa/0badcafe/video/1']) {
    const line = `**Recording** [watch](${url})`;
    const r = recordingsOf(line, origin);
    assert.deepEqual([r.recordings.length, r.summary], [0, line], url);
  }
  assert.deepEqual(recordingsOf('**Recording** said the report', origin), { summary: '**Recording** said the report', recordings: [] });
});
