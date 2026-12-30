import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const serverPath = fileURLToPath(new URL('../src/ui-server.js', import.meta.url));

async function findFreePort() {
  const server = net.createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

function getStatus(address, port) {
  return new Promise((resolve, reject) => {
    http.get({
      host: address,
      port,
      path: '/api/status',
      headers: { host: `localhost:${port}` },
      agent: false,
      timeout: 5000,
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('timeout', function onTimeout() {
      this.destroy(new Error('timed out'));
    }).on('error', reject);
  });
}

test('local server is unreachable from the network, even with a loopback Host header', async (t) => {
  const port = await findFreePort();
  const env = { ...process.env, UI_PORT: String(port) };
  delete env.VERCEL;
  const child = spawn(process.execPath, [serverPath], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());

  // The server prints its URL once it is listening.
  await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code]) => { throw new Error(`server exited with code ${code}`); }),
  ]);

  assert.equal(await getStatus('127.0.0.1', port), 200);
  assert.equal(await getStatus('localhost', port), 200);

  const lanAddress = Object.values(os.networkInterfaces()).flat()
    .find((entry) => entry.family === 'IPv4' && !entry.internal)?.address;
  if (!lanAddress) {
    t.diagnostic('no network interface; skipped the remote-address check');
    return;
  }
  await assert.rejects(getStatus(lanAddress, port), { code: 'ECONNREFUSED' });
});
