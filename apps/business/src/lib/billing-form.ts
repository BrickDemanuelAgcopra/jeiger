/**
 * The cancellation form's shape (`PLAN-3`).
 *
 * The reason list is `@jeiger/contracts`' own closed set — six a churn survey
 * actually distinguishes, plus `other`. It is imported rather than restated,
 * because a second list is a second list that drifts, and a reason the API
 * refuses is a cancel button that answers 422 at the worst possible moment.
 *
 * `other` requires a comment. The API enforces it; this mirrors the rule so the
 * form can say so before a round trip, and because "other" with no comment
 * records nothing — a year of those is a year of churn data nobody can act on.
 */

import { SUBSCRIPTION_CANCEL_REASONS, SubscriptionCancelReasonSchema } from '@jeiger/contracts';
import { z } from 'zod';

export { SUBSCRIPTION_CANCEL_REASONS };

export const CancelFormSchema = z
  .object({
    reason: SubscriptionCancelReasonSchema,
    comment: z.string().trim().min(1).max(2_000).nullable(),
  })
  .strict()
  .refine((value) => value.reason !== 'other' || value.comment !== null, {
    message: 'Tell us what "other" means, or the answer records nothing.',
    path: ['comment'],
  });
export type CancelForm = z.infer<typeof CancelFormSchema>;

/**
 * How a plan's price reads.
 *
 * Minor units divided by 100 at the very edge of rendering and nowhere else —
 * CLAUDE.md's rule. `Intl.NumberFormat` rather than a template, because a
 * currency symbol's position is a property of the locale and not of the
 * currency: `1 234,00 €` and `€1,234.00` are the same amount.
 */
export function formatMoney(minor: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(minor / 100);
}

/** "per month", "per year" — a plan's interval as a message key. */
export function intervalKey(interval: string): string {
  return `billing.interval.${interval}`;
}

/*
 * TASK-324 · `PLAN-4`. An add-on is billed by its plan's interval; the
 * dashboard also says roughly what that is a day, the way local advertising is
 * usually quoted. An estimate for reading, never an amount charged.
 */

/** Days in one billing interval, for the per-day estimate. `lifetime` has none. */
const INTERVAL_DAYS: Readonly<Record<string, number>> = {
  weekly: 7,
  monthly: 365 / 12,
  quarterly: 365 / 4,
  semiannual: 365 / 2,
  annual: 365,
};

/** About what a price is per day, in whole minor units, or `null` when it has no period. */
export function perDayMinor(amountMinor: number, interval: string): number | null {
  const days = INTERVAL_DAYS[interval];
  if (days === undefined || amountMinor <= 0) return null;
  return Math.round(amountMinor / days);
}

/** The add-ons a listing may still add: on the list, on sale, and not already held. */
export function addablePlans<T extends { readonly id: string }>(
  plans: readonly T[],
  addOnPlanIds: readonly string[],
  heldPlanIds: readonly string[],
): T[] {
  const allowed = new Set(addOnPlanIds);
  const held = new Set(heldPlanIds);
  return plans.filter((plan) => allowed.has(plan.id) && !held.has(plan.id));
}

/** The account's own plans: everything that is not sold per listing. */
export function basePlans<T extends { readonly id: string }>(
  plans: readonly T[],
  addOnPlanIds: readonly string[],
): T[] {
  const addOns = new Set(addOnPlanIds);
  return plans.filter((plan) => !addOns.has(plan.id));
}
