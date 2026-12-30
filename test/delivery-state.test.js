import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deleteAllSentMessages } from '../src/api-service.js';
import { createEmptyState, loadCheckpoint, saveCheckpoint } from '../src/checkpoint.js';

const WEBHOOK = 'https://discord.com/api/webhooks/111/token-a';

function setup(t, env, fetchStub) {
  const saved = Object.keys(env).map((key) => [key, process.env[key]]);
  const originalFetch = globalThis.fetch;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = fetchStub;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('deleting Discord posts keeps what a run recorded in the meantime', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'delivery-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'checkpoint.json');
  const post = (messageId) => ({ webhookUrl: WEBHOOK, messageId });
  const state = { ...createEmptyState(), lastSentDiscordMessages: [post('old')], deliveredByDestination: { 'zalo:x': ['a'] } };
  await saveCheckpoint(file, state);

  setup(t, {
    VERCEL: undefined,
    CHECKPOINT_PATH: file,
    LOG_FILE_PATH: path.join(dir, 'app.log'),
    DISCORD_WEBHOOK_URL: WEBHOOK,
  }, async () => {
    await saveCheckpoint(file, {
      ...state,
      lastSentDiscordMessages: [post('old'), post('new')],
      deliveredByDestination: { 'zalo:x': ['a', 'b'] },
    });
    return new Response(null, { status: 204 });
  });

  assert.equal((await deleteAllSentMessages()).data.deleted, 1);

  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(saved.lastSentDiscordMessages, [post('new')]);
  assert.deepEqual(saved.deliveredByDestination, { 'zalo:x': ['a', 'b'] });
});

test('Redis errors are reported instead of being treated as an empty or saved checkpoint', async (t) => {
  setup(t, {
    VERCEL: '1',
    KV_REST_API_URL: 'https://redis.example',
    KV_REST_API_TOKEN: 'x',
    UPSTASH_REDIS_REST_URL: undefined,
    UPSTASH_REDIS_REST_TOKEN: undefined,
  }, async () => Response.json({ error: 'quota exceeded' }, { status: 400 }));

  await assert.rejects(loadCheckpoint('unused', 250, { fresh: true }), /Failed to load checkpoint/);

  const state = { ...createEmptyState(), lastSentDiscordMessages: [{ webhookUrl: WEBHOOK, messageId: 'm' }] };
  const error = await saveCheckpoint('unused', state).then(() => null, (reason) => reason);
  assert.match(error.message, /Failed to save checkpoint/);
  assert.equal(`${error.stack}${error.cause ?? ''}`.includes('token-a'), false);
});
