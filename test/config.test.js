import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

const KEYS = ['DISCORD_WEBHOOK_URL', 'ZALO_BOT_TOKEN', 'ZALO_BOT_TOKEN_PATH', 'ZALO_CHAT_IDS'];

function withEnv(t, values) {
  const saved = KEYS.map((key) => [key, process.env[key]]);
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('Zalo is off by default and Discord stays required', (t) => {
  withEnv(t, {});

  assert.throws(() => loadConfig(), /DISCORD_WEBHOOK_URL/);
  assert.deepEqual(loadConfig({ requireWebhook: false }).zaloChatIds, []);
});

test('Zalo chats alone are enough to run, without blanks or repeats', (t) => {
  withEnv(t, { ZALO_BOT_TOKEN: ' 1:abc ', ZALO_CHAT_IDS: 'x, y,,x ' });

  const config = loadConfig();
  assert.equal(config.zaloBotToken, '1:abc');
  assert.deepEqual(config.zaloChatIds, ['x', 'y']);
  assert.deepEqual(config.discordWebhookUrls, []);
});

test('reads the token from a file saved with a BOM and a newline', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'config-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'token.txt');
  await fs.writeFile(file, '\uFEFF1:abc\r\n');

  withEnv(t, { ZALO_BOT_TOKEN_PATH: file, ZALO_CHAT_IDS: 'x' });
  assert.equal(loadConfig().zaloBotToken, '1:abc');

  process.env.ZALO_BOT_TOKEN_PATH = path.join(dir, 'missing.txt');
  assert.equal(loadConfig().zaloBotToken, null);
});
