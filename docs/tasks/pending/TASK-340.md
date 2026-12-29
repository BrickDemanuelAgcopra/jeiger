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
- Not yet checked: a signed-in browser walk on the deployed site.

**Released (2026-12-30):** v0.7.143 (commit 54c623b3; full CI run 52473913694 green; deploy run 52477375235, smoke 29 of 29). On production `GET /admin/finance/recoveries` and `GET /businesses/<id>/earnings` answer 401 signed out. The finance check screens follow in v0.7.144 (commit 5fae7faf; full CI run 52475340170 green).
