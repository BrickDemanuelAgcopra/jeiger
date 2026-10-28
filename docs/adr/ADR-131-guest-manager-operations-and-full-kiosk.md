# ADR-131 — Around the Guest Manager's floor, and the full kiosk: the book is the guestbook, a thread is a subject, a to-go order is a ticket

- **Status:** Accepted
- **Superseded in part by:** [ADR-175](ADR-175-telnyx-sms-and-voice.md) — §3's inbound webhook only:
  `POST /webhooks/sms/telnyx`, Telnyx's Ed25519 signature, no configured URL (TASK-111). The threading
  rule, the registry and the idempotency stand.
- **Date:** 2026-09-28
- **Task:** P97b · TASK-097b
- **Refs:** PRD `RST-2`, `RST-1`, `RST-3`, `AUTH-6`, `ANA-1` · feature map §22 rows 3 and 4, §34 · PDD §8.7,
  §8.8, §8.9 · ADR-089 (reservations, the waitlist and the kiosk), ADR-130 (the floor), ADR-054 (bearer
  tokens), ADR-115 (analytics sources) · PRD §12 q534 (half answered), q869–q875

## Context

ADR-130 drew the floor and left the rest of feature map §22 row 3 to this task: visit notes, guest
profiles and the guestbook, email capture, two-way texting, to-go, shift copy, calendar and list views,
auto-remove, usage analytics, traffic attribution and daily reports, plus the Super Admin column's "POS
integrations". Row 4's "full kiosk" was also P97's: device entitlement, languages (P81 stored a
`restaurant_kiosks.locale` nothing read), requests, the AI wait and place in line, the SMS alert and sync
with the host. No document says more than those words about any of them.

## Decision

### 1. The book is the guestbook; the key never leaves the server

A guest is somebody **the book has seen** — a reservation that was more than a hold, or a party in the
line — keyed exactly as P81's record keys them: the account, else the blind index of the number
(`guestKeyOf`). Their record (visits, no-shows, late cancels) is P81's own `guestHistories`, so the book
and the guestbook cannot disagree.

What the Guest Manager adds is a `restaurant_guests` row created on **first write**: tags, a standing
note, and an address. A guest nobody has written about has no row and is in the guestbook all the same.

The blind index is an account lookup key (ADR-089 §6), so the wire never carries it. The id a console
sees is `guestIdOf` = the first 32 hex characters of `sha256(business || ':' || key)`, and the same
digest in PostgreSQL (`GUEST_ID_SQL`) lets a guest with no row be found by the id the list gave out. The
integration suite holds the two derivations to each other; a mutation that shifts the TypeScript slice by
one fails five tests.

**Visit notes** live on the **seating** (`table_seatings.visit_note`), because a visit is a party at a
table. The guest's visits read the seating's note, else the booking's P81 `host_note`.

### 2. Email capture needs consent, in the schema

`GuestEmailCaptureSchema.consent` is `z.literal(true)`. An address captured without consent is not
captured. The address is sealed through `CONTACT_VAULT` (`restaurant_guests.email`), and a CHECK keeps
the envelope and its consent time together. At a kiosk, an address needs a **number** too, because the
guestbook knows a guest with no account only by the number they gave (`KioskWaitlistJoinSchema`'s
refinement). Forgetting an address is never gated.

Nothing reads a captured address yet. No campaign path addresses a restaurant's guests (q873).

### 3. A text thread is a subject, and a reply belongs to the last text sent to its number

The host texts **a booking, a party in the line or a to-go order**: the number that row carries, which the
guest gave for exactly this. So a thread is `(subject_type, subject_id)` and never a person. A text needs
the subject to be this business's, to have a number, and to be open or closed within
`guest_manager.texting.windowHours`.

Sending costs money and is what the add-on sells, so it asks the owner's `can('guest_manager')` and counts
toward `dailyCap` under a per-business advisory lock. A business past the cap is refused with 429.

The row is written first, then handed to the engine (`business.guest_text`, SMS only, idempotent on the
row's id). If the engine will not take it, the row is deleted and the host is told. A thread must never
show a text that did not go.

**Inbound** is new to the platform. The notification module owns the provider, so it owns the webhook:
`POST /webhooks/sms/twilio`, verified with the Twilio SDK's own `validateRequest` against the configured
`TWILIO_SMS_INBOUND_URL` (a request that crossed the ingress does not carry the URL Twilio signed). What a
reply means belongs to whoever sent the text, so the webhook dispatches to an `InboundSmsRegistry`, and
restaurant registers a handler.

One Messaging Service texts every restaurant's guests, so a reply is matched by its sender's **blind
index** to the most recent text sent to that number within `replyWindowHours`. That is the conversation
it most plausibly answers. A reply to nothing is dropped, and a redelivered webhook lands once
(`provider_message_id` is unique). Nothing about a reply is logged but its message id.

Texts live in PostgreSQL, not Cassandra's `messages`. They are a handful per booking, read as one thread,
and must go with the booking under `AUTH-6`.

### 4. A to-go order is a ticket, not a sale

A to-go order records who is collecting, what they ordered (as the host typed it), when, and whether it
is ready. It carries no price. Menus, prices and online ordering are `RST-3`'s, and JEIGER's money is a
`transactions` row in minor units, which free text cannot be (q872).

The order moves `placed → ready → picked_up`, can be `cancelled` from either open status, and can go
`placed → picked_up` for an order collected the moment it was bagged. Taking an order is gated; moving one
along is not, because a lapsed add-on must not strand a bag on the counter. "Ready" texts the number the
order gave, once per order.

### 5. Auto-remove of a no-show answers half of q534, for a business that turns it on

`guest_manager_settings.auto_no_show_minutes` (null is off, never less than
`reservation.no_show_grace_minutes`, at most 240) makes the restaurant sweep mark a **confirmed** booking
nobody arrived for a no-show. It does this through `ReservationService.applyHostAction`, the host's own
path, so:

- the fee the policy fixed is recorded (never charged);
- the guest is told as if the host had pressed the button;
- the event carries a `system` actor.

An `arrived` party is in the building and is never removed. Turning it on is the add-on. The sweep also
asks the owner's `guest_manager` once per business per run, so a lapsed add-on returns the book to P81's
hand-marked no-shows. Automation is what the add-on sells; working the floor is not.

### 6. The POS port is two moments and a `none` adapter

The port follows the `reservation-partners` shape: `PosRegistry` registers `NoPosAdapter` at
construction. An adapter is available when it is registered **and** listed in
`guest_manager.pos_providers` (`['none']`), and a business chooses one in its settings.

A till is told the two moments a check would open and close: a seating opened and a seating cleared. It
hears the tables and the party size, never a guest. The call happens after commit and never raises. An
operator de-listing an adapter silences it at once (q871).

### 7. Reports are recomputed; the calendar is the book in the listing's zone

The daily report (`GET …/floor/reports/daily`) and the calendar (`GET …/floor/calendar`, at most 62 days)
are pure contracts functions over rows fetched for the local day(s), drawn in the listing's own zone
(`dayWindow` from `instantOfZoned`). An average over nothing is `null`, and a property test checks the
report against a naive count.

The **list view** is P81's `GET …/reservations` with `from`/`to`, which this does not duplicate. **Shift
copy** duplicates a P81 shift under a new name, **inactive**, through the same replace-the-list write as
`PUT …/shifts`.

**Usage analytics and traffic attribution** are five new §34 metrics from the restaurant analytics
source:

- `restaurant.link_reservations` by the channel a booking link was posted to (`reservation_links.source`);
- `restaurant.seatings` by kind;
- `restaurant.seated_covers`;
- `restaurant.to_go_orders`;
- `restaurant.guest_texts` by direction.

All five use the catalogue's existing `source` and `type` dimensions, so `analytics_facts`' CHECK does
not change.

### 8. The full kiosk

- **Device entitlement** is P81's `can('kiosk')`, re-asked on every route including the new one. A test
  flips the plan between requests and every route refuses; a mutation that drops the ask is caught.
- **Languages.** A kiosk has its `locale` and up to five further `languages`. A party that joins in one of
  them stores it (`waitlist_parties.locale`), and every later text to that party is looked up at it: the
  notification engine's `recipient.locale` ladder, which nothing had passed before. A language the kiosk
  does not offer is refused.
- **Requests** are keys from `kiosk.request_options`, so the host reads "high chair" in their own
  language whatever the guest tapped. They are stored at joining (`waitlist_parties.requests`) and at
  check-in, where they are added to `reservations.guest_requests`. The app's join takes them too.
- **AI wait and place in line.** Joining quotes the wait through the model once (P81).
  `GET /kiosk/waitlist/:partyId` shows a kiosk party's place, that quote and the live heuristic, and never
  asks the model again, because a public read must not carry a per-view cost. It answers only for a kiosk
  party of the kiosk's business, with no name and no number.
- **SMS alert** is P81's texts, now in the party's language.
- **Host sync** is the session's `floor`: free tables and the largest, as counts (`kioskFloorOf`: an
  `available` table not set aside for a booking inside `kiosk.free_table_horizon_minutes`), and the
  party read's `tableReady`, which turns true when the host notifies. A venue with no tables answers
  `null`, which is P81's kiosk exactly.

### 9. What is gated

`@Requires('guest_manager')` on the route and the owner's plan in the service (ADR-130 §2, q868) apply
to:

- a profile write;
- an email capture;
- a visit note;
- a text;
- a to-go order;
- the settings.

Nothing else is gated: reads, forgetting an address, moving a to-go order along, the calendar and the
reports. Copying a shift is a shift write, so it is `@Requires('reservations')`, as P81's shifts are.

## Consequences

- Four tables and five columns, all nullable or defaulted, so the release before this one reads and
  writes them unchanged. The three new CHECK catalogues (`GUEST_TEXT_SUBJECTS`, `GUEST_TEXT_DIRECTIONS`,
  `TO_GO_STATUSES`) are in `check-catalogues.snapshot.json`.
- `AUTH-6`: what a restaurant wrote about an **account** (its profile, the texts on its bookings and
  places in line) is removed, and a host's note on one of its visits is nulled with the seating kept. The
  erasure runs before P81 detaches the bookings, because they are how the texts are found. A guest known
  only by a number is out of any account's reach, as P81's bookings are. Whoever on a team sent a text,
  wrote a profile, took an order or saved the settings is forgotten.
- Two new SMS templates, `business.guest_text` and `business.to_go_ready`, with copy seeded by
  `1789009010000-GuestManagerNotificationCopy`. The host's words render unescaped (`{{{body}}}`), proved
  through the real engine.
- `TWILIO_SMS_INBOUND_URL` is optional. Unset, inbound is 503 and texting is one-way; nothing else in the
  deployment changes (q869).
- The floor console and the kiosk page that draw all of this are TASK-097c's.

## Alternatives rejected

- **A guest table as the identity, filled by every write path.** Every reservation, party and sweep
  would need a hook. The book already knows its guests.
- **The blind index (or `user:<id>`) as the wire id.** It is an account lookup key, correlatable across
  businesses.
- **A dedicated number per restaurant.** No document buys numbers, and one Messaging Service is what
  P09 deployed.
- **Priced to-go orders.** They would be a second menu and a second checkout beside `RST-3`'s.
- **Auto-remove on for everybody, by config.** q534 asked whether a booking _should_ lapse. That is a
  business's decision about its own guests, and P81's default (nobody marks it) is kept for everyone who
  does not decide.
