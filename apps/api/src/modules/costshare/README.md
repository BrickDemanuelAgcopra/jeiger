# `costshare` module

**PRD areas:** `CS-1`, `CS-2`, `CS-3`, `CS-4`, `CS-5`, `CS-6`, `CS-7`, `EVT-7`, `NOT-2` · **Built by:** P45 · TASK-045, P46 · TASK-046, P47 · TASK-047, P53 · TASK-053 ·
**Source of truth:** PDD §4, §5.2, §8.1–8.4, §12, §15, §17, §21 · **Decision records:** ADR-053, ADR-054, ADR-055, ADR-061

Schemes, the apportionment engine, the estimated cost, the event and participant negotiation
machines, (P46) the invitations: single-use links, the public and in-app forms, and the
notifications, and (P47) the renegotiation loop: the organizer's decisions, bounded rounds,
round and event expiry, re-invitation, the response console and the funnel. Settlement (P77)
builds on it.

## Layout

| Folder / file                                  | What it owns                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine/apportion.ts`                          | PDD §8.3, pure: `apportion`, `equalSplit`, `allocateMinor`. Steps are an argument                                                                                 |
| `engine/event-state-machine.ts`                | `nextEventState`, `triggerForAnswers` over `EVENT_STATE_TRIGGER_RULES`                                                                                            |
| `engine/participant-state-machine.ts`          | `nextParticipantState` over `PARTICIPANT_TRIGGER_RULES`, with the round bound                                                                                     |
| `schemes/scheme-catalog.service.ts`            | Which schemes are offered (enabled → region → `can(feature_key)`), and the admin edit                                                                             |
| `schemes/scheme-defaults.ts`                   | Seeds `cost_share_schemes` from `COST_SHARE_SCHEME_DEFAULTS`, `DO NOTHING`                                                                                        |
| `estimate/estimate.service.ts`                 | The listings' prices → `CostEstimate` (`computeEstimate` is pure)                                                                                                 |
| `negotiation/negotiation.service.ts`           | Terms, send, answers, organizer cancel, expiry — each one transaction under the event's row lock                                                                  |
| `negotiation/invite-expiry.processor.ts`       | The `costshare` queue's worker (`api-worker` only)                                                                                                                |
| `negotiation/cost-share-cancel.listener.ts`    | `event.cancelled` → `organizer_cancel`                                                                                                                            |
| `cost-share.controller.ts`                     | `GET/PUT /events/:eventId/cost-share`, `GET …/cost-share/schemes`, `POST /events/:eventId/participants/send` (Idempotency-Key)                                    |
| `invitations/invitation-token.ts`              | Mint (256-bit, base64url), SHA-256 hash, `buildInviteUrl` — pure                                                                                                  |
| `invitations/invitation-dispatcher.service.ts` | `new.event_invitation` per participant after send commits; failures logged                                                                                        |
| `invitations/invitation-content.service.ts`    | Event facts, venue, organizer name, Date Event products with public image URLs, money formatting                                                                  |
| `invitations/invitation.service.ts`            | The form by link (token) and in-app (session); counter-proposal field checks                                                                                      |
| `invitations/invitations.controller.ts`        | `GET /i/:eventId?t=`, `POST /i/:eventId/respond` — `@Public()`, invitation throttle                                                                               |
| `invitations/my-invitation.controller.ts`      | `GET /events/:eventId/invitation`, `POST …/invitation/respond`                                                                                                    |
| `invitations/invitation-responded.listener.ts` | `event.participant.responded` → `new.event_decision` / `new.event_counter_proposal` to the organizer                                                              |
| `admin-cost-share-schemes.controller.ts`       | `GET /admin/cost-share/schemes`, `PATCH …/:schemeId`                                                                                                              |
| `engine/reapportion.ts`                        | P47, pure: an approved percentage re-apportions the rest in proportion (`reapportionForCounter`)                                                                  |
| `negotiation/proposal-decision.service.ts`     | P47: approve/reject a round under the event lock; `expireRound` for the `round-expiry` job                                                                        |
| `invitations/proposal-notifier.service.ts`     | P47: `new.event_decision` for each step of the loop; never throws                                                                                                 |
| `responses/event-responses.service.ts`         | P47: the organizer response console read model                                                                                                                    |
| `proposals.controller.ts`                      | `POST /events/:eventId/proposals/:roundId/approve\|reject`, (P53) `POST …/participants/:participantId/resend` (Idempotency-Key), `GET /events/:eventId/responses` |
| `invitations/invitation-resend.service.ts`     | P53: re-send one participant's link — a new token replaces the hash; window unchanged (q312)                                                                      |
| `costshare-data-rights.contributor.ts`         | P47: forgets `proposal_rounds.decided_by`, keeps the decision; exports decisions                                                                                  |
| `cost-share.store.ts`, `entities/`, `dto/`     | The four tables (P46 adds `proposal_rounds`) and the wire shapes                                                                                                  |
| `cost-share.events.ts`                         | `event.sent`, `event.participant.responded`, `event.confirmed`                                                                                                    |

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
  as structured field errors first.
- **The organizer decides a round in one move under the event lock** (P47): event `FOR UPDATE`,
  then the round; `pending` and the window re-read under both. Approve → `Accepted`; reject →
  `Invited` with a new link while rounds remain, `Rejected` in the last.
- **An approved percentage re-apportions the rest in proportion** and makes the terms `CUSTOM`;
  everyone whose share moved gets a fresh link (`terms_changed` for an acceptance). A new time or
  venue goes through `EVENT_NEGOTIATION` and the event module's own `event.updated`, with
  `reverifyVenue` when `event.counter.auto_reverify_venue`; `venue.book` is asked at approval.
- **Every step that asks somebody to act opens a whole `event.invite_expiry_hours` window** and
  extends the event's `invite_expires_at`. An undecided round lapses (`round_expired` →
  `Rejected`); the event's expiry lapses due rounds **before** it expires the event.
- **The funnel is recorded at every step** through `EventFunnelRecorder` (analytics), after commit.

## What it depends on

`EVENT_NEGOTIATION` (event), `ProductService`, `VenueService.pricingOf` and `.bookingProfile`
(business), `MEDIA_CARDS` (content), `PROFILE_NAMES` (profile), `NotificationsService`,
`EntitlementResolver`, `ConfigStore`, `AuditService`, `QueueService`, `EventBusPublisher`, and
(P47) `EventFunnelRecorder` (analytics) and `VenueService.categoryIdsOf`. All exported by
`@Global()` modules; the module imports none of them.

## What the form reads (P52)

`CostShareView.pctSteps` carries `costshare.pct_steps`, so the web form offers and pre-checks the configured steps;
`allocateMinor` and the `not_in_steps` wording (`notInStepsMessage`) moved to `@jeiger/contracts` so the form's live
preview and the engine agree to the cent and to the word; `engine/apportion.ts` re-exports `allocateMinor` (ADR-060).

## Composition roots

`CostShareModule.forRoot({ processors: false })` in `app.module.ts`; `{ processors: true }` in
`api-worker.module.ts`, which drains the `costshare` queue (`invite-expiry` and, from P47,
`round-expiry`). Since P47 it holds one personal datum, `proposal_rounds.decided_by`, and
registers `CostShareDataRightsContributor` — which reaches the erasure sweep because the module
is in `api-worker.module.ts`.

## The RPS Challenge (P61)

- **A challenge goes only to accounts**: `challengeAccountErrors` (`invitee_needs_account`) at `setTerms`,
  in the draft view and at send.
- **`date_event.require_match` is asked at send**, through the event module's `DateEventMatchRegistry`,
  **before** the row lock (`invitee_not_a_match` per row).
- **The invitation is `new.rps_challenge`** under the scheme (`InvitationDispatcher`), and a decline reaches
  the organizer as `new.rps_declined` (`InvitationRespondedListener`).
- **An accepted challenge is not expired by `invite_expired`**: the game's own windows decide from then on.
- The game itself is created by `modules/game`'s `RpsChallengeListener` on `event.participant.responded`.
  This module knows nothing about games beyond `RPS_BINDING`. ADR-069, PRD §12 q346–q350.

## Left to later prompts

`rps_resolved` is fired by P58; settlement is P77's (`modules/commerce/settlements`, ADR-085), which reads the agreed
terms through `COST_SHARE_SETTLEMENT` (`settlement/`): a Confirmed event's final cost (override, else computed), its
parties with their percentages — the organizer included — and whether a game decided the split. Read-only. The web form at `/i/:eventId`, the in-app form and the
organizer console are P53's (ADR-061), which added the organizer's re-send (q312). Open questions:
PRD §12 q234–257, q312–316.
