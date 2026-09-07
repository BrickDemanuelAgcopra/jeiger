/**
 * What one `Idempotency-Key` reservation stores in Redis, and how it is keyed.
 *
 * Kept apart from the interceptor so the two decisions that matter are testable
 * on their own: what the fingerprint covers, and what a stored record has to
 * contain for a replay to be indistinguishable from the original response.
 */

import { createHash } from 'node:crypto';

import { z } from 'zod';

/** 24 hours (CLAUDE.md / the task brief). Long enough for any client retry policy. */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/**
 * The largest response body that is stored for replay.
 *
 * Bounded because a record is written on every mutating request that carries a
 * key, and an unbounded write from a response body is a way to fill Redis.
 * 256 KiB matches the request body-parser limit in `bootstrap.ts`; nothing this
 * API returns from a mutation approaches it.
 */
export const MAX_REPLAYABLE_BODY_BYTES = 256 * 1_024;

/** Format of the header value. Loose enough for a UUID, a ULID or a Stripe-style id. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,255}$/u;

export const IdempotencyRecordSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('in_progress'),
    fingerprint: z.string(),
  }),
  z.strictObject({
    state: z.literal('completed'),
    fingerprint: z.string(),
    status: z.int(),
    /** `null` when the response was larger than {@link MAX_REPLAYABLE_BODY_BYTES}. */
    body: z.string().nullable(),
  }),
]);

export type IdempotencyRecord = z.infer<typeof IdempotencyRecordSchema>;

/**
 * The Redis key.
 *
 * Scoped by subject so one caller's key cannot collide with another's — two
 * clients that both generate `retry-1` must not see each other's responses.
 * Unauthenticated callers share the `anon` scope, which makes a collision
 * between them a 409 rather than a leak: conservative in the only direction
 * that is safe.
 */
export function idempotencyRedisKey(subject: string, key: string): string {
  return `idem:${subject}:${key}`;
}

/**
 * Identifies *which request* a key was used for.
 *
 * Method, path and body: replaying a key against a different endpoint, or with
 * a changed amount, is a client bug and answering it with the first response
 * would silently drop the second request. Hashed rather than stored, because
 * the body it covers is the part of the request most likely to be PII.
 */
export function requestFingerprint(method: string, path: string, body: unknown): string {
  return createHash('sha256')
    .update(method.toUpperCase())
    .update('\n')
    .update(path)
    .update('\n')
    .update(stableStringify(body))
    .digest('hex');
}

/**
 * JSON with object keys in a fixed order.
 *
 * `JSON.stringify` preserves insertion order, so `{a,b}` and `{b,a}` — the same
 * request, serialised by two versions of a client — would otherwise fingerprint
 * differently and turn a legitimate retry into a 409.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);

  return `{${entries.join(',')}}`;
}
