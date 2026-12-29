- [ ] TASK-337 · ADS-5 · **Phase 5: results by location and by location group** on the organization's analytics page. After TASK-336.
- **Acceptance:**
  - The per-location figures sum to the organization's total.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: the API read, and "By location" and "By location group" tables on the organization's analytics
  page, one figure at a time.
- Only figures that are sums are taken apart. A level or an average of several shops is not the sum of
  theirs, so those stay on the dashboard above.
- A row "Not attributed to a location" appears only when the locations do not account for the whole
  total, so the table always adds up to it.
- Not built: the breakdown in the CSV export, and on the phone.
- Not yet checked: a signed-in browser walk on the deployed site.

**Released (2026-12-29):** v0.7.141 (commit 251ca473; full CI run 52465514907 green; deploy run 52470812704, smoke 29 of 29). On production `GET /organizations/<id>/analytics/locations` answers 401 signed out.
