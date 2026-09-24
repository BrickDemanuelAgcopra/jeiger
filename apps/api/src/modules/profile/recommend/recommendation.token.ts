/**
 * The recommendation link's token (P87d · `PROF-6`).
 *
 * The invitation link's rules (`costshare/invitations/invitation-token.ts`,
 * ADR-054), restated rather than imported because they are another module's —
 * `date-share-token.ts`'s position, for the same reason: 256 bits from the
 * CSPRNG as base64url, only the SHA-256 hex stored, and a link built from the
 * configured origins and a token of exactly that shape.
 *
 * The token travels as `t`, a query parameter already in `SENSITIVE_KEYS`
 * (P46), so neither pino nor the OpenTelemetry span records it.
 */

import { createHash, randomBytes } from 'node:crypto';

export interface MintedRecommendationToken {
  readonly token: string;
  readonly hash: string;
}

export function hashRecommendationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function mintRecommendationToken(): MintedRecommendationToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRecommendationToken(token) };
}
