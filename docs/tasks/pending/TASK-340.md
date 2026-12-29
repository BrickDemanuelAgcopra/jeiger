- [ ] TASK-340 · MON-6 · PAY-3 · **Phase 6: money after payout, and the finance screens.** A refund or lost dispute after payout reverses the transfer or offsets the next one (q467, q484); screens for the finance routes that have none; one earnings statement for a business. After TASK-339.
- **Acceptance:**
  - A dispute lost after payout leaves the platform whole once the payee's next payout is made.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** the first part is built and pushed; not closed.

- Built: when a dispute is lost on a gift or a voucher whose business was already paid, the transfer is
  reversed; if the provider refuses, what is owed is held back from that business's later gift and voucher
  payouts until nothing is owed. Each payout is decided once, so a retry sends the same amount. An
  administrator sees what is owed on Money ▸ Payouts.
- Not built: the same for cost-share settlements (q484), tickets, dues, donations, venue bookings and
  tournament entries, which pay several charges with one transfer and need each module to say which
  payout paid which charge; refunds after payout.
- Also built: read-only screens for the eight finance routes that had none (failures, tax,
  reconciliation, webhooks, fraud alerts, bank payouts, payout accounts, invoices), as "Finance checks"
  on Money ▸ Payouts. Each shows the route's answer as a plain table; none is styled for its own shape.
- Also built: the business's earnings statement — `GET /businesses/:id/earnings` and a panel on the
  dashboard's Money page listing every payout of the last 90 days with JEIGER's share, what was sent, what
  was held back, and what is still owed.
- Production runs Stripe sandbox keys (q1300), so no reversal has been made against a real account.
- Built (2026-12-29): the same recovery for the other sellers, and for a refund after payout. Not yet on
  CI and not released.
  - How: each seller says, once its transfer has gone, which charges the payout paid and how much of it
    was for each (`PAYEE_RECOVERIES.recordPaid`, table `payout_charge_lines`, migration `1789020410000`).
    The lines are kept only when they add up to exactly what the payout sent. A payout with no lines is
    not recovered from.
  - Covered, lost dispute: dues, tournament entries and court (venue booking) payments, which are one
    transfer per charge; ticket payouts (each order's face value after discounts and refunds); donation
    payouts (each paid gift); cost-share settlement payouts from which no venue commission came out
    (each share less its refunds and its own commission). This answers q484 for those settlements.
  - Covered, held back from later payouts: all six of those payouts now hold back what their payee owes,
    as gift and voucher payouts do. When nothing is owed they send what they sent before.
  - Covered, refund after payout: when a settled refund has returned the whole charge (any seller, gifts
    and vouchers included), and every ticket order refund. The recovery's reason is `refund`.
  - Not covered, and why (PRD §12 q1523): a settlement payout a venue commission came out of, because the
    commission is priced on the pooled sum and no document says how it divides between shares; a
    cancellation's retained deposit, for the same reason; a part refund after payout, because no document
    says how a part refund divides between the payee and JEIGER; a refund Stripe reports as pending,
    because nothing advances it later; payouts made before this release, because they have no lines.
  - The admin's "Owed back by payees" list is generic and shows the new payees with no change but its
    description.
  - Recovering a lost donation from its organizer changes q1038's recorded default ("JEIGER's loss"), and
    recovering dues after payout answers part of q1025. Both rows say so now; the owner should confirm.
- Not yet checked: a signed-in browser walk on the deployed site.

**Released (2026-12-30):** v0.7.143 (commit 54c623b3; full CI run 52473913694 green; deploy run 52477375235, smoke 29 of 29). On production `GET /admin/finance/recoveries` and `GET /businesses/<id>/earnings` answer 401 signed out. The finance check screens follow in v0.7.144 (commit 5fae7faf; full CI run 52475340170 green).

- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
- Decided (owner, 2026-12-29): a lost donation dispute is taken back from the organizer; the recovery stays (PRD §12 q1038).
