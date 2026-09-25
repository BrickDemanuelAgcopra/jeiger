# `cms` module

**PRD areas:** `CMS-1` · **Implemented by:** P90 · TASK-090a (API) · **Decision:** ADR-116 ·
**Source of truth:** PDD §4, feature map §35

Pages, legal documents, the home page's bands, navigation menus, in-app announcements and
per-path SEO — one document model with drafts, numbered revisions and a live body.

## What is here

| Piece                                                                                                                    | File                                                    |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Public reads (`/cms/pages`, `/cms/legal/:kind[/versions/:v]`, `/cms/navigation/:menu`, `/cms/announcements`, `/cms/seo`) | `cms.controller.ts`, `cms-read.service.ts`              |
| An account's legal standing and acceptances (`/me/legal`)                                                                | `me-legal.controller.ts`, `legal-acceptance.service.ts` |
| The console (`/admin/cms/*`: documents, drafts, publish, unpublish, restore, delete, acceptance counts)                  | `admin-cms.controller.ts`, `cms-document.service.ts`    |
| The home page's bands (`FeedSectionRegistry` provider)                                                                   | `cms-feed-sections.provider.ts`                         |
| `cms` media ownership (`MediaOwnerRegistry`)                                                                             | `cms-media-owner.contributor.ts`                        |
| Erasure/export of acceptances (`DataRightsRegistry`)                                                                     | `cms-data-rights.contributor.ts` (in `CmsDataModule`)   |
| After-commit announcements and the revalidation enqueue                                                                  | `cms.announcer.ts`                                      |
| The revalidation push to every web pod (`api-worker`)                                                                    | `cms-jobs.module.ts`, `revalidation/`                   |

The body schemas, the visibility rule (`cmsVisibleTo`), locale fallback, cache tags and wire
shapes are `@jeiger/contracts`' `cms.ts`; the signature is `@jeiger/contracts/cms-crypto`.

## Rules that hold here

- **Only a publish or an unpublish changes what a reader sees**, and both announce and
  revalidate **after commit** (a rolled-back publish announces nothing).
- **Publishing is one statement** (`CmsStore.publishNext`) — a draft has no version, and a
  CHECK is evaluated per statement.
- **Revisions are append-only** (trigger), and a document that was ever published cannot be
  deleted.
- **No HTML**: bodies are typed blocks; every string is text.
- **Visibility is decided from server-established facts**, and plans and flags are resolved
  only when a rule asks; a failure hides the gated item.
- **Only the current legal version can be accepted**, under a shared lock; accepting twice is
  one row. Nothing blocks an account that has not accepted (PRD §12 q728).

## Deployables

`CmsModule` (controllers, feed provider, media owner) is in `api-core`; `CmsDataModule` (store,
erasure contributor) is in `api-core` **and** `api-worker`; `CmsJobsModule` (the `cms` queue's
processor) is in `api-worker` only.

## Not here

The content catalogues (`taxonomy/catalogs`, localised per row) and the masonry rules
(`/admin/feed/rules`) are §35 rows built earlier. Email and push campaigns (q731) and the consoles
are TASK-090d/c. Rendering and the push's receiver are `apps/web` (P90b: `lib/server/cms.ts`,
`app/api/revalidate/route.ts`).
