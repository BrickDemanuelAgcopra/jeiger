# ADR-182 — Tournaments for premium organizers

- **Status:** Accepted (working defaults, owner request 2026-11-25; the owner may change them)
- **Date:** 2026-11-25
- **Tasks:** TASK-244, TASK-244a–f, TASK-245–248
- **Refs:** PRD `TRN-1`–`TRN-12`, §3.2, §12 q1352–q1361 · PDD §4, §8.14, §21 · ADR-021, ADR-180, ADR-181

## Context

The owner asked for organizer-run tournaments in seven sports, available only to organizers with a paid
subscription, with free or paid participant entry and every rule controlled from the Super Admin, and attached
a draft design. Research (`docs/research/tournaments/report.md`) found that every named
competitor gives bracket generation away free and none of the small apps collects entry fees, that governing
bodies disagree on scoring, tiebreaks, forfeits and handicaps, that Stripe Connect cannot onboard Philippine
organizers, and that entry-funded prize pools collide with PRD §3.2 and Philippine EO 13.

## Decision

1. **A new `tournament` module** owns the competition layer; the engine (draws, seeding, byes, advancement,
   score validation, the tiebreak builder, transition tables) is pure code in `packages/contracts/src/tournament-*.ts`
   with property tests, following the RPS standings precedent. Money, courts and events are reached only
   through the commerce, restaurant and event ports.
2. **Rules are versioned rulesets, not loose config.** Scalar policies are `config` rows (PDD §21); each
   sport's rules are an admin-edited ruleset row validated by a strict zod schema, immutable once published and
   snapshotted into the tournament at publish (q1353).
3. **Premium only through `can()`.** Five organizer feature keys, granted only by paid organizer plans (q1355);
   no plan or region branch in code. A completion grant recorded at publish lets a tournament finish, refund
   and export after a lapse (q1358).
4. **Money on existing rails.** US card entry on the paid-ticket path with payout after the event (q1357);
   offline payment with a named verifier where card is not offered (Philippines at launch, q1354); the platform
   fee is a `fee_schedule` stream (`tournament_entry_fee`, q1359). No entry-funded prize pools (q1352).
5. **One sport at a time.** Pickleball first; each sport is a ruleset schema, an engine adapter and its own
   flag, turned on in production only after its tests pass (q1361).

## Consequences

- R1 ships an engine other sports extend by adding a schema and a validator, never by branching core code.
- A ruleset edit never changes a published tournament; disputes and refunds stay explainable.
- Philippine organizers collect fees offline until a provider (PayMongo or Xendit) approves JEIGER (q1354).
- Golf handicaps are entered, never computed as an index (q1356); bowling scores are entered by hand until a
  scoring vendor grants access (TASK-243q).
