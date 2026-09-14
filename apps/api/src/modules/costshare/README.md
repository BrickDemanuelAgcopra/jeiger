# `costshare` module

**PRD areas:** `CS-1`, `CS-2`, `CS-3`, `CS-4`, `CS-5`, `CS-7`, `EVT-7`, `NOT-2` · **Built by:** P45 · TASK-045, P46 · TASK-046 ·
**Source of truth:** PDD §4, §5.2, §8.1–8.4, §12, §15, §21 · **Decision records:** ADR-053, ADR-054

Schemes, the apportionment engine, the estimated cost, the event and participant negotiation
machines, and (P46) the invitations: single-use links, the public and in-app forms, and the
notifications. The organizer's counter-proposal decisions (P47) and settlement (P77) build on it.

## Layout

| Folder / file                                  | What it owns                                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `engine/apportion.ts`                          | PDD §8.3, pure: `apportion`, `equalSplit`, `allocateMinor`. Steps are an argument                                              |
| `engine/event-state-machine.ts`                | `nextEventState`, `triggerForAnswers` over `EVENT_STATE_TRIGGER_RULES`                                                         |
| `engine/participant-state-machine.ts`          | `nextParticipantState` over `PARTICIPANT_TRIGGER_RULES`, with the round bound                                                  |
| `schemes/scheme-catalog.service.ts`            | Which schemes are offered (enabled → region → `can(feature_key)`), and the admin edit                                          |
| `schemes/scheme-defaults.ts`                   | Seeds `cost_share_schemes` from `COST_SHARE_SCHEME_DEFAULTS`, `DO NOTHING`                                                     |
| `estimate/estimate.service.ts`                 | The listings' prices → `CostEstimate` (`computeEstimate` is pure)                                                              |
| `negotiation/negotiation.service.ts`           | Terms, send, answers, organizer cancel, expiry — each one transaction under the event's row lock                               |
| `negotiation/invite-expiry.processor.ts`       | The `costshare` queue's worker (`api-worker` only)                                                                             |
| `negotiation/cost-share-cancel.listener.ts`    | `event.cancelled` → `organizer_cancel`                                                                                         |
| `cost-share.controller.ts`                     | `GET/PUT /events/:eventId/cost-share`, `GET …/cost-share/schemes`, `POST /events/:eventId/participants/send` (Idempotency-Key) |
| `invitations/invitation-token.ts`              | Mint (256-bit, base64url), SHA-256 hash, `buildInviteUrl` — pure                                                               |
| `invitations/invitation-dispatcher.service.ts` | `new.event_invitation` per participant after send commits; failures logged                                                     |
| `invitations/invitation-content.service.ts`    | Event facts, venue, organizer name, Date Event products with public image URLs, money formatting                               |
| `invitations/invitation.service.ts`            | The form by link (token) and in-app (session); counter-proposal field checks                                                   |
| `invitations/invitations.controller.ts`        | `GET /i/:eventId?t=`, `POST /i/:eventId/respond` — `@Public()`, invitation throttle                                            |
| `invitations/my-invitation.controller.ts`      | `GET /events/:eventId/invitation`, `POST …/invitation/respond`                                                                 |
| `invitations/invitation-responded.listener.ts` | `event.participant.responded` → `new.event_decision` / `new.event_counter_proposal` to the organizer                           |
| `admin-cost-share-schemes.controller.ts`       | `GET /admin/cost-share/schemes`, `PATCH …/:schemeId`                                                                           |
| `cost-share.store.ts`, `entities/`, `dto/`     | The four tables (P46 adds `proposal_rounds`) and the wire shapes                                                               |
| `cost-share.events.ts`                         | `event.sent`, `event.participant.responded`, `event.confirmed`                                                                 |

## Rules this module holds

- **It decides; the event module stores.** `events.state`, `cost_scheme_id`,
  `estimated_cost_minor`, `invite_expires_at`, `max_rounds` and each participant's `status` /
  `share_pct` are written only through `EVENT_NEGOTIATION`, inside this module's transaction.
- **Every move is one transaction under the event row lock** (`lockForNegotiation`): state,
  shares, terms and the transition log commit together. Domain events publish after commit.
- **A scheme's capability is a feature key, its regions are data.** No plan and no country is
  named in code or in a row's meaning; `rps.challenge` is asked through `can()` when the scheme is
  chosen and again at send.
- **Inputs a scheme does not take are refused**, as structured field errors — percentages
  outside `CUSTOM`, a cost override under `RPS_CHALLENGE`. A Date Event is two people.
- **Prices are the listings'**; an unpriceable line is shown and excluded, and the organizer's
  override is stored beside the computed total. Live in `Draft`, frozen at send.
- **Every product rule is a config row**: `costshare.pct_steps`, `event.invite_expiry_hours`,
  `event.counter_proposal_max_rounds`.
- **`event_state_transitions` is append-only** (database triggers) and holds no account id.
- **An invitation token exists in plaintext for one request** (P46). Minted in the send
  transaction, only its SHA-256 stored, handed to the dispatcher after commit, never on a domain
  event or in a log; `t` is redacted from logs and spans.
- **A link's refusals have one order**: forged 404 → spent 409 `invitation_used` → expired 410
  `invitation_expired` → 409 `illegal_transition`, and the spent/expired checks are repeated
  under the event row lock. Any answer, link or in-app, spends the link.
- **A counter-proposal opens a `pending` round** bounded by `max_rounds`; its fields are checked
  as structured field errors first. Deciding it is P47's.

## What it depends on

`EVENT_NEGOTIATION` (event), `ProductService`, `VenueService.pricingOf` and `.bookingProfile`
(business), `MEDIA_CARDS` (content), `PROFILE_NAMES` (profile), `NotificationsService`,
`EntitlementResolver`, `ConfigStore`, `AuditService`, `QueueService`, `EventBusPublisher`. All
exported by `@Global()` modules; the module imports none of them.

## Composition roots

`CostShareModule.forRoot({ processors: false })` in `app.module.ts`; `{ processors: true }` in
`api-worker.module.ts`, which drains the `costshare` queue. No `DataRightsRegistry`
contributor: the module holds no personal data.

## Left to later prompts

The organizer's approve/reject of a counter-proposal, per-round expiry, re-invitation (a new
link) and venue re-verification are P47 (`nextParticipantState` already bounds the rounds; the
round statuses are catalogued); `rps_resolved` is fired by P58; settlement is P77; the web form
at `/i/:eventId` is P53. Open questions: PRD §12 q234–248.
