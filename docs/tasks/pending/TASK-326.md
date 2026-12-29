- [ ] TASK-326 · PAGE-2 · ADS-4 · **Phase 3: Enhanced profile, bought by one listing.** A feature key for removing competitor ads, bundled with the Branded rights; the ad server gives that listing's page no `business_page` ads. After TASK-325 and TASK-314.
- **Acceptance:**
  - With the add-on the page shows no competitor ad; when it lapses the ad returns.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the right is its own key, `page.no_competitor_ads`, and the bundle is the plan's cells; an unreadable answer serves nothing. Found on the way: the public page asked only the owner's account plans, so a listing's add-on (TASK-324) would not have shown on its own page — the page now names its listing. **Not built:** a dashboard line saying the page is clear, and a Playwright spec.

Part: Part K
