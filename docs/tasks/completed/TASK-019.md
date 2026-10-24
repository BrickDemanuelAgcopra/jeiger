- [x] TASK-019 · 2026-09-09 · BIZ-1, BIZ-2, BIZ-4, BIZ-7, VER-2 (business/licence) · PDD §5.2 `businesses`, §6 step 3 · feature map §7, §8, §30, §40 · 47 files, listed below · `pnpm lint typecheck` clean, 640 contracts + 2 732 API unit tests, 339 integration tests (Testcontainers), all four acceptance criteria asserted

  **Prompt:** P19 · **Commits:** `be8b5e6` feat(contracts): the hours engine, the business vocabulary and its rules · `1d039ec` feat(business): the businesses schema and its nine tables · `fec0b78` feat(business): listings, hours, venue capability and the §8 queue · `2810eec` test(business): DST, duplicates, the claim flow and venue eligibility · `7a2b585` docs(adr,prd,tasks): ADR-026, the five P19 open questions and the module README.

  **Files touched**
  - Contracts: `packages/contracts/src/business-hours.ts` (new — the engine), `business.ts` (new — vocabularies, duplicate scoring, coordinate validation, badges, attribute answers), `config-keys.ts` (+12 `business.*` keys), `domain-events.ts` (+`business.claimed`), `rbac.ts` (+`permission.business.read`; `permission.business.verify` widened), `notification-templates.ts` (+`business.submission_verify`), `index.ts`
  - Migration: `apps/api/src/migrations/1789001200000-CreateBusinessTables.ts` — nine tables, ten numbered properties
  - Entities (9 files): `businesses`, `business_categories`, `business_attribute_values`, `business_special_hours`, `business_closures`, `business_submissions`, `business_reports`, `holiday_templates` + `holiday_template_dates`, `verifications`; registered in `infra/database/entity-registry.ts`
  - Module: `business.store.ts`, `business.events.ts`, `business.constants.ts`, `business.module.ts`, `category-context.guard.ts`, `business-data-rights.contributor.ts`, `media/business-media-owner.contributor.ts`, `listing/business.service.ts`, `hours/hours.service.ts`, `hours/holiday-template.service.ts`, `submissions/submission.service.ts`, `submissions/duplicate-detection.service.ts`, `verification/verification.service.ts`, `reports/business-report.service.ts`, `venue/venue.service.ts`, `badges/business-badge.service.ts`, `README.md`
  - Controllers (6 classes, 5 files): `businesses.controller.ts`, `business-listing.controller.ts`, `business-submissions.controller.ts` (2 classes), `admin-businesses.controller.ts`, `admin-business-queues.controller.ts` (3 classes) · DTOs: `dto/business.dto.ts`, `dto/hours.dto.ts`, `dto/submission.dto.ts`
  - Cross-module: `api-worker.module.ts` (+`BusinessModule`), `infra/data-rights/data-rights.types.ts` + `.registry.ts` (+`retained`), `modules/identity/account/erasure.service.ts` (receipt carries `retained`), `modules/notification/seed/business-copy.ts` (new) + `notification-template-defaults.ts`
  - Tests: `packages/contracts/test/business-hours.test.ts`, `business.test.ts`; `apps/api/test/modules/business/` (8 files + `support/fakes.ts`); `apps/api/test/integration/business.integration.test.ts`; updated `admin-routes.e2e.test.ts`, `modules/notification/seed-and-dto.test.ts`, `integration/notification.integration.test.ts`, `packages/contracts/test/notification-templates.test.ts`
  - Docs: `docs/adr/ADR-026-business-listings-and-hours.md` (new) + `docs/adr/README.md`; `docs/JEIGER_PRD.md` §12 questions 53–57 and their §12.1 rows

  **No dependency was added.** `pnpm outdated -r` reported nothing outdated at session start. The hours engine's two time-zone conversions are built on `Intl.DateTimeFormat`, which Node ships with full ICU — Luxon or `date-fns-tz` would have bought a nicer API for forty lines and a documented ambiguity.

  **Acceptance criteria**

  | Criterion                                   | Where, and what it actually asserts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
  | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | hours-engine unit tests across DST/holidays | `packages/contracts/test/business-hours.test.ts` — 36 tests. Both New York transitions and both Sydney ones (the southern hemisphere runs the other way), a zone with no DST and one with a half-hour offset, each written as an **overnight shift crossing the transition** because that is where an implementation adding 1 440 minutes to an instant is wrong by an hour and right on the other 363 days. Plus the five precedence layers beating each other in order, and both DST ambiguities resolved deliberately. The 2026 transition dates were read from ICU, not recalled |
  | duplicate-detection test                    | `packages/contracts/test/business.test.ts` — the same name 40 m apart is a duplicate, the same name in Manchester is a branch, an unrelated shop next door is neither, a shared phone is decisive whatever the name, and a name-only match reaches review but never an automatic refusal. Folding, distance and the four thresholds read from the real catalogue default                                                                                                                                                                                                             |
  | claim approval flow test                    | `apps/api/test/modules/business/submission.service.test.ts` — submit → duplicate check → email verify → queue → approve, asserting that an unverified claim **cannot** be approved, that approval writes `claimed_at` _and_ grants `business.owner` at the listing's scope, that `business.claimed` and `business.updated` are both published, and that a rejection grants and claims nothing. Plus the flow on stored rows in the integration suite                                                                                                                                 |
  | venue search respects category eligibility  | `apps/api/test/modules/business/venue.service.test.ts` — a dentist flagged venue-capable is **absent from the results**, not merely unbookable; the question asked is `venue.book` and it goes to `ModeEligibilityRegistry`; a listing with no categories is excluded; the memo asks once per distinct category set                                                                                                                                                                                                                                                                  |

  **Verification**

  ```
  pnpm outdated -r                → nothing outdated; no dependency added by this task
  pnpm lint                       → 10/10 tasks successful, 0 warnings and 0 errors
  pnpm typecheck                  → 12/12 tasks successful
  pnpm --filter @jeiger/contracts test → 30 files, 640 tests passed
  pnpm --filter api test          → 165 files, 2 732 passed | 1 skipped
  pnpm --filter api test:integration   → 18 files, 339 tests passed (Testcontainers)
  ```

  **Two findings the tests caught, and what the code now does**

  - **`verifications_decision_check` made the expiry sweep impossible.** Written first as
    `(status IN ('approved','rejected')) = (decided_at IS NOT NULL)`, it refused the
    `approved → expired` transition — because an expired licence keeps the `decided_at` of the
    approval that granted it, and should: "who approved this, and when" does not stop being true when
    the document lapses. Restated as `(status = 'pending') = (decided_at IS NULL)`. Only the
    integration suite could have found it; the CHECK is the database's.
  - **`BusinessCategoryContextGuard` resolves an unknown listing to `[]`, not to an absent field.**
    The comment claimed absent. Both deny — `evaluateCategoryEligibility` refuses an empty path
    whenever the key has a rule — so the _code_ is right and the comment was not; telling the two
    apart would cost a second query on every gated dashboard write to distinguish two cases with one
    answer. The header now says what it does and why.

  **Notes for the next session**

  - **Two vocabularies ship empty and that is the decision, not a stub.** `business.highlight_keys`
    and `business.api_fields` default to `[]` — feature map §7 gives the Super Admin "highlight
    definitions" and "API field config" and names not one value of either. The column, the editor and
    the `@Requires('highlights')` gate are all real; on a fresh platform the only legal highlight
    write is `[]`, which `business.service.test.ts` asserts. PRD §12 question 53.
  - **The response-quality badge is a third placeholder with a different shape.** Thresholds exist
    (`business.response_quality`); the _inputs_ are P24's business inbox. Absent means no badge —
    not zero, which withholds it from everybody, nor a hundred, which awards it to everybody.
  - **`request.categoryIds` is now written, by a class-level guard.** Nest runs guards
    global → controller → route and `@Requires()` attaches at the route, so
    `@WithBusinessCategoryContext()` **must** stay on the class. Moving it to a method silently stops
    every category-gated write being gated on category, and no test would fail.
  - **Venue eligibility is asked of `ModeEligibilityRegistry`, deliberately not of
    `CategoryEligibilityService`** — `TaxonomyModule`'s header states it does not export that service
    because a module that could read `category_feature_eligibility` would branch on a category inside
    itself. The registry is `@Global()` and answers yes or no.
  - **`business.submission_verify` is the first non-Account template with copy**, from the prompt
    that fires it. It is **not** transactional (ADR-016 keeps that to the Account family), so a
    submitter who muted business email will not get the link; the refusal is a `notification_log` row
    and `POST /businesses/submissions/:id/resend` is the recovery. PRD §12 question 57.
  - **What P20 inherits:** `BusinessService`, `VenueService` and `HoursService` are exported for
    exactly this — "does this listing exist and may this person edit it", "is this a bookable venue",
    "open now at index-refresh time". `permission.product.manage` is already catalogued.
  - **What P25 inherits:** `business_reports.case_id`, with no foreign key because `cases` does not
    exist, and `BusinessReportService.attachCase` to write it.
  - **What P44 inherits:** `VenueService.isEligibleVenue` and `venue_availability_json`.
  - **The `--project unit` e2e suites need Docker running.** Seven of them boot the Nest app in
    `beforeAll` and hang for the full 120 s hook timeout when the local stack is down — reproduced at
    pristine `HEAD` with this task's work stashed, so it is environmental rather than a regression.
    Worth knowing before concluding that a change broke boot.
  - **`pnpm audit` reports 5 high advisories, all `multer`, and none of them P19's.** They are
    transitive through `@nestjs/platform-express` (crafted multipart field names, a file-descriptor
    leak on aborted uploads, an oversized array index) and the count is byte-identical before and
    after this task, which added no dependency. CLAUDE.md's gate is "no unresolved high/critical
    advisories" and this is unresolved — worth a task of its own, since the fix is a Nest platform
    bump rather than anything a feature prompt can do.
  - **`pnpm format:check` still fails only on `Completed_Tasks.md`**, as P14, P17 and P18 recorded.
    Every code and doc file this task touched is Prettier-clean, checked explicitly.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
