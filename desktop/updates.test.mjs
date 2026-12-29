import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { feedFor } from './updateFeed.mjs';
import { createUpdates, updateFeedOf, updateItem } from './updates.mjs';

const FEED = 'https://example.com/mac-update.json';

function setup() {
  const updater = Object.assign(new EventEmitter(), {
    checks: 0, installs: 0, feed: null, throws: null,
    setFeedURL(options) { this.feed = options; },
    checkForUpdates() { if (this.throws) throw this.throws; this.checks += 1; },
    quitAndInstall() { this.installs += 1; },
  });
  const states = [];
  const answers = [];
  const updates = createUpdates({
    updater, feed: FEED, onChange: (s) => states.push(s.state), onAnswer: (a) => answers.push(a), log: { log() {}, warn() {} },
  });
  return { updater, updates, states, answers };
}

test('only a release build of the macOS app looks for updates', () => {
  const pkg = { updateFeed: FEED };
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: true, pkg }), FEED);
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: false, pkg }), null, 'a run from a checkout');
  assert.equal(updateFeedOf({ platform: 'linux', packaged: true, pkg }), null);
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: true, pkg: {} }), null, 'built by hand');
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: true, pkg: { updateFeed: 'http://example.com/x.json' } }), null, 'plain http');
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: true, pkg: { updateFeed: 'nonsense' } }), null);
  assert.equal(updateFeedOf({ platform: 'darwin', packaged: true, pkg: { updateFeed: 'http://127.0.0.1:8123/f.json' } }), 'http://127.0.0.1:8123/f.json');
});

test('an update is downloaded, then installed when the person asks', () => {
  const { updater, updates, states } = setup();
  assert.deepEqual(updater.feed, { url: FEED, serverType: 'json' });
  updates.check();
  updates.install();
  assert.equal(updater.installs, 0, 'nothing to install yet');
  updater.emit('update-available');
  updates.check();
  assert.equal(updater.checks, 1, 'a check while one downloads would download it twice');
  updater.emit('update-downloaded', {}, '', '0.2.0');
  assert.deepEqual(states, ['checking', 'downloading', 'ready']);
  assert.deepEqual(updateItem(updates.status()), { label: 'Restart to Update to 0.2.0', enabled: true });
  updater.emit('error', new Error('late'));
  updates.install();
  assert.equal(updater.installs, 1, 'a late error does not lose the update');
});

test('only a check the person asked for says there was nothing, or why it failed', () => {
  const { updater, updates, answers } = setup();
  updates.check();
  updater.emit('update-not-available');
  updates.check();
  updater.emit('error', new Error('offline'));
  assert.deepEqual(answers, []);
  updates.check({ byPerson: true });
  updater.emit('update-not-available');
  updates.check({ byPerson: true });
  updater.emit('error', new Error('offline'));
  updater.throws = new Error('not signed');
  updates.check({ byPerson: true });
  assert.deepEqual(answers, [{ found: false }, { found: false, error: 'offline' }, { found: false, error: 'not signed' }]);
  assert.equal(updates.status().state, 'idle', 'it can be tried again');
});

test('asking while the app checks by itself is answered too', () => {
  const { updater, updates, answers } = setup();
  updates.check();
  updates.check({ byPerson: true });
  updater.emit('update-not-available');
  assert.equal(updater.checks, 1);
  assert.deepEqual(answers, [{ found: false }]);
});

test('the update file names one release, whose version is the current one', () => {
  const sha256 = 'a'.repeat(64);
  const feed = feedFor({ version: '0.2.0', url: 'https://example.com/Woodshed-mac.zip', sha256, size: 12 });
  assert.equal(feed.currentRelease, '0.2.0');
  assert.deepEqual(feed.releases, [{ version: '0.2.0', updateTo: { version: '0.2.0', name: '0.2.0', notes: '', url: 'https://example.com/Woodshed-mac.zip', sha256, size: 12 } }]);
  assert.throws(() => feedFor({ version: 'v0.2', url: 'https://example.com/x.zip', sha256, size: 12 }), /version/);
});
