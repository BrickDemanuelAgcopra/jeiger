# `modules/tournament`

Tournaments for premium organizers — PRD §6.11a (`TRN-1`–`TRN-12`), PDD §8.14,
ADR-182, PRD §12 q1352–q1361. TASK-244b is the core: rulesets, tournaments,
divisions, free registration with doubles partners and a waitlist, and the draw.
Paid entry (244c), scheduling and scoring (244d), the web pages (244e) and the
admin consoles follow.

## Layers

| Layer                          | Where                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| Engine (pure, property-tested) | `packages/contracts/src/tournament-{rulesets,draws,standings,states}.ts`                          |
| Records and views              | `packages/contracts/src/tournament-records.ts` — CHECK catalogues, sport flags, `.strict()` views |
| Tables                         | `src/migrations/1789014000000-Tournaments.ts`                                                     |
| SQL                            | `tournament.store.ts` (one store, every statement; `UPDATE … RETURNING` in a CTE)                 |
| Gating                         | `tournament-gate.service.ts` — `can()`, limits, the completion grant, the sport flags             |
| Admission                      | `tournament-admission.ts` (pure `settleDivision`) + `tournament-admission.service.ts`             |
| Draw                           | `tournament-draw.ts` — engine output → stages and matches; seed order                             |
| Services                       | `tournament-ruleset`, `tournament-organizer`, `tournament-registration`, `tournament-read`        |
| Money (TASK-244c)              | `tournament-money.ts` (pure share arithmetic) + `tournament-payment.service.ts` + the listener    |
| Sweep (TASK-244c)              | `tournament-jobs.module.ts` — queue `tournament`, `tournament.sweep_cron`, `api-worker` only      |
| Erasure / export               | `tournament-data-rights.contributor.ts` (also in `api-worker`)                                    |

## Routes

| Route                                                                                                                                      | Gate                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `GET /admin/tournament-rulesets`, `GET …/:rulesetId`, `GET /admin/tournaments`, `GET …/:tournamentId`                                      | `@AdminOnly()` + `permission.community.read`                                                                  |
| `POST /admin/tournament-rulesets`, `PATCH …/:rulesetId`, `POST …/:rulesetId/{publish,retire,versions}`                                     | `@AdminOnly()` + `permission.tournament.rulesets`, audited                                                    |
| `POST /tournaments`, `PATCH /tournaments/:id`, `POST …/divisions`, `PATCH …/divisions/:divisionId`                                         | `@Requires('tournament.create')` (drafts only)                                                                |
| `POST /tournaments/:id/publish`                                                                                                            | `@Requires('tournaments.per_month')`; `tournament.create` and `tournament.divisions_max` asked in the service |
| `POST …/registration/{open,close}`, `POST …/draw`, `PUT …/entries/:entryId/seed`, `POST …/staff`, `DELETE …/staff/:userId`                 | `TournamentGate.assertMayRun` (completion grant), waived `universal`                                          |
| `POST /tournaments/:id/cancel`                                                                                                             | ownership alone, waived `universal`                                                                           |
| `POST …/divisions/:divisionId/entries` (Idempotency-Key), `POST …/entries/:entryId/{partner/accept,partner/decline,offer/accept,withdraw}` | flags in the player's context, waived `universal`                                                             |
| `GET /tournaments/:id`, `GET …/divisions/:divisionId/{entries,draw}`                                                                       | `@Public()`; a draft or a switched-off sport is a 404                                                         |
| `GET /tournaments` (browse), `GET /tournament-rulesets?sport=` (TASK-244i)                                                                 | `@Public()`; only the sports whose flags are on for the visitor; published rulesets only                      |
| `DELETE /tournaments/:id/divisions/:divisionId` (TASK-244i)                                                                                | `@Requires('tournament.create')`; a draft's is deleted, a published one with no place held is cancelled       |
| `POST /tournaments/:id/invitations/claim` (Idempotency-Key, TASK-244i)                                                                     | the signed-in account holding the emailed token; `InvitationThrottle()`; waived `universal`                   |
| `GET /me/tournaments`, `GET /me/tournaments/:id`, `GET /me/tournament-entries`                                                             | the caller's own                                                                                              |
| `POST …/entries/:entryId/checkout` (Idempotency-Key)                                                                                       | the caller's own share; flags in the player's context, waived `universal`                                     |
| `POST …/entries/:entryId/payments/:paymentId/{mark-paid,mark-refunded}` (Idempotency-Key, `reference` required)                            | organizer (`assertMayRun`) or a `director` staff row; audited; waived `universal`                             |

## Rules worth knowing

- **Completion grant (q1358).** `completion_grant_at` is written at publish. The run routes ask
  `can('tournament.create')` and let **only a `plan` refusal** through for a tournament with a
  grant; flag, geo, mode and role refusals still refuse. Publishing, a new division and a fee are
  never covered.
- **Capacity** is a sum across rows: every admission write takes
  `pg_advisory_xact_lock(hashtextextended('tournament-division:<id>', 0))` and settles lapsed
  partner invitations and waitlist offers first (`settleDivision`). Registrations hold the
  tournament row `FOR SHARE`, so they overlap each other but not an organizer's move.
- **Rulesets** are immutable once published (a trigger allows only `published → retired` and
  erasure forgetting the author); a change is a new version under the same key. A tournament
  snapshots the settings at publish.
- **Paid entry (TASK-244c, `TRN-5`).** A priced division asks `tournament.paid_entry` and needs
  a rail in the region's `tournament.payment_rails`. `entry_fee_minor` is **per player**: a paid
  entry that gets a place is `pending_payment` until `payment_due_at` (card:
  `tournament.entry_hold_minutes`; offline: `tournament.offline_payment_hours`) and each accepted
  member pays their own **share** (`tournament_entry_payments`, terms frozen when it opens); the
  entry is confirmed when every share is paid. Card goes through `TOURNAMENT_ENTRY_BILLING`
  (refused `payee_unpayable` while the organizer has no payouts-enabled Connect account); offline
  is marked by a director or the organizer with a reference, audited. A payment that lands while
  the entry still holds its place is honoured; money for a released place is refunded in full,
  never admitted. A withdrawal refunds a confirmed entry by `tournament.refund_schedule` (the fee
  by `tournament.platform_fee_refundable`) and anything else in full; a cancellation refunds every
  paid share in full; locking the draw withdraws an entry still waiting for payment and refunds
  whatever it paid in full. Refunds are decided under the division lock and made after the commit; the
  sweep retries a failed one, decides shares an erasure left, and pays each card share out after
  `ends_at`. Not built: disputes announced to this module (a disputed charge simply is not paid
  out).
- **Doubles window and offline-fee bills (TASK-244h, PRD §12 q1362, q1363).** Once any share of
  an entry is paid its hold runs `tournament.partner_payment_hours` from then (never shortened,
  never past the start; the draw lock still withdraws it unpaid), and the captain may pay a
  partner's share (checkout `paymentId`; `paid_by_user_id` on the share). After `ends_at` or a
  cancellation the sweep writes one `tournament_fee_bills` row per tournament from the offline
  shares that ended paid (`none` at 0) and charges the organizer's saved card off-session
  (`TOURNAMENT_ENTRY_BILLING.chargeFeeBill`, ledger type `tournament_fee_bill`), retried by
  `tournament.fee_bill_retry_hours`; spent, the bill is `failed` and the organizer `past_due`
  (`tournament_organizer_standings`), which refuses publishing a priced tournament
  (`fee_bill_past_due`) and nothing that runs one. Publishing a priced division the offline rail
  can pay at a fee above zero needs a saved card (`offline_fees_need_card`). The organizer pays
  by hand (`POST /me/tournament-fee-bills/:billId/pay`); an administrator reads and waives
  (`/admin/tournaments/:tournamentId/fee-bill`, audited).
- **Browse and the ruleset picker (TASK-244i, q1365).** `GET /tournaments` lists published,
  never draft, cancelled or archived, tournaments of the sports whose flags are on for the visitor,
  soonest first, keyset-paged on `(starts_at, id)` after the cursor's row (looked up, never
  decoded). `TournamentView.organizerName` comes through `PROFILE_NAMES`.
- **A partner by email (TASK-244i, q1366).** `partnerEmail` makes a partner row with no account:
  only the token's SHA-256 is stored (`invite_token_hash`), the address is sealed through
  `CONTACT_VAULT` (`tournament_entry_members.email`), and both are forgotten when the invitation
  is answered, lapses, is claimed (`claimMember`, one statement) or its captain is erased. The
  emailed link is `/tournaments/<id>/join?t=<token>`; the claim binds the account and accepts.
- **Divisions after publish (TASK-244i, q1367).** Before the draw a published division changes only
  its name and capacity (never below the places held, under the division lock); one with no place
  held may be removed (cancelled, its waitlist withdrawn).
- **Notifications (TASK-244i, `TRN-9`, q1368).** Services decide `TournamentNotice`s inside the
  transaction and `TournamentNotifier.send` enqueues them after the commit, each keyed on what it is
  about: entry confirmed, partner invited (account, email), waitlist offer, payment due, draw
  published, cancelled, fee bill failed. Copy: `notification/seed/tournament-copy.ts` (`en`).
  TASK-244d adds result to confirm, result disputed (or a correction held), result final, match
  scheduled and match called.
- **Scoring, rulings and courts (TASK-244d, `TRN-6`–`TRN-8`, q1370).** `TournamentMatchService`
  (`tournament-match.store.ts` for its SQL, `TournamentMatchesController` for
  `/tournaments/:id/matches…`): a report validated against the snapshot, confirmed or disputed by the
  other side or confirmed by itself after `tournament.score_confirm_hours` (delayed job
  `tournament-score-confirm` + the sweep); a director's ruling; a correction that re-seats unstarted
  matches or, when a started one would change, is held for a ruling (409 `ruling_required`,
  then uphold or reject); seats recomputed by `planSeats`; courts and times checked across every
  division (`scheduleProblems`); standings at `GET …/divisions/:divisionId/standings`.
- **Rating files and the JEIGER rating (TASK-248d, `TRN-12`, q1450–q1454).**
  `GET /tournaments/:id/exports/{dupr,usatt}` (`TournamentExportService`): the organizer or a
  director, `tournament_rating_exports` and the sport's flags in their context, the sport's own
  format (else 422 `export_unavailable`); rows from the pure `duprMatchesCsv` / `usattResultsCsv`.
  `GET /me/tournament-ratings`, `GET /tournament-ratings/:userId` (`TournamentRatingService`,
  `tournament_ratings`, 404 across a block). The match service publishes `tournament.match.final`
  after a result becomes final; `TournamentRatingListener` enqueues `tournament-rating-record` keyed
  on the match id; the worker records it once (`tournament_rating_matches`) and rates each ended
  period as one Glicko-2 batch (`tournament-rating-close` + the sweep).
