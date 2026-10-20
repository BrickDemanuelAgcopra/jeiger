/**
 * TASK-092c · the price book's pure rules: resolution, variant assignment, intro
 * offers as discounts, repeating coupons in months, and store-price parity.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  LEGACY_PRICE_EFFECTIVE_FROM,
  PRICE_TEST_CONTROL,
  PRICE_TEST_TRANSITIONS,
  PlanInputSchema,
  PriceRowInputSchema,
  PriceTestInputSchema,
  assignPriceVariant,
  introDiscountOf,
  legacyPriceRows,
  monthsPerPeriod,
  priceRowSpecificity,
  repeatingCouponMonths,
  resolvePriceBook,
  storePriceParity,
  withinParityTolerance,
  type PriceBookRow,
  type PriceContext,
} from '../src/index.js';

const ID = '92c92c92-aaaa-4aaa-8aaa-92c92c92c901';
const T = (iso: string) => new Date(iso);
const NOW = T('2026-10-01T12:00:00Z');

const row = (over: Partial<PriceBookRow> = {}): PriceBookRow => ({
  id: 'row',
  country: null,
  platform: null,
  currency: 'GBP',
  amount: 800,
  intro: null,
  priceTestId: null,
  variant: null,
  effectiveFrom: T('2026-01-01T00:00:00Z'),
  effectiveUntil: null,
  ...over,
});

const context = (over: Partial<PriceContext> = {}): PriceContext => ({
  country: 'GB',
  platform: 'web',
  at: NOW,
  variants: new Map(),
  ...over,
});

describe('resolvePriceBook', () => {
  it('prices a plan with no book rows exactly as its own fields did (P26)', () => {
    const legacy = legacyPriceRows({
      price: { amount: 800, currency: 'GBP' },
      geoPricing: { PT: { amount: 600, currency: 'EUR' } },
      introOffer: { price: { amount: 400, currency: 'GBP' }, periods: 3 },
    });
    // Anywhere: the list price with the intro offer on it.
    expect(resolvePriceBook(legacy, context({ country: undefined }))).toMatchObject({
      amount: 800,
      intro: { amount: 400, periods: 3 },
    });
    // Portugal: the country's price, and a GBP intro does not apply to EUR.
    expect(resolvePriceBook(legacy, context({ country: 'PT' }))).toMatchObject({
      amount: 600,
      currency: 'EUR',
      intro: null,
    });
    expect(legacy.every((entry) => entry.effectiveFrom === LEGACY_PRICE_EFFECTIVE_FROM)).toBe(true);
  });

  it('prefers a variant over a country over a platform over anywhere', () => {
    const rows = [
      row({ id: 'anywhere', amount: 1 }),
      row({ id: 'apple', platform: 'apple', amount: 2 }),
      row({ id: 'gb', country: 'GB', amount: 3 }),
      row({ id: 'gb-apple', country: 'GB', platform: 'apple', amount: 4 }),
      row({ id: 'test', priceTestId: 't', variant: 'cheap', amount: 5 }),
    ];
    const pick = (over: Partial<PriceContext>) => resolvePriceBook(rows, context(over))?.id;

    expect(pick({ country: 'FR', platform: 'web' })).toBe('anywhere');
    expect(pick({ country: 'FR', platform: 'apple' })).toBe('apple');
    expect(pick({ country: 'GB', platform: 'web' })).toBe('gb');
    expect(pick({ country: 'GB', platform: 'apple' })).toBe('gb-apple');
    expect(pick({ variants: new Map([['t', 'cheap']]) })).toBe('test');
    // Somebody in another variant of the same test is not priced by it.
    expect(pick({ variants: new Map([['t', PRICE_TEST_CONTROL]]) })).toBe('gb');
  });

  it('takes a scheduled price at its instant and drops an ended one at its end', () => {
    const rows = [
      row({ id: 'old', amount: 800 }),
      row({ id: 'new', amount: 900, effectiveFrom: T('2026-11-01T00:00:00Z') }),
      row({
        id: 'sale',
        amount: 500,
        effectiveFrom: T('2026-10-01T00:00:00Z'),
        effectiveUntil: T('2026-10-08T00:00:00Z'),
      }),
    ];
    const at = (iso: string) => resolvePriceBook(rows, context({ at: T(iso) }))?.id;

    expect(at('2026-09-30T23:59:59Z')).toBe('old');
    expect(at('2026-10-01T00:00:00Z')).toBe('sale');
    // `effectiveUntil` is exclusive.
    expect(at('2026-10-08T00:00:00Z')).toBe('old');
    expect(at('2026-11-01T00:00:00Z')).toBe('new');
  });

  it('lets a book row replace its legacy twin and never answers by read order', () => {
    const legacy = legacyPriceRows({
      price: { amount: 800, currency: 'GBP' },
      geoPricing: {},
      introOffer: null,
    });
    const rows = [...legacy, row({ id: 'book', amount: 850 })];
    expect(resolvePriceBook(rows, context())?.id).toBe('book');
    expect(resolvePriceBook(rows.toReversed(), context())?.id).toBe('book');
  });

  it('is independent of the order rows are read in (property)', () => {
    const arbitraryRow = fc.record({
      id: fc.uuid(),
      country: fc.constantFrom(null, 'GB', 'FR'),
      platform: fc.constantFrom(null, 'web', 'apple', 'google'),
      currency: fc.constant('GBP'),
      amount: fc.integer({ min: 0, max: 10_000 }),
      intro: fc.constant(null),
      priceTestId: fc.constantFrom(null, 't'),
      variant: fc.constant('a'),
      // fast-check 4 draws `new Date(NaN)` unless told not to: the resolver rightly
      // skips such a row, but the "in force" filter below does not (CI seed
      // -158019620 on #118, TASK-130).
      effectiveFrom: fc.date({
        min: T('2026-01-01T00:00:00Z'),
        max: T('2026-12-31T00:00:00Z'),
        noInvalidDate: true,
      }),
      effectiveUntil: fc.constant(null),
    });
    fc.assert(
      fc.property(fc.array(arbitraryRow, { maxLength: 12 }), (generated) => {
        const rows = generated.map((entry) => ({
          ...entry,
          variant: entry.priceTestId === null ? null : entry.variant,
        })) as PriceBookRow[];
        const ctx = context({ variants: new Map([['t', 'a']]) });
        const forward = resolvePriceBook(rows, ctx);
        expect(resolvePriceBook(rows.toReversed(), ctx)).toBe(forward);
        // Nothing in force and matching ranks above the answer.
        if (forward !== null) {
          for (const candidate of rows) {
            if (candidate.effectiveFrom.getTime() > ctx.at.getTime()) continue;
            if (candidate.country !== null && candidate.country !== ctx.country) continue;
            if (candidate.platform !== null && candidate.platform !== ctx.platform) continue;
            expect(priceRowSpecificity(candidate)).toBeLessThanOrEqual(
              priceRowSpecificity(forward),
            );
          }
        }
      }),
    );
  });
});

describe('assignPriceVariant', () => {
  const variants = [
    { key: 'control', weightBps: 5_000 },
    { key: 'cheap', weightBps: 3_000 },
    { key: 'dear', weightBps: 2_000 },
  ];

  it('lays the shares over the buckets in order', () => {
    expect(assignPriceVariant(0, variants)).toBe('control');
    expect(assignPriceVariant(4_999, variants)).toBe('control');
    expect(assignPriceVariant(5_000, variants)).toBe('cheap');
    expect(assignPriceVariant(7_999, variants)).toBe('cheap');
    expect(assignPriceVariant(8_000, variants)).toBe('dear');
    expect(assignPriceVariant(9_999, variants)).toBe('dear');
  });

  it('gives each variant exactly its share of the 10 000 buckets and never a zero-weight one', () => {
    const counts = new Map<string, number>();
    const withZero = [...variants, { key: 'never', weightBps: 0 }];
    for (let bucket = 0; bucket < 10_000; bucket += 1) {
      const key = assignPriceVariant(bucket, withZero);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({ control: 5_000, cheap: 3_000, dear: 2_000 });
  });
});

describe('a price test', () => {
  const input = {
    key: 'premium_gb',
    planId: ID,
    name: 'Premium in GB',
    variants: [
      { key: 'control', weightBps: 5_000 },
      { key: 'cheap', weightBps: 5_000 },
    ],
  };

  it('needs a control, unique keys and shares that make 100%', () => {
    expect(PriceTestInputSchema.safeParse(input).success).toBe(true);
    for (const variants of [
      [
        { key: 'a', weightBps: 5_000 },
        { key: 'b', weightBps: 5_000 },
      ],
      [
        { key: 'control', weightBps: 5_000 },
        { key: 'control', weightBps: 5_000 },
      ],
      [
        { key: 'control', weightBps: 5_000 },
        { key: 'cheap', weightBps: 4_000 },
      ],
    ]) {
      expect(PriceTestInputSchema.safeParse({ ...input, variants }).success).toBe(false);
    }
  });

  it('only moves forward', () => {
    expect(PRICE_TEST_TRANSITIONS).toEqual({
      draft: ['running', 'ended'],
      running: ['ended'],
      ended: [],
    });
  });
});

describe('a book row', () => {
  it('names a test and its variant together, keeps an intro below its price, and ends after it starts', () => {
    const base = { currency: 'GBP', amount: 800 };
    expect(PriceRowInputSchema.safeParse(base).success).toBe(true);
    expect(PriceRowInputSchema.safeParse({ ...base, priceTestId: ID }).success).toBe(false);
    expect(
      PriceRowInputSchema.safeParse({ ...base, intro: { amount: 800, periods: 1 } }).success,
    ).toBe(false);
    expect(
      PriceRowInputSchema.safeParse({
        ...base,
        effectiveFrom: '2026-11-01T00:00:00.000Z',
        effectiveUntil: '2026-10-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});

describe('intro offers as discounts', () => {
  it('counts a period in months, and a week in none', () => {
    expect(monthsPerPeriod('monthly')).toBe(1);
    expect(monthsPerPeriod('quarterly')).toBe(3);
    expect(monthsPerPeriod('semiannual')).toBe(6);
    expect(monthsPerPeriod('annual')).toBe(12);
    expect(monthsPerPeriod('weekly')).toBeNull();
    expect(monthsPerPeriod('lifetime')).toBeNull();
  });

  it('charges the list price less the intro for exactly the intro periods', () => {
    const intro = row({ amount: 2_400, intro: { amount: 1_200, periods: 2 } });
    expect(introDiscountOf(intro, 'quarterly')).toEqual({
      amountOff: 1_200,
      currency: 'GBP',
      months: 6,
    });
    expect(introDiscountOf(intro, 'weekly')).toBeNull();
    expect(introDiscountOf(row(), 'monthly')).toBeNull();
  });

  it('turns a repeating coupon’s periods into months per plan', () => {
    // Before TASK-092c "three periods" was sent as three months whatever the
    // plan, so on an annual plan it discounted one invoice instead of three.
    expect(repeatingCouponMonths(3, 'annual')).toBe(36);
    expect(repeatingCouponMonths(3, 'monthly')).toBe(3);
    expect(repeatingCouponMonths(3, 'weekly')).toBeNull();
  });

  it('refuses an intro offer on a weekly plan in the builder', () => {
    const result = PlanInputSchema.safeParse({
      name: 'Weekly',
      price: { amount: 300, currency: 'GBP' },
      interval: 'weekly',
      introOffer: { price: { amount: 100, currency: 'GBP' }, periods: 2 },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['introOffer']);
  });
});

describe('store-price parity', () => {
  it('matches within the tolerance and never across currencies', () => {
    const catalogue = { amount: 999, currency: 'GBP' };
    expect(storePriceParity(catalogue, { amount: 999, currency: 'GBP' })).toBe('match');
    expect(storePriceParity(catalogue, { amount: 1_000, currency: 'GBP' })).toBe('mismatch');
    // 1 bp of 999 is 0.0999: one minor unit is 10 bps.
    expect(storePriceParity(catalogue, { amount: 1_000, currency: 'GBP' }, 11)).toBe('match');
    expect(storePriceParity(catalogue, { amount: 999, currency: 'EUR' }, 5_000)).toBe('mismatch');
    expect(storePriceParity(null, catalogue)).toBe('unknown');
    expect(withinParityTolerance(catalogue, { amount: 1_048, currency: 'GBP' }, 500)).toBe(true);
    expect(withinParityTolerance(catalogue, { amount: 1_049, currency: 'GBP' }, 500)).toBe(false);
  });
});
