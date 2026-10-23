- [x] TASK-092c · 2026-09-26 · MON-3 · **Dynamic pricing engine — API** (ADR-123, PRD §12 q797–q806).
  - **Price book** (`packages/contracts/src/price-books.ts`): `plan_prices` rows naming optionally a country, a platform
    (`web|apple|google`) and a price-test variant, in force `effective_from`..`effective_until`; `resolvePriceBook`
    (variant > country > platform, then latest to take effect, then book before legacy, then id) with the plan's own
    `price_json`/`geo_pricing_json`/`intro_offer_json` as the oldest rows (`legacyPriceRows`), so an unbooked plan prices
    exactly as before. `PLAN_PRICING.quote(planId, { country, platform, userId, at })` is the read; `priceFor` = a web
    visitor.
  - **Scheduling**: migration `1789008700000-PriceBooks` (`plan_prices`, `price_tests`, `billing_subscriptions.price_row_id
/price_test_id/price_variant`); `plan_prices_frozen` refuses every UPDATE but `effective_until` and the DELETE of a
    live row. `/admin/plans/:id/prices` (list, schedule, end, withdraw — audited, database "now"), `/admin/plans/:id/quote`.
  - **Price tests**: `/admin/pricing/tests` (draft → running → ended, one running per plan by unique index);
    `assignPriceVariant` over the flags' `rolloutBucket` (moved to `common/rollout-bucket.ts`); a visitor is control;
    the sale records its row and variant; `/admin/finance/price-tests/:id/results` counts sales per variant (q800).
  - **Intro offers and coupons**: the checkout charges the **list** price and applies an intro as a repeating Stripe
    discount (`introDiscountOf`, months = periods × months-per-period) — previously the intro amount was the Stripe price
    itself, for ever (q806); plan changes never carry an intro. Repeating coupons mirrored per length in months (they were
    sent as months whatever the plan, q802); Stripe coupons found by deterministic id before creation;
    `CreateSubscriptionArgs.couponIds`; `wrong_interval` coupon rejection; no intro offer on weekly plans (q801).
  - **Store parity**: a store charge compared with the book's price for that store within
    `billing.store_price_parity_tolerance_bps` (global, 0, q803); `/admin/pricing/parity` reports web vs store per country.
  - **`GET /plans`** quotes the viewer (edge country, their variant when signed in) and leaves out a plan not sold to
    them (q804). Consumables and ad packages considered and kept in their own tables (q797).

  **Files.** `packages/contracts/src/{price-books(new),plans,commerce,store-billing,config-keys,index}.ts`,
  `packages/contracts/test/price-books.test.ts` (new); `apps/api/src/migrations/1789008700000-PriceBooks.ts`;
  `apps/api/src/common/rollout-bucket.ts` (moved from `modules/flags/rollout.ts`, re-exported);
  `apps/api/src/modules/entitlement/{entities/price-book.entity.ts, pricing/{price-book.service,price-book.dto,admin-price-book.controller}.ts,
subscriptions/{plan-pricing.port,plan-pricing.service}.ts, plans/plans.controller.ts, entitlement.module.ts, entitlement.constants.ts}`;
  `apps/api/src/infra/database/entity-registry.ts`;
  `apps/api/src/modules/commerce/{subscriptions/{subscription.service,subscription.store,lifetime-purchase.service}.ts,
coupons/coupon.service.ts, stripe/{stripe.gateway,stripe.client}.ts, store/store-billing.service.ts, entities/billing.entity.ts,
finance/admin-price-tests.controller.ts(new), commerce.module.ts}`;
  `apps/api/test/integration/{price-books(new),ads,commerce,gifts,settlements,store-billing,tickets,wallet,lifetime-plans}.integration.test.ts`;
  `apps/api/test/modules/{commerce/{support/commerce-fakes,stripe.client,connect-and-coupons}.test.ts,
entitlement/{plan-pricing.service,plans.controller}.test.ts}`; `apps/api/test/admin-routes.e2e.test.ts`;
  `apps/api/test/quality/check-catalogues.snapshot.json`; `apps/api/test/contract/openapi-surface.json`;
  `docs/adr/{ADR-123-price-books.md,README.md}`, `docs/JEIGER_PRD.md` (q797–q806), `docs/JEIGER_PDD.md` (§5.2, §13, §21),
  `docs/jeiger-feature-map.md` §39, `Pending_Tasks.md`.

  **Verification.**
  - **Acceptance — price-book resolution**: `price-books.integration.test.ts` (8, every migration applied, green twice):
    an unbooked plan prices as its own fields (GB list, PT geo); a global, an App Store and a scheduled GB row each take
    over where and when they apply, the PT price holds, and ending the global row brings the plan's price back; the freeze
    trigger refuses an edit and a live delete, a future row is withdrawn, three audit rows; a past start, a past end and a
    weekly intro refused; 400 buyers bucketed stably near 50/50 with the cheap price, a visitor at control; one running test
    per plan, ending returns everyone to the book; the checkout at list price with a six-month £10 intro discount, the row
    and variant recorded and counted by the results read; the parity report exact and at 500 bps. **Mutation check**: a
    resolver ignoring the variant fails three tests; restored.
  - Found by the suite: a price stamped with the API's clock was deletable while the database's clock ran behind — every
    write now takes PostgreSQL's `now()` (q805).
  - Unit: contracts 121 files / 2,598 (+ price-books 15: legacy parity, precedence, schedule boundaries, order-independence
    property, exact variant shares, test/row schemas, months per period, coupon months, parity tolerance); api 8,749 passed,
    12 failed — 11 the untracked `claude-md.test.ts`, 1 `admin-routes` controller list (fixed: two new admin controllers;
    re-run 25/25 with the Requires and route-shadowing sweeps); coupons 18 (two new), plans controller (two new: viewer's
    quote, not-sold plan left out), plan-pricing, stripe client (coupon found by id) green. OpenAPI digest regenerated
    (seven paths).
  - Full `test:integration`: **73/74 files, 1,212 passed, 6 skipped**; the one failure is `services` "refuses a quote row
    whose shape its schema refuses" — the recorded clock-skew case (`delivered_at` from Node, `now()` from a Postgres
    running behind, so `service_leads_response_order_check` fires first); it touches no table this task changed.
  - **Live walk**: fresh `jeiger_p92c` database, real `pnpm db:migrate` applied `PriceBooks1789008700000`; psql: an amount
    edit and a live delete refused by the trigger, an end moved, a future row deleted, an intro at the full price and a
    `windows` platform refused by CHECKs, a second running test refused by `price_tests_one_running`. No HTTP walk (no
    Stripe test key, q476).
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
  - `pnpm outdated`: unchanged since TASK-092b earlier today (recorded holds and the Expo 57.0.x patch set).
  - No CLAUDE.md edit (mid-restructure in the working tree).
