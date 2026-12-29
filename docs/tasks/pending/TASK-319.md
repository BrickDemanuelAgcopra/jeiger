- [ ] TASK-319 · ADS-4 · **Phase 1: ad policy.** Structured rejection reasons and a restricted-category list in config; the advertiser sees the reason. After TASK-318.
- **Acceptance:**
  - A campaign whose subject is in a restricted category cannot be submitted.
  - A rejection carries a reason code and the advertiser reads its wording.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the reason is kept off the `AdCampaign` shape, which the installed phone app parses strictly; restricted categories are checked at submission of an auction campaign and ship empty. **Not built:** the same check when a promotion is bought, and an automated text check of the creative.

Part: Part K
