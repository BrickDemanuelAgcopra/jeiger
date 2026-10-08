# ADR-171 — A white-label brand operator's rev-share and payouts

- **Status:** Accepted
- **Date:** 2026-10-08
- **Task:** P107 · TASK-107i
- **Refs:** PRD `MON-4`, `MON-1` · feature map §39 row "White-label / multi-brand deployments" ("Brand/tenant
  manager (domain, theme, feature set, pricing, **payment accounts**)") · PDD §4 (`commerce`, `monetization`),
  §5.2, §13, §21 · ADR-104 (`PAYOUT_ACCOUNTS`), ADR-163 (claiming by line), ADR-164 (a partner-keyed rate fixed
  once), ADR-167 (affiliate payouts — the arithmetic reused here), ADR-170 (`transactions.brand_id`) · PRD §12
  q1180, q1181 (updated), q1182–q1186 (new)

## Context

TASK-107b wrote every money movement's brand once (`transactions.brand_id`) and priced a brand's charges by
`fee_schedule` rows keyed on its operator partner. It split off the rest of its line — "the operator's payment
account and rev-share" — because that is an accrual ledger plus a payout, not a column (q1181). Until now an
operator earned nothing through JEIGER.

Three facts shaped the design:

1. What accrues is a function of **ledger rows** — a charge whose money arrived, and each refund of it. The
   ledger has no event, and a charge can settle hours after it was created (a webhook) or commit after a reader
   looked, so a cursor over `created_at` or `updated_at` can skip rows.
2. Only `commerce` may read `transactions` (CLAUDE.md's module rule).
3. ADR-167 already decides "pay the unclaimed net of accrual and reversal entries, past a hold and over a
   minimum, once" as a property-tested pure function.

## Decision

### 1. The accrual: a share of JEIGER's fee, decided once per ledger row

A new stream, `brand_rev_share` (`MON-4`, `wave: 'later'`, no payer audience — JEIGER pays, as with
`affiliate_commission`). For every **parentless** row carrying a brand, with a fee, whose status is `succeeded`
or one only a succeeded charge reaches (`BRAND_REV_SHARE_CHARGE_STATUSES`), the operator's share is
`resolveFee({ stream: 'brand_rev_share', brandId, region, at: charge.created_at }, fee_amount)`, capped at the
fee (`brandRevShareAccrualOf`). Naming the brand makes its operator partner the partner rung (ADR-170 §3), so a
brand's share is a row keyed on its operator; a row with no partner is a default share for every brand.

It is written to `brand_rev_share_entries` with `UNIQUE (transaction_id)` — **whatever the answer**: no row, or
a row in another currency, is a zero entry (ADR-164's "unpriced for good"), so the next run never asks again and
a later row never reaches back. The basis is the fee, never the price (q1183).

### 2. The reversal: cumulative, so the order of refunds cannot matter

Each settled refund or lost chargeback of an accrued charge is decided once under the charge's advisory lock:
`brandRevShareReversalOf` reverses `floor(accrual × returned ÷ charge)` less what the charge's earlier returns
reversed, in `bigint`. The reversals of a fully returned charge therefore sum to its accrual exactly, in any
order, and never to more (property-tested). A failed refund, a pending chargeback and a won one reverse nothing.
JEIGER's own fee still stands on a refunded charge (ADR-170 left it there); the operator's share does not
(q1184).

### 3. The payout: ADR-167, reused, per brand and currency

The hourly `brand-rev-share` job (`brand.rev_share_cron`, `:55`) first accrues and reverses, then decides each
brand and currency with `affiliatePayoutOf` itself — accruals past `brand.rev_share_hold_days`, every reversal at
once (a refund after a payout is carried, never clawed back), nothing under `brand.rev_share_minimums[currency]`
— under the brand's advisory lock, writing `brand_payouts` and one `brand_payout_lines` row per entry it claims
(`UNIQUE (entry_id)`, a composite foreign key onto the entry). A zero entry is a decision, never money, and is
never claimed. Neither the hold nor a minimum has a default: nothing is paid until finance writes both (q1182).

Paying records a `payout` row before the provider and sends a Connect transfer, both keyed
`brand-payout:<id>` — a retry, a racing run or the console's retry finds the same row and sends the same key.
The row is the **core's** (`brand_id` NULL) with the operator as `partner_id`: it is JEIGER's money leaving, and
the operator's own revenue read (ADR-170 §5) counts any non-reversal row as gross.

### 4. Where it lives, and who is paid

The entries, payouts and lines live in **`commerce/brand-rev-share/`**, beside `transactions`: the sweep is an
anti-join ("brand rows with no entry yet"), which only the ledger's owner may write, and the payouts claim those
entries by line, so they live with them (the `data-licence-billing/` precedent of a commerce folder doing a
monetization product's money). `monetization/brands` supplies one fact through a new `@Global()` port,
**`BRAND_OPERATORS`** (`BrandOperatorsModule`, in both `api-core` and `api-worker`): a brand's operator partner,
whether it is `active`, and the business (else account) it is. Commerce injects it `@Optional()`; without it the
run accrues and pays nobody. Commerce exports **`BRAND_REV_SHARE`** — the balance, the payout list, one payout,
and a retry — which the brands controllers serve:

| Route                                           | Permission                           |
| ----------------------------------------------- | ------------------------------------ |
| `GET /businesses/:id/brands/:brandId/rev-share` | `permission.brand.manage`            |
| `GET /admin/brands/:brandId/rev-share`          | `permission.plan.read`               |
| `GET /admin/brand-payouts[/:payoutId]`          | `permission.plan.read`               |
| `POST /admin/brand-payouts/:payoutId/retry`     | `permission.finance.manage`, audited |

Only an **active** operator partner is decided for or paid (q1156's rule); the brand's own state is not asked —
a suspended or retired brand's operator is still owed what it earned (q1185). The payment account is the Connect
account the operator's business already onboards; nothing new is onboarded (q1181). The `white_label` flag is
not asked: switching it off stops storefront traffic, not money already earned.

## Consequences

- A fresh install accrues every brand charge's share (zero while no `brand_rev_share` row exists) and pays none
  of it until the hold and the minimums are written.
- The sweep re-reads every undecided brand row each hour; correct by construction, linear in brand traffic — a
  watermark is the scaling step (q1186).
- `brand_rev_share_entries` and `brand_payout_lines` carry **row** triggers only, because the suites that
  `TRUNCATE transactions … CASCADE` reach them; with every migration applied that CASCADE also reaches other
  append-only logs, so the new suite resets in a `session_replication_role = replica` session.
- The migration's `down` refuses only while a `brand_rev_share` fee row exists; the ledger's `payout` rows stay.
- **Proved** by `brand-rev-share.integration.test.ts` (26) against real PostgreSQL with every migration, the real
  ledger and fee resolver, and twelve mutations: eleven turned it red; the twelfth (the SQL pre-filter counting a
  reversal only after its hold) is equivalent by design — the pure function re-decides under the lock, ADR-167's
  finding for its own pre-filter.
