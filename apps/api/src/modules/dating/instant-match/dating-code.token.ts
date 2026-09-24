/**
 * The attendee's dating code (P87c · `EVT-10`; ADR-108).
 *
 * ADR-054's recipe once more — 256 bits from the CSPRNG as base64url, only
 * the SHA-256 hex stored — restated here rather than imported from
 * `modules/rsvp`'s `attendee-token.ts`, because nothing reaches into another
 * module's folder for a helper (`date-share-token.ts`'s note).
 *
 * **It is deliberately a different credential from the attendance QR at the
 * same event.** One admits you at the door and is scanned by an organizer;
 * this one introduces you and is scanned by another guest. Sharing the column
 * would have let any attendee check any other attendee in.
 *
 * The code never travels in a URL — it is a bare string in a QR and a `code`
 * field in a body, and `code` is already in `SENSITIVE_KEYS`, so neither pino
 * nor the OpenTelemetry span records it.
 */

import { createHash, randomBytes } from 'node:crypto';

export interface MintedDatingCode {
  /** Handed over once, never stored. */
  readonly code: string;
  /** SHA-256 hex; what `event_dating_codes.token_hash` holds. */
  readonly hash: string;
}

export function hashDatingCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

export function mintDatingCode(): MintedDatingCode {
  const code = randomBytes(32).toString('base64url');
  return { code, hash: hashDatingCode(code) };
}
