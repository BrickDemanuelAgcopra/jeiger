/**
 * `PLAN_PRICING` — what a plan costs, for the module that bills it (P26).
 *
 * `modules/commerce` has to know a plan's price, cadence, trial and grace
 * window before it can create a subscription, and it may not read `plans`
 * (CLAUDE.md, Backend). This is that question as a port, next to
 * `SUBSCRIPTION_WRITER` and for the same reason: the plan builder stays in one
 * module and the billing stays in the other.
 *
 * **It answers the *resolved* price, not the row.** `plans.geo_pricing_json`
 * overrides `price_json` per country and `intro_offer_json` overrides both for
 * a bounded number of periods — three fields whose precedence is a plan-builder
 * decision, not a billing one. Resolving here means `commerce` cannot get that
 * order wrong, and a later prompt's price book (`MON-3` dynamic pricing, P92)
 * changes the resolution without touching the module that charges.
 *
 * **A plan that cannot be sold is not returned.** `draft` and `retired` plans,
 * and the audience default (which nobody subscribes to — everyone holds it),
 * answer `null`. That is what stops a client subscribing to a plan with no
 * price by guessing its id.
 */

import type {
  BillingStore,
  CurrencyCode,
  FeatureAudience,
  PlanInterval,
  PlanQuantityRule,
  PricePlatform,
} from '@jeiger/contracts';

export const PLAN_PRICING = Symbol('PLAN_PRICING');

/** A sellable plan, with its price already resolved for one country. */
export interface ResolvedPlanPrice {
  readonly planId: string;
  readonly name: string;
  readonly audience: FeatureAudience;
  readonly interval: PlanInterval;
  /** Minor units, after geo pricing and any intro offer. */
  readonly amount: number;
  readonly currency: CurrencyCode;
  /** The plan's list price before an intro offer, for a client that shows both. */
  readonly listAmount: number;
  /** Billing periods the intro price applies for; `0` when there is no intro offer. */
  readonly introPeriods: number;
  /** TASK-092c · the intro price per period, or `null`; charged as a discount on `listAmount`. */
  readonly introAmount: number | null;
  /** TASK-092c · where the price is paid; the book may price a store differently. */
  readonly platform: PricePlatform;
  /** TASK-092c · the `plan_prices` row that priced it; `null` for the plan's own fields. */
  readonly priceRowId: string | null;
  /**
   * TASK-092c · the running price test on this plan and the buyer's variant in
   * it, or `null` (no test, or a visitor, who is always priced as control).
   * Recorded on the sale, so a test's results are counted from what was sold.
   */
  readonly priceTest: { readonly testId: string; readonly variant: string } | null;
  readonly trialDays: number;
  /** How long a failed renewal keeps entitling — feature map §29's "grace period". */
  readonly graceDays: number;
  /** The countries the plan may be sold in. Empty means every country. */
  readonly countryEligibility: readonly string[];
  /**
   * TASK-092f · how the price is multiplied: `null` is one unit, `per_group`
   * the groups the subscriber runs (`planQuantity`). The amounts above are
   * **per unit**.
   */
  readonly quantityRule: PlanQuantityRule | null;
  /** TASK-092f · free for an account that has never held an organizer subscription. */
  readonly firstTimeFree: boolean;
}

/** TASK-092c · who is being quoted, where, on what, and when. */
export interface PriceQuoteContext {
  /** ISO-3166-1 alpha-2; omitted prices as a buyer who could not be placed. */
  readonly country?: string | undefined;
  /** Defaults to `web`. */
  readonly platform?: PricePlatform | undefined;
  /** The buyer, for a running price test's cohort; omitted is a visitor (control). */
  readonly userId?: string | null | undefined;
  /** Defaults to now; a scheduled price is in force from its own instant. */
  readonly at?: Date | undefined;
}

export interface PlanPricingPort {
  /**
   * TASK-092c · the price book's answer for one buyer: the most specific row in
   * force (`resolvePriceBook`) for their country, platform and price-test
   * variant, or `null` when the plan is not sellable to them.
   */
  quote(planId: string, context: PriceQuoteContext): Promise<ResolvedPlanPrice | null>;

  /**
   * The resolved price for one plan in one country, or `null` when the plan is
   * unknown, not sellable, or not sold there.
   *
   * @param country ISO-3166-1 alpha-2. A caller that cannot be placed passes
   * `undefined` and gets the plan's base price — a payer whose country is
   * unknown is billed the list price rather than refused, because refusing
   * would make an unlocatable visitor unable to buy anything at all.
   */
  priceFor(planId: string, country?: string): Promise<ResolvedPlanPrice | null>;

  /**
   * P78 · the plan an App Store or Play product id is mapped to
   * (`plans.store_products_json`), or `null` when no plan names it.
   *
   * **Neither status nor country is a reason to answer `null` here**, unlike
   * {@link priceFor}: by the time this is asked the store has already sold the
   * product and taken the money, and a renewal of a plan an administrator has
   * since retired is still a renewal of something somebody bought. Refusing
   * would leave a paying subscriber with nothing. Only a draft (never sold) and
   * the audience default (never bought) are excluded.
   */
  planForStoreProduct(store: BillingStore, productId: string): Promise<StorePlan | null>;

  /** P78 · every sellable plan with a product id at `store` — the phone's catalogue. */
  storeCatalogue(store: BillingStore): Promise<readonly StorePlan[]>;

  /**
   * TASK-092f · how a plan's price is multiplied, **whatever its status**, or
   * `undefined` when no plan has the id. Asked when a subscription is
   * recounted: a subscriber on a per-group plan an administrator has since
   * retired still holds a per-group subscription ({@link planForStoreProduct}'s
   * argument).
   */
  quantityRuleOf(planId: string): Promise<PlanQuantityRule | null | undefined>;
}

/** A plan as a store product maps to it. */
export interface StorePlan {
  readonly planId: string;
  readonly name: string;
  readonly audience: FeatureAudience;
  readonly interval: PlanInterval;
  readonly productId: string;
  readonly graceDays: number;
}
