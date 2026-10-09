/**
 * The pay link's token (P77 · `CS-8`; ADR-054's recipe, ADR-085).
 *
 * `https://jeiger.com/pay/{chargeId}?t={token}` — the invitation link's shape,
 * for a share somebody owes:
 *
 * - **256 bits from the CSPRNG, base64url** — 43 URL-safe characters;
 * - **only the SHA-256 is stored** (`settlement_charges.pay_token_hash`, unique);
 * - **bound to one charge**: a real token presented under another charge id is
 *   the same 404 as a forged one;
 * - **rotated on every ask**: each request to pay (the first, a decline, a
 *   reminder) mints a new token and the link in the older message stops
 *   working — the gift code's "rotate to reveal", because a plaintext token the
 *   platform does not keep cannot be sent twice;
 * - `t` is already in `SENSITIVE_KEYS`, so neither pino nor a span records it.
 */

import { createHash, randomBytes } from 'node:crypto';

import { IdSchema, SettlementPayTokenSchema } from '@jeiger/contracts';

export interface MintedPayToken {
  /** Goes into one message and is never stored. */
  readonly token: string;
  readonly hash: string;
}

export function hashPayToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function mintPayToken(): MintedPayToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashPayToken(token) };
}

/** The web app's pay page for a charge. */
export function payPath(chargeId: string): string {
  return `/pay/${chargeId}`;
}

/**
 * The link, from `notification.web_base_url`. Refuses anything but a uuid and
 * a minted token, because the templates emit it unescaped (`{{{payUrl}}}`).
 */
export function buildPayUrl(webBaseUrl: string, chargeId: string, token: string): string {
  if (!IdSchema.safeParse(chargeId).success || !SettlementPayTokenSchema.safeParse(token).success) {
    throw new TypeError('A pay link is built from a charge id and a minted token only.');
  }
  const url = new URL(payPath(chargeId), webBaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('notification.web_base_url must be an http(s) origin.');
  }
  url.search = `t=${token}`;
  return url.toString();
}
