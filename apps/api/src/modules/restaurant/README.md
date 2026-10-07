# `restaurant` module

**PRD areas:** `RST-*` · **Opened by:** P44 · TASK-044 (`RST-4`, with `EVT-4` and `INB-1` routing)
· **Reservations, waitlist and kiosk:** P81 · TASK-081a (`RST-1`) · **Guest experience survey:** P85d ·
TASK-085d (`REV-3`) · **Guest Manager floor:** P97a · TASK-097a (`RST-2`) · **Around the floor and the
full kiosk:** P97b · TASK-097b (`RST-2`) · **Menus, Menu Vision and ordering:** P98a · TASK-098a
(`RST-3`) · **Host mode:** P99b · TASK-099b (`AIP-1`) · **Source of truth:** PDD §4, §8.5, §8.7–§8.10,
§8.12 · **Decision records:** ADR-052, ADR-089, ADR-102, ADR-130, ADR-131, ADR-132, ADR-134

Reservations, the remote waitlist and kiosk basics (P81), the **guest experience survey** a completed
visit is texted (P85d), and — from P44 — **venue event bookings**: a Meetup or Date Event's request to
hold its slot at a registered venue, routed into the venue's inbox. The bookings and the reservations
draw on one room, under one lock.

## Layout

| File / folder                                      | What it owns                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `restaurant.store.ts`                              | The only reader of the seven `RST-1` tables; the three advisory locks                                    |
| `restaurant-capabilities.service.ts`               | `can('reservations')` / `can('kiosk')` of the business, at the act, behind the `restaurant` flag         |
| `reservations/reservation-inventory.*`             | Settings, shifts, areas and the room's holdings → the pure engine's context                              |
| `reservations/reservation.service.ts`              | Hold, confirm, modify, cancel, the front of house, the partner door, check-in, the timers                |
| `reservations/reservation-settings.*`              | Settings, shifts, seating areas, booking links                                                           |
| `reservations/reservation-availability.*`          | What a guest may book: the options and one date's slots                                                  |
| `reservations/reservation-partners.ts`             | The partner registry — no adapter ships (PRD §12 q538)                                                   |
| `waitlist/waitlist.service.ts`                     | The line, the SMS updates, the claim window, the status link                                             |
| `waitlist/wait-estimator.service.ts`               | The model's minutes, else the heuristic                                                                  |
| `kiosk/`                                           | The device token, its guard, and what a kiosk may do                                                     |
| `restaurant.jobs.ts` / `-timers.service`           | The `restaurant` queue's names, keys and delayed jobs                                                    |
| `restaurant-jobs.module.ts`                        | Its worker — imported by `api-worker` alone                                                              |
| `restaurant.announcer.ts`                          | `reservation.updated`, `waitlist.updated` and every notice, best-effort after commit                     |
| `venue-booking.*`                                  | P44: the request at the trigger, the three decisions, withdrawal, reconciliation                         |
| `surveys/survey.store.ts`                          | The only reader of `guest_surveys` and `guest_survey_summaries`; the summary lock                        |
| `surveys/survey.service.ts`                        | Send, read by the link, answer once, the figures, the venue's dashboard                                  |
| `surveys/survey-analyser.service.ts`               | The comment's sentiment and the venue's paragraph, or nothing                                            |
| `surveys/survey.controller.ts`                     | The guest's `@Public()` link, and the venue's dashboard read                                             |
| `guest-manager/guest-manager.store.ts`             | P97a: the only reader of the six floor tables (floor plans, sections, tables, seatings, assignments)     |
| `guest-manager/floor.service.ts`                   | Floor plans, sections, tables and the floor read; the owner's `guest_manager` asked on setup             |
| `guest-manager/seating.service.ts`                 | Seat, clear, course, block/unblock/clean, set tables aside for a booking or a room                       |
| `guest-manager/table-commitments.*`                | What a table is set aside for, read from the booking's owner (a link, never a copied slot)               |
| `guest-manager/guest-operations.store.ts`          | P97b: the only reader of `restaurant_guests`, `guest_texts`, `to_go_orders`, `guest_manager_settings`    |
| `guest-manager/guestbook.service.ts`               | The guestbook, a guest's profile, visit notes, email capture                                             |
| `guest-manager/guest-texts.service.ts`             | Two-way texting; the `InboundSmsRegistry` handler that threads a reply                                   |
| `guest-manager/to-go.service.ts`                   | To-go tickets (no price) and "ready"                                                                     |
| `guest-manager/guest-manager-settings.*`           | Auto-remove of a no-show (the sweep's half) and the chosen POS                                           |
| `guest-manager/guest-manager-reports.*`            | The book's calendar and the daily report, in the listing's zone                                          |
| `guest-manager/pos.port.ts`                        | The POS port and its one adapter, `none` (PRD §12 q871)                                                  |
| `menus/menu.store.ts`                              | P98a: the only reader of the three menu tables and `restaurant_menu_imports`                             |
| `menus/menu.service.ts`                            | Menus, sections, dishes (dietary keys, owned photos); the public read with approved photos only          |
| `menus/menu-vision.service.ts`                     | Menu Vision: a gallery photograph → a draft, the owner's `menu_vision` asked; apply or discard           |
| `menus/menus.controller.ts`                        | The dashboard's menu manager and Menu Vision, `permission.menu.manage`                                   |
| `ordering/ordering.port.ts`                        | `OrderingRegistry` and its one adapter, `direct` (PRD §12 q883)                                          |
| `ordering/ordering.store.ts`                       | P98a: the only reader of ordering links, referrals and `restaurant_orders`                               |
| `ordering/ordering.service.ts`                     | Links, the Order tap (a referral), and `commission_ordering` on a reported order                         |
| `ordering/ordering.controller.ts`                  | The links, the guest's menus/Order doors (`@Public()`), and the provider's signed callback               |
| `ordering/ordering-statements.service.ts`          | TASK-106i: a provider's statement reconciling its claims, each settled or rejected once (q882)           |
| `ordering/admin-ordering-statements.controller.ts` | `/admin/ordering-statements`: record (`permission.finance.manage`) and read (`permission.plan.read`)     |
| `host/host-skills.ts`                              | P99b: Host mode — the seven skills a call to the AI receptionist runs here (`ReceptionistSkillRegistry`) |
| `guest-requests.ts`                                | A guest's structured requests, checked against `kiosk.request_options`                                   |
| `guest-contact.ts`                                 | Opening a booking's sealed phone and address — the notices' and the survey's                             |
| `restaurant-data-rights.contributor.ts`            | `AUTH-6`: cancels what is ahead, detaches the person, deletes their place in a line                      |

## Rules this module holds

### Reservations and the waitlist (P81)

- **Availability is peak occupancy** — per seating area and for the room — and the slots a page offers are
  the same rule the hold asks (`reservationSlots` is `reservationFit` over a date). The rules are pure
  functions in `@jeiger/contracts`; this module locks, reads, asks, writes and announces.
- **One room, one lock.** Every reservation write takes `lockVenue` — _the same key_ P44's acceptance takes
  — and each side counts the other: a reservation counts accepted venue bookings as holding the room, and
  an acceptance adds the reservations' peak over its slot.
- **A hold frees itself.** `held` counts only while `hold_expires_at` is ahead; the sweep is bookkeeping. A
  confirmation that finds it lapsed settles it, **commits**, and raises `hold_expired` outside the
  transaction (the P58 rule).
- **The business's capability is asked of the business, at the act** (`can('reservations')`,
  `can('kiosk')`), and again at every later act; the guest's routes carry no `@Requires()`.
- **The terms are fixed at confirmation**: the policy is copied onto the row, and its fees are recorded,
  never charged (q537).
- **The line is first come, first served** under the waitlist lock, the head told once, a notified party
  timed out by a job carrying its `notified_at`. A no-account party's status link is **re-minted with every
  message** — only the hash is stored, so the newest SMS is the one that works.
- **A kiosk is a device, not a person**: a token on `x-jeiger-kiosk-token`, `@Public()` to the JWT guard,
  `KioskGuard` the whole of its authentication, and `can('kiosk')` re-asked per request.

### The Guest Manager's floor (P97a)

- **A table's status is what is physically true** (`available`, `seated`, `cleaning`, `blocked`); "reserved"
  is an assignment with a time, derived when the console draws. Seating and clearing are acts on a
  **seating** (one party at one or more tables, with its course).
- **One transaction moves the floor and the party**: `ReservationService.applyHostAction` and
  `WaitlistService.departIn` are the in-transaction halves of the host's own actions, and their `after…`
  halves send the notices after commit. The fit is decided before either runs.
- **One lock order**: the venue, then the booking or seating row, then the tables in id order, then the
  waitlist. `confirm` takes the venue before the row for the same reason.
- **An assignment is a link.** Its slot is read from the booking's owner (`reservationWindows`,
  `acceptedWindows`), so an ended booking frees its tables with no job; a moved reservation drops its links.
- **A seated party with no reservation holds covers** until it is expected to leave (q535): the reservation
  engine and a venue booking's acceptance both count it.
- **`guest_manager` on setup only**, asked on the route and of the owner's plan; working the floor is never
  gated.

### Around the floor, and the full kiosk (P97b)

- **The book is the guestbook.** A guest is somebody the book has seen, keyed as P81's record keys them;
  `restaurant_guests` holds only what was added, created on first write. The wire carries `guestIdOf`
  (`sha256(business:key)`, 32 hex) and never the blind index; `GUEST_ID_SQL` is the same digest in SQL.
- **A thread is a subject**, not a person: a booking, a party or a to-go order, on the number it carries,
  inside `guest_manager.texting`'s window and daily cap. The row, then the send; a refused send deletes the
  row. A reply joins the latest text to its number (`InboundSmsRegistry`, once per provider message id).
- **A to-go order is a ticket** with no price (q872); moving one along is never gated.
- **Auto-remove goes through the host's path** (`applyHostAction`): confirmed only, never sooner than the
  grace, the owner's add-on asked per run.
- **The kiosk re-asks `can('kiosk')` on every route**; a party's texts go in the language it chose; a
  public read never asks the model.

### Menus, Menu Vision and ordering (P98a)

- **A menu is the restaurant's own**, not `products`: prices in minor units of the menu's currency (fixed
  at creation), dietary marks from the taxonomy's `dietary` group, photos the business owns, `popular` the
  restaurant's mark. Archiving cascades; nothing is deleted.
- **A model writes a draft.** Menu Vision reads a derived variant of a gallery photograph (never the
  original), asks for prices **as printed** and parses them on the server; the reviewer applies the edited
  draft as a new menu, once, or discards it. The prompt ships unregistered. `GET …/menu-imports` lists the
  drafts still waiting (P98b's narrow read for the dashboard, newest first, at most 20).
- **The owner's plan is asked for Menu Vision** (q868); nothing else here is sold, so the rest asks
  `permission.menu.manage` and the `restaurant` flag in the service (q886).
- **An Order tap records a surface, never a person.** A provider that reports the order back with the
  referral id earns JEIGER `commission_ordering` — a `pending` `order` row, ledger first, idempotent on
  the provider's order id. `direct` reports nothing and earns nothing.
- **A claim is settled once** (TASK-106i, ADR-167). The provider is an `integration` partner
  (`ORDERING_PARTNERS`, `@Optional()`), whose id prices its claims; finance records its statement and
  each line, under the claim's row lock, settles it (`succeeded`), rejects it (`failed`) or records why
  it did neither (`orderingStatementOutcomeOf`). The decision is a column a trigger freezes, with one
  deciding line per order; a rejected claim that is later cancelled reverses nothing.

### Host mode (P99b)

- **A skill is the guest's own path, on the caller's number.** Booking is `ReservationService.bookByPhone`
  (the hold and the confirmation in one act; no card by voice), a party is `WaitlistService.join` with source
  `phone`, the wait is `summary`, a dietary answer reads `MenuService`, an ordering link is
  `OrderingService.phoneLink` (a `phone` referral). No second implementation of any rule.
- **A change or a cancellation needs the code and the number** it was booked on (q896); the account caps are
  the number's at this restaurant, under `lockGuestPhone`; a repeated booking is the one already made.
- **Offered is the capability, asked of the owner** (the `restaurant` flag for the listing's country, the
  owner's `reservations`); the book's state — a closed line, a full room, a taken guaranteed area — is
  **spoken**, with the nearest free times, and the call listens on.
- **Words are `receptionist.host_phrases`**; names stay the restaurant's, matched by their words
  (`matchSpokenName`: two fits are no answer).

### The guest experience survey (P85d)

- **The questions are a config row, not a business setting.** Feature map §16's Business column is
  "View dashboard" and nothing else, so `survey.template` (region-scoped) is the survey and there is
  no per-business editor to build. It is **frozen onto the row** when a survey is sent, so editing the
  template never changes what an already-sent survey asked (P67).
- **No feature key, and a flag that gates none.** §29's matrix sells no tier of a survey, so a key
  would refuse every account at `can()`'s `plan` step (P83a, q543). The capability is the
  `guest_survey` flag, asked in the service — at the **send** and on the venue's **dashboard**, and
  never on the guest's routes: turning it off stops new sends, it does not strand somebody holding a
  link they were texted an hour ago.
- **The link is the identity and reading never spends it.** ADR-054's token, `?t=`, `@Public()` plus
  the token-guessing bucket. Forged 404; an expired link still reads and says `expired`; only the
  **answer** is 409 `survey_answered` or 410 `survey_expired`, both re-checked under the row lock.
- **SMS and email only.** No push and no inbox: a token in an `inbox_items` row is what
  `settlement-copy.ts` exists to avoid, and a path-only deep link needs a signed-in page that does not
  exist, because whoever ate the meal is often not the account that booked.
- **The figures are arithmetic and `null` is not `0`.** `summariseSurveys` in `@jeiger/contracts`,
  recomputed from the rows. No minimum cohort (these are figures about the _restaurant_), and a
  response with no comment is silent rather than neutral.
- **Two model calls, in `api-worker`, behind four switches of which three ship closed.** Everything
  that can go wrong records nothing; a summary quoting words no guest wrote is refused **whole**.
- **The send is idempotent by `reservation_id` UNIQUE**, its job carries the `closed_at` it was
  scheduled for, and expiry rides the existing hold sweep — bookkeeping, since an expired link is
  already refused by its date.

### Venue bookings (P44)

- **The request is the platform's.** `event.confirmed` requests the venue; `event.sent` does too only when
  `venue.request_on_send` is on. One active booking per event (partial unique index).
- **Deciding** is `permission.reservation.manage` at the business, `@Requires('venue.book')` and the
  category context guard. **Seeing the thread** is `permission.inbox.manage` (social).
- **Capacity refuses only on acceptance**, counted under the venue lock — since P81 the room's reservations
  count too. Declared availability is a hint on the venue search, never a refusal.
- **Everything after a commit is best-effort**: thread line, notification, domain event.
- **Moving an event withdraws its booking** and requests again if due (PRD §12 q229).
- **`GET …/venue-bookings/routing`** explains the routing in force to P54's dashboard. It is declared
  **before** `GET :bookingId`, and a test asserts that — as `…/reservations/settings` and its siblings are
  declared before `…/reservations/:reservationId`.

## What it depends on

`EVENT_BOOKINGS` (event), `BUSINESS_THREADS` (social), `SERVICE_PROVIDERS`, `VenueService` and
`ProductService` (business), `CARD_HOLDS` (commerce), `CONTACT_VAULT` (identity), `AI_ENGINE`,
`EntitlementResolver`, `FlagsService`, `RbacService`, `NotificationsService`, `InboundSmsRegistry`
(notification, P97b), `ReceptionistSkillRegistry` (ai, P99b), `ConfigStore`,
`QueueService`, `EventBusPublisher`, `DataRightsRegistry`. It reads no other module's table.

## Composition roots

`app.module.ts` (routes, listener) and `api-worker.module.ts` (erasure, the trigger listener's consumer
group, and `RestaurantJobsModule` — the `restaurant` queue's worker, which is here and nowhere else). Not
the indexer.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `VENUE_OCCUPANCY`, `VENUE_BOOKING_FACTS`, `venue.booking.updated`,
  `reservation.updated` or `waitlist.updated`; nothing reads its tables. `ReservationService`,
  `WaitlistService`, `SurveyService` and `GuestManagerSettingsService` are exported for
  `RestaurantJobsModule` alone.
- Product rules belong in the `config` table (PDD §21), never as constants here.
