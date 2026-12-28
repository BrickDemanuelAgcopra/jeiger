- [ ] TASK-338 · PAY-4 · **Phase 6: merchant vouchers — deals and gift certificates.** Tables beside `gifts`, reusing its code, reveal, redemption, expiry, payout and dispute handling; merchant offer with paid amount, face value, promotional end date, quantity cap and fine print; review before sale; fee fixed at purchase; buy for oneself; partial redemption, paid value first; web and phone; merchant and Super Admin screens. PRD §12 q1517.
- **Acceptance:**
  - A partly redeemed voucher keeps its balance; the paid part never expires and the promotional part does.
  - The merchant is paid the redeemed amount less the platform fee, and a refund returns only what is unredeemed.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
