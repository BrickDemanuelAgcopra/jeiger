/**
 * What the plan screen draws, as pure functions (TASK-094a · `PLAN-1`,
 * `PLAN-3`; feature map §29).
 *
 * Not `server-only`, so a unit test can hold every branch — and so the one
 * rule that matters most is written once: **which control a plan card offers**.
 * A card that offered "Subscribe" beside a live subscription would put a second
 * one on top of it; a card that offered "Change" on a subscription the App
 * Store bills would answer `managed_by_store`. Nothing here names a plan: every
 * decision reads the plan's own fields (`isDefault`, `interval`, `price`) and
 * the subscription's (`store`, `perpetual`), never a slug.
 */

import {
  AdUpgradePromptIdSchema,
  IdSchema,
  liveSubscriptionOf,
  type BillingSubscription,
  type PublicPlan,
} from '@jeiger/contracts';

/** What `/plans?done=` may say. Anything else is ignored rather than rendered. */
export const PLAN_OUTCOMES = ['subscribed', 'changed', 'cancelled', 'purchased'] as const;
export type PlanOutcome = (typeof PLAN_OUTCOMES)[number];

export function planOutcomeOf(value: string | string[] | undefined): PlanOutcome | undefined {
  return typeof value === 'string' && (PLAN_OUTCOMES as readonly string[]).includes(value)
    ? (value as PlanOutcome)
    : undefined;
}

/** `?plan=` — a plan id to highlight (a denial's `upgradePath`), or nothing. */
export function highlightedPlanOf(value: string | string[] | undefined): string | undefined {
  const parsed = IdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** `?promptId=` — the ad serve's prompt, carried into the checkout; malformed is dropped. */
export function adPromptOf(value: string | string[] | undefined): string | undefined {
  const parsed = AdUpgradePromptIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The control one plan card draws.
 *
 * - `current` — the viewer's live plan; the card says so and nothing else. A
 *   signed-in account with no subscription holds the free tier.
 * - `free` — the free tier, shown to a visitor who is not signed in: it is
 *   nobody's plan yet.
 * - `included` — the audience's free tier, held without a subscription; there
 *   is nothing to buy (cancelling a paid plan is how somebody returns to it).
 * - `subscribe` / `change` — start a subscription, or move the live one.
 * - `buy` — a lifetime plan, bought once (`POST /me/lifetime-purchases`).
 * - `managed_elsewhere` — the live subscription is billed by a store, which is
 *   where it is changed (P78).
 * - `held` — the viewer holds a lifetime plan; it is never changed or renewed.
 * - `unavailable` — a paid plan with no price here; nothing can be charged.
 */
export type PlanControl =
  | 'current'
  | 'free'
  | 'included'
  | 'subscribe'
  | 'change'
  | 'buy'
  | 'managed_elsewhere'
  | 'held'
  | 'unavailable';

export function planControlOf(
  plan: PublicPlan,
  live: BillingSubscription | undefined,
  signedIn: boolean,
): PlanControl {
  if (live !== undefined && live.planId === plan.id) return 'current';
  if (plan.isDefault) {
    if (!signedIn) return 'free';
    return live === undefined ? 'current' : 'included';
  }
  if (plan.price === null) return 'unavailable';
  if (live !== undefined && live.store !== 'web') return 'managed_elsewhere';
  if (live !== undefined && live.perpetual) return 'held';
  if (plan.interval === 'lifetime') return 'buy';
  return live === undefined ? 'subscribe' : 'change';
}

/**
 * The live subscription the screen acts on, and whether it has recurring
 * controls (cancel): a store subscription is cancelled at the store and a
 * lifetime one is never cancelled at all.
 */
export function liveOf(subscriptions: readonly BillingSubscription[]): {
  readonly live: BillingSubscription | undefined;
  readonly cancellable: boolean;
} {
  const live = liveSubscriptionOf(subscriptions);
  return {
    live,
    cancellable:
      live !== undefined && live.store === 'web' && !live.perpetual && !live.cancelAtPeriodEnd,
  };
}
