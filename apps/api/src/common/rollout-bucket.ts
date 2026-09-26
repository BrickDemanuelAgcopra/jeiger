/**
 * The deterministic hash bucket behind `FLAG-1`'s percentage rollout and, since
 * TASK-092c, a price test's cohorts — one implementation, so a buyer's price
 * variant is assigned exactly the way a flag rollout is (`sha256(userId:key)`,
 * salted by the key, stable across pods). The reasoning is in
 * `modules/flags/rollout.ts`.
 */

import { createHash } from 'node:crypto';

/**
 * Buckets per flag: 10 000, i.e. one basis point.
 *
 * A hundred buckets would make the *quantisation* error of a whole-percent
 * rollout ±0.5%, which eats a quarter of the ±2% the acceptance criterion
 * allows before the hash's own variance is counted. Ten thousand makes the
 * quantisation negligible and leaves the tolerance to sampling noise, which is
 * what it is meant to cover.
 */
export const ROLLOUT_BUCKETS = 10_000;

/**
 * Which of the {@link ROLLOUT_BUCKETS} buckets this user falls in for this flag.
 *
 * The first four bytes of the digest, big-endian, modulo the bucket count.
 * Taking 32 bits of a 256-bit digest is ample: the bias introduced by
 * `2**32 % 10_000` is roughly one part in 400 000, four orders of magnitude
 * below the tolerance.
 */
export function rolloutBucket(userId: string, key: string): number {
  const digest = createHash('sha256').update(`${userId}:${key}`).digest();
  return digest.readUInt32BE(0) % ROLLOUT_BUCKETS;
}
