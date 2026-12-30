import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildZaloText,
  isRejectedZaloMessage,
  isRetriableZaloError,
  isZaloBotFailure,
  postToZalo,
  waitForZaloChat,
} from '../src/zalo.js';

const TOKEN = '123:secret';

function sampleMessage(overrides = {}) {
  return {
    id: 'm1',
    subject: 'Your temporary access code',
    internalDate: Date.UTC(2026, 3, 7, 10, 5),
    body: 'Enter this code on your TV.',
    permalink: 'https://mail.google.com/mail/u/0/#inbox/m1',
    category: 'household',
    extractedCode: '739201',
    ctaUrl: 'https://www.netflix.com/account/travel/verify?nftoken=a_b*c&x=1',
    ctaLabel: 'Get Code',
    ...overrides,
  };
}

function stubFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options.method, body: JSON.parse(options.body) });
    return handler(calls.length);
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

test('puts the code and the raw link before the preview', () => {
  assert.equal(buildZaloText(sampleMessage()), [
    'Your temporary access code',
    'Code: 739201',
    'Get Code:',
    'https://www.netflix.com/account/travel/verify?nftoken=a_b*c&x=1',
    'Received: 07/04/2026, 17:05 (GMT+7)',
    '',
    'Enter this code on your TV.',
  ].join('\n'));
});

test('links to Gmail when the email has no code or action link', () => {
  const text = buildZaloText(sampleMessage({ extractedCode: null, ctaUrl: null, ctaLabel: null, internalDate: 0, body: '', snippet: '' }));

  assert.equal(text, 'Your temporary access code\nOpen in Gmail:\nhttps://mail.google.com/mail/u/0/#inbox/m1');
});

test('stays within 2000 characters without cutting the code or link', () => {
  const ctaUrl = `https://www.netflix.com/verify?nftoken=${'a'.repeat(1700)}`;
  const text = buildZaloText(sampleMessage({ subject: 's'.repeat(900), body: 'b'.repeat(9000), ctaUrl }));

  assert.ok(text.length <= 2000, String(text.length));
  assert.ok(text.includes('Code: 739201'));
  assert.ok(text.includes(`${ctaUrl}\n`));
});

test('falls back to the Gmail link when the action link does not fit', () => {
  const text = buildZaloText(sampleMessage({ ctaUrl: `https://www.netflix.com/${'a'.repeat(2500)}` }));

  assert.ok(text.length <= 2000);
  assert.ok(text.includes('Code: 739201'));
  assert.ok(text.includes('https://mail.google.com/mail/u/0/#inbox/m1'));
  assert.equal(text.includes('netflix.com/aaa'), false);
});

test('does not leave half an emoji when the preview is cut', () => {
  assert.equal(buildZaloText(sampleMessage({ body: `${'x'.repeat(498)}${'🎬'.repeat(10)}` })).isWellFormed(), true);
});

test('posts the text to the chat and returns the message id', async (t) => {
  const calls = stubFetch(t, () => Response.json({ ok: true, result: { message_id: 'z1', date: 1 }, error_code: 0 }));

  assert.deepEqual(await postToZalo(TOKEN, 'chat-1', 'hi'), { messageId: 'z1' });
  assert.deepEqual(calls, [{
    url: 'https://bot-api.zaloplatforms.com/bot123:secret/sendMessage',
    method: 'POST',
    body: { chat_id: 'chat-1', text: 'hi' },
  }]);
});

test('treats HTTP 200 with ok:false as a failure', async (t) => {
  stubFetch(t, () => Response.json({ ok: false, error_code: 422, description: 'not allowed' }));

  await assert.rejects(postToZalo(TOKEN, 'chat-1', 'hi'), { code: 422, message: /422 not allowed/ });
});

test('uses the HTTP status when the body is not JSON', async (t) => {
  stubFetch(t, () => new Response('<html>', { status: 502 }));

  await assert.rejects(postToZalo(TOKEN, 'chat-1', 'hi'), { code: 502 });
});

test('never puts the token in an error', async (t) => {
  const failures = [
    () => { throw new TypeError(`fetch failed: https://bot-api.zaloplatforms.com/bot${TOKEN}/sendMessage`); },
    () => Response.json({ ok: false, error_code: 401, description: `invalid token ${TOKEN}` }),
  ];
  stubFetch(t, (call) => failures[call - 1]());

  for (const code of ['NETWORK', 401]) {
    const error = await postToZalo(TOKEN, 'chat-1', 'hi').then(() => null, (reason) => reason);
    assert.equal(error.code, code);
    assert.equal(`${error.stack}${error.cause ?? ''}`.includes('secret'), false);
  }
});

test('rejects a missing or malformed token without calling Zalo', async (t) => {
  const calls = stubFetch(t, () => Response.json({ ok: true }));

  for (const token of [null, '', 'no-colon', '1:a/../../x', '1\u0000:\u0000a']) {
    await assert.rejects(postToZalo(token, 'chat-1', 'hi'), { code: 'CONFIG' });
  }
  assert.equal(calls.length, 0);
});

test('classifies errors by what they affect', () => {
  const classify = (code) => [isRetriableZaloError, isRejectedZaloMessage, isZaloBotFailure].map((is) => is({ code }));

  assert.deepEqual(classify(503), [true, false, true]);
  assert.deepEqual(classify(429), [false, false, true]);
  assert.deepEqual(classify('NETWORK'), [false, false, true]);
  assert.deepEqual(classify(423), [false, true, false]);
  assert.deepEqual(classify(422), [false, false, false]);
});

test('waits through empty polls until a chat writes to the bot', async (t) => {
  const responses = [
    () => Response.json({ ok: false, error_code: 408, description: 'Request timeout' }),
    () => Response.json({
      ok: true,
      result: { event_name: 'message.text.received', message: { from: { display_name: 'Ted' }, chat: { id: 'chat-1', chat_type: 'PRIVATE' } } },
    }),
  ];
  const calls = stubFetch(t, (call) => responses[call - 1]());

  assert.deepEqual(await waitForZaloChat(TOKEN), { id: 'chat-1', type: 'PRIVATE', name: 'Ted' });
  assert.equal(calls.length, 2);
});

test('returns null when nobody writes, and passes other errors on', async (t) => {
  let code = 408;
  stubFetch(t, () => Response.json({ ok: false, error_code: code, description: 'x' }));

  assert.equal(await waitForZaloChat(TOKEN, { attempts: 2 }), null);
  code = 401;
  await assert.rejects(waitForZaloChat(TOKEN), { code: 401 });
});
