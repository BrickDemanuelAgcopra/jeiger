import { describe, expect, it } from 'vitest';
import {
  ENTITLING_SUBSCRIPTION_STATUSES,
  PLANS_PATH,
  PLAN_CATALOGUE,
  PLAN_INTERVALS,
  PlanEntitlementSchema,
  PlanEntitlementsInputSchema,
  PlanInputSchema,
  QUOTA_PERIODS,
  SUBSCRIPTION_STATUSES,
  defaultPlanSlug,
  liveSubscriptionOf,
  entitlementValueSchemaFor,
  mergeEntitlementValues,
  parseEntitlementValue,
  planCatalogueEntry,
  plansPath,
  subscriptionEntitles,
  type EntitlementValue,
} from '../src/plans.js';
import { FEATURE_KEYS, FEATURE_KEY_META, type FeatureKey } from '../src/feature-keys.js';

const BOOLEAN_KEY: FeatureKey = 'event.create.date';
const LIMIT_KEY: FeatureKey = 'groups.max';
const QUOTA_KEY: FeatureKey = 'dating.superswipe';

describe('PLAN_CATALOGUE', () => {
  it('holds the fourteen plans PLAN-1 names', () => {
    expect(PLAN_CATALOGUE).toHaveLength(14);
    expect(PLAN_CATALOGUE.map((plan) => plan.slug)).toEqual([
      'free',
      'plus',
      'boost',
      'premium',
      'premium_plus',
      'free_page',
      'upgrade_package',
      'ads',
      'guest_manager',
      'ai_receptionist',
      'enterprise',
      'organizer_starter',
      'organizer_standard',
      'organizer_pro',
    ]);
  });

  it('has no duplicate slugs', () => {
    const slugs = PLAN_CATALOGUE.map((plan) => plan.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('sources every plan', () => {
    for (const plan of PLAN_CATALOGUE) expect(plan.source.length).toBeGreaterThan(0);
  });

  it('names at most one default plan per audience', () => {
    for (const audience of ['consumer', 'business', 'organizer'] as const) {
      const defaults = PLAN_CATALOGUE.filter(
        (plan) => plan.audience === audience && plan.isDefault,
      );
      expect(defaults.length).toBeLessThanOrEqual(1);
    }
  });

  it('gives consumers and businesses a free tier and organizers none', () => {
    // PLAN-1 names "Free" and "Free page"; the organizer ladder starts at
    // Starter, so an organizer with no subscription resolves against no plan.
    expect(defaultPlanSlug('consumer')).toBe('free');
    expect(defaultPlanSlug('business')).toBe('free_page');
    expect(defaultPlanSlug('organizer')).toBeUndefined();
  });

  it('looks a plan up by slug', () => {
    expect(planCatalogueEntry('premium_plus')?.name).toBe('Premium+');
    expect(planCatalogueEntry('nope')).toBeUndefined();
  });
});

describe('entitlementValueSchemaFor', () => {
  it('gives every catalogued feature key a schema', () => {
    for (const key of FEATURE_KEYS) expect(entitlementValueSchemaFor(key)).toBeDefined();
  });

  it('accepts a bare boolean on a boolean key and nothing else', () => {
    const schema = entitlementValueSchemaFor(BOOLEAN_KEY);
    expect(schema.safeParse(true).success).toBe(true);
    expect(schema.safeParse({ limit: 3 }).success).toBe(false);
    expect(schema.safeParse({ limit: 3, period: 'weekly' }).success).toBe(false);
  });

  it('accepts a limit on a limit key and refuses a period', () => {
    const schema = entitlementValueSchemaFor(LIMIT_KEY);
    expect(schema.safeParse({ limit: 5 }).success).toBe(true);
    expect(schema.safeParse({ limit: null }).success).toBe(true);
    expect(schema.safeParse({ limit: 5, period: 'weekly' }).success).toBe(false);
    expect(schema.safeParse(true).success).toBe(false);
  });

  it('requires a period on a quota key', () => {
    const schema = entitlementValueSchemaFor(QUOTA_KEY);
    expect(schema.safeParse({ limit: 5, period: 'weekly' }).success).toBe(true);
    expect(schema.safeParse({ limit: 5 }).success).toBe(false);
    expect(schema.safeParse({ limit: 5, period: 'fortnightly' }).success).toBe(false);
  });

  it('refuses a negative allowance', () => {
    expect(entitlementValueSchemaFor(LIMIT_KEY).safeParse({ limit: -1 }).success).toBe(false);
  });
});

describe('parseEntitlementValue', () => {
  it('refuses a key that is not catalogued', () => {
    expect(parseEntitlementValue('dating.telepathy', true).success).toBe(false);
  });

  it('validates against the shape the key requires', () => {
    expect(parseEntitlementValue(QUOTA_KEY, { limit: 1, period: 'daily' }).success).toBe(true);
    expect(parseEntitlementValue(QUOTA_KEY, true).success).toBe(false);
  });
});

describe('mergeEntitlementValues', () => {
  it('ORs two booleans', () => {
    expect(mergeEntitlementValues(false, false)).toBe(false);
    expect(mergeEntitlementValues(false, true)).toBe(true);
    expect(mergeEntitlementValues(true, false)).toBe(true);
  });

  it('takes the larger limit, never the sum', () => {
    expect(mergeEntitlementValues({ limit: 3 }, { limit: 5 })).toEqual({ limit: 5 });
    expect(mergeEntitlementValues({ limit: 5 }, { limit: 3 })).toEqual({ limit: 5 });
  });

  it('lets unlimited win from either side', () => {
    expect(mergeEntitlementValues({ limit: 99 }, { limit: null })).toEqual({ limit: null });
    expect(mergeEntitlementValues({ limit: null }, { limit: 99 })).toEqual({ limit: null });
  });

  it('takes the shorter period when two quota grants disagree', () => {
    // Daily refills sooner than weekly, so at equal limits it is the more
    // generous of the two.
    expect(
      mergeEntitlementValues({ limit: 5, period: 'weekly' }, { limit: 5, period: 'daily' }),
    ).toEqual({ limit: 5, period: 'daily' });
    expect(
      mergeEntitlementValues({ limit: 5, period: 'daily' }, { limit: 5, period: 'monthly' }),
    ).toEqual({ limit: 5, period: 'daily' });
  });

  it('is commutative and associative over a mixed set of limits', () => {
    const values: EntitlementValue[] = [{ limit: 2 }, { limit: 7 }, { limit: 4 }];
    const forwards = values.reduce((left, right) => mergeEntitlementValues(left, right));
    const backwards = values
      .toReversed()
      .reduce((left, right) => mergeEntitlementValues(left, right));
    expect(forwards).toEqual(backwards);
    expect(forwards).toEqual({ limit: 7 });
  });

  it('cannot widen a grant when the two shapes disagree', () => {
    // A corrupt pairing keeps the accumulated value rather than adopting the
    // other shape, so a bad row can never turn "not granted" into "granted".
    expect(mergeEntitlementValues(false, { limit: 10 })).toBe(false);
    expect(mergeEntitlementValues({ limit: 1 }, { limit: 10, period: 'daily' })).toEqual({
      limit: 1,
    });
  });
});

describe('PlanEntitlementSchema', () => {
  it('refuses a value whose shape does not match its key', () => {
    expect(PlanEntitlementSchema.safeParse({ featureKey: BOOLEAN_KEY, value: true }).success).toBe(
      true,
    );
    expect(
      PlanEntitlementSchema.safeParse({ featureKey: BOOLEAN_KEY, value: { limit: 1 } }).success,
    ).toBe(false);
  });
});

describe('PlanEntitlementsInputSchema', () => {
  it('refuses the same feature key twice', () => {
    const parsed = PlanEntitlementsInputSchema.safeParse({
      entitlements: [
        { featureKey: BOOLEAN_KEY, value: true },
        { featureKey: BOOLEAN_KEY, value: false },
      ],
    });
    expect(parsed.success).toBe(false);
  });

  it('accepts an empty matrix — the state every seeded plan ships in', () => {
    expect(PlanEntitlementsInputSchema.safeParse({ entitlements: [] }).success).toBe(true);
  });
});

describe('PlanInputSchema', () => {
  const base = { name: 'Premium', interval: 'monthly' as const };

  it('defaults everything a draft plan leaves unset', () => {
    const parsed = PlanInputSchema.parse(base);
    expect(parsed).toMatchObject({
      status: 'draft',
      isDefault: false,
      trialDays: 0,
      graceDays: 0,
      addons: [],
      geoPricing: {},
      categoryEligibility: [],
      countryEligibility: [],
    });
  });

  it('refuses an active plan with no price', () => {
    const parsed = PlanInputSchema.safeParse({ ...base, status: 'active' });
    expect(parsed.success).toBe(false);
  });

  it('lets the audience default be active with no price', () => {
    const parsed = PlanInputSchema.safeParse({
      ...base,
      interval: 'lifetime',
      status: 'active',
      isDefault: true,
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a default plan that renews', () => {
    const parsed = PlanInputSchema.safeParse({ ...base, isDefault: true });
    expect(parsed.success).toBe(false);
  });

  it('is strict — an unknown field is a rejection', () => {
    expect(PlanInputSchema.safeParse({ ...base, secretDiscount: true }).success).toBe(false);
  });

  it('refuses a fractional price', () => {
    const parsed = PlanInputSchema.safeParse({
      ...base,
      price: { amount: 9.99, currency: 'USD' },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('subscription statuses', () => {
  it('entitles only trialing, active and grace', () => {
    expect(ENTITLING_SUBSCRIPTION_STATUSES.toSorted()).toEqual(['active', 'grace', 'trialing']);
    for (const status of SUBSCRIPTION_STATUSES) {
      expect(subscriptionEntitles(status)).toBe(
        (ENTITLING_SUBSCRIPTION_STATUSES as readonly string[]).includes(status),
      );
    }
  });

  it('does not entitle a subscription in dunning', () => {
    expect(subscriptionEntitles('past_due')).toBe(false);
  });

  it('answers false for a status that is not one', () => {
    expect(subscriptionEntitles('paid')).toBe(false);
  });
});

describe('enumerations', () => {
  it('names PDD §5.2’s four intervals plus feature map §39’s 3- and 6-month bundles', () => {
    expect(PLAN_INTERVALS).toEqual([
      'weekly',
      'monthly',
      'quarterly',
      'semiannual',
      'annual',
      'lifetime',
    ]);
  });

  it('orders quota periods shortest first, which mergeEntitlementValues relies on', () => {
    expect(QUOTA_PERIODS).toEqual(['daily', 'weekly', 'monthly']);
  });

  it('covers every quota-kind feature key with a period-carrying schema', () => {
    const quotaKeys = FEATURE_KEYS.filter((key) => FEATURE_KEY_META[key].kind === 'quota');
    expect(quotaKeys.length).toBeGreaterThan(0);
    for (const key of quotaKeys) {
      expect(entitlementValueSchemaFor(key).safeParse({ limit: 1, period: 'weekly' }).success).toBe(
        true,
      );
    }
  });
});

describe('the consumer plan screen (TASK-094a)', () => {
  it('builds one path for the upgrade notices, the ad prompt and Settings', () => {
    expect(plansPath()).toBe(PLANS_PATH);
    expect(plansPath({ planId: 'abc' })).toBe('/plans?plan=abc');
    expect(plansPath({ promptId: 'p_1', planId: 'abc' })).toBe('/plans?plan=abc&promptId=p_1');
  });

  it('treats a subscription in dunning or grace as one to change, never to start again', () => {
    for (const status of SUBSCRIPTION_STATUSES) {
      const live = liveSubscriptionOf([{ status }]) !== undefined;
      // Every entitling status is live; of the rest, only dunning is.
      expect(live).toBe(ENTITLING_SUBSCRIPTION_STATUSES.includes(status) || status === 'past_due');
    }
    expect(
      liveSubscriptionOf([
        { status: 'expired', id: 1 },
        { status: 'grace', id: 2 },
      ])?.id,
    ).toBe(2);
  });
});
