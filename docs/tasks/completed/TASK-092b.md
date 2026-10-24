- [x] TASK-092b · 2026-09-26 · MON-3 · **Bundles and lifetime plans — API** (ADR-122, PRD §12 q790–q796).
  - **Duration catalogue** (`packages/contracts/src/plans.ts`): `PLAN_INTERVALS` gains `quarterly` and `semiannual`;
    `PLAN_DURATIONS` states each as `{ unit, count }` (Stripe `interval`/`interval_count`, `null` for lifetime);
    `planIntervalRenews`; `monthlyAmountOf` moved to contracts. The plan builder refuses a trial, intro offer or grace
    period on a lifetime plan, and (`PlanService`) an interval change across the lifetime boundary once anybody holds
    the plan (`409 interval_locked`, q795).
  - **A lifetime plan is one payment** (`lifetime-purchase.service.ts`): `POST /me/subscriptions` and plan changes
    refuse it (`409 one_off_plan`); `POST /me/lifetime-purchases` (Idempotency-Key) records a `pending`
    `subscription` ledger row (attributed; metadata `lifetime_plan_id`) before a PaymentIntent; `fulfil` on success
    makes one perpetual `billing_subscriptions` row keyed by the charge under an account-and-plan lock, projects it
    with `renews_at`/`ends_at` null, and refunds a second paid charge as `duplicate` (q793). A browser-confirmed
    intent stays `pending` through a declined card (q796). No coupon field (q790).
  - **Never renews**: migration `1789008600000-LifetimePlans` adds `perpetual`, `purchase_transaction_id` (unique, FK)
    and `billing_subscriptions_perpetual_check`, which refuses every renewal column on a perpetual row; it re-creates
    `plans_interval_check` in the watched `${list(PLAN_INTERVALS)}` form (check-catalogues snapshot updated). Dunning
    ignores a perpetual row; cancel/snooze/resume/change answer `409 not_renewing`.
  - **Refund policy**: `billing.lifetime_refund_policy` (region, `{ windowDays: 14, revokeOn: 'full_refund' }`, q791);
    `lifetimePurchaseEntitles` decides from the charge's ledger status and `reconcile` runs after the console refund,
    the new self-service `POST /me/subscriptions/:id/refund` and a dispute's close; a store refund ends it through
    `revoke`.
  - **Stores**: App Store `Non-Consumable` and Play one-time products mapped to a lifetime plan become the same perpetual
    row on `(store, store_original_id)`; Play's is acknowledged (new `PlayGatewayPort.acknowledgeProduct`), never
    consumed; an auto-renewable product mapped to a lifetime plan is `unknown_product` (q794).
  - Also: `subscriptionStreamOf` moved to contracts (two copies removed); the phone's `subscriptionSentence` says a
    lifetime plan is kept for good (it would have said "Ends at the end of this period"); `quarterly`/`semiannual`
    copy on the phone; `isomorphic-dompurify` 4.4.0 (web) and `ws` 8.22.0 (game) upgraded.

  **Files.** `packages/contracts/src/{plans,lifetime-plans,commerce,config-keys,revenue-attribution,index}.ts`,
  `packages/contracts/test/{lifetime-plans,plans}.test.ts`;
  `apps/api/src/migrations/1789008600000-LifetimePlans.ts`;
  `apps/api/src/modules/commerce/subscriptions/{lifetime-purchase.service,subscription.service,subscription.store,dunning.service,me-subscriptions.controller}.ts`,
  `commerce/{commerce.module,entities/billing.entity,dto/commerce.dto}.ts`,
  `commerce/store/{store-billing.service,play.gateway,store.dto}.ts`, `commerce/stripe/{stripe.client,stripe.gateway}.ts`,
  `commerce/webhooks/handlers/{payment-intent,dispute,invoice}.handler.ts`,
  `commerce/finance/{admin-finance.controller,finance-read-model.service}.ts`;
  `apps/api/src/modules/entitlement/plans/{plan.service,admin-plans.controller}.ts`;
  `apps/api/test/integration/{lifetime-plans(new),store-billing,commerce,ads,gifts,settlements,tickets,wallet}.integration.test.ts`;
  `apps/api/test/modules/commerce/{lifetime-plans(new),stripe.client,money-consoles,me-subscriptions.controller,billing-refunds-disputes,consumable-purchase,webhook-entry-and-archive,api-billing}.test.ts`;
  `apps/api/test/quality/check-catalogues.snapshot.json`; `apps/api/test/contract/openapi-surface.json`;
  `apps/mobile/src/lib/billing/copy.ts`, `apps/mobile/test/store-billing.test.ts`; `apps/web/package.json`,
  `apps/game/package.json`, `pnpm-lock.yaml`; `docs/adr/{ADR-122-bundles-and-lifetime-plans.md,README.md}`,
  `docs/JEIGER_PRD.md` (q790–q796), `docs/JEIGER_PDD.md` (§5.2, §13, §21), `docs/jeiger-feature-map.md` §39,
  `Pending_Tasks.md`.

  **Verification.**
  - **Acceptance — lifetime plan never renews**: `lifetime-plans.integration.test.ts` (13, every migration applied)
    constructs twelve renewal patches and PostgreSQL refuses each (`billing_subscriptions_perpetual_check`), runs
    dunning `onPaymentFailed`/`retry` (nothing queued or sent), cancel/snooze/resume/change (`not_renewing`) and the
    plan builder (`interval_locked`); walks the checkout (no `createSubscription` call), a declined card kept open,
    a doubled webhook (one row), a duplicate charge (refunded), the self-service window (open, closed by `0`, closed
    by age), partial refunds under both `revokeOn`, and a dispute opened (still entitled) then lost (ended). Every
    ledger row attributed (`expectEveryTransactionAttributed`). **Mutation check**: the keep-open branch disabled →
    its test fails; restored.
  - Store suite 20/20 (four new: Apple non-consumable granted once and replay-safe, Apple refund ends it, a lifetime
    product as an auto-renewable refused, Play one-time acknowledged not consumed, RTDN finds the same row, voided ends
    it).
  - Full `test:integration`: first run 67/73 files — five hand-listed suites lacked `StoreBilling` (the perpetual CHECK
    names `auto_renew`), fixed by adding it; the sixth (`services` constraint test) is the recorded clock-skew flake.
    The six re-run: 93/93. So 73/73 files.
  - **Live walk**: fresh `jeiger_p92b` database, real `pnpm db:migrate` applied `LifetimePlans1789008600000` after every
    earlier migration; psql: a `fortnightly` plan refused, `quarterly` accepted, a perpetual row's period end, retry,
    auto-renew, Stripe subscription and `past_due` each refused by the CHECK, `cancelled` accepted. No HTTP walk:
    this machine has no Stripe test key (q476), so `assertConfigured` would answer 503 before the lifetime path.
  - Unit: contracts 2,569+ green (new file 18); api 8,742 passed, 12 failed — 11 in the untracked
    `test/quality/claude-md.test.ts` (your in-progress restructure) and `ai/run-options.test.ts` (4999 vs 5000 ms under
    load, 4/4 green alone); OpenAPI digest regenerated (two operations). Mobile `store-billing` 17/17; web 669/669 alone
    (one load flake under turbo); game 49/49.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
  - `pnpm outdated`: `isomorphic-dompurify` and `ws` upgraded; the rest are the recorded holds (oxlint 1.85,
    rrule-temporal, socket.io, React 19.3/RN/Expo SDK set, unplugin-swc 2, ui jsdom) plus Expo 57.0.x patch releases,
    which need an `expo install --fix` pass and a device run — not in an API task.
  - No CLAUDE.md edit (the root file and `.claude/rules/` are mid-restructure in the working tree).
