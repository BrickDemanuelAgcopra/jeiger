# ADR-122 — Bundles and lifetime plans: a duration catalogue, a lifetime plan sold as one payment, and a perpetual row nothing can renew

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092b
- **Refs:** PRD `MON-3` ("lifetime plans"), `PLAN-1`, `PLAN-3`, `PAY-1` · feature map §39 ("Subscription bundles &
  lifetime plans": "weekly / monthly / 3-6-12-month / lifetime one-time"; "Duration catalog, lifetime plan
  (non-renewing, perpetual entitlement, refund policy), store-product mapping (Apple/Google SKUs)"), §29, §40 ·
  ADR-033 (subscriptions and the two-row rule), ADR-076 (the consumable checkout), ADR-085 (money arriving for
  something no longer open), ADR-086 (store billing), ADR-121 (revenue attribution) · PRD §12 q790–q796

## Context

`plans.interval` already held `lifetime` (P07), `recurringFor` already sent Stripe no `recurring` shape for it, and
`monthlyAmountOf` already counted it zero. Nothing could sell one: `SubscriptionService.subscribe` calls
`subscriptions.create`, which Stripe refuses on a price with no `recurring`, so the checkout failed at the provider;
`store-billing.service.ts` refused every Apple type but an auto-renewable subscription (and a consumable pack), and
Play's one-time products went only to the pack path. Nothing said what a lifetime purchase's row looks like, what
stops a later renewal, or what a refund does to it. §39 also asks for 3- and 6-month bundles, which the interval
catalogue could not express.

## Decision

### 1. A duration catalogue, not a bundle table

`PLAN_INTERVALS` gains `quarterly` and `semiannual`; `PLAN_DURATIONS` states each interval as `{ unit, count }` —
exactly Stripe's `recurring: { interval, interval_count }` — and `null` for `lifetime`; `monthlyAmountOf` moves to
contracts and reads it. A bundle is a plan billed for a longer period, so its matrix, upgrade path and store
mapping stay the plan's. `plans_interval_check` is re-created in the watched `${list(PLAN_INTERVALS)}` form
(`1789008600000-LifetimePlans`), so the next catalogue change fails `check-catalogues.test.ts` until it has a
migration (P75).

### 2. A lifetime plan is one payment

`POST /me/subscriptions` refuses a lifetime plan (`409 one_off_plan`), and `PATCH` refuses moving to one.
`POST /me/lifetime-purchases` (Idempotency-Key required) follows the consumable order (ADR-076): refuse a frozen
account; resolve the plan through `PLAN_PRICING` for the buyer's country (and refuse a plan that renews,
`recurring_plan`); refuse a plan the account already holds; record a **`subscription`** ledger row `pending` —
attributed like any sale (ADR-121: stream by the plan's audience, region, plan, surface) and marked
`lifetime_plan_id` in its metadata — **before** Stripe; then the PaymentIntent. A synchronous success fulfils at
once; otherwise `payment_intent.succeeded` does, and the metadata claim covers a webhook that beats the checkout.
A browser-confirmed intent stays `pending` through a declined card (the P77/P79 rule — `failed` is terminal and
would refuse the success a second card brings; q796). No coupon field (q790).

### 3. The purchase is a perpetual row the database will not renew

`fulfil` makes one `billing_subscriptions` row: `perpetual = true`, `purchase_transaction_id` = the charge (unique),
`status = 'active'`, no period end, `auto_renew = false`. It runs under an account-and-plan advisory lock, so a
redelivery finds the row and a **second paid charge** for a plan already held is refunded (`duplicate`) rather
than kept (q793). It projects with `renews_at` and `ends_at` both null.

`billing_subscriptions_perpetual_check` refuses, on a perpetual row, a period end, a trial, a grace window, a retry
date, a dunning attempt, a snooze, a Stripe subscription, auto-renewal and cancel-at-period-end, and admits only
`active`, `cancelled` and `expired`. That is the acceptance line — **a lifetime plan never renews** — as a database
rule: an invoice handler (which finds rows by Stripe subscription id, which a perpetual row cannot have), a store
notification, the dunning worker or any later sweep would each be refused by PostgreSQL. The code says so earlier
too: dunning ignores a perpetual row; cancel, snooze, resume and plan change answer `409 not_renewing`.

### 4. It ends only when its money is taken back

`lifetimePurchaseEntitles(ledgerStatus, policy)` is the rule: `succeeded` and `disputed` entitle (a won dispute
reinstates the charge, q472); `refunded` and `reversed` never do; `partially_refunded` per
`billing.lifetime_refund_policy.revokeOn`. `LifetimePurchaseService.reconcile(charge)` asks it and is called after
every door a reversal comes through — the finance console's refund, the self-service
`POST /me/subscriptions/:id/refund` (inside `windowDays`, region-scoped, `0` closing the door), and a dispute's
close. The statuses that end a plan are terminal in the ledger, so it only ever revokes, to `cancelled` with no
`cancel_reason` (that column is the subscriber's reason for leaving). A store refund or revocation ends it directly
(`revoke`): the store is the authority, and a sandbox purchase's zero-amount row has nothing to reverse. The policy
default is `{ windowDays: 14, revokeOn: 'full_refund' }` (q791). Buying a lifetime plan cancels no recurring
subscription (q792).

### 5. The stores

An App Store **non-consumable** and a Play **one-time product** whose id a lifetime plan names in
`store_products_json` become the same perpetual row, keyed by `(store, store_original_id)` — Apple's
`originalTransactionId`, Play's purchase token — so the phone's verify, a restore and a notification find one row;
the charge is one `subscription` row on `(provider, provider_ref)` as every store charge is. Play's product is
**acknowledged, never consumed** (consuming would let it be bought again and drop it from a restore). An
auto-renewable product mapped to a lifetime plan is refused `unknown_product` rather than given a period end. On
the wire a lifetime purchase is `kind: 'subscription'` with `currentPeriodEnd: null` (q794).

### 6. The plan builder

A lifetime plan may not carry a trial, an intro offer or a grace period (each means something only between two
payments), and once any account holds a plan its interval may not cross the lifetime boundary (`409
interval_locked`, q795).

## Consequences

- The acceptance is a constraint plus a suite: `lifetime-plans.integration.test.ts` constructs every renewal patch
  and watches PostgreSQL refuse it, runs dunning, cancel/snooze/resume/change and the plan builder against a
  perpetual row, and walks the checkout, a declined card, a duplicate charge, the self-service window, partial
  refunds under both policies and a dispute opened then lost; `store-billing.integration.test.ts` covers the two
  stores. The keep-open branch was mutation-checked.
- `subscriptionStreamOf` moved to contracts: `invoice.handler.ts` and `store-billing.service.ts` each held a copy,
  and this task would have written a third.
- `PaymentIntentWebhookHandler`, `DisputeWebhookHandler`, `StoreBillingService` and `AdminFinanceController` take
  `LifetimePurchaseService` as a required dependency — an absent fulfiller would lose a paid purchase silently.
- A perpetual row cites its charge by a `RESTRICT` foreign key, so a suite that resets its tables deletes
  `billing_subscriptions` before `transactions`.
- No surface sells a lifetime plan yet: the admin console is TASK-092e; the web checkout and the phone's purchase
  screen are future work.

## References

`packages/contracts/src/{plans,lifetime-plans,revenue-attribution,commerce,config-keys}.ts`;
`apps/api/src/modules/commerce/subscriptions/{lifetime-purchase.service,subscription.service,subscription.store,dunning.service,me-subscriptions.controller}.ts`;
`apps/api/src/modules/commerce/store/{store-billing.service,play.gateway}.ts`;
`apps/api/src/modules/commerce/webhooks/handlers/{payment-intent,dispute,invoice}.handler.ts`;
`apps/api/src/modules/entitlement/plans/plan.service.ts`; `apps/api/src/migrations/1789008600000-LifetimePlans.ts`.
