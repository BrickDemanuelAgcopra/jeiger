# `rsvp` module

**PRD areas:** `RSVP-1`, `RSVP-2`, `RSVP-3`, `RSVP-4`, `RSVP-5` · **Opened by:** P04 · TASK-004 ·
**Basics built by:** P48 · TASK-048 · **Waitlist and check-in:** P86a · TASK-086a ·
**Paid tickets:** P86b · TASK-086b · **Membership dues:** P103a · TASK-103a ·
**Fundraising:** P103b · TASK-103b
· **Source of truth:** PDD §4, §5.1 `rsvps`, §13; feature map §14 rows 1–5, §28 row 4 ·
**Decision records:** ADR-056, ADR-103, ADR-104, ADR-150, ADR-151

RSVPs: Yes / Maybe / cancel, plus-ones, capacity, the RSVP window and deadline, RSVP questions and
basic registration forms, organizer add / remove / guest counts, the attendee list with
entitlement-based detail, attendee insights, and the confirmation, reminder, update and cancellation
notices — and, from P86a, the **waitlist** (joining a full event, auto-promotion, the claim window,
the organizer's reorder and override past capacity) and **check-in** (the attendee's QR, the scanner
window, manual and bulk marking, the attendance history and its retention), and, from P86b, **paid
tickets** (`RSVP-4`): tiers with an early-bird price, promo codes, the `ticket_fee` service fee,
Stripe checkout, refunds, disputes, the organizer payout and the ticket half of §28's Money page.

Every surface — the web ticket wallet, Buy, the organizer's scanner, the dashboard and §40's
consoles — is TASK-086c's. **Membership dues** (`RSVP-5`) are P103a's API — a group's plan, a
member's dues, a charge per billed period, renewals off-session on the saved card through commerce's
`DUES_BILLING`, retries, reminders, waive, refund and the organizer's payout (ADR-150); their
surfaces are TASK-103c/d's. **Fundraising** (`RSVP-5`) is P103b's API — a campaign per `fundraising`
event, donations through commerce's on-session `DONATION_BILLING`, card-less pledges, the donor list
(anonymity honoured), the totals (`fundraisingTotals`, which `FundraisingStore.totalsFor` is held to),
refunds, disputes, a cancelled event's refunds and the one organizer payout (ADR-151); its surfaces
are TASK-103c/d's too. The Pro form builder is P100's.

## Layout

| Folder / file                                 | What it owns                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `rsvp.controller.ts`                          | `RsvpSettingsController`, `RsvpController` (incl. the QR mint), `AttendeesController`                                        |
| `waitlist.controller.ts`                      | `EventWaitlistController`, `EventCheckInsController`, `EventAttendanceController`, `MeAttendanceController`                  |
| `settings/rsvp-settings.service.ts`           | Opening RSVPs: capacity under `attendees.max`, the window, guests, questions, the form gate, the queue toggle                |
| `responding/rsvp.service.ts`                  | Yes, Maybe, cancel; organizer add, guests, remove; capacity and the promotion pass under the advisory lock                   |
| `waitlist/waitlist.service.ts`                | Join, leave, the organizer's line, offer, reorder, remove — and the claim-expiry handler                                     |
| `waitlist/waitlist-promotion.service.ts`      | The **one** pass: settle lapsed offers, offer freed places, publish after commit                                             |
| `waitlist/waitlist-timers.service.ts`         | The `rsvp` queue's job names and the claim-window job                                                                        |
| `attendance/attendance.service.ts`            | The attendee's QR, the scanner window, manual and bulk marking, the door list, the history                                   |
| `attendance/attendee-token.ts`                | ADR-054's bearer credential: 256 bits, base64url, only the SHA-256 kept                                                      |
| `attendees/attendee-list.service.ts`          | The viewer's detail (`organizer` / `full` / `limited`) and the list                                                          |
| `attendees/attendee-insights.service.ts`      | First-timers, shared interests, age bands and genders under `rsvp.insights_min_cohort`                                       |
| `reminders/`                                  | `RsvpReminders` (schedule, re-check, send) and the `reminder` queue's processor (api-worker)                                 |
| `rsvp.processor.ts`                           | The `rsvp` queue (api-worker): the claim expiry and the attendance retention sweep                                           |
| `notifications/`                              | `RsvpNotifier` (six templates) and the `event.updated` / `event.cancelled` consumer                                          |
| `contributors/rsvp-registrations.ts`          | `DataRightsRegistry`, `ProfileStatRegistry`, `EventAttendanceRegistry` — both directions (P87c's `attendingAmong`)           |
| `admin-rsvps.controller.ts`                   | §40's RSVPs & Attendance ▸ RSVPs (P55)                                                                                       |
| `admin-waitlists.controller.ts`               | §40's ▸ Waitlists, and ▸ QR Check-ins / ▸ No-shows as one route with `?status=`                                              |
| `rsvp.store.ts`                               | Every read and write of the four tables, and `lockEvent`                                                                     |
| `rsvp.events.ts`                              | `rsvp.updated`, `rsvp.waitlist_updated`, `rsvp.attendance_recorded`, `ticket.order_updated`                                  |
| `tickets.controller.ts`                       | P86b: the buyer, the organizer's `manage/` catalogue, and `/me/tickets`                                                      |
| `admin-tickets.controller.ts`                 | P86b: §40's RSVPs & Attendance ▸ Tickets (read-only)                                                                         |
| `tickets/ticket-catalogue.service.ts`         | Tiers and promo codes: the price bound, the payable organizer, the reprice refusal                                           |
| `tickets/ticket-checkout.service.ts`          | The quote, the fee, the promo code, the hold and the PaymentIntent                                                           |
| `tickets/ticket-order.service.ts`             | Settle, abandon, refund, dispute — and the `rsvps` row a settled order writes                                                |
| `tickets/ticket-payout.service.ts`            | One transfer per event, after it ends. No commission                                                                         |
| `tickets/ticket-payment.listener.ts`          | `ticket.payment.updated` from `commerce`; re-reads `LEDGER`, and rethrows                                                    |
| `tickets/ticket-timers.service.ts`            | `ticket-order-settle`, `ticket-payout`, `ticket-sweep` on the `rsvp` queue                                                   |
| `tickets/ticket-views.service.ts`             | The wallet, the organizer's sales page, §40's list                                                                           |
| `tickets/ticket.store.ts`                     | Every read and write of the six ticket tables                                                                                |
| `dues.controller.ts`                          | P103a: `GroupDuesController` (the member), `GroupDuesManageController` (the organizer), `MeDuesController`                   |
| `admin-dues.controller.ts`                    | P103a: §40's Money ▸ Tickets/Dues/Donations, dues half (read-only)                                                           |
| `dues/dues-cycle.service.ts`                  | Renew, attempt, settle, paid, failed, retry, lapse, remind, disputes, the sweep — the one cycle                              |
| `dues/dues-member.service.ts`                 | Join (trial or first period on-session), pay by hand, cancel, the member's own reads                                         |
| `dues/dues-organizer.service.ts`              | The plan, retire, waive, refund (until paid out), the organizer's summary                                                    |
| `dues/dues-payout.service.ts`                 | One Connect transfer per paid period, of the dues alone                                                                      |
| `dues/dues-listeners.ts`                      | `dues.payment.updated` (re-reads the ledger, rethrows) and `group.updated` (leavers' cycles end)                             |
| `dues/dues-timers.service.ts`                 | The six dues job names and their instants                                                                                    |
| `dues/dues.store.ts`                          | Every read and write of the four dues tables; one lock order, dues then charge                                               |
| `fundraising.controller.ts`                   | P103b: `EventFundraisingController` (the donor), `EventFundraisingManageController` (the organizer), `MeDonationsController` |
| `admin-donations.controller.ts`               | P103b: §40's Money ▸ Tickets/Dues/Donations, donations half (read-only)                                                      |
| `fundraising/fundraising-donor.service.ts`    | The campaign view and totals, the donor list, donate, pledge, withdraw                                                       |
| `fundraising/fundraising-campaign.service.ts` | Set, close, refund, the organizer's summary, a cancelled event, the sweep                                                    |
| `fundraising/donation-settlement.service.ts`  | The one `settle` every payment outcome goes through, and the Stripe-first refund                                             |
| `fundraising/fundraising-payout.service.ts`   | One Connect transfer per closed campaign, of the gifts alone, claimed under the campaign lock                                |
| `fundraising/fundraising-listeners.ts`        | `donation.payment.updated` (re-reads the ledger, rethrows) and `event.cancelled`                                             |
| `fundraising/fundraising.store.ts`            | Every read and write of the four fundraising tables; `totalsFor` is `fundraisingTotals` in SQL                               |

## Routes

| Route                                                                                     | Gate                                                                                  |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /events/:eventId/rsvp-settings`                                                      | `@Public()`; the event's visibility                                                   |
| `PUT /events/:eventId/rsvp-settings`                                                      | `@Requires('attendees.max')`, editors; `registration.forms` in the service for a form |
| `GET` / `PUT` / `DELETE /events/:eventId/rsvp`                                            | the event's visibility; waived `universal`                                            |
| `POST /events/:eventId/rsvp/qr`                                                           | your own RSVP; `qr_checkin` asked in the service; waived `universal`                  |
| `GET /events/:eventId/attendees`, `…/attendees/insights`                                  | role, then `attendee_list.full` as a peek                                             |
| `POST /events/:eventId/attendees`, `PATCH`/`DELETE …/:userId`                             | editors (404 otherwise); waived `universal`; `override` adds past capacity            |
| `GET` / `POST` / `DELETE /events/:eventId/waitlist`                                       | the event's visibility; `event_waitlist` asked at the join; waived `universal`        |
| `GET /events/:eventId/waitlist/line`                                                      | editors (404 otherwise); declared **before** the `:entryId` routes (P54)              |
| `POST …/waitlist/:entryId/offer`, `PATCH`/`DELETE …/:entryId`                             | editors (404 otherwise); audited; waived `universal`                                  |
| `POST /events/:eventId/check-ins`                                                         | editors **and hosts**; `qr_checkin` in the service; inside the window                 |
| `GET` / `POST /events/:eventId/attendance`                                                | editors and hosts; the window applies to the write                                    |
| `GET /me/attendance`                                                                      | your own history; waived `universal`                                                  |
| `GET /admin/waitlists`, `GET /admin/attendance`                                           | `@AdminOnly()` + `permission.community.read`; read-only                               |
| `GET /events/:eventId/tickets/tiers`                                                      | `@Public()`; the event's visibility; drafts excluded                                  |
| `POST …/tickets/quote`, `POST …/tickets/orders`                                           | waived `universal`; `event_ticketing` in the service; `Idempotency-Key` on the order  |
| `GET /events/:eventId/tickets/sales`                                                      | editors (404 otherwise); waived `universal`                                           |
| `POST …/tickets/orders/:orderId/refund`                                                   | editors (404 otherwise); waived `universal`                                           |
| `…/tickets/manage/tiers`, `…/manage/promo-codes`                                          | `@Requires('event.ticketing')`, editors; audited                                      |
| `GET /me/tickets`, `GET /me/tickets/:orderId`                                             | your own orders; the second settles a payment on the way                              |
| `GET /admin/ticket-orders`                                                                | `@AdminOnly()` + `permission.community.read`; read-only                               |
| `GET /groups/:groupId/dues`, `GET /me/dues`                                               | your own dues; waived `universal`                                                     |
| `POST …/dues/subscribe`, `POST …/dues/pay`, `DELETE …/dues`                               | waived `universal`; `member_dues` in the service; `Idempotency-Key` on the two POSTs  |
| `GET /groups/:groupId/dues/manage`                                                        | `permission.group.dues` at the group (the Primary Organizer)                          |
| `…/dues/manage/plan`, `…/members/:duesId/waive`, `…/charges/:chargeId/refund`             | `@Requires('group.dues')` + `permission.group.dues`; audited                          |
| `GET /admin/dues-charges`                                                                 | `@AdminOnly()` + `permission.community.read`; read-only                               |
| `GET /events/:eventId/fundraising`, `…/fundraising/donors`                                | `@Public()`; the event's visibility                                                   |
| `POST …/fundraising/donations`, `POST`/`DELETE …/fundraising/pledge`, `GET /me/donations` | waived `universal`; `fundraising` in the service; `Idempotency-Key` on donations      |
| `GET /events/:eventId/fundraising/manage`                                                 | editors (404 otherwise)                                                               |
| `PUT …/fundraising/manage/campaign`                                                       | `@Requires('event.create.fundraising')`, editors; audited                             |
| `POST …/manage/campaign/close`, `POST …/manage/donations/:donationId/refund`              | waived `universal` (stopping and giving back are never gated); editors; audited       |
| `GET /admin/donations`                                                                    | `@AdminOnly()` + `permission.community.read`; read-only                               |

## Rules this module holds

- **An event takes RSVPs only once an editor opens them**, and only for `RSVP_EVENT_TYPES` (not
  `date`, not `meetup`). `attendees.max` is organizer-audience with no default organizer plan, so
  nothing takes RSVPs until one is granted (PRD §12 q260).
- **Capacity is a sum across three tables**, read under `lockEvent`
  (`pg_advisory_xact_lock(hashtextextended(event_id, 0))`) in every write that can move it: every Yes
  and its guests, **plus the party of every live waitlist offer and every live checkout hold**. Maybe takes no place. An event with
  no capacity of its own is bounded by `rsvp.max_capacity`.
- **The deadline stops a Yes, a Maybe and a change between them — not a cancellation.** Nothing
  changes once the event has started. An organizer ignores the window but not the guest limits, and
  capacity only with an explicit, audited override.
- **`removed` is terminal for the attendee**; only an organizer adds them back.
- **Answers are the organizer's.** They appear at `organizer` detail only, never in `rsvp.updated`,
  an audit row or a log line; they are exported to their author.
- **Insights come from public profile answers only** (`PROFILE_ATTRIBUTES`) and every figure is
  withheld below `rsvp.insights_min_cohort`; the viewer is left out of the room.
- **Every rule is a config row** (`rsvp.*`), a flag (`event_waitlist`, `qr_checkin`) or a feature key
  (`attendees.max`, `attendee_list.full`, `registration.forms`, `waitlist.priority`). No plan or
  region is named in code.
- **A reminder job carries the start it was scheduled for** and does nothing if the event moved or
  was cancelled; its audience is read when it runs.

### What P86a added (`RSVP-2`, `RSVP-3`; ADR-103)

- **A waitlist entry is not an RSVP, and attendance is not a status.** The queue is its own table and
  attendance is a column, so `RSVP_STATUSES` did not grow (PRD §12 q636). `null` attendance is
  "nobody has said", and **nothing turns it into a no-show by itself** (q643).
- **An offer holds the place it is for**, and the hold **expires by being read** —
  `claim_expires_at` against the caller's own `now` — so the delayed job is bookkeeping rather than
  the guarantee (q641). Claiming needs no special case: `assertCapacity` already leaves the caller's
  own rows out, so somebody holding an offer finds exactly the room it represents.
- **One promotion pass**, called inside the lock by every write that can move the headcount, which
  **returns** what happened so the timers and the messages run after commit (the P60 rule). A Yes
  runs it first, so on an event with one place free **the queue beats a walk-up**.
- **The order is the pure `eventWaitlistLine`** — an organizer's override, then the join instant moved
  earlier by `rsvp.waitlist_priority_bonus_minutes` for a `waitlist.priority` holder, then the id. That
  bonus ships at `0`, so out of the box the queue is first come, first served (q638). The entitlement
  is resolved at the join and on the person's own read, never in a fan-out under a lock.
- **One switch, not two**: the `event_waitlist` flag and the organizer's `waitlist_enabled`. Both
  flags have an empty `gates` list, so the services ask them (the P82b rule), and each is asked at the
  act that _begins_ something — switching a feature off stops new arrivals rather than stranding the
  people already there.
- **The attendee's QR is ADR-054's bearer credential**, replaced on every ask and looked up **scoped
  to its event** (q639). The scanner window is a pure contracts function, measured from the event's
  **end** (q637).
- **`event_check_ins` is append-only by the absence of a code path**: an insert, reads, exactly two
  deletes (the retention sweep and erasure) and one update that touches `recorded_by` alone.
  `rsvp-migration.test.ts` greps the module for a third.
- **`rsvp_count` keeps its meaning** and `events_attended` is a second contributor beside it (q267).
  Neither is displayed until `profile.visible_stats` names it, and its default does not name
  `events_attended`.

## What it depends on

Injected ports and registries only: `EVENT_RSVPS`, `EventAttendanceRegistry` (event);
`PROFILE_NAMES`, `PROFILE_ATTRIBUTES`, `ProfileStatRegistry` (profile); `EntitlementResolver`,
`FlagsService`, `ConfigStore`, `AuditService`, `NotificationsService`, `QueueService`,
`EventBusPublisher`, `DataRightsRegistry`. It exports nothing, and nothing reads its tables.

## Composition roots

`app.module.ts` (`RsvpModule.forRoot({ processors: false })`) for the routes and the consumer;
`api-worker.module.ts` (`processors: true`) for the two processors, the retention schedule and the
erasure contributor.

Two queues. `reminder` carries the RSVP reminder; `rsvp` (P86a) carries the waitlist's claim
windows, the attendance retention sweep and — from P86b — `ticket-order-settle`, `ticket-payout` and
`ticket-sweep`: its own queue because a lapsing claim window **moves state**, which is why
`costshare` and `dating-match` have theirs, and `api-worker` claims it in `values.yaml`.
Both workers **fail a job name they do not know** — the RPS countdown reminders need their own
handler or queue.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `rsvp.updated`, `rsvp.waitlist_updated`,
  `rsvp.attendance_recorded` or a registry it contributes to. They never import this module's store
  and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` or a documented waiver in
  `test/requires-sweep.e2e.test.ts`, and emits a domain event.
