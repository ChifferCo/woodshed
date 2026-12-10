// The posting switch lives in My settings' Slack row (public/mySettings.js), in each of its states, and not in Sessions.
// The page is one closure over the browser's DOM, so this reads its source.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('./public/mySettings.js', import.meta.url), 'utf8');
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

test('the posting switch and channel box are in every state of the Slack row', () => {
  const card = between('  function slackCard() {', '  function cliCard()');
  assert.match(card, /const post = slackPostParts\(\)/);
  // No links on this console, Not linked, Confirmed and Not confirmed each end with the controls.
  assert.equal(card.match(/\.\.\.post\)/g)?.length, 4);
  const parts = between('  function slackPostParts() {', '  function slackCard() {');
  assert.match(parts, /seg\('Post my sessions/);
  assert.match(parts, /slackPostChannel/);
  assert.match(parts, /Save channel/);
  assert.match(source, /\/api\/my\/slack-post/);
});

test('Sessions no longer has a posting row of its own', () => {
  assert.doesNotMatch(source, /slackPostCard/);
  const sessions = source.match(/group\(\{ id: 'set-sessions'[^\n]*/)?.[0] ?? '';
  assert.ok(sessions, 'the Sessions group is there');
  assert.doesNotMatch(sessions, /slackPost/);
  assert.match(source, /group\(\{ id: 'set-signins'[^\n]*slackCard\(\)/);
});
