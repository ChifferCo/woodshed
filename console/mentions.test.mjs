// `@` a session in Chat's box (public/mentions.cjs): which sessions the list offers and in what order, what typing narrows it
// to, the chips in the box, and the reference each is sent as, over the real common.js as the page loads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('./public/mentions.cjs');

function common() {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, fetch: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelector() {}, createElement: () => ({}), createTextNode: () => ({}) },
    matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return window.Woodshed;
}
const W = common();

const at = (min) => new Date(Date.UTC(2026, 11, 15, 12, min)).toISOString();
const own = (id, title, extra = {}) => ({ id, title, owner: 'local', kind: 'task', status: 'running', state: 'done', repo: 'example-org/example-repo', lastActiveAt: at(0), ...extra });

const data = {
  login: 'local',
  sessions: [
    own('aaaa0001', 'Fix login page', { prUrl: 'https://github.com/example-org/example-repo/pull/565', lastActiveAt: at(5) }),
    own('aaaa0002', 'Fix login', { state: 'working' }),
    own('aaaa0003', 'Invoice PDF export', { state: 'needs-you' }),
    own('aaaa0004', 'Old work', { status: 'stopped', state: null, stopReason: 'idle for 1 h' }),
    own('aaaa0007', 'Waits for a slot', { status: 'queued', state: null }),
    own('aaaa0008', 'On its way out', { status: 'stopping', state: null }),
    own('aaaa000a', 'Did not start', { status: 'failed', state: null }),
    own('aaaa0005', 'Orchestrator', { orchestrator: true }),
    own('aaaa0006', 'The box is in this one'),
    { ...own('bbbb0001', 'Someone else\'s'), owner: 'octocat' },
    { ...own('cccc0001', 'A shared session'), owner: null, assignee: 'local' },
  ],
};

// The box the list opens in: one of the person's own private sessions.
const BOX = own('aaaa00ff', 'Where the box is');

test('a box that is not the person\'s own private session lists nothing, and an agent\'s box leaves out its session', () => {
  assert.deepEqual(M.candidates(data, W, { ...own('dddd0001', 'Shared'), owner: null }), []);
  assert.deepEqual(M.candidates(data, W, { ...own('dddd0002', 'A teammate\'s'), owner: 'octocat' }), []);
  assert.deepEqual(M.candidates(data, W, null), []);
  assert.equal(M.offered(data, W, { ...own('dddd0001', 'Shared'), owner: null }), false);
  assert.equal(M.offered(data, W, BOX), true);
  const ids = M.candidates(data, W, { ...own('aaaa0001', 'Fix login page'), id: 'aaaa0001~agent-2~1765800000000' }).map((c) => c.id);
  assert.ok(!ids.includes('aaaa0001') && ids.includes('aaaa0002'));
});

test('the list offers the person\'s own private sessions that are not stopped, needs you first', () => {
  const list = M.candidates(data, W, data.sessions.find((x) => x.id === 'aaaa0006'));
  assert.deepEqual(list.map((c) => [c.id, c.state.word]), [
    ['aaaa0003', 'needs you'], ['aaaa0002', 'working'], ['aaaa0007', 'waiting'], ['aaaa0001', 'done'],
  ]);
  assert.equal(list.find((c) => c.id === 'aaaa0001').pr, '#565');
  assert.deepEqual(M.candidates({ ...data, login: null }, W, BOX), []);
});

test('what follows an @ at a word\'s start narrows the list by name or id', () => {
  assert.equal(M.query('Look at @fix lo'), 'fix lo');
  assert.equal(M.query('@'), '');
  assert.equal(M.query('mail me@example'), null);
  assert.equal(M.query('@fix\nmore'), null);
  const list = M.candidates(data, W, BOX);
  assert.deepEqual(M.matching(list, 'fix LOGIN').map((c) => c.id), ['aaaa0002', 'aaaa0001']);
  assert.deepEqual(M.matching(list, 'aaaa0003').map((c) => c.id), ['aaaa0003']);
});

test('a chip is its name in the box, the longest first, and Backspace at its end takes it off whole', () => {
  const [page, short] = [M.candidates(data, W, BOX).find((c) => c.id === 'aaaa0001'), M.candidates(data, W, BOX).find((c) => c.id === 'aaaa0002')];
  const text = 'See @Fix login page and @Fix login now';
  assert.deepEqual(M.ranges(text, [short, page]).map((r) => [r.start, r.end, r.c.id]), [[4, 19, 'aaaa0001'], [24, 34, 'aaaa0002']]);
  assert.equal(M.chipBefore(text, 19, [short, page]).c.id, 'aaaa0001');
  assert.equal(M.chipBefore(text, 20, [short, page]), null);
  assert.equal(M.chipAfter(text, 24, [short, page]).c.id, 'aaaa0002');
  assert.deepEqual(M.kept('See @Fix login now', [short, page]).map((c) => c.id), ['aaaa0002']);
});

test('on send each chip is a reference with its name, link, id and pull request, which the bubble reads back', () => {
  const page = M.candidates(data, W, BOX).find((c) => c.id === 'aaaa0001');
  const sent = M.expand('Ask @Fix login page about it', [page], 'https://console.example');
  assert.equal(sent, 'Ask @[Fix login page](https://console.example/s/aaaa0001) (session aaaa0001, PR #565) about it');
  assert.deepEqual(M.parts(sent), ['Ask ', { title: 'Fix login page', url: 'https://console.example/s/aaaa0001', id: 'aaaa0001', pr: '#565' }, ' about it']);
  assert.deepEqual(M.parts('no reference [here](x)'), ['no reference [here](x)']);
  // A name's brackets are dropped, so the reference stays one.
  assert.equal(M.candidates({ login: 'local', sessions: [own('aaaa0009', 'Fix [WIP] thing')] }, W, BOX)[0].title, 'Fix WIP thing');
});

test('the picks are kept with the draft, those still in it alone, so another box sends them as references too', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const list = M.candidates(data, W, BOX);
  const [page, short] = [list.find((c) => c.id === 'aaaa0001'), list.find((c) => c.id === 'aaaa0002')];
  M.keepPicks(storage, 'ffff0001', 'Ask @Fix login page', [page, short]);
  assert.deepEqual(M.readPicks(storage, 'ffff0001'), [{ id: 'aaaa0001', title: 'Fix login page', pr: '#565' }]);
  assert.equal(M.expandDraft(storage, 'ffff0001', 'Ask @Fix login page', 'https://c.example'), 'Ask @[Fix login page](https://c.example/s/aaaa0001) (session aaaa0001, PR #565)');
  // Another session's draft has none of them.
  assert.equal(M.expandDraft(storage, 'ffff0002', 'Ask @Fix login page', 'https://c.example'), 'Ask @Fix login page');
  M.keepPicks(storage, 'ffff0001', 'Ask', [page]);
  assert.equal(store.size, 0);
  // What is not a pick is not read as one.
  store.set('woodshed-draft-mentions:ffff0003', '[{"id":"../x","title":"t"},{"id":"aaaa0002","title":""}, "nope"]');
  assert.deepEqual(M.readPicks(storage, 'ffff0003'), []);
  store.set('woodshed-draft-mentions:ffff0004', 'not json');
  assert.deepEqual(M.readPicks(storage, 'ffff0004'), []);
  assert.deepEqual(M.readPicks(null, 'ffff0004'), []);
});
