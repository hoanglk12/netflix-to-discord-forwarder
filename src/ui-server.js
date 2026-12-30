import { serve } from '@hono/node-server';
import { uiApp } from './ui-app.js';

const UI_PORT = Number(process.env.UI_PORT) || 3000;

// Listen on loopback only. The Host check in ui-app.js stops DNS rebinding, but
// another device on the network could send a loopback Host header itself.
serve({
  fetch: uiApp.fetch,
  hostname: '127.0.0.1',
  port: UI_PORT,
}, (info) => {
  console.log(`Unified Hono UI Server running at http://localhost:${info.port}`);
});
