import { withApiAuth } from '../src/api-auth.js';
import { getConfigView, addWebhookUrl, removeWebhookUrl, testWebhookByIndex } from '../src/api-service.js';
import { isCrossOriginWrite } from '../src/request-guard.js';

export default withApiAuth(async function handler(req, res) {
  if (isCrossOriginWrite(req)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Cross-origin request rejected' }));
    return;
  }

  if (req.method === 'GET') {
    try {
      const data = await getConfigView();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
      return;
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: error.message }));
      return;
    }
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const { action } = body;

      let result;
      if (action === 'add') {
        result = await addWebhookUrl(body.webhookUrl?.trim());
      } else if (action === 'remove') {
        result = await removeWebhookUrl(Number(body.index));
      } else if (action === 'test') {
        result = await testWebhookByIndex(Number(body.index));
      } else {
        result = { status: 400, data: { error: 'Invalid action. Use "add", "remove", or "test".' } };
      }

      res.statusCode = result.status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result.data));
      return;
    } catch (error) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: error.message }));
      return;
    }
  }

  res.statusCode = 405;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: 'Method not allowed' }));
});
