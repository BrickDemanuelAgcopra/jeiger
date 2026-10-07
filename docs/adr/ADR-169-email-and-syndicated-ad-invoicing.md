# ADR-169 — Invoicing email placements and syndicated spend on the daily advertising invoice

- **Status:** Accepted
- **Date:** 2026-10-07
- **Task:** TASK-106k
- **Refs:** PRD `MON-3` ("syndicated and email ads"), `ADS-1` (billing) · feature map §39 rows
  "Syndicated / off-platform advertising" and "Email & newsletter advertising" · PDD §4 (`ads`),
  §5.2, §13 · ADR-087 (postpaid auction invoicing), ADR-166 (the two streams), ADR-163 (claiming
  appended entries by line), ADR-167 (a provider settled off-platform) · PRD §12 q1126–q1128
  (updated), q1165–q1168 (new)

## Context

ADR-166 built both streams and charged nobody: an email booking freezes a per-thousand price and
counts its sends; a syndicated campaign-day records the gross a network reports and the network's
share, under terms fixed at the first report, while the figures may be restated. Because nothing
was invoiced, the `ads_syndication` switch turned off had to withdraw everything (q1127).

The auction is already invoiced postpaid, nightly, per advertiser and currency through
`AD_BILLING` (ADR-087): rows claimed under the advertiser's lock, charged after commit, a decline
making the advertiser `past_due` — which the candidate cache reads, and which both new streams
already consume (the email filler serves only the cache's live campaigns; the syndication sweep
withdraws a campaign the cache no longer holds).

## Decision

### 1. One invoice, three parts, each rounded down

The nightly run raises **one invoice per advertiser and currency** with three parts
(`adInvoiceTotalOf`, contracts):

- the **auction** — completed days of spend in the campaign's zone (unchanged);
- **email** — every send group (`email_ad_sends`) of a completed UTC day that no invoice has
  claimed, at its booking's frozen price: `price × recipients` milli-minor units, exactly what
  `emailAdChargeOf` divides;
- **syndicated** — each reported campaign-day's unbilled difference (§2).

Each part is rounded down on its own, so the advertiser is never charged a fraction and at most one
minor unit per part is forgone. A currency whose total rounds to nothing claims nothing and waits.
`ad_invoices` gains `email_millis`, `email_minor`, `syndicated_minor` and
`syndicated_share_minor`; `ad_invoices_parts_check` states the sum for a business's invoice
(`NOT VALID`, so the previous release's rows are not re-read). One PaymentIntent stays one
`ad_spend` row (q512); `split_json` gains `email` and `syndicated` lines beside CPC and CPM.

The network ingest now runs **before** the invoices in the same job, so yesterday's delivery is
billed that night.

### 2. Claimed by line: a send once, a syndicated day by difference

The ADR-163 rule — claim appended entries by line, never by date range:

- `ad_invoice_email_lines` has `UNIQUE (send_id)`: a send group committed after the run read the
  table lands on the next night's invoice, and no group is billed twice;
- `ad_invoice_syndication_lines` holds each invoice's difference for a day; what has been billed
  of a day is the sum of its lines. A restatement upwards is billed next time; a restatement
  downwards is a negative difference **netted** against the other syndicated days on the invoice
  (`syndicatedToInvoice`), and while the syndicated net is not positive nothing syndicated is
  claimed. A credit is carried by not claiming — never refunded, never set against auction or
  email spend (q1166).

Both line tables refuse UPDATE and DELETE. Property tests in contracts prove that, over any
history of restatements and runs, what was billed of each day is finally what was reported, and
that a booking billed across any invoices never costs more than its sends.

### 3. The networks' share is owed, and settled off-platform

The advertiser is billed the network's **gross**. Each day's share travels with its difference into
`share_minor` and onto the invoice (`syndicated_share_minor`), so what JEIGER owes each network is
recorded against the money that pays it. No network has an adapter or an account (q1125), so the
share is settled with the network off-platform against its statement (q1167) — no transfer is
made.

### 4. A decline is `past_due`, which already stops both

Unchanged machinery: a decline, no card or no billing member fails the invoice and sets the
advertiser `past_due`. The candidate cache drops its campaigns, so its email bookings stop filling
and the sweep withdraws its syndicated campaigns; paying the failed invoice by hand restores all
three. No prepaid email placement is sold (q1128). The switch turned off still withdraws (q1127):
the stricter posture is kept.

## Consequences

- The advertiser's `AdInvoice` gains `emailMinor` and `syndicatedMinor`; the dashboard's Ads ▸
  Billing table says them under the amount, and the reach and email copy say both are invoiced
  daily.
- Every ad suite's `TRUNCATE ad_campaigns … CASCADE` reaches the new line tables, so they carry no
  TRUNCATE trigger; `syndicated-email-ads.integration.test.ts` takes this migration down before
  its own and up after.
- Open questions: q1165–q1168.

## References

- `packages/contracts/src/ads-invoicing.ts`, `finance-analytics.ts` (`AD_REVENUE_LINES`).
- `apps/api/src/migrations/1789011400000-AdChannelInvoicing.ts`.
- `apps/api/src/modules/ads/ads.store.ts` (`advertisersWithUnbilled`, `invoiceUnbilled`),
  `ads.jobs.ts`, `ads.views.ts`.
