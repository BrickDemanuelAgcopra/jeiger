# ADR-036 — Consumer discovery surfaces: the masonry, search, listings, collections and reviews

**Status:** Accepted · **Date:** 2026-09-11 · **Prompt:** P29 · TASK-029
**Requirements:** `HOME-1`–`HOME-4`, `HOME-7`, `BIZ-2`, `BIZ-5`, `BIZ-6`, `BIZ-7`,
`SRCH-1`, `SRCH-3`, `SRCH-5`, `COL-1`, `REV-1` · PDD §7 · feature map §5, §6, §8, §9, §16, §18

## Context

P28 shipped the `apps/web` shell — the security boundary, the session, the BFF,
the `can()` client, i18n and the auth pages — and left `/` rendering "the product
feed arrives with the next release".

Every API these surfaces need was already finished: `feed` (P23), `search`
(P21), `business`/`products` (P19/P20), `content`'s collections, reviews and
media (P17/P22), `event` drafts (P23), `trust` reports (P25) and `social`
messaging (P24). **This prompt changed no endpoint**; the two API commits it
carries are defects it found, recorded below.

## Decisions

### 1. The search page's URL _is_ the API's query string

`GET /search` takes a flat query for a stated reason — "a search has to be a
**link**: shareable, bookmarkable, crawlable and cacheable" — and `/search` in
this app uses the same parameter names, so `lat`/`lon` and
`north`/`south`/`east`/`west` and repeated `attr=field:value` mean one thing end
to end. A second vocabulary between the two would be a mapping to get wrong in
both directions, and its failure mode is a filter that silently stops applying,
which reads as a ranking change rather than as a bug.

`searchParamsToQuery` validates the reassembled object with the shared
`SearchQuerySchema`, so the three cross-field rules are enforced by the same code
the API runs. A parameter it cannot use is **dropped, one field at a time, and
reported** — a hand-edited URL widens the search instead of producing a 400 that
an infinite scroller cannot recover from.

### 2. The map draws pins and no basemap

Nothing in the JEIGER documents names a tile provider. Feature map §4 puts
"Geocoder/map provider config" under Super Admin and P15 catalogued
`geo.geocoder_provider`, which ships **`none`** for a stated reason: a vendor
with a credential attached is a deployment decision, and selecting Nominatim by
default would be using somebody's donated infrastructure without asking. The
same argument applies to tiles and there is no key to read.

So `SRCH-1`'s map is real — Web Mercator, drag to pan, wheel to zoom, a scale
bar corrected for latitude, "Search this area" writing `bounds` into the URL —
and draws a graticule instead of imagery. No new dependency, no third-party
origin in the CSP's `img-src`, and no request telling a vendor where every
JEIGER visitor is looking. A raster layer slots in behind it when a provider is
catalogued. PRD §12.

Its pins are `<button>`s in a real `<ul>`, positioned by CSS. A map is a pointer
affordance and WCAG 2.1.1 has no exception for one; making the pins the result
list is what makes it keyboard-reachable, and what gives a screen reader the
results rather than a picture it cannot see. "Search this area" is never
automatic: a map that re-queries as it moves throws away the results somebody
was reading.

### 3. `BIZ-5`'s fourteen buttons are a contract, not fourteen conditions

`resolveBusinessActions` in `@jeiger/contracts` answers "which of these render",
because `apps/web` and `apps/mobile` (P34) ask it of the same listing and must
not answer differently. Each action states exactly one precondition — a listing
column, a taxonomy attribute key, a flag, or a `can()` outcome — and the
resolution is pure and total.

`TAX-3` seeds attribute _groups_ and **no attributes**, so Request Quote, Book,
Reserve, Join Waitlist and Order do not render today and begin rendering the
moment an administrator catalogues the attribute — with no deployment, which is
the same arrangement `SearchFilterPanelSchema` already relies on. A button that
opened a flow the platform cannot complete would be worse than its absence.

Outcomes are four rather than three: `allow`, `upgrade`, `hide` and **`signin`**.
The last is not a denial — the capability exists and the viewer has no account —
and hiding Save from a logged-out visitor would teach them the feature does not
exist.

### 4. A missing listing is `noindex`, and not a 404 status

Under `cacheComponents` the response is committed before the dynamic part runs,
so `notFound()` from the layout, the page or `generateMetadata` all arrive after
the `200`. `dynamic = 'force-dynamic'` is rejected by `cacheComponents` outright
and `connection()` changes nothing; all five were tried and measured.

What ships is the not-found page in the body with `noindex` in the head, twice.
That is what a crawler acts on, so the thing that matters — a directory not
keeping dead listings — holds. The status code is PRD §12.

### 5. `HOME-3`'s availability is one map, resolved once

`MasonryPageSchema.actions` carries a `can()` decision per action for the
caller, "resolved once per page rather than once per card", and `ProductCard`
gained an `available` prop that takes it. A `hide` removes a menu entry, an
`upgrade` marks it and still fires `onAction` so the caller can show the upgrade
path. The card decides nothing — that is the `<Gate>` split expressed as data,
which is what lets one menu hold nine entries with nine different answers.

### 6. The feed and the search list page through the BFF

`GET /feed/masonry` is `@Public()`, so the browser _could_ call it — and must
not: the page carries `actions`, resolved from the session token that never
reaches script, so a direct call would page anonymously and quietly hide Like
and Create Event from a signed-in visitor on every page but the first. `/search`
goes through the BFF for a smaller reason: one error shape and one origin.

### 7. Two honest placeholders rather than two dead links

`/events/new` renders the draft `POST /events/drafts` created — its theme, its
candidate venue, its currency — and says the form is P52's. `/messages/:id`
reads the conversation header and says the thread view is P30's. Both flows are
therefore provable today, which a 404 would not be.

"Create Event here" on a listing creates **no** draft: `POST /events/drafts`
builds one from a _product_ and that button starts from a venue, so it passes
`?venue=` for P52's form to read. Inventing a venue-only draft endpoint would be
inventing a requirement.

## Defects found in code this prompt consumes

1. **The event-bus publisher shared the consumers' Redis connection.**
   `EventBusRegistry` runs every consumer's `XREADGROUP … BLOCK 5000` on the
   `streams` connection — deliberately — and `EventBusPublisher` was injected
   with the same one. Redis serves a connection's commands in order, so every
   `XADD` waited behind the blocking reads. Measured with four consumer groups:
   **every** write that published an event took 14–20 seconds, PostgreSQL idle
   throughout, Redis answering `PING` in 0.1 ms. Afterwards: 0.25 s, with the
   `XADD` at 1–3 ms. Fixed by `duplicate()`, behind a narrow port.

2. **`GET /media/:id` was `@Public()` and answered 401 to the public.**
   `@CurrentUser()` throws when `request.user` is absent, which is the ordinary
   case on a public route. Its unit test passed `undefined` straight to the
   handler — a unit test never runs a param decorator — so it asserted "serves an
   approved item to a logged-out visitor" while the route did not.
   `reviews.controller.ts` documents the same trap; the fix is the same.

3. **`searchParamsToQuery` accepted a partial map viewport.** `Number(null)` is
   `0`, so a URL missing its western edge read as a rectangle reaching the prime
   meridian. Caught by a unit test written against the intent rather than the
   code.

4. **`packages/ui`'s `ProductCard` had no way to hide an action**, which would
   have meant a plan conditional in `apps/web`. The `available` map is the fix,
   and the card still decides nothing.

## Consequences

- **Two reads have no batch endpoint.** A page of search results resolves its
  card images one `GET /media/:id` at a time, and a collection resolves its
  entries one entity at a time. Both go through `"use cache"` scopes that are
  anonymous by construction, and both are concurrent — but a batch read would be
  better and is PRD §12.
- **There is no per-viewer "have I liked this" on the wire.** `ProductStats`
  carries counts. Like and Wishlist are therefore optimistic and local to the
  session, which is honest rather than wrong: a card starts "not liked" because
  nothing has been asked. PRD §12.
- **The `masonry_home_v2` flag ships off**, so a fresh installation's home page
  is the pre-masonry one. That is `FLAG-1` working, and the endpoint's own
  Swagger asks for exactly this — but it does mean the feed needs a deliberate
  flip before anybody sees it.
- **Lighthouse: performance 93–98 on the home feed**, mobile preset, recorded in
  `docs/perf/web-home-lighthouse.md` by a script that is also the gate.
  Accessibility is 89, and the gap is the palette contrast defect P28 measured.
