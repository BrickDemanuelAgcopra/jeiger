# ADR-090 — Business page upgrades, posts, the portfolio, branding and sponsors

**Status** Accepted · 2026-09-19 · P82 · TASK-082a
**References** PRD `PAGE-1` (touching `BIZ-5`, `BIZ-6`, `TAX-4`, `NOT-1`, `TS-1`, `TS-2`, `SOC-1`) ·
PDD §4 (`business`, `group`, `content`), §5.2, §6, §21 · feature map §7, §9, §25, §29, §31, §32, §38, §40 ·
ADR-026 (a listing is a directory entry; `business.highlight_keys` ships empty), ADR-027 (one URL rule, two
policies), ADR-058 (the P50 moderation shape), ADR-068 §2 (nothing needing a connection under a row lock),
ADR-087 (`ads.review_mode`, and why `ads.free` is the only "remove competitor ads" there is) ·
PRD §12 q503, q247, q541, q543, q544–q549

## Context

Feature map §25 is five rows and one PRD id: the things a business buys to improve its page (highlights,
"remove competitor ads", a custom CTA, a logo, a photo slideshow, a Verified License), the posts it
publishes (updates, promotions, seasonal notices, new products — with photos, a CTA, a schedule, an expiry,
feed reach and an email promotion), a portfolio of past work (albums, before/after, cost, timeline, a CTA,
"AI organization"), a group's branding (logo, header, name, description, website and social links) and its
sponsors (logo, name, URL, description, order, approval, URL policy, visibility).

Three of the five were partly built already. `highlights` shipped with P19 behind `@Requires('highlights')`
with `business.highlight_keys` ships-empty; a Verified License is `businesses.license_verified_at`, decided
by §30's workflow; `ads.free` has short-circuited every ad serve since P79; and P42 built four of the six
fields §25's branding row names. The rest — the logo, the CTA, the slideshow, every post, every album and
every sponsor — did not exist, and the three catalogued feature keys `branding`, `portfolio` and `sponsors`
gated nothing at all.

No document states a number here. Not how far ahead a post may be scheduled, not how long it may stay up,
not how many albums a listing may keep, not how many photos an album holds, not how many sponsors a page
shows.

## Decisions

### 1. `branding` is the key, and no key is invented

Feature map §29's entitlement matrix is the list `FEATURE_KEYS` was built from, and it names **none** of
logo, CTA or slideshow. The catalogued `branding` key — audience `['business', 'organizer']`, gating
nothing before now — is what turns them on: on a listing it is the logo, the custom call to action and the
photo slideshow; on a group it is the logo and the website. That the key carries *both* audiences is
exactly the shape §25 needs, because the same purchase means "brand your page" on a listing and on a group.

Adding `page.logo`, `page.cta` and `page.slideshow` would put three rows in the matrix that no document
asks for, which is the line CLAUDE.md draws at "never invent requirements". Whether §25's line items should
be separately sellable is **q544**.

`gates` on the two permissions stays **empty**, and that is not an oversight: PDD §6 step 5 gates only keys
whose plan audience is exactly `['business']` (`rbac.test.ts` asserts it), and `branding` and `sponsors`
are organizer-reachable. A key nothing gates passes step 5 for everyone, which is the right answer — who
may write is `@RequiresPermission`, whether the plan sells it is `@Requires`.

### 2. An upgrade is a rendering decision, asked on the owner's plan

`PageUpgradesService.upgradesFor(row)` asks `can('branding'|'highlights'|'portfolio')` with
`{ userId: ownerUserId, audience: 'business', roles, categoryIds, country }` and `consume: false` — the P80
`raqAllowed` pattern — and the public projection renders `logoMediaId`, `cta` and `slideshowMediaIds`
**only while `branding` holds**. A throw anywhere renders none of them and never takes the page down.

The columns are **never cleared** by a lapse. A plan that ends and is bought again brings the logo back
rather than asking a business to upload it twice, and that is what makes the entitlement a toggle rather
than a destructive switch.

Naming the audience is also why this works today at all: `EntitlementMatrixService.resolve` takes the
audience as a *parameter*, so the public page resolves the business Free-page plan whatever
`users.user_type` says. The **dashboard write** routes go through the guard, which reads the column, and
still deny `plan` until an administrator promotes the owner — **q543**, unchanged.

### 3. A custom CTA is a label, never a destination

q503 has already decided that a click goes to JEIGER. So a custom CTA names one of `BUSINESS_ACTIONS` —
the closed catalogue `BIZ-5` fixed — and supplies the wording; `save` and `share` are excluded because they
are the page's own chrome. It cannot carry a URL (a CHECK on the column says so), and `resolveCustomCta`
asks the same `resolveBusinessActions` the rest of the action row does, so a CTA naming an action this
listing cannot offer simply does not render.

**"Remove competitor ads" builds nothing.** `AD_PLACEMENTS` has no `business_page` entry, so there is no
competitor placement to remove; the perk is `ads.free`. q503 is extended with what P82 looked for and did
not find, and no placement is added.

### 4. A post is a lifecycle column and a review column

The `ad_campaigns` split: `status` is where the post is in its life (`draft`, `scheduled`, `published`,
`expired`, `removed`) and `review_status` is what a moderator said. One column carrying both would make
"approved" and "published" the same fact, and a post that was approved, published, expired and
re-scheduled would have to forget its review in order to move.

`business.post_review_mode` ships **`auto`**, where `ads.review_mode` ships `manual`. An advertisement is
placed on other people's surfaces; a post appears on the business's own page and in the inboxes of accounts
that chose to follow it, its photos already pass the `MED-1` pipeline, and a `remove_content` decision
takes one down. Shipping `manual` would put every daily special behind a queue nobody staffs — the feature
would be live and unusable. One config write is the other posture (**q547**).

A post carries **no `@Requires()`**: §29 sells no posts tier, so the gate is
`permission.marketing.manage` plus the `business_posts` flag (**q545**). Clearing is never gated at all — a
business whose plan lapsed must still be able to take its own content down.

### 5. One `settle`, two job names, and the instant in the key

Publishing and expiring both **move state**, so `business-post` is its own queue (the `costshare`
argument). Both delayed jobs and the sweep call one `settle`, which applies publish *then* expiry under one
lock: a post scheduled for noon and expiring at noon ends the same way whichever job ran first, and a lost
publish job means the sweep does both at once (the P47 rule).

The claim is **one conditional update in a CTE** —
`UPDATE … WHERE status = 'scheduled' AND publish_at IS NOT DISTINCT FROM $2 RETURNING id` — so a
redelivered job, a sweep racing the delayed job and two workers all reduce to "exactly one `UPDATE`
matched", and the announcement can only happen once. (Through `manager.query`, a bare `UPDATE … RETURNING`
hands back `[rows, affected]`; the CTE makes it a `SELECT` — P50.)

**The idempotency key carries the instant.** `QueueService.add` turns an `idempotencyKey` into BullMQ's
`jobId`, and BullMQ *silently ignores* an `add` whose `jobId` already exists. Keyed on the post alone,
moving `publish_at` would be a no-op with no error anywhere and the post would fire at the instant the
author had just changed. Keyed on both, a reschedule enqueues a second job and the first finds a row that
disagrees and does nothing. Removal of the old job is hygiene, not the guarantee.

A **sweep** exists here where cost-share expiry has none, and the reason is the failure mode: a lost expiry
leaves an event a human is waiting on, while a lost publish leaves a post **nobody is watching a screen
for**. It is bookkeeping — it calls the same `settle` — and its only other job is publishing a post an
administrator approved after its instant had already passed.

Two CHECKs were written the wrong way round and the integration suite refused them within a minute, which
is the argument for the suite: `(status = 'published') = (published_at IS NOT NULL)` refused an *expired*
post, which did go live and keeps the instant it did; and a window measured against `published_at` refused
a post whose publish job ran late. Both now read as they should.

### 6. Reach is a port, a keyset and one trigger per page

`business` has been a catalogued, unclaimed `FOLLOW_TARGET_TYPE` since P24, which the registry answers as a
refusal on every follow. P82 claims it, so a post has an audience: "may this person follow this listing" is
"is the listing published", the answer the media contributor already gives.

`FOLLOWER_AUDIENCE` is a **read port** on `modules/social`, not a registry — the business module must read
a list social owns rather than extend one. It is **keyset** rather than offset, because an offset page over
a table being written skips somebody and shows somebody else twice; and it **throws** on a failed read,
because a promotion that silently reached nobody and recorded itself as done is worse than one that
retries.

Fan-out is **one trigger per page**, not per recipient. P60's rule is about a message whose *sentence*
differs per recipient; a post promotion says the same thing to everyone, so the governing precedent is
`EventService.announce`. The idempotency key carries the **page index**, not the cursor, which shifts
between attempts.

**Nothing is emailed yet, and the log says so.** q247 — the engine sends email and SMS only to addresses
the *trigger* supplies — means a `{ userId }` recipient gets push and inbox and the dispatcher writes a
`no_address` refusal for the email. The channel is catalogued anyway, so the day q247 is answered this
needs no deploy. The deep link is `BUSINESS_POST_DEEP_LINK_TEMPLATE`, a real path with the ids in it: the
first draft used `{{postPath}}`, a variable holding a URL, which is **q541's exact failure mode** and which
`seed-and-dto.test.ts` caught.

### 7. Moderation drops two thirds of the P50 shape, on purpose

P50's "report with a second reader" is three parts: file with trust, keep your own queue row, consume
`trust.action remove_content`. The second reader there is the *organizer* — a party distinct from both the
reporter and the platform. Here **the author is the business**, so a report queue on its own console would
be handing the accused the complaints.

So: reports go through `POST /reports` like every other client report, the case is Trust & Safety's, and
this module keeps only `BusinessPageEnforcementListener`. There is no `business_post_reports` table.

`CASE_ENTITY_TYPES` gained `business_post` and `portfolio_album`, which feature map §31 row 1 does not list
— it is forced, because `trust.action`'s `targetType` is a `CaseEntityType` and without an entry Trust &
Safety cannot *name* either in a removal. The alternative the documents allow is "readers report the
business, not the post", which loses per-row removal on the one surface a business writes freely
(**q548**). The widening is its own migration that drops and re-adds both constraints from the live
catalogue (P75), with the snapshot updated beside it.

### 8. A sponsor ships pending; a group's logo does not

A sponsor is a logo and a link on a page **other people's members** read, so it ships `pending` and shows
nobody until an administrator approves it — and editing the name, the logo or the link puts an approved row
back in the queue, because otherwise anybody running a group could swap an approved logo for an unapproved
one. A business post, appearing on its author's own page, needs no such thing.

`network` is catalogued in `SPONSOR_SCOPES` and **unreachable**: `NET-1` is P2 and the API has no network
concept, so nothing creates one until TASK-101. Catalogued rather than omitted, because the alternative is
widening a CHECK on a long-lived database later. `global` is admin-only.

The sponsor link and a group's website go through `isProductUrlAllowed` — one URL implementation, ADR-027's
argument — against their own `sponsor.url_policy` row, because *which hosts* are unwelcome on a sponsor
strip is a different editorial decision from which are unwelcome on a product card.

### 9. "AI organization" ships never-asked

`business.portfolio_ai_prompt_key` is `null`, so `PortfolioAiService` returns "unavailable" without
touching `AI_ENGINE` — the P71 posture, and the honest state of a row §25 describes in two words that no
document specifies. It **proposes** an order and never applies one; an answer that is not a permutation of
the albums it was shown is ignored, because a partial order would hide an album. Captions and titles are
sent; photos are not, because `AI_ENGINE` has no vision method (**q549**).

### 10. Every number is a config row, and the two lists ship empty

`business.post_max_schedule_days` (90), `post_max_live_days` (365), `posts_max_live` (50),
`post_sweep_cron`, `post_promotion_page_size` (200), `post_promotion_max_recipients` (10 000),
`portfolio_max_albums` (50), `portfolio_max_items_per_album` (30), `sponsor.max_per_scope` (20). Every one
is an ADR-090 working value and says which way it errs (**q547**).

`business.portfolio_labels` ships **empty**, the `business.highlight_keys` posture: the column, the editor
and the validation are real, and nothing is selectable until an administrator writes the vocabulary.

## Consequences

- The three page columns are written by `permission.business.edit` and the posts and portfolio by
  `permission.marketing.manage`, matching §38's ladder — which means the media owner contributor's
  `canManage` is still `permission.business.edit`, so a Marketing-only team member cannot yet upload the
  photo they then attach. Recorded as **q546** beside the feed question.
- `BusinessPostJobsModule` is imported by `api-worker` alone and imports **nothing**: `BusinessModule` is
  `@Global()` and exports the two services it needs, so importing `forRoot(...)` there would key a second
  dynamic module on different metadata and build the whole business graph twice (P64).
- `AdminSponsorsController` lives in `modules/group`, because `sponsors` is that module's table.
  `composition-roots.test.ts` refused it in the business module, which is what that suite is for.
- Eight integration suites that hand-list migrations and map `BusinessRow` or `GroupRow` needed the two new
  column migrations — the P69 rule, again, and the reason `CreateGroupBranding` is its own file (P67).
- Nothing renders any of this yet. TASK-082b is the surfaces.

### What TASK-082b found when it built them

Four of these decisions were right and unreachable, which is its own lesson: **a design that nothing
exercises is a design nobody has checked.**

- **Two of the dashboard's reads were dead.** `GET /businesses/:businessId/posts` and `…/portfolio` are
  shadowed by the `@Public()` `:idOrSlug` routes on `BusinessesController`, which is registered first, and
  Nest does not fall through. They answered 200 with the *visitor's* projection. They moved to
  `page/posts` and `page/portfolio`, and `test/route-shadowing.e2e.test.ts` holds every GET pair in the
  shipped router to a list (PRD §12 q550).
- **The `business_posts` flag was read by nobody** — §4 above says it is half the gate and no code asked
  it, so the capability was on for anyone holding the permission. `BusinessPostService.flagOn` asks it
  now (q553).
- **`business_posts_tombstone_check` refused a title-only post**, because it was written as an
  equivalence (q551) — the third CHECK in this feature to be written that way.
- **`update` did not honour its own DTO's "an instant already past publishes now"** (q552).

And one thing §8 did not think through: a group's logo has to be one of the group's own photos, and
`apps/business` has no group gallery screen — so until TASK-082b put an uploader on the Branding and
Sponsors screens, the picker had nothing to pick (q554).
