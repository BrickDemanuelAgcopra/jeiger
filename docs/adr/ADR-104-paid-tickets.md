# ADR-104 — A ticket buys an RSVP; an unpaid order holds the places it is for; and a module outside `commerce` takes money through ports and hears the outcome on the bus

- **Status:** Accepted
- **Date:** 2026-09-23
- **Task:** P86b · TASK-086b
- **Refs:** PRD `RSVP-4` (and `RSVP-1`, `RSVP-2`, `RSVP-3`, `PAY-3`, `MON-1`, `MON-2`, `AUTH-6`,
  `NOT-2`) · PDD §4 (`rsvp`), §5.1, §13, §14 · feature map §14 row 5, §28 row 4, §29
  (`event.ticketing`, `fee.exempt`), §32 (Events), §37, §39 ("ticket & dues fees"), §40 (RSVPs &
  Attendance ▸ Tickets) · ADR-052 (the advisory lock) · ADR-054 (bearer credentials) · ADR-056 (RSVP
  basics) · ADR-076, ADR-084 (gifts), ADR-085 (settlements), ADR-087 (`AdPaymentAnnouncer`) ·
  ADR-103 (the waitlist and check-in) · PRD §12 questions 644–651 ·
  `apps/api/src/modules/rsvp/README.md`, `apps/api/src/modules/commerce/README.md`

## Context

ADR-103 built `RSVP-2` and `RSVP-3` and deferred row 5 of feature map §14 to this prompt by name:
"Paid RSVP & tickets: price, currency, tiers, early-bird, promo codes (%/fixed, usage/per-user
limit, expiry), service fee, premium fee exemption, Stripe checkout, refunds, payouts, disputes",
with a Super Admin column of "Pricing min/max, fee engine, gateway, refund workflow, payout &
dispute mgmt". §28 row 4 adds the organizer Money page, whose ticket half is this prompt's and whose
dues and donations are P103's.

The vocabulary was already catalogued and wired to nothing: the `ticket_fee` fee stream, the
`ticket` transaction type, the `event.ticketing` feature key (already gating `events.is_paid` at
creation since P43) and `fee.exempt` with zero call sites. Nothing sold a ticket.

PDD §4 files **tickets in `rsvp`**, not in `commerce` — beside the `rsvps` row a ticket buys.

## Decision

### 1. A ticket buys a place, and a place is an RSVP (q648)

There is no `event_tickets` table and no per-attendee ticket row. A settled order writes the
buyer's `rsvps` row with `guests = quantity - 1`, so capacity, the attendee list, ADR-103's
rotating QR, the door list, the insights and `events_attended` all keep working with nothing added
to them — and `RSVP_STATUSES` does not grow for the second time in two prompts.

The party is therefore the tickets bought, and `rsvp.max_guests_per_rsvp` does not apply to it
(q647): that key bounds the plus-ones an organizer allows, not a party somebody paid for. The
guests figure is **recomputed from every settled order on every transition**, never incremented, so
a second order, a refund and a redelivered event all converge (the P64 rule).

What this costs is a named ticket: two people who bought one order share one RSVP and one QR.
Nothing in `RSVP-4` or §14 asks for a per-attendee ticket, and adding one later means a child table
and a second QR owner rather than a change to anything here (q648).

### 2. Two books over one room, now three (ADR-103 §2's mechanism)

An **unpaid order holds the places it is for** until `hold_expires_at`, exactly as a waitlist offer
holds the one it offers, and the hold **expires by being read** — compared against the caller's own
`now` inside `RsvpStore.headcount` and `TicketStore.tierSold`. So `RsvpStore.headcount` is now three
terms (Yes answers, live waitlist offers, live checkout holds), all under the one advisory lock
those three books already share, and `ticket-sweep` is bookkeeping rather than the guarantee.

`ticket.checkout_hold_minutes` ships at **15** — far shorter than the queue's day-long claim window,
because nobody was promised anything here and a card takes a minute.

### 3. A place somebody paid for is a place they have (q650)

The capacity check is at **checkout**, where the hold is taken. When a payment settles the places
are given whatever the headcount now says: an order whose hold lapsed while Stripe was deciding
takes the event one over rather than leaving somebody who paid without a seat. It is logged. Money
taken and a seat not given is the worse failure, and the hold is what makes the case rare.

### 4. Early-bird is a second price with a deadline; a promo code is `applyCoupon`'s arithmetic

`ticketPriceAt` is the switch, and both halves sit on the tier row so a client renders "£20 until
Friday, then £25" in one request. Modelling early-bird as a tier that closes would make "how many
Standard tickets are left" a sum over rows nobody can see is one product.

A promo code's discount is **`applyCoupon`**, reused rather than restated: "10% off" means the same
thing on a subscription and on a ticket, and a second implementation could only ever disagree with
the one that charges. `evaluateTicketPromo` adds what a coupon has no notion of — the discount lands
on the **eligible lines only**, because "10% off an order containing one eligible ticket" is a
promotion nobody wrote and the expensive one to get wrong.

A code that does not apply is **not** a refusal: the quote carries `promoRejection` and the buyer
pays full price. A checkout that 409s because somebody mistyped a code is a checkout that loses a
sale. Under the lock it is the other way round — a code that ran out _between_ the quote and the
order is a refusal, because somebody who saw a discount must not be charged more than the page
showed them.

### 5. A module outside `commerce` takes money through ports and hears the outcome on the bus

Tickets live in `modules/rsvp`, so `commerce` must not import them. The arrangement is
`AdPaymentAnnouncer`'s, which P79 established for exactly this shape:

- **Out:** `LEDGER`, `STRIPE_GATEWAY`, `FEE_ENGINE` and a new fifth commerce export,
  **`PAYOUT_ACCOUNTS`** — two facts about a payee and no writes, because a module that could _open_
  a Connect account would be a second place `billing.connect_countries` is decided. `RESTRICTIONS`
  (trust) is asked directly for the payments freeze, because that is where it lives.
- **In:** `commerce` publishes `ticket.payment.updated` (`{ transactionId, status }` — no second
  identifier, so a dispute, whose payload carries no metadata JEIGER set, uses the same event), and
  `TicketPaymentListener` **re-reads** the ledger row rather than trusting the payload, and
  **rethrows**, because money has arrived and somebody is owed a ticket (the P61 rule).
- **The guarantee is not the envelope.** `ticket-order-settle` (a delayed job carrying the hold's
  instant), `ticket-sweep` and the buyer's own read of their order all call the same idempotent
  `settle`, which asks `LEDGER.findById`. A lost announcement costs a minute, not a ticket.

`LEDGER` gained one method for this (`findById`). A read rather than a second announcement, because
the ledger row is what `commerce` already treats as the truth.

### 6. No Stripe customer, and no saved card (q649)

The PaymentIntent carries no customer. Attaching one means reading `billing_profiles`, which is
`commerce`'s table, and the two reasons to attach a customer — charging later off-session, and
saving a card — are things ticketing does not do: somebody choosing tickets is on-session by
definition. A buyer enters a card each time. Saving one would need a billing port, and that is the
change to make if anybody asks.

### 7. The organizer is paid once, after the event, and there is no ticket commission (q646)

`event_ticket_payouts` is keyed on the **event**, not the order: one Connect transfer per ticket
sold would be noise in two dashboards and a fee in one. It runs `ticket.payout_delay_hours` (**0**,
`settlementPayoutDueAt`'s posture) after the event's end.

Feature map §39 prices only the buyer-side `ticket_fee` for this stream, so the organizer is paid
the **face value after discounts and refunds** and JEIGER takes nothing out of it
(`ticketOrderProceeds`). That is written as a function rather than left implicit, because a
commission added later then has exactly one place to go. A disputed order blocks the event's payout
while the card network is deciding; its money still counts as collected, because nothing has been
taken back.

Nothing goes on sale that nobody can be paid for: a tier reaches `on_sale` only while the organizer
holds a payouts-enabled account (P76's rule), asked again at checkout because an account can lapse.

### 8. Where the numbers come from, and the one that ships unset (q645)

Seven new `ticket.*` config rows. Six are ADR-104 working values. **`ticket.price_limits` has no
default**: feature map §14 names "Pricing min/max" as a control and states no bound, and a number
here refuses an organizer a price somebody invented for them — `moderation.thresholds`' posture
(P85c) applied to a rule that decides against the person setting it. It is read through a
`try`/`catch` as "no rule", so the shipped platform accepts any price the schema allows.

`ticket.service_fee_refundable` ships **true**, `gift.breakage_policy`'s consumer-protective
reading: a platform that kept its cut of a refunded ticket would be taking money for a thing that
did not happen.

### 9. The organizer's routes are gated; the buyer's are not (q543 again)

§29's matrix sells **ticketing**, so every route that changes what is on sale carries
`@Requires('event.ticketing')`, and the new `event_ticketing` flag gates that key — the first `rsvp`
flag with a non-empty `gates` list, unlike `qr_checkin`'s and `event_waitlist`'s.

Buying is not a capability §29 sells any tier of, so a feature key on the checkout would refuse
**every** buyer at `can()`'s `plan` step. The buyer's routes are waived `universal` and
`TicketCheckoutService` asks the flag itself, in the buyer's own context — which is what makes
switching ticketing off in one country stop sales there rather than only stop organizers creating
tiers. What §29 does sell on the buyer's side is **`fee.exempt`**, asked of the **buyer** (q644),
who is the person paying the fee: an exemption is a discount on your own bill, and nobody can be
exempted from somebody else's.

### 10. §40's console is read-only, like its three siblings

§14 gives the Super Admin four rules and a workflow, and not a verb over one order. Each of those
has a console that already owns it — the price bounds and the fee schedule are `config` and
`fee_schedule` rows, a dispute is Money ▸ Disputes, and an organizer's refund is a decision with an
organizer behind it, a row lock and an audit trail. `/admin/ticket-orders` is
`permission.community.read`, the same non-mutating key its three siblings use, so the Read-only
Auditor holds it by derivation.

## Consequences

- **No event sells a ticket until an administrator turns the `event_ticketing` flag on**, and no
  organizer may create a tier until a plan grants `event.ticketing`; the staging fixture must do
  both for the flow to be exercised. `users.user_type` must also be `business`/organizer for that
  grant to resolve (PRD §12 q543).
- **A ticket buyer's RSVP replaces whatever they answered before**, and a refund takes their places
  back by moving the row to `not_going`. A `removed` attendee's ticket settles into a log line
  rather than an attendance: `removed` is terminal (ADR-056), and the money is still refundable.
- **`rsvp` gains three job names** (`ticket-order-settle`, `ticket-payout`, `ticket-sweep`) on the
  queue it already owns, and one more schedule (`ticket.sweep_cron`). No new queue, so
  `values.yaml` is unchanged.
- **`commerce` gains a fifth export** (`PAYOUT_ACCOUNTS`) and one `LEDGER` method (`findById`), and
  its `PaymentIntentWebhookHandler` and `DisputeWebhookHandler` each gain one collaborator.
- **Erasure detaches rather than deletes** for the ticket tables, which is the opposite of the RSVP
  tables' rule — hence a second `DataRightsRegistry` registration with its own name, rather than a
  branch inside the first.
- Every surface — the web ticket wallet, Buy, the organizer's Money page and §40's ▸ Tickets — is
  TASK-086c's. §40's nav children still name the task.

## References

`packages/contracts/src/tickets.ts` · `apps/api/src/modules/rsvp/tickets/`,
`tickets.controller.ts`, `admin-tickets.controller.ts`, `dto/ticket.dto.ts` ·
`apps/api/src/modules/commerce/connect/payout-accounts.{port,provider}.ts`,
`tickets/ticket-payment.announcer.ts` ·
`apps/api/src/migrations/1789007200000-CreateEventTickets.ts` ·
`apps/api/src/modules/notification/seed/rsvp-ticket-copy.ts` ·
`packages/contracts/test/tickets.test.ts` · `apps/api/test/modules/rsvp/tickets.test.ts` ·
`apps/api/test/integration/tickets.integration.test.ts`
