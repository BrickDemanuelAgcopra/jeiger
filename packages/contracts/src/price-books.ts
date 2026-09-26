/**
 * The dynamic pricing engine — price books (TASK-092c · `MON-3`; feature map §39
 * "Dynamic pricing engine": "price books per country/currency/platform, price
 * tests (A/B), promo & intro offers, store-price parity rules, price-change
 * scheduling"; §29 "geo pricing … intro offers"; ADR-123).
 *
 * A plan's price is no longer three columns read in a fixed order. It is the
 * **most specific row of a price book that is in force for this buyer, now**:
 *
 * - a row may name a **country** (the currency a person pays in is a fact of
 *   where they are), a **platform** (`web`, `apple`, `google` — an App Store
 *   price that differs from the web one on purpose is a row, not a mismatch),
 *   and a **price-test variant**; every dimension a row leaves `null` matches
 *   anybody;
 * - it is in force from `effectiveFrom` until `effectiveUntil` (exclusive), so a
 *   price change is **scheduled** by writing the next row ahead of time, and
 *   nothing is edited in place;
 * - among the rows that match, the most specific wins — a variant beats a
 *   country, a country beats a platform — and among equally specific rows the
 *   one that took effect last. {@link resolvePriceBook} is that rule and the
 *   only implementation of it.
 *
 * The plan builder's own fields (`price_json`, `geo_pricing_json`,
 * `intro_offer_json`) are **the oldest rows of the book**
 * ({@link legacyPriceRows}: in force since the epoch, no id), so a plan nobody
 * has written a book row for prices exactly as it did before, and any book row
 * of equal specificity replaces its legacy twin simply by being newer.
 *
 * An **intro offer** is a property of a row — "this price, but the first N
 * periods at that one" — and is charged as a repeating discount on the list
 * price ({@link introDiscountOf}), never as the recurring price itself. Stripe
 * expresses a repeating discount in months, so an intro offer needs an interval
 * measured in months or years ({@link monthsPerPeriod}); a weekly plan cannot
 * carry one.
 */

import { z } from 'zod';

import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
} from './primitives.js';
import { PLAN_DURATIONS, type PlanInterval } from './plans.js';

/*
 * ---------------------------------------------------------------------------
 * Dimensions
 * ---------------------------------------------------------------------------
 */

/** Where a price is paid: JEIGER's own checkout, or a store. */
export const PRICE_PLATFORMS = ['web', 'apple', 'google'] as const;
export const PricePlatformSchema = z.enum(PRICE_PLATFORMS);
export type PricePlatform = z.infer<typeof PricePlatformSchema>;

/** A price test's lifecycle. Only a `running` test assigns anybody a variant. */
export const PRICE_TEST_STATUSES = ['draft', 'running', 'ended'] as const;
export const PriceTestStatusSchema = z.enum(PRICE_TEST_STATUSES);
export type PriceTestStatus = z.infer<typeof PriceTestStatusSchema>;

/** Draft → running → ended, and nothing back: a restarted test mixes two cohorts. */
export const PRICE_TEST_TRANSITIONS: Readonly<Record<PriceTestStatus, readonly PriceTestStatus[]>> =
  {
    draft: ['running', 'ended'],
    running: ['ended'],
    ended: [],
  };

/** The variant everybody outside a running test — and every visitor — is priced as. */
export const PRICE_TEST_CONTROL = 'control';

const SLUG = /^[a-z][a-z0-9_]{0,39}$/u;

/*
 * ---------------------------------------------------------------------------
 * Book rows
 * ---------------------------------------------------------------------------
 */

/** An intro offer on a row: the first `periods` billing periods at `amount`. */
export const PriceRowIntroSchema = z
  .object({ amount: z.int().nonnegative(), periods: z.int().min(1).max(24) })
  .strict();
export type PriceRowIntro = z.infer<typeof PriceRowIntroSchema>;

/**
 * `POST /admin/plans/:planId/prices` — schedule a price.
 *
 * A row is written once; ending it early is the only later edit
 * (`effectiveUntil`), and a row not yet in force may be withdrawn.
 */
export const PriceRowInputSchema = z
  .object({
    country: CountryCodeSchema.nullish(),
    platform: PricePlatformSchema.nullish(),
    currency: CurrencyCodeSchema,
    amount: z.int().nonnegative().max(100_000_000),
    intro: PriceRowIntroSchema.nullish(),
    priceTestId: IdSchema.nullish(),
    variant: z.string().regex(SLUG).nullish(),
    /** Omitted means now. A past instant is refused: history is not rewritten. */
    effectiveFrom: IsoDateTimeSchema.nullish(),
    effectiveUntil: IsoDateTimeSchema.nullish(),
  })
  .strict()
  .refine((input) => (input.priceTestId == null) === (input.variant == null), {
    message: 'A test price names both the test and its variant, or neither.',
    path: ['variant'],
  })
  .refine((input) => input.intro == null || input.intro.amount < input.amount, {
    message: 'An intro price must be lower than the price it introduces.',
    path: ['intro', 'amount'],
  })
  .refine(
    (input) =>
      input.effectiveUntil == null ||
      Date.parse(input.effectiveUntil) >
        Date.parse(input.effectiveFrom ?? new Date().toISOString()),
    { message: 'A price must end after it starts.', path: ['effectiveUntil'] },
  );
export type PriceRowInput = z.infer<typeof PriceRowInputSchema>;

/** `PATCH /admin/plans/:planId/prices/:rowId` — the one edit: end it. */
export const PriceRowEndSchema = z.object({ effectiveUntil: IsoDateTimeSchema }).strict();
export type PriceRowEnd = z.infer<typeof PriceRowEndSchema>;

/** One `plan_prices` row as the console reads it. */
export const PriceRowSchema = z
  .object({
    id: IdSchema,
    planId: IdSchema,
    country: CountryCodeSchema.nullable(),
    platform: PricePlatformSchema.nullable(),
    currency: CurrencyCodeSchema,
    amount: z.int().nonnegative(),
    intro: PriceRowIntroSchema.nullable(),
    priceTestId: IdSchema.nullable(),
    variant: z.string().nullable(),
    effectiveFrom: IsoDateTimeSchema,
    effectiveUntil: IsoDateTimeSchema.nullable(),
    createdBy: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type PriceRow = z.infer<typeof PriceRowSchema>;

export const PriceRowListSchema = z.object({ items: z.array(PriceRowSchema) }).strict();
export type PriceRowList = z.infer<typeof PriceRowListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Price tests
 * ---------------------------------------------------------------------------
 */

export const PriceTestVariantSchema = z
  .object({
    key: z.string().regex(SLUG),
    /** Share of buyers, in basis points; a test's shares sum to 10 000. */
    weightBps: z.int().min(0).max(10_000),
  })
  .strict();
export type PriceTestVariant = z.infer<typeof PriceTestVariantSchema>;

export const PriceTestVariantsSchema = z
  .array(PriceTestVariantSchema)
  .min(2)
  .max(5)
  .refine((variants) => new Set(variants.map((variant) => variant.key)).size === variants.length, {
    message: 'Each variant has its own key.',
  })
  .refine((variants) => variants.some((variant) => variant.key === PRICE_TEST_CONTROL), {
    message: `A test compares against the book's price, so it needs a "${PRICE_TEST_CONTROL}" variant.`,
  })
  .refine((variants) => variants.reduce((sum, variant) => sum + variant.weightBps, 0) === 10_000, {
    message: 'The variants’ shares must add up to 100% (10 000 bps).',
  });

/** `POST /admin/pricing/tests`. */
export const PriceTestInputSchema = z
  .object({
    key: z.string().regex(SLUG),
    planId: IdSchema,
    name: z.string().trim().min(1).max(200),
    variants: PriceTestVariantsSchema,
  })
  .strict();
export type PriceTestInput = z.infer<typeof PriceTestInputSchema>;

/** `POST /admin/pricing/tests/:testId/status`. */
export const PriceTestStatusInputSchema = z
  .object({ status: PriceTestStatusSchema.exclude(['draft']) })
  .strict();
export type PriceTestStatusInput = z.infer<typeof PriceTestStatusInputSchema>;

export const PriceTestSchema = z
  .object({
    id: IdSchema,
    key: z.string(),
    planId: IdSchema,
    name: z.string(),
    status: PriceTestStatusSchema,
    variants: z.array(PriceTestVariantSchema),
    startedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type PriceTest = z.infer<typeof PriceTestSchema>;

export const PriceTestListSchema = z.object({ items: z.array(PriceTestSchema) }).strict();
export type PriceTestList = z.infer<typeof PriceTestListSchema>;

/**
 * `GET /admin/finance/price-tests/:testId/results` — what each variant sold:
 * the subscriptions started under it and how many still entitle.
 *
 * Sales only: nothing records who *saw* a price, so a conversion rate is not
 * computable and is not pretended (PRD §12 q800); and revenue per variant is
 * not summed, because a renewal's ledger row does not name the subscription it
 * renews.
 */
export const PriceTestResultsSchema = z
  .object({
    testId: IdSchema,
    variants: z.array(
      z
        .object({
          variant: z.string(),
          subscriptions: z.int().nonnegative(),
          active: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type PriceTestResults = z.infer<typeof PriceTestResultsSchema>;

/**
 * Which variant a hash bucket falls in — the flags' rollout bucket
 * (`sha256(userId:key)` mod 10 000, `FLAG-1`) laid over the shares in the
 * order the test lists them.
 *
 * Deterministic and stable: the same buyer is quoted the same variant on every
 * page and every pod, which is what makes the price shown the price charged.
 * A variant weighted 0 is never assigned.
 */
export function assignPriceVariant(
  bucket: number,
  variants: readonly Pick<PriceTestVariant, 'key' | 'weightBps'>[],
): string {
  let ceiling = 0;
  for (const variant of variants) {
    ceiling += variant.weightBps;
    if (bucket < ceiling) return variant.key;
  }
  return PRICE_TEST_CONTROL;
}

/*
 * ---------------------------------------------------------------------------
 * Resolution
 * ---------------------------------------------------------------------------
 */

/** A row as the resolver reads it; `id` is `null` for a legacy row. */
export interface PriceBookRow {
  readonly id: string | null;
  readonly country: string | null;
  readonly platform: PricePlatform | null;
  readonly currency: string;
  readonly amount: number;
  readonly intro: PriceRowIntro | null;
  readonly priceTestId: string | null;
  readonly variant: string | null;
  readonly effectiveFrom: Date;
  readonly effectiveUntil: Date | null;
}

/** What the resolver is asked about. */
export interface PriceContext {
  readonly country?: string | undefined;
  readonly platform: PricePlatform;
  readonly at: Date;
  /** The buyer's variant per running test id; empty for a visitor. */
  readonly variants: ReadonlyMap<string, string>;
}

/** Whether a row is in force at `at`: from inclusive, until exclusive. */
export function priceRowInForce(
  row: Pick<PriceBookRow, 'effectiveFrom' | 'effectiveUntil'>,
  at: Date,
): boolean {
  return (
    row.effectiveFrom.getTime() <= at.getTime() &&
    (row.effectiveUntil === null || at.getTime() < row.effectiveUntil.getTime())
  );
}

/** Whether every dimension a row names is this buyer's. */
export function priceRowMatches(row: PriceBookRow, context: PriceContext): boolean {
  if (!priceRowInForce(row, context.at)) return false;
  if (row.country !== null && row.country !== context.country) return false;
  if (row.platform !== null && row.platform !== context.platform) return false;
  if (row.priceTestId !== null && context.variants.get(row.priceTestId) !== row.variant) {
    return false;
  }
  return true;
}

/**
 * How specific a row is: a variant (4) outranks a country (2) outranks a
 * platform (1). Country above platform because a country row is in the
 * buyer's own currency; a platform-wide row usually is not.
 */
export function priceRowSpecificity(
  row: Pick<PriceBookRow, 'country' | 'platform' | 'priceTestId'>,
): number {
  return (
    (row.priceTestId === null ? 0 : 4) +
    (row.country === null ? 0 : 2) +
    (row.platform === null ? 0 : 1)
  );
}

/**
 * The row that prices this buyer now, or `null` when nothing does.
 *
 * Most specific first; then the one that took effect last (so a scheduled
 * change replaces the price it follows at that instant, and a book row replaces
 * its legacy twin); then a book row before a legacy one; then the id, so the
 * answer never depends on the order rows were read in.
 */
export function resolvePriceBook(
  rows: readonly PriceBookRow[],
  context: PriceContext,
): PriceBookRow | null {
  let best: PriceBookRow | null = null;
  for (const row of rows) {
    if (!priceRowMatches(row, context)) continue;
    if (best === null || outranks(row, best)) best = row;
  }
  return best;
}

function outranks(row: PriceBookRow, other: PriceBookRow): boolean {
  const specificity = priceRowSpecificity(row) - priceRowSpecificity(other);
  if (specificity !== 0) return specificity > 0;
  const recency = row.effectiveFrom.getTime() - other.effectiveFrom.getTime();
  if (recency !== 0) return recency > 0;
  if ((row.id === null) !== (other.id === null)) return row.id !== null;
  return (row.id ?? '') > (other.id ?? '');
}

/** The instant legacy rows are in force from: always. */
export const LEGACY_PRICE_EFFECTIVE_FROM = new Date(0);

/**
 * The plan builder's three price fields as book rows: the list price
 * (anywhere), one row per `geo_pricing_json` country, and the intro offer on
 * every row in its own currency — an intro price written in USD on a plan that
 * sells in GBP applies nowhere rather than being converted (P26's rule).
 */
export function legacyPriceRows(plan: {
  readonly price: { readonly amount: number; readonly currency: string } | null;
  readonly geoPricing: Readonly<
    Record<string, { readonly amount: number; readonly currency: string }>
  >;
  readonly introOffer: {
    readonly price: { readonly amount: number; readonly currency: string };
    readonly periods: number;
  } | null;
}): PriceBookRow[] {
  const introFor = (currency: string): PriceRowIntro | null =>
    plan.introOffer !== null && plan.introOffer.price.currency === currency
      ? { amount: plan.introOffer.price.amount, periods: plan.introOffer.periods }
      : null;
  const row = (
    country: string | null,
    price: { readonly amount: number; readonly currency: string },
  ): PriceBookRow => ({
    id: null,
    country,
    platform: null,
    currency: price.currency,
    amount: price.amount,
    intro: introFor(price.currency),
    priceTestId: null,
    variant: null,
    effectiveFrom: LEGACY_PRICE_EFFECTIVE_FROM,
    effectiveUntil: null,
  });
  return [
    ...(plan.price == null ? [] : [row(null, plan.price)]),
    ...Object.entries(plan.geoPricing).map(([country, price]) => row(country, price)),
  ];
}

/*
 * ---------------------------------------------------------------------------
 * Intro offers as discounts
 * ---------------------------------------------------------------------------
 */

/**
 * How many months one billing period is, or `null` when it is not a whole
 * number of months (a week) or there is no period (lifetime). Stripe's
 * repeating discounts are counted in months.
 */
export function monthsPerPeriod(interval: PlanInterval): number | null {
  const duration = PLAN_DURATIONS[interval];
  if (duration === null) return null;
  switch (duration.unit) {
    case 'month':
      return duration.count;
    case 'year':
      return duration.count * 12;
    case 'week':
      return null;
  }
}

/** Whether an intro offer of `periods` periods can be charged on this interval. */
export function introOfferExpressible(interval: PlanInterval): boolean {
  return monthsPerPeriod(interval) !== null;
}

/**
 * The repeating discount that charges a row's intro price: the list price less
 * `amountOff` for `months` months, which Stripe applies to exactly the first
 * `periods` invoices of a plan billed every `monthsPerPeriod` months. `null`
 * when the row has no intro or the interval cannot express one.
 */
export function introDiscountOf(
  row: Pick<PriceBookRow, 'amount' | 'currency' | 'intro'>,
  interval: PlanInterval,
): { readonly amountOff: number; readonly currency: string; readonly months: number } | null {
  const months = monthsPerPeriod(interval);
  if (row.intro === null || months === null || row.intro.amount >= row.amount) return null;
  return {
    amountOff: row.amount - row.intro.amount,
    currency: row.currency,
    months: row.intro.periods * months,
  };
}

/**
 * A repeating coupon's `durationInPeriods` for one plan, in Stripe's months;
 * `null` when the plan's interval is not measured in months.
 */
export function repeatingCouponMonths(periods: number, interval: PlanInterval): number | null {
  const months = monthsPerPeriod(interval);
  return months === null ? null : periods * months;
}

/*
 * ---------------------------------------------------------------------------
 * Store-price parity
 * ---------------------------------------------------------------------------
 */

/**
 * Whether two prices agree within `toleranceBps` of the catalogue price — the
 * rule `billing.store_price_parity_tolerance_bps` sets. Different currencies
 * never agree. Integer arithmetic: `|a − b| × 10 000 ≤ tolerance × catalogue`.
 */
export function withinParityTolerance(
  catalogue: { readonly amount: number; readonly currency: string },
  other: { readonly amount: number; readonly currency: string },
  toleranceBps: number,
): boolean {
  if (catalogue.currency !== other.currency) return false;
  return Math.abs(catalogue.amount - other.amount) * 10_000 <= toleranceBps * catalogue.amount;
}

/** One country's web and store prices for a plan — `GET /admin/pricing/parity`. */
export const PriceParityRowSchema = z
  .object({
    country: CountryCodeSchema.nullable(),
    web: z.object({ amount: z.int(), currency: CurrencyCodeSchema }).strict().nullable(),
    apple: z.object({ amount: z.int(), currency: CurrencyCodeSchema }).strict().nullable(),
    google: z.object({ amount: z.int(), currency: CurrencyCodeSchema }).strict().nullable(),
    /** Whether each store price is within the tolerance of the web price; `null` when either is absent. */
    appleWithinTolerance: z.boolean().nullable(),
    googleWithinTolerance: z.boolean().nullable(),
  })
  .strict();
export type PriceParityRow = z.infer<typeof PriceParityRowSchema>;

export const PriceParityReportSchema = z
  .object({
    planId: IdSchema,
    toleranceBps: z.int().nonnegative(),
    rows: z.array(PriceParityRowSchema),
  })
  .strict();
export type PriceParityReport = z.infer<typeof PriceParityReportSchema>;

/**
 * `GET /admin/plans/:planId/quote` — the book's answer for one buyer, as the
 * checkout would see it: what a console previews before a scheduled price or a
 * test goes live.
 */
export const PriceQuoteSchema = z
  .object({
    planId: IdSchema,
    country: CountryCodeSchema.nullable(),
    platform: PricePlatformSchema,
    at: IsoDateTimeSchema,
    /** The first period's charge (the intro price while one applies). */
    amount: z.int().nonnegative(),
    listAmount: z.int().nonnegative(),
    currency: CurrencyCodeSchema,
    introAmount: z.int().nonnegative().nullable(),
    introPeriods: z.int().nonnegative(),
    /** `null` when the plan's own fields priced it. */
    priceRowId: IdSchema.nullable(),
    priceTest: z.object({ testId: IdSchema, variant: z.string() }).strict().nullable(),
  })
  .strict();
export type PriceQuote = z.infer<typeof PriceQuoteSchema>;
