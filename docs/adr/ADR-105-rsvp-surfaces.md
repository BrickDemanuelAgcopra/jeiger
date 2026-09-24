# ADR-105 — The organizer's event consoles live where the event does; a public route may not carry `@CurrentUser()`; and a feature nobody can turn on is a feature nobody has

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P86c · TASK-086c
- **Refs:** PRD `RSVP-1`, `RSVP-2`, `RSVP-3`, `RSVP-4` (and `EVT-1`, `PAY-1`, `AUTH-7`) ·
  PDD §2, §4 (`rsvp`), §14, §18 · feature map §14, §28 row 4, §40 (Events ▸ Paid;
  RSVPs & Attendance ▸ Waitlists / Tickets / QR Check-ins / No-shows) · ADR-054
  (bearer credentials) · ADR-056 (RSVP basics) · ADR-103 (the waitlist and
  check-in) · ADR-104 (paid tickets) · PRD §12 questions 652–657 ·
  `apps/web/src/lib/attendance-view.ts`, `apps/web/src/lib/ticket-view.ts`

## Context

ADR-103 and ADR-104 built `RSVP-2`, `RSVP-3` and `RSVP-4` in `modules/rsvp` and
deferred **every surface** to this prompt by name: the attendee's queue and
code, the buyer's checkout and wallet, the organizer's queue, door, catalogue
and Money page, and §40's five read-only consoles.

Three of those surfaces had to answer a question neither ADR settled: **where
does an organizer's event console live**, given that `apps/business` is the
dashboard and `apps/web` is the consumer app.

And building the first caller of an API is what finds out whether it works.
Three things did not.

## Decision

### 1. An organizer's event console lives in `apps/web`, beside the event

`EventAccess.canEdit` is "`organizerUserId` is you, **or** you hold
`permission.event.edit` at the event's **group**" — and an event need not belong
to a group at all. A Date Event has none; so does a standalone Meetup, and so
does every `standard` event this task's own flow creates.

`apps/business` is scoped to `/b/:businessId` and `/g/:groupId`. A console
there could not reach most of the events these consoles are for. So
`/events/:id/queue`, `/events/:id/door` and `/events/:id/tickets` join
`/events/:id/responses` (P53) and `/events/:id/money` (P77b), which are in
`apps/web` for exactly this reason.

The API decides who may see each: the organizer's reads are a 404 for anybody
else, so a page that is not for this viewer is `notFound()` and no surface ever
works out what an editor is. The **door** admits editors _and hosts_, which is
one more reason not to model this as a permission the dashboard would have to
mirror.

### 2. A `@Public()` route may not carry `@CurrentUser()` (q652)

`@CurrentUser()` throws `UnauthorizedException` when there is no principal, and
a parameter decorator runs **before** the handler. A route carrying both
therefore answers **401 to exactly the visitors it promised to serve**: the
guard lets them through and the parameter turns them away.

P86b shipped one — `GET /events/:id/tickets/tiers`, the public ticket price
list, whose parameter was annotated `Principal | null`, a shape the decorator
never produces. Every logged-out visitor got "Authentication is required."

A public route that is _better_ with a principal takes `@Req() request:
RequestWithPrincipal` and reads `request.user?.id ?? null` —
`RsvpSettingsController.read`'s arrangement, which is why its sibling worked.
`test/public-routes.e2e.test.ts` now refuses the pairing across the shipped
router, by **factory identity** rather than by a name or a source string.

Nothing existing could have caught it: the unit tests call the service, so the
decorator never runs; `requires-sweep` asks which capability a route declares;
`admin-routes` asks what the Read-only Auditor may reach; `route-shadowing`
asks whether two routes fight; and the OpenAPI digest records what a decorator
_documented_, which was correct.

### 3. A query parameter is a string (q653)

`AttendanceHistoryQueryDto` had `@IsInt()` and no `@Type(() => Number)`, so
`GET /me/attendance` answered **200 to a bare call and 400 to any call that
paged it** — five field errors across two properties. P86a's live walkthrough
called it bare.

Every other query DTO in the module already had the transform.
`test/modules/rsvp/query-dtos.test.ts` now validates each of them the way an
HTTP request does — strings in, numbers expected out — and asserts the bounds
still bite, so a transform cannot be added by deleting the rule it exists to
let run.

### 4. A feature nobody can turn on is a feature nobody has (q654)

Building the flow found that **`RSVP-1`..`RSVP-4` were unreachable from any
browser**, for three independent reasons, none of which any gate models:

- **No surface could create an event that takes RSVPs.** `/events/new` offered
  `meetup` and `date`, built from `EVENT_DRAFT_FEATURE_KEYS` — the right list
  for a draft made from a product card, because a Theme belongs to a cost-share
  kind, and the wrong one for creating an event. `eventTypeTakesRsvps` excludes
  exactly those two. The list now comes from `EVENT_TYPE_RULES`, which is the
  catalogue the API gates on, so the two cannot disagree.
- **A kind with no cost share could not be published.** `SendPanel` publishes as
  the first half of _Send invitations_, which is right for a cost-share kind —
  being visible and asking people to answer are one act — and nothing else
  called `POST …/publish`. `OrganizerActions` now offers **Publish** on a draft
  of every other kind.
- **`PUT …/rsvp-settings` had no caller.** Capacity, the RSVP window, the
  plus-one limit and `waitlistEnabled` could only be written with `psql`, and
  `waitlist_enabled` ships `false` — so ADR-103's queue could not be switched on
  by the person it belongs to.

The settings form also **opens** RSVPs, because nothing else can: `GET
…/rsvp-settings` is a 404 until a `PUT` opens them, so a form drawn only where
the read answered could never be reached on a new event. Whether to draw the
section at all is `eventTypeTakesRsvps` — a 404 cannot tell "never opened" from
"this kind is attended by invitation", and the contract can.

### 5. Which control a screen draws is derived from the transition table

`eventWaitlistAttendeeActions` and `eventWaitlistOrganizerActions` are pure
functions over `EVENT_WAITLIST_TRANSITIONS` — the same table the service asks
under its row lock — so a control appears exactly where the service would take
it (P81b's rule). `orderIsRefundable` does the same over
`canTransitionTicketOrder`.

**A held place is judged by the instant, not by the status.** A waitlist offer
and a checkout hold both expire _by being read_ (ADR-103 §2, ADR-104 §2), so the
row honestly says `offered` or `pending` after the window has closed.
`eventWaitlistOfferIsLive` and `orderHoldIsLive` ask `claim_expires_at` and
`hold_expires_at` against the caller's own `now`, and the web passes the
**server's** instant down so a browser with a wrong clock cannot draw "Claim
your place" on a place that is gone.

### 6. The QR carries the bare token, and both clients draw it the same way (q655)

Not a URL. A URL would put a bearer credential in an address bar, a history
entry and a `Referer`; a bare 43-character string is inert to every scanner but
the organizer's, which is signed in. `qrPathData` is in `@jeiger/contracts`
because the web and the phone draw the same code from the same encoder (`uqr`,
zero-dependency and universal) — one arithmetic, because a second copy could
only ever disagree at a door.

Minting **replaces** the stored hash, so showing your own code is what kills a
forwarded screenshot — which makes it a **button and not a page load**, and the
token lives in the component's state and nowhere else. It is shown as text
beneath the code, because a door with a broken camera is still a door.

The organizer's scanner is a **field with a camera beside it**, never a camera
with a field hidden behind it: `BarcodeDetector` is Chromium-only, a camera
will not focus at a dark door, and every keyboard, screen-reader and end-to-end
path goes through the field (P62's rule about the RPS arena). `Permissions-Policy`
now grants `camera=(self)` on `apps/web`, because a denied policy makes
`getUserMedia` reject with nothing in any log (P83d).

### 7. The phone prices a ticket and hands the card to the web (q656)

Choosing, pricing, the promo code and the quote are native — `quoteTickets`
writes nothing and holds nothing. **Paying opens `/events/:id/buy` in the
system browser**, where Stripe Elements already runs and where the pay link was
deliberately sent for the same reason (q488).

`@stripe/stripe-react-native` is a native module with a config plugin, a
rebuild and a device run behind it, and P73's rule is that a native dependency
is not done until it has run on one. Adding it inside a prompt that already
spans four surfaces would be adding it untested. Whether the phone should take
the card itself is a question with store-policy consequences no document
states, and it is recorded rather than answered.

### 8. §40's five consoles are read-only, and two of them are one list

Events ▸ Paid is the one Events list with `isPaid: true` — the organizer's own
answer, not "has a ticket tier", so a draft that says it charges is exactly the
row an operator is looking for.

**QR Check-ins and No-shows are one route under a different `?status=`**, which
is P55's rule for §40 screens that differ only by a filter, and the preset table
is read by both the pages and their test. Neither can be made to show "everybody
who did not turn up": `rsvps.attendance` is `null` until somebody decides, and
`null` is the absence of a row rather than a third status (q643). An empty
No-shows page therefore means nobody was marked, never that everybody came —
and the page says so.

Each console links to the desk that owns the rule it explains: the flags, the
config rows, the entitlement cells, Money ▸ Refunds and Money ▸ Disputes.

### 9. Run `test:integration` at a gate that does not need it (q658)

`rsvp.integration.test.ts` builds its schema from a hand-listed subset of
migrations. ADR-104 §2 made `RsvpStore.headcount` three terms — the third reads
`event_ticket_orders` — and added the migration to **its own** integration file
and not to the one whose every capacity assertion now needs it.

Six tests failed, and the two concurrency ones failed as a **deadlock** and a
pair of errors rather than "relation does not exist", which reads like a broken
advisory lock. It is P57's rule word for word, and it was found only because
this prompt ran the gate anyway.

## Consequences

- **`apps/business` gains nothing.** An organizer running an event works in
  `apps/web`; the dashboard remains business- and group-scoped. Whether the
  group console should _link_ to an event's door is recorded as q657.
- **`apps/web` and `apps/mobile` both depend on `uqr`** (0.1.3, MIT,
  zero-dependency ESM). `packages/ui-native` gains a `qrCode` token pair for the
  two colours a scanner requires, beside `scrim`'s precedent.
- **`camera=(self)` is granted on `apps/web`**, asserted in both directions by
  `csp.spec.ts`.
- **`eventMoneyPagePath` moved into `@jeiger/contracts`** beside `eventPagePath`:
  the seeded payout notice puts that path in a sentence, and the route
  `apps/web` serves is the other speller (q541).
- **`/events/new` now offers every kind `can()` allows**, so a deployment that
  grants `event.create.community` shows it. A draft still narrows to its own
  kind.
- **Three API fixes ship with the surfaces**: the public tiers route, the
  attendance history DTO, and two new sweeps that refuse both classes again.

## References

`packages/contracts/src/{event-attendance,event-waitlist,event}.ts` ·
`apps/web/src/lib/{attendance-view,ticket-view,refusal-copy}.ts`,
`apps/web/src/lib/server/tickets.ts`,
`apps/web/src/actions/{attendance,ticket}.actions.ts`,
`apps/web/src/components/events/*` ·
`apps/mobile/src/lib/api/attendance.ts`, `apps/mobile/app/{tickets,events}` ·
`apps/admin/src/components/community/attendance-screen.tsx`,
`apps/admin/src/app/(admin)/{events/paid,rsvps-attendance}` ·
`apps/api/src/modules/rsvp/{tickets.controller.ts,dto/waitlist.dto.ts}`,
`apps/api/src/modules/identity/current-user.decorator.ts` ·
`apps/api/test/{public-routes.e2e.test.ts,modules/rsvp/query-dtos.test.ts}` ·
`apps/web/e2e/rsvp-attendance.spec.ts`
