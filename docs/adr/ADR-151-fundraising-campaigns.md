# ADR-151 — Fundraising campaigns: a donation is one payment, a pledge is a promise, and the totals are one function the SQL is held to

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** P103b · TASK-103b (split from TASK-103; 103a dues, 103c clients, 103d consoles)
- **Refs:** PRD `RSVP-5` (and `MON-2`, `AUTH-6`, `NOT-2`) · PDD §4 (`rsvp`), §13 · feature map §14
  row 6, §28 row 4, §29 (`event.create.fundraising`, `fee.exempt`), §37 (`fundraising`) · ADR-051
  (event kinds), ADR-104 (paid tickets), ADR-150 (membership dues) · PRD §12 q1035–q1042 ·
  `apps/api/src/modules/rsvp/README.md`, `apps/api/src/modules/commerce/README.md`

## Context

Feature map §14 row 6: _"Fundraising: campaign, goal, pledges, donor list, totals | Donate | Enable |
Feature flag, provider integration"_. P43 made `fundraising` an event kind behind the P08
`fundraising` flag and `event.create.fundraising` (ADR-051), and nothing behind it took money. PDD §4
files fundraising in `modules/rsvp`. The documents say nothing about a fee, anonymity, what a pledge
is, when the organizer is paid or what a cancelled event does — each is a PRD §12 question below,
with the default this task chose.

TASK-103b's acceptance is **the totals test**: every page that shows what a campaign raised must agree
with what the organizer is paid.

## Decision

### 1. Three rows, three machines

A **campaign** (`event_fundraising_campaigns`, `UNIQUE (event_id)`): goal, currency, deadline, and
the one payout's columns — `active → closed | cancelled`, `closed → cancelled`. A **donation**
(`event_donations`): one Stripe payment — `pending → paid | failed`, `failed → paid` (a payment that
settles after it was abandoned is honoured: there is no seat to give twice), `paid → refunded |
disputed`, `disputed → paid | charged_back`. A **pledge** (`event_pledges`): `open → fulfilled |
cancelled | expired`. One append-only, subject-tagged transition log (`event_fundraising_transitions`,
the `member_dues_transitions` triggers) with the union catalogue as its CHECK.

### 2. Campaigns, gifts and pledges

- The campaign is set by an **editor** of a `fundraising` event under
  `@Requires('event.create.fundraising')`: goal, currency, deadline (future, within
  `fundraising.max_duration_days`). All three are editable while active, except the **currency once
  anybody has given** (q1041). Closing early and refunding carry **no** key: switching fundraising
  off must stop new money, never strand money already given (the P85d rule).
- Giving is no tier's capability (ADR-104 §9): the donor's routes carry no `@Requires()` and
  `FundraisingDonorService` asks the `fundraising` flag in the donor's own context, then
  `payments_frozen`, `fundraising.amount_limits`, the pledge being theirs, and the organizer being
  payable — in that order.
- A **pledge** has no card (q1037): one open per person per campaign (a partial `UNIQUE`), reminded
  `fundraising.pledge_reminder_hours` before the deadline by the sweep, kept by a donation naming it,
  withdrawable, expired at close.

### 3. Money leaves through a port; outcomes come back as an event

Commerce gains **`DONATION_BILLING`** — `DUES_BILLING`'s on-session half: `checkout` (a `donation`
row `pending` before Stripe, on the new `donation_fee` stream, the organizer as payee, the intent
carrying `jeiger_donation_id`, **no payment method** so the donor confirms a card in Elements) and
`refund` (Stripe first through `RefundService`, `enforceWindow: false`). It is built on
`PlatformChargeService` told a payee and a fee. `DonationPaymentAnnouncer` publishes
`donation.payment.updated` from both webhook handlers, and `claimByMetadata` accepts a `donation` row.
The fee is charged **on top** of the gift and ships with no `fee_schedule` row (q1035); the CHECK
migration `DonationFeeStream` widens `fee_schedule`, `transactions.stream` and `transactions.type`.

`DonationPaymentListener` goes straight to `DonationSettlementService.settle`, which **re-reads
`LEDGER.findById`** and moves the donation under its row lock only where the contracts table allows
— so a redelivered `payment_intent.succeeded` counts a gift once — and **rethrows**. The settle job,
the sweep and the donor's own read call the same method. `UNIQUE (transaction_id)` means no second
donation can ever cite a payment: the totals' second defence.

### 4. Lifecycle and the sweep

`fundraising-close` (at the deadline), `donation-settle` (ten minutes after a checkout) and
`fundraising-payout` jobs carry the instant they were scheduled for (the P82a rule);
`fundraising-sweep` (`fundraising.sweep_cron`, registered by `RsvpJobsScheduler`) is the guarantee:
closes, open payments (settled, or `failed` past `fundraising.checkout_expiry_minutes`), pledge
reminders, refund holds older than an hour, a cancelled campaign's refunds, payouts.

On **`event.cancelled`** a campaign not yet paid out is cancelled, its open pledges cancelled and
every collected gift **refunded in full, fee included** (q1039); a refund that fails is the sweep's.

### 5. One payout, claimed under the campaign lock

The organizer is paid **one** Connect transfer per campaign, of the gifts on `paid` donations — never
the fee — `fundraising.payout_delay_hours` after it closes (q1038). The amount is read **inside** the
claim, under the lock `markPaid` and a refund also take: a gift lands before the claim (and is paid
out) or after it (and is refunded as money for nothing). The claim waits while a payment is open, a
refund is being asked of Stripe (`refund_requested_at`, the campaign-level twin of dues' cleared due
instant) or a donation is disputed, and records why (`blockedReason` on the organizer's page). A
refund is refused once the payout is claimed. Stripe's idempotency key is the campaign.

### 6. The totals are one function; anonymity is dropped in the mapper

`fundraisingTotals` (contracts) is the definition: raised = gifts on `paid | disputed`; refunded rows
count only their refund; charged-back rows their whole charge as gone; pledged = open pledges only;
donors = distinct accounts among collected gifts, an erased donor's gift its own donor.
`FundraisingStore.totalsFor` is that function in SQL, and **the integration suite writes random
campaigns to the real tables and requires the two to be equal** (mutation-checked: counting refunded
gifts, dropping the erased-donor fallback, or counting expired pledges each turns it red). The
property tests in contracts cover order-independence, refund-once and pledge-kept-once.

An anonymous donor's or pledger's name is removed **in the view mapper**, for the public and the
organizer alike, and the name lookup is never asked for their id (q1036). The admin list
(`/admin/donations`, `permission.community.read`) shows ids, never names. No donor message field
(q1040).

## Consequences

- Clients (TASK-103c) read four donor routes and `GET /me/donations`; the organizer's Money page and
  §40's console (TASK-103d) read `GET …/fundraising/manage` and `GET /admin/donations`.
- A dispute lost after the payout is JEIGER's loss; there is no clawback (q1038).
- Adding a webhook handler collaborator again touched every positional construction in the test
  suites (19 at P103b).

## Alternatives rejected

- **A pledge as a saved card charged at the deadline.** Binding pledges need the saved-card,
  off-session half of `DUES_BILLING`, a dunning schedule and a consent text nobody has written — a
  product decision (q1037), not an implementation detail.
- **One payout per donation** (dues' shape). A campaign has an end, so the ticket shape — one
  transfer after it — fits, and a transfer per gift is noise in two dashboards.
- **Totals summed in Node from every row.** Correct but unbounded; the SQL aggregate is held to the
  pure function instead.
