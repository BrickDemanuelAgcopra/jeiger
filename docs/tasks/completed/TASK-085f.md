- [x] TASK-085f · 2026-09-22 · MED-1, REV-2, REV-3 · **The P85 consumer and dashboard surfaces** — `apps/web`'s
      Private Detector cover, the survey answering page and Review of the Day; `apps/business`'s survey dashboard.

  **The cover is a cover, not a blur.** `media.sensitive` has been on the wire since P85a and `apps/web` threw it
  away at `ResolvedImage`, which is the one type every surface draws a photograph through. It now carries
  `sensitive` **required** — so a caller that drops it cannot compile — and `previewUrl`, the ladder's
  **narrowest** rung. `SensitiveCover` (`@jeiger/ui`) draws that rung under a heavy blur and does **not render
  the real picture at all**: a CSS filter over the full-size `<img>` would have downloaded it, decoded it and
  left it one devtools toggle from a viewer who never asked. An absent `sensitive` reads as **covered** — this
  reader does not parse, and a safety control fails towards covering.

  §17 row 4's other three affordances are drawn **only where each is true**. **Report** is row 3's existing
  route with the `media` reason catalogue (not the review one). **Block** appears where the owner is an account
  — a dating candidate's `profile` item — and nowhere else, because there is no account behind a restaurant's
  dining room. **Delete** appears where the surface knows the viewer may, which the wire does not say: their own
  library. A surface with nowhere to put any of it (a banner, a logo, a slideshow, a collection tile, a search
  thumbnail, a post) **drops** the item and renders its existing placeholder — `drawableUnasked` /
  `drawableUnaskedAll`, q633 — and the masonry feed never sees one, because `toMasonryImage` already finds no
  public rung on an unpublished item. The profile insights panel is the one stated exception and says why: every
  thumbnail there exists to name the photograph a piece of advice is about.

  **`/survey?t=` is read signed out and there is no signed-in twin**, because a party of four has one reservation
  and four opinions. `noindex` + `referrer: no-referrer`; a forged, malformed or absent token is the same
  sentence; an **expired link still reads** and says so (only the answer is 410); the form is built from the
  row's **frozen** template and from nothing this app carries. The answer's token travels in the **body** with an
  idempotency key minted at render, and the action **re-reads the template from the API** rather than trusting
  one the browser sent — reading never spends the link, so the round trip is free. `lib/survey-form.ts` owns the
  control names, the `FormData` reader and the API's own field paths together, proved against
  `validateSurveyAnswer` rather than against string literals; an empty control is **no answer, never a zero**.

  **Review of the Day** is a band on the home page, rendered on **both** sides of the `masonry_home_v2` branch —
  the flag ships off, so a band only above the grid would be invisible on a fresh deployment. It prints **no
  score in either case**: `null` means the seeded draw chose, and a number between zero and one means nothing to
  a reader. A rating with no words is not drawn at all.

  **The business dashboard is `reservations/surveys`, a tab with no verb on it** — §16 row 8's Business column is
  "View dashboard" and names none, so there is no template editor, no queue and no decision, and the e2e asserts
  that by sweeping `<main>` for `button` and `form`. Every unmeasured figure is "Not measured", never `0.0`; a
  commentless answer is counted silent rather than neutral; and the two reasons for an absent paragraph get two
  sentences, because "not enough answers yet" is something waiting fixes and "nothing is being produced" is a
  configuration decision a venue would otherwise wait forever for.

  **Four things only running it for real found.**

  (1) **A route that "answers `null`" answers an empty body.** `GET /reviews/review-of-the-day` returns `200`
  with **zero bytes** (`curl -w 'status=%{http_code} len=%{size_download}'`), because Nest serialises a `null`
  return that way; `readJson` turns it into `undefined`, and a reader testing `=== null` falls through to its
  schema parse, throws, and error-boundaries the **landing page** on every deployment whose nightly pass has not
  run. Fixed in the reader and mutation-checked (q632).

  (2) **The listing's banner was drawing a covered photograph**, because it is resolved by a different reader
  than the gallery's. Caught by the browser spec's "no `-large.webp` in the document" assertion, which is the
  claim "it looks blurred" could not have made; fixed by `drawableUnasked` at eight call sites.

  (3) **A covered gallery tile offered no way to report it.** The safety row was only inside the full-screen
  viewer, and a covered tile deliberately cannot open the viewer — so the one person most likely to want the
  control had none. The spec failed looking for a Report button.

  (4) **`permission.reservation.manage` gates on the Reservations plan cell** (`gates: ['reservations', 'kiosk',
'receptionist']`), so the dashboard's first run rendered "You do not hold the permission this section reads
  with" on every panel — the API refusing correctly. The spec now grants it with `allowReservations`, which also
  promotes the account to `user_type = 'business'` (q543), and says why in as many words.

  **And the lint gate had been red on `main` since P85e** — two `oxc(no-map-spread)` warnings and two
  `unicorn(consistent-function-scoping)` errors under `--deny-warnings`, all in one commit. Fixed here with four
  behaviour-preserving edits and recorded as q635.

  **Verification**

  ```text
  turbo run typecheck                  13/13
  turbo run lint                       23/23 (oxlint 1.83.0 held — the recorded hold)
  format:check                         clean
  api unit                             430 files / 8047 passed, 1 skipped
  contracts 101/2208 · ui 16/296 (+1 file, sensitive-cover) · web 47/476 (+3 files:
    survey-form, sensitive-media, review-of-the-day) · business 10/271 · admin 23/326 ·
    game 6/49 · config 3/68 — 13/13 tasks
  ```

  **Driven in a browser against a live `api-core`, both apps served from their standalone builds:**
  `apps/web/e2e/p85f-surfaces.spec.ts` **14 passed** (chromium + webkit) — a forged token and a missing one are
  the same sentence; an expired link reads and says so; a **signed-out** guest answers and the assertion is the
  `guest_surveys` **row** (`answered`, `{food:5,service:4}`, nps 9, the comment) rather than the thank-you page;
  an answered link never renders the form; a covered photograph's widest rung is **absent from the DOM** while
  its thumbnail is present; "View anyway" reveals it and issues **no non-GET request at all**; and a report from
  a covered tile lands in `media_reports`. `apps/business/e2e/surveys.spec.ts` **6 passed** — the food average
  reads `5.0` and the drinks "Not measured" (never `0`), the NPS **score** is 100, both the answered and the
  unanswered visit are listed, the absent summary says nothing is being produced, and `<main>` contains **no
  button and no form**. Both new web pages joined the **axe** and **CSP** sweeps (45 passed) and the new tab
  joined the business a11y sweep (7 passed).

  **Three mutation checks:** dropping `sensitive` in `pickVariant` (2 failures, both new); rendering `children`
  behind the cover — the "blur over the img" implementation the component exists to refuse (3 failures); and
  reverting the empty-body fix (exactly 1).

  **Not built, deliberately** — no per-business survey template editor, no custom question and no survey queue
  (§16 row 8's Business column is "View dashboard" and nothing else); no reveal route, acknowledgement record or
  per-viewer state for "View anyway" (q634); no score printed beside Review of the Day; and no cover on the
  surfaces that have nowhere to put its controls, which is q633 rather than an omission. · Files:
  `packages/ui/src/{components/sensitive-cover.tsx (new),components/media-library-grid.tsx,components/icon.tsx,index.ts}`;
  `packages/ui/test/{sensitive-cover.test.tsx (new),__snapshots__/stories.test.tsx.snap}`;
  `apps/web/src/lib/{server/media.ts,server/photo-safety.ts (new),server/surveys.ts (new),server/content.ts,server/business.ts,server/business-page.ts,server/dating.ts,survey-form.ts (new),review-links.ts (new),dating-view.ts,routes.ts}`;
  `apps/web/src/actions/{media.actions.ts (new),survey.actions.ts (new)}`;
  `apps/web/src/components/{media/sensitive-photo.tsx (new),surveys/survey-form.tsx (new),reviews/review-of-the-day.tsx (new),reviews/review-card.tsx,reviews/review-list.tsx,business/photo-gallery.tsx,collections/collection-entries.tsx,dating/person-card-view.tsx,profile/media-library.tsx}`;
  `apps/web/src/app/(consumer)/{survey/page.tsx (new),survey/thanks/page.tsx (new),page.tsx,biz/[slug]/{layout,page,photos/page,portfolio/page,posts/page,posts/[postId]/page}.tsx,events/[eventId]/page.tsx,groups/[slug]/layout.tsx,profile/{page,preview/page}.tsx,dating/{page,discover/page,liked-you/page}.tsx}`;
  `apps/web/test/unit/{survey-form.test.ts (new),sensitive-media.test.ts (new),review-of-the-day.test.ts (new)}`;
  `apps/web/e2e/{p85f-surfaces.spec.ts (new),support/fixtures.ts,a11y.spec.ts,csp.spec.ts}`;
  `apps/web/messages/{en,es}.json`;
  `apps/business/src/{lib/server/surveys.ts (new),lib/reservation-nav.ts,components/reservations/{survey-figures.tsx (new),survey-response-row.tsx (new)},app/(dashboard)/b/[businessId]/reservations/surveys/page.tsx (new)}`;
  `apps/business/e2e/{surveys.spec.ts (new),support/fixtures.ts,a11y.spec.ts}`; `apps/business/messages/{en,es}.json`;
  `apps/api/src/modules/profile/{badges/badge.service.ts,profile.store.ts}`;
  `apps/api/test/modules/content/reviews.controllers.test.ts`; `docs/{JEIGER_PRD.md,jeiger-feature-map.md}`;
  `CLAUDE.md`; both task files.
