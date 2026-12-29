- [ ] TASK-316 · ADS-1 · ADS-4 · **Phase 1: targeting an advertiser can actually choose.** Category, interest and place pickers in the campaign form in place of the hidden inputs; the home feed passes the viewer's place to the ad server; a category target matches its descendants. After TASK-315.
- **Acceptance:**
  - A campaign targeted at a parent category serves on a child category's search and page.
  - A "near this listing" campaign can serve on the home feed.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **State (2026-12-29):** code complete (8f08490d), full CI 52415961969 green; live in v0.7.133 (deploy 52420414671, smoke 29/29). On production `GET /businesses/<id>/ads/targeting-options` answers 401 without a session (an unknown route answers 404). **Left:** open the campaign form signed in on business.jeiger.com and see the category, place and interest boxes; serve a parent-category campaign on a child category's page once a placement is open.

Part: Part K
