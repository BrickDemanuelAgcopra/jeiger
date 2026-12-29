- [ ] TASK-317 · ADS-1 · **Phase 1: click-through rate and average cost per click** in the campaign report, from the daily stats already kept. After TASK-316.
- **Acceptance:**
  - Both columns agree with clicks ÷ impressions and spend ÷ charged clicks for a seeded campaign.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **State (2026-12-29):** code complete (dbd9cc6b), full CI 52415961969 green; live in v0.7.133 (deploy 52420414671, smoke 29/29). **Left:** read the two figures on a campaign's report signed in; they are dashes until a campaign has impressions and clicks.

Part: Part K
