/**
 * The Share Date link's token (P69 · `DATE-6`).
 *
 * The invitation link's rules (`costshare/invitations/invitation-token.ts`,
 * ADR-054), restated rather than imported because they are another module's:
 * 256 bits from the CSPRNG as base64url, only the SHA-256 hex stored, and a
 * URL built from the configured origin and a token of exactly that shape —
 * the templates emit it raw (`{{{shareUrl}}}`). The token travels as `t`, a
 * query parameter already in `SENSITIVE_KEYS`, so neither pino nor the
 * OpenTelemetry span records it.
 */

import { createHash, randomBytes } from 'node:crypto';

import { InvitationTokenSchema } from '@jeiger/contracts';

export interface MintedShareToken {
  readonly token: string;
  readonly hash: string;
}

export function hashShareToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function mintShareToken(): MintedShareToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashShareToken(token) };
}

/** Is this string shaped like a token we minted? Anything else is not looked up. */
export function isShareToken(value: string): boolean {
  return InvitationTokenSchema.safeParse(value).success;
}

/** The web page a trusted contact opens (`apps/web` `/share/date`). */
export const SHARE_DATE_PATH = '/share/date';

/** `https://jeiger.app/share/date?t={token}` from `notification.web_base_url`. */
export function buildShareDateUrl(webBaseUrl: string, token: string): string {
  if (!isShareToken(token)) {
    throw new TypeError('A Share Date link is built from a minted token only.');
  }
  const url = new URL(SHARE_DATE_PATH, webBaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('notification.web_base_url must be an http(s) origin.');
  }
  url.search = `t=${token}`;
  return url.toString();
}
