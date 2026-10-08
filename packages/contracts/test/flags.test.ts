import { describe, expect, it } from 'vitest';

import { FEATURE_AUDIENCES } from '../src/feature-keys.js';
import {
  FLAG_DEFAULT_RECORD,
  FLAG_PLATFORMS,
  FLAG_STATES,
  FLAG_TARGETING_DIMENSIONS,
  FLAG_USER_TYPES,
  FlagEvaluationSchema,
  FlagRecordSchema,
  FlagTargetingSchema,
  RolloutPercentSchema,
} from '../src/flags.js';

const PLAN_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('vocabulary', () => {
  it('has the four states feature map §37 names', () => {
    expect([...FLAG_STATES].toSorted()).toEqual(['beta', 'disabled', 'enabled', 'rollout']);
  });

  it('has the three platforms feature map §37 names', () => {
    expect([...FLAG_PLATFORMS]).toEqual(['web', 'ios', 'android']);
  });

  it('reuses the plan-builder audiences as user types', () => {
    // Not a copy: a flag aimed at business users and a plan sold to business
    // users have to mean the same thing.
    expect(FLAG_USER_TYPES).toBe(FEATURE_AUDIENCES);
  });

  it('names all nine feature map §37 targeting dimensions plus the beta cohort, early access and brands', () => {
    expect([...FLAG_TARGETING_DIMENSIONS].toSorted()).toEqual([
      'brands',
      'businessCategories',
      'cities',
      'cohort',
      'countries',
      'devices',
      'earlyAccess',
      'groups',
      'networks',
      'plans',
      'platforms',
      'userTypes',
    ]);
  });
});

describe('FlagTargetingSchema', () => {
  it('accepts an empty object — targeting nobody in particular', () => {
    expect(FlagTargetingSchema.safeParse({}).success).toBe(true);
  });

  it('accepts every dimension at once', () => {
    const parsed = FlagTargetingSchema.safeParse({
      countries: ['US', 'CA'],
      cities: ['Austin'],
      userTypes: ['consumer'],
      businessCategories: ['restaurants'],
      plans: [PLAN_ID],
      groups: [PLAN_ID],
      networks: [PLAN_ID],
      devices: ['iPhone17,2'],
      platforms: ['ios'],
      cohort: [PLAN_ID],
      brands: ['acme-dating'],
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a brand that is not a slug (TASK-107a)', () => {
    expect(FlagTargetingSchema.safeParse({ brands: ['Acme Dating'] }).success).toBe(false);
  });

  it('rejects an unknown dimension', () => {
    // The failure this prevents: an administrator believes a flag is restricted
    // and it is in fact open to everyone.
    expect(FlagTargetingSchema.safeParse({ countrys: ['US'] }).success).toBe(false);
  });

  it('rejects an empty list', () => {
    // `countries: []` would read as "no country matches", i.e. off for
    // everyone, which is what the `disabled` state is for.
    expect(FlagTargetingSchema.safeParse({ countries: [] }).success).toBe(false);
  });

  it('rejects values of the wrong shape', () => {
    expect(FlagTargetingSchema.safeParse({ countries: ['usa'] }).success).toBe(false);
    expect(FlagTargetingSchema.safeParse({ platforms: ['windows'] }).success).toBe(false);
    expect(FlagTargetingSchema.safeParse({ plans: ['not-a-uuid'] }).success).toBe(false);
    expect(FlagTargetingSchema.safeParse({ cities: ['  '] }).success).toBe(false);
  });

  it('trims free-text values so a stored rule matches what an admin typed', () => {
    const parsed = FlagTargetingSchema.parse({ cities: [' Austin '] });
    expect(parsed.cities).toEqual(['Austin']);
  });
});

describe('RolloutPercentSchema', () => {
  it('accepts whole percents from 0 to 100', () => {
    for (const value of [0, 10, 50, 100]) {
      expect(RolloutPercentSchema.safeParse(value).success).toBe(true);
    }
  });

  it('rejects anything outside that, including fractions', () => {
    for (const value of [-1, 101, 10.5]) {
      expect(RolloutPercentSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('FlagRecordSchema', () => {
  it('parses a stored row', () => {
    const parsed = FlagRecordSchema.safeParse({
      state: 'rollout',
      rolloutPct: 10,
      targeting: { countries: ['US'] },
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects an unknown state', () => {
    expect(FlagRecordSchema.safeParse({ state: 'on', rolloutPct: 0, targeting: {} }).success).toBe(
      false,
    );
  });
});

describe('FLAG_DEFAULT_RECORD', () => {
  it('is off — a flag with no row hides its feature', () => {
    expect(FLAG_DEFAULT_RECORD).toEqual({ state: 'disabled', rolloutPct: 0, targeting: {} });
    expect(FlagRecordSchema.safeParse(FLAG_DEFAULT_RECORD).success).toBe(true);
  });

  it('is frozen, so a caller cannot turn every unseeded flag on', () => {
    expect(Object.isFrozen(FLAG_DEFAULT_RECORD)).toBe(true);
    expect(Object.isFrozen(FLAG_DEFAULT_RECORD.targeting)).toBe(true);
  });
});

describe('FlagEvaluationSchema', () => {
  it('is booleans only', () => {
    expect(FlagEvaluationSchema.safeParse({ flags: { date_events: false } }).success).toBe(true);
  });

  it('refuses anything that would leak a rule', () => {
    expect(
      FlagEvaluationSchema.safeParse({
        flags: { date_events: false },
        targeting: { countries: ['US'] },
      }).success,
    ).toBe(false);
    expect(FlagEvaluationSchema.safeParse({ flags: { date_events: 'rollout' } }).success).toBe(
      false,
    );
  });
});
