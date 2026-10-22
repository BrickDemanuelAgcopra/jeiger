- [x] TASK-087c · 2026-09-24 · EVT-10 · **Instant Match via event QR** — `EVT-10`'s third feature,
      feature map §11 row 14.

  **The specification is one table row and PDD says nothing**, so most of the work was again
  deciding what not to invent: `| Instant Match at events via QR | Scan | Host event | QR identity
service, event access rules | B |`. Two things in the repository had to be kept away from it —
  P68's Liked You already calls liking back "instant match" (q393, an ordinary like with no code and
  no event), and P86a's `rsvps.qr_token_hash` is an **attendance** credential an organizer scans,
  which reused here would have let one attendee check another in.

  **Showing the code is the consent, so the code is single-use** (ADR-108 §1, q670). The holder
  presses nothing when their code is scanned, so the credential has to carry their agreement by
  itself. `event_dating_codes` is ADR-054's recipe with ADR-103 §6's rotation _and_ a spent stamp:
  256 bits, only the SHA-256 kept, looked up scoped to its event, `UNIQUE (event_id, user_id)` so a
  mint replaces the last, and `(used_at IS NULL) = (used_by IS NULL) = (match_id IS NULL)` so a row
  that says "nobody has scanned this" stops saying so the moment somebody has (P58). It has no TTL
  of its own — P86a's arrangement, bounded by the event's window — because inventing one would have
  been a third number with no source. Re-presenting a spent code from the **same** account answers
  the same match rather than 409, so a retry is not a lost match.

  **A scan makes a match and writes no like** (§2, q668). Nothing may put a like in somebody's
  mouth, so `dating_swipes` is untouched and `matches.origin` (`MATCH_ORIGINS`, written as the plain
  catalogue-interpolated `IN` form so `check-catalogues.test.ts` watches it) with
  `matches.origin_event_id` records what it was, paired by a CHECK and fixed at creation — a pair
  that is already matched keeps its row, its origin and its timer. The backfill is `mutual_like`,
  which every existing row is, and the migration then **drops the default** so a writer that forgets
  the column cannot quietly assert a mutual like. `createFromEventScan` shares `ensureChat`, so the
  mover, the expiry, the chat and the "It's a match" notification are P67's unchanged.

  **The claim runs inside the transaction that inserts the match** (§3): two people presenting one
  code take two different pair locks and then serialise on the code row, and the loser's
  `UPDATE … WHERE used_at IS NULL` matches nothing, so its throw rolls the match back with it.
  Deliberately _unlike_ P58's "raise a refusal outside the transaction" — nothing here needs
  recording, and the rollback is the point.

  **No feature key** (§4, q543 — seventh sighting): §29 sells no tier, so one would refuse every
  account at `can()`'s `plan` step. The capability is the `instant_match` flag with an empty `gates`
  list, asked with `isOn()` in the service (P82b) at **both** acts that begin something and at
  neither read, and both routes are waived `universal` in the sweep.

  **"Event access rules" is one config row** (§5, q671): `dating.instant_match_rules` (region) —
  which kinds (`RSVP_EVENT_TYPES`: the ones that have an attendee list) and the window. A **working**
  default, the opposite way round from `moderation.thresholds`, because every field is a
  _restriction_ and no row would mean no window and no kind list; what keeps a fresh install closed
  is the flag. The two offsets are `RSVP-3`'s scanner window, the only one any document states
  around an event, and `instantMatchWindow` **is** `checkInWindow` with different numbers rather
  than a second copy of the arithmetic (P56).

  **The pair's own rules stay the engine's** (§6). The service asks the event, the flag, the code's
  shape before any lookup, the rules with the scanner's own place at the event, the code, the
  holder's place, and then `SwipeService.assertSwipeable` — where Date Mode, a block either way and
  "that person is not available" already live. The **actor's** Date Mode is `viewerFactsOf(…, place)`
  at each act, so P75's region rule applies. `instantMatchDecision` is asked twice with
  `holderAttending` optional ("absent means not known yet"), which is one ordering written once
  rather than two copies of it.

  **Attendance is the registry's optional hook** (§7, q669):
  `EventAttendanceRegistry.attendingAmong`, answered by `modules/rsvp` over `LISTED_RSVP_STATUSES` —
  P50's rule, a hook rather than a second registry. It **rejects** when a source throws, the
  opposite of `eventIdsFor` beside it, because an empty attendee list reads as "you are not on the
  list" to somebody standing in the room.

  §40 gives it no node, so `GET /admin/dating/match-rules` gains an `instantMatch` block and
  `apps/admin`'s Dating ▸ Matching Rules renders it beside the first-move table — explained, never
  edited, with `featureKey: null` (§8). The console's one-home table (`DATING_CONSOLES`) gains the
  config key and the flag, so the row is editable exactly where every other one is.

  **`AUTH-6` deletes both sides of a code.** Forgetting the _scanner_ instead was the first attempt
  and is wrong twice over: the CHECK pairs the three spent columns, so nulling `used_by` nulls
  `used_at` with it and the code becomes **unspent** — a copy of the holder's screen would work
  again — and what would be left says "shown, spent by nobody, for a match that no longer exists".
  Found by re-reading the diff, not by a gate.

  **Files.** `packages/contracts/src/instant-match.ts` (new: the window, `instantMatchDecision`,
  `instantMatchEventEligible`, `looksLikeDatingCode`, the rules schema and the wire shapes),
  `dating.ts` (`MATCH_ORIGINS`, `DatingMatchSchema.origin`/`originEventId`,
  `InstantMatchResultSchema`, the admin block), `config-keys.ts`, `flag-keys.ts`, `index.ts`;
  `apps/api/src/migrations/1789007500000-InstantMatchAtEvents.ts`;
  `apps/api/src/modules/dating/instant-match/` (`dating-code.token.ts`,
  `event-dating-code.entity.ts`, `instant-match.store.ts`, `instant-match.service.ts`,
  `instant-match.controller.ts`), `dating/dto/instant-match.dto.ts`, `dating-errors.ts`,
  `dating.module.ts`, `dating-data-rights.contributor.ts`, `matches/match.{entity,store,service}.ts`,
  `matches/match-projection.ts`, `swipes/admin-dating.controller.ts`, `dto/dating.dto.ts`;
  `modules/event/calendar/event-attendance.registry.ts`; `modules/rsvp/rsvp.store.ts`,
  `contributors/rsvp-registrations.ts`; `infra/database/entity-registry.ts`;
  `apps/admin/src/lib/dating-consoles.ts` and `app/(admin)/dating/matching-rules/page.tsx`;
  `docs/adr/ADR-108-instant-match-at-events.md`; PRD §12 q668–q672, PDD §4/§5.1/§10/§21, feature map
  §11 row 14; the two module READMEs.

  **Verification.** `pnpm lint typecheck test format:check` green across the monorepo; the full
  `test:integration` run green at **63 files / 1 103 passed, 6 skipped** (P57's rule: run it at a gate
  that did not obviously need it — and it did need it, because five suites hand-list `CreateMatches`
  and `matches.origin` is `NOT NULL` with no default). The OpenAPI surface digest was regenerated:
  exactly the two new bearer-secured paths.

  **51 new tests.** `instant-match-rules.test.ts` (19): the window asserted to **be**
  `checkInWindow` rather than to agree with it, both ends inclusive, the close measured from the end,
  `no_window` for an event with no start, the refusal ordering, an exhaustive sweep over kind ×
  status × start × clock × both attendances proving every catalogued refusal is reachable and nothing
  uncatalogued is answered, and the code's shape against 50 real mints.
  `instant-match.service.test.ts` (21, with the real `MatchService` and `SwipeService` underneath):
  one match with a chat and **no swipe row**, the code spent and the same match answered on a retry,
  a mint replacing the last so the old code is 404, a claim that loses a race making no match at all,
  the flag, Date Mode, both attendances, a 503 rather than a guess when the attendee list cannot be
  read, an unmatched pair answered like a block, and an existing `mutual_like` match keeping its
  origin. `event-attendance-registry.test.ts` (6): the two directions failing opposite ways. An
  `Instant Match (EVT-10)` block in `dating-matches.integration.test.ts` (5) against real PostgreSQL:
  both `matches` origin CHECKs, the spent-triple and not-self CHECKs, the mint replacing and the
  lookup scoped to its event, one match recording the scan with `dating_swipes` still empty, erasure
  taking both sides of a code, and **two scanners presenting one code making exactly one row**.

  **Mutation-checked in three places**, each failing exactly one test and no more: removing the
  holder-attendance re-check, ignoring the claim's answer (only after a test was added for it — the
  first attempt was caught earlier by the spent stamp and proved nothing), and dropping
  `WHERE used_at IS NULL` from the claim, which makes the concurrency test produce two matches.

  **Walked against a live `api-core`** (P85d's rule, and the sixth prompt running where it is the
  only thing that can find something). The migration applied to a database holding 37 real `matches`
  rows and backfilled them all `mutual_like`; `db:seed` wrote the config row and the flag **off**.
  With the flag off, minting is `403 {"reason":"flag"}` before anything else is asked. With it on and
  the process restarted (the resolved flag is cached, so a restart is the probe): a mint answers a
  43-character code with the window and `open: true`; a non-attendee is `409 scanner_not_attending`
  carrying `opensAt`/`closesAt`; scanning your own code is `400`; a malformed code and a real code
  from nowhere are the **same** 404 sentence; Bob's scan is `201` with `origin: "event_qr"`,
  `originEventId` and a conversation; his retry is the same match with `created: false`; an attending
  third party gets `409 code_used`, and after Alice re-mints, `404` for the replaced code and `201`
  for the fresh one. The database then holds two `event_qr` matches at that event, a code spent by
  its scanner naming a match, a 64-character hash — and **zero `dating_swipes` rows**.

  Four things the walk found that no gate would have: registration answers the token under `tokens`,
  Date Mode needs a verified phone (a precondition this feature does not own, so the fixture writes
  `profiles.dating_enabled` the way `seedDaters` does), `PUT …/rsvp-settings` requires `maxGuests`
  and refuses a `null` capacity on this plan, and a `taskkill` on port 3001 returns before the port
  is free — so a restart that is not waited for leaves the old process serving the cached flag, which
  reads exactly like the flag not working.
