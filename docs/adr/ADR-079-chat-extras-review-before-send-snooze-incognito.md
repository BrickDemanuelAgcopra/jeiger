# ADR-079 — Chat extras, Review Before You Send, Snooze and Incognito

**Status** Accepted · 2026-09-18 · P71 · TASK-071
**References** PRD SOC-2 · DATE-7 (Snooze, Incognito) · DATE-4 · DATE-5 (Notes) · RPS-7 (leaderboard) · AUTH-6 ·
MED-1 · Feature map §15 (Snooze Mode, Incognito Mode, Notes "Review-Before-Send"), §19 (Chat extras, Review
Before You Send), §35 (`question_game`, `snooze_statuses`), §39 (GIF provider) · PRD §12 q363, q398, q415,
q420–q430 · ADR-031 (social) · ADR-034 (AI) · ADR-072 (leaderboard visibility) · ADR-073 (candidate engine) ·
ADR-075 (matches) · ADR-076 (Notes)

## Context

`SOC-2` asks for "GIFs, voice notes, Question Game, verification request; Review Before You Send safety
model"; `DATE-7` for Snooze and Incognito. Earlier tasks left the seams: `NoteReviewRegistry` (P68, nothing
registered — every Note allowed, q398), `CandidateVisibilityRegistry` (P65, for Snooze and Incognito),
`LeaderboardVisibilityRegistry` (P64, waiting for Incognito, q363), the `question_game` and `snooze_statuses`
catalogues (empty), `snooze.durations` (`[24, 72, 168, null]`), the `dating.incognito` feature key, P70's
"ask match to verify" with its chat line left to P71 (q415), and `MESSAGE_KINDS` stopping at `system`. No
document names a GIF vendor, a harm threshold, a voice-note length, the Question Game's mechanics, or what
Incognito hides from whom.

## Decisions

### 1. An extra is a message kind plus a server-built payload

`MESSAGE_KINDS` gains `gif`, `voice`, `question`, `verification_request`. A message carries a `payload`
(`MessagePayloadSchema`, discriminated by `type` = the kind) stored as JSON in a new Cassandra column
(`0003-messages-payload`, `ALTER TABLE … ADD`, its own migration because Cassandra DDL is not idempotent),
parsed on every read so an unreadable payload reads `null` rather than failing a page, and cleared by a
deletion's tombstone. A client names **ids and keys only** (`SendMessageExtraSchema`): the GIF is re-resolved
by id, the voice note must be an `audio` item on this conversation, a catalogue question is frozen into the
payload in the sender's locale. Each extra is behind its own flag (`chat_gifs`, `voice_notes`,
`question_game`), seeded off. `FIRST_MOVE_MESSAGE_KINDS` excludes `system` and `verification_request`.

### 2. Review Before You Send is one decision, run before persist, over a score the model returns

`MessageReviewService` (social, exported as `MESSAGE_REVIEW`) is asked by the chat send path and — through a
`NoteReviewRegistry` contributor — by the dating Note, so the two cannot be judged by different rules. The
model is an `AI_ENGINE.run(messaging.review_prompt_key, { text })` prompt that must answer `{"score": 0..1}`;
`reviewOutcome` in contracts maps it through `messaging.review_rules` (region-scoped): `warn` refuses unless
the sender acknowledges (`reviewAcknowledged`), `require_edit` and `block` refuse, 422 with a closed
`review_*` code. It runs after the shape check and the dedupe and **before** any allowance is consumed.

**Three reasons the model is never asked**: the `review_before_send` flag is off (seeded off), no threshold is
set (all three ship `null`, q420 — the P70 posture for a false-positive rate), or there is no text of the
sender's own (a GIF, a voice note, a catalogue question). **When the model cannot answer** — no prompt row, a
refusal, a timeout (`timeoutMs`, 2 s: a send is synchronous), prose — `onUnavailable` decides, shipped
`allow`: a vendor incident must not become a messaging outage, and the recipient's block and report still
stand behind every message. The text is never logged.

### 3. GIFs go through the server, from GIPHY

`messaging.gif_provider` (`none` | `giphy`, shipped `none`) with the key in `GIPHY_API_KEY`; without it the
provider is unavailable, not broken. Search is proxied (`GET /chat-extras/gifs`) so the key stays server-side
and the vendor never sees the person; sending re-resolves the id at `messaging.gif_rating` (pg-13, region),
and the adapter checks the rating and `https` again — a vendor bug must not relax a safety rule (q422).

### 4. A voice note is an audio item in the media pipeline

`MEDIA_KINDS` gains `audio`; `media_kind_check` is widened. An upload with `purpose: 'voice'` is sniffed
against `upload.allowed_audio_mime_types` **alone** — recorders write containers that sniff as video
(`video/webm`, `video/mp4`), which is safe because the worker keeps only the first audio stream (`-map 0:a:0
-vn`), strips container metadata and writes mono AAC in MP4 at `media.audio_bitrate_kbps`. It takes the video
path (pending, transcoded in `api-worker`, moderated after), is held to `media.max_voice_note_seconds` (120)
and has its own `AudioVariantSchema` (no dimensions) so an image's width stays required everywhere (q423).

### 5. The verification request is a platform line on the asker's behalf

`MATCH_CHATS.postVerificationRequest` → `MessageService.appendOnBehalf`: attributed to the asker, after the
P70 row, once; it passes no first-move gate, consumes nothing, fires no chat notice (the dating notice already
went), and is not a move — `message.sent` now names the message kind, and the first-move listener skips it.
Writing that fix exposed that `message.sent` never carried the author, so P67's backstop answered "not a
match" for every real envelope; the payload now carries `senderId` (`null` for a system line) (q429).

### 6. Snooze is one row, read two ways

`dating_visibility` (one row per dater: `snoozed_at`, `snooze_until` — `NULL` is indefinite —
`snooze_status_key`, `incognito`) is shared by the dating module's two halves through
`DatingVisibilityModule`. A snooze takes one of `snooze.durations` and an Away status from `snooze_statuses`,
behind the `snooze_mode` flag (§29 sells no tier). Its effects, after commit:

- **feed exclusion, twice** — the indexer's `'snooze'` visibility contributor makes the document
  `searchable: false` on `dating.visibility_changed`, and the candidate engine (every page, cached or fresh)
  and Discover (the stored day's set) filter at read time from the same table, failing the page if it cannot
  be read;
- **timer exclusion** — `pauseFor(…, 'snooze')` pauses whatever `dating.mode_off_effects` says; `resumeFor`
  now needs **both** people in Date Mode **and** unsnoozed, the actor included, so whichever reason lifts last
  resumes;
- **keep chats** — a paused match whose two people are both in Date Mode is a snooze pause, writable
  whatever `chatsWritable` says about Date Mode off (q430);
- **Away status** — `DatingMatch.counterpartAway`.

A timed snooze is over at `snooze_until` on every read (`snoozeActive`); the `snooze-end` job (on the
`dating-match` queue) carries the instant, re-checks it under the row lock and resumes. Waking is never gated.

### 7. Incognito is decided per viewer, at read time

Feature map §15 says only "Incognito Mode (premium)"; the working meaning is Bumble's — **visible only to the
people you have liked** (q427). An index document cannot say "visible to these viewers", so it is not an
index hide: the engine filters an incognito candidate unless `INCOMING_LIKES` says they liked the viewer
(`visibleToViewer`, snooze outranking). It also registers `'dating'` into `LeaderboardVisibilityRegistry`
(q363 closed). `PUT` carries `@Requires('dating.incognito')`, `DELETE` is ungated; a plan change re-asks
`can()` at once and again after `entitlement.cache_ttl_seconds` (`incognito-recheck`), because the listener
that invalidates that cache runs in no guaranteed order beside this one (q428).

## Consequences

- A fresh deployment reviews nothing, offers no GIFs, no voice notes, no questions and no Snooze: five flags
  and two empty catalogues, and three null thresholds, are administrator decisions.
- Clients render the payload, never a URL they built; P72/P73 must admit `media.giphy.com` in their image
  policy and render inbox previews of body-less extras from the kind.
- A voice note is moderated by the rules-only pass (duplicate hash, review-required); audio content itself is
  not inspected until a detector exists (P85).

## Alternatives rejected

- **A column per extra on `messages`** — a fifth extra would be a schema change.
- **Refusing every send while the model is unavailable** — turns a vendor outage into a messaging outage and
  refuses everything on a fresh deployment with no prompt.
- **Incognito as `searchable: false`** — would hide the person from the people they liked, which is the one
  audience Incognito keeps.
- **A second pause column for Snooze** — the pause is one window; which reason holds it is derivable from the
  two people's state, and a second column is a second source that can disagree.
