# ADR-024 — Upload safety, the private→public promotion, and a moderation seam with no detectors

**Status:** Accepted · **Date:** 2026-09-08 · **Prompt:** P17 · TASK-017
**Requirements:** `MED-1` (upload and moderate photos and videos across all entities; galleries; the AI half is P85)
**Refs:** PRD §12 · PDD §2 (Media), §4 (`content`), §16 (deployables) · Feature map §17, §38 · CLAUDE.md (Media & upload safety, Backend, Docker) · Extends [ADR-005](ADR-005-object-storage.md), [ADR-014](ADR-014-central-settings.md), [ADR-019](ADR-019-account-security-and-data-rights.md)

---

## Context

CLAUDE.md's _Media & upload safety_ section is unusually prescriptive — magic
bytes, `limitInputPixels`, a dimension cap, EXIF stripping, re-encoding to
WebP/AVIF, worker transcoding, private buckets with signed URLs, and "moderation
… runs before content persists or sends". P05 built `StorageService` with MED-1
named in its docstring; P07 catalogued `media.*` and `upload.*`; `QUEUE_NAMES`
has reserved `media` since P05. None of it had a consumer.

What the documents do **not** say is as important. Feature map §17 puts "labels",
"limits", "compression", "CDN/storage" and "Ranking, UI config" in the Super
Admin column and names not one value. MED-1's second sentence is the AI half —
food classification, Menu Vision, the Private Detector, weapon, QR and celebrity
detection — and P85 owns all of it. So P17 had to build a pipeline that is safe
today and that does not pre-empt P85's decisions or invent an administrator's.

Four facts shaped what follows.

**The dangerous inputs are all shaped the same way.** A `.php` renamed `.png`, an
SVG with a `<script>`, a 144 MP file that compresses to 400 kB, a valid PNG with
a payload appended — every one arrives as bytes with a filename and a declared
content type attached, and both of those are attacker-controlled strings.

**Moderation has to happen before the row exists**, and for a video it cannot:
duration is not knowable from a multipart header, and `ffprobe` is not something
`api-core` should run.

**Media is the first thing JEIGER stores that lives in two places.** A row names
five or six objects, and a deletion, an erasure and a moderation reversal each
have to reach both.

**Nothing owns the entities media hangs off yet.** `business` is P19, `product`
P20, `review` P22, `group` P42, `event` P43. Only `profile` — where the owner _is_
the uploader — can be answered today.

---

## Decision

### 1. Bytes land on the server; the signed PUT URL stays unused

`POST /media` takes `multipart/form-data` through multer's **disk** storage.

The alternative — hand the client a signed PUT URL for the bucket — fails both of
MED-1's requirements at once: the size limit becomes advisory, and the file
exists in storage before anything has looked at it. `StorageService.signedPutUrl`
remains what its docstring says it is, for a direct-to-bucket flow that does not
exist yet.

Disk rather than memory because `upload.max_video_bytes` defaults to 512 MB, and
a heap buffer of that per concurrent upload is an OOM waiting for traffic. The
scratch directory is `MEDIA_TMP_DIR` (a tmpfs in a `--read-only` container) and
every path unlinks the file in a `finally`.

**Two size limits, deliberately.** Multer's `limits.fileSize` is a constant
(`UPLOAD_HARD_CEILING_BYTES`, 1 GiB): it is fixed when the interceptor is
constructed, cannot read a config row, and is the only limit that can stop a body
_while it is arriving_. `upload.max_image_bytes` / `upload.max_video_bytes` are
the administrator's rules and are enforced on the landed file. The first is a
resource-exhaustion control, like the Argon2 parameters; the second is a product
rule, and CLAUDE.md puts those in the `config` table.

### 2. The file's type comes from its bytes, and from nothing else

`file-type@22` sniffs the container from the first 4100 bytes; the result is
checked against `upload.allowed_image_mime_types` / `..._video_mime_types`.

Two consequences that look like bugs and are not:

- **A file `file-type` cannot identify is rejected.** SVG and PHP are both text
  and neither has a signature, and "we could not tell what this is" must never
  resolve to "let it through". Rejecting SVG is the point, not a side effect: it
  is a script container, and an image upload that accepted one would be stored
  XSS as soon as the public bucket is served through a CDN.
- **A polyglot passes the sniff.** A valid PNG with PHP appended _is_ a PNG by
  every signature test there is. What removes it is decision 3.

`MultipartFile`, the type the service accepts, carries `path` and `size` and
deliberately **not** `originalname` or `mimetype` — so the rule is a property of
the type rather than a convention someone has to remember.

### 3. Nothing that was uploaded is ever served

Every image is re-encoded through `sharp` with `limitInputPixels`, a dimension
cap, `.rotate()`, and no `withMetadata()`. That single pipeline satisfies four
requirements at once: the bomb is refused at `metadata()` before anything is
allocated, the panorama is capped, EXIF (GPS included) is gone by construction
rather than by a stripping pass that could be forgotten, and the polyglot's
payload is not copied because nothing is copied. `.rotate()` is what makes
dropping the metadata safe — it bakes the Orientation tag into the pixels first.

The uploaded original is kept in the **private** bucket as moderation evidence
and is never in `variants_json`, so there is no code path that could hand it out.

**`image/heic` leaves the allow-list.** The libvips `sharp` ships decodes AVIF but
not HEIC — h265 is not distributable — so a deployment accepting it would answer
415 to every iPhone upload the list promised to take. Enabling it means a custom
libvips build with libheif and the licensing that implies; `image/gif` takes its
place, because §17 galleries carry animations.

### 4. Public delivery is a promotion, not a default

Everything is written privately. An item is copied to the public bucket only once
it is **`approved`** _and_ its owner type is in `media.public_owner_types`
(business, product, group, event, review — not profile, whose privacy is P18's).

Written that way round because the moderation pipeline runs _after_ the variants
exist. An item that were public from the moment it was encoded would be an
unapproved photo behind a CDN path derivable from the media id — not even needing
to be guessed, only shared. `CHECK (NOT published OR status = 'approved')` makes
that a property of the table rather than of every code path.

`published` is a stored column rather than a derivation of `status` and the config
row, because `media.public_owner_types` can change: an owner type removed from the
list would leave objects in the public bucket that a derivation stops remembering,
and therefore stops deleting.

Delivery follows from where the bytes are — a CDN URL for a published variant, a
signed URL bounded by `media.signed_url_ttl_seconds` for everything else. A URL is
never stored: it would either outlive its expiry or leak an unapproved object.

### 5. Who may attach media to what is a registry, not a table read

`MediaOwnerRegistry`, the contributor pattern already used three times
(`ModeEligibilityRegistry`, `GeoEligibilityRegistry`, `DataRightsRegistry`): the
module that owns the entity registers `canManage` and `isVisible` in its own
`onModuleInit`. **An owner type nobody has claimed denies**, and a contributor
that throws denies — returning `true` on an error is how an outage in one module
becomes an upload path in another.

`content` claims `profile` itself, because there the owner _is_ the uploader and
the rule is `ownerId === principal.id`, needing no table and breaking no boundary.
Its `isVisible` is deliberately narrow — the owner and nobody else — because P18
owns profile privacy, and a contributor here that guessed "everyone may see a
profile photo" would be writing that policy in the wrong module.

### 6. `ModerationPipeline` is a token with a rules-only implementation

`RulesOnlyModerationPass` applies two rules a model is the wrong tool for: a
re-upload of previously **rejected** bytes is refused by content hash, and
`moderation.media_review_required` holds everything for a human.

**Everything else is approved, and that is a decision rather than an omission.**
With no detectors, the alternative is a queue every upload enters and nobody has
the staff to drain — a product that does not work rather than one that is safe.
The console can still reject anything, a report still routes to Trust & Safety,
and the config switch is one row for a deployment that wants humans in front of
everything. P85 rebinds `MODERATION_PIPELINE` and this stops being the whole
answer.

A pipeline **failure** resolves to `pending`. Fail-open would put unmoderated
content on a CDN the moment a detector went down; treating an outage as a
rejection would accuse people because of one. `pending` is wrong in neither
direction.

### 7. Video is accepted, then transcoded in `api-worker`

The upload writes a `pending` row with no variants and enqueues on the `media`
queue. `TranscodeService` downloads the private original, probes it, refuses a
clip over `media.max_video_duration_seconds`, produces an MP4 (H.264/AAC,
`+faststart`, capped by `media.video_max_height` and
`media.video_max_bitrate_kbps`) and a poster frame, then moderates what it
produced.

The duration check is here and not at upload because it is not knowable from a
multipart header, and the alternative is trusting a client-declared value.

ffmpeg is spawned with an **argument array** and a timeout — never a shell, and
never unbounded, because a malformed container can make it sit forever and a job
that never returns holds a worker slot until the pod restarts. It is installed
**only in the `api-worker` image**, from Debian's archive rather than from an npm
package that downloads an unpinned binary outside the lockfile's review. That
required relaxing one Dockerfile invariant: `USER root` is now allowed where a
later `USER node` undoes it, because the property the images actually need is
that none of them _starts_ as root.

### 8. Reports are a row here and a case in P25

`POST /media/:id/report` writes `media_reports` and publishes `media.reported`.
The row exists because the bus is at-least-once and P25 does not exist yet: an
event alone would mean every report filed before that prompt is a message nobody
consumed and no record anybody kept. P25 consumes the event and owns everything
after it — the case, the action, the appeal. `UNIQUE (media_id, reporter_id)`,
because one person reporting a photo five times is one complaint.

---

## Consequences

- Every module from P18 onward gets galleries by registering a contributor; none
  of them will read `media`.
- P85 replaces one token binding and inherits the whole ingest, storage,
  publication and console surface.
- The `api-worker` image is ~200 MB larger. `api-core`, `notification-worker` and
  `indexer` are unchanged.
- `apps/web` and `apps/mobile` render whichever URL a variant carries and
  construct neither, which is what lets the public/private split change without a
  client release.
- A moderation reversal is cheap (the private copies stay) and a deletion is not
  reversible at all (the original goes too) — which is the correct asymmetry: a
  person who deleted a photo has not consented to the platform keeping the file.

## What was deliberately not decided

Four questions go to PRD §12 rather than being answered here: the media **label**
vocabulary, the **popular-photo ranking weights**, whether profile media is ever
public, and the default moderation posture. Each is a product or legal decision
that feature map §17 assigns to the Super Admin and states no value for, and
guessing any of them would ship one as behaviour. The code's working answers —
free label keys, views then recency, profile media private, approve-what-passes —
are all one config row or one contributor away from whatever is decided.
