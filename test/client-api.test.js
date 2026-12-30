import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { apiFetch, setApiToken, UnauthorizedError } from '../src/client/api.js';

const realFetch = globalThis.fetch;
let requests;

function respondWith(...responders) {
  globalThis.fetch = async (path, options) => {
    requests.push({ path, options });
    return responders[Math.min(requests.length, responders.length) - 1]();
  };
}

const status = (code) => () => new Response('{}', { status: code });

beforeEach(() => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  };
  requests = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.sessionStorage;
});

test('sends the stored token and keeps the caller options', async () => {
  respondWith(status(200));
  setApiToken('abc');
  await apiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

  const [{ path, options }] = requests;
  assert.equal(path, '/api/config');
  assert.equal(options.method, 'POST');
  assert.equal(options.body, '{}');
  assert.equal(options.headers.get('authorization'), 'Bearer abc');
  assert.equal(options.headers.get('content-type'), 'application/json');
});

test('sends no Authorization header without a token', async () => {
  respondWith(status(200));
  await apiFetch('/api/snapshot');
  assert.equal(requests[0].options.headers.has('authorization'), false);
});

test('reports whether a 401 means a missing or a rejected token', async () => {
  respondWith(status(401));
  await assert.rejects(apiFetch('/api/snapshot'), (err) => err instanceof UnauthorizedError && err.rejected === false);
  setApiToken('wrong');
  await assert.rejects(apiFetch('/api/snapshot'), (err) => err instanceof UnauthorizedError && err.rejected === true);
});

test('retries with the new token when it changed while the request was in flight', async () => {
  respondWith(() => {
    setApiToken('new');
    return new Response('{}', { status: 401 });
  }, status(200));
  setApiToken('old');

  assert.equal((await apiFetch('/api/snapshot')).status, 200);
  assert.deepEqual(requests.map((r) => r.options.headers.get('authorization')), ['Bearer old', 'Bearer new']);
});

test('passes other error responses through', async () => {
  respondWith(status(500));
  assert.equal((await apiFetch('/api/snapshot')).status, 500);
});
