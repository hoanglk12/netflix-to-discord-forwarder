import { createHash, timingSafeEqual } from 'node:crypto';
import { isLoopbackHost } from './request-guard.js';

export const UNAUTHORIZED_BODY = { error: 'Unauthorized' };
export const UNAUTHORIZED_HEADERS = { 'WWW-Authenticate': 'Bearer' };

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

// Checks an Authorization header against API_AUTH_TOKEN. Without a configured
// token nothing is accepted. Comparing digests keeps the comparison constant
// time even when the two values differ in length.
export function hasValidApiToken(authorizationHeader) {
  const expected = process.env.API_AUTH_TOKEN?.trim();
  if (!expected) {
    console.error('API_AUTH_TOKEN is not set; rejecting API request');
    return false;
  }

  if (typeof authorizationHeader !== 'string') return false;
  const presented = authorizationHeader.match(/^Bearer +(.+)$/i)?.[1].trim();
  if (!presented) return false;

  return timingSafeEqual(sha256(presented), sha256(expected));
}

// The local dashboard needs no token. Vercel only sets VERCEL when the project
// exposes system environment variables, so a missing VERCEL is not proof of
// running locally: the request must also be addressed to a loopback name.
export function isLocalRequest(host) {
  return !process.env.VERCEL && isLoopbackHost(host);
}

// Wraps a Vercel function. These files never serve the local dashboard, so the
// token is required whatever the environment looks like.
export function withApiAuth(handler) {
  return async function authenticatedHandler(req, res) {
    if (!hasValidApiToken(req.headers?.authorization)) {
      res.statusCode = 401;
      for (const [name, value] of Object.entries(UNAUTHORIZED_HEADERS)) {
        res.setHeader(name, value);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(UNAUTHORIZED_BODY));
      return;
    }

    await handler(req, res);
  };
}
