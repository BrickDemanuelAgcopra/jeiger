# ADR-086 — App Store and Google Play billing

**Status** Accepted · 2026-09-19 · P78 · TASK-078
**References** PRD `PAY-1` (mobile), `PLAN-1`, `PAY-2` · PDD §5.2 (`plans.store_products_json`,
`user_subscriptions.store`), §13 "Mobile billing", §15 "Payments", §17 (Commerce row) · ADR-033 (the
ledger, the two-row rule), ADR-076 (the wallet), ADR-081 (the phone's dating UI, q440) · PRD §12
q491–q499

## Context

PDD §13 states it in one sentence: "subscriptions and consumables purchased in-app use store SKUs mapped
in `plans.store_products`; receipts validated server-side; entitlements updated on webhook." P26 left
the seams for it — `plans.store_products_json`, `consumable_skus.store_products`, `webhook_events`
catalogued for `apple` and `google`, `PAYMENT_PROVIDERS` with both stores, `SUBSCRIPTION_WRITER`
accepting `store: 'apple' | 'google'` — and P73 left a sentence where the phone's "buy more" button
would go.

This repository has no Apple Developer or Play Console account (IMPLEMENTATION_PLAN §5 lists them as a
prerequisite of P78). Everything below is therefore built so that **the checks a forger would have to
beat run for real in the test suites**, and only the calls that need a vendor account are behind ports.

## Decisions

### 1. One decider, state rather than events, keyed on the store's own ids

Four doors lead to a store purchase — the phone's verify (`POST /me/store/purchases`), a restore
(`POST /me/store/restore`), Apple's Server Notifications v2 and Play's Real-time Developer Notifications —
and all four end in `StoreBillingService.applySubscription` or `applyConsumable`.

- A subscription is re-derived from what the store says **now** (Apple's signed transaction, renewal info
  and `status`; a fresh `purchases.subscriptionsv2.get` from Play) and never from the notification's type,
  so the order notifications arrive in does not matter. `billing_subscriptions.store_state_at` holds the
  signed instant of the snapshot last applied and an older one is skipped (`isStoreStateCurrent`).
- `billing_subscriptions` gains `store` and `store_original_id` (Apple's `originalTransactionId`, Play's
  purchase token), unique together: one row whoever presents the purchase. The P26 one-live-per-plan index
  narrows to `web` rows (q495). CHECKs pair each kind with its ids — no store id on a web row, no Stripe id
  on a store row.
- The two-row rule holds: `billing_subscriptions` under an advisory lock on the store id plus the row lock,
  commit, then `SubscriptionService.project` → `SUBSCRIPTION_WRITER` → `user_subscriptions` and
  `subscription.changed`. The projection runs on `unchanged` too, repairing one an earlier delivery failed
  to write.
- **Ownership** (q491): the account's `store_accounts.app_account_token` travels with every purchase and
  comes back signed; a token names the owner, a tokenless purchase is the first presenter's, and a
  notification nobody has presented is `ignored`. `ownerOf` is one function for all four doors.
- **Store rows are managed at the store**: `SubscriptionService` refuses cancel, snooze, resume and change
  of plan with `409 managed_by_store`, whose `store` names where (`storeManageUrl`).

### 2. Apple: the real `SignedDataVerifier`, never behind a port

`@apple/app-store-server-library` verifies the `x5c` chain to a trusted root, Apple's two certificate-policy
OIDs, the dates, the ES256 signature, then bundle id, app id and environment. `AppleSignedData` holds a
production verifier (only when `APPLE_APP_APPLE_ID` is set — the library refuses to build one without it)
and a sandbox one, tried in that order on `INVALID_ENVIRONMENT`. `Environment.XCODE`/`LOCAL_TESTING` are
never constructed: in the library they skip verification. Apple's public roots (G2, G3) are committed in
`apps/api/assets/apple-roots/` with their fingerprints and copied into the image. The App Store Server API
(`APP_STORE_GATEWAY`, `getAllSubscriptionStatuses`) is asked on the phone's verify for grace and retry,
and answers signed documents the same verifier checks; without `APPLE_API_*` the transaction alone decides.

The unit and integration suites build a real chain with those OIDs (`test/support/apple-signing.ts`,
`@peculiar/x509`) and hand its root to the unmodified verifier; a chain without either OID, from another
root, for another bundle, in the Xcode environment or altered after signing is refused.

### 3. Google: the push token is the authentication, the API is the verification

A Play purchase token is not signed data; `purchases.subscriptionsv2.get` and `purchases.products.get`
(`PLAY_GATEWAY`) are the verification, and nothing the phone or the RTDN message says is trusted beyond
the token to ask with. The RTDN push is Pub/Sub's HTTPS POST with an OIDC token: `GooglePushVerifier`
checks it with `OAuth2Client.verifySignedJwtWithCertsAsync` — signature against Google's keys, issuer,
the configured audience, expiry — and that it was minted for the configured service account
(`email` + `email_verified`). Unconfigured refuses every call. Play auto-refunds an unacknowledged purchase
after three days, so the server acknowledges a subscription and consumes a pack after recording it.

### 4. Money: every store charge is a ledger row; a sandbox one is zero (q493)

Each store transaction (Apple `transactionId`, Play order id) is one `transactions` row on
`(provider, provider_ref)` — `subscription` on the plan's audience stream or `consumable` on
`consumables`, priced through `FEE_ENGINE`, `succeeded`. A redelivery finds the row. A sandbox purchase
(`billing.store_sandbox_accepted`, default on — App Review buys in the sandbox against production) is a
zero-amount row with `environment: sandbox`, because no money moved and a pack needs a transaction to be
credited against. The store's commission is not a JEIGER fee and is not recorded as one.

### 5. Packs: credited once, revoked on refund

A pack's ledger row carries the P68 terms and `ConsumablePurchaseService.fulfil` credits it — once, on
`wallet_lots.transaction_id`. A store refund (Apple `REFUND`/`REVOKE`, Play voided purchase) records a
`refund` row for what is outstanding and `WalletService.revokePurchase` removes what is left of that lot
under the wallet lock — never below zero (q494). That is a new wallet reason, `revoke`, and the two
`wallet_ledger` CHECKs built from the catalogue are rewritten by `WalletRevokeReason` (the P75 rule).

### 6. Store-price parity is measured on every charge (q496)

The stores hold their own price lists. Each recorded charge compares what the store charged (Apple's
`price` in milliunits; Play's `recurringPrice`) with the catalogue's price for the buyer's region
(`storePriceParity`) and records `match`/`mismatch`/`unknown` in the ledger metadata and on
`jeiger_commerce_store_price_parity_total`; `GET /admin/finance/store-parity` lists mismatches. The phone
never shows a JEIGER price — only the store's localised `displayPrice`.

### 7. The phone: `expo-iap`, lazily, one session per account

Expo's in-app purchase guidance names RevenueCat and `expo-iap`; RevenueCat validates on its own servers,
so `expo-iap` (StoreKit 2, Play Billing). It is imported inside a `try` (a module that throws on import
crashes every Expo Router screen — P73), and a missing native module, a failed connection or a
`503 store_unavailable` all resolve to "no store here". One session per signed-in account holds the
account token and the only purchase listener; a different account closes the previous session first.
The server records a purchase **before** `finishTransaction`, and a pending one is never finished.
Settings ▸ Plans & purchases shows the plan held (with the store's manage link), the store's plans and
Restore purchases; `BuyMore` offers the store's packs. The fuller plan screen is TASK-094's.

## Consequences

- Entitlement follows the store without the phone: a notification with the account token applies the
  purchase even if the app never posts it.
- A webhook handler failure is a `failed` row and a 200 (the Stripe rule); state-based re-derivation means
  the next notification, verify or restore repairs it.
- Deploying store billing is configuration: the identifiers, the two mounted key files, the App Store
  Server Notifications URL (`/api/v1/webhooks/apple`) and a Pub/Sub push subscription to
  `/api/v1/webhooks/google` with an OIDC service account. Without them each store answers 503.
- Not proven here: a real sandbox purchase on a device and real store credentials — the suites prove the
  verification and the state machine with test keys and faked store APIs.
