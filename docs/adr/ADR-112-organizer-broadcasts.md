# ADR-112 — Organizer broadcasts: the owners answer who is in the audience, and PostgreSQL counts the throttle

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P88a · TASK-088a
- **Refs:** PRD `NOT-1`, `SOC-4` · PDD §4 (`notification`), §12, §21 · feature
  map §32 ("Organizer broadcasts"), §10, §14, §29 · ADR-015 (flags) ·
  ADR-090 (P82's follower fan-out) · PRD §12 questions 247, 541, 543, 690–694

## Context

Feature map §32 gives organizer broadcasts one row:

> all members, attendees, RSVP yes/maybe/waitlist, custom segments, network
> broadcast, Mailchimp-style export | Permissions, segment builder, email
> provider, throttling

`events.organizer_broadcast` had been a catalogued placeholder since P09, with
the note "the audience is resolved by the broadcast, not by this template
(P88)". Nothing sent it. TASK-088 also carried the Talk forum, Community
Managers and official events, and every surface. `Pending_Tasks.md`'s overflow
rule split it (088a–d). The acceptance line, "audience-resolution tests;
throttle test", belongs to this part.

## Decision

### 1. The notification module sends; the owners of the people say who they are

`NOT-*` is `notification`'s (PDD §4), so broadcasts live in
`modules/notification/broadcasts`. A group's members, though, are
`group_members`, and an event's attendees are `rsvps` and
`event_waitlist_entries`. The module rule forbids reading any of them from
here.

The fix is a registry, the `DataRightsRegistry` shape.
`BroadcastAudienceRegistry` is a dependency-free provider of the `@Global()`
`NotificationModule`. `GroupModule` and `RsvpModule` each register a **source**
for their subject type. A source answers these calls:

- `describe`: does the subject exist, and what is it called;
- `mayBroadcast`: the owner's own authorization rule;
- `count`, `page`: keyset pages on the account id;
- `among`: is somebody in the population;
- `exportColumns` / `exportCells`.

The registry refuses a subject type nobody registered, and a source that
throws propagates. A broadcast goes to the people a source _said_ were in the
audience, and guessing either nobody or everybody would be worse than an error.

| subject | audience          | who                                                                                           |
| ------- | ----------------- | --------------------------------------------------------------------------------------------- |
| `group` | `members`         | active `group_members` (not pending, left, removed or banned)                                 |
| `event` | `attendees`       | Going **or** Maybe — the attendee list P48 defines and Instant Match and the door already use |
| `event` | `going` / `maybe` | one RSVP status each (§32's "yes"/"maybe")                                                    |
| `event` | `waitlist`        | the live queue, `waiting` or `offered`                                                        |
| either  | `custom`          | people the organizer picked, each of whom must be in the subject's population                 |

`network` is **not catalogued** because there are no networks until `NET-1`
(TASK-100), which registers the subject (q690). §32's "segment builder" is
`NET-1`'s "member segmentation & campaigns" (feature map §27). A custom segment
here is a list of people, not a saved rule.

### 2. Who may broadcast is the owner's rule

- **Group.** A new permission, `permission.group.broadcast`. It is held by the
  Primary, Co- and Assistant Organizer and by a Network Admin, but not by an
  Event Organizer or an Event Host. §32's Super Admin column says
  "Permissions", and no existing key means "message every member" (q693).
- **Event.** `EVENT_RSVPS.roleOf` must be `editor` or `host`. §10 already
  defines an Event Host as running "on-the-day messages".

Only an approved group, and an event that is not a draft, can be addressed. A
cancelled event deliberately can be, because "here is what happens to your
refund" is exactly what its organizer needs to say.

### 3. No feature key; a flag asked in the service

§29's matrix sells no tier of broadcasting. A feature key would refuse every
organizer at `plan` (q543, ninth sighting). `organizer_broadcasts` is a flag
with an empty `gates` list, seeded off. `BroadcastService` asks it at the acts
that **begin** something (preview, send, export) and never at a campaign
history or a recipient's read. The one mutating route is waived `universal` in
the `@Requires` sweep.

### 4. The throttle is PostgreSQL's, and it counts rows

There are two sliding windows, both config rows with working defaults (q691):

- `broadcast.subject_limit`, default {3, 24 h}: how often one group's or one
  event's people hear from it, whoever sends.
- `broadcast.sender_limit`, default {10, 24 h}: how widely one account fans
  out.

A send takes `pg_advisory_xact_lock` on the sender and then on the subject.
The order is fixed, so two sends that share either lock cannot deadlock. The
service counts `organizer_broadcasts` rows in each window, asks the pure
`broadcastThrottleDecision`, and writes the row in the same transaction. A
refusal is 429 `{ reason: 'throttled', scope, resetsAt, max, windowHours }`.
`resetsAt` is the first instant one more send would fit, which the contracts
property test proves exactly rather than approximately.

A Redis counter would have been the usual shape. It was rejected because every
Redis limiter here fails either open or closed on an outage, and this one needs
to do neither. The rows already exist and are already indexed for the campaign
list. The integration suite sends ten concurrently with a limit of three and
asserts that exactly three rows exist.

The engine's own per-recipient `frequency_cap` on the template row is still
the administrator's lever over how often one _person_ hears any broadcast.
That is §32's "throttling" at the other end of the pipe.

### 5. The fan-out, and campaign tracking

- The row is written with the audience frozen: the kind, a custom segment's
  people, the count at send, and the subject's and sender's names (P67's rule).
  The first `broadcast-fanout` job is enqueued **after** commit.
- Each job:
  - reads one page (`broadcast.page_size`) of the audience **as it is now**,
    so somebody who left is not messaged;
  - leaves out the sender;
  - records the people it covers in `organizer_broadcast_recipients`, whose
    primary key makes a redelivery harmless;
  - triggers one notification for the page, keyed on the page number (P82a);
  - self-enqueues the next page.
- A page that runs out of retries marks the broadcast `failed`.

The figures are recomputed, never incremented:

- `targeted`;
- `notified` (recipient rows);
- `inboxDelivered` / `inboxRead` (the recipients' `inbox_items`, notification's
  own table, found by the broadcast's **deep link** rather than by notification
  id — `trigger` mints a fresh id per call, so a retried page would otherwise
  lose its count);
- `opened` (the first `GET /me/broadcasts/:id`).

Per-recipient email and push outcomes are the engine's own log and are not
broken out per campaign.

**Email waits on q247.** A `{ userId }` recipient gets push and in-app; the
email row is written and logs `no_address` until the engine can resolve an
account's own address. `business.post_published` made the same call.

### 6. The export carries no address

§32's "Mailchimp-style export" is a CSV of the audience: account id, display
name (`PROFILE_NAMES`), and the owner's columns:

- group: `joined_at` and `custom_title`;
- event: status, guests, `responded_at` and attendance.

It carries **no email address and no phone number** (q692). An address is
`identity`'s and is disclosed to nobody, and joining a group is not agreeing to
join its organizer's mailing list. Every cell is quoted and made inert for a
spreadsheet (`csvCell`, OWASP's CSV-injection rule), because every display
name in the file was typed by someone other than its reader.

An export is capped at 50,000 rows as a constant: it bounds what one request
builds in memory, which is an operational limit, not a product rule.

## Consequences

- A new audience is one `register()` in the module that owns the people. The
  next one is the network, at TASK-100.
- Delivery of a broadcast depends on the page-reading job, so the `broadcast`
  queue is claimed by `api-worker` only, beside `BroadcastJobsModule`.
- `permission.group.broadcast` enters the RBAC catalogue and reaches the
  database at the next `db:seed`.
- No surface exists yet; TASK-088d builds the organizer's composer, the
  campaign list and the recipient's page at `/broadcasts/:id`.

## Amendment — the surfaces (P88d · TASK-088d)

**Where each composer lives.** An event's composer is `apps/web`'s
`/events/:id/broadcasts`, beside the queue and the door, because an event need
not belong to a group (PRD §12 q657) and its broadcasters are its editors and
hosts. A group's is `apps/business`'s `/g/:groupId/broadcasts`, a nav node
drawn on `permission.group.broadcast` (derived from the catalogue in
`group-nav.test.ts`, never a role list). The recipient's page is `apps/web`'s
`/broadcasts/:id` — `broadcastPath`, which the seeded deep link also writes,
held to the route file by a unit test (the q541 rule).

**One read added: `GET /broadcasts/rules`.** The configured title and body
lengths (120 and 5,000 by default) sit far below the wire ceilings (300 and
20,000), so a composer built from contracts would let somebody type a title the
send refuses (P83d's trap). The read answers `open` (the flag for this caller),
both lengths and both throttle windows, resolved for the request's region. It is
not behind the flag — it is what says the flag is off — and names no subject,
because none of these rules depends on one.

**What each screen says, and does not draw.**

- The audience picker shows the API's preview count for each rule audience. An
  audience of **0** disables Send with a sentence instead of offering a 422.
- A custom segment is picked from people the owner already lists: for an event,
  the door list (Going and Maybe) and the live queue, an RSVP winning over a
  queue entry; for a group, the member directory's active members, read up to
  `BROADCAST_CUSTOM_MAX`. The API re-checks each at the send.
- A 429 is worded as a wait in hours and minutes (`broadcastWait`, rounded up),
  never a clock time, naming which limit it was. A 422's `details.fieldErrors`
  are bound to their controls (`broadcastFieldErrorsOf`).
- The idempotency key is minted when the organizer presses Send and replaced
  when the audience or the copy changes (P56).
- With the flag off the composer and the downloads are replaced by a sentence
  and the campaign list stays. The recipient's page is never gated.
- The CSV is a relay route in each app (the browser never holds the token),
  which names the file from checked parts and turns a refusal into a sentence.
