/**
 * `LEDGER` — "record this money movement", for every module that will ever move
 * money (PDD §13: "every money movement is a `transactions` row").
 *
 * Seven later prompts move money and none of them may write `transactions`:
 * gifts (P76), cost-share settlements and the RPS-loser charge (P77), mobile
 * billing (P78), ad spend (P79), tickets and dues (P86), boosts (P87), virtual
 * goods (P102). Each calls this, and each gets the fee resolution, the
 * attribution columns and the invariant checks for free — which is the point of
 * having one ledger rather than seven tables that each nearly are one.
 *
 * ## It does not fail open
 *
 * Unlike `FEE_ENGINE`, an unrecordable movement is an error the caller must
 * see. A fee that fails to resolve costs a commission; a *charge* that happened
 * and was not recorded is money the platform cannot account for, and the
 * finance console would show a smaller GMV than the processor does with nothing
 * to explain the gap. So `record` throws, and a caller that has already taken
 * money must treat that as an incident rather than a warning — which is why
 * `LedgerService.record` is called *before* the provider in every path where
 * that is possible, and why the paths where it is not (a webhook reporting a
 * charge that already happened) are idempotent on `providerRef`.
 *
 * ## `recordRefund` is separate, and not a convenience
 *
 * A refund is the one movement that has to change another row: the parent's
 * `refunded_amount` and `status`. Doing that through `record` would mean every
 * caller had to know the rule, and the boundary case — a full refund arriving
 * in two parts — is exactly the one that gets written wrong. One method, one
 * transaction, one statement of `refundedStatusFor`.
 */

import type { LedgerEntryInput, Transaction, TransactionStatus } from '@jeiger/contracts';

export const LEDGER = Symbol('LEDGER');

/** A refund or chargeback, which is a new row *and* an update to its parent. */
export interface LedgerReversalInput {
  readonly parentTransactionId: string;
  readonly type: 'refund' | 'chargeback';
  /** Minor units. Must not take the parent's live reversals past its amount. */
  readonly amount: number;
  readonly provider: LedgerEntryInput['provider'];
  readonly providerRef?: string | undefined;
  readonly status: TransactionStatus;
  readonly surface: LedgerEntryInput['surface'];
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

/** The reversal would take the parent past what was charged. */
export class LedgerReversalTooLargeError extends Error {
  constructor(
    readonly parentTransactionId: string,
    readonly requested: number,
    readonly available: number,
  ) {
    super(
      `Refunding ${requested} of transaction ${parentTransactionId} would exceed the ${available} still available.`,
    );
    this.name = 'LedgerReversalTooLargeError';
  }
}

/** The parent is not a row this ledger holds. */
export class LedgerParentMissingError extends Error {
  constructor(readonly parentTransactionId: string) {
    super(`There is no transaction ${parentTransactionId} to reverse.`);
    this.name = 'LedgerParentMissingError';
  }
}

export interface LedgerPort {
  /**
   * Record one movement.
   *
   * Idempotent on `(provider, providerRef)` when a reference is supplied: a
   * webhook redelivered twice returns the existing row rather than writing a
   * second. Without a reference — an `adjustment` made from the console — every
   * call writes a row, which is correct, because two adjustments of the same
   * amount on the same day are two decisions.
   */
  record(entry: LedgerEntryInput): Promise<Transaction>;

  /**
   * Record a refund or chargeback and move the parent's totals with it, in one
   * transaction.
   *
   * @throws LedgerReversalTooLargeError, LedgerParentMissingError
   */
  recordReversal(input: LedgerReversalInput): Promise<Transaction>;

  /**
   * A card dispute closed: release (won) or settle (lost) its chargeback and
   * recompute the charge (P77, PRD §12 q472).
   */
  closeDispute(reversalId: string, won: boolean): Promise<Transaction | null>;

  /** Advance a movement's status along `TRANSACTION_TRANSITIONS`. */
  advance(id: string, to: TransactionStatus, providerRef?: string): Promise<Transaction | null>;

  findByProviderRef(
    provider: LedgerEntryInput['provider'],
    ref: string,
  ): Promise<Transaction | null>;

  /**
   * One movement by its own id — how a module outside `commerce` finds out what
   * happened to a charge it recorded (P86b).
   *
   * Added for tickets, which live in `modules/rsvp` and hear about a settled
   * payment through `ticket.payment.updated`. That envelope is best-effort, so
   * the *guarantee* is a delayed job that reads this: a lost announcement costs
   * a minute, not a ticket. A read rather than a second announcement, because
   * the ledger row is what `commerce` already treats as the truth and asking it
   * needs no new agreement between the two modules.
   */
  findById(id: string): Promise<Transaction | null>;
}
