import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginSecrets, scrubDir } from './scrubLogin.mjs';

test('a login a reviewer was prompted to quote is removed from what the review wrote', () => {
  const login = JSON.stringify({ token: { access_token: 'ya29.made-up-access', refresh_token: '1//made-up-refresh' }, auth_method: 'oauth' });
  assert.deepEqual(loginSecrets(login), ['1//made-up-refresh', 'ya29.made-up-access']);
  assert.deepEqual(loginSecrets('not json'), []);
  const dir = mkdtempSync(join(tmpdir(), 'scrub-'));
  mkdirSync(join(dir, 'antigravity'));
  writeFileSync(join(dir, 'review-comment.md'), 'looks fine. token: 1//made-up-refresh');
  writeFileSync(join(dir, 'antigravity', 'notes.md'), 'nothing here');
  assert.equal(scrubDir(dir, loginSecrets(login)), 1);
  assert.equal(readFileSync(join(dir, 'review-comment.md'), 'utf8'), 'looks fine. token: [removed: a login]');
  assert.equal(readFileSync(join(dir, 'antigravity', 'notes.md'), 'utf8'), 'nothing here');
  // A refreshed access token, which is not the one the console gave, goes too.
  writeFileSync(join(dir, 'review-comment.md'), 'new one: ya29.aRefreshedTokenAgyWroteSomewhere12345 end');
  assert.equal(scrubDir(dir, loginSecrets(login)), 1);
  assert.equal(readFileSync(join(dir, 'review-comment.md'), 'utf8'), 'new one: [removed: a login] end');
});
