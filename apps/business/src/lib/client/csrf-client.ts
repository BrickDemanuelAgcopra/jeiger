/**
 * Reading the CSRF cookie in the browser.
 *
 * This is the "double" in double-submit: the page reads the cookie the server
 * set and echoes it in a header, and the server checks the two match. The
 * cookie is deliberately **not** `HttpOnly` — that is what makes this possible,
 * and it is safe because the token grants nothing on its own and an attacker on
 * another origin cannot read it (same-origin policy).
 *
 * Every fetch-based mutation in this app sends it. Forms do not need it: they
 * submit the hidden field instead, which is what keeps the no-JavaScript path
 * working.
 */

import { CSRF_COOKIE, CSRF_HEADER } from '@/lib/csrf-field';

/**
 * The token, or an empty string.
 *
 * Empty rather than throwing: the server rejects an empty token with a message
 * that tells the user to reload, which is more useful than an exception in a
 * click handler that surfaces as nothing at all.
 */
export function readCsrfCookie(): string {
  if (typeof document === 'undefined') return '';

  const match = document.cookie.split('; ').find((entry) => entry.startsWith(`${CSRF_COOKIE}=`));

  return match === undefined ? '' : decodeURIComponent(match.slice(CSRF_COOKIE.length + 1));
}

/** The headers a mutating fetch needs. One call so no site forgets the token. */
export function mutationHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    [CSRF_HEADER]: readCsrfCookie(),
  };
}

/**
 * The CSRF header alone, for a `fetch` whose body is `FormData`.
 *
 * `mutationHeaders` sets `Content-Type: application/json`, which is exactly
 * what a multipart upload must **not** carry: `fetch` derives the boundary from
 * the `FormData` and a hand-set content type destroys it, producing a request
 * the server cannot parse. So the upload path takes this one.
 */
export function csrfHeader(): Record<string, string> {
  return { [CSRF_HEADER]: readCsrfCookie() };
}
