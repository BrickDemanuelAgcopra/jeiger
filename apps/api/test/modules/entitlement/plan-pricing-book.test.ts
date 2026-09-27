/**
 * `PlanPricingService` over the price book (TASK-092c), the store catalogue
 * (P78), and the two small contributors this module registers elsewhere.
 *
 * `plan-pricing.service.test.ts` proves the plan's own fields; this file
 * proves what the book adds: a row wins over the plan's list price, a running
 * test prices its cohort by the variant it is assigned (and only a signed-in
 * buyer has a cohort), an interval that cannot express an intro charges the
 * list price, and a store product maps to its plan.
 */

import { describe, expect, it, vi } from 'vitest';

import { EarlyAccessContributor } from '../../../src/modules/entitlement/can/early-access.contributor.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../../src/modules/entitlement/entities/price-book.entity.js';
import {
  PlanPricingService,
  priceTestBucketKey,
  toBookRow,
} from '../../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import { EntitlementSupportContributor } from '../../../src/modules/entitlement/support/entitlement-support.contributor.js';
import { argOf } from '../monetization/support/mock-args.js';

const PLAN = 'plan-premium';
const USER = '0d0d0d0d-0000-4000-8000-000000000001';
const AT = new Date('2026-09-01T00:00:00.000Z');
const FROM = new Date('2026-01-01T00:00:00.000Z');

const plan = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: PLAN,
  name: 'Premium',
  audience: 'consumer',
  interval: 'monthly',
  status: 'active',
  isDefault: false,
  priceJson: { amount: 800, currency: 'GBP' },
  geoPricingJson: {},
  introOfferJson: null,
  trialDays: 7,
  graceDays: 3,
  countryEligibility: [],
  quantityRuleJson: null,
  firstTimeFree: false,
  storeProductsJson: { apple: 'com.jeiger.premium' },
  ...over,
});

function bookRow(over: Partial<PlanPriceRow> = {}): PlanPriceRow {
  return Object.assign(new PlanPriceRow(), {
    id: 'row-1',
    planId: PLAN,
    country: null,
    platform: null,
    currency: 'GBP',
    amount: 900,
    introAmount: null,
    introPeriods: null,
    priceTestId: null,
    variant: null,
    effectiveFrom: FROM,
    effectiveUntil: null,
    createdBy: null,
    createdAt: FROM,
    ...over,
  });
}

function build(
  row: Record<string, unknown> | null = plan(),
  rows: PlanPriceRow[] = [],
  running: PriceTestRow | null = null,
) {
  let built: Record<string, unknown> | null = row;
  const builder = {
    where: () => builder,
    andWhere: () => builder,
    orderBy: () => builder,
    getOne: async () => built,
  };
  const plans = {
    findOne: vi.fn(async () => row),
    find: vi.fn(async () => [row, plan({ id: 'no-store', storeProductsJson: { google: 'g' } })]),
    createQueryBuilder: vi.fn(() => builder),
  };
  const service = new PlanPricingService(
    plans as never,
    { find: async () => rows } as never,
    { findOne: async () => running } as never,
  );
  const warnings: string[] = [];
  const logger = (service as unknown as { logger: { warn: (message: string) => void } }).logger;
  vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
    warnings.push(String(message));
  });
  return {
    service,
    warnings,
    plans,
    setBuilt: (value: Record<string, unknown> | null) => {
      built = value;
    },
  };
}

describe('PlanPricingService over the book', () => {
  it('maps a book row, an intro needing both halves', () => {
    expect(toBookRow(bookRow()).intro).toBeNull();
    expect(toBookRow(bookRow({ introAmount: 100, introPeriods: null })).intro).toBeNull();
    expect(toBookRow(bookRow({ introAmount: 100, introPeriods: 2 })).intro).toEqual({
      amount: 100,
      periods: 2,
    });
    expect(priceTestBucketKey('spring')).toBe('price_test:spring');
  });

  it('charges a book row over the plan’s own price, naming the row', async () => {
    const h = build(plan(), [bookRow()]);
    const quote = await h.service.quote(PLAN, { platform: 'apple', at: new Date() });
    expect(quote).toMatchObject({ amount: 900, priceRowId: 'row-1', platform: 'apple' });
  });

  it('prices a signed-in buyer in a running test by their variant', async () => {
    const test = Object.assign(new PriceTestRow(), {
      id: 'test-1',
      key: 'spring',
      planId: PLAN,
      name: 'Spring',
      status: 'running',
      variants: [
        { key: 'cheap', weightBps: 10_000 },
        { key: 'control', weightBps: 0 },
      ],
    });
    const h = build(
      plan(),
      [bookRow({ id: 'row-t', priceTestId: 'test-1', variant: 'cheap', amount: 500 })],
      test,
    );
    const quote = await h.service.quote(PLAN, { userId: USER, at: new Date() });
    expect(quote).toMatchObject({
      amount: 500,
      priceRowId: 'row-t',
      priceTest: { testId: 'test-1', variant: 'cheap' },
    });
    // A visitor has no cohort: the control price.
    const visitor = await h.service.quote(PLAN, { at: new Date() });
    expect(visitor).toMatchObject({ amount: 800, priceTest: null });
  });

  it('charges the list price when the interval cannot carry an intro', async () => {
    const h = build(plan({ interval: 'weekly' }), [bookRow({ introAmount: 100, introPeriods: 2 })]);
    const quote = await h.service.quote(PLAN, { at: new Date() });
    expect(quote).toMatchObject({ amount: 900, introAmount: null, introPeriods: 0 });
    expect(h.warnings.some((line) => line.includes('cannot carry an intro offer'))).toBe(true);
  });

  it('ignores a book row that has not taken effect yet', async () => {
    const h = build(plan(), [bookRow({ effectiveFrom: new Date('2099-01-01T00:00:00Z') })]);
    expect(await h.service.quote(PLAN, { at: new Date() })).toMatchObject({
      amount: 800,
      priceRowId: null,
    });
  });

  it('refuses a draft or retired plan', async () => {
    expect(await build(plan({ status: 'draft' })).service.quote(PLAN, {})).toBeNull();
    expect(await build(plan({ status: 'retired' })).service.priceFor(PLAN, 'GB')).toBeNull();
  });
});

describe('PlanPricingService — stores and rules', () => {
  it('maps a store product to its plan, null when unmapped', async () => {
    const h = build();
    expect(await h.service.planForStoreProduct('apple', 'com.jeiger.premium')).toEqual({
      planId: PLAN,
      name: 'Premium',
      audience: 'consumer',
      interval: 'monthly',
      productId: 'com.jeiger.premium',
      graceDays: 3,
    });
    h.setBuilt(null);
    expect(await h.service.planForStoreProduct('apple', 'x')).toBeNull();
    h.setBuilt(plan({ storeProductsJson: null }));
    expect(await h.service.planForStoreProduct('apple', 'x')).toBeNull();
  });

  it('lists only plans with a product in that store', async () => {
    const h = build();
    const catalogue = await h.service.storeCatalogue('apple');
    expect(catalogue.map((entry) => entry.planId)).toEqual([PLAN]);
  });

  it('reads a quantity rule: undefined for no plan, null for no rule', async () => {
    expect(await build(null).service.quantityRuleOf(PLAN)).toBeUndefined();
    expect(await build().service.quantityRuleOf(PLAN)).toBeNull();
    const rule = { min: 1, max: 5 };
    expect(await build(plan({ quantityRuleJson: rule })).service.quantityRuleOf(PLAN)).toBe(rule);
  });
});

function buildEarlyAccessContributor(allowed = true) {
  const registry = { register: vi.fn() };
  const resolver = { can: vi.fn(async () => ({ allowed })) };
  return {
    unit: new EarlyAccessContributor(registry as never, resolver as never),
    registry,
    resolver,
  };
}

describe('EarlyAccessContributor', () => {
  it('registers a hook that answers the plan’s early_access grant', async () => {
    const h = buildEarlyAccessContributor();
    h.unit.onModuleInit();
    const hook = argOf(h.registry.register, 0) as (context: object) => Promise<boolean>;
    expect(await hook({ userId: USER })).toBe(true);
    expect(h.resolver.can).toHaveBeenCalledWith({ userId: USER }, 'early_access', {
      consume: false,
    });
  });

  it('passes every dimension the flag context has', async () => {
    const h = buildEarlyAccessContributor(false);
    expect(
      await h.unit.grants({ userId: USER, userType: 'business', country: 'GB', city: 'london' }),
    ).toBe(false);
    expect(argOf(h.resolver.can, 0)).toEqual({
      userId: USER,
      audience: 'business',
      country: 'GB',
      city: 'london',
    });
  });

  it('grants nothing to a visitor without asking', async () => {
    const h = buildEarlyAccessContributor();
    expect(await h.unit.grants({})).toBe(false);
    expect(h.resolver.can).not.toHaveBeenCalled();
  });
});

function buildEntitlementSupportContributor(registered = true) {
  const sections: { section: string; load: (userId: string) => Promise<unknown> }[] = [];
  const registry = {
    register: vi.fn((entry: { section: string; load: (userId: string) => Promise<unknown> }) => {
      sections.push(entry);
    }),
  };
  const plans = {
    subscriptionsFor: vi.fn(async () => [
      {
        id: 's1',
        planId: PLAN,
        status: 'active',
        store: 'web',
        renewsAt: AT,
        endsAt: null,
        externalId: 'sub_1',
        createdAt: AT,
      },
      {
        id: 's2',
        planId: PLAN,
        status: 'cancelled',
        store: 'admin',
        renewsAt: null,
        endsAt: AT,
        externalId: null,
        createdAt: AT,
      },
    ]),
  };
  const matrix = { resolve: vi.fn(async (_user: string, audience: string) => ({ audience })) };
  const unit = new EntitlementSupportContributor(
    registered ? (registry as never) : undefined,
    plans as never,
    matrix as never,
  );
  return { unit, registry, sections };
}

describe('EntitlementSupportContributor', () => {
  it('contributes nothing without a support console', () => {
    const h = buildEntitlementSupportContributor(false);
    h.unit.onModuleInit();
    expect(h.registry.register).not.toHaveBeenCalled();
  });

  it('shows what was bought and what it resolves to, per audience', async () => {
    const h = buildEntitlementSupportContributor();
    h.unit.onModuleInit();
    const [subscription, entitlement] = h.sections;
    expect(subscription?.section).toBe('subscription');
    expect(await subscription?.load(USER)).toEqual([
      expect.objectContaining({ renewsAt: AT.toISOString(), endsAt: null, externalId: 'sub_1' }),
      expect.objectContaining({ renewsAt: null, endsAt: AT.toISOString() }),
    ]);
    expect(await entitlement?.load(USER)).toEqual({
      consumer: { audience: 'consumer' },
      business: { audience: 'business' },
      organizer: { audience: 'organizer' },
    });
  });
});
