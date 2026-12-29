- [ ] TASK-338 · PAY-4 · **Phase 6: merchant vouchers — deals and gift certificates.** Tables beside `gifts`, reusing its code, reveal, redemption, expiry, payout and dispute handling; merchant offer with paid amount, face value, promotional end date, quantity cap and fine print; review before sale; fee fixed at purchase; buy for oneself; partial redemption, paid value first; web and phone; merchant and Super Admin screens. PRD §12 q1517.
- **Acceptance:**
  - A partly redeemed voucher keeps its balance; the paid part never expires and the promotional part does.
  - The merchant is paid the redeemed amount less the platform fee, and a refund returns only what is unredeemed.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** the first part is built and pushed. Nothing can be bought yet.

- Built: the rules and arithmetic (with property tests), the fee stream and ledger type, the three tables,
  a business's offers on the dashboard's Gifts page (write, submit, pause, resume, end), and the review
  queue on the admin's Money ▸ Gifts page (approve, reject with a reason, audited).
- Not built: purchase and payment, the voucher's code, redemption at the counter, the merchant's payout,
  refunds and disputes, the buyer's screens on web and phone, the expiry of promotional value as a sweep
  (the balance already ignores it after its date).
- Closed until the owner sets `voucher.rules` and a `voucher_fee` fee row.
- A new offer's currency is typed by the merchant; a listing has no currency of its own.
- Not yet checked: a signed-in browser walk on the deployed site.
