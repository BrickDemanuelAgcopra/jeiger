/**
 * `TOURNAMENT_ENTRY_BILLING` — how `modules/tournament` takes a player's share
 * of a paid entry on the paid-ticket rails without holding a Stripe customer or
 * reading a commerce table (TASK-244c · `TRN-5`; PDD §8.14 "Money", PRD §12
 * q1357).
 *
 * `DONATION_BILLING`'s shape (TASK-103b): an on-session seller. The player
 * enters a card in Stripe Elements; the charge is the ledger's
 * `tournament_entry` row on the `tournament_entry_fee` stream, the organizer
 * as payee and the fee the platform's share, and the organizer is paid the rest
 * by a Connect transfer after the tournament ends. The outcome comes back as
 * `tournament.entry.payment.updated`; the tournament module re-reads the row
 * through `LEDGER`.
 *
 * TASK-244h (PRD §12 q1363): the port gains `DUES_BILLING`'s off-session half
 * for the **organizer's bill** of the platform fees on offline entries —
 * `hasSavedMethod` (asked before a priced division with the offline rail is
 * published) and `chargeFeeBill` (ledger type `tournament_fee_bill` on the same
 * stream, no payee: all of it is the platform's). Its outcome is read back
 * through `LEDGER` by the tournament sweep, so no announcer is needed.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const TOURNAMENT_ENTRY_BILLING = Symbol.for('jeiger:commerce:tournament-entry-billing');

/**
 * The ledger-metadata key a share's id is stored under on its charge, so the
 * tournament module finds the share from the transaction alone.
 */
export const TOURNAMENT_ENTRY_PAYMENT_LEDGER_KEY = 'tournament_entry_payment_id';

export interface TournamentEntryCheckoutRequest {
  readonly payerUserId: string;
  /** The organizer, named as payee on the row (the seller on the receipt, q1357). */
  readonly payeeUserId: string | null;
  /** What the player is charged: their share, plus the fee when it is passed on. */
  readonly amount: number;
  /** The platform's `tournament_entry_fee` on this share. */
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The `tournament_entry_payments` id, carried on the row and the intent. */
  readonly reference: string;
  readonly tournamentId: string;
  readonly idempotencyKey: string;
}

/** TASK-244h: the ledger-metadata key a fee bill's id is stored under on its charge. */
export const TOURNAMENT_FEE_BILL_LEDGER_KEY = 'tournament_fee_bill_id';

/** TASK-244h: one off-session attempt at an organizer's fee bill. */
export interface TournamentFeeBillChargeRequest {
  /** The organizer, charged on their default saved card. */
  readonly payerUserId: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The `tournament_fee_bills` id, carried on the row and the intent. */
  readonly reference: string;
  readonly tournamentId: string;
  /** `tournament-fee-bill:<id>:<attempt>`, unique per attempt. */
  readonly idempotencyKey: string;
}

export interface TournamentFeeBillChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** Stripe's decline code, or why nothing was attempted. */
  readonly code?: string | undefined;
}

export interface TournamentEntryCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

export class TournamentEntryBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'not_refundable',
    message: string,
  ) {
    super(message);
    this.name = 'TournamentEntryBillingRejectedError';
  }
}

export interface TournamentEntryBillingPort {
  /** TASK-244h: can an off-session charge be made at all (a default saved card)? */
  hasSavedMethod(userId: string): Promise<boolean>;
  /**
   * TASK-244h: an organizer's offline-fee bill, off-session on their default
   * card. Never throws for a decline: a decline is an outcome (`failed`).
   */
  chargeFeeBill(request: TournamentFeeBillChargeRequest): Promise<TournamentFeeBillChargeOutcome>;
  /** @throws TournamentEntryBillingRejectedError */
  checkout(request: TournamentEntryCheckoutRequest): Promise<TournamentEntryCheckoutResult>;
  /**
   * Refund `amount` of a succeeded charge, Stripe first. Idempotent per charge
   * and amount (`tournament-entry-refund:<tx>:<amount>`).
   *
   * @throws TournamentEntryBillingRejectedError
   */
  refund(
    transactionId: string,
    amount: number,
    actorId: string | null,
  ): Promise<{ readonly refundTransactionId: string; readonly amount: number }>;
  /**
   * Ask Stripe what became of a charge still pending here, and record a
   * success, so a lost webhook costs a sweep rather than a place. An
   * unreachable Stripe leaves the row for the webhook.
   */
  reconcile(transactionId: string): Promise<void>;
}
