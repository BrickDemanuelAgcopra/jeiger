/**
 * The Purchases screen's sentences (P78). Pure, so they are tested once; no
 * plan name or price is written here — names come from the API's catalogue and
 * prices from the store (CLAUDE.md: no plan conditionals in client code).
 */

import type { BillingSubscription, PlanInterval } from '@jeiger/contracts';

/** The statuses a subscription is still "yours" in: shown in "Your plan". */
export const LIVE_STATUSES: ReadonlySet<BillingSubscription['status']> = new Set([
  'trialing',
  'active',
  'grace',
  'past_due',
]);

export const STORE_UNAVAILABLE =
  'Purchases are not available in this app right now. Anything you have bought is still yours.';

export function intervalWord(interval: PlanInterval): string {
  switch (interval) {
    case 'weekly':
      return 'a week';
    case 'monthly':
      return 'a month';
    case 'quarterly':
      return 'every 3 months';
    case 'semiannual':
      return 'every 6 months';
    case 'annual':
      return 'a year';
    case 'lifetime':
      return 'once';
  }
}

function day(iso: string | null): string | null {
  if (iso === null) return null;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime())
    ? null
    : parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * What a subscription's state means for the person holding it. `grace` and
 * `past_due` are the two a store's billing retry produces; they differ in
 * whether the plan still works, and the sentences say exactly that.
 */
export function subscriptionSentence(subscription: BillingSubscription): string {
  // TASK-092b · a lifetime purchase has no period and never renews, so the
  // recurring sentences below ("Ends at the end of this period") would be wrong.
  if (subscription.perpetual) {
    return subscription.status === 'active'
      ? 'Yours to keep. It never renews.'
      : 'Ended: the purchase was refunded.';
  }
  const end = day(subscription.currentPeriodEnd);
  switch (subscription.status) {
    case 'trialing':
      return end === null ? 'Free trial.' : `Free trial until ${end}.`;
    case 'active':
      if (subscription.cancelAtPeriodEnd || !subscription.autoRenew) {
        return end === null ? 'Ends at the end of this period.' : `Ends on ${end}.`;
      }
      return end === null ? 'Active.' : `Renews on ${end}.`;
    case 'grace': {
      const until = day(subscription.graceEndsAt);
      return until === null
        ? 'The last payment did not go through. Your plan still works while the store retries.'
        : `The last payment did not go through. Your plan still works until ${until} while the store retries.`;
    }
    case 'past_due':
      return 'The last payment did not go through, so the plan is paused. Update your payment details in the store.';
    case 'cancelled':
      return 'Cancelled.';
    case 'expired':
      return 'Expired.';
  }
}

/** Where a subscription is managed. JEIGER cannot cancel a store's billing. */
export function manageLabel(store: BillingSubscription['store']): string {
  if (store === 'apple') return 'Manage in the App Store';
  if (store === 'google') return 'Manage in Google Play';
  return 'Managed on the JEIGER website';
}
