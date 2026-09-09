# `content` module

**PRD areas:** `REV-*, MED-*, COL-*, QA-*` · **Implemented by:** P17 (media), P22 (reviews, collections) ·
**Source of truth:** PDD §4 · **Decisions:** [ADR-024](../../../../../docs/adr/ADR-024-media-pipeline-and-moderation.md)

Reviews, ratings, media moderation pipeline, collections/wishlists, Q&A, posts, portfolio.

## Status

**P17 · TASK-017 opened this module with one slice: the media pipeline (`MED-1`).**
Reviews and collections arrive with P22; P85 replaces the moderation pass with the
AI detectors MED-1's second sentence names.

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

- Everything lives under this folder. Other modules reach it through
  `MediaOwnerRegistry`, over HTTP, or through the `media.updated` /
  `media.reported` events. **Nothing outside this folder reads `media` or
  `media_reports`.**
- `ContentModule` is `@Global()` for exactly one reason: the registry. Nothing
  else is exported — a module that wants to _attach_ media does it over HTTP,
  never by injecting `MediaService`.
- Product rules are `media.*`, `upload.*` and `moderation.media_review_required`
  in the `config` table (PDD §21), never constants here. The exceptions are in
  `media.constants.ts` and each says why it is not a product rule.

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

## What is deliberately _not_ here

**No `@Requires()` on any route.** `FEATURE_KEYS` contains no media key, because
feature map §29's entitlement matrix does not sell "uploading a photo" as a plan
capability. Inventing one would put a product decision in code that no document
states. The limits §17 _does_ ask for are counts per entity, and those are config
rows enforced in the service. (`/admin/media` carries `@AdminOnly()` **and**
`@RequiresPermission('permission.content.moderate')`, which
`test/admin-routes.e2e.test.ts` sweeps for.)

**No detector vocabulary.** `ModerationSignal.key` is an open string and
`MODERATION_PIPELINE` is a token. P85 rebinds it; naming its signals now would be
inventing a requirement.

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

## Files

| Area               | Files                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Ingest             | `media.service.ts`, `media-file.ts`, `image-pipeline.ts`, `storage-keys.ts`                                       |
| Storage & delivery | `publication.service.ts`                                                                                          |
| Read surface       | `gallery.service.ts`, `gallery.controller.ts`                                                                     |
| Moderation         | `moderation/moderation.tokens.ts`, `moderation/rules-only.pass.ts`                                                |
| Ownership          | `owners/media-owner.registry.ts`, `owners/profile-owner.contributor.ts`                                           |
| Video              | `transcode/` (`ffmpeg.ts`, `video.probe.ts`, `video.transcoder.ts`, `transcode.service.ts`, `media.processor.ts`) |
| Data               | `media.store.ts`, `entities/`, `src/migrations/1789001000000-CreateMediaTables.ts`                                |
| Rights & events    | `media-data-rights.contributor.ts`, `media.events.ts`                                                             |
| HTTP               | `media.controller.ts`, `admin-media.controller.ts`, `dto/media.dto.ts`                                            |
