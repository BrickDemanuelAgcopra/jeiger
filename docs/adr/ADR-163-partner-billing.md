# ADR-163 — Partner billing: the membership fee and the monthly partner statement

- **Status:** Accepted
- **Date:** 2026-10-04
- **Task:** TASK-106b (the consoles are TASK-106f, the dashboard TASK-106g)
- **Refs:** PRD `MON-3` ("Certified Partner Program"), `MON-1` (every fee a `fee_schedule` row) ·
  feature map §39 row "Certified Partner Program" ("pay monthly membership", "membership fee",
  "payout/claw-back") · PDD §4 (`monetization`), §5.2, §13 · ADR-119 (API invoicing, the seller-port
  shape), ADR-121 (attribution, `partner_id`), ADR-162 (the commission engine) · PRD §12 q759,
  q1099 (updated), q1102–q1107 (new)

## Context

ADR-162 left two things for this task. A certified member owes a monthly membership, and nothing
priced it. Its referred jobs owe commission entries (`charge`, `clawback`), and nothing collected
them. ADR-162 §4 said both would be "one statement charged to the business's billing member", and
that a claw-back moves no money until then (q1099).

The platform already charges a business's card twice in this shape:

- ads (P79, `AD_BILLING`);
- the public API (P91b, `API_BILLING`).

Both use a billing member chosen by somebody holding `permission.billing.manage`, an off-session
charge that never retries, and a `past_due` status lifted by paying by hand.

## Decision

### 1. One statement per certification, month and currency

`partner_statements` is keyed `UNIQUE (certification_id, month, currency)`. The hourly billing run
(`partners.billing_cron`, the `partners` queue, `api-worker` alone) raises a certification's
statement for the current UTC month. It carries three things:

- **The membership, in advance.** The `certified_membership` row is resolved with the program as
  `partner_id`, the listing's country as the region, and the month's first instant as the date. It
  is applied to a base of zero (`membershipFeeOf`), so a `fixed` row is the price, and a `pct` or
  `tiered` row prices only its `min`.
- **The commission, in arrears.** Every `referral_commission_entries` row recorded before the month
  began that no statement carries is included, claw-backs too. `partner_statement_lines` has
  `UNIQUE (entry_id)`, so an entry is billed once, whatever month it lands in.
- **The credit** the certification's previous statement in that currency carried forward.

### 2. The membership is decided once a month

The first run of a month that sees the certification `certified` decides that month's membership.
It writes `partner_membership_months (certification_id, month)` whether the membership is priced,
free, or switched off. So:

- two runs bill one membership;
- a free month is not asked about again.

Its consequences (q1102):

- A member certified on the 20th pays that month in full; nothing is prorated.
- A member suspended at that run pays no membership for the month.
- While `certified_partners` is off for the listing's country, no membership is billed. Commission
  is still billed: a switch turned off stops a sale, not a debt.
- If the month's statement in the membership's currency was already raised earlier in the month
  (with commission only, while the member was not `certified`), the membership is not added to it.
  The month is recorded free and the log says so.

### 3. The arithmetic is a pure function and a CHECK

`partnerStatementTermsOf` computes:

- `total = membership + commission + credit brought`;
- `amount = max(total, 0)`;
- `credit carried = min(total, 0)`;
- the status: `pending` when the amount is positive, otherwise `nothing_due`.

The same equations are CHECKs on the table.

A claw-back larger than the month's charges is **carried as a credit to the next statement**, never
refunded (q1104). Over any sequence of statements, the amounts charged plus the credit still held
equal everything owed. The contracts suite proves this by property test over 2 000 random 36-month
histories.

### 4. Collected through a commerce seller port

`PARTNER_BILLING` has `API_BILLING`'s five methods:

- `hasSavedMethod`;
- `chargeSaved`;
- `checkout`;
- `refund`;
- `statusOf`.

It is built on the same `PlatformChargeService`. Each attempt is recorded as follows:

- **One row per attempt.** Every attempt is one `transactions` row of the new type
  `partner_statement`.
- **Stream.** The row is on the new stream `certified_membership`.
- **The split.** Membership, commission and credit are kept in the metadata, the q759 precedent
  (q1103).
- **Partner.** When the statement cites the membership row, the ledger copies its `partner_id`, which
  is the program.
- **The intent.** It carries `jeiger_partner_statement`. The `payment_intent.*` webhook announces
  `partner.payment.updated`, and the billing run reconciles every pending charge from the ledger.

The run follows ADR-119 §3:

- an attempt is claimed with one conditional update, so two runs charge once;
- it is keyed `partner-statement:<id>:<attempt>`;
- money that arrives for a statement already paid is refunded.

### 5. `past_due` withholds the badge and new referrals, and is not a suspension

A decline, no saved card, or no billing member fails the statement. The certification's new
`billing_status` becomes `past_due`, and the billing member is told
(`business.partner_payment_failed`). `PartnersStore.certifiedOf` reads only `current` members, so
the `certified` badge disappears and no won lead opens a referred job.

The certification's state is untouched: no administrator decided anything, and paying the failed
statement by hand returns it to `current`. Nothing re-charges automatically (q516's rule). Jobs
already open keep their commission, and the membership keeps accruing (q1105).

## Consequences

- A program is priced without code. A `certified_membership` row keyed on the program, or a region
  or global row, prices the membership; no row means it is free.
- The ledger gains `certified_membership` and `partner_statement`. Their CHECKs are widened by the
  migration, the P75 rule.
- What the business sees and pays is `GET/PUT /businesses/:id/partner-billing` and
  `GET /businesses/:id/partner-statements[/:id]`, all on `permission.billing.manage`. Paying by hand is
  `POST …/partner-statements/:id/pay`, which needs an `Idempotency-Key`. The consoles read
  `GET /admin/partner-statements[/:id]` on `permission.services.read`.
- Not built:
  - an administrator's credit, waiver or adjustment of a statement;
  - a chargeback on a statement payment reaching the partners module (the API invoices have the same
    gap, and both go through the dispute handler's generic path);
  - the screens (TASK-106f, TASK-106g).
- Open questions: q1102–q1107.
