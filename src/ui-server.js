import { serve } from '@hono/node-server';
import { uiApp } from './ui-app.js';

const UI_PORT = Number(process.env.UI_PORT) || 3000;

serve({
  fetch: uiApp.fetch,
  port: UI_PORT,
}, (info) => {
  console.log(`Unified Hono UI Server running at http://localhost:${info.port}`);
});
