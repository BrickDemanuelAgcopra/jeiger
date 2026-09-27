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

import { AdUpgradePromptIdSchema, IdSchema } from '@jeiger/contracts';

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
 * The control one plan card draws, and the live subscription the screen acts
 * on — moved to `@jeiger/contracts` (`billing-presentation.ts`) at TASK-094i,
 * when the phone's plan screen became the second surface to decide them.
 */
export { planControlOf, planScreenLiveOf as liveOf, type PlanControl } from '@jeiger/contracts';
