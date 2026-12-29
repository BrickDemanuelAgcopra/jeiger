/**
 * `PLAN_IN_FORCE` — which plan an account is on, for attributing a charge
 * (P92a · `MON-5`).
 *
 * `transactions.plan_id` is "the plan in force, for `MON-5`'s plan split", and
 * it is also the plan a `fee_schedule` row keyed on a plan is resolved against
 * (`MON-1`). Before P92a only a subscription charge carried one, so a plan-keyed
 * commission could never apply to a gift or a ticket, and the revenue-by-plan
 * split put every other sale under "no plan".
 *
 * A port on the owner of `user_subscriptions` rather than a query in
 * `modules/commerce`, for the module rule — and a narrower one than
 * `EntitlementResolver.planIdsOf`, which answers *every* plan an account holds
 * (the matrix unions them) when a ledger row needs exactly one.
 *
 * ## Which one, when an account holds several
 *
 * The **most recently started** entitling subscription whose plan is in one of
 * the audiences the stream's payer belongs to (`STREAM_PAYER_AUDIENCES`), and
 * failing that the first of those audiences' default plan. "Most recent" is a
 * choice, recorded as PRD §12 q785: it is the plan the account last *chose*,
 * which is also what an upgrade makes it, and it needs no price comparison
 * across currencies to decide.
 */

import type { FeatureAudience, FeatureKey } from '@jeiger/contracts';

export const PLAN_IN_FORCE = Symbol('PLAN_IN_FORCE');

export interface PlanInForcePort {
  /**
   * The plan `userId` is on in one of `audiences` at `at` (default: now), or
   * `null` when they hold none and no audience has an active default plan.
   *
   * May throw on an unreachable store; the ledger treats that as an
   * unattributed plan, never as a failed record.
   */
  planInForce(
    userId: string,
    audiences: readonly FeatureAudience[],
    at?: Date,
  ): Promise<string | null>;

  /**
   * Whose plan `planId` is, **whatever its status** — a renewal of a plan an
   * administrator has since retired is still a subscription sale of that
   * audience, which `PLAN_PRICING.priceFor` (sellable plans only) cannot say.
   * `null` for an unknown plan.
   */
  audienceOf(planId: string): Promise<FeatureAudience | null>;

  /**
   * TASK-324 · the plans of an audience that may be bought for one listing:
   * active, not the default, and named as an add-on by an active plan
   * (`listingAddOnPlanIds` in contracts is the rule).
   */
  listingAddOnPlanIds(audience: FeatureAudience): Promise<string[]>;

  /**
   * TASK-092g · whether `planId` itself grants `featureKey` — "is this an
   * ad-free plan?" for attributing an upgrade to the prompt that sold it.
   * `false` for an unknown plan or a cell that grants nothing. May throw.
   */
  grantsFeature(planId: string, featureKey: FeatureKey): Promise<boolean>;
}
