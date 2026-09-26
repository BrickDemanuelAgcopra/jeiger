/**
 * TASK-092f · per-group Pro pricing and free-Starter eligibility (`MON-2`;
 * feature map §39 "Organizer & Pro subscriptions incl. per-group Pro charges").
 *
 * Feature map §39 is the whole specification: "Starter free-for-first-time,
 * Standard monthly/6-mo/annual, Pro per group"; the organizer "subscribe[s];
 * group count drives price"; the administrator has a "per-seat/per-group
 * pricing model, eligibility for free Starter". No document says what a group
 * is for billing, what "first-time" means, or how long "free" lasts. The
 * defaults chosen are PRD §12 q810–q814, and every one is data on a plan row
 * rather than a branch on a plan name.
 *
 * ## A quantity, not a price table
 *
 * A per-group plan is priced exactly like any other — the price book, geo
 * pricing, intro offers and coupons all still apply — and then **multiplied by
 * a quantity**: the number of groups the subscriber runs, never less than the
 * plan's `minimumQuantity`. Stripe carries it as the subscription item's
 * `quantity`, so a renewal invoice is right without JEIGER computing an amount.
 *
 * ## Which groups count
 *
 * {@link PER_GROUP_BILLABLE_STATUSES}: an **approved** group — one that is
 * live. A group waiting for §10's review is not charged for until a reviewer
 * lets it go live (it may be rejected); a closed group stops counting, which
 * is what "a group closed moves the price" means; a suspended group is not
 * billed while Trust & Safety holds it. That is a different list from
 * `groups.max`'s, which counts pending, closed and suspended groups too —
 * the limit is about how many groups somebody *has*, the price about how many
 * they *run* (q811).
 */

import { z } from 'zod';

import type { GroupStatus } from './group.js';

/*
 * ---------------------------------------------------------------------------
 * The quantity rule
 * ---------------------------------------------------------------------------
 */

/**
 * `plans.quantity_rule_json`. `null` is a flat plan (quantity 1).
 *
 * `minimumQuantity` is at least 1: a per-group subscription with no group is
 * still a subscription somebody holds, and a quantity of 0 would make the plan
 * free while it entitles — a free tier nobody decided (q812).
 */
export const PlanQuantityRuleSchema = z
  .object({
    model: z.literal('per_group'),
    minimumQuantity: z.int().min(1).max(1_000).default(1),
  })
  .strict();
export type PlanQuantityRule = z.infer<typeof PlanQuantityRuleSchema>;

/** The group statuses a per-group plan charges for (q811). */
export const PER_GROUP_BILLABLE_STATUSES: readonly GroupStatus[] = ['approved'];

/**
 * The quantity a subscription is billed at.
 *
 * @param billableGroups how many of the subscriber's groups are in
 *   {@link PER_GROUP_BILLABLE_STATUSES}; ignored for a flat plan.
 */
export function planQuantity(rule: PlanQuantityRule | null, billableGroups: number): number {
  if (rule === null) return 1;
  if (!Number.isInteger(billableGroups) || billableGroups < 0) {
    throw new RangeError(`A group count is a non-negative integer, got ${billableGroups}`);
  }
  return Math.max(rule.minimumQuantity, billableGroups);
}

/*
 * ---------------------------------------------------------------------------
 * Free grants
 * ---------------------------------------------------------------------------
 */

/**
 * Why a subscription costs nothing. `billing_subscriptions.free_grant`.
 *
 * One reason today: a plan marked `firstTimeFree`, taken by an account that
 * has never held an organizer subscription (q813). A free-granted row has no
 * payment provider behind it, so nothing renews it, charges it or dunns it;
 * it entitles until it is cancelled (q814).
 */
export const FREE_GRANTS = ['first_time_organizer'] as const;
export const FreeGrantSchema = z.enum(FREE_GRANTS);
export type FreeGrant = z.infer<typeof FreeGrantSchema>;

/** What the eligibility rule reads about an account's past. */
export interface OrganizerHistory {
  /** Every subscription the account has ever held, in any status, with its plan's audience. */
  readonly subscriptions: readonly { readonly audience: string }[];
}

/**
 * Whether a `firstTimeFree` plan is free for this account: it has **never**
 * held an organizer subscription — paid, free, cancelled or refunded (q813).
 * Once somebody has organized on JEIGER, Starter costs what it costs.
 */
export function firstTimeOrganizer(history: OrganizerHistory): boolean {
  return history.subscriptions.every((held) => held.audience !== 'organizer');
}
