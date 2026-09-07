/**
 * The deterministic rollout hash (P08 acceptance: "property test: rollout
 * distribution within ±2% at 10k users").
 *
 * Four properties, and each one is a rollout that would otherwise go wrong in a
 * way nobody notices until it is live:
 *
 *  - **Distribution.** 10% has to mean roughly 10%, or PDD §19's staged
 *    `masonry_home_v2` release is measuring something other than what it thinks.
 *  - **Determinism.** A user who sees the feature on one request sees it on the
 *    next, from any pod.
 *  - **Monotonicity.** Raising the percentage never takes the feature away from
 *    someone who had it.
 *  - **Independence.** Two flags at 10% do not land on the same tenth of the
 *    userbase.
 *
 * The user ids are uuids generated from a fixed seed rather than `user-0`,
 * `user-1`, … : sequential strings differ in one or two characters, and a hash
 * that failed to diffuse them would still pass a test built on them while
 * clustering badly on real ids.
 */

import { describe, expect, it } from 'vitest';

import { ROLLOUT_BUCKETS, isInRollout, rolloutBucket } from '../../../src/modules/flags/rollout.js';

const POPULATION = 10_000;
/** The acceptance criterion, in percentage points. */
const TOLERANCE_PCT = 2;

/**
 * A small deterministic PRNG (mulberry32), so the population is the same on
 * every run and a failure is reproducible rather than a flake to re-run.
 */
function seededUuids(count: number, seed: number): string[] {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const hex = (length: number): string =>
    Array.from({ length }, () => Math.floor(next() * 16).toString(16)).join('');

  return Array.from(
    { length: count },
    () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`,
  );
}

const USERS = seededUuids(POPULATION, 20_260_908);

function shareOn(key: string, pct: number): number {
  const on = USERS.filter((userId) => isInRollout(userId, key, pct)).length;
  return (on / POPULATION) * 100;
}

describe('rolloutBucket', () => {
  it('is deterministic for one user and one flag', () => {
    const first = rolloutBucket(USERS[0] ?? '', 'masonry_home_v2');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(rolloutBucket(USERS[0] ?? '', 'masonry_home_v2')).toBe(first);
    }
  });

  it('stays inside the bucket range', () => {
    for (const userId of USERS.slice(0, 200)) {
      const bucket = rolloutBucket(userId, 'date_events');
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(ROLLOUT_BUCKETS);
    }
  });

  it('salts by the flag key', () => {
    // Without the salt these would be equal for every user, and the first
    // cohort to receive a 10% rollout would receive every later one.
    const differing = USERS.slice(0, 500).filter(
      (userId) => rolloutBucket(userId, 'date_events') !== rolloutBucket(userId, 'gift_this'),
    );
    expect(differing.length).toBeGreaterThan(490);
  });
});

describe('isInRollout distribution (acceptance: within ±2% at 10 000 users)', () => {
  for (const pct of [1, 5, 10, 25, 50, 75, 90, 99]) {
    it(`puts ${pct}% of 10 000 users in, within ${TOLERANCE_PCT} points`, () => {
      expect(Math.abs(shareOn('masonry_home_v2', pct) - pct)).toBeLessThanOrEqual(TOLERANCE_PCT);
    });
  }

  it('holds for a different flag key', () => {
    // The salt must not skew any one flag: the same population, hashed with a
    // different key, has to land on the same share.
    expect(Math.abs(shareOn('ai_photo_feedback', 10) - 10)).toBeLessThanOrEqual(TOLERANCE_PCT);
  });
});

describe('isInRollout edges', () => {
  it('is off for everyone at 0 — exactly, not approximately', () => {
    // A rollout dialled to 0 during an incident has to take the feature away
    // from every user, not from 98% of them.
    expect(USERS.every((userId) => !isInRollout(userId, 'date_events', 0))).toBe(true);
  });

  it('is on for everyone at 100', () => {
    expect(USERS.every((userId) => isInRollout(userId, 'date_events', 100))).toBe(true);
  });

  it('treats a nonsensical percentage as its nearest edge', () => {
    // The column has a CHECK constraint and the DTO validates, so this is
    // defence in depth — but "off" and "on" are the only safe readings.
    expect(isInRollout(USERS[0] ?? '', 'date_events', -10)).toBe(false);
    expect(isInRollout(USERS[0] ?? '', 'date_events', 250)).toBe(true);
  });
});

describe('monotonicity', () => {
  it('never removes a user as the percentage rises (PDD §19: 10% → 100%)', () => {
    const previouslyIn = new Set<string>();

    for (const pct of [10, 25, 50, 75, 100]) {
      const nowIn = new Set(USERS.filter((userId) => isInRollout(userId, 'masonry_home_v2', pct)));
      for (const userId of previouslyIn) {
        expect(nowIn.has(userId), `${userId} lost the feature at ${pct}%`).toBe(true);
      }
      for (const userId of nowIn) previouslyIn.add(userId);
    }
  });
});
