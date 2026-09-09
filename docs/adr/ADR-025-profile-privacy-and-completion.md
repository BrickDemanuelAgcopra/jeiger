# ADR-025 — The unified profile: the columns/catalogue split, field-level privacy, derived sensitivity, and a completion engine that weighs nothing

**Status:** Accepted · **Date:** 2026-09-09 · **Prompt:** P18 · TASK-018
**Requirements:** `PROF-1`, `PROF-2`, `PROF-3`, `PROF-5` (and `PROF-4`'s completion and preview,
which the P18 prompt asks for) · **Design:** PDD §5.2 `profiles`, `profile_field_values`; PDD §6
step 2; feature map §2

## Context

P11 opened `modules/profile` with one column (`profiles.dating_enabled`) and P16 added `PROF-3`'s
catalogue (`profile_fields`). Nothing stored an answer, nothing rendered a profile, and three other
prompts were blocked on it:

- `packages/contracts/src/eligibility.ts` states that `ageYears` "arrives from the profile module
  once P18 stores a birthdate" — so every `eligibility_rules` row naming an age band denied
  everybody, correctly (an unknown age fails closed) and uselessly.
- `modules/content`'s `ProfileMediaOwnerContributor` answered "the owner and nobody else" for
  visibility and said in its own comment that P18 would replace it, because profile privacy is
  `PROF-5` and it did not belong in the media module.
- Feature map §2 names five Super Admin settings by description and no value — "naming/bio rules",
  "Completion rules engine", "Visibility of activity stats", the Spotify integration and "Privacy
  defaults & rule config" — none of which any document assigns a number to.

Nine decisions follow. Each is configuration or a derivation rather than a constant, so product or
legal can reverse it without a deploy.

## Decision

### 1. The unified profile is columns; the dating extension is catalogue rows

PDD §5.2 draws the line and this implementation follows it exactly. `display_name`, `bio`,
`home_location_id` and `language` are `profiles` columns (`PROF-1`); the twenty-three
`profile_fields` rows are `PROF-2`'s extension, answered into `profile_field_values`. Adding "star
sign" to the product stays an administrator writing a row.

**The business owner/rep profile is the same profile.** Feature map §2's Business column for the
public-profile row reads "Owner/rep profile", and no document enumerates a field specific to a rep.
`/me/profile` serves every `userType`; the dating extension is simply unanswered on an account that
does not use it. Recorded as PRD §12 question 48.

### 2. Requiredness binds while Date Mode is on, and only as a refusal to _un_-answer

Every catalogue field is the dating extension, so a `required` field — `birthdate`, or Opening Moves
in `CA` — is required of somebody using Date Mode and of nobody else. Enforced on delete
(`RequiredFieldError`, 422) and reported as `completion.missingRequired` everywhere else.

It cannot be enforced on write: an empty profile has no required answers, so a validator that
demanded them would refuse the first edit of every new account and leave the profile unfillable. The
two halves together give the property `PROF-2` actually wants — a Date Mode profile that has
answered cannot un-answer, and one that has not is told what is missing. **Date Mode's own
precondition is unchanged**: a verified phone (`AUTH-2`), exactly as ADR-018 records it.

### 3. Sensitivity is derived from the key, never a column

`SENSITIVE_PROFILE_FIELD_KEYS = ['ethnicity', 'orientation', 'religion', 'political_views']` — the
four the P18 prompt names, from feature map §2's ethnicity row, its lifestyle row and `PROF-2`'s
orientation. Three things follow, and all three are applied in `defineField` _after_ the seed spread
so a catalogue row cannot opt out of them:

1. `visibilityDefault` is `hidden`. Answering ethnicity stores it and publishes it to nobody.
2. `recSignal` is `false`. Silently ranking candidates on a protected characteristic is not
   something any document asks for and is not something to arrive at by default.
3. Region rules are enforced **on write** as well as on read. P16 omitted a hidden field from the
   form; a client that posted one anyway had nothing stopping it.

A column would have been an administrator-editable answer to a question that is not an
administrator's, and the same list has to be true in `apps/web` and `apps/mobile` — which read
`@jeiger/contracts`, not the table. `ProfileField.sensitive` is computed in `toField()`.

The migration corrects the three rows P16 seeded `public` **only where `updated_by IS NULL`**, so an
administrator's own decision is never overwritten; on a fresh installation the statement matches
nothing.

### 4. The completion weighting ships uniform, which is not a guess

`profile.completion_weights` defaults to `{}`, and an element with no entry weighs **one**
(`computeProfileCompletion`). That is the _absence_ of a weighting — the only one that expresses no
product preference — which is why this key has a default at all while the ranking weights of PRD §12
question 8 have none. A weight of zero removes an element rather than leaving it permanently
incomplete, and 100 is exact: `Math.floor`, because a profile with one thing left to do must not
round up to finished.

The elements are **derived, not listed**: the five things a `PROF-1` profile is (name, bio, home
location, language, photo) plus every catalogue field **the caller's country offers them** — so a
field a jurisdiction hides never counts against somebody who is not allowed to answer it.

### 5. Statistics come from a registry, because two of the three belong to modules that do not exist

`users.created_at` is `identity`'s, `rsvps` is P48's and `reviews` is P22's. `ProfileStatRegistry` is
the fifth use of the contributor pattern in this repository; `identity` registers `member_since` in
its own `onModuleInit`, and a statistic nobody contributed is **absent rather than zero** — "0
reviews" and "reviews do not exist in this deployment" are different statements. Which statistics are
_shown_, and in what order, is `profile.visible_stats`, defaulting to the three feature map §2 names.

### 6. Badges are administrator decisions, and a revocation keeps its row

`BADGES` catalogues the six the documents name (`elite_gold`, `elite_black`, `meetup_plus`,
`super_organizer`, `photo_verified`, `id_verified`) and no more. §16's "Rule engine, thresholds,
approve/revoke" is only half built here: `awardedBy` records where each badge is _expected_ to come
from once P22, P26 and P70 land, so those prompts claim their rows rather than inventing a second
table. Every grant and revocation carries `AdminReasonSchema` and writes `admin_audit` inside the
same transaction; `status = 'revoked'` keeps the row, because "did this account ever hold Elite?" is
the question an appeal asks. `permission.badge.manage` is its own permission (feature map §40 files
badges under Users ▸ Elite/Recognitions) granted to the Community Manager: a recognition is awarded,
not enforced.

### 7. A profile is visible to signed-in accounts, and an invisible one is a 404

`PROF-1` calls it a "unified public profile" and no document says whether a logged-out visitor may
read one — while the profile carries dating answers. Shipping it open is the direction that cannot
be taken back, so `GET /profiles/:userId` is not `@Public()`. PRD §12 question 51 records it, beside
question 46's identical question about the photos.

An invisible profile answers **404, not 403**: "there is a profile here you may not see" confirms an
account exists at that id and, once P24 registers blocks, that somebody blocked the caller.
`ViewerRelationRegistry` carries both questions from the start — `isMatch` (P65) fails **open** to
`stranger`, `isBlocked` (P24) fails **closed** to blocked — because a preview endpoint that ignores
blocks is a privacy hole and the alternative to a seam is P24 reworking every read here.

### 8. Spotify stores artists and never a token

`spotify.integration` is a config row on the `oauth.providers` precedent — the editable half only
(enabled, client id, endpoints, scopes); `SPOTIFY_CLIENT_SECRET` is an environment value and a
provider whose secret is not deployed resolves **disabled**. The endpoints are Spotify's published
Authorization Code flow ones, verified against its Web API documentation rather than recalled.

The authorization code is exchanged, the top artists are read once, the list is written as the
`spotify_artists` field value, and both tokens are discarded inside `SpotifyHttpClient`. The port has
one method and it returns artists, so there is no shape on the boundary that _could_ carry a
credential. Storing a refresh token would mean a new AES-256-GCM column, a rotation story and a
revocation story for a display list a user can refresh by pressing Connect again. The cost is that
disconnecting cannot revoke Spotify's own grant — PRD §12 question 50.

`PROF-2`'s limit of ten is the catalogue's `maxSelections`, applied by **truncating** rather than
refusing, so a user with fifty top artists gets their top ten instead of a 422 they cannot act on.

### 9. `request.ageYears` is a global guard over a cached _birthdate_

An age is wrong the morning after a birthday, so the cache holds the birthdate and the age is
computed per request; the TTL is then a plain hour rather than something that has to track midnight
in a timezone nobody has established. "Not answered" is cached too, because most accounts have no
birthdate. The cache **fails open** (read through to PostgreSQL) and the value **fails closed** (an
age that cannot be established is left absent, which `evaluateEligibility` already denies on), and
the guard never refuses — a cache blip must not 403 a route with no age rule on it.

It is a guard rather than middleware because middleware runs before `JwtAuthGuard` and an age needs
an account; it is declared between `JwtAuthGuard` and `CaptchaGuard` in `app.module.ts`, and Nest
runs global guards in declaration order before a route's own `RequiresGuard`.

## Consequences

- **The `can()` pipeline's age dimension works for the first time.** Every `eligibility_rules` row
  with a `minAgeYears` denied everybody until this prompt; it now denies only accounts that are too
  young or have not given a birthdate.
- **`modules/content` gave up the `profile` media owner and gained one narrow export.**
  `MEDIA_LOOKUP` (`countFor`, `profileMediaIds`) is bound `useExisting: MediaStore`, the arrangement
  `REJECTED_HASH_LOOKUP` already uses. Keeping the two seams in opposite directions is what stops the
  pair becoming a module cycle. A profile's photos are now visible to other signed-in accounts, where
  P17 showed them only to their owner.
- **`ProfileModule` became `@Global()`** and moved to the end of both composition roots. It exports
  `ProfileFieldService`, `ProfileStatRegistry`, `ViewerRelationRegistry` and `ProfileAgeService`; it
  reaches `LocationService`, `CatalogService` and `MEDIA_LOOKUP` through interfaces and reads no
  other module's tables.
- **The erasure receipt grew from one number to three**, and `identity`'s export builder did not
  change — which is the registry working.
- **Nine config keys and one environment variable are new.** Eight `profile.*` and
  `spotify.integration`; `SPOTIFY_CLIENT_SECRET`, optional, whose absence disables the integration.
- **Five PRD §12 questions were raised rather than answered** (48–52). Every working answer is one
  config write or one contributor registration away from being reversed.

## References

- PRD `PROF-1`, `PROF-2`, `PROF-3`, `PROF-5`; §12 questions 42, 43, 46, 48–52
- PDD §5.2 (`profiles`, `profile_field_values`), §6 step 2, §11 (`profile.updated`)
- Feature map §2 (every row), §16 (recognitions), §30 (verification badges), §40 (Users ▸
  Elite/Recognitions; Profiles ▸ Field Catalog)
- [ADR-018](ADR-018-phone-oidc-and-modes.md) — Date Mode and its precondition
- [ADR-019](ADR-019-account-security-and-data-rights.md) — the data-rights registry
- [ADR-023](ADR-023-taxonomy-and-catalogs.md) — the field catalogue, and `CA` as ISO-3166-1
- [ADR-024](ADR-024-media-pipeline-and-moderation.md) — the media owner registry
- Spotify Web API: Authorization Code flow; `GET /me/top/{type}` (`user-top-read`)
