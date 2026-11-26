---
paths:
  - 'apps/api/src/modules/tournament/**'
  - 'packages/contracts/src/tournament-*.ts'
---

# Tournaments: rulesets, gating with a completion grant, admission under a lock, draws

Patterns from TASK-244b (PDD §8.14, ADR-182). Loaded only for the paths above.

- **A premium capability that must outlive a lapsed plan (`TournamentGate`, q1358).** Drafting and
  publishing carry `@Requires('tournament.create')` (publish spends `tournaments.per_month` on the
  route and asks `tournament.create` in the service). The acts that **run** something already
  published carry no `@Requires()`: `assertMayRun` asks `can('tournament.create')` and lets
  **only a `plan` refusal** through when the row holds `completion_grant_at` (written at publish);
  a flag, geo, mode or role refusal still refuses. Cancelling asks ownership alone. Waive those
  routes `universal` in `requires-sweep.e2e.test.ts` with the reason, and never let the grant cover
  publishing, a new division or a fee.
- **Rules as versioned rows, snapshotted (q1353).** A ruleset's `settings` must parse with the
  sport's strict schema (`TournamentRulesetSettingsSchema`); a published row is frozen by a trigger
  that allows only `published → retired` and erasure nulling `created_by`; a change is a new
  version under the same key. A tournament copies the settings into `ruleset_snapshot` at publish
  and every later rule reads the snapshot, never the ruleset row. A new sport is a schema in
  `tournament-rulesets.ts`, an entry in `TOURNAMENT_SPORT_FLAGS` and a flag `tournaments_<sport>`.
- **Capacity is a sum, so it is counted under the division's advisory lock**
  (`divisionLockKey`), after a pure settle pass (`settleDivision`) that lapses doubles invitations
  and waitlist offers past their deadline and offers freed places to complete waitlisted entries —
  deadlines are settled by being touched, no job is the guarantee. Registrations hold the
  tournament row `FOR SHARE` (so they overlap and only the advisory lock serialises the count);
  organizer moves hold it `FOR UPDATE`.
- **Every admission and status write is a conditional `UPDATE` from the states the contracts
  tables allow** (`canTransition(TOURNAMENT_TRANSITIONS | ADMISSION_TRANSITIONS, …)`), so a racing
  second answer moves nothing. A draw is written once at the lock from the engine's output
  (`planDivisionDraw`); a bye is never a match, and the draw seed is written onto each entry.
- **Append-only logs that erasure may touch once.** `tournament_results` and `tournament_audit`
  refuse UPDATE and DELETE by trigger except an UPDATE that only nulls `actor_user_id`; the erasure
  contributor detaches entries and members (`Former player`), withdraws entries before the draw,
  cancels and detaches organized tournaments, and deletes staff rows.
