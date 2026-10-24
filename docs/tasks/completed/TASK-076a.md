- [x] TASK-076a · 2026-09-19 · PRD HOME-5, COL-2, PAY-3 (gifts), NOT-2 (gift triggers), MON-1, MON-2 (gift fees, gift commission), CFG-1 (gift limits), HOME-6 (gifts counter) · PDD §5.2 (`gifts` as built, `gift_transitions`), §12 (gift triggers), §13 Gifts (as built), §21 (five `gift.*` keys) · Feature map §6, §18, §39 · ADR-084 (new) · **PRD §12 q462–q473 (new)** · **Acceptance — `test/integration/gifts.integration.test.ts` 22/22 against PostgreSQL: a Stripe test purchase (FakeStripeGateway, the webhook's real `constructEvent` signature) recorded `pending` → activated once across a duplicate and a redelivered `payment_intent.succeeded` → redeemed → a Connect transfer of price − commission (2,250 of 2,500 at 10%) and a `payout` row (gross 2,500, fee 250, `commission_gift`, citing the transfer) recorded; breakage under `refund_sender` (refund row 2,650, charge `refunded`) and `retain` (no money moved, breakage 2,500 on Money ▸ Gifts totals); regional fee resolution (GB 8% → fee 200 / global fixed 150 / no country 150; commission GB 5% → transfer 2,375, unchanged by a later fee edit)** · Split from TASK-076 (overflow rule); TASK-076b (the four surfaces) follows.

  **Prompt:** P76 · **Commits** (on `p75-phase3-gate`): `d205b4a` deps, `85a8497` contracts, `7467877` API, and the docs/record commit.

  ### What was built
  - **Contracts** (`packages/contracts/src/gifts.ts`): `GIFT_STATUSES` + `GIFT_TRANSITIONS` (pending → active → redeemed | expired | refunded | disputed; disputed → active | charged_back), `GIFT_PAYOUT_STATUSES`, the recipient union (`user | email | phone | wishlist`, `.strict()` per kind), the redeem code (`redeemCodeFromBytes` — 60 bits → 12 Crockford characters, `normalizeRedeemCode` forgiving case/spaces/hyphens/confusables only, `formatRedeemCode`), the money (`giftChargeFor`, `giftPayoutFor`, `giftRefundAmount`, `breakageOutcome`), `maskGiftContact`, and the wire shapes for sender, recipient, business and admin. Config keys `gift.limits`, `gift.breakage_policy`, `gift.refund_rules`, `gift.dispute_report_reason`, `gift.expiry_sweep_cron`, `gift.expiry_sweep_batch_size`; domain event `gift.updated`; business permission `permission.gift.redeem` (module `gifts`: Owner, Administrator, Manager, Customer Service, Restaurant Host); the three `new.gift_*` templates given variables (and `new.gift_received` an `sms` channel).
  - **Migrations** `CreateGifts1789005700000` (the `gifts` table with per-kind recipient CHECKs, sealed contact pairs, fixed terms, unique `redeem_code_hash`, active ⇒ code + expiry + charge, payout ⇒ redeemed, not-to-self; the append-only `gift_transitions` log by trigger) and `GiftNotificationCopy1789005710000` (copy for the three templates, untouched rows only).
  - **`modules/commerce/gifts`**: `GiftCheckoutService` (quote; purchase: frozen/configured → recipient → price with `gift_fee` and `commission_gift` for the sender's region → payouts-enabled business → limits under a per-sender advisory lock → gift `pending` → ledger `gift` row `pending` → PaymentIntent; a ledger refusal abandons the gift), `GiftService` (activate once on payment; payment failed → cancelled; reveal rotates the code; redeem scoped to the business → payout by Connect transfer keyed `gift-payout:<id>`; retry payout (audited); sender cancel and admin refund (audited in the decision's transaction) through `RefundService` keyed `gift-refund:<id>`; expiry settled on every touch and by the sweep, the refusal raised after the settlement commits; dispute opened → hold + `TRUST_DETECTIONS` case, closed → reinstated or charged back), `GiftAnnouncer` (notices and events after commit, best-effort, the code only in email/SMS variables), `GiftViewsService`, `GiftStore`, the `gift-sweep` job + scheduler, `GiftDataRightsContributor` (erasure unlinks both ends and the log's actor), four controllers (`/gifts/quote`, `POST /gifts` `@Requires('gift.send')` + `Idempotency-Key`, `/me/gifts/*`, `/businesses/:businessId/gifts[/redeem]` `permission.gift.redeem` + invitation throttle, `/admin/gifts[/:id/refund|/payout]`).
  - **Seams**: `STRIPE_GATEWAY.createTransfer` (adapter + fake); `payment_intent.*` and `charge.dispute.*` handlers route gift rows; `WISHLIST_GIFTS` (content) answers a shared wishlist item's owner or nothing; `ProductGiftListener` + `ProductActionService.recordGift` count a paid gift on its product (`HOME-6`); `CONTACT_VAULT`/`PiiField` gain `gifts.recipient_email|phone` (and the vault's email/phone choice now reads the field's suffix); queue `gift` in `QUEUE_NAMES` and claimed by `api-worker` in `values.yaml` (snapshots regenerated).

  ### Found on the way
  - **A full-amount chargeback marks its charge `refunded`** (P26's dispute handler records the reversal `pending`, which `recordReversal` counts against the parent), so the handler's `disputed` and `succeeded` advances are refused. The gift logic follows the dispute events and is unaffected; recorded as q472 and on TASK-077.
  - An abandoned checkout would have counted against `openPerSender` for ever; open now means paid (active or disputed), and the daily count still includes pending.

  ### Files

  New: `packages/contracts/src/gifts.ts`, `packages/contracts/test/gifts.test.ts`, `apps/api/src/migrations/1789005700000-CreateGifts.ts`, `apps/api/src/migrations/1789005710000-GiftNotificationCopy.ts`, `apps/api/src/modules/commerce/gifts/{gift.entity,gift.store,gift.service,gift-checkout.service,gift-announcer,gift-views.service,gift.jobs,gift.dto,gifts.controller,gift-data-rights.contributor}.ts`, `apps/api/src/modules/content/collections/wishlist-gifts.{port,service}.ts`, `apps/api/src/modules/business/products/product-gift.listener.ts`, `apps/api/src/modules/notification/seed/gift-copy.ts`, `apps/api/test/integration/gifts.integration.test.ts`, `apps/api/test/modules/commerce/gifts.test.ts`, `docs/adr/ADR-084-gifts.md`.
  Changed: contracts `config-keys.ts`, `domain-events.ts`, `rbac.ts`, `notification-templates.ts`, `index.ts` (+ `notification-templates.test.ts`); api `commerce.module.ts`, `stripe.gateway.ts`, `stripe.client.ts`, `payment-intent.handler.ts`, `dispute.handler.ts`, `content.module.ts`, `business.module.ts`, `product-action.service.ts`, `contact-vault.port.ts`, `contact-vault.service.ts`, `pii-cipher.ts`, `notification-template-defaults.ts`, `entity-registry.ts`, `queue.constants.ts`, commerce `README.md`; tests `admin-routes.e2e`, `requires-sweep.e2e` (MeGiftsController `code`/`cancel` waived `self-service`), `openapi-surface.json` (12 new paths, nothing else), `check-catalogues.snapshot.json` (four gift catalogues), `commerce-fakes.ts`, four handler-constructor call sites, two notification tests, `product-actions.test.ts`; `infra/helm/jeiger/values.yaml` + both snapshots; `apps/web/package.json` + lockfile (isomorphic-dompurify 4.3.0); docs PRD §12, PDD §5.2/§13/§21, feature map §6/§18/§39, ADR README, CLAUDE.md (pattern), both task files.

  ### Verification (executed)

  ```
  $ pnpm -r outdated                 isomorphic-dompurify 4.2.0 → 4.3.0 (web) upgraded; the rest the held pins
  $ pnpm lint                        Tasks: 10 successful, 10 total
  $ pnpm typecheck                   Tasks: 13 successful, 13 total
  $ pnpm test                        Tasks: 13 successful, 13 total
                                     api 388 files / 7160 passed (1 skipped) · contracts 79 / 1619 · web 38 / 383
                                     admin 18 / 257 · business 8 / 189 · ui 15 / 286 · game 6 / 45 · config 3 / 67
  $ pnpm format:check                All matched files use Prettier code style!
  $ vitest --project integration gifts.integration.test.ts        22 passed (22)
  $ vitest --project integration gifts + wallet + commerce        62 passed ×3 consecutive runs (one earlier
                                     60 s timeout in the concurrent-limits case under the 3-suite batch; the two
                                     count queries in one transaction were made sequential; not reproduced since)
  $ vitest --project integration migrations + account-erasure + notification + products + config   77 passed (5 files)
  $ UPDATE_OPENAPI_SNAPSHOT=1 … test/contract      digest updated: the 12 gift paths only
  $ infra/helm/jeiger/verify.sh --update            lint ok; prod + staging snapshots gain queue-gift
  $ pnpm --filter api db:migrate (local)             applied CreateGifts1789005700000, GiftNotificationCopy1789005710000
  $ pnpm --filter api db:seed (local)                role_permissions for permission.gift.redeem: business.owner,
                                     business.administrator, business.manager, business.customer_service,
                                     business.restaurant_host, super_admin
  $ coverage, apps/api (unit + integration, run as two halves and merged — the one-shot
    `test:cov` was reaped for low memory once and failed on load-sensitive suites twice):
      unit  --maxWorkers=3, local stores up        388 files / 7160 passed
      integration, stores down                      46/49 files, 858/868; group, identity, trust
                                                    re-run alone → 104/105 (merged in)
      merged over 1,100 source files: statements 88.06 · branches 80.86 · functions 86.05 · lines 89.53
      gifts/: service 87.8/72.3, checkout 78.4/77.3, store 80.3/67.4, announcer 97.4/96.4,
      views 60.0/30.0, controller 43.8/50.0 (stmts/branches; the controller and views are
      TASK-076b's e2e surface)
  The one failure that survives a solo run — trust's "stops applying the moment it lapses" (900 ms
  expiry, 1,200 ms sleep, compared with Postgres now()) — fails without coverage too and touches no
  P76 code; it is clock skew between the Windows host and Docker's VM, not a regression.
  ```

  Not proven here: the real Stripe API (no test keys in this repository — the P26/P68 precedent; the live adapter suite does not cover transfers, which need a funded test balance and an onboarded account); the surfaces (TASK-076b).
