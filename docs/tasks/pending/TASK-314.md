- [ ] TASK-314 · ADS-4 · **Phase 1: ads on competitor business pages.** A `business_page` placement (CHECK migration), served for the same or a related category, never the page's own business, with a relevance floor and slots from `ads.inventory`; drawn with the Sponsored label on the web listing page and the phone listing screen; absent where the listing holds Enhanced profile. Flag off. PRD §12 q1515.
- **Acceptance:**
  - A campaign in a related category appears on another listing's page; the listing's own campaign never does.
  - Super Admin opens and closes the placement and sets its slots per region.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** no flag of its own (the placement's `ads.inventory` entry is the switch, closed by default); no relevance floor (no document states a number; relevance orders the auction).

Part: Part K
