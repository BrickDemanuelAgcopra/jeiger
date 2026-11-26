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
| `GET /me/tournaments`, `GET /me/tournaments/:id`, `GET /me/tournament-entries`                                                             | the caller's own                                                                                              |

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
- **Paid entry** is refused with `paid_entry_not_available` (422) after asking
  `tournament.paid_entry`, until TASK-244c.
- **Notifications** (partner invite, waitlist offer, draw published — `TRN-9`) are not sent yet:
  the templates are a catalogue entry a later task adds.
