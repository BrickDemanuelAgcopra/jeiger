/**
 * The arithmetic of a paid entry's shares, in one pure place (TASK-244c,
 * `TRN-5`; PDD §8.14 "Money", PRD §12 q1359).
 *
 * A **share** is one member's part of an entry: `shareMinor` is the division's
 * `entry_fee_minor` (per player), `feeMinor` the platform's
 * `tournament_entry_fee` resolved from `fee_schedule` when the share opened and
 * frozen on it. Who carries the fee is the tournament's `fee_payer`:
 *
 * - `participant` — the fee is passed on: the player is charged share + fee;
 * - `organizer` — the fee is absorbed: the player is charged the share and the
 *   fee comes out of the organizer's payout.
 *
 * Either way the organizer is paid `charged − refunded − fee kept`, so the
 * two choices differ only in who is charged what.
 */

import {
  venueQuoteRefundPercent,
  type TournamentFeePayer,
  type VenueQuoteCancellationStep,
} from '@jeiger/contracts';

export interface ShareTerms {
  readonly shareMinor: number;
  readonly feeMinor: number;
  readonly feePayer: TournamentFeePayer;
}

/** What the player is charged for a share. */
export function shareAmount(terms: ShareTerms): number {
  return terms.shareMinor + (terms.feePayer === 'participant' ? terms.feeMinor : 0);
}

/**
 * The fee on a share, capped at the share itself so an absorbed fee can never
 * make the organizer's take negative before any refund.
 */
export function cappedFee(feeMinor: number, shareMinor: number): number {
  return Math.max(0, Math.min(feeMinor, shareMinor));
}

/**
 * What a refund of `percent` returns to the player, and how much of the
 * platform's fee it gives up.
 *
 * The share is refunded `floor(share × percent ÷ 100)`. The fee is given up in
 * the same proportion only when `tournament.platform_fee_refundable` says so;
 * a player who paid it gets that part back, and for an absorbed fee it is the
 * organizer who keeps it (their payout is not reduced by it).
 */
export function shareRefund(
  terms: ShareTerms,
  percent: number,
  feeRefundable: boolean,
): { readonly refundMinor: number; readonly feeRefundedMinor: number } {
  const bounded = Math.max(0, Math.min(100, percent));
  const sharePart = Math.floor((terms.shareMinor * bounded) / 100);
  const feePart = feeRefundable ? Math.floor((terms.feeMinor * bounded) / 100) : 0;
  const refund = sharePart + (terms.feePayer === 'participant' ? feePart : 0);
  return { refundMinor: Math.min(refund, shareAmount(terms)), feeRefundedMinor: feePart };
}

/**
 * Money that arrived for a place the player never held (a lapsed hold, an
 * entry already gone, a cancelled tournament before it was paid): everything
 * back, fee included — nothing was sold.
 */
export function fullRefund(terms: ShareTerms): {
  readonly refundMinor: number;
  readonly feeRefundedMinor: number;
} {
  return shareRefund(terms, 100, true);
}

/** What the organizer is transferred for one share once the tournament is over. */
export function sharePayout(
  terms: ShareTerms & { readonly refundMinor: number; readonly feeRefundedMinor: number },
): number {
  const kept = terms.feeMinor - terms.feeRefundedMinor;
  return Math.max(0, shareAmount(terms) - terms.refundMinor - kept);
}

/** The percentage `tournament.refund_schedule` returns for a withdrawal at `now`. */
export function withdrawalRefundPercent(
  schedule: readonly VenueQuoteCancellationStep[],
  startsAt: Date,
  now: Date,
): number {
  return venueQuoteRefundPercent(schedule, startsAt, now);
}
