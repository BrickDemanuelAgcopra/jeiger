# ADR-054 — An invitation is a hashed single-use link minted at send, answered by link or session through one locked move; a counter-proposal opens a round; every answer tells the organizer

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P46 · TASK-046
- **Refs:** PRD `CS-4`, `CS-5`, `NOT-2` · PDD §4 (`costshare`: "invitation forms"), §5.2
  (`event_participants.invite_token_hash`, `proposal_rounds`), §8.1, §8.2, §8.4, §12, §15
  ("Invitation links"), §21 (`event.invite_expiry_hours`, `event.counter_proposal_max_rounds`,
  `costshare.pct_steps`) · feature map §12, §32 · ADR-016 (notification engine) · ADR-051
  (event core, `CONTACT_VAULT`) · ADR-053 (cost-share core, `EVENT_NEGOTIATION`) · PRD §12
  questions 241–248 · `apps/api/src/modules/costshare/README.md`

## Context

P45 left the negotiation able to move (`NegotiationService.respond`) with nothing that reaches
a participant. PDD §8.4 describes the invitation: a random 256-bit token per participant, its
SHA-256 stored, a URL `https://jeiger.app/i/{eventId}?t={token}` with expiry, a public form with
the event summary, product pictures for Date Events, the apportionment table and three actions,
the same form in-app with the session instead of the token, `event.participant.responded` →
organizer notification, and counter-proposals creating a `proposal_rounds` row. PDD §15 adds
"single-use", "hashed at rest" and "form submissions bound to token + participant ID".

Six things had to be decided: when and where the token exists in plaintext, how a link is
refused, how two uses of one link stay one answer, what a counter-proposal writes before P47
builds the organizer's side, what the messages carry, and what a token in a query string means
for logs and traces.

## Decision

### 1. Send mints the links, under the route the prompt names

`POST /events/:eventId/participants/send` replaces P45's `/events/:eventId/send`, keeps its
`@Requires` selector, and adds `@RequiresIdempotencyKey()` and `@InvitationThrottle()`. No
alias: nothing called the old path (q241).

### 2. The plaintext lives for one request

Inside the send transaction — the one that moves `Draft → Sent` under the event row lock — each
invited participant (every non-organizer party) gets `randomBytes(32)` as base64url; only
`sha256(token)` is written to `event_participants.invite_token_hash`, through
`EVENT_NEGOTIATION.applyNegotiation`. After commit the plaintext tokens go to
`InvitationDispatcher`, which triggers `new.event_invitation` once per participant with
`inviteUrl` built from `notification.web_base_url`, idempotency-keyed on participant and hash
prefix. Nothing else sees them: not the snapshot (it exposes `hasInviteToken` and
`inviteTokenUsedAt`, never the hash), not the domain event, not a log. An `event.sent` consumer
could not have done this without putting a credential on a stream (q242).

"Signed" is the token's 256 bits plus the stored hash bound to one participant on one event; the
expiry is the event's `invite_expires_at`. A separate HMAC over `(eventId, expiry)` would be a
second secret to rotate that proves nothing the lookup does not.

### 3. One order of refusals, re-checked under the lock

`InvitationService` looks the hash up **on this event** (`participantByInviteToken`) and requires
the body's `participantId` to be the one it names. Then, identically for the GET and the POST:

| check                                                                       | answer                       |
| --------------------------------------------------------------------------- | ---------------------------- |
| no such hash on this event, malformed token, or another participant's token | **404** `not_found`          |
| `invite_token_used_at` set                                                  | **409** `invitation_used`    |
| `invite_expires_at` passed, or state `Expired`                              | **410** `invitation_expired` |
| Draft, terminal, or already answered                                        | **409** `illegal_transition` |

`NegotiationService.respond(participantId, answer, { tokenHash })` repeats the spent and expired
checks **after** `lockForNegotiation`, and stamps `invite_token_used_at` on every answer —
link or in-app — so two simultaneous uses serialise on the event row and the second reads the
first's stamp. The in-app routes (`/events/:eventId/invitation`) find the participant by
`user_id = principal.id`; a Draft has no invitation (404) (q243, q247).

### 4. A counter-proposal opens a round now

`proposal_rounds` is created by P46 with PDD §5.2's columns (q244). A counter is checked before
the lock as structured field errors — at least one field (`empty_proposal`), a percentage only
outside the RPS Challenge (`unexpected_input`) and only in `costshare.pct_steps`
(`not_in_steps`), a future time (`not_in_future`), a bookable venue (`venue_unavailable`) —
then, under the lock, bounded by the event's `max_rounds` (round = prior rounds + 1), moves the
participant `Invited → CounterProposed`, inserts a `pending` round and logs the transition. The
organizer's approve/reject, per-round expiry and venue re-verification are P47's.

### 5. What the messages say

- **The invitation** (email, SMS, push, inbox): organizer name (`PROFILE_NAMES`), title, start,
  venue name, estimate text, the apportionment table (`rows`) and — Date Events only — the theme
  products with **public CDN image URLs** (`MEDIA_CARDS`, `url` only; signed URLs expire before
  the email is read) (q246). Email and SMS carry `{{{inviteUrl}}}`, triple-stashed because
  Handlebars escapes `=` and an SMS is plain text; the value is safe raw because `buildInviteUrl`
  accepts only a uuid and a minted token. Push and inbox deep-link to the in-app form, so no
  token lands in `inbox_items`. No shortener (q248).
- **The organizer**: `InvitationRespondedListener` consumes `event.participant.responded` —
  `Accepted`/`Rejected` → `new.event_decision` ("Sam accepted the invitation" + where the event
  stands), `CounterProposed` → `new.event_counter_proposal` (the round's proposal). Keyed on the
  envelope id; never rethrows (q245).
- Copy ships in `seed/invitation-copy.ts`; the migration fills the three keys' rows on databases
  migrated before the copy existed, and `db:seed` fills any row that is still exactly the
  seeder's untouched placeholder (`fillTemplatePlaceholders`).

### 6. The token in a URL is a secret in every recorder of URLs

`t` joins `SENSITIVE_KEYS`, which covers pino's `req.query.t` and `redactUrl` over `req.url`;
the same list is passed to `HttpInstrumentation`'s `redactedQueryParamsServer` (verified in the
installed `@opentelemetry/instrumentation-http` 0.222.0), whose default list is cloud-storage
signatures only. The POST takes the token in the body.

## Consequences

- A link is useless once answered, whichever surface answered; a participant who wants to change
  their mind cannot, until P47's re-invitation mints a new link.
- If the notification queue is unavailable after a send commits, the invitations are not
  delivered and there is no resend yet (q242).
- An account-only participant gets push and inbox but not email/SMS, and an address-only invitee
  who has an account cannot use the in-app form (q247).
- The public routes add no `can()` question — the waiver is `signed-callback` — and the in-app
  answer is `universal`; `requires-sweep.e2e.test.ts` holds both.
- `proposal_rounds.decided_by` becomes personal data when P47 writes it; its erasure contributor
  is P47's.

## References

`apps/api/src/modules/costshare/invitations/*`, `negotiation/negotiation.service.ts`,
`apps/api/src/modules/event/negotiation/event-negotiation.{port,provider}.ts`,
`apps/api/src/migrations/1789002800000-CreateInvitationsAndProposalRounds.ts`,
`apps/api/src/modules/notification/seed/invitation-copy.ts`, `packages/contracts/src/invitation.ts`,
`apps/api/test/modules/costshare/invitation.test.ts`,
`apps/api/test/integration/invitation.integration.test.ts`.
