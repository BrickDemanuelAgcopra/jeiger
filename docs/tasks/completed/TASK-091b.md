- [x] TASK-091b · 2026-09-26 · PRD MON-3, MON-1 · Feature map §39 ("overage pricing, invoicing, usage dashboards,
      abuse controls") · PDD §4, §5.1, §14, §21 · ADR-119 · Public API — invoicing, `past_due`, abuse detection,
      usage alerts.

  **What was built.**
  - **Invoices** (`api_invoices`): one per **closed** application-month, raised hourly (`public_api.billing_cron`)
    under the application's billing advisory lock, `ON CONFLICT DO NOTHING` on `(application_id, month)`, with a
    foreign key to the closed month; terms fixed when raised (tier `price_minor` then, the rollup's priced overage,
    the payer). `apiInvoiceTerms` (contracts) + a CHECK make the total the sum; a free month is `nothing_due`. A
    month with no calls has no row and so no invoice (q758); a tier whose currency changed is refused loudly (q765).
  - **`API_BILLING`** (commerce): `hasSavedMethod`, `chargeSaved`, `checkout`, `refund`, `statusOf`; one
    `api_overage` ledger row on stream `api_overage` per attempt (q759), `jeiger_api_invoice` on the intent,
    `api.payment.updated` from the webhook (kept open through an on-session decline, claimable by metadata).
    `AdBillingService`'s charging code lifted into **`PlatformChargeService`**, which both ports now delegate to.
  - **Charging**: an attempt is claimed by one conditional update before commerce is asked; pending charges are
    reconciled from the ledger every run; an uncited attempt is re-charged after a day; a second payment for a
    paid invoice is refunded.
  - **`past_due`**: `api_applications.billing_status`, a column beside `status` (P76's two machines); a decline, no
    card or no billing member sets it; the gateway answers **402 `past_due`** after the suspension check; paid by
    hand (`POST …/developer/invoices/:id/pay`, `permission.billing.manage`, idempotency key); `current` again when
    the last failed invoice is paid; no automatic re-charge (q761).
  - **Billing member** (`api_billing_accounts`): `GET …/developer/billing` (`permission.developer.manage`), `PUT`
    (`permission.billing.manage`, re-asked in the service), `GET …/developer/invoices` (q760).
  - **Detection**: the guard counts rate-limited refusals and the interceptor cursor-paged lists as `signal:*`
    fields in the meter hash, flushed into `api_usage_signals_daily` (never billed); an hourly scan
    (`public_api.abuse_scan_cron`) asks `detectApiAbuse` for today and yesterday, records a finding once per
    application/day/kind (`api_abuse_detections`) and files it through `TRUST_DETECTIONS` about the business
    (`public_api.abuse_report_reason`); `public_api.abuse_thresholds` has **no default** (q762); a grep test keeps
    `abuse/` free of any enforcement path.
  - **Usage alerts**: after each open-month rollup, `apiUsageAlertsDue` over `public_api.usage_alert_percents`
    (`[80, 100]`), recorded once (`api_usage_alerts`), one message for the highest (q763); templates
    `business.api_payment_failed` and `business.api_usage_alert` with copy and **no deep link** (q541).
  - **Console reads**: `GET /admin/api/invoices`, `GET /admin/api/detections` (`permission.api.read`) for TASK-091d.
  - **`AUTH-6`**: erasure clears the person as billing member and detaches them from past invoices; export lists both.
  - **Also**: `test/modules/social/support/forum-fakes.ts` — the forum fake's clock was pinned to 2026-09-25 while
    `ForumService` measures "the last day" from `Date.now()`, so the daily-allowance test started failing today; the
    fake's clock now starts an hour before the real one (a date time-bomb from P88b, not a regression).

  **Files.** `packages/contracts/src/{public-api.ts,config-keys.ts,domain-events.ts,notification-templates.ts}`,
  `packages/contracts/test/{public-api-billing.test.ts,config-keys.test.ts,notification-templates.test.ts}`;
  migrations `1789008300000-PublicApiBilling`, `1789008310000-PublicApiNotificationCopy`;
  `apps/api/src/modules/commerce/{ad-billing/platform-charge.service.ts,ad-billing/ad-billing.service.ts,
api-billing/*,commerce.module.ts,webhooks/handlers/payment-intent.handler.ts,README.md}`;
  `apps/api/src/modules/monetization/public-api/{billing/*,abuse/*,usage/usage-alert.service.ts,
usage/{meter,usage-rollup}.service.ts,gateway/{api-key.guard,api-caller.resolver}.ts,controllers/{developer-billing,
admin-api-billing}.controller.ts,public-api-billing.module.ts,public-api-{data,jobs}.module.ts,public-api.module.ts,
public-api.{constants,dto,errors,store,types,views}.ts,public-api-data-rights.contributor.ts,README.md}`;
  `apps/api/src/modules/notification/seed/{public-api-copy.ts,notification-template-defaults.ts}`; tests
  `test/modules/monetization/public-api/{billing,abuse-and-alerts}.test.ts` + `support/billing-fakes.ts`, gateway and
  usage tests extended, `test/modules/commerce/api-billing.test.ts`, `test/integration/public-api-billing.integration.test.ts`,
  handler constructors in six commerce/ads/gifts/settlements/wallet tests, `test/admin-routes.e2e.test.ts`,
  `test/contract/openapi-surface.json`, `test/quality/check-catalogues.snapshot.json`,
  `test/modules/notification/seed-and-dto.test.ts`, `test/modules/social/support/forum-fakes.ts`; docs ADR-119, PRD §12
  q758–q765, PDD §4/§5.1/§14(public API)/§21, feature map §39, ADR index, `Pending_Tasks.md` (091b done; 091d and 093
  told about the new routes).

  **Verification.**
  - `pnpm format:check` ✓ · `pnpm lint` ✓ · `pnpm typecheck` ✓ (13/13).
  - `pnpm turbo run test --concurrency=1 --continue`: api **8,670 passed, 1 skipped, 11 failed** — all 11 in the
    untracked `test/quality/claude-md.test.ts` (the user's in-progress CLAUDE.md restructure, as at P91a); contracts
    2,527, config 68, game 49, ui 302, business 303, web 662, admin 433, ui-native and mobile — all passed.
  - Acceptance — **an invoice charged in Stripe test mode**: `public-api-billing.integration.test.ts` (every
    migration, real ledger, real `fee_schedule` row, `FakeStripeGateway`, signature-verified webhook) charges a closed
    month (2,500 tier + 4 × 1 overage = 2,504) as one `api_overage` row and raises nothing on a rerun. **No real Stripe
    test charge was made**: `apps/api/.env` holds `sk_test_replace_me` (q476), so the live-vendor file still skips.
    **`past_due` blocks calls**: a declined card → `failed` + `past_due` + the notice; the resolver refuses the same
    key with `past_due`; paid by hand through the signed `payment_intent.succeeded` → `paid`, `current`, the key works.
    **A detection files once**: three metered refusals flushed, threshold set to 3 → one finding, one case; two more
    scans after another refusal file nothing. Integration 9/9 (plus `public-api.integration.test.ts` 6/6).
  - Mutation checks: the resolver's `past_due` gate removed → 1 failure; the scan filing an already-recorded
    finding → 2 failures; the attempt claim ignored → 1 failure. All restored.
  - Sweeps: `admin-routes` (new controller listed), `requires-sweep`, `route-shadowing`, `public-routes`,
    `composition-roots`, `check-catalogues` (four new catalogues snapshotted), OpenAPI digest regenerated, per-tier
    OpenAPI documents unchanged.
  - **Live walk** (`db:migrate` as `jeiger_api` applied the two migrations, `db:seed`, `dist/main.js` on :3001): a key
    for an application planted `past_due` → `402 {"code":"payment_required","details":{"reason":"past_due"}}`; set
    `current` → the next gate, `403 access_denied` (`denied: plan`), proving the order; `billing_status = 'overdue'`
    refused by `api_applications_billing_status_check`; the four new routes answer 401 unauthenticated where an unknown
    one answers 404. Walk rows removed and the process stopped. The billing and scan jobs were not run live — the
    integration suite runs the same services against the real schema.
