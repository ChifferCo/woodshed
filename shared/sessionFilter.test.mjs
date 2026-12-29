import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyFilter, changedAtOf, changesListed, familyIn, filterQuery, matches, parseFilter, pausedAsking } from './sessionFilter.mjs';

const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-28T10:00:00Z');

const sessions = [
  { id: 'aaaa0001', owner: 'joel', status: 'running', state: 'working', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 7_200_000) },
  { id: 'bbbb0002', owner: 'joel', status: 'stopped', stopReason: 'idle for 2 h', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 9_000_000), stoppedAt: iso(T0 - 3_600_000) },
  { id: 'cccc0003', owner: null, status: 'stopped', kept: false, trigger: 'review', review: { conclusion: 'APPROVE' }, startedBy: 'octocat', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 600_000) },
  { id: 'dddd0004', owner: null, status: 'running', state: 'needs-you', assignee: 'joel', kept: true, repo: 'acme/tools', project: 'tools', createdAt: iso(T0 - 8_000_000), changedAt: iso(T0 - 60_000) },
  { id: 'eeee0005', owner: 'joel', status: 'queued', repo: 'acme/tools', project: 'tools', createdAt: iso(T0 - 30_000) },
  { id: 'ffff0006', owner: null, status: 'failed', kept: false, kind: 'ask', openTo: 'joel', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 5_000_000) },
  { id: '1a1a0007', owner: 'octocat', status: 'running', state: 'done', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 100_000) },
  { id: '2b2b0008', owner: 'joel', status: 'stopped', stoppedBy: 'joel', stopReason: 'stopped from the console', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 9_500_000), stoppedAt: iso(T0 - 9_000_000) },
  { id: '2c2c0009', owner: null, status: 'stopped', kept: true, prClosedAt: iso(T0 - 9_000_000), prMerged: true, startedBy: 'octocat', repo: 'acme/app', project: 'app', createdAt: iso(T0 - 9_900_000) },
];

const pick = (words, login = 'joel') => {
  const { filter, error } = parseFilter(words);
  assert.equal(error, null);
  return applyFilter(sessions, filter, login).sessions.map((s) => s.id);
};

test('parseFilter reads the console\'s query and the command line\'s options alike, and says what it refuses', () => {
  assert.deepEqual(parseFilter({}), { filter: null, error: null }, 'nothing narrows it: the whole list');
  assert.deepEqual(parseFilter({ mine: null, kind: null }), { filter: null, error: null }, 'a query with none of them');
  assert.deepEqual(parseFilter({ mine: '1', kind: 'Review, qa', state: 'active', limit: '20' }).filter, { mine: true, kinds: ['review', 'qa'], states: ['active'], limit: 20 });
  assert.equal(parseFilter({ since: '2026-12-28T09:00:00+01:00' }).filter.since, '2026-12-28T08:00:00.000Z');
  assert.match(parseFilter({ kind: 'robot' }).error, /^kind takes private, shared, review, qa, ask.*not robot/);
  assert.match(parseFilter({ state: 'sleepy' }).error, /^state takes active, waiting/);
  assert.match(parseFilter({ since: 'yesterday' }).error, /^since takes a time/);
  assert.match(parseFilter({ since: '12345' }).error, /^since takes a time/, 'a bare number is no time');
  assert.match(parseFilter({ limit: '0' }).error, /^limit takes a number from 1 to 500/);
  assert.match(parseFilter({ limit: '501' }).error, /^limit/);
  assert.match(parseFilter({ mine: 'yes' }).error, /^mine takes 1/);
  assert.match(parseFilter({ repo: '../etc' }).error, /^repo takes/);
});

test('filterQuery writes what parseFilter reads back', () => {
  const { filter } = parseFilter({ mine: '1', kind: 'private,shared', state: 'needs-you', repo: 'acme/app', since: iso(T0), limit: '5' });
  const query = filterQuery(filter);
  assert.equal(query, '?mine=1&kind=private%2Cshared&state=needs-you&repo=acme%2Fapp&since=2026-12-28T10%3A00%3A00.000Z&limit=5');
  const back = Object.fromEntries(new URLSearchParams(query.slice(1)));
  assert.deepEqual(parseFilter(back).filter, filter);
  assert.equal(filterQuery(null), '');
});

test('the filters pick by Mine, kind, state, repo or project, and change time, newest first up to the limit', () => {
  assert.deepEqual(pick({ mine: '1' }), ['aaaa0001', 'bbbb0002', 'dddd0004', 'eeee0005', 'ffff0006', '2b2b0008'], 'yours, the shared one you have, the question you asked');
  assert.deepEqual(pick({ mine: '1', state: 'active' }), ['aaaa0001', 'bbbb0002', 'dddd0004', 'eeee0005', '2b2b0008'], 'not the question that ended; the one you stopped is kept, so active');
  assert.deepEqual(pick({ mine: '1', state: 'running,waiting,paused' }), ['aaaa0001', 'bbbb0002', 'dddd0004', 'eeee0005'], 'at work, in line or paused by itself: not the one you stopped');
  assert.deepEqual(pick({ kind: 'review' }), ['cccc0003']);
  assert.deepEqual(pick({ state: 'ended' }), ['cccc0003', 'ffff0006']);
  assert.deepEqual(pick({ state: 'failed' }), ['ffff0006'], 'a failed one, kept or not');
  assert.deepEqual(pick({ state: 'running' }), ['aaaa0001', 'dddd0004', '1a1a0007']);
  assert.deepEqual(pick({ state: 'needs-you' }), ['dddd0004']);
  assert.deepEqual(pick({ state: 'waiting' }), ['eeee0005']);
  assert.deepEqual(pick({ state: 'paused' }), ['bbbb0002'], 'paused by itself, at its idle time');
  assert.deepEqual(pick({ state: 'stopped' }), ['2b2b0008'], 'stopped by a person, as the list says');
  assert.deepEqual(pick({ state: 'finished' }), ['2c2c0009'], 'merged');
  assert.deepEqual(pick({ state: 'waiting,paused' }), ['bbbb0002', 'eeee0005'], 'any of them');
  assert.deepEqual(pick({ repo: 'ACME/tools' }), ['dddd0004', 'eeee0005'], 'a repo, whatever its case');
  assert.deepEqual(pick({ repo: 'tools' }), ['dddd0004', 'eeee0005'], 'or a project\'s name');
  // Changed in the last 10 minutes: the review created then, the shared one stamped a minute ago, the one in line.
  assert.deepEqual(pick({ since: iso(T0 - 600_000) }), ['cccc0003', 'dddd0004', 'eeee0005', '1a1a0007']);
  assert.deepEqual(pick({ since: iso(T0 - 600_000), mine: '1' }), ['dddd0004', 'eeee0005']);

  const { filter } = parseFilter({ mine: '1', limit: '2' });
  const limited = applyFilter(sessions, filter, 'joel');
  assert.deepEqual(limited.sessions.map((s) => s.id), ['aaaa0001', 'bbbb0002']);
  assert.equal(limited.matched, 6);
  assert.deepEqual(applyFilter(sessions, null, 'joel'), { sessions, matched: sessions.length }, 'no filter: all of them');
  assert.equal(matches({ id: 'nope', status: 'running' }, parseFilter({ state: 'running' }).filter, 'joel'), false, 'not a session id');
});

test('changedAtOf is the latest of the stamp and the record\'s own times, and changesListed only what a reader is told', () => {
  assert.equal(changedAtOf({ createdAt: iso(T0 - 10), stoppedAt: iso(T0) }), iso(T0), 'a record from before the stamp');
  assert.equal(changedAtOf({ createdAt: iso(T0 - 10), changedAt: iso(T0 - 5) }), iso(T0 - 5));
  assert.equal(changedAtOf({ changedAt: iso(T0 - 5), stoppedAt: iso(T0) }), iso(T0), 'a stop made without a stamp still counts');
  assert.equal(changedAtOf({}), null);

  const s = { status: 'running', state: 'working', checkedAt: iso(T0), memory: null, review: { conclusion: null } };
  assert.equal(changesListed(s, { checkedAt: iso(T0 + 1), lastActiveAt: iso(T0 + 1), usage: { cpu: 3 } }), false, 'a status read that says the same');
  assert.equal(changesListed(s, { state: 'working', memory: null }), false, 'the same values again');
  assert.equal(changesListed(s, { review: { conclusion: null } }), false, 'an object equal to the last');
  assert.equal(changesListed(s, { state: 'needs-you' }), true);
  assert.equal(changesListed(s, { review: { conclusion: 'APPROVE' } }), true);
  assert.equal(changesListed(s, { status: 'stopped' }), true);
  assert.equal(changesListed(s, { shells: 1 }), true, 'a job started in its shells');
  assert.equal(changesListed({ ...s, prUrls: ['a'] }, { prUrls: ['a', 'b'] }), true, 'a second pull request, its first unchanged');
  assert.equal(changesListed({ ...s, branch: 'one' }, { branch: 'two' }), true, 'a branch switch');
  assert.equal(changesListed(s, { extendedUntil: iso(T0) }), true, 'its pause put off');
  assert.equal(changesListed(s, { startedFrom: 'aaaa0001' }), true, 'put under another session');
  assert.equal(changesListed({ ...s, startedFrom: 'aaaa0001' }, { startedApart: true }), true, 'taken out of its group');
  assert.equal(changesListed({ ...s, asks: [] }, { asks: [{ id: 'q1' }] }), true, 'a question asked');
});

test('a memory notice is a change when it starts, ends, changes kind or counts another kill, not as its bytes move', () => {
  const near = { kind: 'near', at: iso(T0), kills: 0, usedBytes: 7_600_000_000, limitBytes: 8_000_000_000, said: '7.1 GB of 7.5 GB in use.' };
  const killed = { ...near, kind: 'killed', at: iso(T0 + 1000), kills: 1 };
  const counted = { kind: null, kills: 1 };
  const moves = (from, to) => changesListed({ memory: from }, { memory: to });
  assert.equal(moves(near, { ...near, usedBytes: near.usedBytes + 200_000_000, said: '7.3 GB of 7.5 GB in use.' }), false, 'its bytes, and the words that say them');
  assert.equal(moves(null, near), true, 'it starts');
  assert.equal(moves(undefined, near), true, 'on a record that never had one');
  assert.equal(moves(near, null), true, 'it ends');
  assert.equal(moves(near, killed), true, 'a process killed');
  assert.equal(moves(killed, { ...killed, at: iso(T0 + 2000), kills: 2 }), true, 'another one killed');
  assert.equal(moves(killed, counted), true, 'a kill no longer said');
  assert.equal(moves(null, counted), false, 'a count with nothing to show');
});

test('a filtered list names each session\'s parent and children from the whole visible list, never one out of sight', () => {
  const visible = [
    { id: 'aaaa0001', owner: 'joel', status: 'running', state: 'working', createdAt: iso(T0 - 9000) },
    { id: 'bbbb0002', owner: 'joel', status: 'stopped', stopReason: 'idle for 2 h', startedFrom: 'aaaa0001', createdAt: iso(T0 - 5000) },
    { id: 'cccc0003', owner: 'joel', status: 'running', state: 'needs-you', startedFrom: 'aaaa0001', startedApart: true, createdAt: iso(T0 - 1000) },
    { id: 'dddd0004', owner: 'joel', status: 'running', state: 'done', startedFrom: 'eeee0005', createdAt: iso(T0) },
  ];
  // Only the one asking its person: its parent, which the filter left out, is still named.
  const { sessions: [asking] } = applyFilter(visible, parseFilter({ state: 'needs-you' }).filter, 'joel');
  assert.deepEqual(asking.family, { parent: 'aaaa0001', children: [] });
  // Only the parent: both its children, one paused and one asking, oldest first.
  const { sessions: [parent] } = applyFilter(visible, parseFilter({ state: 'running', limit: '1' }).filter, 'joel');
  assert.deepEqual(parent.family, { parent: null, children: ['bbbb0002', 'cccc0003'] });
  assert.deepEqual(familyIn(visible[3], visible), { parent: null, children: [] }, 'a parent the reader cannot see is never named');
  assert.equal(applyFilter(visible, null, 'joel').sessions[0].family, undefined, 'no filter: the list as it was');
});

test('a session paused by itself while it asked is in needs-you and paused, until it is resumed, stopped or finished', () => {
  const paused = { id: 'aaaa0001', owner: 'joel', status: 'stopped', stopReason: 'idle for 1 h', state: 'done', asks: true, question: 'Merge it?' };
  const shared = { ...paused, owner: null, kept: true };
  const inState = (s, state) => matches(s, parseFilter({ state }).filter, 'joel');
  for (const s of [paused, { ...paused, stopReason: 'ran for 12 h' }, shared]) {
    assert.equal(pausedAsking(s), 'question');
    assert.equal(pausedAsking({ ...s, state: 'needs-you', asks: false, question: null }), 'prompt');
    assert.deepEqual(['needs-you', 'paused', 'active', 'running', 'stopped'].map((state) => inState(s, state)), [true, true, true, false, false]);
  }
  for (const [why, s] of [
    ['it asked nothing', { ...paused, asks: false, question: null }],
    ['it worked when it paused', { ...paused, state: 'working' }],
    ['its person stopped it', { ...paused, stoppedBy: 'joel' }],
    ['stopped for another reason', { ...paused, stopReason: 'container exited' }],
    ['resumed, in line', { ...paused, status: 'queued', state: null, stopReason: null }],
    ['resumed, and stopped before its agent was read again', { ...paused, state: null }],
    ['failed', { ...paused, status: 'failed' }],
    ['shared, stopped by a person', { ...shared, stoppedBy: 'joel' }],
    ['shared, its pull request merged', { ...shared, prClosedAt: iso(T0), prMerged: true }],
    ['shared, posted to Slack', { ...shared, slackPostedAt: iso(T0) }],
    ['shared, nothing of it kept', { ...shared, kept: false }],
    ['a question from Slack, which has answered', { ...shared, kind: 'ask' }],
  ]) {
    assert.equal(pausedAsking(s), null, why);
    assert.equal(inState(s, 'needs-you'), false, why);
  }
});
