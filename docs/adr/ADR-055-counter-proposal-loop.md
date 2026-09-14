# ADR-055 — The organizer decides a round under the event lock; an approved share re-apportions in proportion and re-invites whoever it moved; every step opens a whole window and a due round lapses before its event expires; the funnel is one counter per step

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P47 · TASK-047
- **Refs:** PRD `CS-6` (and `CS-5`, `CS-7`, `NOT-2`, `AUTH-6`) · PDD §8.1, §8.2, §8.4, §17 (Event
  funnel), §21 (`event.counter_proposal_max_rounds`, `event.counter.auto_reverify_venue`,
  `event.invite_expiry_hours`) · feature map §12 · ADR-047 (observability) · ADR-052 (venue
  bookings) · ADR-053 (cost-share core) · ADR-054 (invitations) · PRD §12 questions 249–257 ·
  `apps/api/src/modules/costshare/README.md`

## Context

P46 left a counter-proposal as a `pending` `proposal_rounds` row nobody could decide. PDD §8.2
draws the rest:

```
CounterProposed ──organizer approve──▶ Accepted (event terms updated)
                └─organizer reject──▶ Invited (new round, round_no++)  until max_rounds → Rejected
```

and PRD CS-6 adds "renegotiation loop bounded by `event.counter_proposal_max_rounds` and
auto-expiry". PDD §8.4 makes re-asking the venue optional (`event.counter.auto_reverify_venue`,
default off), and PDD §17 wants an Event-funnel dashboard that P40 shipped as a placeholder.

Seven things were not written down anywhere: how the rest of the bill moves when one share
changes; what an acceptance of the old terms means afterwards; what happens to a round nobody
decides, and how long anyone has; how a new venue is asked; what gates the decision; what each
step tells whom; and what the funnel counts.

## Decision

### 1. An approved percentage re-apportions the rest in proportion (q249)

`reapportionForCounter` (pure, `engine/reapportion.ts`) puts the proposer at the proposed
percentage and splits `100 − pct` over the other parties — organizer included, rejected
participants excluded — **in proportion to what they held**, whole percentages by largest
remainder, ties to the earlier row. A party who paid nothing keeps paying nothing (so under
_Organizer covers all_ only the organizer moves); if every other party held 0 they split equally.
The result is not held to `costshare.pct_steps`, for the reason `EQUAL` is not (q234). The terms
become **`CUSTOM`** with the negotiated split in `custom_shares_json` — the split is no longer
the scheme's — and the event's `cost_scheme_id` follows. fast-check holds: total 100, proposer at
the proposal, nobody negative, a zero stays zero, `changed` names exactly the moved rows.

### 2. An acceptance of the old share is not an acceptance of the new one (q250)

Every other participant whose share moved and who had **accepted** goes back to `Invited`
(`terms_changed`, a new participant trigger), and every one who had not yet answered stays
`Invited`; both get a **freshly minted link** (the P46 mint, new hash, spent marker cleared) and
`new.event_invitation` carrying the new table. A participant with their own pending round keeps
it. Re-invitation consumes no round. A **time or venue** change does not re-invite — CS-6 and
the prompt speak of shares — but every other accepted participant is told
(`new.event_decision`, "changed the time or place").

### 3. A time or venue is the event module's to write and to announce (q253)

`EVENT_NEGOTIATION.applyNegotiation` gains `startsAt` and `venueBusinessId`, and
`announceScheduleChange` publishes the event module's own `event.updated` (`change: 'schedule'`),
so the indexer and `VenueBookingService.reconcile` hear a negotiated change exactly as they hear
an edit (withdraw a booking that no longer matches, request again if due, q229). With
`event.counter.auto_reverify_venue` on and the venue changed, the payload adds
`reverifyVenue: true` and reconcile requests the new venue **at once**, even before the event's
trigger point, while the negotiation is `Sent`, `PartiallyAccepted` or `Confirmed`. Cost-share
reads the config key; restaurant only honours the flag. Approving a venue is the organizer's
**`venue.book`**, asked through `can()` against the venue's categories when the approval binds it
(the P44 rule), and the venue must still be bookable. The estimate frozen at send is **re-priced
for the new venue** (override kept).

### 4. Every step opens a whole window; a due round lapses before its event expires (q251, q252)

A counter-proposal's round carries `expires_at = now + event.invite_expiry_hours` (new column;
PDD §21 has no separate key) and a delayed `round-expiry` job on the `costshare` queue. Every step
that asks somebody to act — a counter (the organizer), a re-invitation or a rejection with rounds
left (a participant) — **extends `events.invite_expires_at` to at least that window** and
schedules a new `invite-expiry` job; the old job finds a different instant and does nothing
(ADR-053's exact-expiry check). Bounded, because rounds are.

An undecided round **lapses**: `expired`, no `decided_by`, the participant
`CounterProposed → Rejected` (`round_expired`, new trigger), which may cancel the event. Because
the extension makes the round's job and the event's job due **at the same instant**, the
event-expiry move lapses every due round first and only then expires the event, closing rounds
still inside their window as `expired` (participants keep their statuses, q235). The outcome does
not depend on which job BullMQ runs first — found by the fake-clock test, where it did. A decision
on a round whose window has passed is refused under the lock with 410 `invitation_expired`, the
P46 rule for a link.

### 5. The decision is one move under the event lock

`POST /events/:eventId/proposals/:roundId/approve|reject`: event row `FOR UPDATE` through the
port, then the round `FOR UPDATE`, state/round/participant re-read, `nextParticipantState` with
the round number, `triggerForAnswers` for the event; terms, shares, links, the round's
`approved`/`rejected` + `decided_by` + `decided_at`, and the log commit together. Two decisions at
once: one 200, one 409 (integration test; failed with both locks removed). The route carries the
**send gate** (`event.create.<eventType>` from the body), `@RequiresIdempotencyKey()` (it mints
and sends links) and the invitation throttle (q254). **`event.participant.responded` is not
published** for an organizer's decision — its consumer tells the organizer what a participant did;
`event.confirmed` is.

### 6. Notifications for each step reuse the two P46 keys (q255)

`ProposalNotifier` composes `new.event_decision` sentences (q245): to the proposer on approve,
reject-with-rounds ("you can answer the invitation again", beside a fresh `new.event_invitation`)
and final reject; to other accepted participants on a time/venue change; to both sides when a
round lapses; to the organizer when the invitations expire. After commit, never throws, keyed on
the round (or the event and its expiry).

### 7. The console and the funnel (q256, q257)

`GET /events/:eventId/responses` is the organizer's only: counts by status, one row per
participant with share, `linkOpen`, `roundsUsed`, `pendingRoundId` and every round with its
proposal (venue by name) and outcome — never `decided_by` or a hash.

PDD §17's funnel is **one counter per step**, `jeiger.event.funnel{step, event_type}`, both
labels closed (`EVENT_FUNNEL_STEPS`: created, sent, accepted, confirmed, counter_proposed,
counter_approved, counter_rejected, round_expired, expired, cancelled), plus one
`analytics_events` row per step (`event_funnel.<step>`, `user_id` null) — written by
`EventFunnelRecorder` in `modules/analytics`, because `event` (created) and `costshare`
(everything else) both produce steps. A counter per step rather than per raw `from → to` pair
(P40's note): PDD §17 names steps, and the full history is `event_state_transitions`. The
dashboard carries PRD §9's two targets as stat panels — sent → confirmed ≥ 45%, counter-proposals
resolved without expiry ≥ 60% — plus the expiry rate, the rounds, the endings and the `costshare`
queue.

`proposal_rounds.decided_by` is personal data: `CostShareDataRightsContributor` forgets it and
keeps the decision (`retained`), and exports what a person decided (q244's P47 half).

## Consequences

- Migration `1789002900000-ProposalRoundDecisions`: `expires_at` (backfilled, **defaulted** so the
  previous release still inserts rounds after a rollback), `decided_by` only on
  approved/rejected, the transition log's participant CHECK rebuilt from the catalogue; down
  restores the old CHECK `NOT VALID` because the log is append-only.
- A negotiated split is `CUSTOM` even if the organizer chose `EQUAL`; a later P52 form must show
  it as such.
- The flow ratios on the dashboard are not cohorts; they need a range longer than the expiry.
- `EventNegotiationProvider` now depends on `EventEvents`; `NegotiationService` on the recorder
  and the notifier; `InviteExpiryProcessor` routes two job names.
- Not done: an organizer-initiated resend (q242), the web console (P53), the notification copy
  split by audience (q245).

## References

`apps/api/src/modules/costshare/negotiation/proposal-decision.service.ts`,
`negotiation/negotiation.service.ts` (`lapseRound`, `expire`, `extendExpiry`),
`engine/reapportion.ts`, `invitations/proposal-notifier.service.ts`,
`responses/event-responses.service.ts`, `proposals.controller.ts`,
`costshare-data-rights.contributor.ts`; `apps/api/src/modules/analytics/event-funnel.recorder.ts`;
`apps/api/src/modules/event/negotiation/event-negotiation.{port,provider}.ts`;
`apps/api/src/modules/restaurant/venue-booking.service.ts`; `packages/contracts/src/proposals.ts`;
`infra/observability/dashboards/jeiger-event-funnel.json`;
`apps/api/test/modules/costshare/proposal-decision.test.ts`, `proposal-seams.test.ts`,
`apps/api/test/integration/proposal-rounds.integration.test.ts`.
