- [x] TASK-092a · 2026-09-26 · MON-2, MON-5 · **Revenue attribution** (split from TASK-092 by the overflow rule into
      092a attribution, 092b bundles & lifetime plans, 092c dynamic pricing, 092d launch streams & value drivers,
      092e the Monetization consoles — each owning one acceptance line; ADR-121, PRD §12 q784–q789).
  - **Rule** (`packages/contracts/src/revenue-attribution.ts`): `requiredAttributionOf` per transaction type — a sale
    needs stream, region, surface and (when an account paid) the plan in force; a payout/adjustment stream and region
    only when it earned a fee; a reversal its parent's; partner never. `attributionGapsOf`, `attributionCoverageOf`,
    `STREAM_PAYER_AUDIENCES`; `partnerId` on `LedgerEntryInputSchema`/`TransactionSchema`; `partner` a revenue
    dimension (`none` = no partner).
  - **Ledger**: fills the plan in force (new `PLAN_IN_FORCE` entitlement port — most recent entitling subscription in
    the stream's payer audiences, else the audience default, PostgreSQL `now()`) and the region (billing-profile
    fallback) **before** pricing, so plan-keyed fee rows now apply beyond subscriptions; copies the partner off the
    cited fee row (`FeeEnginePort.partnerOf`); counts gaps on `jeiger.commerce.ledger_unattributed{type,dimension}`
    (new Commerce dashboard panel) and never refuses.
  - **Writers**: renewal and failed-renewal rows now carry payer, plan, stream (by the plan's audience whatever its
    status — `priceFor` answered `null` for a retired plan, so its renewals had no stream) and region
    (`billing_subscriptions.region`, set at checkout/plan change/store apply, else the billing country); Apple rows
    take `storefront` (alpha-3 → alpha-2 with `i18n-iso-countries` 7.14.0, exact pin).
  - **Migration** `1789008500000-TransactionAttribution`: `transactions.partner_id`, `billing_subscriptions.region`,
    and `region`/`plan_id`/`partner_id`/`fee_schedule_id` frozen by `transactions_money_immutable`.
  - **Route** `GET /admin/finance/attribution?from&to` (`@AdminOnly`, `permission.analytics.view`).
  - Also: the inherited `@jeiger/admin` lint failure (P91d `no-await-in-loop` in `e2e/integrations.spec.ts`) fixed;
    the admin nav's Monetization and Lifetime Plans re-pointed from the split `TASK-092` to `TASK-092e`.

  **Files.** `packages/contracts/src/{revenue-attribution,commerce,index}.ts`,
  `packages/contracts/test/{revenue-attribution,commerce}.test.ts`;
  `apps/api/src/modules/commerce/{ledger/{ledger.service,ledger.store}.ts, entities/{transaction,billing}.entity.ts,
finance/{finance-read-model.service,admin-finance.controller}.ts, dto/admin-commerce.dto.ts,
webhooks/{commerce-metrics.ts,handlers/invoice.handler.ts}, subscriptions/{subscription.service,subscription.store}.ts,
store/store-billing.service.ts}`; `apps/api/src/modules/entitlement/{entitlement.module.ts,
subscriptions/plan-in-force.{port,service}.ts}`; `apps/api/src/modules/monetization/fees/{fee.port,fee-resolver.service}.ts`;
  `apps/api/src/telemetry/metrics.constants.ts`; `apps/api/src/migrations/1789008500000-TransactionAttribution.ts`;
  `apps/api/package.json`, `pnpm-lock.yaml`; `apps/api/test/support/ledger-attribution.ts`;
  `apps/api/test/integration/{commerce,wallet,gifts,settlements,store-billing,ads,public-api-billing,tickets}.integration.test.ts`;
  `apps/api/test/modules/commerce/{ledger,webhooks,consumable-purchase,admin-ledger.controller}.test.ts`;
  `apps/api/test/contract/openapi-surface.json`; `infra/observability/dashboards/jeiger-commerce.json`;
  `apps/admin/{e2e/integrations.spec.ts, src/lib/nav.ts, test/unit/nav.test.ts}`;
  `docs/adr/{ADR-121-revenue-attribution.md,README.md}`, `docs/JEIGER_PRD.md` (q784–q789), `docs/JEIGER_PDD.md`,
  `docs/jeiger-feature-map.md` §39, `Pending_Tasks.md`.

  **Verification.**
  - **Acceptance — every `transactions` row every money-moving integration suite produced is attributed**:
    `expectEveryTransactionAttributed` in `afterEach` of commerce, wallet, gifts, settlements, store-billing, ads and
    public-api-billing, over the real ledger built with its real collaborators (`attributedLedger`). The sweep found
    three real gaps before they were fixed — a renewal with no region (Apple storefront ignored), the ad invoice's
    hard-coded `region: null` (now the billing member's billing country, q786), and hand-written fixtures with no
    region. **Mutation check**: plan fill disabled → wallet fails on `consumable/consumables: plan`; restored.
  - Full `pnpm --filter api test:integration`: **72/72 files, 1,188 passed, 6 skipped** (739 s).
  - Integration tests added: default plan when unsubscribed; the subscribed plan chosen **and its plan-keyed fee
    applied** (found the Node-vs-Postgres clock trap — `now()` now decides); billing-country fallback; partner carried
    from a cited row; coverage report `null` → 1.0; UPDATE of region/plan_id/partner_id/fee_schedule_id refused.
  - Unit: contracts 2,569 passed (rule swept over every type × fee × payer; coverage properties); api 8,729 passed,
    1 skipped, 12 failed — 11 in the untracked `test/quality/claude-md.test.ts` (the user's in-progress CLAUDE.md
    restructure, as at P91a–d) and the OpenAPI digest, regenerated (one new operation) and green after.
  - **Live walk**: `db:migrate` as `jeiger_api` applied `TransactionAttribution`; psql UPDATE of `region` on a live
    row refused by the trigger; `api-core` from `dist`: a consumer → 403, a Read-only Auditor → 200 with coverage
    0.133 over 60 pre-P92a local rows (every gap `region`), `revenue?dimension=partner` → `none`, a bad window → 400.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓ · admin nav unit 45 ✓.
  - `pnpm outdated`: every outdated package is a recorded hold (oxlint 1.85, rrule-temporal, socket.io, React 19.3 /
    Expo SDK pins); none upgraded.
  - No CLAUDE.md edit (the root file is mid-restructure in the working tree); the pattern is in the session report.
