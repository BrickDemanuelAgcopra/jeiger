# ADR-150 — Membership dues: a period is a charge, a renewal is a saved card off-session, and retries are offsets from the instant a period fell due

- **Status:** Accepted
- **Date:** 2026-10-02
- **Task:** P103a · TASK-103a (split from TASK-103; 103b fundraising, 103c clients, 103d consoles)
- **Refs:** PRD `RSVP-5` (and `MON-2`, `AUTH-6`, `NOT-2`) · PDD §4 (`rsvp`), §13 · feature map §14
  row 7, §28 row 4, §29 (`group.dues`, `fee.exempt`), §37 (`member_dues`), §39 ("ticket & dues
  fees") · ADR-085 (settlements), ADR-087 (`AD_BILLING`), ADR-104 (paid tickets) · PRD §12
  q1024–q1034 · `apps/api/src/modules/rsvp/README.md`, `apps/api/src/modules/commerce/README.md`

## Context

Feature map §14 row 7: _"Membership dues: amount, frequency, trial, renewals, paid/unpaid, waive,
refund, reminders, failed payments | Pay | Configure | Entitlement, min/max, intervals, retry
settings"_. The vocabulary was catalogued and wired to nothing: the `dues` ledger type, the
`dues_fee` stream, the organizer-audience `group.dues` key and the `member_dues` flag gating it.
PDD §4 files dues in `modules/rsvp`.

Dues differ from tickets (ADR-104) in the one way that decides the design: **they renew while
nobody is there**. A ticket checkout is on-session by definition, so ADR-104 §6 refused a Stripe
customer and a saved card; dues cannot be collected without both, and the only code that knows a
person's saved card is commerce's `BillingService`.

## Decision

### 1. Three rows, three machines

A group's **plan** (`group_dues_plans`, one per group), a member's **dues** (`member_dues`, one per
group and member, re-opened rather than duplicated so "one trial, ever" is a column), and one
**charge per billed period** (`member_dues_charges`). The member machine is
`pending | trialing | active | past_due | lapsed | cancelled`; the charge machine is
`open | paid | waived | void | refunded | disputed | charged_back`; both are contracts tables with an
append-only transition log beside them (`member_dues_transitions`, one table, subject-tagged, its
CHECK the union catalogue `DUES_TRANSITION_STATUSES` so the catalogue sweep watches it).

**`UNIQUE (dues_id, period_start)`** is what charges a period once: a renewal job and the sweep
reaching one member at once both try to open the period, and the second `INSERT … ON CONFLICT DO
NOTHING` answers nothing. Under the member's row lock the second renewal already finds nothing due;
the constraint is what holds if a future path forgets the lock.

### 2. Who may do what

The member's routes (join, pay by hand, cancel, `GET /me/dues`) carry no `@Requires()` and are waived
`universal` — ADR-104 §9's reason: §29 sells the organizer's capability, not the payer's, so the
service asks `member_dues` in the member's own context. The organizer's routes carry
`@Requires('group.dues')` **and** a new `permission.group.dues` at the group, derived onto the
Primary Organizer alone: the dues are paid into that person's account (q1027). §40's read is
`/admin/dues-charges`, read-only under `permission.community.read`, like `/admin/ticket-orders`.

### 3. Money through a new commerce port, and the outcome back on the bus

**`DUES_BILLING`** is `AD_BILLING`'s shape (ADR-087) with a payee and a fee: `hasSavedMethod`,
`chargeSaved` (off-session on the default card; a decline is an outcome, never a throw),
`checkout` (on-session on the default card, answering the client secret for 3-D Secure) and `refund`
(through `RefundService`, Stripe first). It reuses `PlatformChargeService`, which gained an optional
`payee` (user, fee, fee schedule row) and `useDefaultMethod`; a seller that names neither keeps
today's "all of it is the platform's" posture, so ads and the API are unchanged. The ledger row is
`type: 'dues'`, `stream: 'dues_fee'`, the organizer as payee, the resolved fee as `fee_amount`.

The outcome leaves commerce as **`dues.payment.updated`** (`DuesPaymentAnnouncer`, wired into the
`payment_intent.*` and `charge.dispute.*` handlers, `dues` added to `claimByMetadata`), and
`DuesPaymentListener` re-reads the ledger and rethrows — ADR-104 §5's arrangement. The envelope is
not the guarantee: the settle job, the sweep and the member's own read all call one idempotent
`settle` that asks `LEDGER.findById`.

### 4. The cycle

- **Join.** A first-time member of a plan with a trial is `trialing` and charged at its end;
  anybody else is `pending` while the first period is charged on-session on their saved card
  (q1032). Joining requires an active membership, a saved card and a payable organizer.
- **Renew.** At `next_charge_at` the next period is opened at the plan's price **now** — a price
  change applies from the next renewal (q1026) — and attempted off-session. Periods are calendar
  months in UTC anchored on a day (`duesPeriodEnd`), so a 31st renews on 28 February and then on
  31 March rather than drifting.
- **Retry.** A decline makes the member `past_due` and schedules the next attempt at
  `duesRetryAt(period start, failures, dues.retry_schedule_hours)` — **offsets from the instant the
  period fell due**, `settlement.retry_schedule_hours`' reading, so a slow job does not push every
  later retry back. When the schedule is spent the member is `lapsed`: the period stays `open`
  (unpaid), nothing more is attempted, and **membership is untouched** (q1024).
- **Idempotent at every door.** An attempt is claimed under the charge's lock only while nothing is
  in flight (`transaction_id` set); a failure is recorded only for the attempt still in flight, so
  the webhook's echo of a decline the attempt already recorded is a no-op; a success on a period
  already paid, or no longer owed, is **refunded** rather than kept.
- **Remind.** `dues.renewal_reminder_hours` before a renewal, with what it will cost.
- **The sweep is the guarantee** (`dues.sweep_cron`): renewals, retries, reminders, attempts in
  flight for ten minutes, first payments abandoned past `dues.checkout_expiry_minutes`, payouts.

### 5. Paying the organizer

One Connect transfer per paid period, `dues.payout_delay_hours` (72) after it was paid, of the dues
alone — the fee is JEIGER's — keyed `dues-payout:<chargeId>` so a retry cannot pay twice. A disputed
period is not `paid`, so it is never swept to a payout. That delay is also the **refund window**:
a period is refundable by the organizer only until it is paid out (q1025).

### 6. Waive, refund, cancel, leave

A **waiver** forgives the open period (the member is paid up through it) or, with none open, the
next one before it is charged. A **refund** holds the payout (clears its due instant under the
lock), asks Stripe, and only then marks the period `refunded`; the fee goes back while
`dues.fee_refundable` says so. **Cancelling** ends paid-up dues at the period's end and owing dues
now; **leaving** the group (`group.updated` with `change: 'membership'`, reconciled against the
group's active members) ends the cycle at once. Neither refunds (q1031). A **lapsed** member who
pays by hand starts a fresh period today rather than paying arrears (q1030).

### 7. Numbers, and the one that ships unset

`dues.intervals`, `dues.trial_max_days` (30), `dues.retry_schedule_hours` ([24, 72, 168]),
`dues.renewal_reminder_hours` ([72]), `dues.checkout_expiry_minutes` (60),
`dues.payout_delay_hours` (72), `dues.fee_refundable` (true), `dues.sweep_cron`,
`dues.sweep_batch_size` — ADR-150 working values, region-scoped where they are consumer-law
questions. **`dues.amount_limits` has no default** (q1029). The fee is `fee_schedule`'s `dues_fee`;
`fee.exempt` is asked of the payer while they are present and stored for renewals (q1028).

## Consequences

- **No group takes dues until** an administrator turns `member_dues` on, a plan grants `group.dues`
  (organizer audience, no default organizer plan — q598), the Primary Organizer has a payouts-enabled
  account, and a `dues_fee` row exists for the currency (or the fee resolves to nothing).
- **`modules/rsvp` gains a sixth job family on its own queue** (`dues-renew`, `-retry`, `-remind`,
  `-settle`, `-payout`, `-sweep`) and two schedules — `dues.sweep_cron`, and `ticket.sweep_cron`,
  which P86b catalogued and never registered (q1034).
- **Commerce gains a sixth port** (`DUES_BILLING`) and one announcer; `PlatformChargeService`'s
  request gained two optional fields.
- **Erasure ends, then detaches**: a running cycle is ended before the person is detached from the
  money rows, so nothing renews against a card nobody can name.
- Found on the way: **P86b's ticket refunds never reach Stripe** (q1033) — recorded, not changed.
- Every surface — the member's group page and _My dues_, the organizer's dues page and Money, §40's
  Money ▸ Tickets/Dues/Donations — is TASK-103c/103d's.

## References

`packages/contracts/src/dues.ts` · `apps/api/src/modules/rsvp/dues/`, `dues.controller.ts`,
`admin-dues.controller.ts`, `dto/dues.dto.ts` · `apps/api/src/modules/commerce/dues/` ·
`apps/api/src/migrations/1789010450000-CreateMemberDues.ts` ·
`apps/api/src/modules/notification/seed/rsvp-dues-copy.ts` · `packages/contracts/test/dues.test.ts` ·
`apps/api/test/modules/rsvp/dues.test.ts`, `dues-migration.test.ts` ·
`apps/api/test/modules/commerce/dues-billing.test.ts` ·
`apps/api/test/integration/dues.integration.test.ts`
