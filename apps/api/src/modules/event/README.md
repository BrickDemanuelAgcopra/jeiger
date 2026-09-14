# `event` module

**PRD areas:** `EVT-1`, `EVT-2`, `EVT-3`, `EVT-5`, `EVT-6`, `HOME-4` · **Opened by:** P23 · TASK-023
· **Core built by:** P43 · TASK-043 · **Source of truth:** PDD §4, §5.2 `events`/`event_themes`/
`event_participants`, §7 step 5, §8.1, §11, §21 · **Decision record:** ADR-051

The event aggregate: kinds, create/edit/publish/cancel/archive/restore/delete/copy, themes,
hosts and speakers, participants, personal calendar lists, the product-card draft, and
`event_index`.

## Layout

| Folder / file                          | What it owns                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `events.controller.ts`                 | `POST /events`, `GET/PATCH/DELETE /events/:eventId`, `:id/publish`, `:id/cancel`, `:id/archive`, `:id/restore`, `:id/copy`, `POST /events/ai-generate` |
| `event-participants.controller.ts`     | `GET/POST /events/:eventId/participants`, `DELETE …/:participantId`                                                                                    |
| `me-events.controller.ts`              | `GET /me/events?list=attending\|hosting\|saved\|past`                                                                                                  |
| `drafts/`                              | P23's `event_drafts` and `POST /events/drafts` (now with `venueBusinessId`, `matchId`), plus the module's `DataRightsRegistry` contributor             |
| `lifecycle/event.service.ts`           | Every write to an event and its themes and hosts; the limits; the announcement                                                                         |
| `access/event-access.service.ts`       | Who may see and who may change an event. Every refusal is a 404                                                                                        |
| `gating/event-capabilities.service.ts` | The in-service `can()` for format and price (`event.online`, `event.hybrid`, `event.ticketing`)                                                        |
| `participants/`                        | `EventParticipantService` (cap, contacts via `CONTACT_VAULT`) and `InviteThrottle`                                                                     |
| `calendar/`                            | The four personal lists                                                                                                                                |
| `search/event-search.contributor.ts`   | Claims `event_index`                                                                                                                                   |
| `registrations/`                       | `event` as a media owner and as a content subject                                                                                                      |
| `ai/event-ai-drafter.ts`               | `EVENT_AI_DRAFTER`; its only binding answers 501 until P84                                                                                             |
| `seed/event-type-rule-defaults.ts`     | Upserts `event_type_rules` from `EVENT_TYPE_RULES`                                                                                                     |

## Rules this module holds

- **One kind, a format and a price.** `events.type` is one of `EVENT_TYPES`; `format` and
  `is_paid` are columns. Create and copy are `@Requires({ anyOf, select })` on
  `event.create.<type>`, and each kind's flag is in `EVENT_TYPE_RULES`. Format and price are
  checked in the service with the pipeline's own reason.
- **`status` is publication, `state` is negotiation.** P43 moves `status` only
  (`EVENT_STATUS_TRANSITIONS`); `state` stays `Draft` for P45/P46.
- **The quota is spent on publish** (`events.per_month`). Edit, cancel, archive, restore, delete
  and participant management carry no `@Requires()`; they are waived as `universal` in
  `requires-sweep.e2e.test.ts` and authorised by `EventAccess.loadEditable`.
- **Every limit is a config row**: the `event.*` keys in `config-keys.ts`, plus
  `event.max_participants` and `taxonomy.max_topics_per_event`.
- **A Date Event is standalone** (service and CHECK). A group event needs an approved group and
  `permission.event.create` there; a host on one needs `permission.event.host`.
- **Contacts never exist in the clear at rest.** Email and phone are sealed by identity's
  `CONTACT_VAULT`; the audit row records only `hasEmail`/`hasPhone`.
- **The participant cap is counted under a row lock**, and the per-organizer daily throttle
  **fails closed**.
- **The index holds published, unended, public events** and never `date` or `elite_only`.
  `event.published`, `event.updated` and `event.cancelled` wake the indexer.

## What it exports (P44)

`EVENT_BOOKINGS` — `@Global()`, one read port: an event's kind, status, state, organizer, venue,
slot, party size and theme product ids for `modules/restaurant`'s venue bookings (ADR-052).
Binding a venue now asks the organizer's `venue.book` against the venue's categories
(`EventCapabilities.assertVenueBooking`).

## What it exports (P45)

`EVENT_NEGOTIATION` - the write port `modules/costshare` stores the negotiation through: a
locked snapshot (`FOR UPDATE` on the event), and a patch of `state`, scheme, estimate, expiry,
round bound and each participant's status and share, inside cost-share's transaction (ADR-053).
It decides nothing. Adding or removing a participant is refused once `state` is past `Draft`,
re-read under the lock the cap count already takes.

## What it depends on

Injected ports only, never another module's tables: `GROUP_EVENTS` (group), `CONTACT_VAULT`
(identity), `ProductService.getPublic` and `VenueService.isEligibleVenue` (business),
`TopicService`, `RbacService`, `EntitlementResolver`, `ConfigStore`, `AuditService`,
`NotificationsService`, `EventBusPublisher`.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through a domain event or an exported service. It exports no
  store and nothing reads its tables.
- The module is imported by `app.module.ts`, `api-worker.module.ts` (erasure) and
  `indexer.module.ts` (the search contributor).

## Invitations (P46)

Cost-share mints and answers the invitations (ADR-054); this module stores what it is handed
through `EVENT_NEGOTIATION`: `invite_token_hash` (SHA-256 only) and `invite_token_used_at`,
lookups by hash **on one event** and by account, the invitation facts, and each participant's
contact **opened from `CONTACT_VAULT` for that one send**. The snapshot says `hasInviteToken`,
never the hash.

## Negotiated terms and the funnel (P47)

An organizer's approval of a counter-proposal can move the event (ADR-055): the patch now carries
`startsAt` and `venueBusinessId`, and `announceScheduleChange` publishes this module's own
`event.updated` (`change: 'schedule'`, plus `reverifyVenue` when cost-share asks), so the indexer
and the venue booking hear a negotiated change as they hear an edit. `EventService.create` records
the Event funnel's first step (`created`, meetup and date only) through `EventFunnelRecorder`.

## RSVPs (P48)

`modules/rsvp` owns RSVPs (ADR-056) and asks this module through `EVENT_RSVPS` — facts, visibility
(`EventAccess.canView`) and the caller's role (`editor` / `host` / `none`). The calendar's
_attending_ and _past_ lists also include every event a contributor to `EventAttendanceRegistry`
names (the RSVP module's Yes and Maybe answers), matched as `e.id = ANY($5)` beside the
participants; a process with no contributor (the indexer) lists participants only.

## Left to later prompts

Recurrence, online-link hiding and saving an event (P49), photos, reviews and chat
(P50), _Suggest a Date_ `matchId` (P69), AI generation (P84). The draft lifetime is still PRD §12
q81; the open questions P43 raised are q223–q227.
