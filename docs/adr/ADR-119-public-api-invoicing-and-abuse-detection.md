# ADR-119 — Invoicing the public API: a closed month is one invoice, a decline is 402, and a detector files once

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P91 · TASK-091b
- **Refs:** PRD `MON-3`, `MON-1` · feature map §39 ("Places-style API monetization": "overage pricing, invoicing,
  usage dashboards, abuse controls") · PDD §4 (`monetization`), §13, §14 · ADR-087 (the ads meter, invoice and
  `AD_BILLING`), ADR-118 (tiers, metering, the rollup) · PRD §12 questions 758–765

## Context

TASK-091a (ADR-118) left the public API metered and priced but never charged: the hourly rollup writes each
application's month, prices its overage through `fee_schedule` `api_overage`, and **closes** it at the first run
after the month ends so nothing can move under an invoice. TASK-091b turns a closed month into money, stops an
application whose money did not arrive, and adds the detection and alerting §39 names. The documents fix the
stream (`api_overage`) and nothing else; every number and threshold below is a decision, and the ones a product
owner may want back are q758–q765.

## Decision

### 1. Placement

Invoices, the billing member and the payment listener are `PublicApiBillingModule`, imported by both
`PublicApiModule` (`api-core`: the portal's billing routes, pay-by-hand) and `PublicApiJobsModule` (`api-worker`:
the billing run, the rollup's alerts, the abuse scan). The new tables' store, `ApiBillingStore`, lives in
`PublicApiDataModule` beside `PublicApiStore`, because the `AUTH-6` contributor needs it in both roots. Money
leaves through a new commerce port, `API_BILLING`; the outcome comes back as a domain event,
`api.payment.updated`. Nothing in `modules/monetization/public-api` reads a commerce table.

### 2. One invoice per closed application-month, its terms fixed when raised

Hourly (`public_api.billing_cron`, a quarter of an hour after the rollup), every closed `api_usage_monthly` row
without an `api_invoices` row is raised under the application's billing lock, `ON CONFLICT DO NOTHING` on
`(application_id, month)`, with a foreign key to the closed month it bills. The invoice copies the tier's
`price_minor` as it is **then** (q755's tier, q754's single currency), the overage the rollup priced, and the
business's billing member — so a tier edited afterwards cannot move a bargain already struck. The total is a pure
function (`apiInvoiceTerms`) and a CHECK (`amount = price + overage`). A month that costs nothing is
`nothing_due` rather than a charge Stripe would refuse, and a month with no calls has no row and so no invoice
(q758). A tier whose currency changed after its month closed is refused, loudly (q765).

### 3. `API_BILLING`: the ads shape, and one charging implementation

The payer is a **billing member**, a person holding `permission.billing.manage` at the business, whose default
saved card is charged off-session — ADR-087 §4's arrangement, because every card JEIGER holds is a person's
(q760). `API_BILLING` has five methods: `hasSavedMethod`, `chargeSaved` (never throws for a decline),
`checkout` (on-session pay-by-hand, answering the client secret), `refund`, and `statusOf` (the ledger row's
status). Each attempt is a new ledger row and a new intent keyed `api-invoice:<id>:<attempt>` (the P77 rule),
recorded as **one** `api_overage` row on stream `api_overage` holding price and overage together (q759).

`AdBillingService`'s charging code was lifted into `PlatformChargeService` (`commerce/ad-billing`) and both
`AD_BILLING` and `API_BILLING` delegate to it, parameterised by ledger type, stream and reference key — two
platform sales that must never drift on the ledger, off-session and 3-D Secure rules now share one
implementation. The ads suites passed unchanged over the refactor.

The billing run charges a pending invoice only after **claiming** the attempt with one conditional update
(`attempts = seen`), so two runs cannot both charge it; a charge in flight is **reconciled** from the ledger on
every run (`statusOf`), because `api.payment.updated` is best-effort and the P86b rule is that the envelope is not
the guarantee. An attempt claimed and never cited (the process died between the claim and Stripe) is charged
again after a day, by which time a charge that did reach Stripe has announced itself — `settled` accepts a success
for the invoice whatever attempt it cites.

### 4. A decline is `past_due`, a second machine, and 402

A decline, no card or no billing member fails the invoice and sets `api_applications.billing_status =
'past_due'` — a **separate column** from `status`, because an administrator's suspension and an unpaid invoice
are decided and lifted by different people (P76's rule); one column would let paying an invoice reinstate an
application an administrator suspended. The gateway checks it after the suspension and answers **402
`past_due`**. Nothing re-charges automatically (q516); a `permission.billing.manage` member pays by hand, and the
application returns to `current` when its **last** failed invoice is paid. Every change to the standing takes
the application's billing advisory lock first, so a payment and a decline for two invoices of one application
cannot leave it in the wrong state. Money arriving for an invoice already paid is refunded (P77).

### 5. Detection: two signals, no default thresholds, and a case — never an action

The meter counts **served** calls; two more fields in the same Redis hash record what a detector needs:
`rate_limited` (a call the tier's limit refused — the guard counts it on the 429) and `paged` (a served list
call carrying a `cursor`). They flush into `api_usage_signals_daily`, never into the billed table. Hourly
(`public_api.abuse_scan_cron`), the scan reads today's and yesterday's signals and asks `detectApiAbuse` (pure,
property-tested): **burst** and **scrape** each file when their threshold in `public_api.abuse_thresholds` is set
and reached. The key has **no default** (P85b), and the scan returns before reading a row while none is set.

A finding is **recorded before it is filed and once** (`api_abuse_detections` unique on `(application, day,
kind)`, P64's rule), then filed through `TRUST_DETECTIONS` about the **business** (`CaseEntityType` has no API
application) under `public_api.abuse_report_reason`, with the count, the threshold in force and the application
id as evidence; a filing failure leaves a row with `case_id NULL`. The detector decides nothing: suspension stays
`/admin/api/applications/:id/suspend`, and a grep test holds the `abuse/` folder free of every enforcement path
(q762).

### 6. Usage alerts

After each rollup of an **open** month, `apiUsageAlertsDue` names the percentages of the tier's included calls
(`public_api.usage_alert_percents`, default `[80, 100]` — an alert decides nothing against anybody, so a working
default ships) reached and not yet recorded; they are recorded (`api_usage_alerts`, `ON CONFLICT DO NOTHING`) and
the highest one **this call inserted** is sent to the billing member as `business.api_usage_alert` — one message
for two thresholds crossed at once (q342), never failing the rollup (q763).

### 7. Surfaces

The portal's API gains `GET|PUT /businesses/:id/developer/billing` (read under `permission.developer.manage`,
write under `permission.billing.manage`), `GET …/developer/invoices` and `POST …/developer/invoices/:id/pay`
(`permission.billing.manage`, idempotency key); the console's, `GET /admin/api/invoices` and
`GET /admin/api/detections` under `permission.api.read`. The screens are TASK-093's and TASK-091d's; both notices
therefore carry **no deep link** (q541).

## Consequences

- A fresh deployment invoices nothing it did not already meter, asks no detector anything, and alerts only
  billing members who exist.
- Tier fees are reported as `api_overage` revenue until finance decides otherwise (q759).
- An invoice below Stripe's minimum charge fails and blocks the application (q764) — open.
- `api-worker` gains two repeatable jobs on the existing `public-api` queue; no new queue, so no Helm change.

## References

`apps/api/src/modules/monetization/public-api/{billing,abuse}/*`, `usage/usage-alert.service.ts`,
`commerce/api-billing/*`, `commerce/ad-billing/platform-charge.service.ts`; migrations
`1789008300000-PublicApiBilling`, `1789008310000-PublicApiNotificationCopy`; `packages/contracts/src/public-api.ts`;
tests `test/modules/monetization/public-api/{billing,abuse-and-alerts}.test.ts`,
`test/modules/commerce/api-billing.test.ts`, `test/integration/public-api-billing.integration.test.ts`,
`packages/contracts/test/public-api-billing.test.ts`.
