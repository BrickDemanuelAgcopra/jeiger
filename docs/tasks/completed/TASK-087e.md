- [x] TASK-087e · 2026-09-24 · EVT-10, PROF-6 · **The TASK-087 web and console surfaces** — the
      organizer's Event Boost and the recommend-profile link in `apps/web`, and §40's
      Advertising ▸ Boosts/Spotlights.

  **Building the first caller found four defects, the eighth prompt running, and one of them is
  money.** ADR-106 and ADR-109 were both walked with `curl` and both were green; none of what
  follows is visible from a route.

  **A package priced in two markets answered one price** (q681). `ad_package_prices` has no
  single-column key — the logical key is `(package_id, country)` and `country` is null for the
  global row — so `AdPackagePriceRow` declares `package_id` alone as its `@PrimaryColumn` (a
  TypeORM primary may not be null). **TypeORM's identity map deduplicates a `find` by the declared
  primary key**, so `AdsStore.withPrices` answered exactly one price per package, whichever the
  driver returned first, and `packagePriceFor` then resolved the buyer's country against a list
  with at most one entry: a market with its own price was charged the **global** one, or told the
  package is not sold there when it is. It shipped at P79 and survived P87a because every test and
  every walk priced a package **once**; the Boosts/Spotlights console is the first thing on the
  platform that can create one with two. `withPrices` reads raw rows through `manager.query` now.
  Mutation-checked by reverting the store: two of the three new integration tests fail and the
  third passes, because which row survived was never deterministic. Proved against the live API
  afterwards — `cf-ipcountry: GB` is charged the GB row, a request with no country the global one.

  **A module's deliberate 503 is indistinguishable from a crash** (q680). `AllExceptionsFilter`
  strips a 5xx of both its message and its `details` on purpose ("the specifics of a fault of ours
  are reconnaissance"), which is right for a `QueryFailedError` and wrong for the 503s modules
  raise as _product_ answers. Buying a boost with no Stripe key answered
  `{"code":"service_unavailable","message":"An unexpected error occurred."}` while the log carried
  "This deployment cannot take payments yet", and the filter logged it as an "Unhandled exception".
  It also means every 503 branch in every surface's `Read<T>` reads a `reason` that is always
  `undefined`. Nothing changed in the filter — that is an API-wide posture, not a surfaces prompt's
  — and the panel words the **status** instead ("Nothing was charged"), which is true of every 503
  on that path.

  **`/u/:userId` is the not-found page for every account that has never edited its profile**
  (q684). `profiles` rows are created lazily and `ProfileService.preview` treats a missing row as
  "no such profile, or it is not visible to you" — the same answer as a block and as an id that is
  not an account. It reaches `PROF-6`'s own happy path, because accepting a recommendation
  `redirect()`s to `/u/:subjectId`. The honest fix needs `profile` to be able to ask `identity`
  whether an id is an account, which is a new cross-module port; the e2e seeds the row and says why.

  **A `redirect()` that differs only by a query string is not a navigation the router re-renders**
  (q685). P85e concluded "where the destination differs, the navigation alone suffices";
  `/settings/recommendations` → `…?revoked=1` is a different URL and the **same segment**, and the
  App Router served it from cache — the API log showed the `DELETE` completing while the page went
  on drawing the link as "Sent" with its button stuck loading. Both calls now, on both redirecting
  actions.

  **A screen gated by a service-asked flag must ask the flag itself.** `GET /ads/packages` is
  `@Public()` and ungated — `event_boost` and `ads` are asked in the service at the buy (P82b) — so
  a screen that only read the catalogue would take a headline, a package and an audience and refuse
  the submit. `/events/:id/boost` reads `GET /flags/evaluate` through `myFlagsOf` (session **and**
  edge headers) and requires both flags, which is `boostsOn`'s own rule. The flag decides what to
  _draw_, the purchase decides what _happens_, and the panel words `boost_unavailable` for the
  cache window in between. The list half is never gated either way.

  **`apps/business` has no surface to build, and that is the finding** (q682). The pending line
  named "the group organizer's boost where a group owns the event", and both halves are refused by
  earlier decisions this series made: `assertOrganizerOwned` admits the organizer alone (q660) and
  the group console has no per-event screen (q657). Building one meant inventing a console §10 does
  not name or widening a rule q660 deliberately left open. Nothing built, reason recorded.

  **What moved into contracts, and why two of them are restatements rather than paraphrases.**
  `apps/mobile` builds the same two features next, so `boostsForEvent`, `BOOST_COUNTED_STATUSES`,
  `boostIsCounted`, `campaignCancellableByBuyer`, `ORGANIZER_BOOST_REFUSALS`, `AdCampaignPageSchema`
  and `AdPackageListSchema` are in `@jeiger/contracts`. `BOOST_COUNTED_STATUSES` is
  `liveBoostCount`'s SQL — and is deliberately **not** "everything that is not terminal": `rejected`
  and `suspended` are both non-terminal and neither is counted, which the first draft got wrong.
  `campaignCancellableByBuyer` is derived from `AD_CAMPAIGN_TRANSITIONS`, so Cancel is drawn exactly
  where `cancelOwn` accepts it. The two new schemas are P51's sixth sighting: the admin list answers
  `{items, total}` and `AdCampaignListSchema` is `.strict()`.

  **`too_many_boosts` keeps the API's sentence**, because it carries a number
  (`ads.organizer_boosts_max`) that nothing in `apps/web` can read — a wording here could only say
  "too many". The same key was **missing from `EXPLAINED_KEYS`**, so the one rule bounding a
  person's boosts was the one the ads console could not resolve; added.

  **The one bearer link that is read with a session.** `/r?t=` is deliberately not in
  `PUBLIC_PREFIXES` (a recommendation names a profile, and a profile is signed-in only — q51), so
  the proxy carries the recipient through sign-in and back with the link unspent. Three
  consequences the page carries: a **401 is the session rather than the link** and gets its own
  sentence; the token now rides `/login?next=`, so that page sets `referrer: no-referrer` and
  `noindex` (q683); and both display names can be `null` for a real pair of people (q678), so it
  says "someone". `/settings/recommendations` exists because `DELETE /me/recommendations/:id` would
  otherwise have no caller at all — a route nobody can reach is a capability nobody has — and it
  shows no link ever, because the row keeps a SHA-256.

  **The console is built inside an unbuilt section**, the Money precedent, pinned by `nav.test.ts`'s
  `builtOrphans`: `ad_packages` ships empty and nothing else writes one, so until this screen
  existed `EVT-10` could not be put on sale from any browser. It asks `permission.ad.read` (what its
  routes ask, and what lets the derived Read-only Auditor see it) and draws its forms on
  `permission.ad.manage`; the boosts are read-only, because approving one belongs where its audit
  trail is (Advertising ▸ Campaigns, TASK-095); the `ads.*` rules are explained, never edited; and
  Spotlight is **linked** to the two consoles that own it rather than given a second editor. The
  price-line field is Subscriptions ▸ Consumables' own parser rather than a copy of one format.

  **Scope.** Split from the original TASK-087e under the overflow rule: it named four apps and six
  surfaces, and `apps/mobile` is three greenfield features on a runtime with nothing for any of
  them plus a camera capability that must be proved on a device — **TASK-087f**, whose line carries
  everything this prompt learned that reaches it. `apps/admin` Events ▸ Templates was already built
  by TASK-087b.

  **Files.** `packages/contracts/src/ads.ts`, `packages/contracts/test/ads.test.ts`;
  `apps/api/src/modules/ads/{ads.store,admin-ads.controller}.ts`,
  `apps/api/test/integration/ads.integration.test.ts`;
  `apps/web/src/lib/{boost-view,recommendation-view,server/ads,server/recommendations}.ts`,
  `apps/web/src/actions/{boost,recommendation}.actions.ts`,
  `apps/web/src/components/{events/boost-panel,profile/recommend-panel,profile/accept-recommendation,profile/sent-recommendations}.tsx`,
  `apps/web/src/app/(consumer)/{events/[eventId]/boost,r,settings/recommendations}/page.tsx`,
  `apps/web/src/app/(consumer)/{events/[eventId],u/[userId],settings}/page.tsx`,
  `apps/web/src/app/(auth)/login/page.tsx`, `apps/web/messages/{en,es}.json`,
  `apps/web/test/unit/boost-recommend-view.test.ts`,
  `apps/web/e2e/{p87e-surfaces.spec.ts,support/fixtures.ts}`;
  `apps/admin/src/lib/{nav,ad-packages,server/advertising}.ts`,
  `apps/admin/src/actions/advertising.actions.ts`,
  `apps/admin/src/components/advertising/package-forms.tsx`,
  `apps/admin/src/app/(admin)/advertising/boosts-spotlights/page.tsx`,
  `apps/admin/test/unit/{nav,advertising}.test.ts`,
  `apps/admin/e2e/{advertising.spec.ts,support/fixtures.ts}`;
  `docs/adr/ADR-110-boost-and-recommend-surfaces.md` (new), PRD §12 q680–q685, feature map §2
  row 22 / §11 row 12 / §39 row 1, `CLAUDE.md`, `Pending_Tasks.md`.

  **Verification.** `pnpm format:check`, `pnpm turbo run lint typecheck` (**23/23**) and `pnpm test`
  green across the monorepo, the api project at **443 files / 8,311 passed, 1 skipped** — and all
  four were green at the session's first command too, so the diff is what they measure. One
  full-suite run failed a single _file_, `production-mode.e2e.test.ts`, with an unhandled error
  during its `bootstrap.js` import rather than an assertion; it passes alone under
  `--no-file-parallelism` and the whole api suite passes on a second run, which is the boot-heavy
  behaviour already recorded for this machine.

  **The full `pnpm --filter api test:integration` was run at a gate that did not obviously need it**
  (P57's rule): **64 files / 1,121 passed, 6 skipped** against Testcontainers. It did need it —
  `withPrices` is read by `listPackages`, `findPackage` and therefore by every promotion purchase.
  `ads.integration.test.ts` is **24 passed**, three of them new, and the fix is
  **mutation-checked**: reverting the store fails two of the three and _passes_ the third, because
  which price row survived the dedup was never deterministic.

  **Three new unit suites and two frozen lists.** 12 in `apps/web/test/unit/boost-recommend-view.test.ts`
  (which refusals are worded and which keep the API's sentence; a sent link's state derived from
  three columns and a clock; Revoke drawn on the store's own predicate; and that the landing path
  **is** `RECOMMENDATION_PATH` with a route file at it, the q541 rule), 9 in
  `apps/admin/test/unit/advertising.test.ts` (the node's permission, that it is non-mutating, the
  section left unbuilt, and the shared price-line parser), and a block in
  `packages/contracts/test/ads.test.ts` taking it to 38 — including the one that caught the first
  draft of `BOOST_COUNTED_STATUSES` using the terminal list. `nav.test.ts`'s `builtOrphans` and
  `server-boundary.test.ts`'s `'use server'` list both had to be told about the new files, which is
  the guards working. `tsc` caught a `pacing: 'standard'` in a test fixture that `vitest` did not,
  because the object is never parsed.

  **Playwright: `apps/web/e2e/p87e-surfaces.spec.ts` 12 passed and
  `apps/admin/e2e/advertising.spec.ts` 7 passed**, both in Chromium against the real API,
  PostgreSQL and Redis. Two web tests failed on the first run and **neither was a flake**: the
  "switches off" case had been passing for the wrong reason because a `curl` walk left the flags
  on (the spec now puts the machine in the state it claims to test), and the revoke's redirect
  never re-rendered, which is q685. The admin spec's first assertion is the q681 round trip — two
  prices typed into the form, two rows in the table, and both shown back in the editor, because a
  form prefilled from a read that dropped one would make the next Save a silent deletion.

  **Walked against a live `api-core`** — the eighth prompt running where that found something. In
  order: the catalogue empty while the package was off sale and priced once it was on; both flags
  resolved on through `/flags/evaluate`; a purchase refused `package_inactive`, then **503** with
  no message and no reason (q680) while the log said "This deployment cannot take payments yet" and
  the row was written and then cancelled — "the row first, so a payment can never arrive for
  nothing" actually happening; somebody else's event `403 subject_not_owned`; the recommendation
  minted, read twice unspent, refused to its own sender 409, accepted once and retried
  `accepted: false`, a third party 409, a forged token 404 and no session 401. The admin walk
  created a package with **two** prices and got one back, which is q681; after the fix,
  `cf-ipcountry: GB` is quoted the GB row and a request with no country the global one.
