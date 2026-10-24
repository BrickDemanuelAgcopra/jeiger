- [x] TASK-086c · 2026-09-24 · RSVP-1, RSVP-2, RSVP-3, RSVP-4 · **The queue, the door, the wallet and
      the consoles** — every surface ADR-103 and ADR-104 deferred, plus three API defects that
      building the first caller of an API is the only thing that finds.

  **`RSVP-1`..`RSVP-4` were unreachable from any browser, and it took three separate fixes to make
  one flow run.** Not one of them would have failed a gate: every half typechecked, every API had
  passing tests, and the OpenAPI digest was correct.

  - **No surface could create an event that takes RSVPs.** `/events/new` offered `meetup` and
    `date`, built from `EVENT_DRAFT_FEATURE_KEYS` — the right list for a draft made from a product
    card, because a Theme belongs to a cost-share kind, and the wrong one for _creating_ an event.
    `eventTypeTakesRsvps` excludes exactly those two. The list now comes from `EVENT_TYPE_RULES`,
    which is what the API gates on.
  - **A kind with no cost share could not be published.** `SendPanel` publishes as the first half of
    _Send invitations_, which is right for a cost-share kind, and nothing else called
    `POST …/publish`. `OrganizerActions` gained **Publish** for every other kind.
  - **`PUT …/rsvp-settings` had no caller at all**, so capacity and `waitlistEnabled` — which ships
    `false` — could only be written with `psql`. The new form on `/events/:id/edit` also **opens**
    RSVPs, because `GET …/rsvp-settings` is a 404 until a `PUT` does; what decides whether to draw
    the section is `eventTypeTakesRsvps`, since a 404 cannot tell "never opened" from "this kind is
    attended by invitation" and the contract can.

  **Two API defects the live run found, each with a sweep that refuses it again.** A **`@Public()`
  route may not carry `@CurrentUser()`** — the parameter decorator runs before the handler and
  throws, so the guard admits a visitor the parameter then refuses. P86b's public ticket price list
  answered **401 to every logged-out visitor** with the annotation `Principal | null`, a shape the
  decorator never produces; `public-routes.e2e.test.ts` now refuses the pairing by **factory
  identity**, and carries its own mutation check so an empty sweep cannot pass (q652). And **a query
  parameter is a string**: `AttendanceHistoryQueryDto` had no `@Type(() => Number)`, so
  `GET /me/attendance` answered 200 bare — which is how P86a walked it — and **400 to any caller
  that paged it**, five field errors at once. A 400 is not a status the web's read layer folds into
  "this section is not for you", so it error-boundaried the whole page; `query-dtos.test.ts`
  validates the module's five query DTOs the way HTTP delivers them (q653).

  **The organizer's event consoles live in `apps/web`.** `EventAccess.canEdit` is the organizer _or_
  `permission.event.edit` at the event's **group**, and an event need not have a group — every Date
  Event, every standalone Meetup and every `standard` event. `apps/business` is scoped to
  `/b/:businessId` and `/g/:groupId` and could not reach most of them, so `/events/:id/queue`,
  `/door` and `/tickets` join `/responses` (P53) and `/money` (P77b). Each read is a 404 for anybody
  else, so a page not for this viewer is `notFound()` and no surface works out what an editor is —
  and the **door** admits editors _and hosts_, which a dashboard permission would have had to
  mirror (q657).

  **A control is drawn from the transition table, and a held place is judged by the instant.**
  `eventWaitlistAttendeeActions`, `eventWaitlistOrganizerActions` and `orderIsRefundable` are pure
  functions over the same tables the services ask under their row locks, so a control appears
  exactly where the service would take it. A waitlist offer and a checkout hold both **expire by
  being read**, so the row honestly says `offered`/`pending` after the window closed — the panels
  ask `claim_expires_at`/`hold_expires_at` against the **server's** `now`, rendered and passed down,
  because a browser with a wrong clock would otherwise draw "Claim your place" on a place that is
  gone. The component test for that state is mutation-checked: deciding on the status alone fails
  exactly it, and the contracts property with it.

  **The QR carries the bare token.** Not a URL — that would put a bearer credential in an address
  bar, a history entry and a `Referer`; a bare 43-character string is inert to every scanner but the
  organizer's, which is signed in. `qrPathData` is in `@jeiger/contracts` so the web and the phone
  draw one code from one arithmetic (`uqr` 0.1.3, MIT, zero-dependency, universal), and
  `packages/ui-native` gained a `qrCode` token pair beside `scrim` because those two colours are a
  **scanner requirement** rather than a design choice. Minting **replaces** the stored hash, so it
  is a button and never a page load. The scanner is a **typed field with a camera beside it** —
  `BarcodeDetector` is Chromium-only, a camera will not focus at a dark door, and every keyboard,
  screen-reader and end-to-end path goes through the field (P62's rule). `Permissions-Policy` on
  `apps/web` now grants `camera=(self)`, asserted in both directions, because a denied policy makes
  `getUserMedia` reject with nothing in any log (P83d) — q655.

  **The phone prices a ticket and hands the card to the web** (q656). Choosing, the promo code and
  the quote are native and use the same routes and the same arithmetic; paying opens
  `/events/:id/buy` in the system browser, where Stripe Elements already runs and where the pay link
  was deliberately sent (q488). `@stripe/stripe-react-native` is a native module with a config
  plugin, a rebuild and a device run behind it, and P73's rule is that a native dependency is not
  done until it has run on one.

  **§40's five children are read-only, and two of them are one list.** Events ▸ Paid is the one
  Events list with `isPaid: true` — the organizer's own answer, not "has a ticket tier".
  QR Check-ins and No-shows are **one route under a different `?status=`** with the preset table
  read by both the pages and their test (P55's rule), and neither can be made to show "everybody who
  did not turn up": `rsvps.attendance` is `null` until somebody decides, `null` is the absence of a
  row rather than a third status, and an empty No-shows page says so rather than implying everybody
  came (q643). Each console links to the desk that owns the rule it explains.

  · **Verification.** `pnpm format:check`, `pnpm turbo run lint typecheck` **23/23** and
  `pnpm turbo run test --concurrency=1` **13/13** green from a clean start and again at the end:
  `@jeiger/contracts` 104 files / **2 277**; `@jeiger/api` **437 files / 8 174** (1 skipped, +2
  files); `@jeiger/web` **49 / 502** (+2 files); `@jeiger/admin` 23 / **331**; business 10 / 271;
  ui 16 / 296; game 6 / 49; config 3 / 68. `pnpm --filter api db:migrate` applied
  `CreateEventTickets1789007200000`; `db:seed` ran clean. **`expo export --platform android`
  bundles** with the three new screens and `uqr`.

  **The acceptance criteria executed in Chromium against the real API, PostgreSQL, Redis and
  Cassandra** — `apps/web/e2e/rsvp-attendance.spec.ts`, **13/13**: an organizer creates an
  RSVP-taking event and **publishes** it, opens RSVPs with capacity 1 and a waitlist, a guest is
  refused `waitlist_not_full` _while there is room_ (which is what "auto, capacity trigger" means),
  the organizer fills it, the guest joins the queue (`waiting` in the row), the organizer cancels,
  the freed place is **offered and held** (`offered` with a `claim_expires_at`), the guest **claims**
  it (`claimed`, and their RSVP `going`); then the code — minted by pressing for it — is refused
  `checkin_not_open` before the door opens and **checks the guest in** inside the window
  (`attendance = 'checked_in'`, the count moves), showing it again retires the old one
  (`checkin_unknown_token`), the queue console draws the line it decided, and Clear puts the
  attendance back to `null` because **nothing becomes a no-show by itself**. `csp.spec.ts` passes
  with the camera grant. **Three mutation checks**: breaking `eventWaitlistOfferIsLive` fails the
  contracts property and the component test and nothing else; reverting the public-route fix names
  `GET events/:eventId/tickets/tiers` in the sweep; removing `@Type(() => Number)` fails exactly the
  DTO test for it.

  **Two of this task's own bugs the self-review found.** The camera scanner assigned its
  `MediaStream` inside an `async` start, so a cleanup that ran while the permission prompt was
  still open saw `undefined` and **left the camera on** — the stream is now stopped on the async
  path as well; and the effect closed over the translator, so a changing `t` identity would have
  torn the camera down and re-prompted mid-shift — the failure is a boolean and the wording is
  chosen at render (P62's rule about reading a caller's callback through a ref, applied to copy).
  And the **wallet was reachable from nowhere** on either client, which is the same class of bug
  as the three above: `/tickets` and `jeiger://tickets` are now linked from My events, the
  account's event hub, because the checkout landing on a page and the order linking back leaves
  somebody who bought last week with no way in.

  **A fourth pre-existing defect, found by running the integration gate this task did not need**
  (P57's rule, third sighting). `rsvp.integration.test.ts` builds its schema from a hand-listed
  subset of migrations, and P86b made `RsvpStore.headcount` read `event_ticket_orders` without
  adding that migration — or its `fee_schedule`/`transactions` prerequisites — to this file,
  because it ran its own. Six tests failed, and the two concurrency ones failed as a **deadlock**
  and a pair of errors rather than "relation does not exist", which reads like a broken advisory
  lock (q658). Fixed and mutation-checked: removing the migration again fails exactly those six.
  `pnpm --filter api test:integration` → **62 files, 1 066 passed, 6 skipped**, exit 0 — the gate
  P57's rule says to run at a phase boundary whether or not the prompt needed it.

  **One pre-existing red spec, proved rather than assumed.** `events.spec.ts`'s "product card → Date
  Event → RPS Challenge" times out on the masonry card's menu item ("element is not stable"), and the
  **identical failure reproduces on the committed build** (`git stash push -u`, re-run, restore) —
  which is the CLAUDE.md rule, and which also cost a lesson: **`git stash pop` restored the untracked
  half and stopped at a conflict on `next-env.d.ts`** (the e2e build rewrites it), leaving 34 tracked
  modifications in the stash and a working tree that looked half-finished. `git stash show -p
--binary` + `git apply` recovered them; `git checkout --` the `next-env.d.ts` files first.

  **Not built, deliberately** — no native card entry on the phone (q656); no link from the group
  console to an event's door (q657); no registration-question editor on the RSVP settings form (the
  questions ride through untouched, because a form that saved without them would delete an
  organizer's form silently); no verb on any of §40's five consoles. · Files:
  `packages/contracts/src/{event-attendance.ts,event-waitlist.ts,event.ts}`;
  `packages/contracts/test/{event-attendance.test.ts,event-waitlist.test.ts}`;
  `packages/ui-native/src/{theme.ts,index.ts}`;
  `apps/api/src/modules/rsvp/{tickets.controller.ts,dto/waitlist.dto.ts,rsvp.types.ts}`;
  `apps/api/src/modules/identity/current-user.decorator.ts`;
  `apps/api/test/{public-routes.e2e.test.ts (new),modules/rsvp/query-dtos.test.ts (new),support/route-sweep.ts}`;
  `apps/web/src/lib/{attendance-view.ts (new),ticket-view.ts (new),refusal-copy.ts (new),server/tickets.ts (new),server/events.ts,security/headers.ts}`;
  `apps/web/src/actions/{attendance.actions.ts (new),ticket.actions.ts (new),event.actions.ts}`;
  `apps/web/src/components/events/{waitlist-panel,attendee-code,door-console,queue-console,ticket-checkout,ticket-catalogue,ticket-money,rsvp-settings-form}.tsx (all new)`,
  `apps/web/src/components/events/{organizer-actions,new-event-form}.tsx`;
  `apps/web/src/app/(consumer)/{tickets/page.tsx,tickets/[orderId]/page.tsx,events/[eventId]/{ticket,buy,queue,door,tickets}/page.tsx} (all new)`,
  `apps/web/src/app/(consumer)/events/{new,[eventId],[eventId]/edit,[eventId]/money}/page.tsx`;
  `apps/web/messages/{en,es}.json`;
  `apps/web/test/unit/{attendance-view.test.ts (new),waitlist-panel.test.tsx (new)}`;
  `apps/web/e2e/{rsvp-attendance.spec.ts (new),csp.spec.ts,support/fixtures.ts}`;
  `apps/mobile/src/lib/api/attendance.ts (new)`,
  `apps/mobile/src/components/events/{AttendeeQr,WaitlistPanel}.tsx (new)`,
  `apps/mobile/app/{tickets/index.tsx,tickets/[orderId].tsx,events/[eventId]/{ticket,buy}.tsx} (all new)`,
  `apps/mobile/app/events/[eventId]/index.tsx`;
  `apps/admin/src/components/community/attendance-screen.tsx (new)`,
  `apps/admin/src/app/(admin)/{events/paid,rsvps-attendance/{waitlists,tickets,qr-check-ins,no-shows}}/page.tsx (all new)`,
  `apps/admin/src/lib/{nav.ts,server/community.ts}`, `apps/admin/test/unit/{nav.test.ts,community.test.ts}`;
  `apps/{web,mobile}/package.json` (`uqr` 0.1.3); `docs/adr/ADR-105-rsvp-surfaces.md (new)`;
  `docs/{JEIGER_PRD.md,JEIGER_PDD.md,jeiger-feature-map.md}`; `CLAUDE.md`; both task files.
