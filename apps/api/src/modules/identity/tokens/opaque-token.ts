/**
 * Opaque tokens: refresh tokens, verification links, reset links.
 *
 * All three are the same object — 256 bits of `randomBytes`, handed to the
 * holder, stored only as `sha256` — so the mint-and-hash pair lives once here
 * rather than three times in three services.
 *
 * **Why not a JWT.** A JWT is verifiable without a database read, which is
 * exactly wrong for these: every one of them must be revocable and
 * single-use, so a database read happens regardless, and a self-contained token
 * would just be a larger string carrying claims nobody consults. It would also
 * put a `alg` header on a value that arrives in a URL, and "do not trust the
 * `alg` field" is a class of bug worth not having.
 *
 * **Why plain SHA-256 and not Argon2.** The input is uniformly random over
 * 2^256, so there is no dictionary to slow down — the property Argon2 buys does
 * not apply. What does matter is that the lookup be a single indexed equality,
 * which a salted hash could not be: it would mean loading every row and
 * comparing one at a time.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { OPAQUE_TOKEN_BYTES } from '../identity.constants.js';

/** A freshly minted token and the digest to store beside it. */
export interface OpaqueToken {
  /** Given to the holder exactly once. Never stored, never logged. */
  readonly token: string;
  /** `sha256(token)`, hex — what goes in the `token_hash` column. */
  readonly hash: string;
}

/** Mint one. base64url, so it is safe in a URL path, a query string and an email. */
export function mintOpaqueToken(): OpaqueToken {
  const token = randomBytes(OPAQUE_TOKEN_BYTES).toString('base64url');
  return { token, hash: hashOpaqueToken(token) };
}

/** The digest of a token as presented by a caller. */
export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Compare two digests in constant time.
 *
 * The database lookup is the normal path and needs no help; this is for the
 * places that compare a hash they computed against one they loaded, where a
 * `===` on a hex string would leak its matching prefix through timing.
 */
export function digestsMatch(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}
