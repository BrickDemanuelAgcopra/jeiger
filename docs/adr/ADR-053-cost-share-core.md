# ADR-053 — Cost-share decides and the event module stores; schemes are rows gated by a capability; the engine and both machines are pure, and every move is one transaction under the event's row lock

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P45 · TASK-045
- **Refs:** PRD `CS-1`, `CS-2`, `CS-3`, `CS-7`, `EVT-7` · PDD §4, §5.2 (`events`,
  `event_participants`, `cost_share_schemes`), §6, §8.1, §8.2, §8.3, §18, §21
  (`costshare.pct_steps`, `event.invite_expiry_hours`, `event.counter_proposal_max_rounds`) ·
  feature map §12 · ADR-009 q4 · ADR-051 (event core) · ADR-052 (venue bookings) · PRD §12
  questions 234–240 · `apps/api/src/modules/costshare/README.md`

## Context

P43 created the columns PDD §5.2 puts on `events` for the negotiation (`state`,
`cost_scheme_id`, `estimated_cost_minor`, `invite_expires_at`, `max_rounds`) and on
`event_participants` (`share_pct`, `status`), wrote `state = 'Draft'` everywhere, and left them
to P45. PDD §4 gives the `costshare` module "schemes, apportionment, invitation forms,
proposal/counter-proposal loop, event state machine". P44's venue booking already consumes
`event.sent` and `event.confirmed`, which nothing published. PDD §8.3 gives the engine as
pseudocode with an undefined `stepFor(n)`, and PDD §8.1 draws the machine without saying what
a mix of acceptances and rejections means.

Five things had to be decided: who writes the columns another module owns, what "enabled
regions" and "plan required" on a scheme row may mean when no code may name a region or a plan,
what the engine does where the PDD is silent, how the estimate is priced, and how concurrent
answers stay consistent.

## Decision

### 1. Cost-share decides; the event module stores, through `EVENT_NEGOTIATION`

The event module exports a second port beside `EVENT_BOOKINGS`: `EVENT_NEGOTIATION` —
`snapshot`, `lockForNegotiation` (the event row `FOR UPDATE`, then its participants and
themes), `applyNegotiation` (state, scheme id, effective estimate, expiry, round bound, and each
participant's status / share / answer time), `eventOfParticipant` and `editableBy`. It knows no
scheme and no transition; it hands over a locked snapshot and writes back a patch inside the
caller's transaction. This is the `CONTACT_VAULT` split — the owner of the rows is not the owner
of the rule.

Cost-share owns three tables: `cost_share_schemes` (the catalogue), `event_cost_shares` (the
terms: scheme, organizer share, `CUSTOM` inputs, **computed and override cost side by side**,
line breakdown) and `event_state_transitions` (append-only by trigger on UPDATE, DELETE and
TRUNCATE, like `admin_audit`). The log records `actor_kind` — organizer, participant, system —
and never an account id, so a row nobody may delete is never a row an erasure needs to.

Consequently the event module now refuses to add or remove a participant once `state` is not
`Draft`, re-reading the state under the lock it already took to count the list.

### 2. A scheme is a row; its region list is data and its "plan" is a capability

`cost_share_schemes` is seeded from `COST_SHARE_SCHEME_DEFAULTS` (CS-1's three Meetup schemes,
CS-2's four Date schemes) with `ON CONFLICT DO NOTHING`, because whether a scheme is offered,
where and under what label are administrator decisions a deploy must not reset.

PDD §5.2's abridged `plan_required` becomes **`feature_key`**, a catalogued key asked through
`EntitlementResolver.can()`: `rps.challenge` on the RPS Challenge. Which plans hold it is the
entitlement matrix's answer, so "RPS toggle per plan" (feature map §12) is an entitlement edit
and no row names a plan. `enabled_regions` is a list of country codes compared with the country
the request established; empty means everywhere, and an unknown country does not match a
non-empty list (the flags rule). The code never names a country.

`GET/PATCH /admin/cost-share/schemes` edits label, position, enabled, regions and capability
under `permission.config.read/edit`, audited. There is no create or delete: the engine is
written against PDD §8.3's five codes.

`PUT /events/:eventId/cost-share` is `@Requires({ anyOf, select })` — `rps.challenge` for the
RPS Challenge, otherwise `event.create.<eventType>` from the body, which the service checks
against the event (the `POST /events/:id/copy` arrangement). `POST /events/:eventId/send` gates
on the kind the same way. The scheme's capability is asked again at send.

### 3. The engine and both machines are pure functions over contract tables

`EVENT_STATE_TRIGGER_RULES` and `PARTICIPANT_TRIGGER_RULES` in `@jeiger/contracts` are the
machines as data (trigger → from-states → to-state); the from→to tables are derived from them.
`nextEventState`, `triggerForAnswers`, `nextParticipantState` and `apportion` are pure and take
`costshare.pct_steps` as an argument, so the property tests generate step lists, party lists and
trigger sequences rather than examples.

Where PDD §8.3 is silent (q234): the **organizer is a row** (its share is stored on the terms,
since it has no participant row); `EQUAL` is a largest-remainder split into whole percentages,
leftover to the first rows, and is not held to the custom steps; `CUSTOM` needs a share for
every row, each in the steps, totalling 100; a Date Event is exactly two rows under every
scheme; and **inputs a scheme does not take are refused with a field error, not ignored** — any
percentage outside `CUSTOM`, and a cost override under the RPS Challenge. Every refusal is
returned at once as `{ field, code, message, party }`.

Amounts are split from the effective cost by `allocateMinor`: floor each share, hand the
leftover minor units to the largest remainders. Integers throughout.

Where PDD §8.1 is silent: `invite_expired` also leaves `PartiallyAccepted` (q235); an accepted
RPS Challenge stops at `PartiallyAccepted` until `rps_resolved` (q236); a mix of acceptances and
rejections with nobody left to answer stays `PartiallyAccepted` (q237); `all_rejected` moves
`state` to `Cancelled` but not the publication `status`.

### 4. The estimate is the listings' prices, frozen at send

`venue part + Σ theme product price × 1`, where the venue part is
`max(flat + perPerson × partySize, minimumSpend)` from `VenueService.pricingOf` (a bookable
venue only) and `partySize` is the organizer plus participants who have not rejected — the count
`EVENT_BOOKINGS` gives the venue. A line with no price, a product no longer public, or a price
in another currency is listed with its exclusion and left out; `complete` is then false and a
send needs the organizer's override (except under the RPS Challenge, which takes none). There is
no exchange rate and no guessed price (q238).

In `Draft` the table is live — shares re-apportioned against today's list, estimate against
today's prices, `errors` saying what would stop a send. At send both are recomputed and frozen in
`event_cost_shares`.

### 5. Every move is one transaction under the event's row lock

Terms, send, an answer, organizer cancel and expiry each take the event row through
`lockForNegotiation`, read the state under it, decide with the pure functions, and commit the
state, shares, terms and log together. Domain events (`event.sent`,
`event.participant.responded`, `event.confirmed`) publish after commit and never fail the move.

Send requires a **published** event (q239) and schedules a delayed `invite-expiry` job on the new
`costshare` queue, keyed on the event and its expiry so a retry schedules once; `api-worker`
drains it, and the processor re-checks the state and the exact expiry before moving anything.
The organizer cancels in one place — `POST /events/:eventId/cancel` — and cost-share follows
`event.cancelled`, idempotently.

## Consequences

- P46 builds the invitation form and calls `NegotiationService.respond`; there is no answer
  route yet, so nothing but a test moves an event past `Sent` until then.
- P47 adds `proposal_rounds` and calls `nextParticipantState` with a real round number; P45
  passes round 1, which is right while there are no counter-proposals.
- P58 fires `rps_resolved`; the trigger exists and nothing calls it.
- `all_rejected` and expiry publish no domain event (q237), so a venue booking requested at send
  (`venue.request_on_send`, default off) is not withdrawn by them.
- A deleted draft leaves its `event_cost_shares` row behind (no foreign key across modules, and
  no `event.deleted` event) — harmless, because a draft cannot have been sent (q240).
- The integration test proves the lock with a paused transaction; with `FOR UPDATE` removed two
  simultaneous approvals leave an all-accepted event `PartiallyAccepted`.

## References

- PDD §8.1–8.3 · PRD §6.9 · feature map §12
- `packages/contracts/src/cost-share.ts`
- `apps/api/src/modules/costshare/`, `apps/api/src/modules/event/negotiation/`
- `apps/api/src/migrations/1789002700000-CreateCostShareTables.ts`
