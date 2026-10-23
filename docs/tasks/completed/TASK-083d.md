- [x] TASK-083d · 2026-09-20 · PRD `QA-1`, `SRCH-2`, `SRCH-4` · PDD §11, §20 · Feature map §5 (rows 2, 3, 6), §20, §40 · ADR-095 · **PRD §12 q580–q585 (new)** · **Acceptance — Playwright, run against a live stack: `apps/web/e2e/qa.spec.ts` (5), `apps/web/e2e/discovery.spec.ts` (7), `apps/admin/e2e/qa.spec.ts` (3) and `apps/business/e2e/qa.spec.ts` (1), all green; full web suite 114 passed / 4 failed (all four pre-existing, see below), admin 51/1 (the P57 pilot row), business 31/5 (four pre-existing plus one suite-capacity finding, q583).**

  **Prompt:** P83d · **Commits:** `33f4fde` feat(qa): the listing's Q&A on the business page, `acb0e1b` feat(qa): answering on the dashboard, Content ▸ Q&A in the console, `9cd6683` feat(search): suggestions, natural language, voice and the shelves, `9f0d0e7` test(surfaces): the Playwright criterion and the four things it found, `5801d2d` test(admin): Content ▸ Q&A end to end, `6b52c72` test(business): answering from the dashboard.

  ### What was built

  **`apps/web` — the listing's Q&A** (`/biz/:slug/qa`, `/biz/:slug/qa/:questionId`). The path is not a choice made here: `businessQaPath` and the seeded new-answer template's `deep_link_tpl` have named it since P83a, and a test holds the copy to it. Ask, answer, helpful vote, follow, report, the owner indicator and the role label, and the grounded AI answer with its citations — a button rather than something the page fetches, because a model call per page view of every listing is a bill nobody decided. The tab is offered only where `business_qa` is on for **this reader** (`myFlagsOf` when signed in), which is `postCount`/`portfolio`'s rule with a flag in place of a count.

  **`apps/web` — search and discovery.** The suggestion panel now asks `GET /search/suggest` as somebody types (debounced, single-flight, through a BFF route with no token), `GET /search/trending` fills it before anything is typed, `?nl=true` renders its `interpreted` object as chips that come **off**, voice search records and posts to `POST /search/voice`, and `/search` with nothing asked **adds** the six discovery bands, the suggested interests and — under a result list — "searches that find similar things".

  **`apps/business` — Questions** (`/b/:id/qa`), unanswered first. Its nav node names **no** permission, because its routes ask none.

  **`apps/admin` — Content ▸ Q&A** (`/content/q-a`) plus a thread page that gives the answer-level removal its only caller. The queue decides; everything else §20 puts under the Super Admin is explained and linked to its existing editor.

  **One narrow API read.** `GET /businesses/:id/qa/rules` (q580) — P82b's `…/page/portfolio/rules` precedent.

  ### Found by running it, not by a gate

  Every one of these passed typecheck, lint and the unit suites first.

  - **`revalidatePath` does not refresh an uncached dynamic page.** A posted answer left "No answers yet" on screen beside the composer's success. `getByText(ANSWER)` had passed throughout, because the text was still in the textarea. Fixed with `redirect()` (P52); the spec now asserts the answer **card**. Mutation-checked: redirecting elsewhere fails two tests.
  - **`Permissions-Policy` denied `microphone` and `geolocation`**, the two capabilities this task shipped. Left as they were, both controls would have failed silently on every browser. Now `(self)`; `csp.spec.ts` asserts the grants and that the camera and payment stay closed (q582).
  - **`Number(null)` is `0`.** `/search` sent a point of (0, 0) whenever the URL carried none, putting every reader on Null Island and making "Near you" answer empty with no prompt.
  - **Browse replaced the search.** The first version rendered the bands _instead of_ the results, taking the filter panel and the result count with them. Five existing tests said so; the bands are now added above (q585).
  - **`useSearchParams` silently dropped a section** — it needs a `<Suspense>` boundary this app has none of by design. `LocationPrompt` takes the address bar as a prop, as the chips do.
  - **Three controls shared one accessible name** ("Your question" ×3, "Ask" ×2). `getByRole`'s name is a substring match, so `.first()` on "Answer" pressed "Get an answer" — the locator problem and the accessibility problem were the same problem.
  - **A form whose success removes it cannot report that success.** Three instances, three different right answers: redirect (web), a closed-list URL value (admin), nothing at all (business, where the answer arriving under the question is better feedback than a sentence — two dead strings deleted).
  - **The business dashboard's subtitle was wrong**: it claimed an answer is "marked as coming from the business", which is true only of the owner.

  ### Pre-existing, verified
  - `dist/modules/search/scripts/reindex.js` cannot boot (`BusinessFollowTargetContributor`'s registry is undefined in that root). **Verified by checking out the pre-P83d source and running it** — identical failure. Four web specs seed through it (q584).
  - `apps/admin`'s `community.spec.ts` scheme test and `apps/business`'s `claim-to-masonry` and `venue-bookings` fail on this branch with or without this work.
  - The business suite runs at `THROTTLE_BUCKETS.auth`'s ceiling of twenty logins a minute; one more `sessionCookies` call tips a later spec's sign-in into a 429 that presents as a navigation timeout on `/login` (q583).

  ### Gates

  `pnpm lint typecheck test` green (13/13 tasks; `packages/ui`'s story snapshot regenerated for the new
  `mic` icon, and the whole diff is that icon). `pnpm build` green — after stopping the standalone
  servers, which lock `.next/standalone` (EBUSY). `pnpm audit --audit-level=high` passes (3 moderate).
  **`pnpm --filter api test:integration` run at the phase-gate rule even though nothing here needed it:
  61 files, 1019 passed, 6 skipped.** `openapi-surface.json` regenerated deliberately — one route.
  `route-shadowing`, `requires-sweep` and `admin-routes` sweeps green.

  One flake found and not caused here: `packages/contracts`' `reservationSlots and reservationFit agree`
  property test runs 4.5–5.3 s against vitest's 5 s default timeout, so it fails under the CPU
  contention of a parallel `turbo run test` and passes alone. Worth a timeout or a smaller `numRuns`
  when somebody next touches P81a's file.

  ### Files

  New: `apps/web/src/lib/server/{qa,discovery}.ts`, `apps/web/src/actions/qa.actions.ts`, `apps/web/src/components/qa/{qa-composer,qa-answer-card,qa-question-card,qa-report-form,qa-ai-panel}.tsx`, `apps/web/src/components/search/{interpretation-chips,voice-search,discovery-shelves,location-prompt,related-queries,suggested-interests}.tsx`, `apps/web/src/app/(consumer)/biz/[slug]/qa/{page.tsx,[questionId]/page.tsx}`, `apps/web/src/app/api/search/{suggest,voice}/route.ts`, `apps/web/test/unit/{qa-cards,search-interpretation}.test.ts`, `apps/web/e2e/{qa,discovery}.spec.ts`, `apps/business/src/lib/server/qa.ts`, `apps/business/src/actions/qa.actions.ts`, `apps/business/src/components/qa/question-list.tsx`, `apps/business/src/app/(dashboard)/b/[businessId]/qa/page.tsx`, `apps/business/e2e/qa.spec.ts`, `apps/admin/src/lib/{qa-console.ts,server/qa.ts}`, `apps/admin/src/actions/qa.actions.ts`, `apps/admin/src/components/qa/qa-rows.tsx`, `apps/admin/src/app/(admin)/content/q-a/{page.tsx,[questionId]/page.tsx}`, `apps/admin/test/unit/qa-console.test.ts`, `apps/admin/e2e/qa.spec.ts`, `docs/adr/ADR-095-the-qa-search-and-discovery-surfaces.md`.

  Changed: `packages/contracts/src/qa.ts` (`QaRulesSchema`), `apps/api/src/modules/content/qa/{qa.controller,qa.service,dto/qa.dto}.ts`, `apps/api/test/modules/content/qa.test.ts`, `apps/api/test/contract/openapi-surface.json`, `packages/ui/src/components/icon.tsx` (`mic`), `apps/web/src/lib/{search-params,server/search,server/business-page,security/headers}.ts`, `apps/web/src/components/{search/search-field,business/business-tabs}.tsx`, `apps/web/src/app/(consumer)/{search/page,biz/[slug]/layout}.tsx`, `apps/web/e2e/csp.spec.ts`, `apps/web/messages/{en,es}.json`, `apps/business/src/lib/nav.ts`, `apps/business/test/unit/{nav,server-boundary}.test.ts`, `apps/business/e2e/support/fixtures.ts`, `apps/business/messages/{en,es}.json`, `apps/admin/src/lib/nav.ts`, `apps/admin/test/unit/{nav,server-boundary}.test.ts`, `apps/admin/e2e/support/fixtures.ts`, `docs/{JEIGER_PRD,JEIGER_PDD,jeiger-feature-map}.md`, `docs/adr/README.md`, `CLAUDE.md`.
