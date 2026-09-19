/**
 * The Restaurant Suite's two bearer credentials — a no-account waitlist
 * party's status link and a kiosk's device token — minted the ADR-054 way
 * (P81 · `RST-1`): 256 bits from the CSPRNG, base64url, and only the SHA-256
 * stored, so a database read yields nothing that works. The token itself is
 * handed out once — in the SMS or on the dashboard — and never logged: the
 * link's `t` is already in `SENSITIVE_KEYS`, the kiosk's header is in
 * `REDACT_PATHS`.
 */

import { createHash, randomBytes } from 'node:crypto';

export interface MintedToken {
  readonly token: string;
  readonly hash: string;
}

export function mintBearerToken(): MintedToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashBearerToken(token) };
}

export function hashBearerToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The shape a minted token has — anything else is refused before a lookup. */
export function looksLikeBearerToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
}
