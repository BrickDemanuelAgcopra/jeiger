# ADR-121 — Revenue attribution: a rule per transaction type, filled by the ledger, counted rather than refused, written once

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092a
- **Refs:** PRD `MON-2`, `MON-5` · feature map §39 ("attribution (originating surface)", "Revenue attribution &
  finance analytics") · PDD §5.2 (`transactions`), §13 ("All charges record `fee_amount` for attribution") ·
  ADR-033 (the ledger), ADR-086 (store billing), ADR-087 (ads billing) · PRD §12 questions 784–789

## Context

TASK-092 carried seven systems and three acceptance criteria, so it was split (the §0.4 overflow rule): 092a
attribution, 092b bundles and lifetime plans, 092c the dynamic pricing engine, 092d launch streams and value
drivers, 092e the three Monetization consoles. This record is 092a's.

`transactions` already had `stream`, `surface`, `region` and `plan_id` (P26), and `MON-5`'s splits already read
them (`FinanceReadModelService.revenue`, P89's revenue dashboard). What did not exist was any definition of
"attributed", so "100% of test transactions attributed" was unknowable — and a survey of the fifteen writers
found the gaps it would have shown: a Stripe renewal carried no region, a failed renewal no payer and no stream,
only subscription and store rows carried a plan, the daily advertising invoice hard-coded `region: null`, and
an App Store row took the _request's_ country (none, on a notification). `partner_id` did not exist, and
`region`/`plan_id` could be rewritten after the fact.

## Decision

### 1. A rule per type, in contracts

`requiredAttributionOf(type, feeAmount, hasAccountPayer)` (`revenue-attribution.ts`): a **sale** needs stream,
region and surface, plus the plan when an account paid; a **payout or adjustment** needs stream and region only
when it earned a fee; a **reversal** its parent's stream and region; **partner never**. `attributionGapsOf` and
`attributionCoverageOf` are the only implementations — the ledger's counter, the finance route and the test sweep
all call them (q784).

### 2. The ledger fills what it can, before pricing

`LedgerService` gains a fourth responsibility. When a caller leaves them out it fills the **plan in force**
(`PLAN_IN_FORCE`, a narrow entitlement port: the most recent entitling subscription in the stream's payer
audiences, else the audience default, q785) and the **region** (the payer's `billing_profiles.country`, q786)
— _before_ `FEE_ENGINE` runs, so a plan- or region-keyed `fee_schedule` row finally applies to a gift or a
ticket — and copies the **partner** off the fee row it cites (`FeeEnginePort.partnerOf`, q788). A caller that
names a value is believed, as an explicit `feeAmount` always was.

### 3. Counted, never refused

A row still missing a required dimension is written, logged by type and dimension (never an id) and counted on
`jeiger.commerce.ledger_unattributed{type,dimension}` (a panel on the Commerce dashboard). The ledger's standing
rule holds: a ledger that refused money because a report could not split it would be where the money vanished.

### 4. Where the region comes from

A web subscription stores the country it was priced for (`billing_subscriptions.region`) and its renewals carry
it, failing back to the billing profile; Apple's `storefront` (alpha-3, mapped by `i18n-iso-countries`) wins over
the request's country; Play already sends alpha-2. An off-session ad invoice is attributed to the billing
member's billing country (q786 records the per-campaign split as open).

### 5. Written once

`region`, `plan_id`, `partner_id` and `fee_schedule_id` joined `transactions_money_immutable` (q787). A wrong
attribution is corrected by an `adjustment`, like wrong money.

### 6. Proven over every row a suite produced

`test/support/ledger-attribution.ts` builds the real ledger with its real attribution collaborators and asserts,
in `afterEach` of all seven suites that move money (commerce, wallet, gifts, settlements, store billing, ads,
public-API billing), that no row has a gap. Mutation-checked: with the plan fill disabled the wallet suite fails
on `consumable/consumables: plan`. `GET /admin/finance/attribution` (`permission.analytics.view`) is the same
figure for an operator.

## Consequences

- The revenue-by-plan split now means something for every sale, and plan-keyed fees apply beyond subscriptions.
- A new writer that forgets a dimension is caught twice: by the counter in production and by the sweep in any
  suite that exercises it. A new transaction type must be placed in one of the rule's three branches, which the
  contracts test enumerates.
- `revenue` gains a `partner` dimension (`none` for no partner, not `unattributed`).
- 092b–092e build on attributed rows: LTV, ARPU/ARPPU and forecasting (092d) are per plan and per region by
  construction.

## References

`packages/contracts/src/revenue-attribution.ts` · `apps/api/src/modules/commerce/ledger/ledger.service.ts` ·
`apps/api/src/modules/entitlement/subscriptions/plan-in-force.{port,service}.ts` ·
`apps/api/src/migrations/1789008500000-TransactionAttribution.ts` · `apps/api/test/support/ledger-attribution.ts`
