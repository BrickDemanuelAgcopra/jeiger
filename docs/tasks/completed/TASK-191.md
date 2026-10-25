- [ ] TASK-191 · 2026-10-25 · HOME-3, HOME-5, PAY-1, PAY-3 · PRD §12 q1300, q1301, q1302, q1303, q475 (closed), q462 (second half answered) · **Stripe sandbox on prod: the code half (this PR, rides v0.7.8).** The task stays open in `Pending_Tasks.md` until the owner's live test (its acceptance) passes after the ops block `ops/task-191-stripe-sandbox-prod` runs.

  ### What changed
  1. **`seal-app-secrets.sh <env> --stripe`** (modelled on `--smtp-url`).
     - Four hidden prompts: `STRIPE_SECRET_KEY` (`^(sk|rk)_(test|live)_…`), `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` (`whsec_…`), `STRIPE_CONNECT_CLIENT_ID` (`ca_…`). A `pk_` key, a value in the wrong prompt, or the same `whsec_` twice is refused, and nothing is sealed.
     - Before any merge, every key of each committed file must equal the live SealedSecret's ciphertext (`kubectl get sealedsecret -o jsonpath`). Then `kubeseal --scope strict --merge-into` runs on copies, `--from-file` from the 0700 tempdir only. The three committed files are written last, after every check has passed.
     - The first three keys go into api-core, api-worker and notification-worker; the Connect secret goes into api-core only. Nothing is generated, so `GAME_SERVICE_TOKEN`, `NOTIFICATION_UNSUBSCRIBE_SECRET` and `pii.key` cannot move.
  2. **The publishable key (closes q475).**
     - Repository variables `STRIPE_PUBLISHABLE_KEY_PROD` and `STRIPE_PUBLISHABLE_KEY_STAGING`. They can't be `--env prod`: the matrix job declares no environment, and docs.github.com ("Deployments and environments") says "Variables stored in an environment are only available to workflow jobs that reference the environment".
     - `deploy.yml` passes them to `web-build-args.sh`, which bakes them into web-consumer and web-business and refuses anything not shaped `pk_(test|live)_…`.
     - `web.Dockerfile` declares the arg in **both** stages. The server half (`stripePublishableKey()`, `proxy.ts`'s CSP) reads it at request time, and the chart's ConfigMap carries only the four hostname values.
     - Found and fixed: `build-matrix.sh` called `web-build-args.sh` inside `printf "$(…)"`, so a refusal exited 0 and the image would have built without the key. The call is now its own assignment, and a test proves the matrix stops.
     - The owner's command, **before the v0.7.8 tag**: `gh variable set STRIPE_PUBLISHABLE_KEY_PROD` (it prompts for the value).
  3. **Stripe SDK.** `stripe` 22.6.2 → 23.0.1 (2026-10-22; its `cjs/apiVersion.js` is `2026-09-30.endive`), `apiVersion` `'2026-09-30.endive'`. `@stripe/stripe-js` 9.17.0 → 10.1.0 and `@stripe/react-stripe-js` 6.12.0 → 7.0.0 (7.0.0 peers `stripe-js >=10 <11`). All exact.
     - Breaking changes from the 23.0.0/23.0.1 changelog in the tarball, docs.stripe.com/changelog/endive, the stripe-js and react-stripe-js releases, and a diff of the 22.6.2 → 23.0.1 `.d.ts` files:
       - `apiVersion` is now the literal `'2026-09-30.endive'`. **Affects us; fixed.**
       - Removed `constructEventWithoutVerification` and the `ErrorType` export. Not used.
       - A `constructEvent` tolerance of `0` now skips the check. We pass none.
       - Truncated bodies now throw `StripeConnectionError`; our `call()` reaches the same generic branch.
       - Node 18 dropped. We run 24.
       - `payment_method_types` removed on PI/SI create, confirm and update. We use `automatic_payment_methods`.
       - `billing_cycle_anchor` retyped. Not used.
       - `Account.requirements.errors` now includes eventually-due items. We read only `currently_due`.
       - Stripe.js: Payment Request Button and Elements `paymentMethodTypes` removed. Neither is used.
       - AccountLinks, Transfers, Refunds, Disputes and `Webhooks.d.ts` are unchanged; no status enum changed.
       - Additive required fields: `PaymentIntent.payment_record` and `SubscriptionItem.current_trial`. Readers only, so nothing breaks.
     - Fixtures: `stripeEvent` envelopes now carry `api_version: '2026-09-30.endive'` and `livemode: false`. The handlers read only fields that endive leaves unchanged.
     - New `stripe-api-version.test.ts`: the pin equals `Stripe.API_VERSION` and the destination's version.
     - Lockfile side effect: the bump flipped pnpm's hidden hoist of `@types/react` to mobile's 19.2.18, which broke the web typecheck through Next's `styled-jsx` types. Fixed deterministically with `pnpm.packageExtensions`: `next` gets an optional `@types/react` peer, so each Next app links its own 19.3.0.
  4. **Webhooks (q1303).**
     - The prod destination's families match `webhook-dispatcher.service.ts`: `payment_intent.`, `charge.dispute.`, `invoice.` and `customer.subscription.` are handled; `radar.early_fraud_warning.` and `review.` are stored. Nothing is missing.
     - `account.updated` and `payout.*` of Express accounts arrive only at a _Connected accounts_ destination, which has its own `whsec_` (docs.stripe.com/connect/webhooks; docs.stripe.com/api/webhook_endpoints/create, `connect`).
     - "Check again" (`ConnectService.refresh`, a pull) covers onboarding, but not payouts being disabled later. Recommended and built: `POST /webhooks/stripe/connect`, verified with `STRIPE_CONNECT_WEBHOOK_SECRET` (optional; unset answers 503), excluded from OpenAPI like `/webhooks/stripe`.
     - `values.yaml`: api-core's `secretKeys` lists it (merged later, like `SMTP_URL`). `fleet-secrets.sh` has a rehearsal value.
  5. **D1 (q1301).** `SIGNED_OUT_AVAILABILITY.gift` → `'upgrade'`: shown unmarked, and the press goes to `/login?next=…` on the card's menu and the product page's bar.
     - Tests: `feed-availability.test.ts`, `product-actions.test.tsx`, and `feed.spec.ts` (visible, and leads to sign-in).
     - The phone has no signed-out sheet (its tabs redirect to sign-in), and its `SIGNED_OUT_AVAILABILITY` is unused, so nothing changed there.
  6. **Docs.** PRD §12 q1300–q1303 (q1302: decided, built in TASK-193), q462 and q475 follow-ups; feature map (signed-out row, Gift this row); PDD §13 Gifts; SECRETS.md (`--stripe`); RELEASE.md (the variables); Pending_Tasks (TASK-145 superseded; TASK-190..193).

  ### Evidence
  - **Acceptance evidence: the PR's CI run on the VPS runners** (owner ruling 2026-10-25: suites run on jeiger-ci / jeiger-ci-b, not locally). The operator records the run id in the verdict.
  - Local, before that ruling (supporting):
    - Stripe integration suites, one file per process: gifts 23/23, commerce 39/39, settlements 15/15, ads 24/24, partner-billing 9/9, public-api-billing 12/12, sdk-billing 12/12, data-licence-billing 12/12.
    - Unit: web 1,676, admin 1,052, business 914, contracts 3,719, ui 359, ui-native 452, mobile 744, config 76, game 50, all green.
    - api 12,956 passed. The remaining failures were fixed: the Connect route missing from the OpenAPI exclusion list, then 33/33 across the route tests. `admin-config.e2e` 500 vs 401 occurred only under full-suite load and passed 6/6 alone.
  - `--stripe` run end to end in `python:3.12-slim` with stub kubectl/kubeseal and a pty, on copies of prod's three manifests:
    - Header and every other key byte-identical. Removed/added: api-core 3/4, each worker 3/3. No plaintext in any file and no value in the output.
    - A rerun rotates exactly the Stripe lines.
    - Refused with every file unchanged: a `pk_` key, a secret key at the client-ID prompt, the same `whsec_` twice, a committed file differing from the cluster, a merge that altered `REDIS_URL`, and a kubeseal failure.
  - Mutations, each caught by `seal-app-secrets.test.ts`: dropping `--scope strict`, writing a committed file before the checks, and `--from-literal`.
  - `build-matrix.sh` with a real `helm`: with the key, only web-consumer@prod and web-business@prod carry it; unset, none does; `sk_live_…` makes the matrix exit 1 (exit 0 before the fix).
  - shellcheck 0.10 `-S warning` clean. `helm/verify.sh` OK. format:check, lint and typecheck clean (13/13).
  - **Not verified:** a real kubeseal merge, and Stripe deliveries to either route. Both are the ops block's V1.
