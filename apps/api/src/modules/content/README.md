# `content` module

**PRD areas:** `REV-*, MED-*, COL-*, QA-*` · **Implemented by:** P17 (media), P22 (collections, reviews) ·
**Source of truth:** PDD §4 · **Decisions:** [ADR-024](../../../../../docs/adr/ADR-024-media-pipeline-and-moderation.md),
[ADR-029](../../../../../docs/adr/ADR-029-collections-and-reviews.md),
[ADR-101](../../../../../docs/adr/ADR-101-review-recommendation-and-recognition.md)

Reviews, ratings, media moderation pipeline, collections/wishlists, Q&A, posts, portfolio.

## Status

**P17 opened this module with the media pipeline (`MED-1`); P22 added collections
(`COL-1`) and reviews (`REV-1`); P85a bound the detectors `MED-1`'s second
sentence names; P85c built `REV-2`'s recommendation and `REV-3`'s recognition
engine.** Three of PDD §4's four areas. `QA-*` is P83's and `COL-2`'s gift
registry is P76's. Every P85c surface — the moderation queue's recommendation
panel, Review of the Day on a page, `Users ▸ Elite/Recognitions` — is
TASK-085e's; the API answers all three today and nothing renders them.

## What this module exports, and nothing else

Seven things, every one a registry or a narrow port — never a store, never a
service. A module that wants to _attach media_, _write a review_ or _edit a
collection_ does it over HTTP.

| Export                    | Asked by                                            | Answers                                               |
| ------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| `MediaOwnerRegistry`      | the module that owns a gallery                      | who may upload, who may look                          |
| `MEDIA_LOOKUP`            | P18, P20, and this module's reviews                 | how many media an entity has, and which ids           |
| `ContentSubjectRegistry`  | the module that owns a reviewable or savable entity | is it visible, may this person act as its owner       |
| `REVIEW_AGGREGATE_LOOKUP` | P21's search contributors                           | the rating a card shows, threshold already applied    |
| `REVIEW_EXCERPTS`         | P84b's business digest                              | published review text, with **no author in any form** |
| `CONTENT_QUICK_ACTIONS`   | P20's masonry card actions                          | save this, rate this                                  |
| `MEDIA_PIXELS`            | P84c's Best Photo, P85's detectors                  | one derived image variant's **bytes**, for a model    |

**`MEDIA_PIXELS` is bytes, not a URL, and a variant, not the original** (P84c, ADR-098). A signed
URL handed to a _vendor_ would make the vendor fetch the object — turning a short-TTL bearer link
for a private photograph into something a third party holds, retries, logs and may cache — and
`media.public_owner_types` refuses `profile` precisely so these are never reachable without one of
our signatures. It never hands over `original_key`: the pipeline strips EXIF on re-encode, so the
original of a profile photograph may still carry the GPS fix of somebody's home. It filters to the
owner the caller named, and a `rejected` item is absent, because reading moderation's removal back
to a third party would undo it.

---

## The one rule the upload path exists to enforce

> **Nothing that was uploaded is ever served, and nothing is served before it has
> been moderated.**

Everything below follows from that. The order of operations in
`MediaService.ingest` is the whole story, and it is deliberate — read that file's
header before changing any of it.

1. **Authorise first.** `MediaOwnerRegistry` answers whether this principal may
   attach media to this entity. No bytes are read, hashed, decoded or stored
   before that answer.
2. **Count against the per-entity limit** (`media.max_images_per_entity`,
   `media.max_videos_per_entity`).
3. **Sniff the magic bytes** — never the filename, never the declared
   `Content-Type`.
4. **Check the config size limit** for whichever kind the bytes turned out to be.
5. **Re-encode** (image) or **accept and enqueue** (video).
6. **Store** the original privately, then the variants.
7. **Moderate, then persist** — the row is written with the verdict already in
   it, so no unmoderated item exists in the table at any point.
8. **Publish to the CDN** only if approved _and_ the owner type is public.

---

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through the five
  exports listed above, over HTTP, or through the `media.updated`,
  `media.reported`, `review.created` and `collection.updated` events. **Nothing
  outside this folder reads `media`, `media_reports`, `collections`,
  `collection_*`, `reviews` or `review_*`.**
- `ContentModule` is `@Global()` for two reasons and both are registries:
  `MediaOwnerRegistry` and `ContentSubjectRegistry`. Every module owning an
  entity with a gallery, or a reviewable one, has to register into them, and the
  alternative is each of them importing this module.
- Product rules are `media.*`, `upload.*`, `review.*`, `collection.*` and
  `moderation.media_review_required` in the `config` table (PDD §21), never
  constants here. The exceptions are in `media.constants.ts` and the _schema_
  ceilings in `@jeiger/contracts` (`RATING_CEILING`, `COLLECTION_NAME_CEILING`,
  …) — an operator's limit lives in config, the bound a payload may never exceed
  lives in the schema, and each says which it is.

### Adding a gallery to your entity (P19, P20, P22, P42, P43)

Register a contributor in **your** module's `onModuleInit`:

```ts
@Injectable()
export class BusinessMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = 'business' as const;
  constructor(private readonly registry: MediaOwnerRegistry /* your own services */) {}
  onModuleInit() {
    this.registry.register(this);
  }
  async canManage(principal: Principal, ownerId: string) {
    /* your team check */
  }
  async isVisible(principal: Principal | null, ownerId: string) {
    /* your privacy rules */
  }
}
```

**An owner type nobody has claimed denies every write, and a contributor that
throws denies.** So forgetting this is a 403, not a page anyone can upload to —
and returning `true` on an error would make an outage in your module an upload
path in this one.

---

### Two optional hooks (P50)

- **`MediaOwnerContributor.canContribute`** — an owner with two audiences (an event: attendees post, the
  organizer moderates). Upload asks `canContribute` (manage or contribute); an uploader may change and delete
  what they added while they may still contribute; reorder stays `canManage`. Absent means "managers only".
- **`ContentSubjectContributor.mayReview`** — the owner's own reason to refuse a review (an event:
  `event_reviews`, started, attended). Asked on a first review and an edit; absent means allowed, a throw means
  refused.

## What is deliberately _not_ here

**No `@Requires()` on any route.** `FEATURE_KEYS` contains no media key, because
feature map §29's entitlement matrix does not sell "uploading a photo" as a plan
capability. Inventing one would put a product decision in code that no document
states. The limits §17 _does_ ask for are counts per entity, and those are config
rows enforced in the service. (`/admin/media` carries `@AdminOnly()` **and**
`@RequiresPermission('permission.content.moderate')`, which
`test/admin-routes.e2e.test.ts` sweeps for.)

**The detector vocabulary is `MEDIA_DETECTORS`, and `ModerationSignal.key` is
still an open string** — because the deterministic rules emit keys of their own
(`hash.previously_rejected`, `policy.review_required`) and closing the set would
exclude them. `MODERATION_PIPELINE` is bound to `MediaDetectorPass` since P85a,
which **composes** `RulesOnlyModerationPass` rather than replacing it.

**Two acts, and rejection is not one of them.** `moderation.thresholds` holds an
item `pending`; `moderation.blur_thresholds` marks it `sensitive`. Nothing in the
pipeline ever rejects — that is P70's posture, and a property test in
`@jeiger/contracts` asserts it for every input. `rejected` stays the console's and
the previously-rejected-bytes rule's. ADR-099 carries the rest.

**No label vocabulary, no ranking weights.** Feature map §17 assigns both to the
Super Admin and names no value. PRD §12 questions 44–47 record them, and each
working answer is one config row from whatever is decided.

---

## Things that will bite you

- **`api-worker` is the only image with ffmpeg.** `api-core` accepts a video and
  enqueues it; it never spawns anything. `ContentModule.forRoot({ processors })`
  is that split, and `BullModule.registerQueue` inside it is what makes the
  `@Processor('media')` an actual worker — without it a transcode job sits in the
  queue forever and nothing says why.
- **`ContentModule` must stay in `api-worker.module.ts`.** It holds personal data,
  so `MediaDataRightsContributor` has to exist _in that process_: the erasure
  registry is built from whatever the root instantiated, and a module absent from
  it is a module whose photos survive an erasure, silently.
- **The reorder writes negative positions first.**
  `UNIQUE (owner_type, owner_id, position)` means a direct write collides the
  moment two items swap. "Simplifying" the two-pass write away passes every test
  that never swaps two items.
- **The insert takes an advisory lock, not `SELECT … FOR UPDATE`.** PostgreSQL
  rejects the latter alongside an aggregate outright, and a row lock would not
  exist at all for the first upload to an empty gallery — which is the race.
- **`image/heic` is not in the default allow-list.** The libvips `sharp` ships
  decodes AVIF but not HEIC; ADR-024 §3 records what enabling it costs.
- **A signed URL is a bearer token for the object.** `media.signed_url_ttl_seconds`
  is the product rule and `MAX_SIGNED_URL_TTL_SECONDS` in `StorageService` is the
  ceiling no caller may exceed. Never store one.
- **`@Public()` and `@CurrentUser()` cannot both be on one handler.** The
  decorator throws a 401 when `request.user` is absent, which is the ordinary
  case for a logged-out visitor — so the pair makes every anonymous read a 401.
  `GalleryController` shipped that way from P17 until P22 found it against the
  running stack. Public reads take `@Req()` and read `request.user ?? null`.
- **The aggregate is recomputed, never incremented.** `ReviewStore`'s one
  statement rebuilds the whole row from the entity's published reviews.
  "Optimising" it into a `+ rating` is wrong the first time a transaction
  retries, a review moves out of `pending`, or a moderator removes one — and
  wrong in a way nothing detects.
- **The registration hook's safety is the partial unique index**, not the
  handler. `ensureDefaults` inserts with `ON CONFLICT DO NOTHING` and never
  reads first; adding a `SELECT` would open the window a redelivery races into.

## Collections (`COL-1`, feature map §18)

**The two defaults are a `kind`, not two names.** `COL-2` gifts from "a shared
Wishlist" and finds it by kind, so the owner may rename it and it stays
findable. `UNIQUE (owner_id, kind) WHERE kind <> 'custom'` is what makes that
true — and it is also what makes the `user.registered` handler safe to
redeliver, which matters because ADR-003 makes every consumer at-least-once.

**Who may do what is `CollectionService.relationFor`, and every method starts
from it.** §18 gives a collection four operations with three audiences, and a
codebase where each endpoint re-derives "is this mine" is one where the private
branch eventually gets it wrong.

|                                                | owner | collaborator | viewer                                |
| ---------------------------------------------- | ----- | ------------ | ------------------------------------- |
| read                                           | ✓     | ✓            | ✓ (public, or unlisted with the link) |
| add / annotate / remove **items**              | ✓     | ✓            | —                                     |
| rename, describe, change visibility, delete    | ✓     | —            | —                                     |
| invite, remove a collaborator, revoke the link | ✓     | —            | —                                     |
| follow                                         | —     | —            | ✓ (public only)                       |
| report                                         | ✓     | ✓            | ✓                                     |

**Three visibilities.** `private` is the owner and collaborators; `unlisted` is
reachable by anybody holding the link and appears in no listing; `public` is
listed, followable, and what an editorial slot may point at. An `unlisted`
collection is reachable **only** through `GET /collections/shared/:shareSlug` —
knowing its id is not enough, or the slug would be decorative.

## Reviews (`REV-1`, feature map §16)

**One per person per entity.** `POST /reviews/:entityType/:entityId` upserts,
and `UNIQUE (entity_type, entity_id, user_id)` says so — two tabs racing produce
a 409 rather than two opinions. That is what makes the average an average over
_people_, and what gives `HOME-3`'s masonry `rate` action somewhere to land.

**A rating may stand without words.** `text` is nullable and `review.min_length`
applies only when there is text to measure.

**The display threshold is `visibleAggregate()` in `@jeiger/contracts`**, and
`ReviewAggregateService` has no method that answers a raw average — which is
what makes it impossible to skip rather than merely documented. Below
`review.min_reviews_for_display` the rating is null and the **count is still
honest**.

**The aggregate is rebuilt, never incremented**, in the same transaction as the
write that moved it. An increment would be wrong the first time a transaction
retried or a moderator removed a review, and wrong in a way nothing detects.

### Recommendation, recognition and the day's review (`REV-2`, `REV-3`; P85c)

**One scan, two readers.** `ReviewService.scanText` asks `POLICY_SCAN` once;
`modules/trust` decides whether a **case** opens and
`ReviewRecommendationService` decides `reviews.recommended` — `content`'s own
column. Nothing extra is sent to a vendor and no second model call is made.
A not-recommended review is still **published, readable and counted**: what
changes is `recommended_count` and the Review of the Day pool.

**Nothing is de-recommended until somebody writes a number.**
`review.recommendation_thresholds` ships with **no row at all** and an unset key
reads as "no kind has a rule", never as an outage.

**A person's decision outranks the machine's**, as a condition on the write:
`POST /admin/reviews/:id/recommendation` sets `recommendation_decided_by`, and
the detector path writes `WHERE recommendation_decided_by IS NULL`. The finding
and its confidence are on the **admin** response and the `AUTH-6` export, never
on the consumer one.

**The recognition engine is `OrganizerReputationService`'s shape.** Nightly on
`review.recognition_cron` (`ContentJobsModule`, `api-worker` alone): gather the
figures, ask `recognitionBadges` in `@jeiger/contracts`, set all three keys
**both ways** through `EARNED_BADGES`. The population is every reviewer inside
`review.elite_criteria.windowDays` **∪ every current holder**, so a tier can
lapse. The two Elite tiers are exclusive; `first_to_review` is a fact and has no
threshold. "Check-in badges" and "achievements" are §16 rows with nothing behind
them (PRD §12 q621) and are deliberately not badge keys.

**Review of the Day is a pool and an order.** `review.review_of_the_day`'s five
conditions are the pool; its four weights order inside it and cannot reach
outside. Every weight is zero, so the pick is a seeded draw with a **null
score** — which is how a reader is told the review was chosen, not ranked. The
row stores the **review id**, never a copy, so an edited review is what the next
reader sees and a removed one stops being the day's review. The job picks;
`GET /reviews/review-of-the-day` answers `null` until it has.

### Making your entity reviewable or savable (P42, P43)

Register a contributor in **your** module's `onModuleInit`, the
`MediaOwnerRegistry` shape:

```ts
@Injectable()
export class GroupSubjectContributor implements ContentSubjectContributor, OnModuleInit {
  readonly entityType = 'group' as const;
  constructor(private readonly registry: ContentSubjectRegistry /* your own services */) {}
  onModuleInit() {
    this.registry.register(this);
  }
  async isVisible(principal: Principal | null, entityId: string) {
    /* your privacy rules */
  }
  async canActAsOwner(principal: Principal, entityId: string) {
    /* your organiser check */
  }
  async displayName(entityId: string) {
    /* for a notification's {{entityName}} */
  }
}
```

**An entity type nobody has claimed refuses every review and every save**, and a
contributor that throws denies. So forgetting this is a 404, not a review
attached to an id nothing can answer for.

`canActAsOwner` is read **twice, in opposite directions**: it decides who may
reply to a review, and — when `review.self_review_allowed` is false — who may
_not_ write one. A permission that is too wide there is as much a bug as one
that is too narrow.

## Files

| Area               | Files                                                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingest             | `media.service.ts`, `media-file.ts`, `image-pipeline.ts`, `storage-keys.ts`                                                                          |
| Storage & delivery | `publication.service.ts`                                                                                                                             |
| Read surface       | `gallery.service.ts`, `gallery.controller.ts`                                                                                                        |
| Moderation         | `moderation/moderation.tokens.ts`, `moderation/rules-only.pass.ts`, `moderation/media-detector.pass.ts`, `moderation/perceptual-match.port.ts`       |
| Ownership          | `owners/media-owner.registry.ts`, `owners/profile-owner.contributor.ts`                                                                              |
| Video              | `transcode/` (`ffmpeg.ts`, `video.probe.ts`, `video.transcoder.ts`, `transcode.service.ts`, `media.processor.ts`)                                    |
| Data               | `media.store.ts`, `entities/`, `src/migrations/1789001000000-CreateMediaTables.ts`, `src/migrations/1789006700000-MediaDetectors.ts`                 |
| Rights & events    | `media-data-rights.contributor.ts`, `media.events.ts`                                                                                                |
| HTTP               | `media.controller.ts`, `admin-media.controller.ts`, `dto/media.dto.ts`                                                                               |
| The seam           | `subjects/content-subject.registry.ts`                                                                                                               |
| Collections        | `collections/collection.{store,service,events}.ts`, `collection-defaults.service.ts`, `collections.controller.ts`, `admin-collections.controller.ts` |
| Reviews            | `reviews/review.{store,service,events}.ts`, `review-aggregate.service.ts`, `reviews.controller.ts`, `admin-reviews.controller.ts`                    |
| Ports              | `quick-actions.port.ts`, `quick-actions.service.ts`, `reviews/review-aggregate.port.ts`                                                              |
| Ownership (review) | `reviews/review-media-owner.contributor.ts`                                                                                                          |
| Data               | `{collections,reviews}/entities/`, `src/migrations/1789001500000-CreateCollectionsAndReviews.ts`                                                     |

## P71 · voice notes (`SOC-2`, ADR-079)

`MEDIA_KINDS` gains `audio`. An upload with `purpose: 'voice'` is sniffed against
`upload.allowed_audio_mime_types` **alone** — recorders write WebM and MP4 containers that sniff as video,
which is safe because nothing uploaded is served: the worker (`transcode/audio.transcoder.ts`) keeps the first
audio stream only (`-map 0:a:0 -vn`), drops container metadata and writes mono AAC in MP4 at
`media.audio_bitrate_kbps`. It takes the video path (pending, `media.transcode`, moderated after), is held to
`media.max_voice_note_seconds`, and has its own `AudioVariantSchema` with no dimensions. `MEDIA_LOOKUP.mediaIdsFor`
takes an optional `kind`, so a voice message can require an `audio` item on its conversation.
