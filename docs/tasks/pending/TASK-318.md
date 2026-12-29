- [ ] TASK-318 · ADS-4 · **Phase 1: ad credits and card retry.** Append-only `ad_credits` (grant, apply, void) applied by the invoice job before a card is charged; a retry schedule for a declined card from config (q516). After TASK-317.
- **Acceptance:**
  - An invoice smaller than the credit balance charges no card and writes its ledger rows.
  - A declined card is retried on the configured days and the advertiser returns from `past_due` when one succeeds.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** a credit buys back auction spend only (never email placements or network spend), the invoice's amount is stored net so the release before charges it correctly after a rollback, and the retry schedule ships empty.

Part: Part K
