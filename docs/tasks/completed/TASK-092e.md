- [x] TASK-092e · 2026-09-26 · MON-2, MON-3, MON-5 · **`apps/admin` Monetization consoles** (PRD §12 q815–q817). Run
      ahead of 092g/092h at the user's request; their consoles stay theirs (q816, noted on both lines).
  - **Monetization ▸ Revenue Streams** over 092d's `GET /admin/fee-schedule/streams`: every stream in catalogue order
    with the `MON-*` line that names it, `priced`/`scheduled`/`unpriced` said as such, what the rows in force cover,
    the launch counts, and each stream's rows by state. **Fee rows are written and deactivated here**
    (`permission.finance.manage`) — `POST`/`DELETE /admin/fee-schedule` had no console caller while production ships
    the table empty (q815). **Attribution** over 092a's route for a UTC-day window (default the last 30 days, `?from&to`,
    a bad window falls back and says so): coverage as a figure rounded _down_ (never "100.0%" over a gap), a `null`
    window a dash and a sentence, gaps per type and missing dimension; **revenue by partner** (`none` → "No partner").
  - **Monetization ▸ Dynamic Pricing** over 092c's routes, one plan at a time (`?planId`): the book with each row's
    state at the server's `now` (scheduled / in its window / ended) and End/Withdraw drawn exactly where
    `PriceBookService` accepts them; schedule a price (country, platform, intro, test variant, UTC instants — q817);
    a quote for any buyer and instant; price tests (create, start, end along `PRICE_TEST_TRANSITIONS`, sales per
    variant under `permission.analytics.view`, no rate — q800); parity; the tolerance row via `SettingsScreen`.
  - **Subscriptions ▸ Lifetime Plans**: the priced or live `lifetime` plans (store products as Apple non-consumable /
    Play one-time), the rules 092b put in the API, the plan builder preset to `lifetime`, and
    `billing.lifetime_refund_policy`. **Seeded placeholders are named apart**: `insertPlanDefaults` gives every
    unpriced draft the `lifetime` interval, so the first e2e run listed all twelve as lifetime plans.
  - **Plan builder**: carries 092f's `quantityRule` and `firstTimeFree` (a save is a full replace — ADR-125), starts a
    new plan on `monthly` (`'month'` is no interval), preselects the audience being viewed, and create/save now
    `revalidatePath` + `redirect` to the page they came from with a closed-list outcome (`refresh()` after a returned
    success left the list stale — seen in the browser). **Pre-existing bug found by the e2e**: a _new_ plan's intro
    offer, tax and store products started as `""` (`JSON.stringify('')` whenever `plan` was undefined), so every
    create was refused "expected object, received string" — the builder had never created a plan; `jsonDefault`.
    Update refusals now carry the `plan.` prefix the form draws errors on.
  - **Nav**: `TASK-092e` built; Monetization built with Revenue Streams and Dynamic Pricing on `permission.plan.read`
    (what their routes ask); the other seven children name their feature's task — Ad Auction & CPC TASK-095,
    Commissions & Rev-Share / Certified Partner Program / Data Licensing / Partnerships/Affiliates TASK-106, Virtual
    Goods TASK-102, White-label Brands TASK-107 (q816). Contracts: `RevenueBreakdownSchema` for
    `GET /admin/finance/revenue`, which no schema described.

  **Files.** `packages/contracts/src/commerce.ts`; `apps/admin/src/lib/{monetization-consoles,plan-form,nav}.ts`,
  `apps/admin/src/lib/server/monetization.ts`, `apps/admin/src/actions/{monetization,subscriptions}.actions.ts`,
  `apps/admin/src/components/{monetization/{price-forms,fee-row-forms}.tsx,subscriptions/plan-form.tsx,select-error.tsx}`,
  `apps/admin/src/app/(admin)/{monetization/{page,revenue-streams/page,dynamic-pricing/page}.tsx,
subscriptions/{lifetime-plans/page,plans/page}.tsx}`; `apps/admin/test/unit/{monetization-consoles.test.ts(new),
plan-form.test.tsx(new),nav.test.ts,api-plans.test.ts,server-boundary.test.ts}`;
  `apps/admin/e2e/{monetization.spec.ts(new),support/fixtures.ts}`; `docs/JEIGER_PRD.md` (q815–q817),
  `docs/jeiger-feature-map.md` §39; both task files.

  **Verification.**
  - **Playwright** `e2e/monetization.spec.ts` — **7/7 on Chromium and 7/7 on WebKit** against a live `api-core`
    (fresh build, 092b/c/f migrations applied as `jeiger_api`, `db:seed`), signed in as Finance/Billing: a lifetime
    plan created on Lifetime Plans (row `interval = lifetime`); a per-group (min 2), first-time-free organizer plan
    created, renamed and **still per-group and first-time-free in the stored row**; a quote by the plan's own fields
    (£49.99), a 2099 GB price scheduled, the same buyer quoted £39.99 by the book row _at 2099-06_, ended, withdrawn,
    `plan_prices` count 0; a price test refused for shares (key kept), then draft → running ("nothing sold yet") →
    ended with no control left; Revenue Streams' launch summary, a CA `ticket_fee` 2.50% row written (scheduled) and
    deactivated (`active = false`), an empty 2001 window drawn "—" + "nothing to attribute" + "No money moved"; the
    Read-only Auditor sees all three screens and no form; **link check** — every Monetization child and Lifetime
    Plans answers its own `h1`, each unbuilt child "Planned in <its task>". Teardown leaves 0 plans, fee rows and
    accounts.
  - Full admin suite (Chromium + WebKit, one run): Chromium's axe sweep and CSP sweep over **every console screen**
    pass with the new pages; the other Chromium failures were four `beforeAll` 429s (the 20-logins/minute bucket —
    all 14 of those tests pass on a rerun), `campaigns.spec` (needs api-worker + notification-worker, not running),
    the `a11y` `test.fail`, and `ai.spec:190` (strict mode on two AI-console paragraphs; no AI file is in this diff).
    WebKit's failures were the same 429s.
  - Live walk before the browser: each of the seven routes the console reads answered 200 and **parsed with its
    contracts schema** as a Finance/Billing account (streams: launch 13 unpriced; attribution 0.133 over 60 local
    rows; revenue by partner `["none"]`); a draft plan's quote 404 ("not sold to that buyer").
  - Unit: admin **35 files / 560** (monetization-consoles 28: window, coverage rounding, UTC instants, every form
    parsed by the API's schema, price-row controls swept against the service's two rules, tests against
    `PRICE_TEST_TRANSITIONS`, placeholders; plan-form 8: the rendered form's `FormData` round-trip keeps
    `quantityRule`/`firstTimeFree`, `monthly` default, a new plan's JSON fields empty, return hrefs). **Mutation
    checks**: `firstTimeFree` dropped from the reader → the round-trip test fails; the old JSON default restored → the
    new-plan test fails; both restored. Contracts 123 files / 2,622.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` (admin, contracts) ✓.
  - `pnpm outdated`: unchanged since TASK-092b (recorded holds, the Expo 57.0.x patch set).
  - No CLAUDE.md edit (mid-restructure in the working tree).
