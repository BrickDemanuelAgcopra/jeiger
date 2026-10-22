- [x] TASK-087d · 2026-09-24 · PROF-6 · **Recommend a profile to a friend** — the app-only
      single-use deep link, the sharing flag and referral analytics; feature map §2 row 22.

  **The specification is one PRD line and one table row**, PDD names no table, §29 sells no tier
  and §40 gives it no node — so, the fourth prompt running, most of the work was deciding what not
  to invent. Three facts about the platform shaped it: a profile is signed-in only on purpose
  (q51), every bearer credential here is ADR-054's, and the closest sibling (P69's Share Date) is a
  _live view that is never spent_ rather than a single-use introduction.

  **Reading never spends it; the answer does** (ADR-109 §1). The two acts are split the way an
  invitation's are: `GET /recommendations?t=` is idempotent, because a link is read by things that
  are not a decision — a messaging app's preview fetcher, a double tap, a backgrounded browser, a
  retry — and a design where any of those burns it is one that fails at random with the sender
  finding out. `POST /recommendations/accept` spends it under the row's own lock. Accepting again
  from the **same** account answers the same profile with `accepted: false`; from anybody else, 409.

  **The read answers two display names and the account id waits for the accept** (§2). That is
  what keeps `PROF-6` inside q51: a landing page showing a photograph and a bio to whoever holds
  the link would publish a profile to somebody not signed in. Both routes are therefore
  **authenticated**, which is where this parts company with every other bearer link here — an
  invitation, a gift code and a survey name an event, a product or a booking, and this names a
  _person_. It is also what makes the link honestly "app-only": the web page has nothing to draw
  but an invitation to open the app.

  **Minting does not rotate** (§4, q674). Every other credential replaces the last on each mint;
  a recommendation is a message to a _particular friend_, so a second mint is a second link — the
  alternative tells the first recipient "the person who sent this turned it off" about something
  that never happened. `profile.recommendation_rules` (`expiryHours` 168, `maxLive` 25, `global`)
  bounds it instead: a working default because both numbers are restrictions, the
  `dating.instant_match_rules` posture (q673). The cap is counted under the sender's advisory lock.

  **The sharing flag is the subject's, and it is an `allow`** (§5). `allowProfileSharing` is the
  only `allow` among four `hide`s, because it governs an act a **third party** performs — "may
  they", not "is mine shown". It ships `true`, the second exception to the block's own rule, on
  `dmControl: 'anyone'`'s argument: the link discloses nothing a signed-in account could not
  already read, so shipping it off would withhold no disclosure and deliver a feature that works
  for nobody. What keeps `PROF-6` closed is the flag. **Only a decision refuses**: an account with
  no `profiles` row has said nothing, and the default answers.

  **A link is not for the people it is about** (§3): the sender and the subject are 409
  `recommendation_own_link` before the claim, backed by a CHECK — Alice checking what her own link
  looks like must not burn it.

  **No feature key** (§7, q543 — eighth sighting): the `profile_recommendations` flag with an
  empty `gates` list, asked with `isOn()` in the service (P82b), at minting and accepting only.
  Reading and revoking ask neither, so switching it off stops new introductions rather than
  stranding a link somebody holds or stripping a sender of the ability to withdraw one.

  **Referral analytics is `ReferralRecorder` in `modules/profile`, not `analytics`** (§6). The
  placement rule both existing recorders were written under is that a recorder moves there once
  **two** modules produce its steps; `ProfileRecommendationService` produces all four of
  `REFERRAL_STEPS`. `opened` is first reads only. The console's figures are **recomputed from the
  rows**, and an unmeasured acceptance rate is `null` rather than zero. The counter needed a panel
  (`test/infra/observability.test.ts` sweeps for an instrument nobody plots), so it has its own
  dashboard and PDD §17 gained the row — a dashboard the test requires and the document does not
  name is one nobody agreed to keep.

  **The console explains and adds no §40 node** (§8): `GET /admin/profile/recommendations` under
  `permission.catalog.read` — what the Profiles node already asks for — rendered on the existing
  Profiles page, because a child §40 does not give would break the only thing keeping that
  catalogue honest.

  **Files.** `packages/contracts/src/profile-recommendation.ts` (new: the token shape, both link
  surfaces, `ProfileRecommendationRulesSchema`, `recommendationExpiresAt`, the two refusal
  catalogues, `REFERRAL_STEPS`, `referralInsights`, the wire and admin shapes), `profile.ts`
  (`allowProfileSharing`), `account-data.ts`, `config-keys.ts`, `flag-keys.ts`, `index.ts`;
  `apps/api/src/migrations/1789007600000-CreateProfileRecommendations.ts`;
  `apps/api/src/modules/profile/recommend/` (`recommendation.token.ts`,
  `profile-recommendation.entity.ts`, `.store.ts`, `.service.ts`, `.types.ts`,
  `recommendation-errors.ts`, `recommendation.controller.ts`, `admin-recommendation.controller.ts`,
  `referral.recorder.ts`), `dto/recommendation.dto.ts`, `dto/profile.dto.ts`, `profile.module.ts`,
  `profile-data-rights.contributor.ts`; `infra/database/entity-registry.ts`;
  `telemetry/metrics.constants.ts`; `infra/observability/dashboards/jeiger-profile.json`;
  `apps/admin/src/lib/server/profiles.ts` and `app/(admin)/profiles/page.tsx`;
  `docs/adr/ADR-109-recommend-a-profile.md`; PRD §12 q673–q679, PDD §5.2/§17/§21, feature map §2
  row 22; the `profile` and `analytics` READMEs.

  **Verification.** `pnpm lint typecheck test format:check` green across the monorepo — the api
  project at **443 files / 8 308 passed, 1 skipped**. `test:integration` green on the three suites
  this touched (`profile-recommendations`, `profile`, `account-erasure`: 3 files, 40 tests); the
  two existing ones needed the new migration added to their hand-listed subsets, which is P86c's
  rule catching itself. The OpenAPI digest was regenerated: exactly the six new bearer-secured
  paths.

  **60 new tests.** `packages/contracts/test/profile-recommendation.test.ts` (15): the token shape,
  the link builder refusing a token it did not mint, a non-http origin and a scheme that is not a
  scheme, the expiry arithmetic, the `.strict()` rules object, both refusal catalogues complete in
  both directions, the closed step list (and that `expired` is deliberately not in it), and an
  acceptance rate that is `null` rather than zero and cannot exceed one.
  `apps/api/test/modules/profile/profile-recommendation.service.test.ts` (28, against an in-memory
  store): the link answered on both surfaces with only the hash stored, a second mint **not**
  replacing the first, the flag at both acts and at neither read, a block as 404, the subject's
  switch refusing and the sharer's deciding nothing, a subject with no `profiles` row allowed, the
  cap and an expired link freeing a place, the read answering no account id and counting one open
  over three reads, the four refusals in order, the retry, the second person's 409, the sender and
  the subject refused without spending, the revoke working with the feature off and being
  idempotent, and the figures recomputed. Three more in `profile.service.test.ts` for the DTO sweep
  below. `test/integration/profile-recommendations.integration.test.ts` (14) against real
  PostgreSQL: all six CHECKs constructed as states the constraint refuses, the three conditional
  writes, **two people answering one link making exactly one accepted row**, and erasure taking all
  three roles by deleting rather than detaching.

  **Mutation-checked in four places**, each failing exactly the tests it should: dropping
  `WHERE accepted_at IS NULL AND revoked_at IS NULL` from the claim, dropping
  `WHERE opened_at IS NULL` from the open stamp, removing the own-link guard, and removing the DTO
  property — the last of which **passed** against the first version of that sweep, which is how the
  sweep got rewritten.

  **Walked against a live `api-core`** — the seventh prompt running where that found something no
  gate could, and this time it found two.

  **The sharing flag was unreachable** (q679). `allowProfileSharing` shipped in the schema, the
  default, the migration, the service, the admin view and eleven tests — and not in
  `ProfilePrivacyDto`, so `forbidNonWhitelisted` answered `PATCH /me/profile` **400** and the
  switch could not be set at all. Every gate was green, because the rule was right and nothing in
  the repository modelled what the pipe does with a key. The fix is the property plus a sweep that
  runs the pipe's own options (`whitelist`, `forbidNonWhitelisted`) over the real DTO for every key
  in `DEFAULT_PROFILE_PRIVACY`. The **first** version of that sweep compared
  `Object.keys(plainToInstance(...))` and passed with the property removed — `plainToInstance`
  copies unknown keys and only `validate` applies the option — so the mutation check is what made
  the test worth having.

  **A fresh account has no display name to answer with** (q678). Registration writes
  `users.display_name` and no `profiles` row, and `PROFILE_NAMES` reads `profiles.display_name`, so
  the read's _whole_ payload was `null` for both people. That is P42's port behaving as documented;
  this is the first caller whose entire answer is those names.

  The rest of the walk: with the flag off, minting is `403 {"reason":"flag"}` before anything else
  is asked — and the resolved flag is cached for 60 s, so a restart inside that window still reads
  it off, which looks exactly like the flag not working. With it on: a mint answers a 43-character
  token on both surfaces with a 7-day lifetime and a 64-character hash in the row and no plaintext
  anywhere; three reads by two people leave it unspent with one `opened_at`; Alice's and Bob's
  accepts are 409 `recommendation_own_link`; Cara's is 200 with the account id; her retry is
  `accepted: false`; Dan's is 409 `recommendation_used`, and he can no longer read it either. A
  forged 43-character token is 404, a malformed one is a 400 from the pipe (the shape check in the
  service is the backstop for a non-HTTP caller), and signed out is 401. A second mint is a second
  live link; a revoke is 410 for its holder and 404 for somebody else's; the cap refused Alice's
  twenty-sixth live link with exactly 25 open and Bob's own unaffected. The admin view is 401
  signed out, 403 for a consumer, and for a Super Admin answers the flag, the two rules and the
  four recomputed figures. Erasure is proved by the integration suite rather than by the walk:
  `DELETE /me/account` revokes every session including the caller's, so the immediate-erasure route
  cannot be reached with the same token.

  **And one local-setup trap worth naming**: `db:migrate` run with the `jeiger_admin` URL creates
  the table owned by `jeiger_admin`, and `jeiger_api` — which owns every other table — then gets
  `permission denied for table profile_recommendations` on the first request. The bootstrap grants
  future objects **created by `jeiger_api`**; in staging and production the migration job runs as
  that role, so this is a local mistake and not a defect, but it reads exactly like one.
