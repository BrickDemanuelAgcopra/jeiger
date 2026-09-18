# ADR-078 — Person verification, the mandatory-region gate, Travel Mode and spoof detection

**Status** Accepted · 2026-09-18 · P70 · TASK-070
**References** PRD VER-1 · VER-2 (organizer) · GEO-3 · TS-3 (location spoofing) · AUTH-5 · AUTH-6 · PROF-5 ·
PDD §4 (`trust`: "verification workflows") · §6 step 3 · §15 ("column-level encryption for … ID data") ·
Feature map §4 (Travel Mode row), §30 (all three rows), §40 (Trust & Safety ▸ Verification) · PRD §12.1 #5 ·
PRD §12 q408–q419 · ADR-032 (trust) · ADR-058 (`EARNED_BADGES`) · ADR-072 (`TRUST_DETECTIONS`) · ADR-073
(`DATING_PROFILES`)

## Context

Feature map §30 row 1 asks for selfie verification "mandatory by region, badge, auto compare + human review,
retries, rejection, risk-triggered, under-age detection, ask match to verify"; row 2 for government ID "+
selfie, third-party provider (e.g., Veriff), country availability, ID badge"; row 3 for organizer
verification. §4 asks for Travel Mode ("Change city (premium)" — "virtual location manager, city catalog,
rules, spoof detection"). What already existed: the two badges catalogued `awardedBy: 'verification'`
(P18), `DATING_PROFILES.verified` reading them (P65), `TRUST_DETECTIONS` for a case a rule opens (P64), the
`verifications` table with an unused `organizer` kind (P19), the `travel_mode` flag gating
`geo.travel_mode` (P08), and `VERIFF_*` environment slots (TASK-002). No document names a face-compare
vendor, a threshold, a retry count, a spoof threshold or a travel duration.

## Decisions

### 1. Verification lives in `trust`, the badge in `profile`, and a port joins them

PDD §4 files verification under `trust`, so `trust/verification/` owns `person_verifications` and the review
queue. The badges are `user_badges`, which only `profile` writes, so the decision reaches them through a
new port, `VERIFICATION_BADGES` — the `EARNED_BADGES` shape with one rule reversed: **the latest
verification decision is the badge** (an approval restores a badge an administrator revoked earlier; a
re-verification removes one granted by hand), because each call is a new decision about a new attempt, not a
rule engine re-running (q410).

### 2. The rules are pure; nothing is decided by a machine until an administrator says so

`photoCompareDecision`, `idDecisionFromProvider` and `verificationStartDecision` live in
`@jeiger/contracts`. `verification.photo_rules` ships both thresholds **null**, so every selfie reaches a
person with the score beside it (q408); an under-age estimate never approves or rejects on its own — it
routes to a person and files a case. Failed attempts count against `verification.retry_rules` (3 in 30 days,
q409); a revocation does not.

### 3. Face compare is a port with `none`; ID verification is a port with Veriff

`FACE_COMPARE` receives media ids, never URLs, and its only shipped adapter answers "unavailable", which the
decision turns into the queue. `IdVerificationAdapter`'s one adapter follows Veriff's API reference:
`POST {VERIFF_BASE_URL}/v1/sessions` with `X-AUTH-CLIENT` (no signature on that route), `vendorData` = the
attempt id and nothing about the person; the decision webhook's `X-HMAC-SIGNATURE` is the lowercase hex
HMAC-SHA256 of the **raw** body, compared in constant time. Secrets are environment values; an adapter
without them resolves unavailable. The provider is called **before** the attempt row exists, so a refused
provider costs no retry.

### 4. What the table promises, and what it refuses to hold

One open attempt per account and kind (partial unique index), one row per provider session (what makes a
redelivered webhook idempotent under the row lock), a photo attempt has a selfie and no session and an ID
attempt the reverse, decided ⇔ `decided_at`, `revoked` ⇔ `revoked_at`. **No document number and no date of
birth are stored** — the provider's date of birth is read to answer "under age on the day" (q419) and
discarded. A reviewer's decision locks the attempt, re-reads its status and writes `admin_audit` in the same
transaction; badge, notice and case run after commit.

### 5. The selfie is ordinary media with a private owner type

`MEDIA_OWNER_TYPES` gains `verification` (owner = the account; only it may attach or see one through the
gallery), `media.public_owner_types` refuses it in its schema, and a reviewer sees it through a new narrow
content port, `MEDIA_EVIDENCE` (signed URLs, pending included), guarded by `permission.verification.read`.
The same private media is the organizer's evidence (q417).

### 6. The mandatory region is a flag, and a precondition of Date Mode

`photo_verification_required` (seeded off; `countries` targeting is the region, PRD §12.1 #5). Profile's
`DateModeVerificationRule` answers from its own badges: enabling Date Mode is refused with
`selfie_unverified`, and a fourth mode hook, `verification`, refuses every `DATE_MODE_GATED_KEYS` capability
at `can()` step 3 — so a dater already on when the region opted in is also gated. `ModeEligibilityContext`
gains the request's country and city for it. A request with no country is outside every region (q411).

### 7. Travel Mode moves where a dater appears, never which rules apply

Geo owns `travel_cities` (a catalogue of `city` nodes; public list, audited admin manager on
`permission.location.*`); profile owns `profile_travel`. `PUT /me/dating/travel` carries
`@Requires('geo.travel_mode')`; coming home is never gated. `DATING_PROFILES` places a traveller at the
destination's centroid for both the candidate origin and the people document (the cache fingerprint already
includes the location); the country — and every regional rule — stays home's. No duration (q414).

### 8. Spoof detection files, once a day, and keeps almost nothing

`POST /me/location/fixes` compares the fix with the connection's IP location and the previous fix
(`assessLocationFix`, `trust.location_spoof_rules`: velocity alone flags, a VPN alone never does, q412). The
previous fix is kept in Redis for `fixRetentionHours` **only where `privacy.location_history_lawful_basis`
allows**. A flag inserts a `location_spoof_findings` row (unique per account per day, signals and two
numbers, no coordinates) **before** filing through `TRUST_DETECTIONS`, so a failed filing is a row, not a
lost finding. The answer is the same receipt either way.

### 9. Ask match to verify, and organizer verification

"Ask match to verify" is a dating table, one row per match and asker, cascading with the match; the notice
names the asker by display name (q415). Organizer verification is P19's workflow with `subject_type = 'user'`
and the account's own `verification` media as evidence; P70 found an `organizer` kind could be filed on a
listing, and a kind is now refused on the wrong subject type (q416).

## Consequences

- The review queue works on day one with no vendor; choosing one is an adapter and two config writes.
- `api-worker` drains a new `verification` queue (`TrustJobsModule`) and scales on it.
- Four integration suites that hand-list migrations gained `CreateProfileTravel` and
  `CreateMatchVerificationRequests`; `account-erasure` and `profile` gained `CreateProfileTravel`.
- Admin screens (§40 Trust & Safety ▸ Verification, Travel manager) are TASK-074; consumer screens are
  TASK-072/073, whose deep link is `VERIFICATION_DEEP_LINK`.
