/**
 * `PAYEE_RECOVERIES` — what a seller outside this folder may say to, and ask
 * of, the recovery of money from a payee who was already paid (TASK-340 ·
 * `MON-6`; PRD §12 q467, q484, q1523).
 *
 * Three things and no more:
 *
 * - **`deductFor`** — before a transfer: how much of it to hold back for what
 *   this payee still owes. Decided once per payout and answered again
 *   unchanged, so a retried transfer sends the same amount.
 * - **`recordPaid`** — after a transfer: which charges the payout paid, and how
 *   much of it was for each. This is the only way the recovery learns it; no
 *   seller's tables are read from here. Lines that do not add up to exactly
 *   what the payout sent are refused whole, so a seller that cannot say how a
 *   pooled transfer divides says nothing and is not recovered from.
 * - **`chargeReturned`** — after a refund that gave the payer back the whole
 *   of what the payee had been owed for a charge.
 *
 * None of them throws. A payout goes out whole, and a refund stands, whatever
 * happens to the bookkeeping here. Inject it `@Optional()` and last.
 */

/** One charge a payout paid, and how much of the payout was for it. */
export interface PaidChargeLine {
  /** The charge's ledger row. */
  readonly chargeTransactionId: string;
  /** Minor units of the payout's transfer that were this charge's; more than zero. */
  readonly paidMinor: number;
}

export interface PayeeRecoveriesPort {
  /**
   * What to hold back from a payout of `netMinor` to this payee. `payoutKey` is
   * the payout's identity across its attempts — its ledger row's id where a
   * retry reuses the row.
   */
  deductFor(
    payeeId: string,
    currency: string,
    netMinor: number,
    payoutKey: string,
  ): Promise<number>;

  /** Whether the lines were kept. */
  recordPaid(payoutTransactionId: string, lines: readonly PaidChargeLine[]): Promise<boolean>;

  /** How many recoveries it opened. */
  chargeReturned(chargeTransactionId: string): Promise<number>;
}

export const PAYEE_RECOVERIES = Symbol.for('jeiger:commerce:payee-recoveries');
