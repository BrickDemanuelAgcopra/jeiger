- [ ] TASK-315 · ADS-4 · **Phase 1: the auction pricing rule.** Config `ads.auction_pricing` (`first` or `second`) read by `clearingPrice`; second charges the least that beats the runner-up, never under the `ad_cpc` floor nor over the bid. Ships `first`. Edited on Monetization ▸ Ad auction. After TASK-314.
- **Acceptance:**
  - Property test: the price is never above the bid nor below the floor, and under `second` never above what `first` charges.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **State (2026-12-28):** code complete (abfeca38), full CI 52412522467 green; live in v0.7.132 (deploy 52415898076, smoke 29/29), on `first`. **Left:** read the setting on Monetization ▸ Ad Auction & CPC in a browser; the owner switches it.

Part: Part K
