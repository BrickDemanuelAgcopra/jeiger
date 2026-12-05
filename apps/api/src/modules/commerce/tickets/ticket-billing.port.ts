/**
 * `TICKET_BILLING` — how `modules/rsvp` gives a ticket buyer their money back
 * (PRD §12 q1033; `RSVP-4`; ADR-104, ADR-154).
 *
 * A ticket is *charged* by `modules/rsvp` itself — a `LEDGER` row and a
 * `STRIPE_GATEWAY` intent (ADR-104 §6) — but a refund cannot be done the same
 * way: P86b recorded a `pending` reversal through `LEDGER.recordReversal` and
 * nothing ever asked Stripe, so an order said `refunded` while the buyer's
 * money stayed where it was. `RefundService` is the code that asks Stripe
 * first and records what it answered, and it is commerce-internal; this port is
 * the seam, `DUES_BILLING.refund`'s shape and nothing more.
 *
 * - **Stripe first, then the reversal**, so a refusal never leaves a `refund`
 *   row for money that did not move.
 * - **No refund window**: an organizer's or an administrator's refund is not the
 *   buyer's self-service one (`billing.refund_window_days`).
 * - **Idempotent per transaction and amount** — the Stripe key is
 *   `ticket-refund:<tx>:<amount>`.
 */

export const TICKET_BILLING = Symbol.for('jeiger:commerce:ticket-billing');

/** A refusal the rsvp module answers as a 4xx/503. */
export class TicketBillingRejectedError extends Error {
  constructor(
    readonly reason: 'not_configured' | 'not_refundable',
    message: string,
  ) {
    super(message);
    this.name = 'TicketBillingRejectedError';
  }
}

export interface TicketRefundRequest {
  /** The order's `ticket` transaction. */
  readonly transactionId: string;
  /** Minor units. */
  readonly amount: number;
  readonly actorId: string;
  /** TASK-264: `event` is a refund the platform made (a guest left, the event was cancelled). */
  readonly surface: 'admin' | 'dashboard' | 'event';
  /** The `event_ticket_orders` id, carried on the `refund` row. */
  readonly orderId: string;
}

export interface TicketRefundOutcome {
  readonly refundTransactionId: string;
  readonly amount: number;
}

export interface TicketBillingPort {
  /** @throws TicketBillingRejectedError */
  refund(request: TicketRefundRequest): Promise<TicketRefundOutcome>;
}
