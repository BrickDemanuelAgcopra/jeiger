/**
 * The phone's words for membership dues and giving (TASK-103c · `RSVP-5`).
 *
 * The phone has no message catalogue, so these are the web's English
 * (`apps/web` `giving.dues`, `giving.fundraising`), typed over every status so
 * a status the contracts add is a compile error here rather than a raw enum on
 * a badge (q459). Which controls appear is not here: that is
 * `memberDuesActions` / `fundraisingDonorActions` in contracts.
 */

import type { DonationStatus, DuesInterval, MemberDues, MemberDuesStatus } from '@jeiger/contracts';

export const MEMBER_DUES_BADGES = {
  pending: 'payment pending',
  trialing: 'free trial',
  active: 'paid',
  past_due: 'payment failed',
  lapsed: 'unpaid',
  cancelled: 'cancelled',
} as const satisfies Record<MemberDuesStatus, string>;

export const PER_INTERVAL = {
  month: (amount: string) => `${amount} a month`,
  quarter: (amount: string) => `${amount} a quarter`,
  year: (amount: string) => `${amount} a year`,
} as const satisfies Record<DuesInterval, (amount: string) => string>;

export const INTERVAL_NAMES = {
  month: 'Monthly',
  quarter: 'Quarterly',
  year: 'Yearly',
} as const satisfies Record<DuesInterval, string>;

export const DONATION_STATUS_LABELS = {
  pending: 'processing',
  paid: 'received',
  failed: 'not completed',
  refunded: 'refunded',
  disputed: 'under dispute',
  charged_back: 'charged back',
} as const satisfies Record<DonationStatus, string>;

function day(iso: string | null): string {
  return iso === null ? '' : new Date(iso).toLocaleDateString();
}

/** Where a member stands, in one sentence — the web's `giving.dues.status.*`. */
export function duesStatusLine(mine: MemberDues): string {
  if (mine.cancelAtPeriodEnd && mine.currentPeriodEnd !== null) {
    return `Your dues end on ${day(mine.currentPeriodEnd)}. You won’t be charged again.`;
  }
  switch (mine.status) {
    case 'pending':
      return 'Your first payment is being confirmed.';
    case 'trialing':
      return `Free trial until ${day(mine.trialEndsAt)}.`;
    case 'active':
      return `Paid through ${day(mine.currentPeriodEnd)}.`;
    case 'past_due': {
      const retry = mine.openCharge?.nextRetryAt ?? null;
      return retry === null
        ? 'Your last payment didn’t go through.'
        : `Your last payment didn’t go through. We’ll try again on ${day(retry)}.`;
    }
    case 'lapsed':
      return 'Unpaid. Paying starts a fresh period today.';
    case 'cancelled':
      return 'You no longer pay dues here.';
  }
}
