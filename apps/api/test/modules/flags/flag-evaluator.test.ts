/**
 * The targeting matrix and the four states (P08 acceptance: "targeting matrix
 * unit tests").
 *
 * The rules under test are ADR-015's, and they are the ones an administrator
 * relies on when they restrict a flag to a country for a legal reason. Two of
 * them are worth stating before the assertions, because they are the ones a
 * reasonable person would guess the other way:
 *
 *  - a dimension the *context* cannot answer **fails** rather than being
 *    ignored, so an unknown country does not slip past `countries: ['US']`;
 *  - `cohort` is the `beta` state's audience, **not** a filter on the other
 *    three, so a cohorted flag at `rollout 50%` still reaches half of everyone.
 *
 * Pure functions, no container: this is a statement about targeting, not about
 * Redis or PostgreSQL.
 */

import type { FlagContext, FlagRecord, FlagState, FlagTargeting } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { evaluateFlag, matchesTargeting } from '../../../src/modules/flags/flag-evaluator.js';

const USER = 'c0ffee00-0000-4000-8000-000000000001';
const OTHER_USER = 'c0ffee00-0000-4000-8000-000000000002';
const PLAN = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const GROUP = '3f2504e0-4f89-41d3-9a0c-0305e82c3302';
const NETWORK = '3f2504e0-4f89-41d3-9a0c-0305e82c3303';

function record(state: FlagState, targeting: FlagTargeting = {}, rolloutPct = 0): FlagRecord {
  return { state, rolloutPct, targeting };
}

/**
 * One row per targeting dimension: a rule, a context that satisfies it, and a
 * context that does not. The "missing" case is generated from each row rather
 * than written out — an empty context must fail *every* constrained dimension,
 * and a table is the only way that stays true when a tenth dimension is added.
 */
const DIMENSIONS: {
  name: string;
  targeting: FlagTargeting;
  matching: FlagContext;
  mismatching: FlagContext;
}[] = [
  {
    name: 'countries',
    targeting: { countries: ['US', 'CA'] },
    matching: { country: 'CA' },
    mismatching: { country: 'GB' },
  },
  {
    name: 'cities',
    targeting: { cities: ['Austin'] },
    matching: { city: 'Austin' },
    mismatching: { city: 'Dallas' },
  },
  {
    name: 'userTypes',
    targeting: { userTypes: ['business'] },
    matching: { userType: 'business' },
    mismatching: { userType: 'consumer' },
  },
  {
    name: 'businessCategories',
    targeting: { businessCategories: ['restaurants'] },
    matching: { businessCategory: 'restaurants' },
    mismatching: { businessCategory: 'barbers' },
  },
  {
    name: 'plans',
    targeting: { plans: [PLAN] },
    matching: { planId: PLAN },
    mismatching: { planId: GROUP },
  },
  {
    name: 'groups',
    targeting: { groups: [GROUP] },
    matching: { groupIds: [NETWORK, GROUP] },
    mismatching: { groupIds: [NETWORK] },
  },
  {
    name: 'networks',
    targeting: { networks: [NETWORK] },
    matching: { networkIds: [NETWORK] },
    mismatching: { networkIds: [GROUP] },
  },
  {
    name: 'devices',
    targeting: { devices: ['iPhone17,2'] },
    matching: { device: 'iPhone17,2' },
    mismatching: { device: 'Pixel 10' },
  },
  {
    name: 'platforms',
    targeting: { platforms: ['ios'] },
    matching: { platform: 'ios' },
    mismatching: { platform: 'web' },
  },
];

describe('matchesTargeting — one dimension at a time', () => {
  it('matches everyone when the rule is empty', () => {
    expect(matchesTargeting({}, {})).toBe(true);
    expect(matchesTargeting({}, { country: 'US' })).toBe(true);
  });

  for (const dimension of DIMENSIONS) {
    describe(dimension.name, () => {
      it('matches a context inside the rule', () => {
        expect(matchesTargeting(dimension.targeting, dimension.matching)).toBe(true);
      });

      it('does not match a context outside it', () => {
        expect(matchesTargeting(dimension.targeting, dimension.mismatching)).toBe(false);
      });

      it('does not match a context that cannot answer it', () => {
        // Deny-by-default. The alternative — treating "unknown" as "allowed" —
        // hands every anonymous request a regionally gated feature.
        expect(matchesTargeting(dimension.targeting, {})).toBe(false);
      });
    });
  }
});

describe('matchesTargeting — combining', () => {
  it('is OR within one dimension', () => {
    const targeting: FlagTargeting = { countries: ['US', 'CA', 'GB'] };
    for (const country of ['US', 'CA', 'GB']) {
      expect(matchesTargeting(targeting, { country })).toBe(true);
    }
  });

  it('is AND across dimensions', () => {
    const targeting: FlagTargeting = { countries: ['US'], platforms: ['ios'] };
    expect(matchesTargeting(targeting, { country: 'US', platform: 'ios' })).toBe(true);
    expect(matchesTargeting(targeting, { country: 'US', platform: 'web' })).toBe(false);
    expect(matchesTargeting(targeting, { country: 'GB', platform: 'ios' })).toBe(false);
  });

  it('matches a group rule on any overlap', () => {
    expect(matchesTargeting({ groups: [GROUP, NETWORK] }, { groupIds: [NETWORK] })).toBe(true);
  });

  it('does not match an empty membership list', () => {
    expect(matchesTargeting({ groups: [GROUP] }, { groupIds: [] })).toBe(false);
  });

  it('folds case and whitespace on free-text dimensions', () => {
    // "Austin" typed into the flag manager has to match "austin" arriving from
    // a geocoder — the vocabulary is not ours to normalise otherwise.
    expect(matchesTargeting({ cities: ['Austin'] }, { city: ' austin ' })).toBe(true);
    expect(matchesTargeting({ devices: ['iPhone17,2'] }, { device: 'iphone17,2' })).toBe(true);
  });

  it('compares closed vocabularies exactly', () => {
    // Country codes, plans, platforms and user types are validated on the way
    // in, so a case-insensitive comparison here would only hide a bad row.
    expect(matchesTargeting({ countries: ['US'] }, { country: 'us' })).toBe(false);
  });

  it('ignores cohort — it is the beta audience, not a filter', () => {
    expect(matchesTargeting({ cohort: [OTHER_USER] }, { userId: USER })).toBe(true);
  });
});

describe('evaluateFlag — states', () => {
  it('disabled is off, whatever the targeting says', () => {
    expect(
      evaluateFlag('date_events', record('disabled', { countries: ['US'] }, 100), {
        userId: USER,
        country: 'US',
      }),
    ).toBe(false);
  });

  it('enabled is on for everyone when untargeted', () => {
    expect(evaluateFlag('date_events', record('enabled'), {})).toBe(true);
  });

  it('enabled still respects targeting', () => {
    const flag = record('enabled', { countries: ['US'] });
    expect(evaluateFlag('date_events', flag, { country: 'US' })).toBe(true);
    expect(evaluateFlag('date_events', flag, { country: 'GB' })).toBe(false);
    expect(evaluateFlag('date_events', flag, {})).toBe(false);
  });

  it('beta is on only for the cohort', () => {
    const flag = record('beta', { cohort: [USER] });
    expect(evaluateFlag('bee_pilot', flag, { userId: USER })).toBe(true);
    expect(evaluateFlag('bee_pilot', flag, { userId: OTHER_USER })).toBe(false);
  });

  it('beta with no cohort is on for nobody', () => {
    // An empty allow-list is an empty audience; the flag manager offers
    // `enabled` for "everyone".
    expect(evaluateFlag('bee_pilot', record('beta'), { userId: USER })).toBe(false);
  });

  it('beta also respects targeting', () => {
    const flag = record('beta', { cohort: [USER], countries: ['US'] });
    expect(evaluateFlag('bee_pilot', flag, { userId: USER, country: 'US' })).toBe(true);
    expect(evaluateFlag('bee_pilot', flag, { userId: USER, country: 'GB' })).toBe(false);
  });

  it('rollout is on for a user inside the bucket and off outside it', () => {
    // 100 and 0 pin both ends without depending on where any one user hashes.
    expect(evaluateFlag('masonry_home_v2', record('rollout', {}, 100), { userId: USER })).toBe(
      true,
    );
    expect(evaluateFlag('masonry_home_v2', record('rollout', {}, 0), { userId: USER })).toBe(false);
  });

  it('rollout applies targeting before the bucket', () => {
    const flag = record('rollout', { countries: ['US'] }, 100);
    expect(evaluateFlag('masonry_home_v2', flag, { userId: USER, country: 'US' })).toBe(true);
    expect(evaluateFlag('masonry_home_v2', flag, { userId: USER, country: 'GB' })).toBe(false);
  });

  it('is per-key: the same user hashes differently for two flags', () => {
    // Not an assertion about which flag is on — only that the key participates,
    // which is what keeps two 10% rollouts independent.
    const buckets = new Set(
      ['date_events', 'gift_this', 'masonry_home_v2', 'travel_mode'].map(
        (key) =>
          [1, 2, 3, 5, 8, 13, 21, 34].filter((pct) =>
            evaluateFlag(key, record('rollout', {}, pct), { userId: USER }),
          ).length,
      ),
    );
    expect(buckets.size).toBeGreaterThan(1);
  });
});

describe('evaluateFlag — anonymous callers', () => {
  it('resolves an untargeted enabled flag on', () => {
    expect(evaluateFlag('masonry_home_v2', record('enabled'), {})).toBe(true);
  });

  it('resolves beta off — no identity is not a membership', () => {
    expect(evaluateFlag('bee_pilot', record('beta', { cohort: [USER] }), {})).toBe(false);
  });

  it('resolves rollout off even at 100% — there is nothing to hash', () => {
    // The alternative would be to let every signed-out visitor into a rollout
    // that is meant to be a measured share of identified users.
    expect(evaluateFlag('masonry_home_v2', record('rollout', {}, 100), {})).toBe(false);
  });
});
