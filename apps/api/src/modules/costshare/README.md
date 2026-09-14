# `costshare` module

**PRD areas:** `CS-1`, `CS-2`, `CS-3`, `CS-7`, `EVT-7` · **Built by:** P45 · TASK-045 ·
**Source of truth:** PDD §4, §5.2, §8.1–8.3, §21 · **Decision record:** ADR-053

Schemes, the apportionment engine, the estimated cost, and the event and participant
negotiation machines. Invitation forms (P46), counter-proposal rounds (P47) and settlement (P77)
build on it.

## Layout

| Folder / file                               | What it owns                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `engine/apportion.ts`                       | PDD §8.3, pure: `apportion`, `equalSplit`, `allocateMinor`. Steps are an argument                |
| `engine/event-state-machine.ts`             | `nextEventState`, `triggerForAnswers` over `EVENT_STATE_TRIGGER_RULES`                           |
| `engine/participant-state-machine.ts`       | `nextParticipantState` over `PARTICIPANT_TRIGGER_RULES`, with the round bound                    |
| `schemes/scheme-catalog.service.ts`         | Which schemes are offered (enabled → region → `can(feature_key)`), and the admin edit            |
| `schemes/scheme-defaults.ts`                | Seeds `cost_share_schemes` from `COST_SHARE_SCHEME_DEFAULTS`, `DO NOTHING`                       |
| `estimate/estimate.service.ts`              | The listings' prices → `CostEstimate` (`computeEstimate` is pure)                                |
| `negotiation/negotiation.service.ts`        | Terms, send, answers, organizer cancel, expiry — each one transaction under the event's row lock |
| `negotiation/invite-expiry.processor.ts`    | The `costshare` queue's worker (`api-worker` only)                                               |
| `negotiation/cost-share-cancel.listener.ts` | `event.cancelled` → `organizer_cancel`                                                           |
| `cost-share.controller.ts`                  | `GET/PUT /events/:eventId/cost-share`, `GET …/cost-share/schemes`, `POST /events/:eventId/send`  |
| `admin-cost-share-schemes.controller.ts`    | `GET /admin/cost-share/schemes`, `PATCH …/:schemeId`                                             |
| `cost-share.store.ts`, `entities/`, `dto/`  | The three tables and the wire shapes                                                             |
| `cost-share.events.ts`                      | `event.sent`, `event.participant.responded`, `event.confirmed`                                   |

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

## What it depends on

`EVENT_NEGOTIATION` (event), `ProductService` and `VenueService.pricingOf` (business),
`EntitlementResolver`, `ConfigStore`, `AuditService`, `QueueService`, `EventBusPublisher`. All
exported by `@Global()` modules; the module imports none of them.

## Composition roots

`CostShareModule.forRoot({ processors: false })` in `app.module.ts`; `{ processors: true }` in
`api-worker.module.ts`, which drains the `costshare` queue. No `DataRightsRegistry`
contributor: the module holds no personal data.

## Left to later prompts

The participant's answer has no route until P46 (`NegotiationService.respond`); counter-proposals
and `proposal_rounds` are P47 (`nextParticipantState` already bounds the rounds); `rps_resolved`
is fired by P58; settlement is P77. Open questions: PRD §12 q234–240.
