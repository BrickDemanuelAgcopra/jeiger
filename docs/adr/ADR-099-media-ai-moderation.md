# ADR-099 — Media AI moderation: the Private Detector and the four detectors beside it

- **Status:** Accepted
- **Date:** 2026-09-21
- **Prompt:** P85 · TASK-085a
- **PRD:** `MED-1`, `TS-3` · **Feature map:** §17 row 4, §31 row 4, §33 · **PDD:** §4 `content`, §15, §21
- **Supersedes nothing.** Extends ADR-024 (the media pipeline) and ADR-098 (`vision()`).

## Context

`MODERATION_PIPELINE` has been a DI token since P17 for exactly one reason, written
in its own file at the time:

> A token rather than a class, for the same reason `GEO_FETCH` is one: P85
> replaces the implementation, and every caller must keep injecting the same
> thing.

`RulesOnlyModerationPass` has said the same thing from the other side — it refuses
a re-upload of previously-rejected **bytes**, and its header names the gap it
cannot close: "It does _not_ survive a re-encode, which is the honest limit of a
hash and is exactly what P85's perceptual detectors are for."

Three further seams were already cut for this: `moderation.thresholds` was
catalogued with **no default** and a comment naming `nudity`, `weapon`, `qr_code`
and `celebrity`; `ModerationSignal` already carried an optional `score`; and
`AiEnginePort.vision()` shipped at P84c with a header naming "P85's detectors" as
its second caller.

So this decision is mostly about **postures**, not about plumbing.

## Decision

### 1. The pipeline composes; it does not replace

`MediaDetectorPass` runs `RulesOnlyModerationPass` first and only asks a model if
the deterministic half returned `approved`. A model is the wrong tool for "these
are the bytes we banned last week", it costs money, and it is slower than an
indexed lookup. `moderation.media_review_required` still holds everything and a
previously-rejected hash is still refused whether or not a detector is configured.

### 2. Two acts, and **rejection is not one of them**

- `moderation.thresholds[detector]` → the item is held **`pending`** for a person.
- `moderation.blur_thresholds[detector]` → the item is marked **`sensitive`**.

Nothing in this pipeline ever rejects. This is P70's posture — _"nothing is
decided by a machine until an administrator says so"_, written for identity
verification, whose thresholds also ship `null` — and a photograph is not a
weaker case than a selfie. A rejection is a user-visible accusation; it stays a
moderator's to make, and the content-hash rule's.

`mediaModerationOutcome` states this as a law rather than a comment: a property
test asserts it never returns `rejected` for **any** scores and **any**
thresholds.

### 3. A second config key rather than a wider one

The tidier design was to widen `moderation.thresholds` into a banded object.
Rejected: that key has been editable on AI ▸ Safety Models since P84d, so a
long-lived deployment may hold a row written as a flat map — and P75's lesson is
that every test database is fresh, so **only staging would ever have shown the
break**. `moderation.blur_thresholds` is a separate key with the same shape.

They are also genuinely different questions — "should somebody look at this?" and
"should a viewer choose before seeing it?" — and a deployment may want either
without the other.

### 4. Four independent off-switches, because this is not the caller's own picture

`ai.enabled`, the `media_ai_moderation` flag, an **unregistered**
`moderation.media_prompt_key`, and two threshold maps with no default. Any one is
enough; all four are the shipped state.

This is deliberately more than earlier `vision()` callers have. P84c's Best Photo
and profile guidance send a person **their own** photographs, which they asked
for advice about. This sends **everybody's uploads**, including pictures of people
who do not have JEIGER accounts. Turning it on is a data-processing decision about
third parties, and an operator should not have to work out that emptying two
threshold maps is how you stop it.

### 5. A derived variant, never the original

`ModerationSubject` gains `readVariant(maxWidth)`. The original still carries the
EXIF the pipeline strips on re-encode — on a profile photograph that can be the
GPS fix of somebody's home — and ADR-098 settled this for `MEDIA_PIXELS` already.
`readOriginal()` remains for the deterministic half, which hashes bytes rather
than showing them to anybody.

This also fixes the video path, where `readOriginal()` **throws**: a video is
moderated on its **poster frame**. That is one frame, not the timeline, and is
stated rather than implied.

`MEDIA_PIXELS` itself could not be used: at `persist()` the row does not exist
yet, so a port that reads rows has nothing to find — while the bytes are already
in memory, re-encoded and stripped.

### 6. One call, not six

ADR-097's rule. Six calls cost six times as much for the same grounding and can
disagree with each other about one photograph. One prompt answers every
detector's score and §17's classification labels together.

### 7. `sensitive` is a column, and a sensitive item is never published

Re-deriving the blur from `moderation_json` and the live thresholds would
silently blur and unblur everything already uploaded each time an operator moved
a number. The decision is made once and stored — P76's fixed terms, P67's frozen
first-move rule.

`publishable` becomes `approved && !sensitive && isPublicOwnerType`. Without that
the blur would be a convention a client honours, defeated by anyone who has the
CDN URL. Keeping the bytes behind a short-TTL signed URL is what makes it a
property of the platform.

A moderator's `sensitive` is **optional** on a decision: omitting it keeps what
the detectors concluded, because approving an item and deciding everybody may see
it unasked are separate judgements.

### 8. `stolen_photo` is exact, and that is the honest limit

A dHash of a 9×8 greyscale thumbnail, sixteen hex characters, compared by
**equality** against items a _different owner_ holds. This survives re-encoding,
resizing and recompression, which is precisely the gap `rules-only.pass.ts`
named. It needs no vendor, so it is the only detector the acceptance suite can
prove end to end without a mock.

Near-duplicate (Hamming-radius) search needs a BK-tree or a Postgres extension.
A sequential scan of `media` per upload is not an implementation of it, so it is
**not built** and is recorded as an open question instead.

The port answers a **boolean**, never the matching row: handing back the owner
would make this a way to ask "who else has this picture?", which is a disclosure
about a third party nobody asked for.

### 9. Signals record what happened, not everything considered

A score under both thresholds produces no signal. `moderation_json` is shown to a
moderator and quoted in an appeal; recording that a model scored somebody's family
photograph 0.02 for nudity would be a permanent record of a judgement nobody acted
on.

### 10. Unconfigured is silence; an outage is a queue

`MediaService.moderate` turns a _throw_ into `pending`, which is right for a
pipeline that broke. A model that was simply never asked is not a broken pipeline,
so every "not configured" path returns the rules-only answer. Holding every upload
because nobody wrote a prompt would make a fresh deployment unusable.

## Consequences

- One migration: `media.sensitive`, `media.perceptual_hash`, a shape CHECK and a
  partial index. No catalogue-derived CHECK, so P75's widening trap does not apply.
- `MediaSchema` gains a required `sensitive`; `ModerationVerdictSchema` gains
  `sensitive` and `labels` as **optional**, because verdicts written before this
  exist in every database that has ever accepted an upload.
- `menu_vision` gains no reader. Its flag and feature key have been catalogued
  since P08 and the import is **TASK-098**'s; a route that only answered
  "unavailable" would be dead code (the P55 rule).
- AI-stitched videos, narration and subtitles are named in §17 and stated nowhere
  else. Recorded under PRD §12 rather than invented.
- No T&S case is filed per photograph. The media queue is already the moderator's
  desk for this, and a case per item would flood `cases`; account-level detection
  is TASK-085b's. Recorded as an open question.
- The classification labels have **no reader yet** — feature map §22's "popular
  dishes" is TASK-098's and §33's Popular Offerings already comes from products.
  They are stored because the call that produces them is already being made.
