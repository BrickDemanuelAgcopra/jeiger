/**
 * Plans, the entitlement matrix and quotas (`PLAN-1`, `PLAN-2`).
 *
 * PDD §5.2 gives four tables in four lines:
 *
 * ```sql
 * plans(id, audience, name, price_json, interval, geo_pricing_json, trial_days, status)
 * entitlements(plan_id, feature_key, value_json)
 * user_subscriptions(user_id, plan_id, status, renews_at, store, external_id)
 * quotas(user_id, feature_key, used, resets_at)
 * ```
 *
 * This file is their shape — what a row may hold, what the plan builder may
 * write, and the two pure functions the PDD §6 resolver's fourth step is built
 * from. It is not the matrix itself; see "What ships empty" below.
 *
 * ## Three rules, each chosen in one direction on purpose
 *
 * **1. A cell's shape is chosen by the feature key, not stored beside it.**
 * `FEATURE_KEY_META[key].kind` already says whether a capability is a
 * `boolean`, a standing `limit` or a periodic `quota` (P03), so
 * `entitlementValueSchemaFor(key)` derives the schema rather than trusting an
 * administrator to pair them. A weekly period cannot be written onto
 * `event.create.date`, and a bare `true` cannot be written onto
 * `events.per_month` — both would otherwise be a row the resolver has to
 * interpret at request time, which is where a plan bug becomes a 500 on a
 * payment endpoint.
 *
 * **2. The union is `OR` for booleans and `max` for numbers, and `null` — which
 * means unlimited — wins.** PDD §5.3: "effective entitlements = union of active
 * plans + add-ons". Two active plans that both grant `dating.superswipe` give
 * the larger allowance, never the sum: an allowance is a ceiling the product
 * chose per tier, and adding them would make holding a lapsed annual plan
 * alongside a monthly one quietly double it. `mergeEntitlementValues` is pure
 * and total so the rule is testable without a database.
 *
 * **3. A quota's period is part of the grant.** Feature map §29 lists
 * "SuperSwipes/**wk**" beside "events per **month**", so one global reset
 * cadence cannot express the matrix. The period travels in the cell, and
 * `quota-period.ts` in `apps/api` turns it into boundaries.
 *
 * ## What ships empty, and why
 *
 * `PLAN_CATALOGUE` holds the fourteen plans `PLAN-1` names — and **no
 * entitlement cells**. Feature map §29 names the plans and lists every
 * capability the matrix must *cover*; it states nowhere which plan grants which
 * capability, nor a single quota number, nor a price. So plans are seeded as
 * `draft` with no price and `entitlements` ships with zero rows: the cells are
 * administrator decisions written through the plan builder, exactly like
 * `config` and `feature_flags` rows and unlike `roles`, which are upserted from
 * a catalogue on every deploy.
 *
 * The consequence is deliberate and worth stating plainly: on a freshly
 * migrated database every gated capability denies with reason `plan`. That is
 * the reversible direction. Guessing six hundred cells and a dozen quota
 * numbers would ship answers to a product question as behaviour, and would do
 * it in the one table nobody re-reads once the product looks like it works.
 * Recorded as PRD §12 question 33.
 */

import { z } from 'zod';
import {
  FEATURE_AUDIENCES,
  FEATURE_KEY_META,
  FeatureKeySchema,
  isFeatureKey,
  type FeatureAudience,
  type FeatureKey,
} from './feature-keys.js';
import { PlanQuantityRuleSchema } from './organizer-pricing.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Enumerations
 * ---------------------------------------------------------------------------
 */

/**
 * Billing cadence — the duration catalogue (feature map §29:
 * "weekly/monthly/annual"; §39 "Subscription bundles & lifetime plans":
 * "weekly / monthly / 3-6-12-month / lifetime one-time"; §40: "Lifetime Plans").
 *
 * `quarterly` and `semiannual` are §39's 3- and 6-month bundles; `annual` is its
 * 12-month one. They are values of one column rather than a second "bundle"
 * table because a bundle *is* a plan billed for a longer period: the matrix,
 * the upgrade path and the store mapping are the plan's, and a second shape
 * would be a second place for them to disagree.
 *
 * `lifetime` is a plan that never renews: it is sold as **one payment**
 * (a PaymentIntent, an App Store non-consumable, a Play one-time product —
 * never a recurring price), and the purchase is a `billing_subscriptions` row
 * the database refuses a renewal date on (`perpetual`, TASK-092b). It is an
 * interval rather than a status because it is what the *price* buys.
 */
export const PLAN_INTERVALS = [
  'weekly',
  'monthly',
  'quarterly',
  'semiannual',
  'annual',
  'lifetime',
] as const;
export const PlanIntervalSchema = z.enum(PLAN_INTERVALS);
export type PlanInterval = z.infer<typeof PlanIntervalSchema>;

/** A recurring interval as a count of calendar units — what a price provider bills. */
export interface PlanDuration {
  readonly unit: 'week' | 'month' | 'year';
  readonly count: number;
}

/**
 * The duration catalogue: each interval as the period it renews after, or
 * `null` for the one that does not renew.
 *
 * Twelve months is written as a year and three months as three months, which
 * is exactly Stripe's `recurring: { interval, interval_count }` and the way the
 * stores define their subscription periods — so this table *is* what a
 * provider is told, not a restatement of it.
 */
export const PLAN_DURATIONS: Readonly<Record<PlanInterval, PlanDuration | null>> = {
  weekly: { unit: 'week', count: 1 },
  monthly: { unit: 'month', count: 1 },
  quarterly: { unit: 'month', count: 3 },
  semiannual: { unit: 'month', count: 6 },
  annual: { unit: 'year', count: 1 },
  lifetime: null,
};

/** Whether a plan of this interval is billed again. Only `lifetime` is not. */
export function planIntervalRenews(interval: PlanInterval): boolean {
  return PLAN_DURATIONS[interval] !== null;
}

/**
 * One period's price as a monthly figure — the MRR contribution.
 *
 * `null` for `lifetime`, which is not recurring revenue. A week is `52 / 12` of
 * a month rather than a quarter, because a month is not four weeks and the 4×
 * convention understates a weekly plan by 8%.
 */
export function monthlyAmountOf(amount: number, interval: PlanInterval): number | null {
  const duration = PLAN_DURATIONS[interval];
  if (duration === null) return null;
  switch (duration.unit) {
    case 'week':
      return Math.round((amount * 52) / 12 / duration.count);
    case 'month':
      return Math.round(amount / duration.count);
    case 'year':
      return Math.round(amount / 12 / duration.count);
  }
}

/**
 * A plan's lifecycle in the builder.
 *
 * `draft` is what the catalogue seeds, and it is not cosmetic: a draft plan is
 * invisible to the subscribe surface and cannot be the audience default, so a
 * plan with no price cannot be sold. `retired` keeps existing subscribers
 * entitled while removing the plan from the price list — deleting it would
 * revoke a capability somebody paid for.
 */
export const PLAN_STATUSES = ['draft', 'active', 'retired'] as const;
export const PlanStatusSchema = z.enum(PLAN_STATUSES);
export type PlanStatus = z.infer<typeof PlanStatusSchema>;

/**
 * How often a `quota`-kind allowance refills (feature map §29: "SuperSwipes/wk",
 * "events per month"; PDD §6: "a weekly/daily reset scheduler").
 */
export const QUOTA_PERIODS = ['daily', 'weekly', 'monthly'] as const;
export const QuotaPeriodSchema = z.enum(QUOTA_PERIODS);
export type QuotaPeriod = z.infer<typeof QuotaPeriodSchema>;

/**
 * `user_subscriptions.status`.
 *
 * Only `active` and `trialing` entitle. `past_due` does **not**: feature map
 * §29's "failed-payment recovery" is P26's job, and a subscription in dunning
 * that still granted every capability would make recovery optional. `grace` is
 * the plan's own `grace_days` after a failed renewal — the window in which the
 * capability survives — and it entitles, which is the whole point of the
 * column. The set is closed here so `commerce` (P26) and this module cannot
 * disagree about which of them means "paid".
 */
export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'active',
  'grace',
  'past_due',
  'cancelled',
  'expired',
] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

/** The statuses that grant what the plan grants. Everything else grants nothing. */
export const ENTITLING_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'trialing',
  'active',
  'grace',
];

export function subscriptionEntitles(status: string): boolean {
  return (ENTITLING_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/**
 * Where a subscription was bought (PDD §5.2 `user_subscriptions.store`).
 *
 * `web` is Stripe; the two store values are `PAY-1`'s mobile billing, where the
 * receipt rather than JEIGER is the authority on whether the subscription is
 * live. `admin` is a grant made from the console — a comped plan for a partner
 * — and it exists so a subscription with no provider reference is not an
 * anomaly somebody has to explain during a reconciliation.
 */
export const SUBSCRIPTION_STORES = ['web', 'apple', 'google', 'admin'] as const;
export const SubscriptionStoreSchema = z.enum(SUBSCRIPTION_STORES);
export type SubscriptionStore = z.infer<typeof SubscriptionStoreSchema>;

/*
 * ---------------------------------------------------------------------------
 * The value in one `entitlements` row
 * ---------------------------------------------------------------------------
 */

/**
 * A ceiling, where `null` means unlimited.
 *
 * `null` rather than a sentinel like `-1` or `Number.MAX_SAFE_INTEGER`: both of
 * those are numbers that survive arithmetic, and "unlimited minus one" is a
 * bug that only shows up on the tier that pays the most.
 */
const LimitSchema = z.int().nonnegative().nullable();

/** A `boolean`-kind cell: granted, or not. */
export const BooleanEntitlementSchema = z.boolean();

/** A `limit`-kind cell: a standing ceiling that is checked, never consumed. */
export const LimitEntitlementSchema = z.object({ limit: LimitSchema }).strict();
export type LimitEntitlement = z.infer<typeof LimitEntitlementSchema>;

/** A `quota`-kind cell: an allowance consumed within a period and then refilled. */
export const QuotaEntitlementSchema = z
  .object({ limit: LimitSchema, period: QuotaPeriodSchema })
  .strict();
export type QuotaEntitlement = z.infer<typeof QuotaEntitlementSchema>;

/**
 * Any cell, as it is stored in `entitlements.value_json`.
 *
 * The open union is what a row is *parsed* as when the key is unknown — a row
 * for a feature key a later deploy removed. Code that has a key in hand should
 * use `entitlementValueSchemaFor`, which is narrower.
 */
export const EntitlementValueSchema = z.union([
  BooleanEntitlementSchema,
  LimitEntitlementSchema,
  QuotaEntitlementSchema,
]);
export type EntitlementValue = z.infer<typeof EntitlementValueSchema>;

/**
 * The schema one feature key's cell must satisfy.
 *
 * Rule 1 in the header. The kind comes from `FEATURE_KEY_META`, so the plan
 * builder, the seeder and the resolver all validate against the same statement
 * of what the capability *is*.
 */
export function entitlementValueSchemaFor(key: FeatureKey): z.ZodType<EntitlementValue> {
  switch (FEATURE_KEY_META[key].kind) {
    case 'boolean':
      return BooleanEntitlementSchema;
    case 'limit':
      return LimitEntitlementSchema;
    case 'quota':
      return QuotaEntitlementSchema;
  }
}

/**
 * Validate a `(feature_key, value_json)` pair from an untrusted boundary.
 *
 * Returns a Zod result rather than throwing, so the plan builder can report
 * every bad cell in one response instead of the first.
 */
export function parseEntitlementValue(key: string, value: unknown): z.ZodSafeParseResult<unknown> {
  if (!isFeatureKey(key)) return z.never().safeParse(value);
  return entitlementValueSchemaFor(key).safeParse(value);
}

/**
 * Combine two cells for the same feature key — rule 2 in the header.
 *
 * Total and associative, so folding over any number of plans in any order gives
 * the same answer. Mismatched shapes cannot occur for a validated row, and if
 * they somehow do the *more permissive* shape is not chosen: the arms below
 * fall back to `left`, which is the value already accumulated, so a corrupt row
 * cannot widen a grant.
 */
export function mergeEntitlementValues(
  left: EntitlementValue,
  right: EntitlementValue,
): EntitlementValue {
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    if (typeof left !== 'boolean' || typeof right !== 'boolean') return left;
    return left || right;
  }

  // `null` is unlimited and beats every number; otherwise the larger allowance.
  const limit =
    left.limit === null || right.limit === null ? null : Math.max(left.limit, right.limit);

  if ('period' in left && 'period' in right) {
    // Two quota grants for one key with different periods: the *shorter* period
    // wins, because it is the one that refills sooner and therefore the more
    // generous of the two at equal limits. Ties are impossible — the periods
    // are ordered.
    const period =
      QUOTA_PERIODS.indexOf(left.period) <= QUOTA_PERIODS.indexOf(right.period)
        ? left.period
        : right.period;
    return { limit, period };
  }
  if ('period' in left || 'period' in right) return left;

  return { limit };
}

/*
 * ---------------------------------------------------------------------------
 * Plan columns (PDD §5.2, plus the builder's own fields from feature map §29)
 * ---------------------------------------------------------------------------
 */

/** One price point: an amount in minor units and its currency. */
export const PlanPriceSchema = z
  .object({ amount: MinorUnitsSchema.nonnegative(), currency: CurrencyCodeSchema })
  .strict();
export type PlanPrice = z.infer<typeof PlanPriceSchema>;

/**
 * `geo_pricing_json` — a price per country, overriding `price_json`.
 *
 * A map keyed by ISO-3166-1 alpha-2 rather than a list of `{country, price}`
 * objects, because the lookup is by country and a list permits two rows for one
 * country with no way to say which wins.
 */
export const GeoPricingSchema = z.record(CountryCodeSchema, PlanPriceSchema);
export type GeoPricing = z.infer<typeof GeoPricingSchema>;

/**
 * `intro_offer_json` — feature map §29's "intro offers".
 *
 * A price for a bounded number of billing periods, after which the plan's own
 * price applies. `periods` rather than days, so an intro offer on an annual
 * plan means what it says.
 */
export const IntroOfferSchema = z
  .object({ price: PlanPriceSchema, periods: z.int().min(1).max(24) })
  .strict();
export type IntroOffer = z.infer<typeof IntroOfferSchema>;

/**
 * `addons_json` — the plans that may be bought *alongside* this one.
 *
 * Plan ids, not a second kind of product: an add-on is a plan whose audience
 * matches and whose entitlements merge into the subscriber's through the same
 * union (PDD §5.3, "union of active plans + add-ons"). Modelling add-ons as
 * plans is what stops the matrix having two shapes.
 */
export const PlanAddonsSchema = z.array(IdSchema).max(50);

/**
 * `tax_json` — feature map §29's "tax" column on the builder.
 *
 * The *category* a plan falls into for tax purposes, not a rate: rates are
 * `tax.default_rate_bps` and its region overrides, and a rate frozen into a
 * plan row would be a legal change that needs a deploy.
 */
export const PlanTaxSchema = z
  .object({
    /** e.g. a jurisdiction's digital-services code. Opaque here; P92 interprets it. */
    category: z.string().trim().min(1).max(64).nullable(),
    /** Whether the plan's stated price already contains tax. */
    pricesIncludeTax: z.boolean(),
  })
  .strict();
export type PlanTax = z.infer<typeof PlanTaxSchema>;

/**
 * `store_products_json` — `PAY-1`'s Apple and Google product identifiers.
 *
 * Here as a column P78 fills, so a mobile receipt can be mapped back to a plan
 * without a lookup table living in the mobile app.
 */
export const StoreProductsSchema = z
  .object({
    apple: z.string().trim().min(1).max(200).nullish(),
    google: z.string().trim().min(1).max(200).nullish(),
  })
  .strict();
export type StoreProducts = z.infer<typeof StoreProductsSchema>;

/**
 * The write body of the plan builder — feature map §29's column, in full:
 * "name, description, price, weekly/monthly/annual, geo pricing, trial, intro
 * offers, add-ons, upgrade path, grace period, tax" and, for the business
 * builder, "category & country eligibility".
 *
 * `audience` and `slug` are absent: both are identity rather than
 * configuration, so they are set once at creation and never edited. Renaming a
 * plan's audience would silently move it between two price lists, and changing
 * a slug would break every `upgradePath` a client has cached.
 */
export const PlanInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2_000).nullish(),
    /** `null` while a plan is a draft — a price is what makes it sellable. */
    price: PlanPriceSchema.nullish(),
    interval: PlanIntervalSchema,
    geoPricing: GeoPricingSchema.default({}),
    trialDays: z.int().min(0).max(365).default(0),
    introOffer: IntroOfferSchema.nullish(),
    addons: PlanAddonsSchema.default([]),
    /** The plan a subscriber is offered next; what a `plan` denial reports. */
    upgradePath: IdSchema.nullish(),
    /** How long a failed renewal keeps entitling before the plan lapses. */
    graceDays: z.int().min(0).max(90).default(0),
    tax: PlanTaxSchema.nullish(),
    /** Business builder only: the business categories this plan may be sold to. */
    categoryEligibility: z.array(IdSchema).max(500).default([]),
    /** Empty means every country. */
    countryEligibility: z.array(CountryCodeSchema).max(250).default([]),
    storeProducts: StoreProductsSchema.nullish(),
    status: PlanStatusSchema.default('draft'),
    /**
     * Whether every account of this audience holds this plan without
     * subscribing — `PLAN-1`'s Free tier.
     *
     * A column rather than a well-known slug, because "Free" is a name product
     * may change and a magic string in the resolver would not survive it. At
     * most one plan per audience may carry it, which the database enforces.
     */
    isDefault: z.boolean().default(false),
    /**
     * TASK-092f · how the price is multiplied: `null` is a flat plan; `per_group`
     * charges the price once per group the subscriber runs (feature map §39
     * "Pro per group"). Organizer plans only — the service refuses it elsewhere.
     */
    quantityRule: PlanQuantityRuleSchema.nullish(),
    /**
     * TASK-092f · free for an account that has never held an organizer
     * subscription (feature map §39 "Starter free-for-first-time", q813).
     * Organizer plans only.
     */
    firstTimeFree: z.boolean().default(false),
  })
  .strict()
  .refine((input) => input.status !== 'active' || input.isDefault || input.price != null, {
    message: 'An active plan must have a price unless it is the audience default.',
    path: ['price'],
  })
  .refine((input) => !input.isDefault || input.interval === 'lifetime', {
    // The audience default is held by everybody and never renews, so any other
    // interval would put a renewal date on an account that never bought
    // anything.
    message: 'The audience default plan must have the lifetime interval.',
    path: ['interval'],
  })
  /*
   * TASK-092b · a lifetime plan is one payment, so the three fields that only
   * mean something between two payments mean nothing on it: a trial delays a
   * charge that is never repeated, an intro price covers "the first N periods"
   * of something with one period, and a grace window follows a failed
   * *renewal*. Refused rather than ignored, so the builder never shows an
   * administrator a setting that silently does nothing.
   */
  .refine((input) => input.interval !== 'lifetime' || input.trialDays === 0, {
    message: 'A lifetime plan is one payment and cannot have a trial.',
    path: ['trialDays'],
  })
  .refine((input) => input.interval !== 'lifetime' || input.introOffer == null, {
    message: 'A lifetime plan is one payment and cannot have an intro offer.',
    path: ['introOffer'],
  })
  /*
   * TASK-092c · an intro offer is charged as a repeating discount, which Stripe
   * counts in months; a week is not a whole number of them (PRD §12 q801).
   */
  .refine((input) => input.interval !== 'weekly' || input.introOffer == null, {
    message: 'A weekly plan cannot carry an intro offer: discounts are counted in months.',
    path: ['introOffer'],
  })
  .refine((input) => input.interval !== 'lifetime' || input.graceDays === 0, {
    message: 'A lifetime plan never renews, so it has no grace period.',
    path: ['graceDays'],
  })
  /*
   * TASK-092f · a quantity is something a subscription carries and changes: a
   * lifetime plan is one payment, and a store sells a fixed product at a fixed
   * price, so neither can follow a group count.
   */
  .refine((input) => input.quantityRule == null || input.interval !== 'lifetime', {
    message: 'A lifetime plan is one payment and cannot be priced per group.',
    path: ['quantityRule'],
  })
  .refine((input) => input.quantityRule == null || input.storeProducts == null, {
    message: 'A plan priced per group cannot be sold through an app store.',
    path: ['quantityRule'],
  })
  .refine((input) => !input.firstTimeFree || input.interval !== 'lifetime', {
    message: 'A lifetime plan cannot be free for first-time organizers.',
    path: ['firstTimeFree'],
  })
  .refine((input) => !input.firstTimeFree || !input.isDefault, {
    message: 'The audience default is already free for everybody.',
    path: ['firstTimeFree'],
  });
export type PlanInput = z.infer<typeof PlanInputSchema>;

/** One `plans` row as the builder and the resolver see it. */
export const PlanSchema = z
  .object({
    id: IdSchema,
    slug: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/u, 'Expected a lower_snake_case slug'),
    audience: z.enum(FEATURE_AUDIENCES),
    name: z.string().min(1),
    description: z.string().nullable(),
    price: PlanPriceSchema.nullable(),
    interval: PlanIntervalSchema,
    geoPricing: GeoPricingSchema,
    trialDays: z.int().min(0),
    introOffer: IntroOfferSchema.nullable(),
    addons: PlanAddonsSchema,
    upgradePath: IdSchema.nullable(),
    graceDays: z.int().min(0),
    tax: PlanTaxSchema.nullable(),
    categoryEligibility: z.array(IdSchema),
    countryEligibility: z.array(CountryCodeSchema),
    storeProducts: StoreProductsSchema.nullable(),
    status: PlanStatusSchema,
    isDefault: z.boolean(),
    /** TASK-092f · `null` is a flat plan. */
    quantityRule: PlanQuantityRuleSchema.nullable(),
    /** TASK-092f · free for an account that has never held an organizer subscription. */
    firstTimeFree: z.boolean(),
    updatedBy: IdSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Plan = z.infer<typeof PlanSchema>;

/** One `entitlements` row, as the builder renders and writes it. */
export const PlanEntitlementSchema = z
  .object({ featureKey: FeatureKeySchema, value: EntitlementValueSchema })
  .strict()
  .refine((row) => entitlementValueSchemaFor(row.featureKey).safeParse(row.value).success, {
    message: 'The value does not match the shape this feature key requires.',
    path: ['value'],
  });
export type PlanEntitlement = z.infer<typeof PlanEntitlementSchema>;

/**
 * The whole matrix for one plan, written in a single request.
 *
 * A replace rather than a patch: an administrator editing a plan is looking at
 * every cell at once, and a patch API makes "remove this grant" a different
 * verb from "change it", which is how a revoked capability ends up still
 * granted. Duplicate keys are refused rather than last-one-wins.
 */
export const PlanEntitlementsInputSchema = z
  .object({ entitlements: z.array(PlanEntitlementSchema).max(200) })
  .strict()
  .refine(
    (input) =>
      new Set(input.entitlements.map((row) => row.featureKey)).size === input.entitlements.length,
    { message: 'A feature key may appear at most once.', path: ['entitlements'] },
  );
export type PlanEntitlementsInput = z.infer<typeof PlanEntitlementsInputSchema>;

/** One `user_subscriptions` row. */
export const UserSubscriptionSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    planId: IdSchema,
    status: SubscriptionStatusSchema,
    /** `null` for a lifetime plan and for the audience default. */
    renewsAt: IsoDateTimeSchema.nullable(),
    /** When a `grace`, `cancelled` or `trialing` row stops entitling. */
    endsAt: IsoDateTimeSchema.nullable(),
    store: SubscriptionStoreSchema,
    externalId: z.string().nullable(),
    /** TASK-324/329 · the one listing an add-on was bought or granted for; `null` is the account's own plan. */
    businessId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type UserSubscription = z.infer<typeof UserSubscriptionSchema>;

/** `GET /admin/plans/:id/subscribers` — who holds a plan now (TASK-329). */
export const PlanSubscriberPageSchema = z
  .object({ items: z.array(UserSubscriptionSchema), total: z.int().min(0) })
  .strict();
export type PlanSubscriberPage = z.infer<typeof PlanSubscriberPageSchema>;

/** `POST /admin/users/:id/subscriptions` — a plan granted from the console. */
export const SubscriptionGrantSchema = z
  .object({
    planId: IdSchema,
    status: SubscriptionStatusSchema,
    endsAt: IsoDateTimeSchema.optional(),
    /** The listing the grant is for. Omitted, it is the account's own plan, read at every listing it owns. */
    businessId: IdSchema.optional(),
  })
  .strict();
export type SubscriptionGrant = z.infer<typeof SubscriptionGrantSchema>;

/** One `quotas` row — the durable copy of a Redis counter. */
export const QuotaRowSchema = z
  .object({
    userId: IdSchema,
    featureKey: FeatureKeySchema,
    used: z.int().nonnegative(),
    resetsAt: IsoDateTimeSchema,
  })
  .strict();
export type QuotaRow = z.infer<typeof QuotaRowSchema>;

/*
 * ---------------------------------------------------------------------------
 * The catalogue — `PLAN-1`'s thirteen plans, and nothing else
 * ---------------------------------------------------------------------------
 */

/**
 * A seeded plan. Deliberately narrower than `PlanInput`: the seed states
 * identity and audience and leaves every commercial decision unset.
 */
export interface PlanCatalogueEntry {
  readonly slug: string;
  readonly audience: FeatureAudience;
  readonly name: string;
  readonly description: string;
  /** True for the one plan per audience every account holds without subscribing. */
  readonly isDefault: boolean;
  /** Where the plan's *name* comes from — checked by review, not decoration. */
  readonly source: string;
}

function plan(entry: PlanCatalogueEntry): PlanCatalogueEntry {
  return entry;
}

/**
 * The fourteen plans `PLAN-1` names, verbatim.
 *
 * > "Consumer plans Free · Plus · Boost · Premium · Premium+; business plans
 * > Free page · Upgrade · Ads · Guest Manager · AI Receptionist ·
 * > Starter/Standard/Pro organizer · Enterprise"
 *
 * Every one is seeded `draft`, priced `null` and granting nothing. The
 * `organizer` audience takes the three organizer tiers; everything else on the
 * business list is `business`, which is what feature map §29's own split
 * ("Business/organizer plans") means once `FEATURE_AUDIENCES` separates the
 * two.
 *
 * **Two audiences have a default tier and one does not.** `PLAN-1` names a
 * "Free" consumer plan and a "Free page" business plan, so those two are held
 * by every account of their audience without a subscription. It names no free
 * organizer tier — the ladder starts at Starter — so an organizer with no
 * subscription resolves against no plan at all and is entitled to nothing
 * beyond the ungated. Inventing a free organizer tier to make the shape
 * symmetrical would be inventing a product.
 */
export const PLAN_CATALOGUE: readonly PlanCatalogueEntry[] = [
  plan({
    slug: 'free',
    audience: 'consumer',
    name: 'Free',
    description: 'Everything JEIGER offers without a subscription.',
    isDefault: true,
    source: 'PRD PLAN-1; feature map §29',
  }),
  plan({
    slug: 'plus',
    audience: 'consumer',
    name: 'Plus',
    description: 'The first paid consumer tier.',
    isDefault: false,
    source: 'PRD PLAN-1 ("Plus (Meetup+ analogue)")',
  }),
  plan({
    slug: 'boost',
    audience: 'consumer',
    name: 'Boost',
    description: 'Consumer tier above Plus.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §29',
  }),
  plan({
    slug: 'premium',
    audience: 'consumer',
    name: 'Premium',
    description: 'Consumer tier above Boost.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §29',
  }),
  plan({
    slug: 'premium_plus',
    audience: 'consumer',
    name: 'Premium+',
    description: 'The highest consumer tier.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §29',
  }),

  plan({
    slug: 'free_page',
    audience: 'business',
    name: 'Free page',
    description: 'A claimed business listing with no subscription.',
    isDefault: true,
    source: 'PRD PLAN-1; feature map §29',
  }),
  plan({
    slug: 'upgrade_package',
    audience: 'business',
    name: 'Upgrade package',
    description: 'Page upgrades: branding, portfolio, posts, sponsors.',
    isDefault: false,
    source: 'PRD PLAN-1 ("Upgrade"); feature map §25, §29',
  }),
  plan({
    slug: 'ads',
    audience: 'business',
    name: 'Ads',
    description: 'Advertising campaigns, placements and boosts.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §26, §29',
  }),
  plan({
    slug: 'guest_manager',
    audience: 'business',
    name: 'Guest Manager',
    description: 'Front-of-house: floor plans, tables, kiosk.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §29; RST-2',
  }),
  plan({
    slug: 'ai_receptionist',
    audience: 'business',
    name: 'AI Receptionist/Host',
    description: 'The AI phone system.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §29; AIP-1',
  }),
  plan({
    slug: 'enterprise',
    audience: 'business',
    name: 'Enterprise',
    description: 'Multi-location brands, bulk tools and enterprise ads.',
    isDefault: false,
    source: 'PRD PLAN-1; feature map §27, §29',
  }),

  plan({
    slug: 'organizer_starter',
    audience: 'organizer',
    name: 'Starter',
    description: 'The first organizer tier.',
    isDefault: false,
    source: 'PRD PLAN-1 ("Starter/Standard/Pro organizer")',
  }),
  plan({
    slug: 'organizer_standard',
    audience: 'organizer',
    name: 'Standard',
    description: 'Organizer tier above Starter.',
    isDefault: false,
    source: 'PRD PLAN-1 ("Starter/Standard/Pro organizer")',
  }),
  plan({
    slug: 'organizer_pro',
    audience: 'organizer',
    name: 'Pro',
    description: 'The highest organizer tier.',
    isDefault: false,
    source: 'PRD PLAN-1 ("Starter/Standard/Pro organizer")',
  }),
] as const;

/** The catalogue entry for a slug, or `undefined`. */
export function planCatalogueEntry(slug: string): PlanCatalogueEntry | undefined {
  return PLAN_CATALOGUE.find((entry) => entry.slug === slug);
}

/** The seeded default plan for one audience — the tier every account holds. */
export function defaultPlanSlug(audience: FeatureAudience): string | undefined {
  return PLAN_CATALOGUE.find((entry) => entry.audience === audience && entry.isDefault)?.slug;
}

/*
 * ---------------------------------------------------------------------------
 * The consumer plan screen — TASK-094a (`PLAN-1`, `PLAN-3`; feature map §29, §39)
 * ---------------------------------------------------------------------------
 */

/**
 * One plan as `GET /plans` publishes it — `toPublicPlan` in
 * `apps/api/src/modules/entitlement/plans/plans.controller.ts`.
 *
 * The price is **the viewer's quote** (their country, the web platform, their
 * price-test variant), so a surface draws it as it arrives and never looks it up
 * again. No entitlement matrix rides here (the route's own header says why), so
 * a plan card cannot list what the plan grants — only its name, description and
 * price.
 */
export const PublicPlanSchema = z
  .object({
    id: IdSchema,
    slug: z.string().min(1),
    audience: z.enum(FEATURE_AUDIENCES),
    name: z.string().min(1),
    description: z.string().nullable(),
    price: PlanPriceSchema.nullable(),
    interval: PlanIntervalSchema,
    trialDays: z.int().min(0),
    introOffer: IntroOfferSchema.nullable(),
    upgradePath: IdSchema.nullable(),
    isDefault: z.boolean(),
    quantityRule: PlanQuantityRuleSchema.nullable(),
    firstTimeFree: z.boolean(),
  })
  .strict();
export type PublicPlan = z.infer<typeof PublicPlanSchema>;

/** `GET /plans` answers a bare array. */
export const PublicPlanListSchema = z.array(PublicPlanSchema);

/**
 * The statuses in which a subscription has **not ended**: it still entitles
 * (`trialing`, `active`, `grace`) or it is in dunning (`past_due`).
 *
 * Wider than {@link ENTITLING_SUBSCRIPTION_STATUSES} on purpose. A plan screen
 * asks "is there something to change, or something to start?", and a
 * subscription whose card failed has not ended — a screen that offered a fresh
 * subscribe during dunning would put a second one on top of it.
 */
export const LIVE_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'trialing',
  'active',
  'grace',
  'past_due',
];

/** The subscription a plan screen changes rather than starts, if any. */
export function liveSubscriptionOf<T extends { readonly status: string }>(
  items: readonly T[],
): T | undefined {
  return items.find((entry) =>
    (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(entry.status),
  );
}

/**
 * Where every surface sends somebody to choose a plan: the upgrade notices, the
 * "Remove ads" prompt beside an ad slot, Settings. One helper so the web route
 * and the phone's deep link cannot name two different pages.
 *
 * `planId` highlights one plan (a denial's `upgradePath` is a plan id);
 * `promptId` is the ad serve's `upgradePrompt.promptId`, carried into the
 * checkout as `adPromptId` so the upgrade is attributed to the prompt (P92i).
 */
export const PLANS_PATH = '/plans';

export function plansPath(options: { planId?: string; promptId?: string } = {}): string {
  const query = new URLSearchParams();
  if (options.planId !== undefined) query.set('plan', options.planId);
  if (options.promptId !== undefined) query.set('promptId', options.promptId);
  const search = query.toString();
  return search.length === 0 ? PLANS_PATH : `${PLANS_PATH}?${search}`;
}
