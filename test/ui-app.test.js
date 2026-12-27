import assert from 'node:assert/strict';
import test from 'node:test';
import { uiApp } from '../src/ui-app.js';

// An unknown action is rejected before any state changes, so a 400 proves the
// request reached the handler without touching config or the network.
function postConfig(host) {
  return uiApp.request('/api/config', {
    method: 'POST',
    headers: { host, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'noop' }),
  });
}

test('local server rejects API reads addressed to a non-loopback host', async () => {
  for (const path of ['/api/config', '/api/logs', '/api/snapshot', '/api/checkpoint', '/api/status']) {
    const res = await uiApp.request(path, { headers: { host: 'attacker.example:3000' } });
    assert.equal(res.status, 403, path);
    assert.deepEqual(await res.json(), { error: 'Host not allowed' });
  }
});

test('local server rejects API writes addressed to a non-loopback host', async () => {
  const res = await postConfig('attacker.example:3000');
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Host not allowed' });
});

test('local server still serves the API on loopback hosts', async () => {
  for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
    const read = await uiApp.request('/api/status', { headers: { host } });
    assert.equal(read.status, 200, host);
    assert.equal((await postConfig(host)).status, 400, host);
  }
});

test('local server keeps the cross-origin write guard', async () => {
  const res = await uiApp.request('/api/config', {
    method: 'POST',
    headers: { host: 'localhost:3000', origin: 'https://attacker.example' },
    body: JSON.stringify({ action: 'noop' }),
  });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Cross-origin request rejected' });
});
