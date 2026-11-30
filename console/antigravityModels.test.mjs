import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAntigravityModels, modelsFrom, BUILT_IN } from './antigravityModels.mjs';

const body = { models: [
  { name: 'models/gemini-3-flash', displayName: 'Gemini 3 Flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.1-pro', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
  { name: 'models/gemini-3-pro-image', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemma-3', supportedGenerationMethods: ['generateContent'] },
] };

test('lists coding Gemini models, newest first, with no embeddings, images or other families', () => {
  assert.deepEqual(modelsFrom(body).map((m) => m.slug), ['gemini-4-neon', 'gemini-3.1-pro', 'gemini-3-flash']);
});

test('reads with the team key, and falls back to the built-in list with none or on failure', async () => {
  const seen = [];
  const ok = createAntigravityModels({ teamKey: async () => 'k', fetch: async (u, o) => { seen.push(o.headers['x-goog-api-key']); return new Response(JSON.stringify(body)); } });
  assert.equal((await ok.list()).models[0].slug, 'gemini-4-neon');
  assert.deepEqual(seen, ['k']);
  const none = await createAntigravityModels({ teamKey: async () => null }).list();
  assert.equal(none.source, 'built-in');
  assert.deepEqual(none.models, BUILT_IN);
  const bad = await createAntigravityModels({ teamKey: async () => 'k', fetch: async () => new Response('', { status: 403 }) }).list();
  assert.match(bad.note, /403/);
});
