import { truncate } from './utils.js';

const API_BASE = 'https://bot-api.zaloplatforms.com';
const MAX_TEXT_LENGTH = 2000;
const PREVIEW_LENGTH = 500;
const REQUEST_TIMEOUT_MS = 10000;
const LONG_POLL_SECONDS = 30;
const TOKEN_PATTERN = /^[^\s:/?#\0]+:[^\s/?#\0]+$/;

// Codes from https://bot.zaloplatforms.com/docs/error-code/
const NO_NEW_EVENT = 408;
const MAINTENANCE = 503;
const REJECTED_MESSAGE_CODES = new Set([400, 423]);
const REJECTED_CHAT_CODES = new Set([410, 422]);

function createZaloError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function formatReceivedTime(internalDate) {
  const millis = Number.parseInt(String(internalDate), 10);
  if (!Number.isFinite(millis) || millis <= 0) {
    return null;
  }

  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(millis));
  return `Received: ${formatted} (GMT+7)`;
}

// Zalo has no embeds and drops <a> tags, so links are sent as plain URLs. The
// code and link come first: only the preview may be cut to fit the limit.
export function buildZaloText(message) {
  const buildHeader = (label, link) => [
    truncate(message.subject, 200),
    message.extractedCode && `Code: ${message.extractedCode}`,
    `${truncate(label, 80)}:\n${link}`,
    formatReceivedTime(message.internalDate),
  ].filter(Boolean).join('\n');

  const gmailHeader = buildHeader('Open in Gmail', message.permalink);
  let header = message.ctaUrl
    ? buildHeader(message.ctaLabel || 'Open Netflix link', message.ctaUrl)
    : gmailHeader;
  if (header.length > MAX_TEXT_LENGTH) {
    header = gmailHeader;
  }

  const room = Math.min(PREVIEW_LENGTH, MAX_TEXT_LENGTH - header.length - 2);
  const preview = room > 0 ? truncate(message.body || message.snippet, room) : '';
  // Truncating can split an emoji; a lone surrogate is not valid UTF-8.
  return (preview ? `${header}\n\n${preview}` : header).toWellFormed();
}

async function callZalo(token, method, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (!TOKEN_PATTERN.test(token || '')) {
    throw createZaloError(
      'Zalo bot token is missing or malformed. Check ZALO_BOT_TOKEN or the file at ZALO_BOT_TOKEN_PATH.',
      'CONFIG',
    );
  }

  let response;
  try {
    response = await fetch(`${API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // The URL contains the token, so the original message is not passed on.
    const reason = error?.name === 'TimeoutError' ? 'timed out' : error?.cause?.code || 'network error';
    throw createZaloError(`Zalo ${method} got no response (${reason}).`, 'NETWORK');
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    const code = Number(data?.error_code) || response.status;
    const description = String(data?.description || 'no description').replaceAll(token, '***');
    throw createZaloError(`Zalo ${method} failed: ${code} ${description}`, code);
  }

  return data.result;
}

export async function postToZalo(token, chatId, text) {
  const result = await callZalo(token, 'sendMessage', { chat_id: chatId, text });
  return { messageId: result?.message_id ?? null };
}

export function getZaloBot(token) {
  return callZalo(token, 'getMe');
}

// Returns the chat of the next message sent to the bot, or null if none came.
export async function waitForZaloChat(token, { attempts = 4 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let event;
    try {
      event = await callZalo(
        token,
        'getUpdates',
        { timeout: String(LONG_POLL_SECONDS) },
        (LONG_POLL_SECONDS + 10) * 1000,
      );
    } catch (error) {
      if (error.code === NO_NEW_EVENT) continue;
      throw error;
    }

    const { chat, from } = event?.message ?? {};
    if (chat?.id) {
      return { id: String(chat.id), type: chat.chat_type ?? null, name: from?.display_name ?? null };
    }
  }

  return null;
}

// Only 503 is retried. 429 is the monthly quota rather than a rate limit, and
// after a timeout the message may already have arrived.
export function isRetriableZaloError(error) {
  return error?.code === MAINTENANCE;
}

// Zalo refused this text; other messages to the same chat can still go through.
export function isRejectedZaloMessage(error) {
  return REJECTED_MESSAGE_CODES.has(error?.code);
}

// Token, quota and outage errors hit every chat, because they share one bot.
export function isZaloBotFailure(error) {
  return !REJECTED_MESSAGE_CODES.has(error?.code) && !REJECTED_CHAT_CODES.has(error?.code);
}
