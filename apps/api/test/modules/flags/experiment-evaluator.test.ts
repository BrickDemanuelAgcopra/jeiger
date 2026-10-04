/**
 * The experiment assignment rule (TASK-105a acceptance: "deterministic
 * assignment; … cohort gating").
 *
 * - **Determinism.** One person, one arm, every call — and raising the
 *   traffic share never moves anybody already in.
 * - **Distribution.** The arms' shares hold within ±2 points at 10 000 people,
 *   the flags' own tolerance.
 * - **Cohort gating.** The Bee pilot's invite list and countries are
 *   `bee_pilot`'s `beta` cohort and `countries` (ADR-015). Composed here with
 *   the *real* `evaluateFlag`, so "out of the cohort" and "in the cohort but in
 *   the wrong country" are each shown to keep a person in no arm at all.
 */

import type { FlagContext, FlagRecord } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { rolloutBucket } from '../../../src/common/rollout-bucket.js';
import {
  assignExperiment,
  trafficSalt,
  variantSalt,
  type AssignableExperiment,
} from '../../../src/modules/flags/experiments/experiment-evaluator.js';
import { evaluateFlag } from '../../../src/modules/flags/flag-evaluator.js';

/** mulberry32 uuids, as `rollout.test.ts` makes them: a fixed, diffuse population. */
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

const USERS = seededUuids(10_000, 20_261_003);
const ALICE = USERS[0]!;

const experiment = (overrides: Partial<AssignableExperiment> = {}): AssignableExperiment => ({
  key: 'liked_you_layout_2026_10',
  state: 'running',
  variants: [
    { key: 'grid', weightBps: 5_000 },
    { key: 'list', weightBps: 5_000 },
  ],
  audience: {},
  trafficPct: 100,
  ...overrides,
});

const signedIn = (userId: string, extra: FlagContext = {}): FlagContext => ({ userId, ...extra });

describe('the gates, in order', () => {
  it('assigns a running experiment to a signed-in person the flag admits', () => {
    const result = assignExperiment(experiment(), true, signedIn(ALICE));
    expect(result.excludedBy).toBeNull();
    expect(['grid', 'list']).toContain(result.variant);
  });

  it.each(['draft', 'paused', 'concluded'] as const)('assigns nobody while %s', (state) => {
    expect(assignExperiment(experiment({ state }), true, signedIn(ALICE))).toEqual({
      variant: null,
      excludedBy: 'not_running',
    });
  });

  it('assigns nobody anonymous', () => {
    expect(assignExperiment(experiment(), true, {}).excludedBy).toBe('anonymous');
  });

  it('assigns nobody the surface flag keeps out', () => {
    expect(assignExperiment(experiment(), false, signedIn(ALICE)).excludedBy).toBe('flag');
  });

  it('applies the audience with the flags’ rules — an unanswered dimension does not match', () => {
    const usOnly = experiment({ audience: { countries: ['US'] } });
    expect(
      assignExperiment(usOnly, true, signedIn(ALICE, { country: 'US' })).excludedBy,
    ).toBeNull();
    expect(assignExperiment(usOnly, true, signedIn(ALICE, { country: 'GB' })).excludedBy).toBe(
      'audience',
    );
    expect(assignExperiment(usOnly, true, signedIn(ALICE)).excludedBy).toBe('audience');
  });

  it('treats an audience cohort as the only people who may be in', () => {
    const listed = experiment({ audience: { cohort: [USERS[1]!] } });
    expect(assignExperiment(listed, true, signedIn(USERS[1]!)).excludedBy).toBeNull();
    expect(assignExperiment(listed, true, signedIn(ALICE)).excludedBy).toBe('cohort');
  });

  it('lets nobody in at 0% and everybody at 100%, exactly', () => {
    for (const userId of USERS.slice(0, 500)) {
      expect(
        assignExperiment(experiment({ trafficPct: 0 }), true, signedIn(userId)).excludedBy,
      ).toBe('traffic');
      expect(
        assignExperiment(experiment({ trafficPct: 100 }), true, signedIn(userId)).excludedBy,
      ).toBeNull();
    }
  });
});

describe('determinism', () => {
  it('gives one person the same arm on every call', () => {
    const first = assignExperiment(experiment(), true, signedIn(ALICE)).variant;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect(assignExperiment(experiment(), true, signedIn(ALICE)).variant).toBe(first);
    }
  });

  it('is the flags’ hash with the experiment key as the salt', () => {
    const bucket = rolloutBucket(ALICE, variantSalt('liked_you_layout_2026_10'));
    expect(assignExperiment(experiment(), true, signedIn(ALICE)).variant).toBe(
      bucket < 5_000 ? 'grid' : 'list',
    );
  });

  it('salts whether and which independently', () => {
    expect(trafficSalt('x')).not.toBe(variantSalt('x'));
    // Among the people let in at 50%, both arms appear in roughly equal measure:
    // were the salts one, everyone in would land in the arm below 5 000.
    const inAt50 = USERS.map((userId) =>
      assignExperiment(experiment({ trafficPct: 50 }), true, signedIn(userId)),
    ).filter((result) => result.variant !== null);
    const grid = inAt50.filter((result) => result.variant === 'grid').length / inAt50.length;
    expect(grid).toBeGreaterThan(0.47);
    expect(grid).toBeLessThan(0.53);
  });

  it('keeps everyone in their arm as the traffic share rises', () => {
    const at = (trafficPct: number) =>
      USERS.map(
        (userId) => assignExperiment(experiment({ trafficPct }), true, signedIn(userId)).variant,
      );
    const ten = at(10);
    const sixty = at(60);
    const hundred = at(100);
    ten.forEach((variant, index) => {
      if (variant === null) return;
      expect(sixty[index]).toBe(variant);
      expect(hundred[index]).toBe(variant);
    });
    expect(ten.filter((variant) => variant !== null).length).toBeLessThan(
      sixty.filter((variant) => variant !== null).length,
    );
  });

  it('gives two experiments on one population independent splits', () => {
    const a = USERS.map((userId) => assignExperiment(experiment(), true, signedIn(userId)).variant);
    const b = USERS.map(
      (userId) =>
        assignExperiment(experiment({ key: 'liked_you_layout_2027_01' }), true, signedIn(userId))
          .variant,
    );
    const same = a.filter((variant, index) => variant === b[index]).length / USERS.length;
    expect(same).toBeGreaterThan(0.47);
    expect(same).toBeLessThan(0.53);
  });
});

describe('distribution', () => {
  it.each([
    [5_000, 5_000],
    [9_000, 1_000],
    [2_500, 7_500],
  ])('holds a %i/%i split within ±2 points at 10 000 people', (grid, list) => {
    const split = experiment({
      variants: [
        { key: 'grid', weightBps: grid },
        { key: 'list', weightBps: list },
      ],
    });
    const share =
      USERS.filter((userId) => assignExperiment(split, true, signedIn(userId)).variant === 'grid')
        .length / USERS.length;
    expect(Math.abs(share * 100 - grid / 100)).toBeLessThanOrEqual(2);
  });

  it('holds the traffic share within ±2 points', () => {
    const inAt30 = USERS.filter(
      (userId) =>
        assignExperiment(experiment({ trafficPct: 30 }), true, signedIn(userId)).variant !== null,
    ).length;
    expect(Math.abs((inAt30 / USERS.length) * 100 - 30)).toBeLessThanOrEqual(2);
  });
});

describe('cohort gating — the Bee pilot', () => {
  const invited = USERS.slice(0, 50);
  const beePilot: FlagRecord = {
    state: 'beta',
    rolloutPct: 0,
    targeting: { cohort: invited, countries: ['GB'] },
  };
  const bee = experiment({
    key: 'bee_pilot_2026_10',
    variants: [
      { key: 'swipe', weightBps: 5_000 },
      { key: 'bee', weightBps: 5_000 },
    ],
  });
  const arm = (userId: string, country?: string) => {
    const context = signedIn(userId, country === undefined ? {} : { country });
    return assignExperiment(bee, evaluateFlag('bee_pilot', beePilot, context), context);
  };

  it('splits the invited cohort in its country between the two arms', () => {
    const arms = invited.map((userId) => arm(userId, 'GB').variant);
    expect(arms.every((variant) => variant === 'swipe' || variant === 'bee')).toBe(true);
    expect(arms).toContain('bee');
    expect(arms).toContain('swipe');
  });

  it('puts nobody outside the invite list in any arm, wherever they are', () => {
    for (const userId of USERS.slice(50, 2_050)) {
      expect(arm(userId, 'GB')).toEqual({ variant: null, excludedBy: 'flag' });
    }
  });

  it('puts an invited person outside the pilot’s countries — or with no country — in no arm', () => {
    for (const userId of invited) {
      expect(arm(userId, 'US').excludedBy).toBe('flag');
      expect(arm(userId).excludedBy).toBe('flag');
    }
  });

  it('puts nobody in while the flag is off, invited or not', () => {
    const off: FlagRecord = { ...beePilot, state: 'disabled' };
    for (const userId of invited) {
      const context = signedIn(userId, { country: 'GB' });
      expect(
        assignExperiment(bee, evaluateFlag('bee_pilot', off, context), context).variant,
      ).toBeNull();
    }
  });
});
