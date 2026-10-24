- [x] TASK-090b · 2026-09-25 · PRD CMS-1 · Feature map §35 (rows 1, 2, 3, 5, 6) · CMS — `apps/web` rendering and the
      revalidation receiver, plus the chart's headless Service and secrets.

  **What was built.**
  - **The receiver** `apps/web/src/app/api/revalidate/route.ts`: 503 without `CMS_REVALIDATE_SECRET` (unset refuses,
    never accepts unsigned), a 16 KiB body bound, `verifyCmsRevalidation` over the raw bytes (401), then
    `CmsRevalidationRequestSchema` (400 for any tag without `cms:`), then `revalidateTag(tag, { expire: 0 })` per
    distinct tag. `CMS_REVALIDATE_SECRET` joins `consumerEnvSchema` (read by `cmsRevalidateSecret()`).
  - **The reads** `lib/server/cms.ts`: `"use cache"` + `cacheTag(cmsCacheTag.*)` for pages (`hours`), legal documents
    and versions (`hours`), SEO (`hours`) and the **signed-out** menus (`minutes`, keyed on the edge's
    `cf-ipcountry`, forwarded as that header); a signed-in menu, announcements and `/me/legal` per request (React
    `cache`). 404 → `null` (cached); any other failure throws out of the scope. A menu never published or unreadable
    → the built-in one.
  - **Pages**: `/p/:slug`, `/legal/:kind`, `/legal/:kind/versions/:v` (public prefixes), blocks through React
    (`CmsBlocks`; `cms` images via `cachedImage` + `drawableUnasked`), `generateMetadata` from the SEO fields
    (`cmsMetadata`), and `/` + `/search` metadata from their `seo` entries (search stays `noindex`).
  - **Chrome** (`(consumer)/layout.tsx`, `components/cms/*`): the header draws `web`, the new footer draws `footer`
    (built-in: the copyright line), the announcements banner (dismissal in `localStorage` keyed on `key`+`version`
    through `definePreference`), and the consent prompt from `needsAcceptance` → `acceptLegalDocument`
    (`POST /me/legal/acceptances`, `platform: 'web'`, 409 → "a newer version was published", success `refresh()`).
  - **Home bands**: `FeedSections` draws each §35 kind through `cmsBandLayout` (hero, heading, banner, cards,
    quotations) with its items; path-only links enforced (`isSafeCmsPath`).
  - **Infra**: `service.yaml` renders `<name>-pods` (`clusterIP: None`) for a deployable with `headless: true`
    (web-consumer); `_helpers.tpl` derives `CMS_REVALIDATE_URL` for `api-worker` from it; `CMS_REVALIDATE_SECRET` is a
    secretKey of both; `fleet-secrets.sh` derives one shared rehearsal value; `SECRETS.md` says it must match.
    **No NetworkPolicy added** — `allow-intra-namespace` already admits pod→pod in `prod`/`staging`; a
    `helm-chart.test.ts` case pins that. The snapshots also pick up P90a's `cms` KEDA trigger, which P90a had not
    re-rendered.
  - Docs: ADR-116 addendum; PRD §12 q732 (built), **q734** (the phone claims `/p/*` with no CMS screen), **q735**
    (bands only through the masonry: none while `masonry_home_v2` is off, none after position 0); feature map §35;
    `apps/web/README.md` CMS section; `modules/cms/README.md`; `.env.example` for both apps (locally `127.0.0.1`,
    since the worker posts to every resolved address and the standalone server binds IPv4); CLAUDE.md pattern.

  **Files.** `apps/web/src/app/api/revalidate/route.ts`, `src/lib/server/{cms,cms-metadata,env}.ts`,
  `src/lib/cms-view.ts`, `src/lib/routes.ts`, `src/actions/legal.actions.ts`, `src/components/cms/{cms-link,
cms-blocks,cms-nav,announcement-banners,legal-consent,legal-document,site-chrome}.tsx`,
  `src/components/feed/feed-sections.tsx`, `src/app/(consumer)/{layout,page}.tsx`, `…/search/page.tsx`,
  `…/p/[slug]/page.tsx`, `…/legal/[kind]/page.tsx`, `…/legal/[kind]/versions/[version]/page.tsx`,
  `messages/{en,es}.json`, `.env.example`; `test/unit/cms-{revalidate,reads,view,components}.test.ts(x)`;
  `e2e/cms.spec.ts`, `e2e/support/{cms,fixtures}.ts`; `packages/config/src/env.schema.ts`;
  `infra/helm/jeiger/{values.yaml,templates/service.yaml,templates/_helpers.tpl,docs/SECRETS.md,snapshots/*}`,
  `infra/release/local/fleet-secrets.sh`; `apps/api/test/infra/helm-chart.test.ts`, `apps/api/.env.example`,
  `apps/api/src/modules/cms/README.md`; docs above.

  **Verification.**
  - `apps/web` unit: **58 files / 647 tests** green, 4 new files (receiver ×17 — every document type's tags from the
    real `cmsCacheTagsFor`, signed by the real `signCmsRevalidation`; reads pin each cached read's tag and that no
    cached read carries a session; view rules; components). **Mutation-checked**: disabling the signature check
    fails 5 receiver tests. `test:bundle` green after the build (no `CMS_REVALIDATE_SECRET` in `.next/static`).
  - `helm-chart.test.ts`: 63 green incl. 6 new (headless Service, URL, shared key, intra-namespace policy);
    `verify.sh --update` lint + render clean for staging and prod. `@jeiger/config` tests 68 green.
  - **Browser, live `api-core` + `api-worker` + standalone web**: `e2e/cms.spec.ts` **6/6** (Chromium and WebKit) —
    the second revision of a page reached the page within seconds, menu items appeared/disappeared by flag (on/off),
    role (`super_admin`) and country (`cf-ipcountry: CA` vs none), and the accepted terms version is a
    `legal_acceptances` row with `platform = 'web'`. **Mutation-checked**: with `api-worker` stopped the second
    revision never arrived (1 failed, "the push never arrived"). The worker logged `revalidated cms:page:…,
cms:pages`, `cms:nav:web`, `cms:legal:terms` per publish; the shared singletons were unpublished afterwards and
    the built-in header was back.
  - Full Chromium suite: **177 passed**, 6 skipped, 4 failed — `events` (Date Event, Radix), `invitations` and
    `meetup-journey` (P57 pilot leftovers in the local DB), the three recorded as failing locally since P83d/P86c;
    and `qa.spec`'s sign-up, a `THROTTLE_BUCKETS.auth` 429 at minute 19 that **passes alone**.
  - `pnpm format:check`, `pnpm lint`, `pnpm typecheck` green. `pnpm test`: every package green except `apps/api`
    (8553 passed, 11 failed): `production-mode.e2e.test.ts` timed its boot hook out under the parallel turbo run and
    **passes alone** (`--no-file-parallelism`, 4/4); the other ten are `test/quality/claude-md.test.ts`, an
    **untracked** file from the in-progress `.claude/rules` split that was in the tree before this task (it asserts
    a ≤250-line root CLAUDE.md), not part of this change.
