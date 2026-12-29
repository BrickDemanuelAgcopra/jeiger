- [ ] TASK-336 · ADS-5 · **Phase 5: a public brand page with a store locator** for an organization (answers q973). After TASK-335.
- **Acceptance:**
  - The page lists the organization's live locations nearest first and links each listing.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: the public API read, the page at `/brands/<organization id>` on the consumer site with a "Find
  the nearest" button, and a link to it from each of the brand's listings.
- An organization has no short name of its own, so the address carries its id.
- Not built: the page on the phone, and a link to it from the organization console.
- Not yet checked: a browser walk on the deployed site with a real organization of two or more locations.

**Released (2026-12-29):** v0.7.141 (commit 251ca473; full CI run 52465514907 green; deploy run 52470812704, smoke 29 of 29). On production `GET /organization-pages/<unknown id>` answers 404, half a point (`?lat=10`) 400, and `/brands/<unknown id>` on the site draws the not-found page.
