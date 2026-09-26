/**
 * A bearer credential minted the ADR-054 way: 256 bits from the CSPRNG,
 * base64url, and only the SHA-256 stored, so a database read yields nothing that
 * works. The token itself is handed out once and never logged.
 *
 * Written for the Restaurant Suite (P81 · `RST-1`: a waitlist party's status
 * link, a kiosk's device token, a survey link) and lifted here by P91, whose
 * API keys and OAuth client secrets are the same recipe with a visible prefix
 * (`mintPrefixedSecret`) so a leaked one is recognisable to a secret scanner.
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

/**
 * `<prefix><token>` — a public API credential (P91 · ADR-118 §5). The hash is
 * of the whole string, so a lookup never has to strip the prefix first.
 */
export function mintPrefixedSecret(prefix: string): MintedToken {
  const token = `${prefix}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashBearerToken(token) };
}
