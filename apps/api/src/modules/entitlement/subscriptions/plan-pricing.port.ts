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

import type { CurrencyCode, FeatureAudience, PlanInterval } from '@jeiger/contracts';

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
  readonly trialDays: number;
  /** How long a failed renewal keeps entitling — feature map §29's "grace period". */
  readonly graceDays: number;
  /** The countries the plan may be sold in. Empty means every country. */
  readonly countryEligibility: readonly string[];
}

export interface PlanPricingPort {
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
}
