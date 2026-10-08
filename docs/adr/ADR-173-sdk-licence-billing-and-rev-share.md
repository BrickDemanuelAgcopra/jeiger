# ADR-173 — SDK billing: a monthly licence invoice on metered calls, a declared rev-share statement, and `past_due` that stops the keys

- **Status:** Accepted
- **Date:** 2026-10-08
- **Task:** TASK-107d (the console is TASK-107e, the partner console TASK-107f)
- **Refs:** PRD `MON-4` ("SDK licensing"), `MON-1` (every fee a `fee_schedule` row) · feature map §39 row
  "Third-party technology / SDK licensing" ("SDK license manager, keys, usage metering, revenue-share") ·
  PDD §4 (`monetization`, `commerce`), §5.2, §13, §21 · ADR-172 (licences, keys, metering), ADR-119 (API
  invoicing), ADR-163 (partner billing), ADR-168 (data licence invoicing — the seller-port shape this
  follows) · PRD §12 q1192 (updated), q1193–q1197 (new)

## Context

ADR-172 left SDK licences metered and unpriced: every served engine call is a unit per licence, engine and
UTC day, and the hourly rollup closes each month in `sdk_usage_monthly`. The task line asked for "the
monthly licence invoice (a new `sdk_licence` stream priced by `fee_schedule`) and the rev-share statement,
charged through the platform charge port · invoice arithmetic; idempotent charge; decline suspends the
keys". The documents say nothing else, so what the invoice is charged on, what the rev-share is a share
_of_, and who pays are decisions, recorded as q1193–q1197.

## Decision

### 1. One bill per licence, UTC month and kind

`sdk_invoices` is keyed `UNIQUE (licence_id, month, kind)`, `kind` being `licence` (the monthly invoice)
or `rev_share` (the statement). A bill fixes its terms when it is raised — base, currency, the
`fee_schedule` row cited, the amount and the payer — so a later edit to the schedule or the payer cannot
move it (ADR-119's rule).

### 2. The invoice: the `sdk_licence` row applied to the month's metered calls (q1193)

`sdkBillingMonths` (contracts, property-tested) answers which months a licence owes: every UTC month that
**has ended** and that its billable span touches — from the later of its first day and its **first
activation** (`sdk_licences.activated_at`, stamped once) to the earlier of its last day and the day it was
**ended** (`ended_at`). A licence never activated owes nothing; a suspended month is owed whole (a
suspension stops calls, not the contract); nothing is prorated. Licences already open when this shipped
are treated as activated at the migration, so no month before billing existed is ever invoiced.

The hourly run (`sdk.billing_cron`, `25 * * * *`, ten minutes after the rollup, on the existing `sdk`
queue in `api-worker`) raises a month only once its usage is **final**: no `sdk_usage_monthly` row of it is
still `open`, and the rollup has closed it — or it has no daily row at all, so it closes with no calls. The
candidate query is the pure function's span written in SQL; the function, re-asked under the licence's
advisory lock, decides.

The price is the `sdk_licence` row resolved with the **licensee partner** as `partner_id`, the licensee
business's region, as of the month's last instant (the API overage's rule), applied to the month's
**call count** — `api_overage`'s base (q749), so one row type expresses every usual SDK price: a `fixed`
row is a flat monthly licence fee, a `pct` row a price per call in ten-thousandths of a minor unit, `min`
a monthly minimum and `tiered` a volume ladder. The currency is the row's. No row decides the month
`nothing_due` with no currency — written whatever the answer, so the run never asks again (the P106b
rule). The schedule ships empty: nothing is charged until a row is written.

### 3. The rev-share statement: a share of the gross the licensee declares (q1194, q1195)

JEIGER computes over the caller's input and stores nothing of it (ADR-172 §4), so it cannot see a
licensee's revenue. The statement is therefore the licensee's word: a member holding
`permission.billing.manage` declares the **gross** the engines made in an ended month the licence owes,
once (`POST /businesses/:id/sdk/licences/:licenceId/rev-share`; a second declaration is
`already_declared`, a month not owed `month_not_billable`). It is priced at once by a **second new
stream**, `sdk_rev_share` — the task named one stream, but a share of revenue and a monthly fee are two
prices an operator must be able to set apart — keyed on the partner, in the declared currency (a row in
another currency prices nothing, the brand rev-share's rule), and **capped at the gross**
(`sdkRevShareOf`; a `min` floor never makes a share exceed what it is a share of, the P106a rule). The
run charges it like an invoice. A month no statement is declared for is simply not charged (q1195).

### 4. Collected through a commerce seller port; a decline stops the keys (q1196)

`SDK_BILLING` has `DATA_LICENCE_BILLING`'s five methods on `PlatformChargeService`. Every attempt is one
`transactions` row of the new type `sdk_licence`, on stream `sdk_licence` or `sdk_rev_share`, citing the
pricing row — so the ledger records the licensee as the row's `partner_id` (P92a). The intent carries
`jeiger_sdk_invoice`; the `payment_intent.*` webhook announces `sdk.payment.updated`; the run reconciles
every charge in flight from the ledger (P86b). An attempt is claimed with one conditional update keyed
`sdk-invoice:<id>:<attempt>`, so racing runs charge once; money that arrives for a bill already paid is
refunded (`sdk-invoice-refund:<tx>`).

The payer is a **licence's** `payer_user_id`, set by a member holding `permission.billing.manage` with a
saved card (`PUT …/licences/:licenceId/payer`); a licence JEIGER issues has none until somebody takes it
on, and a bill raised without one fails as `no_billing_member` (q1197). A decline, no card or no payer
fails the bill and sets `sdk_licences.billing_status = 'past_due'` — a column beside `state`, never a
state an administrator would have to undo. The engine gateway asks it straight after "in force" and
answers **402 `past_due`**, unmetered: that is "a decline suspends the keys", without touching a key or
the licence. Nothing re-charges on its own (q516); paying the failed bill by hand
(`POST …/invoices/:invoiceId/pay`, `Idempotency-Key`) returns the licence to `current` when its last
failed bill is paid, and the next call works.

### 5. Surfaces

The licensee reads `GET /businesses/:id/sdk/licences/:licenceId/invoices[/:invoiceId]`; every billing
route is `permission.billing.manage` (money), none is gated by `sdk_licensing` (a switch turned off stops
a sale, not a debt). The console reads `GET /admin/sdk/invoices[/:invoiceId]` on `permission.api.read` —
its own path, because `admin/sdk/licences/:licenceId` would claim `…/invoices`. `SdkLicence` gains
`billingStatus` and `payerUserId`. Erasure detaches a payer and a declarant and keeps the bills; the
export lists the bills a person paid or declared.

## Consequences

- A fresh deployment charges nothing: the schedule ships with no `sdk_licence` or `sdk_rev_share` row.
- The ledger gains a type and two streams; their CHECKs are widened by the migration (the P75 rule), and
  `down` refuses past a fee or ledger row naming them.
- An unreachable fee schedule resolves no row (the fee engine fails open), so a month raised then is
  decided `nothing_due` for good — the certified membership's posture.
- Not built: a notice when a bill fails or is raised; an amended or audited statement; a deadline for
  declaring one; the screens (TASK-107e/f).

## References

`packages/contracts/src/sdk-billing.ts` · `apps/api/src/migrations/1789011900000-SdkBilling.ts` ·
`apps/api/src/modules/commerce/sdk-billing/` · `apps/api/src/modules/monetization/sdk/billing/`,
`admin-sdk-invoices.controller.ts`, `gateway/sdk-caller.resolver.ts` ·
`apps/api/test/integration/sdk-billing.integration.test.ts`
