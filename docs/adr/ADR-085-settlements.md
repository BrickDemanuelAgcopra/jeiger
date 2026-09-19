# ADR-085 — Cost-share settlements, payouts, refunds and disputes

**Status** Accepted · 2026-09-19 · P77 · TASK-077a (API), TASK-077b (surfaces)
**References** PRD `CS-8`, `PAY-3`, `MON-2`, §7.1 step 7 · PDD §5.2, §13 "Settlement", §17 (Commerce row),
§20 ("cost-share disputes after settlement"), §21 `event.charge_at` · ADR-009 q2 (a disputed RPS-loser
charge is held), ADR-033 (the ledger), ADR-054 (single-use links), ADR-084 (gifts) · PRD §12 q472,
q477–q488

## Context

PDD §13 states the whole of it in two sentences: "on `event.confirmed`, a settlement job creates
PaymentIntents per participant for `share_pct × final_cost` at the configured charge time
(`event.charge_at = 'on_confirm' | 'T-24h' | 'after_event'`); venue payout uses Stripe Connect
transfers minus commission. RPS loser is charged 100%." ADR-009 adds that a disputed RPS-loser charge is
**held** and opens a Trust & Safety case. PRD §7.1 step 7 was the only step of the key flow with no code.

What the sentences leave open is everything that decides whether the money is safe: who is paid when
there is no venue, what happens to a payer with no card, when the venue is paid, what a cancellation
returns, which commission applies, and what a chargeback does to the ledger. Each answer below is a
working default recorded as a PRD §12 question, and every number is a config row.

## Decisions

### 1. Commerce owns the money; two narrow read ports supply the facts

PDD §4 files settlements under `commerce`. The agreed terms belong to cost share, so
`COST_SHARE_SETTLEMENT` (costshare, read-only) answers a **Confirmed** event's final cost (the
organizer's override, else the computed estimate), its parties with their percentages — the organizer
included — the venue, the start and duration, when it was confirmed and whether a game decided the
shares (`rps_resolved` into a `CUSTOM` split; the 50-50 outage fallback is not). `VENUE_BOOKING_FACTS`
(restaurant, read-only) answers the event's newest booking and its status. Neither can be used to
change anything — a settlement charges what was agreed.

### 2. One settlement per event, its terms fixed when it opens

`SettlementEventListener` opens a `settlements` row on `event.confirmed` (unique per event; a
redelivery finds it; a failure rethrows so the message is redelivered). The terms — total, currency,
venue and its country, `depositPct` of the total, the commission stream, `event.charge_at` and the
instants it produced — are written then and not re-read (q486). No venue, or a zero total, is
`not_required`: nobody is charged for a payee that does not exist (q477). Each paying party gets a
`settlement_charges` row (`allocateMinor`, exact to the cent; a 0% party — the RPS winner — gets none).

### 3. The commission comes out of the pot

Each charge carries `commission_rps` or `commission_costshare` as its fee, resolved for the venue's
country, and the payer pays exactly their share. The venue payout is a gross `payout` row — collected
less the charges' fees — with `commission_venue_booking` as its fee, and the transfer is the rest
(`settlementPayoutFor`; q470's gross shape so `MON-5` attributes by stream from the ledger alone).
`fee_schedule` ships empty, so every commission is zero until finance writes rows (q479).

### 4. Charging: a saved card, else a link; retries, reminders, a window

A delayed `settlement-charge` job at `charge_due_at` (T-24h is a day before the start, after_event the
end, never before confirmation) **carries its instant**, re-checked under the settlement's lock, so a
job for an instant an `event.updated` moved does nothing. Nobody is charged for a venue without a
payouts-enabled Connect account: the settlement is `on_hold` and the sweep resumes it (q478).

A share whose payer has a saved card is charged **off-session**: a `settlement` ledger row `pending`
first, then the PaymentIntent (`settlement-charge:<charge>:<attempt>`). A decline or a 3-D Secure
requirement fails that row — the next attempt is a new intent and a new row, so every attempt's
evidence survives — and the payer is asked to pay through **the link**: `/pay/:chargeId?t=`, a 256-bit
token whose SHA-256 is all that is stored, minted anew for every ask (the older link stops working),
carried by email and SMS only; account payers are told by push and inbox and pay in the app. A pay-link
intent is confirmed by the payer's browser and can be retried there, so a failed confirmation leaves its
row `pending`; an intent already open is reused rather than a second created. The sweep retries a saved
card, reminds, and at `pay_by` records the share `unpaid` — not re-apportioned (q482, q483). Money that
arrives for a share no longer open is refunded automatically (q487).

### 5. The payout, the deposit and cancellation

At the event's end a `settlement-payout` job pays the venue — **only for a booking it accepted**
(q480) — by Connect transfer keyed `settlement-payout:<id>`. Otherwise the settlement is held for
finance, whose "retry payout" pays on its word (audited).

When the organizer cancels, unpaid shares are cancelled and their open intents cancelled at Stripe;
paid shares are refunded in full, except that when the venue had accepted the booking and
`settlement.deposit_retained_on_cancel` holds, the venue's deposit (never more than was collected) is
kept — taken from the payers in proportion to what they paid — and paid to the venue (q481).

### 6. Disputes hold; the ledger reads `disputed` (q472)

A `charge.dispute.created` on a share records the chargeback as a pending reversal, which now moves the
ledger charge to **`disputed`** (it used to read `refunded`, from which a won dispute could never
reinstate it). The share is `disputed`, the settlement `on_hold` (`dispute`) if the venue is not yet
paid — no payout, and finance cannot release it — and a Trust & Safety case is filed on the event
(q485). `LedgerService.closeDispute` settles the chargeback: won releases it and recomputes the charge,
lost makes it `reversed`; a `closed` that beats its `created` records the chargeback first. When no
dispute remains the hold lifts and the payout runs on what is left. A dispute after the payout is
recorded and filed, not recovered (q484).

### 7. Decide, commit, then move money

The settlement is locked first and its charges after it, always in that order; the transition and its
append-only `settlement_transitions` row commit together; Stripe calls and messages happen after the
commit. Reads that need a connection of their own (a saved card, a payout account, a booking) happen
before the transaction (P60). `settlementViolations` states the cross-row invariants — shares sum to
the total, a paid share has a succeeded ledger row, a payout never exceeds what is held — and the
integration suite runs it with `ledgerViolations` over every row it leaves.

A settlement is paid by card on the web; the phone opens the web pay page (q488, the gift precedent).

## Consequences

- Finance sees every settlement on Money ▸ Cost-Share Settlements (`/admin/settlements`) and acts there
  (release, retry payout, refund, cancel — each audited in its own transaction); the venue sees its
  payouts (`/businesses/:id/settlements`, `permission.billing.manage`), the organizer every party's line
  by name, a payer only their own.
- PDD §17's settlement lag and payout status are live (`jeiger.settlement.lag`,
  `jeiger.settlement.payouts`) on the Commerce dashboard.
- **Surfaces (TASK-077b).** The pay link is read without the session and sends the token back in the
  form body (the P53 rule); the in-app page is the one push and inbox open. The admin console offers a
  decision only when the API's `actions` allow it and the operator holds its permission, and every
  decision redirects with `?done=<decision>` because each one changes which controls the page offers
  (P52). Money ▸ Refunds, ▸ Payouts and ▸ Disputes read two narrow commerce routes
  (`/admin/finance/transactions`, `/admin/finance/disputes`, `permission.finance.manage`). PRD §7.1 is
  walked through step 7 by `date-journey.spec.ts`, which prices the venue in the event's currency: a
  Suggest-a-Date draft takes `locale.default_currency`, so a theme product priced in another currency
  is excluded (`currency_mismatch`) and an unpriced date opens `not_required` (`no_cost`) — PRD §12 q490.
- The acceptance runs against `FakeStripeGateway` with the webhook's real signature verification; the
  repository still has no Stripe test keys (q476).
