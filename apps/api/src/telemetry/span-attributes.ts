/**
 * The span attributes PDD §17 requires for end-to-end debugging of
 * invitation → game → settlement.
 *
 * > Traces propagate `eventId`, `gameId`, `userId` (hashed) as span attributes.
 *
 * Written as three narrow functions rather than one `setAttributes(obj)` so the
 * *hashed* user id cannot be got wrong: {@link setTraceUserHash} takes a
 * `UserIdHash`, a branded type that only {@link hashUserId} produces. A raw
 * user id therefore does not type-check, and a trace can never carry one — the
 * collector also deletes `enduser.id`, but a redaction rule is a backstop, not
 * a design.
 */

import { trace } from '@opentelemetry/api';
import { createHash } from 'node:crypto';

/** A user id that has been through {@link hashUserId}. Not constructible otherwise. */
export type UserIdHash = string & { readonly __brand: 'UserIdHash' };

/**
 * One-way hash of a user id, for correlating a user's spans without carrying
 * the id itself.
 *
 * Truncated to 128 bits: enough that two users do not collide, short enough
 * that the attribute stays cheap on every span.
 */
export function hashUserId(userId: string): UserIdHash {
  return createHash('sha256').update(userId).digest('hex').slice(0, 32) as UserIdHash;
}

const setAttribute = (key: string, value: string): void => {
  trace.getActiveSpan()?.setAttribute(key, value);
};

/** Tag the active span with the event the request concerns (`EVT-*`, `CS-*`). */
export const setTraceEventId = (eventId: string): void => setAttribute('jeiger.event_id', eventId);

/** Tag the active span with the RPS game the request concerns (`RPS-*`). */
export const setTraceGameId = (gameId: string): void => setAttribute('jeiger.game_id', gameId);

/** Tag the active span with a hashed user id. Raw ids are rejected by the type. */
export const setTraceUserHash = (userIdHash: UserIdHash): void =>
  setAttribute('jeiger.user_hash', userIdHash);

/** The current trace id, or `undefined` outside a span. Used to stamp log lines. */
export function currentTraceId(): string | undefined {
  return trace.getActiveSpan()?.spanContext().traceId;
}
