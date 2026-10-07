# ADR-168 — Data licence invoicing: one invoice per delivery period, paid before it is delivered

- **Status:** Accepted
- **Date:** 2026-10-07
- **Task:** TASK-106j (the dashboard and console screens are TASK-106t)
- **Refs:** PRD `MON-3` ("data licensing"), `MON-1` · feature map §39 row "Data licensing"
  ("licensing terms", "license invoicing") · PDD §4 (`monetization`), §5.2, §13 · ADR-165 (data
  licensing), ADR-163 (partner billing, the seller-port shape), ADR-143 (a negotiated contract
  priced by its line), ADR-119 (API invoicing) · PRD §12 q1123 (updated), q1161–q1164 (new)

## Context

ADR-165 froze a price into every accepted licence (`price_minor`, `currency`) and collected nothing:
§5 said invoicing was this task's, and q1123 left three questions — whether the price must also
resolve through `fee_schedule`, how a feed is billed per period, and what a decline suspends.

Delivery is pulled (ADR-165 §4): an export has one release, a feed one per ISO week or UTC month,
made by the first ask in the period. The platform already charges a business's card in the
postpaid seller-port shape three times (`AD_BILLING`, `API_BILLING`, `PARTNER_BILLING`): a
person's saved card pays, an off-session decline is an outcome rather than a retry, and a
`past_due` column beside the state machine is lifted by paying by hand.

## Decision

### 1. One invoice per licence and delivery period, for the whole agreed price

`data_licence_invoices` is keyed `UNIQUE (licence_id, period)`, using the delivery periods
releases already use (`export`, `2026-10`, `2026-W40`). `dataLicenceBillingPeriods` (contracts)
answers which periods a licence owes by an instant:

- an **export** owes its price **once**, as soon as its term has begun;
- a **feed** owes the full price for **every period its term touches**, from the one holding
  `startsAt` to the one holding the instant before it stopped (the term's end, or a termination's
  instant), each as soon as the term's share of it has begun. Nothing is prorated (q1161).

One period's amount is the price (`dataLicenceInvoiceTermsOf`); a price of zero is `nothing_due`
and never a charge. Both equations are CHECKs. The arithmetic is property-tested in contracts over
random terms: periods are distinct, overlap the term, cover every instant of it so far, only grow
as time passes, and sum to the price times the periods owed.

### 2. A period is delivered only once it is paid for

Asking for a period's release first raises that period's invoice and charges it, if the hourly
billing run has not yet (`DataLicenceInvoicesService.settleFor`); the table is made only when the
invoice is `paid` or `nothing_due`. A licence that is `past_due` is refused `past_due`; one whose
charge is still in flight is refused `payment_pending` (ask again). A release already made is
answered as it was — it was paid for when it was made.

Charging before delivering, not after, is the difference from the ads and partner rules: an
anonymised table cannot be taken back, so a decline after delivery would have sold it unpaid.

### 3. Collected through a commerce seller port

`DATA_LICENCE_BILLING` has `PARTNER_BILLING`'s five methods (`hasSavedMethod`, `chargeSaved`,
`checkout`, `refund`, `statusOf`) on `PlatformChargeService`:

- every attempt is one `transactions` row of the new type `data_licence` on the new stream
  `data_licence` (`MON-3` "data licensing", payer audience `business`), all of it JEIGER's;
- **no `fee_schedule` row is resolved or cited** — the negotiated price on the licence is the
  contract, ADR-143's line-priced shape (q1123);
- the intent carries `jeiger_data_licence_invoice`; the `payment_intent.*` webhook announces
  `data_licence.payment.updated`, and the hourly run reconciles every charge in flight from the
  ledger (the P86b rule);
- an attempt is claimed with one conditional update keyed `data-licence-invoice:<id>:<attempt>`,
  so two runs — or a run and a release asked at once — charge once; money that arrives for an
  invoice already paid is refunded (`data-licence-refund:<tx>`).

The hourly run is `data-licence-billing` on the new `data-licensing` queue
(`data_licensing.billing_cron`, `40 * * * *`), drained by `api-worker` alone.

### 4. Whoever accepts pays, and `past_due` suspends delivery

Accepting a **priced** licence needs a saved card (`no_payment_method` otherwise): accepting is the
consent to off-session charges, so the acceptor becomes the licence's `payer_user_id` (the P101c
rule: whoever is charged accepts). A member holding `permission.billing.manage` with a saved card
may take the bill over (`PUT …/data-licences/:id/payer`); an invoice keeps the payer it was raised
with (ADR-119's rule). Erasure detaches the payer, and the next invoice then fails as
`no_billing_member` (q1163).

A decline, no card or no payer fails the invoice and sets `data_licences.billing_status` to
`past_due` — a column beside `status`, never a licence state. Nothing re-charges on its own
(q516's rule). Paying the failed invoice by hand (`POST …/invoices/:id/pay`, `Idempotency-Key`)
returns the licence to `current` when its last failed invoice is paid. A termination stops the
periods after it; an invoice already raised stays owed.

## Consequences

- The licensee reads `GET /businesses/:id/data-licences/:licenceId/invoices[/:invoiceId]` on
  `permission.billing.manage` (money, the partner statements' rule — even though the licence itself
  reads on `permission.business.analytics`); the console reads `/admin/data-licence-invoices[/:id]`
  on `permission.plan.read`. `DataLicence` gains `billingStatus`; the console's licence gains
  `payerUserId`.
- The dashboard's copy now says accepting charges the price, and it words the seven new refusals;
  no screen lists invoices or pays one yet (TASK-106t, q1164). Nobody is notified of a failed
  invoice (q1162).
- The previous release's `ON CONFLICT`-free writes are unaffected: the migration only adds two
  columns with defaults, a table, and widens two CHECK catalogues.
- Open questions: q1161–q1164.

## References

- `packages/contracts/src/data-licensing.ts` — `dataLicenceBillingPeriods`,
  `dataLicenceInvoiceTermsOf`, `dataReleasePeriodBounds`.
- `apps/api/src/migrations/1789011300000-DataLicenceBilling.ts`.
- `apps/api/src/modules/commerce/data-licence-billing/`.
- `apps/api/src/modules/monetization/data-licensing/billing/`, `data-licensing-jobs.module.ts`.
