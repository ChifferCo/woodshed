import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSecretStore } from './secretStore.mjs';

test('the store declares Secrets Manager\'s 64 KB limit on one value', () => {
  assert.equal(createSecretStore({ prefix: 'demo/', aws: async () => ({}), specs: [] }).maxValueBytes, 65_536);
});

// put-secret-value finds no secret (it was removed), and create-secret meets AWS still deleting it `deleting` times.
function deletingAws(deleting, { otherError = false } = {}) {
  const calls = [];
  let left = deleting;
  const aws = async (args) => {
    calls.push(args[1]);
    if (args[1] === 'put-secret-value') throw Object.assign(new Error('aws failed'), { stderr: 'An error occurred (ResourceNotFoundException)' });
    if (args[1] === 'create-secret') {
      if (otherError) throw Object.assign(new Error('aws failed'), { stderr: 'An error occurred (InvalidRequestException): a tag is not valid' });
      if (left > 0) {
        left -= 1;
        throw Object.assign(new Error('aws failed'), { stderr: 'An error occurred (InvalidRequestException) when calling the CreateSecret operation: You can\'t create this secret because a secret with this name is already scheduled for deletion.' });
      }
    }
    return {};
  };
  return { aws, calls };
}

test('a save right after a remove waits for AWS to finish deleting, and says so when it takes too long', async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  const soon = deletingAws(2);
  await createSecretStore({ prefix: 'demo/', aws: soon.aws, specs: [], sleep }).save('openai-api-key', 'sk-x', 'about it');
  assert.deepEqual(soon.calls, ['put-secret-value', 'create-secret', 'create-secret', 'create-secret']);
  assert.deepEqual(waits, [1000, 2000]);

  const never = deletingAws(99);
  await assert.rejects(createSecretStore({ prefix: 'demo/', aws: never.aws, specs: [], sleep }).save('openai-api-key', 'sk-x', 'about it'),
    (err) => err.shown && /AWS is still deleting the openai-api-key removed a moment ago: set it again in a minute/.test(err.message));
  assert.equal(never.calls.filter((c) => c === 'create-secret').length, 6, 'tried, then once after each of five waits');

  const other = deletingAws(0, { otherError: true });
  await assert.rejects(createSecretStore({ prefix: 'demo/', aws: other.aws, specs: [], sleep }).save('openai-api-key', 'sk-x', 'about it'), (err) => !err.shown && /a tag is not valid/.test(err.stderr));
  assert.equal(other.calls.filter((c) => c === 'create-secret').length, 1, 'any other refusal is not tried again');
});
