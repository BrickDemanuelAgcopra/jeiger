- [ ] TASK-326 · PAGE-2 · ADS-4 · **Phase 3: Enhanced profile, bought by one listing.** A feature key for removing competitor ads, bundled with the Branded rights; the ad server gives that listing's page no `business_page` ads. After TASK-325 and TASK-314.
- **Acceptance:**
  - With the add-on the page shows no competitor ad; when it lapses the ad returns.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the right is its own key, `page.no_competitor_ads`, and the bundle is the plan's cells; an unreadable answer serves nothing. Found on the way: the public page asked only the owner's account plans, so a listing's add-on (TASK-324) would not have shown on its own page — the page now names its listing. **Not built:** a dashboard line saying the page is clear, and a Playwright spec.
- **State (2026-12-29):** code complete (b27c234c, test fixes e2f7a70a + 7b4bdfbb), full CI 52451788133 green on 3e04672d; live in v0.7.138 (deploy 52455074461, smoke 29/29). No plan grants `page.no_competitor_ads` yet and the `business_page` placement is closed, so nothing changes on a page until both are set. **Left:** tick the right on an add-on plan, open the placement, and compare a listing's page with and without the add-on on jeiger.com.

Part: Part K
