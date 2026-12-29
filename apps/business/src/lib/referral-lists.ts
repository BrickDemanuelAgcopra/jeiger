/**
 * The pure half of Analytics ▸ Referrals and reported orders (TASK-339 · `MON-6`).
 *
 * Not `server-only`, so a test can hold it to the contracts catalogues: every
 * standing has a tone, and every value a list may carry has a message in both
 * languages (`referral-lists.test.ts`).
 */

import type { ReportedOrderStanding } from '@jeiger/contracts';

/** A claim's standing as a badge: approved is good news, reversed and rejected are not. */
export const REPORTED_ORDER_TONES = {
  pending: 'neutral',
  approved: 'success',
  rejected: 'warning',
  reversed: 'danger',
} as const satisfies Record<ReportedOrderStanding, 'neutral' | 'success' | 'warning' | 'danger'>;

/** The sub-page's path under a listing. */
export const REFERRALS_SECTION = 'analytics/referrals';

/** What the line under a list says: all of them, or the newest few of more. */
export function shownOf(count: number, total: number): 'all' | 'newest' {
  return count < total ? 'newest' : 'all';
}
