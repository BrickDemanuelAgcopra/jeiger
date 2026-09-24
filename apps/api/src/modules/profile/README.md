# `profile` module

**PRD areas:** `PROF-*`, `AUTH-5` · **Implemented by:** P11 · TASK-011 (Date Mode), P16 · TASK-016 (the field catalogue), P18 · TASK-018 (the profile proper) · **Source of truth:** PDD §4, §5.2 `profiles`, `profile_field_values`, `profile_fields` · **Decisions:** [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md), [ADR-023](../../../../../docs/adr/ADR-023-taxonomy-and-catalogs.md), [ADR-025](../../../../../docs/adr/ADR-025-profile-privacy-and-completion.md)

The unified public profile (`PROF-1`), the dating extension (`PROF-2`) stored against P16's
catalogue (`PROF-3`), privacy and badges (`PROF-5`), plus the completion percentage and preview
`PROF-4` names — and the two things other modules have been waiting for: `request.ageYears` and a
profile-owned answer to "who may see this photo".

## What is here

```
entities/profile.entity.ts              `profiles` — PDD §5.2's whole row, plus privacy and Spotify
entities/profile-field-value.entity.ts  `profile_field_values` — one answer per (user, field)
entities/profile-field.entity.ts        `profile_fields` — PROF-3's catalogue (P16)
entities/user-badge.entity.ts           `user_badges` — PROF-5

profile.store.ts                        all three tables; the lazy row, the upserts
profile.service.ts                      read, edit, preview; the naming rules; the recompute
profile.events.ts                       `profile.updated`, content-free
me-profile.controller.ts                GET/PATCH /me/profile, the answers, the preview
profiles.controller.ts                  GET /profiles/:userId — the profile as others see it

fields/profile-field.service.ts         the catalogue, and `forCountry()` (P16)
fields/profile-value.service.ts         validate an answer, write it, refuse to clear a required one
fields/profile-fields.controller.ts     GET /profile-fields — what a form renders from
fields/admin-profile-fields.controller.ts /admin/profile-fields — read and edit, never create

insights/profile-insights.service.ts    `PROF-4`'s AI half: guidance, photo feedback, Best Photo (P84c)
privacy/profile-privacy.service.ts      who may see what — the one place the rule exists
privacy/viewer-relation.registry.ts     `matches` (P65) and blocks (P24) arrive here
completion/profile-completion.service.ts the rules engine over `profile.completion_weights`
stats/profile-stat.registry.ts          member-since (identity), RSVP count (P48), review count (P22)
badges/badge.service.ts                 grant and revoke, audited inside the transaction;
                                        tally() and holders() are the console's two reads
badges/admin-badges.controller.ts       /admin/users/:id/badges — one account's badges
badges/admin-badge-holders.controller.ts /admin/badges — the catalogue with counts, and
                                        /admin/badges/:badgeKey/holders. Its own controller
                                        because the subject is a badge rather than an account
                                        (P85e); both read, at permission.user.read
spotify/                                connect, read the top artists once, store no token
media/profile-media-owner.contributor.ts the `profile` gallery's owner rules (taken back from P17)
age/profile-age.service.ts + .guard.ts  `request.ageYears`, for PDD §6 step 2
dating-mode.service.ts, me-dating-mode.controller.ts, mode/dating-mode.hook.ts   Date Mode (P11)
seed/profile-field-defaults.ts          the thirty rows feature map §2 names
```

## Ten rules

**The unified profile is columns; the dating extension is rows.** PDD §5.2 draws the line.
`display_name`, `bio`, `home_location_id`, `language` are `profiles`; the twenty-three catalogue
fields are `PROF-2`'s extension. Adding "star sign" stays an administrator writing a row, not a
migration. It is also the **business owner/rep profile** — feature map §2's Business column for that
row reads "Owner/rep profile", which is this one served to a business principal (PRD §12 q48).

**Requiredness binds while Date Mode is on, and only as a refusal to un-answer.** A required field
cannot be _cleared_ while the mode is on; a field never answered is reported as
`completion.missingRequired`. Enforcing it on write would refuse the first edit of every new
account and leave the profile unfillable.

**The four sensitive fields are derived, not a column.** `SENSITIVE_PROFILE_FIELD_KEYS` —
ethnicity, orientation, religion, political views — forces `visibilityDefault: 'hidden'` and
`recSignal: false` in the catalogue and enforces the region rules **on write**. A column would be an
administrator-editable answer to a question that is not an administrator's, and `apps/web` reads
this list rather than the table.

**A viewer learns what they may see, never what was hidden.** The preview _drops_ an answer rather
than flagging it, because "this profile has an ethnicity you cannot see" is itself the disclosure.
An invisible profile is a **404**, not a 403, for the same reason.

**The preview is the public route.** `GET /me/profile/preview?as=stranger` is
`GET /profiles/:userId` answered with the owner's own id and a forced audience — so "as others see
it" cannot disagree with what others actually get. `forceRelation` is consulted only for the owner's
own id, so it can never make a real viewer more privileged than they are.

**`profile.completion_weights` ships empty, and that is a decision.** An element with no entry weighs
one, which is the _absence_ of a weighting rather than a guessed one. The elements are derived — the
five things a profile is, plus every field the caller's country offers them — so a field a
jurisdiction hides never counts against somebody who cannot answer it.

**Nothing here counts an RSVP or a review.** `ProfileStatRegistry` is the seam; a statistic nobody
contributed is absent rather than zero, because "0 reviews" and "reviews do not exist yet" are
different statements.

**A badge is an administrator's decision with a reason, and a revocation keeps its row.** The engines
claim their `awardedBy` classes through ports: `EARNED_BADGES` (never overrides a person) and, since P70,
`VERIFICATION_BADGES` (the latest verification decision is the badge, PRD §12 q410). `permission.badge.manage`
is its own permission: a recognition is awarded, not enforced.

**No Spotify token is ever stored.** The port returns artists, so there is no shape on the boundary
that could carry a credential. `PROF-2`'s ten is the catalogue's `maxSelections`, applied by
truncating so a user with fifty top artists gets their top ten.

**The age cache holds a birthdate, not an age.** So it is right the morning after a birthday, and the
TTL is a plain hour. The cache fails open; the value fails closed; the guard never refuses.

## Why `/me/profile` and `/me/mode/dating` carry no `@Requires()` — except two routes

`FEATURE_KEYS` contains no key for **editing** your own profile, because feature map §29's
entitlement matrix does not sell that as a plan capability — the reason `/media`,
`/me/notifications` and `/me/mfa` carry none either. Date Mode is the stronger case:
`@Requires('dating.*')` runs the `mode` step, which asks whether Date Mode is on, so gating the
toggle on the mode it sets would make the mode impossible to turn on.

**P84c added the two exceptions, and they are the first gated routes this module has ever had.**
§29 _does_ sell "photo insights", so `POST /me/profile/ai-guidance` and
`POST /me/profile/ai-photo-insights` carry `@Requires('photo.insights')`. Having a profile is not a
capability; being advised about one is. Both are `POST` although they write nothing: a vision call
is billed per image, and a `GET` is what a browser prefetches, a crawler follows and a refresh
repeats.

## `PROF-4`'s AI half (P84c, ADR-098)

`insights/` is the third thing `PROF-4` names, after the completion percentage and the preview that
P18 built. Feature map §2 gives guidance, photo feedback and Best Photo **one row** and §29 one
cell, so they are one folder, one flag and one capability rather than three of each.

**The subject is the person asking**, which is what makes sending any of this to a vendor
defensible — and is not a licence to send all of it. The guidance prompt is shown each catalogue
field's **key, label and whether it is answered**, never an answer's value: the four
`SENSITIVE_PROFILE_FIELD_KEYS` are hidden by default because of what disclosing them costs, and
"advise me on my profile" is not consent to send them somewhere else. The bio travels, because it
is the thing being advised on and is already public. No display name, no birthdate, no location, no
account id — asserted on `provider.lastPrompt`, because what decides it is the variables this
service builds rather than the template an administrator writes.

**Both pick from a list and neither writes.** A tip names a completion element key; a note names a
photograph by the tag `imageTag` gave it. Anything else is dropped. Best Photo answers _which_ and
stops: there is no primary-photo column, and adding one so a suggestion could apply itself would
make a machine's opinion part of the profile's state (PRD §12 q594).

**The flag is `can()`'s, not this service's.** `ai_photo_feedback` is the only AI flag with a real
`gates` list, so `@Requires('photo.insights')` asks it at PDD §6 step 1 — and `PROF-4`'s _cohorts_
are that flag's `beta` state plus `targeting.cohort`, which needed no code at all. `photo.insights`
is a **boolean**, so the guard spends nothing and every failure is `available: false`.

Photographs reach the model as bytes through `MEDIA_PIXELS`, which hands over a downscaled variant
rather than `original_key` — the original still carries its EXIF, and a profile photograph's EXIF
can hold the GPS fix of somebody's home.

## The five registries

Everything crossing a module boundary here is a contributor, in both directions — no module reads
another's tables and none imports another's repository.

| Registry                  | Direction | Why                                                 |
| ------------------------- | --------- | --------------------------------------------------- |
| `ModeEligibilityRegistry` | out       | `DatingModeHook` — PDD §6 step 3 (P11)              |
| `DataRightsRegistry`      | out       | erasure and export of all three tables (`AUTH-6`)   |
| `MediaOwnerRegistry`      | out       | the `profile` gallery, whose visibility is `PROF-5` |
| `ProfileStatRegistry`     | in        | `member_since` from identity; P22 and P48 next      |
| `ViewerRelationRegistry`  | in        | `matches` from P65, blocks from P24                 |

**P17 claimed the `profile` media owner and P18 took it back.** That is the pattern working rather
than a correction: `modules/content` could answer "the owner is the uploader" and could not answer
"who else may see it".

What this module _reaches for_ is four exported interfaces on `@Global()` modules —
`LocationService` (a home location must be a real `locations` row), `CatalogService` (a
catalogue-backed field's legal options), `MEDIA_LOOKUP` (has this profile a photo; is this media id
the answerer's own) and, since P84c, `MEDIA_PIXELS` (`@Optional()`: the bytes of one derived image
variant, for a vision call) beside `AI_ENGINE` itself.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `profile.module.ts`, controllers, services, DTOs, entities, stores.
- Other modules reach this one through an exported **service interface**, a **registry** or a
  **domain event** on Redis Streams. They never import this module's store and never read its tables.
- Product rules belong in the `config` table (PDD §21) — `profile.*` and `spotify.integration` —
  never as constants here. What _is_ a constant is the other kind of number: a cache TTL, an OAuth
  `state` lifetime, a request timeout.

## `PROFILE_ATTRIBUTES` (P48)

What may be said about a set of accounts in aggregate: age in years, gender and interests, **from
answers whose visibility is `public` only** (filtered in SQL), plus one account's own interests.
`modules/rsvp`'s attendee insights read it and apply `rsvp.insights_min_cohort`; this port does no
aggregation of its own. P48 also registers `rsvp_count` into `ProfileStatRegistry` (ADR-056).

## Travel Mode and the region's mandatory photo verification (P70, ADR-078)

- **`profile_travel`** is where a dater _appears_: `/me/dating/travel` (`PUT` behind
  `@Requires('geo.travel_mode')`, `DELETE` never gated), the destination checked against geo's
  `TravelCatalogService`. `DATING_PROFILES` places a traveller at the destination's centroid; the country
  stays home's. `profile.updated` (`change: 'travel'`) reindexes.
- **`DateModeVerificationRule`** answers `photo_verification_required` at the request's country against this
  module's own `photo_verified` badge: `DatingModeService` refuses enabling with `selfie_unverified`, and
  `VerificationModeHook` (mode `verification`) refuses every Date Mode capability at `can()` step 3.

## `DATING_PROFILES` (P65)

What the dating engine's candidate document is built from: Date Mode, display name, home location
(centroid and ISO country), the last write, verification (`photo_verified` / `id_verified`), and
answers to **filterable, active** fields — **public ones only**, plus the two filter inputs
`PEOPLE_FILTER_INPUT_FIELD_KEYS` names (birthdate, `who_i_want_to_date`) whatever their
visibility, because they are compared and never shown. `viewerFactsOf` is the other direction: the
viewer's own five facts whatever their visibility. Unlike `PROFILE_ATTRIBUTES` it **throws** on a
failed read, so an indexer redelivers rather than indexing a hollow document (ADR-073 §2).

**`matchFactsOf` (P67).** The first-move rule's three inputs — `gender`, `orientation` and an Opening-Move
_count_ (`MATCH_RULE_INPUT_FIELD_KEYS`) — plus Date Mode and the country, **whatever their visibility**: the
birthdate argument again (compared, never shown). `orientation` is a sensitive field and leaves this module
only as the input to a boolean the dating module stores as "who moves first" (ADR-075 §2).

## `PROF-6` — recommend a profile (P87d, ADR-109)

`recommend/` is one table, three narrow controllers and one recorder. The whole design is in
**two acts**:

- **Reading never spends.** `GET /recommendations?t=` answers two display names and an expiry and
  **no account id**, and is idempotent: a messaging app's link preview, a double tap, a backgrounded
  browser and a retry are all ordinary, and a design where any of them burns the link is a design
  where the feature fails at random. It is not `@Public()` either — a profile is signed-in only on
  purpose (PRD §12 q51), so a landing page showing a stranger a photograph and a bio would undo that
  decision by the back door. That is also what makes the link honestly "app-only" (§2): the web page
  has nothing to draw but an invitation to open the app.
- **Accepting spends it**, and is the only thing that says whose profile it is. The refusal order is
  asked again under the row's own lock, where `UPDATE … WHERE accepted_at IS NULL AND revoked_at IS
NULL` is the single-use guarantee. Accepting again from the **same** account answers the same
  profile with `accepted: false`; from anybody else it is 409.

Four rules worth carrying to the next thing that looks like this:

- **Minting does not rotate.** Every other bearer credential here replaces the last on each mint
  (ADR-054). A recommendation is a message to a _particular friend_, so a second mint is a second
  link — otherwise the first recipient is told "the person who sent this turned it off" about
  something that never happened. `profile.recommendation_rules` (`expiryHours`, `maxLive`, `global`,
  a working default because both are restrictions) bounds it instead; the cap is counted under the
  sender's advisory lock (PRD §12 q673, q674).
- **The sharing flag is the subject's**, `privacy_json.allowProfileSharing` — the only `allow` among
  four `hide`s, because it governs an act a _third party_ performs. It ships `true`; what keeps
  `PROF-6` closed on a fresh install is the `profile_recommendations` flag, whose country targeting
  is also how a market decides whether the feature runs there. **Only a decision refuses**: an
  account with no `profiles` row has said nothing, and the shipped default answers.
- **A link is not for the people it is about.** The sender and the subject are refused at the accept
  (`409 recommendation_own_link`), backed by a CHECK — Alice tapping her own link to see what it
  looks like must not burn it.
- **`ReferralRecorder` lives here, not in `modules/analytics`.** The placement rule both existing
  recorders were written under is that a recorder moves there once _two_ modules produce its steps;
  every one of `REFERRAL_STEPS` is produced by `ProfileRecommendationService`. The console's figures
  are **recomputed from the rows**, never read off the counter, and an unmeasured acceptance rate is
  `null` rather than zero.

Never read `profile_recommendations` from another module. `AUTH-6` deletes a link in all three roles
(sender, subject, accepter) and **deletes rather than detaches**: `accepted_at` and `accepted_by` are
paired by a CHECK, so nulling the second would make a spent link unspent again — P87c's lesson on
`event_dating_codes`, applied before it could bite twice.
