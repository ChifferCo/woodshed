import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SETTINGS, currentName, envValue, isSettingName } from './envNames.mjs';
import { isSessionVariable } from './reservedNames.mjs';

test('a setting is read by its current name alone, an empty one too', () => {
  assert.equal(envValue({ WOODSHED_IDLE_HOURS: '2' }, 'IDLE_HOURS'), '2');
  assert.equal(envValue({ WOODSHED_HOMES_BUCKET: '' }, 'HOMES_BUCKET'), '');
  assert.equal(envValue({}, 'HOMES_BUCKET'), undefined);
});

test('two renames keep off the names a session already has with another meaning', () => {
  assert.equal(currentName('INSTALL_SECRETS'), 'WOODSHED_INSTALL_SECRET_PAIRS');
  assert.equal(currentName('CONSOLE_URL'), 'WOODSHED_CONSOLE_WEB_URL');
  assert.equal(currentName('REPO'), 'WOODSHED_REPO');
  assert.equal(envValue({ WOODSHED_INSTALL_SECRETS: 'REGISTRY_TOKEN' }, 'INSTALL_SECRETS'), undefined, 'a session\'s list is not the console\'s pairs');
});

test('a name that is no setting is a mistake in the code, not an unset setting', () => {
  assert.throws(() => envValue({}, 'CONSOLE_NAMES'), /CONSOLE_NAMES is not one of Woodshed's settings/);
});

test('isSettingName knows each setting by its name, and nothing else Woodshed sets', () => {
  for (const name of SETTINGS) assert.ok(isSettingName(currentName(name)), name);
  for (const other of ['WOODSHED_PROVIDER', 'WOODSHED_LOCAL_SECRETS_DIR', 'WOODSHED_CONSOLE_URL', 'WOODSHED_INSTALL_SECRETS', 'PATH']) {
    assert.ok(!isSettingName(other), other);
  }
});

test('every setting\'s name is Woodshed\'s own, so no install secret can arrive in one', () => {
  for (const name of SETTINGS) assert.ok(isSessionVariable(currentName(name)), currentName(name));
});
