import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  runPollCycle,
  selectLatestMatchingMessages,
  selectLatestMatchingMessagesForRun,
  selectUndeliveredMessages,
} from '../src/poller.js';

function gmailMessage(id) {
  return {
    id,
    threadId: `thread-${id}`,
    internalDate: '1712486400000',
    snippet: `Netflix message ${id}`,
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'Netflix <info@mailer.netflix.com>' },
        { name: 'Subject', value: `Message ${id}` },
      ],
      body: { data: Buffer.from(`Body ${id}`, 'utf8').toString('base64url') },
    },
  };
}

function createFakeGmail(inbox) {
  return {
    users: {
      messages: {
        list: async () => ({ data: { messages: inbox.current.map(({ id }) => ({ id })) } }),
        get: async ({ id }) => ({ data: inbox.current.find((message) => message.id === id) }),
      },
    },
  };
}

test('selects the latest five messages whose sender contains the configured domain', () => {
  const messages = [
    { id: '1', from: 'Netflix <a@mailer.netflix.com>', internalDate: 1 },
    { id: '2', from: 'Other <a@example.com>', internalDate: 2 },
    { id: '3', from: 'Netflix <b@mailer.netflix.com>', internalDate: 3 },
    { id: '4', from: 'Netflix <c@mailer.netflix.com>', internalDate: 4 },
    { id: '5', from: 'Netflix <d@mailer.netflix.com>', internalDate: 5 },
    { id: '6', from: 'Netflix <e@mailer.netflix.com>', internalDate: 6 },
    { id: '7', from: 'Netflix <f@mailer.netflix.com>', internalDate: 7 },
  ];

  const selected = selectLatestMatchingMessages(messages, {
    gmailSenderFilter: 'netflix.com',
    forwardLatestCount: 5,
  });

  assert.deepEqual(selected.map((message) => message.id), ['3', '4', '5', '6', '7']);
});

test('selects latest five messages as of run time in once mode', () => {
  const messages = [
    { id: '1', from: 'Netflix <a@mailer.netflix.com>', internalDate: 1 },
    { id: '2', from: 'Netflix <b@mailer.netflix.com>', internalDate: 2 },
    { id: '3', from: 'Netflix <c@mailer.netflix.com>', internalDate: 3 },
    { id: '4', from: 'Netflix <d@mailer.netflix.com>', internalDate: 4 },
    { id: '5', from: 'Netflix <e@mailer.netflix.com>', internalDate: 5 },
    { id: '6', from: 'Netflix <f@mailer.netflix.com>', internalDate: 6 },
    { id: '7', from: 'Netflix <g@mailer.netflix.com>', internalDate: 7 },
  ];

  const selected = selectLatestMatchingMessagesForRun(messages, {
    gmailSenderFilter: 'netflix.com',
    forwardLatestCount: 5,
  }, 6);

  assert.deepEqual(selected.map((message) => message.id), ['2', '3', '4', '5', '6']);
});

test('treats a window of any size as delivered when every id was sent before', () => {
  const window = [{ id: 'a' }, { id: 'b' }];

  assert.deepEqual(selectUndeliveredMessages(window, ['x', 'b', 'a']), []);
});

test('selects only the messages that were not sent before, in window order', () => {
  const window = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  assert.deepEqual(selectUndeliveredMessages(window, ['b']).map(({ id }) => id), ['a', 'c']);
});

test('runs that post nothing keep tracking earlier Discord posts so the next post can delete them', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poller-test-'));
  const originalFetch = globalThis.fetch;
  const originalVercel = process.env.VERCEL;
  delete process.env.VERCEL;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const webhookUrl = 'https://discord.com/api/webhooks/111/token-a';
  const fetchCalls = [];
  let nextDiscordId = 1;
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ method: options.method, url: String(url) });
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ id: `discord-${nextDiscordId++}` }), { status: 200 });
  };

  const inbox = { current: [gmailMessage('a')] };
  const gmail = createFakeGmail(inbox);
  const logger = { info: async () => {}, warn: async () => {}, error: async () => {} };
  const config = {
    checkpointPath: path.join(tmpDir, 'checkpoint.json'),
    checkpointMaxIds: 250,
    gmailQuery: 'in:inbox',
    gmailFetchLimit: 25,
    gmailSenderFilter: 'netflix.com',
    forwardLatestCount: 1,
    discordWebhookUrls: [webhookUrl],
  };
  const readTrackedPosts = async () =>
    JSON.parse(await fs.readFile(config.checkpointPath, 'utf8')).lastSentDiscordMessages;
  const firstPost = [{ webhookUrl, messageId: 'discord-1' }];

  // Run 1 posts message "a".
  assert.equal((await runPollCycle({ gmail, config, logger })).sent, 1);
  assert.deepEqual(await readTrackedPosts(), firstPost);

  // Run 2 sees the same window and skips it as a duplicate.
  fetchCalls.length = 0;
  assert.equal((await runPollCycle({ gmail, config, logger })).skipped, 1);
  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(await readTrackedPosts(), firstPost);

  // Run 3 finds no matching messages.
  inbox.current = [];
  assert.equal((await runPollCycle({ gmail, config, logger })).sent, 0);
  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(await readTrackedPosts(), firstPost);

  // Run 4 posts message "b" and must delete the post from run 1 first.
  inbox.current = [gmailMessage('b')];
  assert.equal((await runPollCycle({ gmail, config, logger })).sent, 1);
  assert.deepEqual(fetchCalls[0], {
    method: 'DELETE',
    url: `${webhookUrl}/messages/discord-1`,
  });
  assert.deepEqual(await readTrackedPosts(), [{ webhookUrl, messageId: 'discord-2' }]);
});

const WEBHOOK_A = 'https://discord.com/api/webhooks/111/token-a';
const WEBHOOK_B = 'https://discord.com/api/webhooks/222/token-b';
const ZALO_TOKEN = '123:zalo-secret';

// Runs the real poll cycle against stubbed Gmail, Discord and Zalo. `respond`
// may return a Response to override the default success for a call.
async function createHarness(t, overrides = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poller-test-'));
  const originalFetch = globalThis.fetch;
  const originalVercel = process.env.VERCEL;
  delete process.env.VERCEL;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalVercel !== undefined) process.env.VERCEL = originalVercel;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const harness = { calls: [], respond: () => undefined, logs: [] };
  let nextId = 1;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const body = options.body ? JSON.parse(options.body) : null;
    const call = url.includes('zaloplatforms.com')
      ? { to: body.chat_id, text: body.text.split('\n')[0] }
      : { to: url.includes('/222/') ? 'B' : 'A', method: options.method, text: body?.embeds[0].title };
    harness.calls.push(call);
    const override = harness.respond(call);
    if (override) return override;
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    const id = `sent-${nextId++}`;
    return Response.json(call.method ? { id } : { ok: true, result: { message_id: id } });
  };

  const inbox = { current: [] };
  const log = async (message, details) => { harness.logs.push(JSON.stringify([message, details])); };
  const config = {
    checkpointPath: path.join(tmpDir, 'checkpoint.json'),
    checkpointMaxIds: 250,
    gmailQuery: 'in:inbox',
    gmailFetchLimit: 25,
    gmailSenderFilter: 'netflix.com',
    forwardLatestCount: 5,
    discordWebhookUrls: [],
    zaloBotToken: ZALO_TOKEN,
    zaloChatIds: [],
    ...overrides,
  };

  harness.config = config;
  harness.run = async (...ids) => {
    harness.calls.length = 0;
    inbox.current = ids.map(gmailMessage);
    return runPollCycle({ gmail: createFakeGmail(inbox), config, logger: { info: log, warn: log, error: log } });
  };
  harness.sentTo = (to) => harness.calls.filter((call) => call.to === to && call.method !== 'DELETE').map(({ text }) => text);
  harness.checkpoint = async () => JSON.parse(await fs.readFile(config.checkpointPath, 'utf8'));
  return harness;
}

const zaloError = (code) => Response.json({ ok: false, error_code: code, description: `error ${code}` });

test('an unchanged inbox with fewer emails than the window is not sent again', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], zaloChatIds: ['chat-1'] });

  assert.equal((await h.run('a', 'b')).sent, 2);
  assert.deepEqual(h.sentTo('chat-1'), ['Message a', 'Message b']);

  assert.equal((await h.run('a', 'b')).outcome, 'skipped');
  assert.deepEqual(h.calls, []);

  // "a" ages out of the Gmail query: still nothing new.
  assert.equal((await h.run('b')).outcome, 'skipped');
  assert.deepEqual(h.calls, []);
});

test('Zalo gets only the new email while Discord is replaced with the current window', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], zaloChatIds: ['chat-1'] });
  await h.run('a', 'b', 'c', 'd', 'e');

  await h.run('a', 'b', 'c', 'd', 'e', 'f');

  assert.deepEqual(h.sentTo('chat-1'), ['Message f']);
  assert.equal(h.calls.filter(({ method }) => method === 'DELETE').length, 5);
  assert.deepEqual(h.sentTo('A'), ['b', 'c', 'd', 'e', 'f'].map((id) => `Message ${id}`));
  assert.equal((await h.checkpoint()).lastSentDiscordMessages.length, 5);
});

test('a failing destination does not affect the others and is retried on the next run', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A, WEBHOOK_B], zaloChatIds: ['chat-1'] });
  h.respond = ({ to }) => (to === 'B' ? new Response('gone', { status: 404 }) : undefined);

  await assert.rejects(h.run('a', 'b'), /1 of 3 destination\(s\)\. Discord channel #2: .*404/);
  assert.deepEqual(h.sentTo('A'), ['Message a', 'Message b']);
  assert.deepEqual(h.sentTo('chat-1'), ['Message a', 'Message b']);
  const checkpoint = await h.checkpoint();
  assert.equal(checkpoint.lastSentDiscordMessages.length, 2);
  assert.equal(checkpoint.lastOutcome, 'failed');

  h.respond = () => undefined;
  assert.equal((await h.run('a', 'b')).outcome, 'posted');
  assert.deepEqual(h.calls.map(({ to }) => to), ['B', 'B']);
  assert.equal((await h.checkpoint()).lastSentDiscordMessages.length, 4);
});

test('an exhausted Zalo quota stops all Zalo sends after one call and leaves Discord alone', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], zaloChatIds: ['chat-1', 'chat-2'] });
  h.respond = ({ to }) => (to.startsWith('chat') ? zaloError(429) : undefined);

  await assert.rejects(h.run('a', 'b'), /2 of 3 destination/);

  assert.deepEqual(h.sentTo('A'), ['Message a', 'Message b']);
  assert.equal(h.calls.filter(({ to }) => to.startsWith('chat')).length, 1);
});

test('a chat that blocked the bot does not stop the next chat', async (t) => {
  const h = await createHarness(t, { zaloChatIds: ['chat-1', 'chat-2'] });
  h.respond = ({ to }) => (to === 'chat-1' ? zaloError(422) : undefined);

  await assert.rejects(h.run('a'), /1 of 2 destination\(s\)\. Zalo chat #1: .*422/);
  assert.deepEqual(h.sentTo('chat-2'), ['Message a']);
});

test('an email Zalo rejects does not block newer ones, which are sent once', async (t) => {
  const h = await createHarness(t, { zaloChatIds: ['chat-1'] });
  h.respond = ({ text }) => (text === 'Message a' ? zaloError(423) : undefined);

  await assert.rejects(h.run('a', 'b'), /423/);
  assert.deepEqual(h.sentTo('chat-1'), ['Message a', 'Message b']);

  await assert.rejects(h.run('a', 'b'), /423/);
  assert.deepEqual(h.sentTo('chat-1'), ['Message a']);
});

test('a Discord email that could not be reposted is still due on the next run', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], forwardLatestCount: 2 });
  await h.run('b', 'c');
  h.respond = ({ text, method }) => (method === 'POST' && text === 'Message b' ? new Response('no', { status: 404 }) : undefined);
  await assert.rejects(h.run('a', 'b'));

  h.respond = () => undefined;
  assert.equal((await h.run('a', 'b')).outcome, 'posted');
  assert.deepEqual(h.sentTo('A'), ['Message a', 'Message b']);
});

test('a missing Zalo token fails the Zalo chats without calling the API or stopping Discord', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], zaloChatIds: ['chat-1'], zaloBotToken: null });

  await assert.rejects(h.run('a'), /Zalo bot token is missing/);
  assert.deepEqual(h.calls.map(({ to }) => to), ['A']);
});

test('upgrading an old checkpoint does not repost to Discord, and starts Zalo with the current window', async (t) => {
  const h = await createHarness(t, { discordWebhookUrls: [WEBHOOK_A], zaloChatIds: ['chat-1'] });
  await fs.writeFile(h.config.checkpointPath, JSON.stringify({
    version: 2,
    day: '2026-04-07',
    lastOnceLatestIds: ['a', 'b'],
    lastSentDiscordMessages: [{ webhookUrl: WEBHOOK_A, messageId: 'old-1' }, { webhookUrl: WEBHOOK_A, messageId: 'old-2' }],
  }));

  await h.run('a', 'b');

  assert.deepEqual(h.sentTo('A'), []);
  assert.deepEqual(h.sentTo('chat-1'), ['Message a', 'Message b']);
  assert.equal((await h.checkpoint()).lastSentDiscordMessages.length, 2);
});

test('deliveries are remembered across days and with a very small id limit', async (t) => {
  const h = await createHarness(t, { zaloChatIds: ['chat-1'], checkpointMaxIds: 1 });
  await h.run('a', 'b', 'c');
  const checkpoint = await h.checkpoint();
  await fs.writeFile(h.config.checkpointPath, JSON.stringify({ ...checkpoint, day: '2026-04-07' }));

  assert.equal((await h.run('a', 'b', 'c')).outcome, 'skipped');
});

test('neither the checkpoint nor the logs contain the Zalo token or chat ids', async (t) => {
  const h = await createHarness(t, { zaloChatIds: ['chat-private-1', 'chat-private-2'] });
  h.respond = ({ to }) => (to === 'chat-private-2'
    ? Response.json({ ok: false, error_code: 401, description: `bad token ${ZALO_TOKEN}` })
    : undefined);

  const error = await h.run('a').then(() => null, (reason) => reason);

  const output = [error.message, JSON.stringify(await h.checkpoint()), ...h.logs].join('\n');
  assert.match(output, /Zalo chat #2/);
  assert.doesNotMatch(output, /zalo-secret|chat-private/);
});
