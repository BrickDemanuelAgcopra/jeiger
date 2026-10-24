- [x] TASK-092h · 2026-09-26 · MON-5 · **Finance analytics — API** (ADR-127, PRD §12 q826–q830; closing notes on q512,
      q786). Its console is **TASK-092i**.
  - **Pure arithmetic in contracts** (`finance-analytics.ts`) over **payer-month sales** — per payer, currency and UTC
    month, the predicate `GET /admin/finance/revenue` already uses (not a reversal, a status that took money; gross =
    `amount`, net = `fee_amount`): `unitEconomics` (ARPU, ARPPU), `cohortLtv`, `linearForecast`, `apportionByWeight`,
    `adInvoiceSplit`, `summariseAdRevenue`. Currencies never added; `null` where unmeasured; averages rounded once;
    refunds not netted (q828).
  - **ARPU** divides by distinct active accounts over the window's UTC days — the union of P89's HyperLogLogs through
    the new `ActiveUsersService.accountsBetween`, `null` for a window starting 31+ days ago (keys live 32 days), a
    future window, a failing Redis or a root without analytics (q826). **ARPPU** divides by that currency's payers.
    `GET /admin/finance/unit-economics`.
  - **Cohort LTV**: a payer's cohort is the month of their first sale in the currency over all history, lapsed
    payers stay in the size; cumulative gross/net per member (q827). `GET /admin/finance/cohorts?from&to&asOf`
    (≤ 24 cohorts, `asOf` not before the last cohort).
  - **Forecast**: least-squares line through the last `months` complete months (default 6, 3–36; quiet months are
    measured zeros), `horizon` 1–12, never below zero, `projection: null` below three months, labelled
    `linear_trend` (q829). `GET /admin/finance/forecast` (`@Type(() => Number)` on both query fields).
  - **The advertising invoice split (q512, q786)**: `AdsStore.invoiceUnbilled` apportions each new invoice exactly
    over the campaigns' accrued spend into CPC/CPM lines and campaign markets and freezes it in
    `ad_invoices.split_json`; charges, ledger rows and streams unchanged. `GET /admin/ads/revenue-split` sums paid
    invoices per currency, older or unparseable splits as `unsplit` (q830).

  **Files.** `packages/contracts/src/{finance-analytics(new),index}.ts`, `packages/contracts/test/finance-analytics.test.ts`
  (new); `apps/api/src/migrations/1789008940000-AdInvoiceSplit.ts` (new); `apps/api/src/modules/analytics/active-users.service.ts`;
  `apps/api/src/modules/commerce/{finance/finance-analytics.service(new),finance/admin-finance.controller,
dto/admin-commerce.dto,commerce.module}.ts`; `apps/api/src/modules/ads/{ads.store,admin-ads.controller,ads.dto}.ts`;
  `apps/api/test/integration/finance-analytics.integration.test.ts` (new), `ads.integration.test.ts` (the migration);
  `apps/api/test/modules/{analytics/ingest-and-active,commerce/money-consoles,commerce/finance-analytics.dto(new)}.test.ts`;
  `apps/api/test/contract/openapi-surface.json`; `docs/adr/{ADR-127-finance-analytics.md(new),README.md}`,
  `docs/JEIGER_PRD.md` (q826–q830, notes on q512/q786), `docs/JEIGER_PDD.md` (§5.2), `docs/jeiger-feature-map.md` §39;
  both task files.

  **Verification.**
  - **Acceptance — ARPU/ARPPU/LTV computed from a fixture ledger**: `finance-analytics.integration.test.ts` (5, every
    migration applied) writes a four-payer, two-currency, three-month ledger plus a declined charge and a refund, and
    reads back August's GBP ARPU 130/13 over ten active accounts and ARPPU 650/65, USD 200/20 and 2000/200; ARPU
    `null` (ARPPU unchanged) once the window is older than the keys; the July cohort 750 → 1250 → 1750 gross per
    member, August's GBP and USD cohorts; the GBP trend 150/130/100 → slope −25, projected 77 and 52, USD's quiet
    months as zeros. The same ledger gives the same figures in the contracts unit test.
  - **The split**: three campaigns (CPC GB, CPM GB, CPM unconfined) raise one EUR 10.01 invoice through the real
    `AdsStore` whose frozen split is CPC 600 / CPM 401 and GB 800 / unplaced 201; with an older unsplit invoice the
    report reads invoiced 1,100, unsplit 99.
  - **Mutation check**: the sale predicate without its status clause → four of the five acceptance tests fail;
    restored.
  - Contracts 125 files / 2,650 (finance-analytics 15, incl. `fast-check` laws: apportionment sums exactly and never
    goes negative, the invoice split sums per list, cumulative LTV never falls); `ads` integration 24 green with the
    new migration; boot sweeps (`admin-routes`, `requires-sweep`, `route-shadowing`, `public-routes`, contract) 52
    green; the OpenAPI digest regenerated and read (four new operations).
  - Unit: api 472/473 files, 8,808 passed — the 11 failures are the untracked `claude-md.test.ts`, as before.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
