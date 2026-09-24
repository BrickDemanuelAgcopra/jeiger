/**
 * The attendee's QR credential — `RSVP-3` (P86a, ADR-103).
 *
 * The ADR-054 recipe every other bearer credential on the platform uses: 256
 * bits from the CSPRNG, base64url, and only the SHA-256 stored, so a database
 * read yields nothing that scans. The same four lines as the Restaurant Suite's
 * `bearer-token.ts`, in this module because nothing reaches into another
 * module's folder for a helper.
 *
 * ## Why a stored hash and not a signature
 *
 * `RSVP-3` says "QR tickets and attendee QR" and feature map §14 row 4 adds
 * "QR service", neither of which fixes a mechanism. A signed payload would be
 * verifiable without a lookup — and **irrevocable until it expired**, so a
 * screenshot forwarded to a friend would admit them. A stored hash is replaced
 * by the next ask, which is what makes showing your QR again invalidate the
 * copy somebody else has. Nothing is lost by it: a check-in is a write, so the
 * scanner is online whatever the credential looks like (PRD §12 q639).
 */

import { createHash, randomBytes } from 'node:crypto';

export interface MintedAttendeeToken {
  readonly token: string;
  readonly hash: string;
}

export function mintAttendeeToken(): MintedAttendeeToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashAttendeeToken(token) };
}

export function hashAttendeeToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
