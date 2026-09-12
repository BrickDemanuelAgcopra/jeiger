/**
 * How a destination becomes a key.
 *
 * Two shared derivations that must be identical everywhere they are used, which
 * is why they are here rather than inline:
 *
 *  - **`addressHash`** — the suppression list's primary key, the unsubscribe
 *    token's payload, and `notification_log.address_hash`. If the suppression
 *    check and the suppression *write* normalised differently, a bounce recorded
 *    from a webhook would never match the address the next send looks up, and
 *    the list would silently do nothing.
 *  - **`recipientKey`** — the partition key of `notification_log`, part of the
 *    batched job id and part of the frequency-cap counter. A recipient with an
 *    account is their user id; one without is `addr:<hash>`, so an invitation to
 *    an email address that has never registered still has a stable identity
 *    across the retries and the redeliveries of one trigger.
 *
 * Normalisation is deliberately conservative. An email is lower-cased and
 * trimmed and **nothing else** — no dot-stripping, no `+tag` removal, because
 * those are Gmail's rules and not the SMTP standard's, and applying them would
 * make `a.b@example.org` and `ab@example.org` the same suppression entry at a
 * provider where they are two different people. A phone number keeps only its
 * digits and a leading `+`, which is what E.164 is.
 */

import { createHash } from 'node:crypto';

import type { NotificationChannel } from '@jeiger/contracts';

/** Lower-case, trimmed. See the header for what is deliberately *not* done. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Digits, with a leading `+` kept — E.164 and nothing else. */
export function normalisePhone(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/[^0-9]/gu, '');
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

/** The normalisation for one channel's destination. */
export function normaliseAddress(channel: NotificationChannel, address: string): string {
  switch (channel) {
    case 'email':
      return normaliseEmail(address);
    case 'sms':
      return normalisePhone(address);
    // A push token and a user id are opaque and case-sensitive; trimming is the
    // only safe change.
    case 'push':
    case 'inbox':
      return address.trim();
  }
}

/** Lower-case hex SHA-256 of the normalised address. */
export function addressHash(channel: NotificationChannel, address: string): string {
  return createHash('sha256').update(normaliseAddress(channel, address)).digest('hex');
}

/**
 * The stable identity of a recipient: their user id, or `addr:<hash>`.
 *
 * @param fallbackChannel which address to derive from when there is no user id.
 * The email is preferred because it is the one destination an invited
 * non-user is guaranteed to have (`CS-5`).
 */
export function recipientKey(recipient: {
  readonly userId?: string | undefined;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
}): string {
  if (recipient.userId !== undefined && recipient.userId.length > 0) return recipient.userId;
  if (recipient.email !== undefined && recipient.email.length > 0) {
    return `addr:${addressHash('email', recipient.email)}`;
  }
  if (recipient.phone !== undefined && recipient.phone.length > 0) {
    return `addr:${addressHash('sms', recipient.phone)}`;
  }
  // A recipient with no identity at all cannot be logged against a partition, so
  // it gets one that says so rather than an empty string, which Cassandra would
  // reject as a partition key.
  return 'addr:unknown';
}

/** The destination for one channel, or `undefined` when the recipient has none. */
export function addressFor(
  channel: NotificationChannel,
  recipient: {
    readonly userId?: string | undefined;
    readonly email?: string | undefined;
    readonly phone?: string | undefined;
    readonly pushTargets?: readonly { readonly token: string }[] | undefined;
  },
): string | undefined {
  switch (channel) {
    case 'email':
      return recipient.email;
    case 'sms':
      return recipient.phone;
    case 'push':
      // The first token is the address the log records; the adapter sends to
      // every device the recipient has.
      return recipient.pushTargets?.[0]?.token;
    case 'inbox':
      return recipient.userId;
  }
}
