import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkValue, secretSpecs } from './secrets.mjs';
// The real Secrets Manager store over a fake AWS CLI: what the Secrets tab does end to end.
import { createSecretStore } from '../providers/aws/secretStore.mjs';
import { createSecretStore as createLocalStore } from '../providers/local/secretStore.mjs';
import { createWebhookUrl } from '../providers/aws/webhookUrl.mjs';
import { createSettings } from './settings.mjs';

const INSTALL_SECRETS = [{ secret: 'registry-token', variable: 'REGISTRY_TOKEN' }];
const SPECS = secretSpecs({ installSecrets: INSTALL_SECRETS });
const findSecret = (name) => SPECS.find((s) => s.name === name);

const PEM = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const LAMBDA_URL = 'https://abc.lambda-url.us-east-1.on.aws/';

test('checkValue trims one-line values and refuses anything else', () => {
  assert.equal(checkValue(findSecret('anthropic-api-key'), '  sk-ant-x\n'), 'sk-ant-x');
  assert.throws(() => checkValue(findSecret('anthropic-api-key'), 'two words'), /one line/);
  assert.throws(() => checkValue(findSecret('registry-token'), '   '), /empty/);
  assert.throws(() => checkValue(findSecret('registry-token'), 'x'.repeat(70_000)), /64 KB/);
  assert.throws(() => checkValue(findSecret('github-app-key'), 'not a key'), /not a PEM private key/);
  assert.ok(checkValue(findSecret('github-app-key'), PEM).startsWith('-----BEGIN RSA PRIVATE KEY-----'));
});

// A Secrets Manager kept in memory, behind the same CLI calls the console makes.
function fakeAws(values = {}) {
  const calls = [];
  const changed = {};
  const written = [];
  async function aws(args) {
    const id = args[args.indexOf('--secret-id') + 1];
    calls.push([args[1], id]);
    if (args[1] === 'get-function-url-config') return { FunctionUrl: LAMBDA_URL };
    // A secret with no value yet has no version stages at all, as the real CLI prints it.
    if (args[1] === 'list-secrets') {
      assert.deepEqual(args.slice(2), ['--filters', 'Key=name,Values=woodshed/']);
      return {
        SecretList: Object.keys(values).map((name) => ({
          Name: name, Description: `about ${name}`, LastChangedDate: changed[name] ?? '2026-10-20T10:00:00Z',
          SecretVersionsToStages: values[name] === null ? null : { v1: ['AWSCURRENT'] },
        })),
      };
    }
    if (!(id in values)) throw Object.assign(new Error('aws secretsmanager failed'), { stderr: 'An error occurred (ResourceNotFoundException)' });
    if (args[1] === 'get-secret-value') return { SecretString: values[id] };
    if (args[1] === 'put-secret-value') {
      // Read the way the CLI reads it: the file the argument names, which only this user may open.
      const url = args[args.indexOf('--secret-string') + 1];
      assert.match(url, /^file:\/\/\//, 'a value never goes in the arguments');
      const file = url.slice('file://'.length);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      values[id] = fs.readFileSync(file, 'utf8');
      written.push(file);
      changed[id] = '2026-10-22T10:00:00Z';
    }
    return null;
  }
  return { aws, calls, values, written };
}

function setup({ values, keyRefused = false, githubFails = false, githubOff = false } = {}) {
  const store = fakeAws({
    'woodshed/anthropic-api-key': 'sk-ant-old',
    'woodshed/registry-token': 'npm_x',
    'woodshed/github-app-key': PEM,
    'woodshed/github-webhook-secret': null,
    ...values,
  });
  const hookCalls = [];
  let key = PEM;
  const appApi = {
    async hookConfig() { return githubOff ? { active: false, url: '', contentType: '', insecureSsl: '' } : { active: true, url: '', contentType: 'json', insecureSsl: '0' }; },
    async app() { return { slug: 'woodshed-cloud', events: ['issues'] }; },
    async deliveries() { return [{ guid: 'g-1', statusCode: 202 }]; },
    async setHookConfig(fields) {
      if (githubOff) throw Object.assign(new Error('GitHub refused PATCH /app/hook/config: HTTP 404 Not Found'), { status: 404 });
      if (githubFails) throw new Error('GitHub refused PATCH /app/hook/config: HTTP 401 Bad credentials');
      hookCalls.push(fields);
    },
  };
  const settings = createSettings({
    config: { repo: 'o/r', installSecrets: INSTALL_SECRETS, githubApp: { appId: '1', installationId: '2' } },
    secrets: createSecretStore({ prefix: 'woodshed/', aws: store.aws, specs: SPECS }),
    appKey: { current: () => key, set: (pem) => { key = pem; } },
    appApi,
    webhookUrl: createWebhookUrl({ functionName: 'woodshed-webhooks', aws: store.aws }),
    checkKey: async () => { if (keyRefused) throw new Error('GitHub refused an installation token: HTTP 401'); },
  });
  return { settings, store, hookCalls, key: () => key };
}

test('the view lists every secret without a value, and the webhook as GitHub and the Lambda see it', async () => {
  const { settings } = setup();
  const view = await settings.view();
  assert.deepEqual(view.secrets.map((s) => [s.name, s.set, s.readable]), [
    ['anthropic-api-key', true, false], ['openai-api-key', false, false], ['gemini-api-key', false, false], ['registry-token', true, true],
    ['github-app-key', true, false], ['github-webhook-secret', false, true], ['github-app-client-secret', false, false],
    ['github-reviewer-app-key', false, false], ['slack-bot-token', false, false], ['slack-signing-secret', false, false], ['slack-client-secret', false, false], ['antigravity-oauth-client-secret', false, false],
  ]);
  assert.ok(!JSON.stringify(view).includes('sk-ant-old'));
  assert.equal(view.webhook.expectedUrl, 'https://abc.lambda-url.us-east-1.on.aws/github');
  assert.deepEqual(view.webhook.github.events, ['issues']);
});

test('a page load is one CLI call for the secrets, and the Lambda URL is read only once', async () => {
  const { settings, store } = setup();
  await settings.view();
  await settings.view();
  assert.deepEqual(store.calls.map(([call]) => call).sort(), ['get-function-url-config', 'list-secrets', 'list-secrets']);
});

test('GitHub\'s deliveries are read only once there is an App key', async () => {
  const { settings } = setup();
  assert.deepEqual(await settings.deliveries(), [{ guid: 'g-1', statusCode: 202 }]);
  const none = createSettings({
    config: { repo: 'o/r', installSecrets: INSTALL_SECRETS, githubApp: { appId: '1', installationId: '2' } },
    secrets: createSecretStore({ prefix: 'woodshed/', aws: async () => null, specs: SPECS }),
    appKey: { current: () => null, set() {} }, appApi: { deliveries: async () => assert.fail('no key, no call') }, webhookUrl: async () => null,
  });
  await assert.rejects(none.deliveries(), (err) => err.shown && /App key is not set/.test(err.message));
});

test('setting the webhook while it is switched off in GitHub says to switch it on', async () => {
  const { settings } = setup({ values: { 'woodshed/github-webhook-secret': 'stored' }, githubOff: true });
  await assert.rejects(settings.applyWebhook(), (err) => err.shown && /switched off: tick Active/.test(err.message));
  const view = await settings.view();
  assert.equal(view.webhook.github.active, false);
});

test('a secret Terraform has not made yet shows as missing', async () => {
  const { settings, store } = setup();
  delete store.values['woodshed/registry-token'];
  const token = (await settings.view()).secrets.find((s) => s.name === 'registry-token');
  assert.deepEqual([token.exists, token.set, token.changedAt], [false, false, null]);
});

test('a missing secret is creatable only on a store that makes it when first written', async () => {
  const { settings, store } = setup();
  delete store.values['woodshed/registry-token'];
  const rows = (await settings.view()).secrets;
  assert.ok(rows.every((s) => !s.creatable), 'AWS: Terraform makes each, so a missing one is not creatable');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-local-'));
  const local = createSettings({
    config: { repo: 'o/r', installSecrets: INSTALL_SECRETS, githubApp: { appId: '1', installationId: '2' } },
    secrets: createLocalStore({ dir, key: crypto.randomBytes(32), specs: SPECS }),
    appKey: { current: () => null, set() {} },
    appApi: { async hookConfig() { return {}; }, async app() { return {}; } },
    webhookUrl: async () => null,
  });
  const before = (await local.view()).secrets;
  assert.ok(before.every((s) => !s.exists && s.creatable));
  await local.replace('openai-api-key', 'sk-test-1');
  const after = (await local.view()).secrets.find((s) => s.name === 'openai-api-key');
  assert.deepEqual([after.exists, after.set, after.creatable], [true, true, false]);
});

test('Remove deletes a secret only where the store makes it again, never the GitHub App\'s own', async () => {
  // AWS: Terraform makes each secret, so a deleted one would have no Set until the next apply.
  const { settings, store } = setup();
  assert.ok((await settings.view()).secrets.every((s) => !s.removable));
  await assert.rejects(settings.remove('registry-token'), (err) => err.shown && /cannot make a secret again/.test(err.message));
  assert.ok(!store.calls.some(([call]) => call === 'delete-secret'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-remove-'));
  const local = createSettings({
    config: { repo: 'o/r', installSecrets: INSTALL_SECRETS, githubApp: { appId: '1', installationId: '2' } },
    secrets: createLocalStore({ dir, key: crypto.randomBytes(32), specs: SPECS }),
    appKey: { current: () => null, set() {} },
    appApi: { async hookConfig() { return {}; }, async app() { return {}; } },
    webhookUrl: async () => null,
  });
  await local.replace('registry-token', 'npm_x');
  await local.replace('openai-api-key', 'sk-test-1');
  await local.replace('github-app-client-secret', 'client-secret');
  await local.replace('github-reviewer-app-key', PEM);
  await local.replace('slack-bot-token', 'xoxb-1');
  await local.replace('slack-signing-secret', 'abcdef0123456789');
  const removable = (await local.view()).secrets.filter((s) => s.removable).map((s) => s.name);
  assert.deepEqual(removable, ['openai-api-key', 'registry-token'], 'set, and none of the Apps\' or Slack\'s: an unset one has nothing to remove');
  await assert.rejects(local.remove('github-app-client-secret'), (err) => err.shown && /GitHub App's own/.test(err.message));
  // GitHub shows the reviewer App's key once, and every review it submits reads it.
  await assert.rejects(local.remove('github-reviewer-app-key'), (err) => err.shown && /reviewer App's key, which GitHub shows only once/.test(err.message));
  assert.equal(await local.reveal('registry-token'), 'npm_x');
  for (const name of ['slack-bot-token', 'slack-signing-secret']) {
    await assert.rejects(local.remove(name), (err) => err.shown && /Disconnect it on Settings, Slack/.test(err.message), name);
  }
  const kept = (await local.view()).secrets.filter((s) => ['github-reviewer-app-key', 'slack-bot-token', 'slack-signing-secret'].includes(s.name));
  assert.deepEqual(kept.map((s) => [s.name, s.set]), [['github-reviewer-app-key', true], ['slack-bot-token', true], ['slack-signing-secret', true]], 'still there');
  await assert.rejects(local.remove('github-webhook-secret'), (err) => err.shown && /GitHub App's own/.test(err.message));
  await assert.rejects(local.remove('no-such-secret'), (err) => err.shown && /no secret called/.test(err.message));

  await local.remove('registry-token');
  const after = (await local.view()).secrets.find((s) => s.name === 'registry-token');
  assert.deepEqual([after.exists, after.set, after.creatable, after.removable], [false, false, true, false], 'gone, and Set brings it back');
  await assert.rejects(local.reveal('registry-token'), /no value yet/);
  await local.replace('registry-token', 'npm_y');
  assert.equal(await local.reveal('registry-token'), 'npm_y');
});

test('where the page chooses the store, Remove goes ahead only on the store the page showed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-remove-store-'));
  const store = createLocalStore({ dir, key: crypto.randomBytes(32), specs: SPECS });
  // As the dashboard's slot (providers/local/secretSlot.mjs) describes its choice; another tab can switch it.
  let choice = { kind: 'aws', prefix: 'team-a/' };
  const slot = { ...store, createsOnWrite: true, describe: () => ({ ...choice, dir: null, defaultPrefix: 'woodshed/' }) };
  const local = createSettings({
    config: { repo: 'o/r', installSecrets: INSTALL_SECRETS, githubApp: { appId: '1', installationId: '2' } },
    secrets: slot, appKey: { current: () => null, set() {} },
    appApi: { async hookConfig() { return {}; }, async app() { return {}; } }, webhookUrl: async () => null,
  });
  await local.replace('registry-token', 'npm_x');
  const changed = (err) => err.shown && /secrets manager was changed since this page loaded, so nothing was removed/.test(err.message);
  await assert.rejects(local.remove('registry-token'), changed, 'a request that names no store');
  choice = { kind: 'aws', prefix: 'team-b/' };
  await assert.rejects(local.remove('registry-token', { kind: 'aws', prefix: 'team-a/' }), changed, 'switched in another tab');
  await assert.rejects(local.remove('registry-token', { kind: 'local', prefix: null }), changed);
  assert.equal(await local.reveal('registry-token'), 'npm_x', 'nothing removed');
  await local.remove('registry-token', { kind: 'aws', prefix: 'team-b/' });
  await assert.rejects(local.reveal('registry-token'), /no value yet/);
});

test('a session secret can be shown; the Anthropic key and the App key cannot', async () => {
  const { settings, store } = setup();
  store.values['woodshed/registry-token'] = 'npm-x';
  assert.equal(await settings.reveal('registry-token'), 'npm-x');
  await assert.rejects(settings.reveal('anthropic-api-key'), (err) => err.shown && /write-only/.test(err.message));
  await assert.rejects(settings.reveal('github-app-key'), (err) => err.shown && /write-only/.test(err.message));
  await assert.rejects(settings.reveal('github-webhook-secret'), /no value yet/);
  await assert.rejects(settings.reveal('../other'), /no secret called/);
});

test('a new App key is kept only after GitHub accepts it, and is used at once', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const refused = setup({ keyRefused: true });
  await assert.rejects(refused.settings.replace('github-app-key', other), /old one is kept/);
  assert.equal(refused.store.values['woodshed/github-app-key'], PEM);
  assert.equal(refused.key(), PEM);

  const accepted = setup();
  await accepted.settings.replace('github-app-key', other);
  assert.equal(accepted.store.values['woodshed/github-app-key'], other.trim());
  assert.equal(accepted.key(), other.trim());
});

test('rotating the webhook secret stores it, then sets it on the GitHub App with the Lambda URL', async () => {
  const { settings, store, hookCalls } = setup();
  await settings.rotateWebhookSecret();
  const secret = store.values['woodshed/github-webhook-secret'];
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.deepEqual(hookCalls, [{ url: 'https://abc.lambda-url.us-east-1.on.aws/github', secret }]);
  await assert.rejects(settings.replace('github-webhook-secret', 'mine'), /rotate/);
});

test('a value reaches the CLI in a file only the console can read, gone once the CLI is done', async () => {
  const { settings, store } = setup();
  await settings.replace('anthropic-api-key', 'sk-ant-new');
  assert.equal(store.values['woodshed/anthropic-api-key'], 'sk-ant-new');
  assert.equal(store.written.length, 1);
  assert.equal(fs.existsSync(store.written[0]), false);
});

test('when GitHub refuses the new webhook secret, the page says it is saved and to set it again', async () => {
  const { settings, store } = setup({ githubFails: true });
  await assert.rejects(settings.rotateWebhookSecret(), (err) => err.shown && /saved, but GitHub refused it/.test(err.message));
  assert.match(store.values['woodshed/github-webhook-secret'], /^[0-9a-f]{64}$/);
});

test('a payload URL must be https', async () => {
  const { settings, hookCalls } = setup();
  await assert.rejects(settings.setWebhookUrl('http://example.com/github'), /https/);
  await assert.rejects(settings.setWebhookUrl('nope'), /not a URL/);
  await settings.setWebhookUrl('https://example.com/github');
  assert.deepEqual(hookCalls, [{ url: 'https://example.com/github' }]);
});

test('a person\'s secret is created on its first save, and deleted at once, with no value on a command line', async () => {
  const calls = [];
  const existing = new Set();
  const aws = async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    const id = args[args.indexOf(args.includes('--name') ? '--name' : '--secret-id') + 1];
    const file = args[args.indexOf('--secret-string') + 1];
    if (args.includes('--secret-string')) assert.match(file, /^file:\/\//, 'the value goes through a file');
    if (args[1] === 'put-secret-value' && !existing.has(id)) throw Object.assign(new Error('failed'), { stderr: 'ResourceNotFoundException' });
    if (args[1] === 'create-secret') existing.add(id);
    if (args[1] === 'delete-secret') {
      assert.ok(args.includes('--force-delete-without-recovery'));
      if (!existing.delete(id)) throw Object.assign(new Error('failed'), { stderr: 'ResourceNotFoundException' });
    }
    return {};
  };
  const secrets = createSecretStore({ prefix: 'woodshed/', aws, specs: SPECS });
  await secrets.save('users/joel/claude-token', 'sk-ant-1', 'Joel’s');
  await secrets.save('users/joel/claude-token', 'sk-ant-2', 'Joel’s');
  await secrets.remove('users/joel/claude-token');
  await secrets.remove('users/joel/claude-token');
  assert.deepEqual(calls, [
    'secretsmanager put-secret-value', 'secretsmanager create-secret', 'secretsmanager put-secret-value',
    'secretsmanager delete-secret', 'secretsmanager delete-secret',
  ]);
  assert.ok(!calls.join(' ').includes('sk-ant'));
});

test('a secret the console makes is named and tagged after the installation\'s prefix, as Terraform tags its own', async () => {
  const created = [];
  const aws = async (args) => {
    if (args[1] === 'put-secret-value') throw Object.assign(new Error('failed'), { stderr: 'ResourceNotFoundException' });
    if (args[1] === 'create-secret') created.push(args);
    return {};
  };
  await createSecretStore({ prefix: 'woodshed/', aws, specs: SPECS }).save('users/joel/claude-token', 'sk-ant-1', 'Joel’s');
  const [args] = created;
  assert.equal(args[args.indexOf('--name') + 1], 'woodshed/users/joel/claude-token');
  assert.equal(args[args.indexOf('--tags') + 1], 'Key=project,Value=woodshed');
});

test('the Secrets page lists one secret for each install secret the installation names, and none for an env file', () => {
  const names = (opts) => secretSpecs(opts).map((s) => s.name);
  assert.deepEqual(names({ installSecrets: INSTALL_SECRETS }).slice(0, 4), ['anthropic-api-key', 'openai-api-key', 'gemini-api-key', 'registry-token']);
  assert.ok(!names().includes('registry-token'), 'no install secret the installation does not name');
  assert.ok(!secretSpecs({ installSecrets: INSTALL_SECRETS }).some((s) => s.kind === 'env'), 'the env files are Repo settings, not secrets');
  assert.deepEqual(secretSpecs({ installSecrets: INSTALL_SECRETS }).find((s) => s.name === 'registry-token'), { name: 'registry-token', group: 'session', kind: 'line', readable: true });
});

test('an env file\'s old Terraform secret left in the store is not listed, and cannot be set', async () => {
  const { settings, store } = setup({ values: { 'woodshed/api-env': 'A=1\n' } });
  const view = await settings.view();
  assert.equal(view.secrets.find((s) => s.name === 'api-env'), undefined);
  await assert.rejects(settings.replace('api-env', 'B=2\n'), (err) => err.shown && /no secret called api-env/.test(err.message));
  assert.equal(store.values['woodshed/api-env'], 'A=1\n');
});
