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
| `me-events.controller.ts`              | `GET /me/events?list=attending\|hosting\|saved\|past` (saved since P49)                                                                                |
| `drafts/`                              | P23's `event_drafts` and `POST /events/drafts` (now with `venueBusinessId`, and P69's `matchId`), plus the module's `DataRightsRegistry` contributor   |
| `lifecycle/event.service.ts`           | Every write to an event and its themes and hosts; the limits; the announcement                                                                         |
| `access/event-access.service.ts`       | Who may see and who may change an event. Every refusal is a 404                                                                                        |
| `gating/event-capabilities.service.ts` | The in-service `can()` for format and price (`event.online`, `event.hybrid`, `event.ticketing`)                                                        |
| `participants/`                        | `EventParticipantService` (cap, contacts via `CONTACT_VAULT`) and `InviteThrottle`                                                                     |
| `calendar/`                            | The four personal lists                                                                                                                                |
| `search/event-search.contributor.ts`   | Claims `event_index`                                                                                                                                   |
| `registrations/`                       | `event` as a media owner and as a content subject                                                                                                      |
| `ai/event-ai-drafter.ts`               | `EVENT_AI_DRAFTER`, the port; `ai/ai-event-drafter.ts` is P84a's binding and `UnavailableEventAiDrafter` the stub it replaced                          |
| `ai/event-planner.service.ts`          | P84a · feature map §33's AI event planner: a venue, Theme products and a split, suggested and never written                                            |
| `seed/event-type-rule-defaults.ts`     | Upserts `event_type_rules` from `EVENT_TYPE_RULES`                                                                                                     |
| `templates/`                           | P87b · `EVT-10`'s Pro templates: `/me/event-templates`, the store and the service                                                                      |

## Rules this module holds

- **A template is not an event.** `events.type` can no longer be `template` (P87b): that value is in
  `EVENT_TYPES` as a **capability name** — the `EVENT_TYPE_RULES` row pairing `event.create.template`
  with the `event_templates` flag — and a blueprint has no date, no participants and no status. The
  kinds a row may be are `CREATABLE_EVENT_TYPES`, which is also what `RSVP_EVENT_TYPES` is derived
  from; it had admitted `template` since P48.
- **One kind, a format and a price.** `events.type` is one of `CREATABLE_EVENT_TYPES`; `format` and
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
- **The index holds published, unended, public events** and never `date` or `elite_only`. Its `featured`
  field is P87a's Event Boost, asked of `SPONSORED_SUBJECTS` — injected `@Optional()`, never throwing, so a
  composition root with no ads module indexes the event unfeatured rather than failing the document.
  `event.published`, `event.updated` and `event.cancelled` wake the indexer.

## What it exports (P91)

`PUBLIC_EVENTS` (`public-api/`) — the public Events API's read: `EventAccess.canView(null)`'s answer, whole,
published **and cancelled** (so an integrator's copy learns of a cancellation), never an unindexed kind, never
the online link or the organizer. Keyset pages by id; a page may be short while its cursor is set, because group
visibility is decided after the read.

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

## Recurrence, online events, saving and calendars (P49)

`EVT-8`, `EVT-9`; ADR-057; PRD §12 q268–282.

| Folder / file                                           | What it owns                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `recurrence/recurrence-engine.ts`                       | `normaliseRrule`, `expandOccurrences` — the RRULE in the event's IANA zone (`rrule-temporal`)                                    |
| `recurrence/event-series.{service,store,controller}.ts` | `PUT/DELETE /events/:id/recurrence`, `GET/PATCH /events/:id/series`, `POST /events/:id/series/cancel`; materialising occurrences |
| `recurrence/series-materialise.processor.ts`            | the `event-series` queue's worker (`api-worker` only)                                                                            |
| `online/event-online-rules.ts`                          | what an online/hybrid bundle must be (whitelist, limits, link at publish)                                                        |
| `online/event-online-access.service.ts`                 | **the one decision** on who sees the link, password and instructions                                                             |
| `online/zoom/`                                          | `POST /events/:id/online/zoom`; the meeting follows the event (`ZoomMeetingListener`)                                            |
| `saved/`                                                | `PUT/DELETE /events/:id/save`; `events.saved_event_updated` (`SavedEventChangeListener`)                                         |
| `calendar/ics/ics-writer.ts`                            | the RFC 5545 writer                                                                                                              |
| `calendar/calendar-entry.ts`                            | an event as an external calendar shows it, for its owner                                                                         |
| `calendar/feed/`                                        | `GET /events/:id/calendar.ics`, `GET /calendar/feed.ics?t=`, `GET/POST/DELETE /me/calendar/feed`                                 |
| `calendar/google/`                                      | Google Calendar push: reconciliation, triggers, the `calendar-sync` worker                                                       |
| `integrations/`                                         | `/me/integrations` — Zoom and Google Calendar OAuth, tokens through `CREDENTIAL_VAULT`                                           |
| `event-jobs.module.ts`                                  | both workers and their schedules, imported by `api-worker` alone                                                                 |
| `calendar/event-calendar-data-rights.contributor.ts`    | erasure and export of all of the above                                                                                           |

Rules this adds:

- **An occurrence is an event.** Nothing downstream reads `event_series`; RSVPs, reminders, bookings, the
  index and calendars see ordinary events. A new date copies the latest occurrence not edited on its own.
- **Every surface that shows a meeting link asks `EventOnlineAccess.accessFor`.** Lists never carry it.
- **A calendar outside JEIGER is written from `CalendarFeeds.eventsFor` + `calendarEntryFor`**, for the
  calendar's owner, so the feed and Google Calendar hold the same events with the same links.
- **Integration secrets are environment values**, the rest is `integrations.oauth`; a provider without its
  secret is unavailable, not broken.

## Photos, reviews, comments and chat (P50)

`EVT-9`, `SOC-4`; ADR-058; PRD §12 q283–298.

| Folder / file                                    | What it owns                                                                                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attendees/event-attendees.service.ts`           | **the one answer to "attending"** — Yes/Maybe RSVP, accepted invitation, host, editor — for the link, the album, reviews and the chat                                                                               |
| `content/event-review-eligibility.service.ts`    | who is offered the review form; `event_reviews` off → `{ shown: false, reason: 'disabled' }`; `mayReview` asks the same                                                                                             |
| `content/event-content-summary.service.ts`       | `GET /events/:id`'s `album` and `reviewComposer`                                                                                                                                                                    |
| `registrations/event-registrations.ts`           | `canContribute` (attendees add to the album) and `mayReview`                                                                                                                                                        |
| `comments/`                                      | `GET/POST /events/:id/comments`, `GET …/comments/reports`, `/event-comments/:id` (replies, edit, delete, like, report, remove), `/event-comment-reports/:id/decision`; trust `remove_content` listener; data rights |
| `chat/`                                          | `POST /events/:id/chat` over social's `EVENT_CHATS`; `RsvpChatListener`                                                                                                                                             |
| `retention/event-content-retention.processor.ts` | `event-content-retention` queue (in `EventJobsModule`) — comments and chats of ended events, once a period is set                                                                                                   |
| `signals/event-group-signal.contributor.ts`      | a group's event counts and an organizer's held/cancelled events and ratings for `GroupSignalRegistry`                                                                                                               |

Rules this adds:

- **A comment is read with the event's visibility and taken only on a published event**; replies nest to
  `event.comment_thread_max_depth`; deleting one with replies leaves a tombstone; blocked authors are hidden.
- **Reports go to Trust & Safety first** (`TRUST_REPORTS`), then into the organizer's queue with the case id.
- **The chat is joined, not assigned**, and only by somebody attending; withdrawing an RSVP takes them out.
- **Retention has no default**: `event.comment_retention_days`, `event.chat_retention_days`.

## Who may be invited to a Date Event (P61)

`DateEventMatchRegistry` (`participants/date-event-match.registry.ts`, exported) is PDD §21's
`date_event.require_match`. The dating module registers `{ name, isMatch }` at P67. `decide` allows anybody
while the rule is off. While it is on, it refuses a person with no account (`not_an_account`), refuses
everybody when nothing is registered (`no_match_check`), and refuses when any check says no or throws
(`not_a_match`). It is asked when a Date Event participant is added (403 `invitee_not_eligible`), and cost
share asks it again at send. ADR-069 §5, PRD §12 q346.

## Suggest a Date and the Share Date port (P69)

`POST /events/drafts` takes `matchId` (a `date` draft only, with or without `fromProductId`). The service asks
the `suggest_a_date` flag, then `DateEventMatchRegistry.counterpartOf(userId, matchId)` — the optional
`activeCounterpartOf` hook the dating module answers (an active match the caller holds a seat in; no answer,
a throw or a disagreement is a 404). The draft stores `invitee_user_id`; `EventService.create` re-asks
`decide()` for that person before the transaction and writes them as an account participant, audited with
`fromMatch: true`, without consuming the invite throttle. `event_drafts` CHECKs the source (a product with a
theme, or a match without one) and its open index is `(created_by, from_product_id, match_id, type) NULLS NOT
DISTINCT`. `EVENT_DATE_FACTS` (`share/`, exported) answers dating's Share Date: slot, place (the venue through
`VenueService.placeOf`), organizer and account participants, never a contact or the online link. ADR-077.

## AI (P84a · `EVT-3`, `AI-1`; ADR-096)

Two routes, both gated `@Requires('event.ai_generate')` — §29's matrix sells "AI events" and a key it
does not sell would refuse **every** account at `can()`'s `plan` step (q543).

`POST /events/ai-generate` fills `EVENT_AI_DRAFTER` at last: a sentence in, a title and a description
out, bounded by `event.title_max_length`/`event.description_max_length`, which are **sent to the model
as variables as well as enforced** — a model told nothing writes past a limit an administrator lowered
and the form is then a 400 nobody caused.

`POST /events/:eventId/ai-plan` suggests a bookable venue (`VENUE_INDEX` hydrated through
`VenueService`, whose `bookable` is re-asked per listing because the index is a copy), Theme products
(`PRODUCT_FEED.candidates`, the masonry's own pool) and a cost split. It **writes nothing**: the
organizer applies each through `PATCH /events/:id` and `PUT /events/:id/cost-share`, which keep their
locks and their refusals. The model **picks by tag** (`V1`, `P1`, `organizer`/`G1`) and
`parseEventPlan` drops anything it names that was not offered; the split is checked with the
cost-share form's own `previewCustomShareErrors` and is never snapped to a legal step. Parties reach
the model as tags and a count — never a name.

Both **throw** `ai_unavailable` (503) for every failure alike, because the guard has already spent a
generation and only a throw releases it; and both pass `{ consume: false }` so the engine does not
spend a second one. `ai_event_planner` gates nothing in the pipeline and is asked in the service;
it ships off.

## Event templates (P87b · `EVT-10`)

`/me/event-templates` (`templates/me-event-templates.controller.ts`) — under `/me` so no literal
competes with `GET /events/:eventId`. A template is a **saved set of answers to the event form**:
`event_templates` (identity plus `version`, the current one), `event_template_versions` (every saved
body, `UNIQUE (template_id, version)`, never rewritten) and `event_template_applications` (which
version produced which event). The body is exactly what `POST /events/:id/copy` carries, minus the
kind (`produces_type`, a column) and the group (chosen at the apply), and carries no meeting link.

- **Applying asks twice.** The route gates on `event.create.template`; the kind the blueprint
  produces is asked service-side (`EventCapabilities.assertEventKind`) with the pipeline's own
  reason, before anything is locked. A template is a set of saved answers, never a set of saved
  permissions: the `create` that follows re-verifies the venue, the themes, the topics, the group
  and the text limits against today's state.
- **Applying produces a draft.** `events.per_month` is still spent on publish.
- **`version` is a sequence on the parent**, bumped with an `UPDATE … RETURNING` in a CTE under the
  row lock (P58, P50) — not a count of children.
- **`GET`, `PUT` and `DELETE` carry no `@Requires()`**, waived `universal`, for the reason edit,
  cancel and delete on an event do. Every refusal to reach somebody else's template is a 404.
- **`event.max_templates`** bounds what one account keeps, counted inside the insert's transaction.
- §40's console is `GET /admin/events/{templates,templates/:templateId}` on `AdminEventsController`,
  declared before `GET :eventId`. ADR-107; PRD §12 q664–q667.

## Official community events (P88c · `SOC-4`)

`/admin/community/events` (`admin-official-events.controller.ts`) is §19's "events CMS", and the
rules it and `EventService` share are `official/official-event-rules.ts`:

- **The community team runs it.** `EventAccess.canEdit` answers a `community` event with
  `permission.community.manage` alone, so any Community Manager edits it, answers its waitlist,
  runs its door and messages its attendees (P88a's `event` broadcast source asks `roleOf`), and the
  creator loses it on leaving the team.
- **Switches, never a staff member's plan.** Created and published only from the console
  (`EventActor.staff`); every other door refuses the kind. It asks the `community_events` flag and
  the format flags for the event's own country (`FlagsService.allowsFeature`), never `can()`'s plan
  step, and its publish spends nobody's `events.per_month`.
- **Free, venue-less, standalone** — whichever route an edit arrives through. ADR-114; PRD §12
  q700–q703.

## Left to later prompts

The UI for all of the above (P52, P55, P56), the Suggest a Date entry point (P72, P73) and the AI
surfaces (P84d). The draft lifetime is still PRD §12 q81; the open questions P43 raised are
q223–q227 (q226 resolved by P49), and P84a raised q586–q587.

## A group's events (P51)

`GET /groups/:groupId/events?when=upcoming|past` (`group-events.controller.ts`, `EventStore.forGroup`): published
and cancelled (upcoming) or published and archived (past), never drafts or `UNINDEXED_EVENT_TYPES`. Who may list
them is `EventAccess.canView`'s group rule through `GROUP_EVENTS` — approved and public: everybody; approved and
private: active members and `permission.event.edit` holders; otherwise editors only — and every no is a 404. The
response is a `GroupEventSummary`, which carries no per-viewer value (ADR-059).

## A product's events (TASK-132b)

`GET /products/:productId/events?after=&limit=` (`product-events.controller.ts`, `EventStore.forProduct`): published
events whose `event_themes` name the product, never `UNINDEXED_EVENT_TYPES`. Upcoming first, soonest start first,
then past (a start before the request's clock), most recent first; 12 a page; no flag (PRD §12 q1293, the owner's
ruling). The keyset is (bucket, `starts_at`, id), written `u|p.<epoch ms>.<id>` (`product-events.cursor.ts`), never
an offset; the start is compared at the millisecond so a cursor always lands. Each row is asked `EventAccess.canView`
for this viewer after the page is cut, so a page can be short with a `nextAfter`; a product nothing is themed on is an
empty page, not a 404 (this module reads no product table). Same `GroupEventSummary` items.

## The event form's limits (P52)

`GET /events/form-rules` (`form-rules.controller.ts`, authenticated, no `@Requires` — a read) answers the five
limits the consumer form states: `event.max_theme_products`, `taxonomy.max_topics_per_event`,
`event.max_participants`, `event.title_max_length`, `event.description_max_length`, each through `ConfigStore` at the
global scope. It is a display of the rules; every write still applies them. Declared before `GET /events/:eventId`
in `event.module.ts` for the reason `EventDraftsController` is (ADR-060, PRD §12 q309).
