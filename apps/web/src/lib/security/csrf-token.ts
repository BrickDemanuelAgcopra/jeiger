/**
 * Minting and verifying the CSRF token — the pure half.
 *
 * Split out of `lib/server/csrf.ts` because the two halves run in different
 * places. **The token is minted in `proxy.ts`**, which is the only part of this
 * app that may set a cookie on an arbitrary request; a page render may not, and
 * a first draft that called `cookies().set()` from a layout produced
 *
 * > Error: Cookies can only be modified in a Server Action or Route Handler.
 *
 * on every page — caught by `e2e/csp.spec.ts`, which saw the error boundary's
 * fallback render instead of the page.
 *
 * So: the proxy mints and sets, pages read, and Server Actions and route
 * handlers verify. This module holds the cryptography all three share and
 * imports nothing from Next, so it runs in the proxy and in a test alike.
 *
 * ## Signed, not just double-submitted
 *
 * A bare double-submit trusts that an attacker cannot *write* the cookie. On a
 * shared registrable domain — a compromised sibling subdomain, a stray
 * `Set-Cookie` from a legacy host — they can. Signing with `CSRF_SECRET` means
 * a forged cookie does not verify: the attacker would need an HMAC over a
 * secret that never leaves the server.
 *
 * The token is `<random>.<hmac>`: the random half makes it unique, the HMAC
 * half makes it unforgeable.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** A day. Long enough for a slow form, short enough that a leaked token ages out. */
export const CSRF_TTL_SECONDS = 86_400;

/** A fresh, signed token. */
export function mintCsrfToken(secret: string): string {
  const nonce = randomBytes(24).toString('base64url');
  return `${nonce}.${sign(nonce, secret)}`;
}

/** Whether a token carries this server's signature. */
export function verifyCsrfSignature(token: string | undefined, secret: string): boolean {
  if (token === undefined || token.length === 0) return false;

  const separator = token.indexOf('.');
  if (separator <= 0) return false;

  const nonce = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (signature.length === 0) return false;

  return constantTimeEquals(signature, sign(nonce, secret));
}

/**
 * Whether a submitted value matches the cookie **and** is genuinely signed.
 *
 * Both checks, in this order. The match alone is a bare double-submit; the
 * signature alone would accept a token minted for a different browser.
 */
export function csrfMatches(
  submitted: string | null | undefined,
  cookie: string | undefined,
  secret: string,
): boolean {
  if (submitted === null || submitted === undefined || submitted.length === 0) return false;
  if (cookie === undefined || cookie.length === 0) return false;
  if (!constantTimeEquals(submitted, cookie)) return false;
  return verifyCsrfSignature(submitted, secret);
}

function sign(nonce: string, secret: string): string {
  return createHmac('sha256', secret).update(nonce).digest('base64url');
}

/**
 * Constant-time string comparison.
 *
 * `timingSafeEqual` throws on a length mismatch, which would itself be a timing
 * signal, so the lengths are compared first and the buffers only handed to it
 * when they agree — the standard shape.
 */
function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
