// What the pages say about where sessions run: each provider's words, carried by pageShell's meta tag and read by
// public/common.js the way a page loads it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { AWS_WORDS } from '../providers/aws/index.mjs';
import { localWords } from '../providers/local/index.mjs';
import { DEFAULT_WORDS, providerMetaContent, providerWords } from './providerWords.mjs';
import { createHandler, pageShell } from './server.mjs';

const require = createRequire(import.meta.url);
const read = (name) => fs.readFileSync(new URL(`./public/${name}`, import.meta.url), 'utf8');

function unescapeAttribute(text) {
  return text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** common.js loaded under the page pageShell renders for this provider, as a browser reads its meta tag */
function pageFor(provider) {
  const shell = pageShell({ title: 'Woodshed', script: 'session.js', provider });
  const content = unescapeAttribute(shell.match(/<meta name="woodshed-provider" content="([^"]*)">/)[1]);
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console,
    document: {
      addEventListener() {}, createElement: () => ({}),
      querySelector: (selector) => (selector === 'meta[name="woodshed-provider"]' ? { content } : null),
    },
    matchMedia: () => ({}),
    fetch: () => new Promise(() => {}),
  });
  vm.runInContext(read('common.js'), context);
  return window.Woodshed;
}

const STARTED = '2026-11-08T10:00:00.000Z';
const at = (seconds) => new Date(Date.parse(STARTED) + seconds * 1000).toISOString();
const starting = (startSteps) => ({ status: 'starting', startedAt: STARTED, startSteps });
const noRoom = { status: 'queued', retryAt: new Date(Date.now() + 60_000).toISOString() };
// Plain values from the page's realm, so deepEqual compares what they hold.
const plain = (value) => JSON.parse(JSON.stringify(value));
const labels = (W, s) => plain(W.startProgress(s, Date.parse(at(30))).steps.map((step) => [step.key, step.label, step.short]));
const LOCAL = localWords({ memory: '6g', cpus: '2' });

test('on AWS the start checklist and the wait for room read as they always have', () => {
  const W = pageFor({ name: 'aws', words: AWS_WORDS });
  assert.deepEqual(labels(W, starting({})).slice(0, 4), [
    ['machine', 'Getting a machine from AWS', 'getting a machine'],
    ['pullStarted', 'Waiting for AWS to start it', 'waiting for AWS'],
    ['container', 'Pulling the session image', 'pulling the image'],
    ['settings', 'Fetching its settings', 'settings'],
  ]);
  assert.deepEqual(plain(W.lastLine(noRoom)), { who: 'console', text: 'Waiting for room, starts by itself.' });
  assert.equal(W.providerWords.noRoom.title, 'Waiting for room to start');
  assert.equal(W.providerWords.noRoom.detail, 'AWS is at capacity right now. That usually clears within a few minutes.');
  assert.match(W.providerWords.capacityNote, /^AWS also limits sessions by the account's Fargate vCPU quota \(2 vCPU each\)/);
});

test('a queued session the provider had no room for is never put in its owner\'s line, retry due or not', () => {
  const W = pageFor({ name: 'pool', words: { noRoom: { title: 'Waiting for a host', line: 'Waiting for a host.', detail: 'No host is free.' } } });
  const mine = { id: 'a', owner: 'joel', status: 'queued', createdAt: STARTED };
  const retrying = { ...mine, retryAt: new Date(Date.now() + 60_000).toISOString(), error: 'getting the image onto a host' };
  const due = { ...retrying, retryAt: new Date(Date.now() - 1000).toISOString() };
  for (const s of [retrying, due]) {
    assert.equal(W.linePlace(s, [s]), null);
    assert.equal(W.waitsForProvider(s), true);
    assert.deepEqual(plain(W.lastLine(s)), { who: 'console', text: 'Waiting for a host.' });
  }
  assert.equal(W.linePlace(mine, [mine]), 1, 'one at its owner\'s limit keeps the line');
  assert.equal(W.waitsForProvider(mine), false);
  assert.equal(W.lineText(W.linePlace(mine, [retrying, mine])), 'next in line', 'a retrying one is not ahead of it');
});

test('a wait for room says it starts by itself and is not the person\'s to fix, and folds the launcher\'s reason', () => {
  for (const provider of [null, { name: 'aws', words: AWS_WORDS }, { name: 'pool', words: { noRoom: { title: 'Waiting for a host', detail: 'No host is free.' } } }]) {
    const words = plain(pageFor(provider).noRoomWords({ ...noRoom, error: 'Capacity is unavailable: the host this session\'s data is on is full' }));
    assert.deepEqual(words.promise, ['It starts by itself:', ' nothing to do on your side. Room is shared by everyone, so it isn\'t about how many sessions you have.'], 'the same on every provider');
    assert.equal(words.technical, 'the host this session\'s data is on is full', 'without the convention\'s prefix');
  }
  const W = pageFor(null);
  assert.deepEqual(plain(W.noRoomWords(noRoom)), {
    title: 'Waiting for room to start', detail: 'No room right now. That usually clears within a few minutes.',
    promise: plain(W.noRoomWords(noRoom).promise), technical: null,
  });
  assert.equal(pageFor({ name: 'pool', words: { noRoom: { title: 'Waiting for a host', detail: 'No host is free.' } } }).noRoomWords(noRoom).title, 'Waiting for a host');
  assert.equal(W.noRoomWords({ ...noRoom, error: 'AWS has no room for another session' }).technical, 'AWS has no room for another session', 'a reason with no prefix as it is');
});

/** common.js over a DOM just big enough for its `h`: elements that keep their attributes, listeners and children */
function pageWithElements() {
  class Node {}
  class Element extends Node {
    constructor(tag) { super(); Object.assign(this, { tag, attrs: {}, listeners: {}, children: [], className: '' }); }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    append(child) { this.children.push(child); }
  }
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, Node,
    document: { addEventListener() {}, querySelector: () => null, createElement: (tag) => new Element(tag), createTextNode: (text) => Object.assign(new Node(), { text }) },
    matchMedia: () => ({}), fetch: () => new Promise(() => {}),
  });
  vm.runInContext(read('common.js'), context);
  return window.Woodshed;
}

test('a wait\'s Technical detail stays open when the page draws it again, as the clock of a wait with steps does each second', () => {
  const W = pageWithElements();
  const toggle = (el, open) => el.listeners.toggle.forEach((fn) => fn({ target: { open } }));
  const first = W.techDetail('6b6b6b6b', 'a machine is being set up');
  assert.equal(first.tag, 'details');
  assert.equal('open' in first.attrs, false, 'folded until opened');
  toggle(first, true);
  assert.equal('open' in W.techDetail('6b6b6b6b', 'a machine is being set up').attrs, true, 'the next draw keeps it open');
  assert.equal('open' in W.techDetail('7e7e7e70', 'another session').attrs, false, 'another session\'s stays folded');
  toggle(W.techDetail('6b6b6b6b', 'a machine is being set up'), false);
  assert.equal('open' in W.techDetail('6b6b6b6b', 'a machine is being set up').attrs, false, 'closed, it stays closed');
});

test('on the local provider the checklist names a container, and has no wait for a pull docker never reports', () => {
  const W = pageFor({ name: 'local', words: LOCAL });
  const steps = labels(W, starting({}));
  assert.deepEqual(steps.slice(0, 3), [
    ['machine', 'Starting a container', 'starting a container'],
    ['container', 'Booting the container', 'booting'],
    ['settings', 'Fetching its settings', 'settings'],
  ]);
  assert.ok(!steps.some(([, label]) => /AWS/.test(label)), 'no step names AWS');
  assert.equal(W.startProgress(starting({ machine: at(8) }), Date.parse(at(9))).current.label, 'Booting the container');
  assert.equal(W.startProgress(starting({ machine: at(8), container: at(9) }), Date.parse(at(10))).current.label, 'Fetching its settings');
  assert.doesNotMatch(W.lastLine(noRoom).text, /AWS/);
  assert.equal(W.providerWords.capacityNote,
    'Sessions are containers on this machine, each held to 6 GB and 2 CPUs. Docker will not refuse one for lack of room, so keep the limits to what the machine can hold.');
  assert.equal(W.providerWords.homesPlace, 'the homes folder');
});

test('once the agent is open the checklist waits on Connecting to the session, counting from then, until it is running', () => {
  const W = pageFor({ name: 'local', words: LOCAL });
  const steps = (s, seconds) => plain(W.startProgress(s, Date.parse(at(seconds))).steps.slice(-2).map((step) => [step.label, step.state, step.seconds]));
  assert.deepEqual(steps(starting({ machine: at(1), env: at(14) }), 15), [['Opening claude', 'now', 1], ['Connecting to the session', 'next', null]]);
  const open = starting({ machine: at(1), env: at(14), claude: at(15) });
  assert.deepEqual(steps(open, 158), [['Opening claude', 'done', 1], ['Connecting to the session', 'now', 143]]);
  const { current } = W.startProgress(open, Date.parse(at(158)));
  assert.deepEqual([current.label, current.short], ['Connecting to the session', 'connecting'], 'the rail names it too');
  assert.equal(W.startProgress({ ...open, options: { agent: 'codex' } }).steps.at(-1).label, 'Connecting to the session', 'whichever agent');
});

test('nothing in the local provider\'s words names AWS, Fargate, S3, RDS or a Lambda', () => {
  assert.doesNotMatch(JSON.stringify(providerWords({ name: 'local', words: LOCAL })), /AWS|Fargate|\bS3\b|\bRDS\b|Lambda|[Tt]erraform/);
});

test('a provider with no words of its own gets ones that name none, and its own replace them a group at a time', () => {
  assert.deepEqual(providerWords({ name: 'next' }), { name: 'next', words: DEFAULT_WORDS });
  const { words } = providerWords({ name: 'next', words: { startSteps: { machine: ['Renting a VM', 'renting'] }, noRoom: { title: 'Full' } } });
  assert.deepEqual(words.startSteps.machine, ['Renting a VM', 'renting']);
  assert.deepEqual(words.startSteps.pullStarted, DEFAULT_WORDS.startSteps.pullStarted);
  assert.equal(words.noRoom.title, 'Full');
  assert.equal(words.noRoom.detail, DEFAULT_WORDS.noRoom.detail);
  const W = pageFor(null);
  assert.equal(labels(W, starting({}))[0][1], 'Getting a machine');
});

test('the meta tag holds the words as an attribute that cannot be closed early', () => {
  const content = providerMetaContent({ name: 'x', words: { capacityNote: '"><script>alert(1)</script>&' } });
  assert.doesNotMatch(content, /["<>]/);
  assert.equal(JSON.parse(unescapeAttribute(content)).words.capacityNote, '"><script>alert(1)</script>&');
});

test('a page whose meta tag is missing still draws, leaving out the steps only a provider names', () => {
  const window = { WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs') };
  const context = vm.createContext({
    window, console, document: { addEventListener() {}, createElement: () => ({}) }, matchMedia: () => ({}), fetch: () => new Promise(() => {}),
  });
  vm.runInContext(read('common.js'), context);
  assert.equal(window.Woodshed.startProgress(starting({}), Date.parse(at(1))).steps[0].key, 'settings');
});

test('a client that is no page draws the same start and wait, from the words GET /api/sessions gives it', async (t) => {
  const provider = { name: 'local', words: LOCAL };
  const config = { host: '127.0.0.1', publicUrl: 'https://console.example', extraHosts: [], repo: 'o/r', label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const server = http.createServer(createHandler({ config, fleet: { sessions: () => [], find: () => null }, provider }));
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, { headers: { host: `localhost:${port}` } });
  const { providerWords: given } = await res.json();
  assert.deepEqual(Object.keys(given), ['startSteps', 'noRoom'], 'nothing else of the installation');
  const status = require('./public/sessionStatus.cjs');
  const W = pageFor(provider);
  const now = Date.parse(at(9));
  const s = starting({ machine: at(8) });
  assert.deepEqual(plain(status.startProgress(s, given, now)), plain(W.startProgress(s, now)));
  assert.equal(status.startProgress(s, given, now).current.label, 'Booting the container');
  assert.deepEqual(plain(status.noRoomWords(noRoom, given)), plain(W.noRoomWords(noRoom)));
  assert.equal(status.startProgress(s, undefined, now).steps[0].key, 'settings', 'from a console that gives no words: only the steps every provider has');
});

function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}` } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve(raw));
    }).on('error', reject);
  });
}

test('the console hands its provider\'s words to each page, and names its fixed secret store by the provider', async (t) => {
  const fleet = { sessions: () => [], find: () => null };
  const config = { host: '127.0.0.1', publicUrl: 'http://localhost', extraHosts: [], repo: 'o/r', label: 'woodshed', maxRunning: 5, limits: { idleMs: 1, lifetimeMs: 1 } };
  const secrets = { list: async () => [], read: async () => null };
  const handle = createHandler({ config, fleet, secrets, provider: { name: 'local', words: LOCAL } });
  const server = http.createServer((req, res) => { handle(req, res); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  t.after(() => server.close());

  for (const path of ['/s/aaaa1111', '/console-settings', '/secrets', '/events']) {
    const page = await get(port, path);
    const content = unescapeAttribute(page.match(/<meta name="woodshed-provider" content="([^"]*)">/)?.[1] ?? 'null');
    assert.equal(JSON.parse(content)?.words.startSteps.machine[0], 'Starting a container', path);
  }
  assert.deepEqual(JSON.parse(await get(port, '/api/secrets-manager')), { canChoose: false, configured: true, kind: 'local' });
});
