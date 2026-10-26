- [x] TASK-194 · 2026-10-26 · PAY-1, PAY-3 · PRD §12 q1303 · `apps/api/src/modules/commerce/webhooks/stripe-webhook.controller.ts`, `apps/api/test/modules/commerce/webhook-entry-and-archive.test.ts` · **The Connect webhook route answers 503, not 500, while unconfigured.** Verification: prettier, lint and typecheck locally; the unit tests in the PR's CI run.

  - **Found:** TASK-191's V0 on prod (2026-10-26, v0.7.8): `POST https://api.jeiger.com/api/v1/webhooks/stripe/connect`
    answered **500** `internal_error` instead of the expected 503. api-core's log (request
    5b3be4fc-0c6c-4e8e-bce9-aef01261dd65): `TypeError: Configuration key "STRIPE_CONNECT_WEBHOOK_SECRET" does not exist`
    at `EnvService.get` ← `StripeWebhookController.stripeConnect`.
  - **Cause:** `stripeConnect` read an optional key with `EnvService.get`, which is `getOrThrow`. The unit test's
    fake `get` returned `undefined` instead of throwing, so the 503 test passed against a fake the real service
    does not match.
  - **Fix:** `apps/api/src/modules/commerce/webhooks/stripe-webhook.controller.ts` reads it with
    `EnvService.optional`. `apps/api/test/modules/commerce/webhook-entry-and-archive.test.ts`'s fake now throws on an
    unset key for `get`, as `getOrThrow` does, and has an `optional` that does not. Against the old controller, the
    existing "answers 503 while the Connect secret is unset" case now fails with that TypeError.
  - **Impact until it ships:** none on the money path. A 500 and a 503 both make Stripe retry, and after TASK-191's
    S2/S3 seal and A1 restart the key exists, so `get` returns it. Only V0's expectation (`route|stripe/connect|503`)
    differs.
  - **No other case:** `git grep -nE "env\.get\('[A-Z_]+'\) \?\?" -- apps/api/src` finds nothing else.
  - **Verification:** locally only format, lint and typecheck (owner ruling 2026-10-25): prettier clean;
    `turbo run typecheck lint --filter=@jeiger/api` 6/6 successful. Unit tests: the PR's CI run.
