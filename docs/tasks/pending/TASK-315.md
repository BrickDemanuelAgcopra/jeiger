- [ ] TASK-315 · ADS-4 · **Phase 1: the auction pricing rule.** Config `ads.auction_pricing` (`first` or `second`) read by `clearingPrice`; second charges the least that beats the runner-up, never under the `ad_cpc` floor nor over the bid. Ships `first`. Edited on Monetization ▸ Ad auction. After TASK-314.
- **Acceptance:**
  - Property test: the price is never above the bid nor below the floor, and under `second` never above what `first` charges.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K
