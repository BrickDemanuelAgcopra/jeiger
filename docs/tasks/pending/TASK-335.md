- [ ] TASK-335 · ADS-5 · **Phase 5: a budget per location** on an organization's campaign.
- **Acceptance:**
  - A location that has spent its budget stops serving while the others continue.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: the table, the read and write routes, the serving check, the count on an impression and on a
  click, and the "Budget per location" panel on a brand campaign's page in the organization console.
- A change takes effect within the serving cache's lifetime (`ads.cache_seconds`).
- Only a brand campaign has it. A campaign that promotes one location or one product is limited by its
  contract line, as before.
- Not built: a Super Admin view of a campaign's location budgets.
- Not yet checked: a signed-in browser walk on the deployed site.

**Released (2026-12-29):** v0.7.141 (commit 251ca473; full CI run 52465514907 green; deploy run 52470812704, smoke 29 of 29). On production `GET /organizations/<id>/ads/campaigns/<id>/location-budgets` answers 401 signed out.

- Built (2026-12-29): the Super Admin view. `GET /admin/ads/campaigns/:campaignId/location-budgets`
  (`permission.ad.read`) answers a campaign's budgets, and Advertising ▸ Campaigns ▸ a campaign shows them
  in a "Budget per location" panel, for a brand campaign only. Decided: a read of its own (the campaign's
  wire shape gains no field), read-only (the budgets stay the organization's to state), and locations are
  shown by listing id, as the rest of that page shows ids. Not built: an operator's write, and location
  names on that panel. Not yet run: its tests (CI only), and no browser walk.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
