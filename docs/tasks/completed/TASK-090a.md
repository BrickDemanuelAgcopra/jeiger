- [x] TASK-090a · 2026-09-25 · PRD CMS-1 · Feature map §35, §6 ("CMS hero & sections"), §40 (CMS) · CMS — the API.
      _Split from TASK-090 (overflow rule): the line carried an API, `apps/web` rendering, a console and email/push
      campaigns — now 090b (web + receiver + infra), 090c (admin consoles), 090d (campaigns, blocked on q731)._

  **What was built.**
  - **One document model** (`cms_documents` + append-only `cms_document_revisions`, trigger on UPDATE/DELETE/
    TRUNCATE; `legal_acceptances`) for six types — `page`, `legal`, `home_section`, `nav_menu`, `announcement`,
    `seo` — each a `.strict()` body in `@jeiger/contracts` (`CMS_BODY_SCHEMAS`). Bodies are **typed blocks, never
    HTML**; links are a same-origin path or `https:`; one entry per locale, falling back to the region's then the
    platform's `locale.default_language`. Draft → publish (numbered revision) → live; unpublish, restore, delete
    (never-published only). Publish refuses an unparseable draft, a missing default language (422
    `details.fieldErrors` per path) and a draft identical to what is live (409 `nothing_to_publish`).
  - **Visibility as data**: `cmsVisibleTo` (audience, user types, RBAC role keys, plan ids, countries, flags,
    platforms — AND across, OR within, flags all required, unanswerable does not match), plans and flags resolved
    only when a rule asks, failures hide the item. `GET /cms/navigation/:menu` answers the menu per viewer.
  - **Routes**: `GET /cms/pages[?kind]`, `/cms/pages/:slug`, `/cms/legal/:kind[/versions/:v]`,
    `/cms/navigation/:menu`, `/cms/announcements`, `/cms/seo?path=` (`@Public()`); `GET /me/legal`,
    `POST /me/legal/acceptances` (waived `self-service`; current version only, under a **shared** lock, 409
    `version_not_current` with the live one; idempotent; no IP); `/admin/cms/documents[/:id[/draft|/publish|
/unpublish|/revisions/:v[/restore]]]` and `/admin/cms/legal/:kind/acceptances` (`@AdminOnly()` +
    `permission.cms.read`/`.manage`, each write audited in its transaction).
  - **Homepage bands**: `CmsFeedSectionsProvider` in `FeedSectionRegistry`; `FeedSection` gained `kind` and
    `items` (editor-written, q729); `GET /feed/masonry?locale=`; images via `MEDIA_CARDS`; `cms` media owner type
    (migration widening `media_owner_type_check`, `media.public_owner_types` default + untouched seeded row).
  - **Publish → revalidate**: after commit, `cms.published` + a `cms/revalidate` job; `api-worker`'s
    `CmsJobsModule` POSTs `cmsCacheTagsFor(type, key)` to **every** address `CMS_REVALIDATE_URL`'s host resolves
    to, HMAC-signed with a timestamp (`@jeiger/contracts/cms-crypto`); unconfigured = no-op; any refusing pod fails
    the job. New `cms` queue claimed by `api-worker` in `values.yaml`.
  - **RBAC**: `permission.cms.read` (Auditor by derivation) and `permission.cms.manage`, held by no role
    explicitly (q725); §40's CMS nav node named the business-scoped `permission.marketing.manage` — now
    `permission.cms.read`. **Data rights**: `CmsDataModule` (store + `legal_acceptances` export/erase) in both
    `api-core` and `api-worker`. Domain events `cms.published`, `legal.accepted`. No new flag or config key.
  - **Found by the real database**: "allocate the version, then go live" violated `cms_documents_draft_check`
    (a CHECK is per statement) — publishing is now one statement (`publishNext`). **Found by mutation-checking**:
    the plain `Promise.all` race test passed with the row lock removed; a store that pauses between read and write
    now forces the overlap, and without the lock it produced three revisions.
  - **Also**: `chore(deps)` bullmq 6.3.9, @simplewebauthn/server 14.0.3 (same holds as P89); two inherited red
    gates fixed (`Completed_Tasks.md` formatting, an unused mobile import); `src/modules/cms` left the coverage
    exclusion list (it has code).

  **Files.** `packages/contracts/src/{cms.ts,cms-crypto.ts,feed.ts,domain-events.ts,rbac.ts,media.ts,config-keys.ts,
content-catalogs.ts,index.ts}`, `packages/contracts/package.json` (`./cms-crypto`), `packages/contracts/test/{cms,
media}.test.ts`; `packages/config/src/env.schema.ts`; `apps/api/src/modules/cms/**` (module, data module, jobs
  module, store, entities, document/read/acceptance services, announcer, feed provider, media owner and data-rights
  contributors, three controllers, DTOs, errors, constants, `revalidation/`, README),
  `apps/api/src/migrations/1789008000000-CreateCms.ts`, `1789008010000-CmsMediaOwner.ts`,
  `apps/api/src/{app.module.ts,api-worker.module.ts,infra/database/entity-registry.ts,infra/queue/queue.constants.ts}`,
  `apps/api/src/modules/feed/{feed-section.registry.ts,masonry.service.ts,masonry.controller.ts,dto/feed.dto.ts}`,
  `apps/api/vitest.config.ts`, `apps/api/.env.example`; tests `apps/api/test/modules/cms/*` (52),
  `test/integration/cms.integration.test.ts` (7), `test/{requires-sweep,admin-routes}.e2e.test.ts`,
  `test/coverage-exclusions.test.ts`, `test/quality/check-catalogues.snapshot.json`,
  `test/contract/openapi-surface.json`, `test/modules/feed/feed-section.registry.test.ts`; `apps/admin/src/lib/nav.ts`;
  `infra/helm/jeiger/values.yaml`; docs ADR-116, PRD §12 q725–q733, feature map §35, CLAUDE.md.

  **Verification.**
  - `pnpm format:check` ✓ · `pnpm lint` ✓ (13/13) · `pnpm typecheck` ✓ (13/13).
  - `pnpm test` (turbo, concurrency 1): config 68, contracts 2,471, ui 302, ui-native 324, game 49, business 303,
    web 563, admin 374, mobile 334 — all passed; api 8,550 passed, 12 failed = 11 in the **untracked**
    `test/quality/claude-md.test.ts` (someone's in-progress CLAUDE.md restructure, not this task) + 1
    `coverage-exclusions` (cms had code), fixed and re-run 6/6.
  - Mutation checks: announce moved inside the transaction → 3 failures; stale-version check removed → 1 failure;
    row lock removed → the race test fails with three revisions.
  - Integration (Testcontainers): `cms`, `migrations`, `media`, `masonry`, `account-erasure` — 5 files, 74 passed.
  - **Live walk** (`db:migrate` as `jeiger_api` + `db:seed`, `dist/main.js` + `dist/worker.js` with
    `CMS_REVALIDATE_URL=http://localhost:3099/api/revalidate` and a local receiver verifying with
    `verifyCmsRevalidation`): a member gets 403 on `/admin/cms`; an unpublished menu answers `version: null`; after
    publish anonymous sees `home, sign-in`, anonymous with `cf-ipcountry: GB` adds `uk`, a member sees
    `home, my-groups`; republishing unchanged → 409 `nothing_to_publish`; terms v1 (`requiresAcceptance`) →
    `needsAcceptance: true`, accept twice → one row (`t|terms|1|en|web`), `false` after; v2 without
    `requiresAcceptance` keeps it `false`, accepting v1 → 409 with `currentVersion: 2`, v1 still readable
    `superseded: true`, counts `v2: 0, v1: 1`, deleting the published doc → 409; audit rows create/publish/draft/
    publish. The receiver logged **seven signed, verified** pushes (`cms:nav:web`, `cms:legal:terms`); the first
    job failed on `::1` (receiver IPv4-only), retried, then reached both resolved addresses. A published band came
    back in `GET /feed/masonry?locale=es` (`masonry_home_v2` flipped on for the probe and restored). Walk documents
    unpublished and the MFA config row re-seeded afterwards.
