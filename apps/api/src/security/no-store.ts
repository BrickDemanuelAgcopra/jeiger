/**
 * `Cache-Control: no-store` on every response to a request that carried a
 * credential (TASK-109a2, ASVS 8.1.1 / 8.2.1).
 *
 * The API had it on five routes, each with its own `@Header`, and on nothing
 * else — so `/me/*`, billing and messages went out with no caching directive at
 * all, and a shared cache or a browser's back-forward store was free to keep
 * one person's answer. No route sets public caching (`max-age`), so marking
 * every credentialed response cannot undo a decision anybody made; a route's
 * own `@Header('Cache-Control', …)` is applied later and still wins.
 *
 * Express middleware rather than an interceptor: it runs before the guards, so
 * a 401 or 403 to a credentialed request is covered too, which an interceptor
 * never sees. A request with no credential is left alone — a public read may
 * one day want a CDN.
 */

import type { IncomingHttpHeaders } from 'node:http';

/** The headers that make a request somebody's. */
export const CREDENTIAL_HEADERS = [
  'authorization',
  'cookie',
  'x-api-key',
  'x-jeiger-api-key',
  'x-jeiger-kiosk-token',
] as const;

export const NO_STORE = 'no-store, private';

export function carriesCredential(headers: IncomingHttpHeaders): boolean {
  return CREDENTIAL_HEADERS.some((name) => {
    const value = headers[name];
    return typeof value === 'string' ? value.length > 0 : Array.isArray(value) && value.length > 0;
  });
}

interface RequestLike {
  readonly headers: IncomingHttpHeaders;
}
interface ResponseLike {
  setHeader(name: string, value: string): unknown;
}

export function authenticatedNoStore(
  request: RequestLike,
  response: ResponseLike,
  next: () => void,
): void {
  if (carriesCredential(request.headers)) response.setHeader('Cache-Control', NO_STORE);
  next();
}
