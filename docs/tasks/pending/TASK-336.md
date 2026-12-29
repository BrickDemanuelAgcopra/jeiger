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

**State (2026-12-29, later):** the page is on the phone (commit 8184909e), at `/brands/<organization id>`,
with a link from each of the brand's listings. Locations are in name order until "Find the nearest" is
pressed; only that press asks for the phone's position, which is rounded to about a hundred metres and
sent to the public read alone. The location permission sentence in the app's configuration now names
this use, so **the next app build shows people a changed permission sentence**. Still not built: a link
from the organization console. Not yet checked: on a phone.

- Evidence for the phone screens: commits 8184909e and 77d4db10; full CI run 52562375399 green on 77d4db10 (50 jobs; the phone's Jest suite is "Unit tests (native)"). Run 52550969324 on 8184909e was red on one test only, the solid-fill list, which 77d4db10 corrected.
- Built (2026-12-29): the link from the organization console. The overview at `/o/<id>` has a "Public brand page" panel that opens `/brands/<id>` on the consumer site in a new tab, for an active organization only (anything else is the page's own 404, so the panel says the page is public only while active). The dashboard had no way to name the consumer site, so the chart now gives `web-business` `CONSUMER_SITE_URL` (`https://` + `hosts.consumer`, the mirror of TASK-252's `BUSINESS_SITE_URL`); unset, the link is left out. Not yet checked: signed in on the deployed dashboard.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
