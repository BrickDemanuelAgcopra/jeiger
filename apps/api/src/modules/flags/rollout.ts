/**
 * Deterministic percentage rollout (`FLAG-1`).
 *
 * The requirement is one line — "deterministic % rollout by hashing
 * `userId+key`" — and three properties follow from it:
 *
 * **Deterministic.** The same user gets the same answer on every request, from
 * every pod, forever. A flag that flickered as a user navigated would be worse
 * than one that was simply on: half-migrated state, a checkout that changes
 * shape between two pages.
 *
 * **Salted by the key.** `sha256(userId + ':' + key)` rather than
 * `sha256(userId)`, so two flags at 10% do not both land on the same tenth of
 * the userbase. Without the salt, the first cohort to receive a 10% rollout
 * would receive every subsequent one, and a bad experience would concentrate on
 * the same people.
 *
 * **Monotonic in the percentage.** The bucket is a property of (user, key)
 * alone, so raising 10% → 25% keeps everyone who was already in. PDD §19 walks
 * `masonry_home_v2` from 10% to 100%; a scheme that reshuffled at each step
 * would take the feature away from users who had it.
 *
 * SHA-256 rather than a cheap non-cryptographic hash: this is not a hot inner
 * loop (one hash per flag per request, behind a Redis cache), and the uniformity
 * is what the ±2% acceptance test is actually asserting. A weak hash with
 * clustering in the low bits would fail it in a way that is tedious to diagnose.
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

/**
 * Is this user inside a `rolloutPct` rollout of this flag?
 *
 * `0` is off for everyone and `100` is on for everyone — both exactly, not
 * approximately, because a rollout dialled to 0 during an incident must take
 * the feature away from *every* user and one left at 100 must not withhold it
 * from a handful.
 */
export function isInRollout(userId: string, key: string, rolloutPct: number): boolean {
  if (rolloutPct <= 0) return false;
  if (rolloutPct >= 100) return true;
  return rolloutBucket(userId, key) < rolloutPct * (ROLLOUT_BUCKETS / 100);
}
