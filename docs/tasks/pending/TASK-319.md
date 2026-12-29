- [ ] TASK-319 · ADS-4 · **Phase 1: ad policy.** Structured rejection reasons and a restricted-category list in config; the advertiser sees the reason. After TASK-318.
- **Acceptance:**
  - A campaign whose subject is in a restricted category cannot be submitted.
  - A rejection carries a reason code and the advertiser reads its wording.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the reason is kept off the `AdCampaign` shape, which the installed phone app parses strictly; restricted categories are checked at submission of an auction campaign and ship empty. **Not built:** the same check when a promotion is bought, and an automated text check of the creative.
- **State (2026-12-29):** code complete (1fe3005a), full CI 52429738515 green; live in v0.7.136 (deploy 52437362652, smoke 29/29; migration `1789019000000` applied). On production the advertiser's review read answers 401 without a session. **Left:** reject a test campaign with a rule on admin.jeiger.com and read the rule on the advertiser's campaign page; the restricted list is the owner's to fill.

Part: Part K
