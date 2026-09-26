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

import { ROLLOUT_BUCKETS, rolloutBucket } from '../../common/rollout-bucket.js';

// TASK-092c · moved to `common/` so a price test buckets buyers with the same hash.
export { ROLLOUT_BUCKETS, rolloutBucket };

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
