# ADR-069 — The RPS challenge lifecycle: an accepted challenge becomes a game by subscription, the challenge is the invitation, and a Date Event invitee must be a match

**Status** Accepted · 2026-09-17 · P61 · TASK-061
**References** PRD RPS-1 · RPS-2 · CS-2 · CS-4 · CS-7 · PRD §7.1 · PDD §9.1 · PDD §19 · PDD §21
(`date_event.require_match`) · ADR-053 (cost-share core) · ADR-054 (invitations) · ADR-066 (the RPS domain)
· ADR-068 (RPS timers and notifications) · PRD §12 q247, q310, q344, q346–q350

## Context

By the end of P60 each end of PRD §7.1 existed and the middle did not. P52's form could choose the RPS
Challenge and send it. P58–P60 had `GameService.create`, which inserts a game, opens its first window and
tells both players with a Play link. Nothing connected the two. An accepted challenge sat in
`PartiallyAccepted` indefinitely: no game was created, and `new.rps_challenge` and `new.rps_declined`
shipped with copy that nothing sent. PDD §21's `date_event.require_match` (default `true`) was catalogued
and enforced nowhere (q310).

Reading the path turned up a defect. The invitation expiry job (`invite_expired`) leaves
`PartiallyAccepted`, which is also the state an accepted challenge waits in while its match is played. A
challenge accepted near the end of its `event.invite_expiry_hours` window could therefore be moved to
`Expired` mid-match, and `bindResult` would then find nothing to bind.

## Decisions

### 1. The game module subscribes to the answer; cost share does not call it

`game` already depends on cost share through `RPS_BINDING`, so a cost-share service calling
`GameService` would make the two modules import each other. PDD §9.1 draws the arrow the module rule
allows: "invitee Accept via form ─▶ game.created". `RpsChallengeListener`
(`modules/game/challenge/`) handles `event.participant.responded`. It re-asks everything, because a
message can be delivered long after it was sent. It requires that the answer is `Accepted`, that
`RPS_BINDING.awaitsGame` still holds, that the event is a Date Event in `PartiallyAccepted`, that exactly
one invitee remains and has accepted, and that both people are accounts. It then calls
`GameService.create`, which is idempotent per event.

**It rethrows**, unlike the notification listeners. A lost notification is a missed message, but a lost
game is a Date Event that can never confirm. So the failure stays unacknowledged, and the event bus's
reclaim and dead-letter handle it. A redelivery that finds the game already made opens nothing and sends
nothing, and the integration suite delivers the same message twice to show this.

The game is created asynchronously, so the answer page cannot show a Play link immediately. The Play link
arrives in `new.rps_accepted` (q349).

### 2. An accepted challenge is not expired by its invitations

In `NegotiationService.expire`, when the terms defer apportionment and every remaining invitee has
accepted, the job returns without acting. The event's fate belongs to the game from then on: its windows,
its forfeits and its outage fallback, all of which already confirm or fall back under P58's rules. A
challenge nobody answered still expires as before.

### 3. A challenge is two accounts

Under `RPS_CHALLENGE`, an invitee with no account is refused with a structured field error
(`participants`, `invitee_needs_account`, `party`) in three places: at `setTerms`, in the draft view's
`errors`, and at send (under the lock). A game's seats are accounts, so a name with an address could
accept a challenge that nobody can play. While `require_match` is on this is redundant (a match is always
an account). When an administrator turns the rule off, it is the only thing that holds.

### 4. The challenge is the invitation

Under the RPS Challenge, `InvitationDispatcher` sends `new.rps_challenge` instead of
`new.event_invitation`, with the same link, the same idempotency key and one message. PRD §7.1 step 4
wants the event details, the product pictures and the Accept/Reject form. P60's payload had only the
form, and q344 left P61 free to amend it. The payload therefore gained `startsAt`, `venueName`, `products`
and `expiresAt`. The email shows them, while the SMS carries the time and the raw link. Push and inbox now
open `/events/{id}/invitation`, the in-app form a session answers, so a token never lands in an
`inbox_items` row (q347).

The P60 copy was already seeded **enabled**, and `fillTemplatePlaceholders` deliberately leaves such rows
alone. `refreshSeededTemplateCopy(executor, keys)` replaces copy only in a row no administrator has ever
saved (`version = 0`, no `updated_by`). Migration `1789003500000-RpsChallengeInvitationCopy` applies it to
`new.rps_challenge`, and the integration suite shows an edited row surviving it.

A declined challenge reaches the organizer as `new.rps_declined`, not `new.event_decision`, because a Date
Event has one invitee, so the decline _is_ the cancellation. An accepted challenge still sends
`new.event_decision`.

### 5. `date_event.require_match` is a registry in the event module, and it fails closed

The event module owns participants, while the dating module owns matches (P67), and neither may read the
other's tables. `DateEventMatchRegistry` is exported from the `@Global()` event module. A module that can
answer "are these two a match?" calls `register({ name, isMatch })`. `decide` gives:

| rule | invitee                          | checks registered     | answer           |
| ---- | -------------------------------- | --------------------- | ---------------- |
| off  | anybody                          | —                     | allowed          |
| on   | no account (or organizer erased) | —                     | `not_an_account` |
| on   | account                          | none                  | `no_match_check` |
| on   | account                          | any says no or throws | `not_a_match`    |
| on   | account                          | every one says yes    | allowed          |

With nothing registered, the rule refuses. The product owner chose this over "accounts only until P67" and
over "unenforced until P67" (q346). PDD §19 names this default as the mitigation for Date Events with
non-matched invitees, and an unanswerable safety check that waves people through is not one. The
consequence is deliberate: with the default config, no Date Event invitee can be added until P67 or until
an administrator writes `date_event.require_match = false`.

The rule is asked twice. It is asked when a participant is added to a Date Event, as a 403
`invitee_not_eligible` with `refusal` and a sentence from `DATE_EVENT_INVITEE_REFUSAL_MESSAGES`. It is
asked again at send, as a field error `invitee_not_a_match` per row, because a match can end between the
add and the send. The send check runs **before** the event row lock, because a match check reads another
store, and P60 showed what a second pooled connection under `FOR UPDATE` does to the pool.

### 6. What was already done, and verified rather than rebuilt

`@Requires` with `rps.challenge` guards `PUT …/cost-share` (`COST_SHARE_TERMS_GATE`). The scheme catalogue
asks `rps.challenge` through `can()` again at send, which covers the `rps_challenge` flag, the region list
and the plan cell (ADR-053). The integration suite denies the key and shows both refusals. Accept and
reject stay ungated, because the invitee did not choose the scheme and may not hold the key (ADR-066's
reasoning for moves).

## Consequences

- PRD §7.1 steps 1–6 run end to end against real PostgreSQL, Redis and Cassandra:
  `rps-challenge.integration.test.ts`. The Colyseus room is not running. The players commit and reveal
  through the same service their routes call, and the room's one read is parsed with its schema.
- **The consumer form cannot send a challenge yet.** It takes a name with an address, and no identity port
  links an address to an account (q247). With the rule on, it cannot add a Date Event invitee at all. The
  web e2e fixtures therefore turn the rule off and link the invitee by SQL (q348).
- A dead-lettered accept leaves an event in `PartiallyAccepted` with no game. Decision 2 means the
  invitation timer no longer ends it, so only the organizer's cancel does (q349).
- A declined challenge moves `state` to `Cancelled` without publishing `event.cancelled`, as every
  `all_rejected` move has since P45, so venue booking, calendar and search consumers do not hear about it
  (q350).
