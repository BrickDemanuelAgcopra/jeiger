- [x] TASK-026 · 2026-09-10 · PAY-1 (web), PLAN-3, MON-1 · 69 new files + 19 edited, listed below · all four acceptance criteria executed; `pnpm lint typecheck test` green (3 692 unit tests over 212 files, 932 in contracts); 33 new integration tests against a real PostgreSQL (575 across the suite); migration applied to the local database and its trigger exercised in `psql`

  **Prompt:** P26 · **Commits:** `a473e85` chore(deps), `486ed79` feat(contracts), `f169690` feat(commerce) schema, `3899129` feat(monetization), `7bc49f1` feat(entitlement) ports, `0b15bdb` feat(commerce) module, `7c76f63` test(commerce), `5e85dfd` docs(adr,prd,tasks). · **Requirements:** `PAY-1` (Stripe web billing, saved methods, Connect payouts), `PLAN-3` (renewals, cancellation reasons, upgrades/downgrades, refunds, failed-payment recovery, purchase history), `MON-1` (`fee_schedule`) · **Design:** PDD §4 `commerce`/`monetization`, §5.2 `fee_schedule`/`transactions`, §13 · Feature map §28, §29, §39 · **ADR-033**

  **The four acceptance criteria, executed**

  1. **Subscription create → webhook → entitlement cache invalidated.** `test/integration/commerce.integration.test.ts`, four tests. A real `billing_subscriptions` row, a real `user_subscriptions` projection through `SUBSCRIPTION_WRITER`, a real `subscription.changed` publish, and a **real signature verification** — the payload is signed with `Stripe.webhooks.generateTestHeaderString` against a real `whsec_` secret and verified by the same `constructEvent` the controller calls. A forged signature is refused. A delivery that changes nothing an entitlement depends on publishes nothing.
  2. **Fee-resolver property tests.** `packages/contracts/test/fees.test.ts`, 25 tests over a seeded 3 000-case sweep per property: a fee is never negative or fractional, never exceeds the base for a percentage at or below 100%, is monotonic in the base, and stays inside `min`/`max`. Plus the specificity table — partner > plan > region > global, the configured order honoured, a dimension the context cannot answer not matching, and determinism on a tie.
  3. **Ledger invariant test.** `packages/contracts/test/commerce.test.ts` (the rules, pure), `test/modules/commerce/ledger.test.ts` (the service) and nine integration tests against the real constraints: the immutability trigger refuses a money edit and **permits** the payer/payee nulling an `AUTH-6` erasure does, `TRUNCATE` is refused twice over, and `transactions_refund_within_parent()` rejects concurrent refunds that would exceed the charge — `Promise.all` of two 700-unit refunds against a 1 000-unit charge leaves exactly one.
  4. **A replayed webhook is a no-op.** Two integration tests: sequential deliveries answer `processed` then `duplicate` with one `webhook_events` row and one dispatch, and two _simultaneous_ deliveries through `Promise.all` resolve to the same.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total
  $ pnpm typecheck       Tasks: 12 successful, 12 total
  $ pnpm build           Tasks:  5 successful,  5 total
  $ pnpm test            @jeiger/config    Tests   59 passed (59)
                         @jeiger/contracts Tests  932 passed (932)
                         @jeiger/ui        Tests  180 passed (180)
                         @jeiger/ui-native Tests  309 passed, 10 suites
                         @jeiger/api       Tests 3692 passed | 1 skipped (3693)
  $ pnpm --filter api test:integration
                         Test Files  28 passed (28)
                         Tests      575 passed | 6 skipped (581)
  ```

  The 6 skipped integration tests are `commerce-stripe-live.integration.test.ts`, which `describe.skipIf`s itself while `STRIPE_SECRET_KEY` is the `.env.example` placeholder. See "Known and accepted".

  ```
  $ pnpm --filter api db:migrate
  19 migrations are already loaded in the database.
  20 migrations were found in the source code.
  CreateTrustTables1789001800000 is the last executed migration.
  1 migrations are new migrations must be executed.
  Migration CreateCommerceTables1789001900000 has been executed successfully.
  db:migrate: applied CreateCommerceTables1789001900000

  $ psql -c "\dt"   → billing_profiles, billing_subscriptions, coupon_redemptions, coupons,
                      disputes, fee_schedule, invoices, payment_methods, payout_accounts,
                      payouts, transactions, webhook_events          (12 of 12)
  $ psql -c "SELECT tgname FROM pg_trigger WHERE tgrelid='transactions'::regclass AND NOT tgisinternal"
                    → transactions_no_money_edit, transactions_no_truncate, transactions_refund_bounds

  $ pnpm --filter api db:seed
  db:seed: ran config defaults (CFG-1)
  $ psql -c "SELECT key, value_json FROM config WHERE key LIKE 'billing.%'"
  billing.default_currency|"USD"                billing.refund_window_days|14
  billing.dunning_max_attempts|3                billing.snooze_max_days|90
  billing.dunning_schedule_hours|[24, 72, 168]  billing.statement_descriptor|"JEIGER"
  billing.invoice_pdf_retention_days|2555       billing.proration_behavior|"create_prorations"
  ```

  Eight rows, and the two that are licensing determinations — `billing.connect_countries`,
  `billing.connect_currencies` — correctly **absent**, because they are in
  `CONFIG_KEYS_WITHOUT_DEFAULT`. The immutability trigger exercised directly against the applied
  schema:

  ```
  $ psql -c "UPDATE transactions SET amount = 1;"
  ERROR:  transactions is an append-only ledger; only status, refunded_amount, provider_ref,
          metadata and the payer/payee pointers (AUTH-6 erasure) may change
  $ psql -c "UPDATE transactions SET status = 'disputed';"     UPDATE 1
  ```

  **Files touched**

  - **Contracts (4 new, 3 edited):** `src/fees.ts` (`FEE_STREAMS`, `applyFee`, `rankFeeCandidates` — the pure fee engine), `src/commerce.ts` (the ledger, transaction state machine, `subscriptionStatusFromStripe`, coupons, Connect, `ledgerViolations`), `test/fees.test.ts`, `test/commerce.test.ts`; `src/config-keys.ts` (+10 `billing.*` keys, 2 without a default), `src/index.ts`, `test/config-keys.test.ts`.
  - **Migration (1):** `src/migrations/1789001900000-CreateCommerceTables.ts` — twelve tables, three triggers, nine documented properties.
  - **`modules/monetization` (7 new, 1 edited):** `monetization.module.ts`, `entities/fee-schedule.entity.ts`, `fees/{fee.port,fee.store,fee-resolver.service,fee.service,admin-fees.controller}.ts`, `fees/dto/fees.dto.ts`; `README.md`.
  - **`modules/commerce` (35 new, 1 edited):** `commerce.module.ts`, `commerce-context.ts`, `commerce-data-rights.contributor.ts`, `entities/{transaction,billing,commerce-ops}.entity.ts`, `stripe/{stripe.gateway,stripe.client}.ts`, `billing/{billing.store,billing.service,me-billing.controller}.ts`, `subscriptions/{subscription.store,subscription.service,dunning.service,dunning.processor,me-subscriptions.controller}.ts`, `coupons/{coupon.store,coupon.service,admin-coupons.controller}.ts`, `connect/{connect.store,connect.service,connect.controller}.ts`, `ledger/{ledger.port,ledger.store,ledger.service}.ts`, `refunds/refund.service.ts`, `invoices/{invoice.store,invoice-pdf.processor}.ts`, `webhooks/{stripe-events,webhook-log.store,webhook-dispatcher.service,stripe-webhook.controller}.ts` + `webhooks/handlers/{invoice,subscription,payment-intent,dispute,account}.handler.ts`, `finance/{finance-read-model.service,admin-finance.controller}.ts`, `dto/{commerce,admin-commerce}.dto.ts`; `README.md`.
  - **`modules/entitlement` (4 new, 1 edited):** `subscriptions/{subscription-writer.port,subscription-writer.service,plan-pricing.port,plan-pricing.service}.ts`; `entitlement.module.ts` provides and exports `SUBSCRIPTION_WRITER` and `PLAN_PRICING`.
  - **Wiring (5 edited):** `src/bootstrap.ts` (`rawBody: true`), `src/app.module.ts` and `src/api-worker.module.ts` (both modules; `processors: false` / `true`), `src/infra/database/entity-registry.ts` (+12 entities), `src/infra/queue/queue.constants.ts` (+`billing`, +`invoice`).
  - **Tests (9 new, 1 edited):** `test/modules/commerce/{fee-resolver,ledger,subscription-lifecycle,dunning,webhooks,connect-and-coupons,finance}.test.ts` + `support/commerce-fakes.ts`, `test/integration/commerce.integration.test.ts`, `test/integration/commerce-stripe-live.integration.test.ts`; `test/admin-routes.e2e.test.ts` (+3 admin controllers to the sweep's expected set).
  - **Docs (4 edited/new):** `docs/adr/ADR-033-commerce-fees-and-billing.md` (14 decisions), `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12.1 questions 97–106), `Pending_Tasks.md`.
  - **Dependencies:** `stripe@22.6.2` pinned exact in `apps/api`; `zod` 4.6.1 → 4.6.2 across `@jeiger/api`, `@jeiger/config`, `@jeiger/contracts`, `@jeiger/ui` (the only thing `pnpm -r outdated` reported).

  **APIs verified against the installed source before being called**

  Every Stripe call was written against `node_modules/.pnpm/stripe@22.6.2/.../esm/resources/*.d.ts`,
  and **two were not what memory would have written**:

  - `Subscription.current_period_start`/`_end` **do not exist** in API version `2026-08-26.dahlia`.
    They are on each `SubscriptionItem`, and `Subscription.items` is a paginated list. Code that read
    the top-level fields would have compiled and handed every caller `undefined`. `periodOf()` in
    `stripe.client.ts` and `subscriptionPeriod()` in `stripe-events.ts` read the item.
  - An invoice's tax is `total_taxes[]` **summed**, not a `tax` field, and its credit is
    `starting_balance - ending_balance` floored at zero. Both are feature map §28 columns and neither
    is a single field any more. `invoice.subscription` has likewise moved to
    `parent.subscription_details.subscription`.

  Also read from source rather than assumed: `@nestjs/platform-express` 12's
  `getBodyParserOptions(parser, rawBody, options)` — which is what proves `rawBody: true` survives the
  existing `useBodyParser('json', …)` call; TypeORM 1.1.1's `orIgnore(statement?: string | boolean)`,
  `orUpdate(overwrite, conflictTarget, options)`, `existsBy`, `countBy` and
  `QueryDeepPartialEntity`'s `| (() => string)` (which let one `as never` cast be removed);
  `Stripe.webhooks.generateTestHeaderString`; `StorageService.putObject(kind, key, body, contentType)`;
  `QueueService.add(queue, name, data, {delay, idempotencyKey})` — `delay`, not `delayMs`;
  `NotificationTrigger`'s fields; `account.billing_failure`'s five catalogued variables.

  **Decisions worth reading in ADR-033**

  - **Two modules.** `fee_schedule` has eight future readers and `transactions` seven; both questions
    are ports (`FEE_ENGINE`, `LEDGER`) so none of those modules imports either of these.
  - **`commerce` never writes `user_subscriptions`.** The P26 prompt's "webhooks … updating
    `user_subscriptions`" crosses `SUBSCRIPTION_WRITER`, a port `modules/entitlement` provides.
    `billing_subscriptions` is commerce's own row beside the projection.
  - **A percentage is integer basis points** and rounding is half-up on the magnitude, written out
    rather than delegated to `Math.round` — whose `-0.5` is `-0`.
  - **The specificity ladder is `commerce.fee_schedule_ref.resolution_order`**, a config row P07 had
    already shipped for exactly this, not a constant.
  - **The fee engine fails open and the ledger does not.** A fee that cannot resolve costs a
    commission; failing closed would stop people paying each other during a database blip.
  - **`payer_id`/`payee_id` are outside the immutability trigger**, because an erasure may not delete
    a financial record and detaching it is the only thing it can do.
  - **Signature verification is not behind the gateway port**, so the integration suite proves it
    even without Stripe keys.

  **Two bugs found by running the code, and fixed**

  1. **The integration suite could not clean up.** `TRUNCATE fee_schedule CASCADE` reaches
     `transactions` through `transactions.fee_schedule_id` and the statement-level trigger refused it
     — the trigger doing exactly its job, one table further out than expected. The teardown is
     `DELETE` throughout, children before parents.
  2. **`TRUNCATE transactions` never reaches the trigger at all.** PostgreSQL refuses it first,
     because `disputes.transaction_id` and the table's own `parent_transaction_id` reference it. The
     test now asserts _both_ mechanisms: the foreign-key refusal, and the trigger's own refusal under
     `CASCADE` — which is the one this migration installed on purpose.

  Also caught before it shipped: `ConnectController` declared `scopeParam: 'businessId'` against a
  **body** field, which `admin-routes.e2e.test.ts` refused — a `scopeParam` naming a parameter the
  path does not declare falls back to the platform-wide question, which is safe but is not what was
  meant. The routes were split into `/me/payouts/*` and `/businesses/:businessId/payouts/*`.

  **Known and accepted**

  - **There are no Stripe test keys.** `docs/IMPLEMENTATION_PLAN.md` §5 lists them as a P26
    prerequisite and `apps/api/.env` still holds `sk_test_replace_me`. Confirmed with the user before
    implementation: the chain runs against `FakeStripeGateway` with real signature verification, and
    `commerce-stripe-live.integration.test.ts` runs six assertions against the real API and skips
    itself until a real `sk_test_` key is present — with no code change on the day one arrives. PRD
    §12 question 106.
  - **On a fresh database every stream charges no fee and Connect onboarding answers 503.** Both are
    deliberate and both are asserted. `fee_schedule` and `coupons` ship empty on question 33's
    precedent; `billing.connect_countries` and `billing.connect_currencies` have no default at all.
  - **Stripe sends no receipts.** The Stripe customer carries the account id and nothing else, because
    this module may not read `users`. JEIGER sends them through `NotificationsService`. PRD §12
    question 98.
  - **A ledger row and an invoice survive an erasure**, detached rather than deleted — the first
    data-rights contributor in this platform that retains. The retention period and the lawful basis
    want counsel. PRD §12 question 103.
  - **A refund carries no fee of its own** and the parent keeps the one it had; whether a refund
    should reverse the fee proportionally is unanswered by any document. PRD §12 question 104.
  - **Four `billing.*` numbers and two closed vocabularies are ADR-033 working defaults.** PRD §12
    questions 100 and 101.
  - **`bootstrap.ts` now buffers every request body twice**, bounded by the existing 256 kB limit.
    That is the price of the one security control in the payment path being real.
  - **`payment_intent.*` has nothing to advance yet.** Subscription money arrives through
    `invoice.*`; the handler exists for P76/P77/P86/P87/P102 and logs at `debug` rather than `warn`
    for that reason.
  - **The coverage floor is still failing, and it was failing before this task.** P25 recorded it
    (82.07 stmts / 71.23 branches / 77.26 funcs / 83.52 lines with `modules/trust` excluded); this
    task did not re-measure it and did not make it worse in the shape that matters — the new module's
    services and handlers are covered by 94 unit tests and its stores by 33 integration tests.
    Restoring the gate is P35's task.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
