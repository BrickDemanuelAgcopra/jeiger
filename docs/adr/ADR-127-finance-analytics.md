# ADR-127 — Finance analytics: ARPU/ARPPU, cohort LTV and a linear-trend forecast as pure functions over payer-month sales; the advertising invoice split frozen when it is raised

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092h (split from the original TASK-092d)
- **Refs:** PRD `MON-5` ("LTV, ARPU/ARPPU, take-rate, forecasting") · feature map §39 ("Revenue attribution & finance
  analytics": "cohort LTV, ARPU/ARPPU, take-rate dashboards, forecasting") · ADR-087 (ad invoicing), ADR-121
  (attribution), ADR-115 (analytics, active accounts) · PRD §12 q512, q786, q826–q830

## Context

P92a made every ledger row carry its dimensions, and `GET /admin/finance/revenue` already split gross and net by
them. Nothing computed a per-head figure, a cohort, or a projection, and two questions were left open for this task:
an advertising invoice is one `ad_cpc` row even when CPM spend accrued it (q512), and it is attributed to the billing
member's country rather than the markets its campaigns ran in (q786).

## Decision

### 1. One read shape, pure arithmetic

Every figure reads **payer-month sales** — per payer, currency and UTC month, the rows `revenue` already calls
sales (not a reversal, in a status that took money), `gross` = `amount` and `net` = `fee_amount` — and hands them to
a pure function in `@jeiger/contracts` (`finance-analytics.ts`): `unitEconomics`, `cohortLtv`, `linearForecast`. So
the same numbers come out of a fixture in a unit test and out of PostgreSQL in the integration suite. **Currencies
are never added together**, refunds are not netted out (q828), and an average is rounded to whole minor units once
— a statistic, never money to charge.

### 2. ARPU divides by the analytics module's active accounts

ARPU = revenue ÷ distinct active accounts over the window's UTC days — the union of P89's per-day HyperLogLogs,
through a new `ActiveUsersService.accountsBetween`. The keys live 32 days, so a window starting 31 or more days ago
answers `null` rather than a smaller number presented as the real one (q826); so does a Redis that cannot answer or
a root without the analytics module. ARPPU divides by the accounts that paid in that currency. Both `null` rather
than zero with nobody to divide by (P85e). `GET /admin/finance/unit-economics`.

### 3. A cohort is a payer's first sale in the currency, across all history

`cohortLtv` places each payer by the UTC month of their first sale in a currency over **every** payer-month up to
`asOf`, not over the range asked about, and reports cumulative gross and net per member month by month. A member
who bought nothing later stays in the cohort's size: LTV is revenue per acquired payer, and dropping the lapsed
would inflate it (q827). `GET /admin/finance/cohorts?from&to&asOf` (at most 24 cohorts).

### 4. The forecast is a trend, stated as one

`linearForecast` draws an ordinary least-squares line through the last `months` complete UTC months of net revenue
per currency (a quiet month is a measured zero) and extends it `horizon` months, never below zero; below three
months there is no projection (`null`). It knows nothing of seasonality, a price change or a launch (q829), and the
response says `method: 'linear_trend'` so no console can present it as more. `GET /admin/finance/forecast`.

### 5. The advertising split is reporting, frozen at raise time

When `AdsStore.invoiceUnbilled` raises an invoice it now reads the statistics rows it just claimed, per campaign
bid model and `region`, and writes `ad_invoices.split_json`: the invoice amount apportioned **exactly** by accrued
milli-minor spend (`adInvoiceSplit` over `apportionByWeight`, largest remainder, property-tested to sum) into CPC and
CPM lines and into markets (`null` = a campaign confined to no region). The charge, the ledger row and its stream are
unchanged — invoicing per market would change what an advertiser pays (q786). `GET /admin/ads/revenue-split` sums
paid invoices per currency, with invoices raised before this task (or a split that no longer parses) as `unsplit`,
so `Σ lines + unsplit = invoiced`. Organizer boosts and prepaid promotions are `boost` rows and are not in it (q830).

## Consequences

- Finance can answer "revenue per active member", "per payer", "what a July payer is worth by December" and "where
  is net revenue heading" per currency, from the one ledger, with the same predicate the revenue split uses.
- q512 and q786 are answered as reporting splits; the charging model is untouched.
- The consoles are TASK-092i.
