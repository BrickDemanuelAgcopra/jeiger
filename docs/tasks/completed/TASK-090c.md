- [x] TASK-090c · 2026-09-26 · PRD CMS-1 · Feature map §35, §40 (`CMS ├ Homepage … Localization`, Notifications ▸
      Campaigns) · CMS — `apps/admin` consoles. One table (`lib/cms-consoles.ts`) maps §40's eight CMS children and
      Campaigns onto the six document types (q736: Homepage/Featured Content split `home_section` by kind, Landing
      Pages/Help/FAQ split `page`, Localization a coverage view); each node draws a list (status filter, kind, live
      version, draft differs, languages; Legal adds acceptance counts per version), a "new" form (closed keys offer only
      the unwritten ones) and a document page: an editor per body schema (language tabs, typed blocks, band items,
      menu items with the seven-dimension visibility rule, schedules in UTC, pictures from the document's gallery with
      an uploader), Save / Save and publish / Unpublish / Delete, revisions with view and restore. 422s map per row.
      Read-only (disabled) without `permission.cms.manage`. Email/push campaigns named as TASK-090d/q731 on the
      Campaigns page.

  **API.** `GET /admin/cms/documents?kind=` (repeatable; `draft_json->>'kind'`) and `kind` on every summary
  (`cmsBodyKind`, `CMS_DOCUMENT_KINDS`); `CmsLinkSchema`'s union error now names both allowed forms (was zod's
  "Invalid input", q739).

  **Files.** `packages/contracts/src/cms.ts`; `apps/api/src/modules/cms/{admin-cms.controller,cms.dto,cms.store,
cms-document.service}.ts`, `apps/api/test/{modules/cms/cms-document.service.test.ts,modules/cms/support/cms-fakes.ts,
integration/cms.integration.test.ts,contract/openapi-surface.json}`; `apps/admin/src/{lib/cms-consoles.ts,
lib/cms-editing.ts,lib/server/cms.ts,lib/server/api-client.ts (rawBody),lib/nav.ts,actions/cms.actions.ts,
app/api/media/route.ts,components/cms/*,app/(admin)/cms/**,app/(admin)/notifications/campaigns/**}`,
  `apps/admin/test/unit/{cms-consoles,cms-editing,nav,server-boundary}.test.ts`, `apps/admin/e2e/{cms,a11y}.spec.ts`;
  PRD §12 q736–q739, ADR-116 addendum, feature map §40 note, CLAUDE.md pattern.

  **Verification.**
  - `apps/admin` unit: 406 tests green (13 + 9 new: kind splits both ways against the contracts, §40 children, each
    starter body parses and passes `cmsMissingLocale`, language add/remove over every type, UTC conversion — which
    found that `utcInputToIso('not a date')` returned a date; fixed). API CMS unit 52 green; `cms.integration`
    8/8 against PostgreSQL (the `kind` filter is `draft_json->>'kind'`, proved on the real database).
  - OpenAPI digest regenerated: one line, `query:kind?:string[]` on `/admin/cms/documents`.
  - **Browser, live `api-core` + standalone admin**: `e2e/cms.spec.ts` **7/7 Chromium and 7/7 WebKit** — a Help/FAQ
    page created, a PNG uploaded through the new BFF, FAQ and image blocks, published and read back through
    `GET /cms/pages/:slug` (kind, version 1, block types); a French-only SEO entry's publish refused by the API's
    `missing_default_locale` and shown on `locales`; a `javascript:` link refused under its block with the text kept;
    a mobile menu item with `audience: signed_in` absent from `GET /cms/navigation/mobile` signed out and present
    signed in; an announcement live in `GET /cms/announcements` then gone after Unpublish; the Read-only Auditor
    offered no control; the BFF refusing owner type `business` (400) and a missing CSRF header (403); axe (WCAG 2.1
    AA) clean on a populated editor; link check over every CMS screen — **mutation-checked** with a planted
    `/cms/not-a-node`, which answers **200** and was caught by its "No such screen" heading. `a11y.spec` with the
    eleven new CMS screens and `readonly`/`csp` specs: 17 + 13 passed.
  - `pnpm lint`, `pnpm typecheck` green; `pnpm test`: every package green except `apps/api`'s
    `test/quality/claude-md.test.ts` (11 failures), the **untracked** file from the in-progress `.claude/rules`
    split that was in the tree before this task; the other 457 api files pass.
  - Seen, not changed: local MinIO answers 403 for `media-public`, so a console preview of an approved picture is a
    broken image locally (the API's URL is right); a staging CDN serves it.
