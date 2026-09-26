# ADR-116 — The CMS: one document model, visibility as data, a revalidation push

- **Status:** Accepted
- **Date:** 2026-09-25
- **Task:** P90 · TASK-090a
- **Refs:** PRD `CMS-1` · PDD §4 (`cms`) · feature map §6 ("CMS hero & sections"), §35, §40
  (`CMS ├ Homepage … Localization`, Notifications ▸ Campaigns) · ADR-030 §9 (the
  `FeedSectionRegistry` seam) · ADR-054 (bearer tokens) · PRD §12 questions 700, 725–733

## Context

`modules/cms` was an empty scaffold. Feature map §35 gives it six rows — homepage
editorial, landing and help pages, legal documents and SEO, content-catalogue localisation,
a navigation manager with "role/plan/country/flag visibility", and announcements and seasonal
campaigns — and P90's acceptance is "publish → cache revalidated; nav visibility rules; legal
acceptance recorded". Three seams were already waiting: `FeedSectionRegistry` (P23, empty
`sections`), the deliberately shapeless `FeedSectionSchema`, and §40's CMS node. Two rows
were already built elsewhere: the content catalogues are `taxonomy/catalogs`, localised per
row since P18, and the masonry rules are `/admin/feed/rules` (HOME-7).

## Decision

### 1. One document model

Every thing an editor writes has the same life — a **draft** only the console sees, a
**publish** that freezes it into a numbered **revision**, and a **live** body every surface
reads — so it is one table, `cms_documents(type, key, draft_json, published_json, …)`, unique
on `(type, key)`, with six types (`page`, `legal`, `home_section`, `nav_menu`,
`announcement`, `seo`) whose bodies are `.strict()` zod schemas in `@jeiger/contracts`
(`CMS_BODY_SCHEMAS`). Editing never touches what is live. `cms_document_revisions` is
**append-only by trigger** (`admin_audit`'s arrangement), because a legal version somebody
accepted must keep saying what they accepted; a document with revisions cannot be deleted,
only unpublished.

The revision number is a sequence on the parent (`version_seq`) and **publishing is one
statement** (`publishNext`) that bumps it and goes live together: `status = 'draft'` ⇔
`version_seq = 0` is a CHECK, and CHECKs are evaluated per statement, so "allocate, then go
live" was refused by the real database the first time the integration suite ran — a fake
store never would have. A publish locks the row, and a test that **forces three publishes
to overlap** (a store that pauses between the read and the write) proves one revision
results; without the lock it produced three.

A publish refuses a draft that no longer parses, one missing the platform's default language
anywhere (so the fallback always answers), and one identical to what is live (a second
revision nobody could tell from the first — for a legal document, a second request to accept
the same text).

### 2. Blocks, not HTML; paths or `https:`

A page is a list of typed blocks — heading, paragraph, list, link, image, FAQ, call to action
— and every field is text. There is no HTML anywhere in the model, so no surface needs
`dangerouslySetInnerHTML` or a sanitiser. A link is a same-origin path (the
`DeepLinkTemplateSchema` rule) or an `https:` URL; a home-page band is path-only, the rule
`FeedSections` already enforced.

### 3. Visibility is data, decided by one pure function

§35's "logged-out/member/organizer/Pro menus" are **rules on items**, not four menus and never
a plan name in code (PRD §12 q733). `CmsVisibility` names an audience, user types, role keys
(the RBAC catalogue), plan **ids**, countries, flag keys and platforms; `cmsVisibleTo` is the
flag-targeting rule — AND across dimensions, OR within one, empty constrains nothing, **a
dimension the viewer cannot answer does not match** — except that a list of flags is a list
of preconditions and all must be on. It is property-tested against a reference written out
dimension by dimension. The viewer's facts come from the server (session, entitlement matrix,
edge country, flag evaluator); plans and flags are resolved **only when a rule asks**, and a
failure to resolve them hides the gated items rather than showing them.

### 4. Publish → revalidate is a signed push to every pod

After a publish or unpublish **commits**, `CmsAnnouncer` publishes `cms.published` and
enqueues `cms/revalidate` with `cmsCacheTagsFor(type, key)` — one function the web's reads
will tag with, so sender and receiver cannot spell a tag two ways. `api-worker` resolves
`CMS_REVALIDATE_URL`'s host to **every** address (a headless Service answers one per pod —
Next keeps `"use cache"` in each server's memory, so telling one pod is telling nobody) and
POSTs `{tags}` to each, keeping the name as the Host header, signed
`t=…,v1=HMAC-SHA256(secret, "t.body")` (`@jeiger/contracts/cms-crypto`, a subpath so the
browser barrel never pulls `node:crypto`). A pod that does not answer fails the job and it
retries; dropping a tag twice is harmless. Both env values are optional and **unset means no
push**: a published change then reaches readers when the web's `cacheLife` expires. The
receiver, the headless Service and its NetworkPolicy are TASK-090b (q732).

### 5. Legal acceptance is a row, and informs rather than blocks

`legal_acceptances(user, kind, version, locale, platform, accepted_at)`, unique on the
first three — accepting twice is one row, announced once (`legal.accepted`). Only the
**current** version can be accepted, checked under a **shared** lock on the document so it
cannot race a publish while ten thousand acceptances of new terms do not queue behind one
another; a stale version is `409 version_not_current` with the live one. A version marked
`requiresAcceptance` is what asks everybody again (`legalNeedsAcceptance`), so a typo fix
does not. No address or device is stored. Whether an account that has not accepted may keep
using the API is not stated anywhere, so nothing blocks: `GET /me/legal` answers
`needsAcceptance` and a surface asks (q728). Erasure deletes the rows (q727). One document
per kind, globally, with per-locale text (q726).

### 6. The home page's bands

`CmsFeedSectionsProvider` registers into `FeedSectionRegistry`: live bands whose window covers
now and whose region is the reader's or `global`. `FeedSectionSchema` gained `kind` (§35's
vocabulary — how a surface draws the band) and `items`, each **editor-written** (q729): the
CMS fetches nothing about a featured business, because live resolution would make every home
page a fan-out into five modules. Images go through `MEDIA_CARDS` (approved only); `cms` is a
new public media owner type (q730). A band carries no visibility rule — the registry tells a
provider the region and language only, which is what keeps the home page cacheable (ADR-030 §9).

### 7. Who edits it

`permission.cms.read` (non-mutating, so the Read-only Auditor sees the console) and
`permission.cms.manage`, held by no role explicitly — §35's column is "Super Admin" and names
no desk (q725). §40's CMS node had named the **business**-scoped `permission.marketing.manage`
since P31, which no operator can hold at the internal scope: it is now `permission.cms.read`.

## Consequences

- No new flag and no new config key: the shipped state is "nothing published", which shows
  nothing and changes no page.
- Email and push campaigns are **not** built: there is no marketing notification family and
  no marketing opt-in, and a message to every account belongs behind both (q731, q700). The
  in-app half of §35 row 6 — announcements and seasonal windows — is built.
- The module is split along deployables: `CmsDataModule` (store and the erasure contributor)
  is in both roots, `CmsModule` in `api-core` (it imports `FeedModule`), `CmsJobsModule` in
  `api-worker`.
- Rendering (`"use cache"` + the receiver), the consoles, and campaigns are TASK-090b/c/d.

## Addendum — P90b · TASK-090b: rendering and the receiver (2026-09-25)

- **The receiver** is `apps/web`'s `POST /api/revalidate`: 503 with no `CMS_REVALIDATE_SECRET` (unset is
  "takes no pushes", never "takes unsigned ones"), a bounded body, `verifyCmsRevalidation` over the exact
  bytes, `CmsRevalidationRequestSchema` (so even a valid signature can expire only `cms:` tags), then
  `revalidateTag(tag, { expire: 0 })` — immediate rather than stale-while-revalidate, because the next
  reader of a legal text may be about to accept it. It declares no `runtime`: Node is the default, and
  `next build` refuses the export under `cacheComponents`.
- **Cached vs per viewer.** Pages, legal documents, SEO and the **signed-out** menus are `"use cache"`
  scopes tagged from `cmsCacheTag`; the signed-out menu is keyed on the edge's `cf-ipcountry`, read
  outside the scope and forwarded as that header, because an item may be country-gated. A signed-in
  menu, the announcements and `/me/legal` are per request (React `cache`), never `"use cache"`.
- **Fallbacks.** A menu with `version: null` (never published) or that cannot be read draws the built-in
  links; the built-in footer is the copyright line alone. The home page's bands are drawn by kind from
  `GET /feed/masonry` (q735 records what is not drawn). CMS pages live at `/p/:slug` (q734).
- **Infra.** A headless `web-consumer-pods` Service (`headless: true` in `values.yaml`) and
  `CMS_REVALIDATE_URL` derived from it for `api-worker`; `CMS_REVALIDATE_SECRET` in both deployables'
  Secrets. No NetworkPolicy was added: `allow-intra-namespace` already admits the traffic (q732).
- **Proved** by `e2e/cms.spec.ts` against a live `api-core`, `api-worker` and the standalone server, and
  mutation-checked: with the worker stopped, the second revision never reaches the page.

## Addendum — P90c · TASK-090c: the consoles (2026-09-26)

- **One table, three screens.** `apps/admin/src/lib/cms-consoles.ts` maps §40's CMS children and
  Notifications ▸ Campaigns onto the six types (q736): Homepage and Featured Content split
  `home_section` by kind, Landing Pages and Help/FAQ split `page`, Localization is a coverage view.
  Every node draws the same list, "new" and document screens with its own row; a test holds the
  splits to `CMS_HOME_SECTION_KINDS`/`CMS_PAGE_KINDS` in both directions and to §40.
- **A narrow read added on the owner.** `GET /admin/cms/documents?kind=…` (repeatable, the draft's
  `kind`, `draft_json->>'kind'`) and `kind` on every summary (`cmsBodyKind`), so a node pages through
  its own rows rather than filtering a page of someone else's.
- **An editor per body schema.** The body is React state posted whole as JSON; the action parses it
  with `CMS_BODY_SCHEMAS` before the API does. A save's `draft.<path>` and a publish's
  `missing_default_locale` `<path>` both reduce to body paths (`cmsBodyPath`) and land on the control
  or row that holds them, with a list above the buttons so an error on a closed language tab is still
  seen. A draft that no longer parses opens as JSON with the reasons. Publish saves unsaved changes
  first (q739). Visibility rules offer roles and flags from their catalogues and plans by id.
- **The console uploads, for the CMS only** (q737): `POST /api/media` forwards a multipart body
  untouched for owner type `cms` and nothing else; pictures are chosen from the document's gallery.
- **Read-only for the auditor.** Pages ask `permission.cms.read`; every form is drawn only for
  `permission.cms.manage`, and the editor renders disabled otherwise.
- **Proved** by `apps/admin/e2e/cms.spec.ts` (Chromium and WebKit) against a live `api-core`: a page
  published and read back through `GET /cms/pages/:slug`; the API's 422 and a row's schema error on
  their rows; a menu item's `signed_in` rule checked through `GET /cms/navigation/mobile` signed out
  and signed in; an announcement live then down through `GET /cms/announcements`; the auditor offered
  no control; the upload BFF refusing another owner type and a missing CSRF header; axe on a populated
  editor; and a link check over every CMS screen (q738), mutation-checked.
