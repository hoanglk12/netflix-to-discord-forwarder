// The access token is typed in by the operator and kept for the current tab
// only. It must never come from a VITE_* variable: those are compiled into the
// public JavaScript bundle.
const TOKEN_STORAGE_KEY = 'nf:apiToken';

export class UnauthorizedError extends Error {
  constructor(rejected) {
    super(rejected ? 'Access token rejected' : 'Access token required');
    this.name = 'UnauthorizedError';
    this.rejected = rejected;
  }
}

export function getApiToken() {
  return sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setApiToken(token) {
  sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
}

export async function apiFetch(path, options = {}) {
  const token = getApiToken();
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(path, { ...options, headers });
  if (res.status !== 401) return res;

  // The operator entered another token while this request was in flight, so the
  // 401 says nothing about the current one.
  if (token !== getApiToken()) return apiFetch(path, options);
  throw new UnauthorizedError(Boolean(token));
}
