# ADR-154 — Ticket refunds reach Stripe, and a listing's payout onboarding sends its country

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-103e (two defects found by TASK-103a and TASK-103d, scheduled together)
- **Refs:** PRD `RSVP-4`, `PAY-1`, `PLAN-3` · PDD §4 (`rsvp`, `commerce`), §13 · feature map §14 row 4
  (paid tickets), §28 (receive payouts) · ADR-104 (paid tickets), ADR-150 §3 (`DUES_BILLING`),
  ADR-151 §3 (`DONATION_BILLING`), ADR-153 §4 (the payout account nobody could open) · PRD §12
  q1033, q1051, q680

## Context

Two money defects were recorded and not fixed by the tasks that found them, because each was in
another task's code:

- **q1033 (TASK-103a).** `TicketOrderService.refund` (P86b) wrote a `pending` reversal through
  `LEDGER.recordReversal`, moved the order to `refunded` and released its places. Nothing — no sweep,
  no webhook — ever sent that reversal to Stripe. An organizer's refund therefore told the buyer they
  had been refunded while their money stayed where it was. `RefundService`, which asks Stripe first
  and records what Stripe answered, is commerce-internal, and `modules/rsvp` may not import it.
- **q1051 (TASK-103d).** The listing Billing screen's payout step (P68's `startPayoutOnboardingAction`)
  posted `POST /businesses/:id/payouts/onboarding` with no body. `StartConnectOnboardingDto` requires
  `country`, so the press could only ever answer 400. No listing could open a payout account from
  the console.

## Decision

### 1. A seventh commerce port, `TICKET_BILLING`, with the refund half only

Tickets keep their own charge path (a `LEDGER` row and a `STRIPE_GATEWAY` intent, ADR-104 §6), so the
port has **one method**: `refund({ transactionId, amount, actorId, surface, orderId })`. It is
`DUES_BILLING.refund`'s arrangement:

- `RefundService.refund` runs **with no self-service window** (`enforceWindow: false`), because an
  organizer's or an administrator's refund is not the buyer's own.
- The Stripe idempotency key is `ticket-refund:<tx>:<amount>`.
- The `refund` row carries `ticket_order_id`. `RefundService` gained an optional `metadata` that it
  merges under its `reason`.
- Refusals narrow to `not_configured` → 503 `payments_unavailable`, and everything else →
  `order_not_refundable`. Two presses at once reach the same Stripe refund through the key, and the
  ledger refuses to record it twice (`LedgerReversalTooLargeError`). The port maps that to
  `not_refundable` too, so it answers 409 rather than 500.

### 2. Stripe first, then the transition

`TicketOrderService.refund` asks the port **before** the transition, under the same checks as before
(scoped 404 first, editor role, `canTransitionTicketOrder`, `ticket.service_fee_refundable`). A refusal
leaves the order `paid`, with nothing written and nothing announced. The transition records
`refundedMinor` and `refundTransactionId` from what the port answered.

If the order has left a refundable state by the time the row lock is taken (a dispute, or a second
refund), the money has already moved. A refusal would then be untrue, so the service logs a warning
and answers the order as it now stands. The `refund` row is in the ledger for Finance to see.

### 3. The listing's payout step asks the country once

The Billing panel draws a **country box** (two letters) while no account exists. On a resume it sends
the **account's own country** as a hidden field, because Stripe fixes the country at creation. The
action upper-cases the value and refuses anything but `^[A-Z]{2}$` before calling the API, then posts
`{ country }`.

The API's refusal here is a deliberate 503 (no Stripe, or no `billing.connect_countries`) whose
sentence the exception filter strips (q680). The action therefore words the 503 by its status, as the
dues page's payout step does: "Payouts can't be set up on this deployment right now."

## Consequences

- An organizer's or administrator's ticket refund now moves money. The buyer's refund row is
  `succeeded` (or `pending` while Stripe settles it) with Stripe's refund id. A deployment without
  Stripe refuses with 503 and the order stays `paid`. Before this change it said `refunded`.
- **Rows written before this change:** any order P86b's code refunded carries a `pending` `refund`
  row with no provider reference, and that row counts against the parent's refundable amount. No
  production database exists yet (TASK-096b), so this ADR ships no backfill. A database that ran
  P86b's refunds needs those rows found
  (`type = 'refund' AND provider_ref IS NULL AND metadata ? 'ticket_order_id'`) and refunded by hand.
- A listing can open, and resume, its payout account from the Billing screen.
- Commerce exports seven ports.

## References

- `apps/api/src/modules/commerce/tickets/ticket-billing.{port,service}.ts`,
  `apps/api/src/modules/rsvp/tickets/ticket-order.service.ts` `refund`,
  `apps/api/src/modules/commerce/refunds/refund.service.ts` (`metadata`).
- `apps/business/src/actions/billing.actions.ts` `startPayoutOnboardingAction`,
  `apps/business/src/components/billing/plan-controls.tsx` `PayoutPanel`.
- Tests: `apps/api/test/modules/commerce/ticket-billing.test.ts`,
  `apps/api/test/modules/rsvp/{tickets,ticket-order-edges}.test.ts`,
  `apps/api/test/integration/ticket-refunds.integration.test.ts`,
  `apps/business/test/unit/billing-payouts.test.ts`, `apps/business/e2e/billing-payouts.spec.ts`.
