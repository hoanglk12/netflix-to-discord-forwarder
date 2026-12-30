import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';

const TOKEN = 'test-token-0123456789abcdef';
const CODE = '482913';
const CTA_URL = 'https://www.netflix.com/account/update-primary-location?nftoken=secret-link';
const WEBHOOK = 'https://discord.com/api/webhooks/1111111111/webhook-secret';
const REDIS_URL = 'https://redis.test';
const PRODUCTION_ORIGIN = 'https://forwarder.example';

const WEBHOOKS_KEY = 'netflix-forwarder:webhook-urls';
const CHECKPOINT_KEY = 'netflix-forwarder:checkpoint-state';
const LOGS_KEY = 'netflix-forwarder:logs';

// Set before the app is imported: src/config.js loads .env, which does not
// override variables that already exist.
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'forwarder-auth-'));
Object.assign(process.env, {
  VERCEL: '1',
  API_AUTH_TOKEN: TOKEN,
  UPSTASH_REDIS_REST_URL: REDIS_URL,
  UPSTASH_REDIS_REST_TOKEN: 'redis-token',
  UPSTASH_DISABLE_TELEMETRY: '1',
  DISCORD_WEBHOOK_URL: WEBHOOK,
  GMAIL_TOKEN_JSON_BASE64: Buffer.from(JSON.stringify({
    access_token: 'gmail-access-token',
    expiry_date: Date.now() + 3600000,
  })).toString('base64'),
  CHECKPOINT_PATH: path.join(tempDir, 'checkpoint.json'),
  LOG_FILE_PATH: path.join(tempDir, 'app.log'),
});

const { google } = await import('googleapis');
const { app } = await import('../src/app.js');
const { hasValidApiToken } = await import('../src/api-auth.js');
const { uiApp } = await import('../src/ui-app.js');

// One request per route and method that succeeds once it is authorized.
const ROUTES = [
  { method: 'GET', path: '/api/snapshot' },
  { method: 'GET', path: '/api/checkpoint' },
  { method: 'GET', path: '/api/config' },
  { method: 'GET', path: '/api/logs' },
  { method: 'GET', path: '/api/status' },
  { method: 'POST', path: '/api/config', body: { action: 'test', index: 0 } },
  { method: 'POST', path: '/api/run' },
  { method: 'POST', path: '/api/delete-messages' },
];

const BAD_CREDENTIALS = {
  'no header': undefined,
  'wrong token': 'Bearer wrong-token',
  'token prefix': `Bearer ${TOKEN.slice(0, -1)}`,
  'token with a suffix': `Bearer ${TOKEN}x`,
  'empty bearer token': 'Bearer ',
  'missing scheme': TOKEN,
  'wrong scheme': `Basic ${TOKEN}`,
};

const redis = new Map();
let outboundCalls = [];
const realFetch = globalThis.fetch;

function runRedisCommand([name, key, ...args]) {
  switch (name.toLowerCase()) {
    case 'get': return redis.get(key) ?? null;
    case 'set': redis.set(key, args[0]); return 'OK';
    case 'del': return redis.delete(key) ? 1 : 0;
    case 'lrange': return redis.get(key) ?? [];
    case 'lpush': redis.set(key, [args[0], ...(redis.get(key) ?? [])]); return redis.get(key).length;
    case 'ltrim': return 'OK';
    default: throw new Error(`Unexpected Redis command: ${name}`);
  }
}

// @upstash/redis asks for base64-encoded strings.
function encodeRedis(value) {
  if (Array.isArray(value)) return value.map(encodeRedis);
  return typeof value === 'string' && value !== 'OK' ? Buffer.from(value).toString('base64') : value;
}

async function fakeFetch(input, init = {}) {
  const url = String(input);
  outboundCalls.push(`${init.method ?? 'GET'} ${url}`);
  if (url.startsWith(REDIS_URL)) {
    const command = JSON.parse(init.body);
    const run = (entry) => ({ result: encodeRedis(runRedisCommand(entry)) });
    return Response.json(url.endsWith('/pipeline') ? command.map(run) : run(command));
  }
  if (url.startsWith(WEBHOOK)) return Response.json({ id: 'discord-message' });
  throw new Error(`Unexpected network call: ${url}`);
}

before(() => {
  globalThis.fetch = fakeFetch;
  google.options({
    adapter: async (options) => {
      outboundCalls.push(`${options.method} ${options.url}`);
      return { config: options, data: { messages: [] }, status: 200, statusText: 'OK', headers: new Headers() };
    },
  });
});

after(async () => {
  globalThis.fetch = realFetch;
  await fs.rm(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.VERCEL = '1';
  process.env.API_AUTH_TOKEN = TOKEN;
  outboundCalls = [];
  redis.clear();
  redis.set(WEBHOOKS_KEY, JSON.stringify([WEBHOOK]));
  redis.set(LOGS_KEY, ['2026-12-30 10:00:00.000 INFO Seeded']);
  redis.set(CHECKPOINT_KEY, JSON.stringify({
    version: 2,
    day: '2026-12-30',
    lastSentDiscordMessages: [],
    windowMessages: [{ id: 'm1', extractedCode: CODE, ctaUrl: CTA_URL }],
  }));
});

async function callHono(route, authorization) {
  const res = await app.request(`${PRODUCTION_ORIGIN}${route.path}`, {
    method: route.method,
    headers: {
      host: 'forwarder.example',
      ...(authorization === undefined ? {} : { authorization }),
      ...(route.body ? { 'content-type': 'application/json' } : {}),
    },
    body: route.body && JSON.stringify(route.body),
  });
  return { status: res.status, challenge: res.headers.get('www-authenticate'), text: await res.text() };
}

async function callVercel(route, authorization) {
  const { default: handler } = await import(`..${route.path}.js`);
  const headers = {};
  let text = '';
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(chunk) { text = chunk; },
  };
  await handler({
    method: route.method,
    headers: { host: 'forwarder.example', ...(authorization === undefined ? {} : { authorization }) },
    body: route.body,
  }, res);
  return { status: res.statusCode, challenge: headers['www-authenticate'] ?? null, text };
}

const ENTRY_POINTS = { 'src/app.js': callHono, 'api/*.js': callVercel };

function assertRejected(response, label) {
  assert.equal(response.status, 401, label);
  assert.equal(response.challenge, 'Bearer', label);
  assert.deepEqual(JSON.parse(response.text), { error: 'Unauthorized' }, label);
  assert.deepEqual(outboundCalls, [], `${label} reached Redis, Gmail or Discord`);
}

test('the route table covers every API route in both entry points', async () => {
  const table = [...new Set(ROUTES.map((route) => `${route.method} ${route.path}`))].sort();
  const hono = app.routes
    .filter((route) => route.path.startsWith('/api/') && route.method !== 'ALL')
    .map((route) => `${route.method} ${route.path}`);
  assert.deepEqual([...new Set(hono)].sort(), table);

  const files = (await fs.readdir(new URL('../api/', import.meta.url))).sort();
  const expectedFiles = [...new Set(ROUTES.map((route) => `${path.basename(route.path)}.js`))].sort();
  assert.deepEqual(files, expectedFiles);
});

for (const [entryPoint, call] of Object.entries(ENTRY_POINTS)) {
  for (const route of ROUTES) {
    const name = `${entryPoint} ${route.method} ${route.path}`;

    test(`${name} answers 401 to missing or wrong credentials`, async () => {
      for (const [label, authorization] of Object.entries(BAD_CREDENTIALS)) {
        assertRejected(await call(route, authorization), label);
      }
    });

    test(`${name} answers 401 to everyone when API_AUTH_TOKEN is unset or blank`, async (t) => {
      t.mock.method(console, 'error', () => {});
      for (const configured of [undefined, '', '   ']) {
        if (configured === undefined) delete process.env.API_AUTH_TOKEN;
        else process.env.API_AUTH_TOKEN = configured;
        for (const authorization of [undefined, 'Bearer ', 'Bearer undefined', `Bearer ${TOKEN}`]) {
          assertRejected(await call(route, authorization), `${configured} / ${authorization}`);
        }
      }
    });

    test(`${name} answers 200 to the right token`, async () => {
      const response = await call(route, `Bearer ${TOKEN}`);
      assert.equal(response.status, 200, response.text);
    });
  }

  test(`${entryPoint} returns codes and links only to authorized callers`, async () => {
    for (const routePath of ['/api/snapshot', '/api/checkpoint']) {
      const route = { method: 'GET', path: routePath };
      const denied = await call(route);
      assert.equal(denied.text.includes(CODE) || denied.text.includes(CTA_URL), false, routePath);

      const body = JSON.parse((await call(route, `Bearer ${TOKEN}`)).text);
      const [message] = (body.checkpoint ?? body).windowMessages;
      assert.equal(message.extractedCode, CODE, routePath);
      assert.equal(message.ctaUrl, CTA_URL, routePath);
    }
  });

  test(`${entryPoint} does not register a webhook for a caller without Origin or token`, async () => {
    const route = {
      method: 'POST',
      path: '/api/config',
      body: { action: 'add', webhookUrl: 'https://attacker.example/hook' },
    };
    assertRejected(await call(route), 'add webhook');
    assert.equal(redis.get(WEBHOOKS_KEY), JSON.stringify([WEBHOOK]));
  });
}

test('Vercel functions require the token even when VERCEL is not exposed', async () => {
  delete process.env.VERCEL;
  for (const route of ROUTES) assertRejected(await callVercel(route), route.path);
});

test('the Hono app requires the token on a public host when VERCEL is not exposed', async () => {
  delete process.env.VERCEL;
  for (const route of ROUTES) assertRejected(await callHono(route), route.path);
});

test('a loopback Host header does not skip the token on Vercel', async () => {
  const res = await app.request('http://localhost:3000/api/checkpoint', { headers: { host: 'localhost:3000' } });
  assert.equal(res.status, 401);
});

test('the local dashboard needs no token, even when one is configured', async () => {
  delete process.env.VERCEL;
  for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
    const res = await uiApp.request('/api/snapshot', { headers: { host } });
    assert.equal(res.status, 200, host);
  }
});

test('token check ignores scheme case and whitespace around the configured value', () => {
  process.env.API_AUTH_TOKEN = `${TOKEN}\n`;
  assert.equal(hasValidApiToken(`bearer ${TOKEN}`), true);
  assert.equal(hasValidApiToken([`Bearer ${TOKEN}`]), false);
});
