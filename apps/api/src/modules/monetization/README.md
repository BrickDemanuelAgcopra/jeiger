# `monetization` module

**PRD areas:** `MON-1` · **Implemented by:** P26 · TASK-026 (the fee engine); P79, P91, P92, P106 for
the rest · **Source of truth:** PDD §4, §13

`fee_schedule` and `resolveFee`. **P91a** added the public API and its metering in
[`public-api/`](public-api/README.md) (ADR-118), as its own modules so this one stays `@Global()` and
import-free. **P106a** added the Certified Partner Program in [`partners/`](partners/README.md)
(ADR-162), `@Global()` for the `CERTIFIED_BUSINESSES` badge port. **P106b** bills its members: a
monthly partner statement (membership + commission net of claw-backs) through commerce's
`PARTNER_BILLING` (ADR-163). **P106c** added the partner registry and affiliate attribution in
[`affiliates/`](affiliates/README.md) (ADR-164): what `fee_schedule.partner_id` names, links,
clicks, and gifts attributed to them under `affiliate_commission`. **P106d** added data licensing in
[`data-licensing/`](data-licensing/README.md) (ADR-165): a catalogue over sources owners register,
k-anonymous releases of consenting people, licences and the download audit. **P107a** added white-label
brands in [`brands/`](brands/README.md) (ADR-011): a storefront over the shared core per `brand`
partner, its domains, theme and feature set, and the middleware that runs each request in its brand's
ambient scope. **TASK-107c** added SDK licensing in [`sdk/`](sdk/README.md) (ADR-172): licences JEIGER
issues to a business `integration` partner, their `jsk_` keys, the RPS, matching and review engine routes
over the caller's own input, and per-engine metering. **TASK-107d** bills them (ADR-173): a monthly
invoice on metered calls, a declared rev-share statement, and `past_due` that stops the keys.

## Why the fee engine came first

`MON-1` is P0 and it is one sentence:

> Every fee (ad CPC, commission %, service fee, API overage, referral commission, gift fee,
> virtual-goods price) is a `fee_schedule` row keyed by `stream × region × plan × partner ×
effective_date`.

All four of the later features in this module resolve a fee through it — a CPC floor, an overage
rate, a price-book entry and a referral percentage are all `fee_schedule` rows — so the table is the
thing that has to exist first. Feature map §39's closing rule is the point: "so JEIGER can change
monetization without redeploying".

## One export, and it is a port

| Export       | Asked by                                                                                                                                                        | Answers                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `FEE_ENGINE` | `commerce` (P26), then gifts (P76), settlements (P77), mobile billing (P78), ads (P79), tickets (P86), boosts (P87), the public API (P91), virtual goods (P102) | what does JEIGER charge on this amount, and which row said so |

`FeeStore`, `FeeService` and the entity are not exported. A module that wants to _change_ a fee does
it through `/admin/fee-schedule`, which is where the `admin_audit` row is written.

## The three decisions worth reading before the code

**1. A percentage is integer basis points.** CLAUDE.md's money rule is "integer minor units; no float
money", and a percentage stored as `2.9` is a float that reaches the multiplication. `value` is an
integer for every fee type — basis points for `pct`, minor units for `fixed`, unused for `tiered` —
so the only arithmetic in `applyFee` is integer arithmetic.

**2. The ladder's order is a config row, not a constant.** PDD §13 says "partner > plan > region >
global", and that sequence is the default of `commerce.fee_schedule_ref.resolution_order` rather than
a constant in the resolver. An operator can disable a whole rung without deleting anybody's rows,
and `rankFeeCandidates` — a pure function in `@jeiger/contracts` — is where the ordering lives, so it
has a property test rather than a database.

**3. It fails _open_.** An unreachable table charges **no fee**, logged at `error`. That is the
opposite of `RESTRICTIONS` and the asymmetry is the point: a restriction leaking through is the
platform failing to enforce a safety decision, while a fee that fails to resolve costs JEIGER a
commission on one transaction. Failing closed would mean a database blip stops people paying each
other.

## What ships empty

`fee_schedule` has **no rows**, for the reason `entitlements` has none (PRD §12 question 33): a
commission percentage is a commercial decision, and the one place nobody re-reads a guess is the
table that looks like it is working. Every stream therefore resolves to a fee of zero on a fresh
database, recorded as `fee_amount = 0` on the `transactions` row — which the finance console shows
as exactly what it is, revenue nobody has priced yet.

**TASK-092d (ADR-124).** `GET /admin/fee-schedule/streams` makes that absence a value: every
`FEE_STREAMS` stream, by the `MON-*` line that names it, with each row's state and the stream
`priced`, `scheduled` or `unpriced`. Staging — and only staging, through `db:seed:staging`'s guard —
gets fixture rows from `MonetizationStagingSeedContributor`: a `CA`/`CAD` row per launch stream,
two plan variants, **no global row** (a row in another currency fails `LedgerService.recordPriced`,
q808), each noted as a fixture and written once by derived id.

## Rows are never edited

A price that changed is a **new row** with a later `effective_date`; the old one is deactivated.
`effective_date` is what makes "the commission was 5% until March" answerable, and an in-place edit
erases both the answer and the evidence for every invoice raised under the old price. The console
offers no update route, and `PUT` is absent rather than returning 405 so the OpenAPI document says
what the console can do.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules ask `FEE_ENGINE` and never read `fee_schedule`.
- `/admin/fee-schedule` carries `@AdminOnly()` and names its permission — `permission.plan.read` for
  the reads, `permission.finance.manage` for the writes — and every write is audited inside its own
  transaction.
- No product rule is a constant here. The resolution order is `commerce.fee_schedule_ref`; the
  amounts are rows.
