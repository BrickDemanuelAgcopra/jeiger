# ADR-167 — Affiliate payouts and the ordering reconciliation

- **Status:** Accepted
- **Date:** 2026-10-06
- **Task:** TASK-106i
- **Refs:** PRD `MON-4` ("partnerships/affiliates"), `MON-3`, `RST-3`, `MON-1` · feature map §39
  rows "Partnerships & affiliates" ("payouts") and "Transaction commissions & partner
  revenue-share" ("partner contracts, settlement & reconciliation") · PDD §4 (`monetization`),
  §5.2, §8.10, §13 · ADR-104 (`PAYOUT_ACCOUNTS`), ADR-132 (food ordering, `order` claims),
  ADR-150 (dues payouts), ADR-163 (claiming entries by line), ADR-164 (the registry and
  attribution) · PRD §12 q882 (updated), q1155–q1160 (new)

## Context

TASK-106c built the registry and attribution: an attributed gift accrues an
`affiliate_commission` entry, a refund appends a reversal, and "JEIGER pays it". Nothing paid it.

P98a recorded a provider-reported food order credited to a JEIGER referral as one `pending`
`order` transaction — a claim on the provider's revenue share — and left open who the provider is,
and when a claim becomes `succeeded` (q882). No provider's API is documented (q883).

Both halves are "money a partner and JEIGER owe each other, reconciled": the task carried both.

## Decision

### 1. A payout claims entries, never a period

`affiliate_payouts` is one Connect transfer to one partner in one currency;
`affiliate_payout_lines` claims each entry it pays, `UNIQUE (entry_id)`, with a composite foreign
key onto the entry (same partner, kind, amount and currency) and append-only by trigger. ADR-163's
rule: an entry whose transaction commits after a run read simply lands on the next payout.

### 2. The arithmetic, and two numbers with no default

`affiliatePayoutOf` (contracts, property-tested) reads the unclaimed entries of one partner and
currency:

- an **accrual** counts once it is `affiliates.payout_hold_days` old (the refund window);
- a **reversal** counts at once — a refund after its commission was paid is **carried** against
  the next payout, never clawed back from the partner's bank;
- a payout is made only when that net reaches `affiliates.payout_minimums[currency]`, and then
  claims every entry it counted. Otherwise nothing is claimed and the entries wait.

So what was paid plus the unclaimed net always equals the net of every entry, and no entry is paid
twice. The hold and the minimum decide when somebody is paid and no document states either, so
neither has a default: nothing is paid until finance writes both (q1155).

### 3. Decide under a lock, pay with one key

Hourly (`affiliates` queue, `affiliates.payout_cron`), the run asks a SQL filter for active partners
whose unclaimed net already reaches the minimum (so a small balance never starves the batch), then
for each **decides** under a per-partner advisory lock — re-reading the entries, asking the pure
function, writing the payout and its lines in one transaction. It then **pays** every payout not yet
paid: a `payout` transaction (`provider: 'stripe'`, `providerRef` = `affiliate-payout:<id>`,
`partner_id` the partner) recorded before the provider, then `createTransfer` with the same string
as its idempotency key, then `paid`. A retry — the next run, a racing run, or the console's
`/retry` — finds the same ledger row and sends the same key, so Stripe answers with the transfer it
already made. A failure is `failed` with a reason (`no_payout_account`, `partner_not_active`, the
provider's message) and is retried every run.

Only an `active` partner is decided for or paid (q1156). The transfer goes to the business the
partner is, else the account. The `affiliates` flag is not asked: switching it off stops new
clicks, not money already earned.

### 4. The provider is a partner; its statement is recorded, not fetched

An `integration` partner names the ordering provider it is (`partners.ordering_provider`, one live
partner each), read by `restaurant/ordering` through `ORDERING_PARTNERS` — the one export that
made `AffiliatesModule` `@Global()`, injected `@Optional()`. A claim is then priced with that
partner as `partner_id`, so a partner-keyed `commission_ordering` row outranks the region's.

Finance records the provider's statement at `POST /admin/ordering-statements` — one per
`(provider, reference)` — because no provider pushes one (q1158). In one transaction each line
locks its claim `FOR UPDATE` and `orderingStatementOutcomeOf` decides: accepted at JEIGER's figure
→ `settled` (ledger `pending → succeeded`), disputed → `rejected` (`→ failed`), another figure →
`mismatch` (left pending), else `unknown_order`, `cancelled` or `already_reconciled`.

### 5. Settled once

`restaurant_orders.reconciliation` moves `unreconciled → settled | rejected` and never again (a
guard trigger); a partial unique index allows one deciding line per order; lines are append-only.
The ledger is advanced inside the statement's transaction, before its commit:
`LedgerService.advance` answers a row already at its target unchanged, so a statement whose commit
failed is recorded again with the same result. A cancellation after a rejection reverses nothing
(P98a's cancel path reversed any non-cancelled row; it now reverses only a `succeeded` one).

## Consequences

- A fresh install accrues affiliate commission and pays none of it until the hold and the minimums
  are written; the payout console and the dashboard's payouts screen are not built (q1157).
- `succeeded` on an `order` claim means the provider accepted owing it, not that the money arrived:
  invoicing the provider is off-platform (q1159).
- Both migrations' `down` drop their tables freely: the ledger rows they moved stay, so the money is
  still accounted for, and the suites that reset append-only tables per test can take them down.
- Two existing suites learned the dependency order: the affiliates suite takes the payouts
  migration down first and up last; the ordering suite takes the reconciliation migration down
  around its `TRUNCATE`.
