- [x] TASK-086b · 2026-09-23 · RSVP-4 · **Paid tickets and the organizer Money page's ticket half** —
      feature map §14 row 5 and §28 row 4, which ADR-103 deferred to this prompt by name.

  **A ticket buys a place, and a place is an RSVP.** There is no `event_tickets` table and no
  per-attendee ticket row: a settled order writes the buyer's `rsvps` row with
  `guests = quantity - 1`, so capacity, the attendee list, P86a's rotating QR, the door list, the
  insights and `events_attended` all keep working with nothing added to them — and `RSVP_STATUSES`
  did not grow for the second time in two prompts. The party is the tickets bought, recomputed from
  every settled order on every transition rather than incremented (the P64 rule), and
  `rsvp.max_guests_per_rsvp` does not bound it: that key bounds the plus-ones an organizer _allows_,
  not a party somebody paid for (q647). What it costs is a named ticket — two people on one order
  share one QR — and nothing in `RSVP-4` or §14 asks for one (q648).

  **Two books over one room became three.** An unpaid order **holds the places it is for** until
  `hold_expires_at`, and the hold **expires by being read** — ADR-103 §2's mechanism exactly — so
  `RsvpStore.headcount` is now three terms (Yes answers, live waitlist offers, live checkout holds)
  under the one advisory lock those three books already share, and `ticket-sweep` is bookkeeping
  rather than the guarantee. The capacity check is at **checkout**, where the hold is taken; when a
  payment settles the places are given whatever the headcount now says, so an order whose hold
  lapsed while Stripe was deciding takes the event one over rather than leaving somebody who paid
  without a seat (q650).

  **Early-bird is a second price with a deadline, and a promo code is `applyCoupon`'s arithmetic.**
  Both halves of the early bird sit on the tier row (`ticketPriceAt`), so a client renders "£20 until
  Friday, then £25" in one request; modelling it as a tier that closes would make "how many Standard
  tickets are left" a sum over rows nobody can see is one product. A discount reuses `applyCoupon`
  rather than restating it — "10% off" means the same thing on a subscription and on a ticket — and
  `evaluateTicketPromo` adds what a coupon has no notion of: the discount lands on the **eligible
  lines only**. A bad code rides the quote as a `promoRejection` rather than refusing the order,
  because a checkout that 409s over a typo loses a sale; a code that runs out **between** the quote
  and the order under the lock _is_ a refusal, because nobody may be charged more than the page
  showed them.

  **A module outside `commerce` takes money through ports and hears the outcome on the bus.** PDD §4
  files tickets in `rsvp`, so `commerce` must not import them: out go `LEDGER`, `STRIPE_GATEWAY`,
  `FEE_ENGINE` and a new fifth commerce export **`PAYOUT_ACCOUNTS`** (two facts about a payee, no
  writes — a module that could _open_ a Connect account would be a second place
  `billing.connect_countries` is decided), plus trust's `RESTRICTIONS` for the payments freeze; back
  comes `ticket.payment.updated`, `AdPaymentAnnouncer`'s arrangement, whose listener **re-reads the
  ledger row** rather than trusting the payload and **rethrows** because money has arrived and
  somebody is owed a ticket. The envelope is not the guarantee: `ticket-order-settle` (a delayed job
  carrying the hold's instant), `ticket-sweep` and the buyer's own read of their order all call the
  same idempotent `settle`, which asks the one method `LEDGER` gained (`findById`). The
  PaymentIntent carries **no Stripe customer**, because attaching one means reading
  `billing_profiles` and the two reasons to attach one are things ticketing does not do (q649).

  **The organizer is paid once per event, and there is no ticket commission.**
  `event_ticket_payouts` is keyed on the event, `ticket.payout_delay_hours` (**0**,
  `settlementPayoutDueAt`'s posture) after it ends; §39 prices only the buyer-side `ticket_fee`, so
  the payout is the face value after discounts and refunds and `ticketOrderProceeds` says so as a
  function rather than leaving it implicit in a SQL sum (q646). Nothing goes on sale until the
  organizer holds a payouts-enabled account (P76's rule), re-asked at checkout. A dispute holds the
  order and blocks the event's payout; a refund returns the service fee while
  `ticket.service_fee_refundable` says so — which it does, `gift.breakage_policy`'s
  consumer-protective posture.

  **The organizer's routes are gated and the buyer's are not.** §29 sells "ticketing", so every
  route that changes what is on sale carries `@Requires('event.ticketing')` and the new
  `event_ticketing` flag gates that key — the first `rsvp` flag with a non-empty `gates` list. Buying
  is not a capability §29 sells any tier of, so a feature key on the checkout would refuse **every**
  buyer at `can()`'s `plan` step (q543): those routes are waived `universal` and the service asks the
  flag in the buyer's own context, which is what makes switching ticketing off in one country stop
  sales there. `fee.exempt` is asked of the **buyer**, who pays the fee (q651). Seven `ticket.*`
  config rows, of which **`ticket.price_limits` ships unset** — §14 names "Pricing min/max" and no
  number, and a bound here decides against the organizer setting a price (q645). §40's ▸ Tickets is
  read-only on `permission.community.read`, like its three siblings.

  **Three things only a real database found.** A **backtick inside a template literal ends the
  string**, which two SQL comments in the migration did (P82a's finding, caught by the build and now
  by `rsvp-migration.test.ts`). An **`UPDATE … RETURNING` through `manager.query` comes back as
  `[rows, affected]`**, so `detach` reported two erased orders whatever happened — P50's rule,
  written into this module's own ADR and then broken in it; it is a CTE now, and the integration
  test is what saw it. And a **`@Public()` route on a class-level `@ApiBearerAuth()` controller**
  publishes a bearer requirement the contract sweep refuses, so the public price list moved the
  annotation to each authenticated method (`RsvpSettingsController`'s arrangement).

  · **Verification:** `pnpm format:check`, `pnpm turbo run lint typecheck` and `pnpm turbo run test`
  green from a clean start and again at the end; `@jeiger/contracts` 104 files / 2 267 tests;
  `@jeiger/api` **435 files / 8 151 tests** (1 skipped); `@jeiger/admin` 23 / 326;
  `test/modules/rsvp/tickets.test.ts` 27 tests; `packages/contracts/test/tickets.test.ts` 23 tests
  including three `fast-check` properties; `test/integration/tickets.integration.test.ts` **13 tests
  against a real PostgreSQL** — the last-ticket race under `Promise.allSettled` (exactly one order,
  and the tier never oversold), the three-term headcount with a live and a lapsed hold, six
  migration invariants each constructed as the state the constraint refuses, the append-only
  transition trigger and the one UPDATE `AUTH-6` needs, and the migration down and back up. The
  OpenAPI digest, the catalogue snapshot, the admin-route sweep, the `@Requires` sweep and the
  notification-copy sweep were all updated and are green. · Files:
  `packages/contracts/src/{tickets.ts (new),rsvp.ts,commerce.ts,config-keys.ts,flag-keys.ts,notification-templates.ts,domain-events.ts,index.ts}`;
  `packages/contracts/test/{tickets.test.ts (new),config-keys.test.ts,flag-keys.test.ts,notification-templates.test.ts}`;
  `apps/api/src/migrations/1789007200000-CreateEventTickets.ts (new)`;
  `apps/api/src/modules/rsvp/tickets/{ticket.entity.ts,ticket.store.ts,ticket-catalogue.service.ts,ticket-checkout.service.ts,ticket-order.service.ts,ticket-payout.service.ts,ticket-views.service.ts,ticket-views.mapper.ts,ticket-timers.service.ts,ticket-payment.listener.ts,ticket-data-rights.contributor.ts} (all new)`;
  `apps/api/src/modules/rsvp/{tickets.controller.ts (new),admin-tickets.controller.ts (new),dto/ticket.dto.ts (new),rsvp.store.ts,rsvp.events.ts,rsvp.module.ts,rsvp.processor.ts,rsvp.types.ts,rsvp-errors.ts,notifications/rsvp-notifier.service.ts,README.md}`;
  `apps/api/src/modules/commerce/{connect/payout-accounts.port.ts (new),connect/payout-accounts.provider.ts (new),tickets/ticket-payment.announcer.ts (new),ledger/ledger.port.ts,webhooks/handlers/payment-intent.handler.ts,webhooks/handlers/dispute.handler.ts,commerce.module.ts,README.md}`;
  `apps/api/src/modules/event/rsvps/{event-rsvps.port.ts,event-rsvps.provider.ts}`;
  `apps/api/src/modules/notification/seed/{rsvp-ticket-copy.ts (new),notification-template-defaults.ts}`;
  `apps/api/src/infra/database/entity-registry.ts`;
  `apps/api/test/{modules/rsvp/tickets.test.ts (new),integration/tickets.integration.test.ts (new),modules/rsvp/rsvp-migration.test.ts,modules/rsvp/rsvp-jobs-and-admin.test.ts,modules/rsvp/support/rsvp-fakes.ts,modules/event/event-type-gate.test.ts,modules/notification/seed-and-dto.test.ts,modules/commerce/*.test.ts,integration/{ads,gifts,settlements,wallet}.integration.test.ts,requires-sweep.e2e.test.ts,admin-routes.e2e.test.ts,contract/openapi-surface.json,quality/check-catalogues.snapshot.json}`;
  `apps/admin/src/lib/nav.ts`; `apps/admin/test/unit/{nav.test.ts,community.test.ts}`;
  `docs/adr/ADR-104-paid-tickets.md (new)`;
  `docs/{JEIGER_PRD.md,JEIGER_PDD.md,jeiger-feature-map.md}`; `CLAUDE.md`; both task files.
