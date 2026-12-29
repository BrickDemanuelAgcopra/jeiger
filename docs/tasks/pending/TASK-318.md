- [ ] TASK-318 · ADS-4 · **Phase 1: ad credits and card retry.** Append-only `ad_credits` (grant, apply, void) applied by the invoice job before a card is charged; a retry schedule for a declined card from config (q516). After TASK-317.
- **Acceptance:**
  - An invoice smaller than the credit balance charges no card and writes its ledger rows.
  - A declined card is retried on the configured days and the advertiser returns from `past_due` when one succeeds.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** a credit buys back auction spend only (never email placements or network spend), the invoice's amount is stored net so the release before charges it correctly after a rollback, and the retry schedule ships empty.
- **State (2026-12-29):** code complete (370dde0b, a80092b3), full CI 52423499321 green — the first run, 52421961163, caught a retry counted from the wall clock and was fixed; live in v0.7.134 (deploy 52426626458, smoke 29/29; migration `1789018900000` applied). On production the two credit routes answer 401 without a session. **Left:** grant a credit to a test advertiser on admin.jeiger.com and see it on the business's ad billing page; the retry schedule is the owner's to set.

Part: Part K
