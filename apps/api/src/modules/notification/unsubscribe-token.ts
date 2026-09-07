/**
 * The one-click unsubscribe link (feature map §32, "marketing opt-in/
 * unsubscribe, suppression list").
 *
 * An unsubscribe link has an awkward set of requirements and each one shapes
 * this file:
 *
 *  - **It must work with no session.** The recipient clicks it in a mail client
 *    on a device that has never logged in — very often it is not even a person,
 *    but the mail provider's own List-Unsubscribe fetcher (RFC 8058). So the
 *    token carries who to unsubscribe rather than relying on a cookie.
 *  - **It must not be forgeable.** It is a stateless capability, so it is signed
 *    — HMAC-SHA256 over the payload with `NOTIFICATION_UNSUBSCRIBE_SECRET`, a
 *    secret of its own. Not the Ed25519 session key: this link sits in an inbox
 *    for years and gets forwarded, and it must not be verifiable with — or
 *    rotate alongside — the key that signs access tokens.
 *  - **It must not expire.** An unsubscribe link that has lapsed is a link that
 *    sends the recipient to an error page instead of honouring their choice,
 *    which is precisely the complaint that gets a domain blocklisted. So there
 *    is no `exp`, and the trade-off is accepted knowingly: the capability the
 *    token grants is "stop sending to an address that is already receiving
 *    mail", which is not worth stealing.
 *  - **It must not leak the address.** The payload carries the SHA-256 the
 *    suppression list is keyed by, not the address — a token in a mail-provider
 *    log is then not an email address in a mail-provider log.
 *
 * The token is `base64url(payload).base64url(signature)`, verified in constant
 * time. Deliberately not a JWT: a JWT here would mean a header whose `alg` the
 * verifier has to be careful not to trust, for a payload with three fields.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { NotificationChannel } from '@jeiger/contracts';

/** What the token asserts. */
export interface UnsubscribePayload {
  /** SHA-256 hex of the normalised address. Never the address itself. */
  readonly addressHash: string;
  readonly channel: NotificationChannel;
  /** Provenance: which template's link this was. */
  readonly templateKey: string;
  /** Present when the recipient has an account, so preferences can be updated too. */
  readonly userId?: string | undefined;
}

const encode = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

function sign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

/** Build a token. The result is URL-safe and carries no padding. */
export function createUnsubscribeToken(payload: UnsubscribePayload, secret: string): string {
  const body = encode(JSON.stringify(payload));
  return `${body}.${encode(sign(secret, body))}`;
}

/**
 * Verify and decode a token.
 *
 * Returns `undefined` for anything that is not a valid token — a bad signature,
 * a truncated string, JSON that is not an object, a channel outside the four.
 * One return value rather than an error per failure mode on purpose: the caller
 * is a public endpoint, and telling an anonymous caller *which* part of their
 * forged token was wrong is an oracle.
 */
export function verifyUnsubscribeToken(
  token: string,
  secret: string,
): UnsubscribePayload | undefined {
  const separator = token.indexOf('.');
  if (separator <= 0 || separator === token.length - 1) return undefined;

  const body = token.slice(0, separator);
  const provided = Buffer.from(token.slice(separator + 1), 'base64url');
  const expected = sign(secret, body);

  // Length-checked first: `timingSafeEqual` throws on a length mismatch, and a
  // throw here would be the timing signal the constant-time comparison exists to
  // remove.
  if (provided.length !== expected.length) return undefined;
  if (!timingSafeEqual(provided, expected)) return undefined;

  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return isPayload(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const CHANNELS = new Set(['email', 'sms', 'push', 'inbox']);

function isPayload(value: unknown): value is UnsubscribePayload {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['addressHash'] === 'string' &&
    /^[0-9a-f]{64}$/u.test(candidate['addressHash']) &&
    typeof candidate['channel'] === 'string' &&
    CHANNELS.has(candidate['channel']) &&
    typeof candidate['templateKey'] === 'string' &&
    candidate['templateKey'].length > 0 &&
    (candidate['userId'] === undefined || typeof candidate['userId'] === 'string')
  );
}
