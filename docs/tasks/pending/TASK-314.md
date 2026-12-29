- [ ] TASK-314 · ADS-4 · **Phase 1: ads on competitor business pages.** A `business_page` placement (CHECK migration), served for the same or a related category, never the page's own business, with a relevance floor and slots from `ads.inventory`; drawn with the Sponsored label on the web listing page and the phone listing screen; absent where the listing holds Enhanced profile. Flag off. PRD §12 q1515.
- **Acceptance:**
  - A campaign in a related category appears on another listing's page; the listing's own campaign never does.
  - Super Admin opens and closes the placement and sets its slots per region.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** no flag of its own (the placement's `ads.inventory` entry is the switch, closed by default); no relevance floor (no document states a number; relevance orders the auction).
- **State (2026-12-28):** code complete (95ae56bc), full CI 52412522467 green; live in v0.7.132 (deploy 52415898076, smoke 29/29). On production `GET /ads/serve?placement=business_page` answers 200 with no units (an unknown placement answers 400) and a listing page renders with no slot, the placement being closed. **Left:** open the placement for one listing's region in Advertising ▸ Placements, run a campaign for a related listing, and look at both pages in a browser; then the phone, which needs an app build.

Part: Part K
