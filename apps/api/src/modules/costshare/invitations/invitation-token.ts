/**
 * The invitation link's token (`CS-5`; PDD §8.4, §15; ADR-054).
 *
 * > "generate `invite_token` (random 256-bit), store SHA-256 hash, sign a URL
 * > `https://jeiger.com/i/{eventId}?t={token}` with expiry"
 *
 * Three pure functions, so the rules are tested without a database:
 *
 * - **256 bits from the CSPRNG, base64url.** `randomBytes(32)` — never
 *   `Math.random`, never a uuid (122 bits, and version nibbles a scanner can
 *   use). 43 characters, all URL-safe, so the link needs no escaping.
 * - **Only the hash is stored.** SHA-256 of a 256-bit secret needs no salt or
 *   key: there is no dictionary to precompute, and the hash is what the unique
 *   index looks up, so a timing-safe comparison has nothing to compare.
 * - **"Signed" is the token's unguessability plus the stored hash**, bound to
 *   one participant on one event; the expiry is the event's
 *   `invite_expires_at`, checked on every use. There is no separate HMAC: a
 *   signature over `(eventId, expiry)` would be a second secret to rotate that
 *   proves nothing the hash lookup does not.
 *
 * `buildInviteUrl` refuses anything but a uuid and a well-formed token, because
 * the notification templates emit the URL unescaped (`{{{inviteUrl}}}`).
 */

import { createHash, randomBytes } from 'node:crypto';

import { IdSchema, InvitationTokenSchema } from '@jeiger/contracts';

export interface MintedInvitationToken {
  /** Goes into the link once and is never stored. */
  readonly token: string;
  /** SHA-256 hex; what `event_participants.invite_token_hash` holds. */
  readonly hash: string;
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function mintInvitationToken(): MintedInvitationToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashInvitationToken(token) };
}

/** The public form's path, `/i/{eventId}` — the web app's route (P53). */
export function invitationPath(eventId: string): string {
  return `/i/${eventId}`;
}

/** `https://jeiger.com/i/{eventId}?t={token}` from `notification.web_base_url`. */
export function buildInviteUrl(webBaseUrl: string, eventId: string, token: string): string {
  if (!IdSchema.safeParse(eventId).success || !InvitationTokenSchema.safeParse(token).success) {
    throw new TypeError('An invitation link is built from an event id and a minted token only.');
  }
  const url = new URL(invitationPath(eventId), webBaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('notification.web_base_url must be an http(s) origin.');
  }
  url.search = `t=${token}`;
  return url.toString();
}
