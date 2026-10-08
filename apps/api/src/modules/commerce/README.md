# `commerce` module

**PRD areas:** `PAY-1` (web, and mobile since P78), `PLAN-3`, `PAY-2`, `HOME-5`/`COL-2`/`PAY-3` (gifts), `CS-8`/`PAY-3` (settlements) · **Implemented by:** P26 · TASK-026, P68 · TASK-068 (the wallet), P76 · TASK-076a (gifts), P77 · TASK-077a (settlements), P78 · TASK-078 (store billing) · **Source of truth:** PDD §4, §13 · ADR-033, ADR-076, ADR-084, ADR-085, ADR-086

Stripe, billing profiles and saved methods, the subscription lifecycle, Stripe Connect Express, the
ledger, refunds, and the Super Admin finance console.

## What P26 opened, and what is still somebody else's

PDD §4 files six things here. Two are built:

| Built (P26)                            | Not yet                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| Stripe web billing (`PAY-1`)           | ~~App-store billing (`PAY-1` mobile)~~ — built by **P78** (`store/`, ADR-086)         |
| The subscription lifecycle (`PLAN-3`)  | ~~Coins (`RPS-8`)~~ — coin packs built by **P102b** (`coins/`, ADR-147)               |
| The ledger, refunds, disputes, payouts | ~~Gifts (`HOME-5`)~~ — built by **P76** (`gifts/`, ADR-084)                           |
| Connect Express onboarding             | ~~Settlements and the RPS-loser charge~~ — built by **P77** (`settlements/`, ADR-085) |

The **fee engine** is not here: `MON-1`'s `fee_schedule` is `modules/monetization`, because eight
modules read it and none of them should have to import this one.

## Five exports, and all are ports

| Export             | Asked by                                                                           | Answers                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LEDGER`           | gifts (P76), settlements (P77), tickets (P86b), boosts (P87), virtual goods (P102) | record this money movement, with its fee resolved and its invariants held; `findById` is how a module outside `commerce` learns what happened        |
| `STRIPE_GATEWAY`   | settlements (P77) for transfers                                                    | talk to Stripe through a narrow port                                                                                                                 |
| `WALLET`           | dating (P68) for SuperSwipes, Spotlights and Notes                                 | spend a consumable credit before the caller's write, release it after                                                                                |
| `AD_BILLING`       | ads (P79)                                                                          | charge an advertiser's billing member for a day of spend, sell a promotion, refund one                                                               |
| `API_BILLING`      | public API (P91b)                                                                  | charge an API billing member for a closed month, take a failed invoice by hand, refund a duplicate, read a charge's status                           |
| `PAYOUT_ACCOUNTS`  | rsvp (P86b) for ticket payouts                                                     | may this owner be paid, and to which Stripe account                                                                                                  |
| `DUES_BILLING`     | rsvp (P103a) for membership dues                                                   | renew a member's dues off-session on their saved card, take a period on-session, refund one — a `dues` row on `dues_fee` with the organizer as payee |
| `DONATION_BILLING` | rsvp (P103b) for fundraising                                                       | take a gift on-session (the donor's card in Elements), refund one — a `donation` row on `donation_fee` with the organizer as payee                   |

No store is exported and no service is. A module that wants to charge somebody records a ledger row
and calls the gateway; a module that wants to change a subscription does it over HTTP, because that
is where the enforcement, the coupon and the projection live.

**And it never imports one of them back.** `RSVP-4`'s tickets live in `modules/rsvp` (PDD §4, beside
the `rsvps` row a ticket buys), so the outcome of a ticket charge leaves here as a domain event —
`ticket.payment.updated`, published by `TicketPaymentAnnouncer` from the `payment_intent.*` and
`charge.dispute.*` handlers. That is `AdPaymentAnnouncer`'s arrangement (P79) and the only shape
that keeps the dependency one-directional. It is best-effort; the ticket module's own
`ticket-order-settle` job re-reads `LEDGER.findById`, which is the guarantee.

## The rules this module is built on

**1. `commerce` never writes `user_subscriptions`.** That table belongs to `modules/entitlement`.
P26 added two ports there — `SUBSCRIPTION_WRITER` (the projection) and `PLAN_PRICING` (what a plan
costs) — and the flow is one-directional: this module decides what the state is, that one decides
what it means for a capability. `billing_subscriptions` is commerce's own row beside the projection,
carrying the Stripe ids, the cancellation reason, the dunning counter and the snooze window that
`user_subscriptions` has no column for.

**2. Every state change writes two rows, always in this order.** `billing_subscriptions` first, then
the projection. A failure between them leaves the account entitled for at most
`entitlement.cache_ttl_seconds` and the next webhook re-projects; the other order would leave the
entitlement claiming something commerce has no record of, and nothing would correct it.

**3. No card data touches JEIGER.** The whole of the save-a-card flow is a SetupIntent client
secret. `BillingService.sync` reads a method's brand and last four _from Stripe_, never from a
request body — a client could otherwise describe a card it does not own.

**4. The ledger's money is immutable in the database.** A `BEFORE UPDATE` trigger refuses any change
to `type`, `amount`, `fee_amount`, `tax_amount`, `currency`, `stream`, `surface`, `provider`,
`parent_transaction_id` or `created_at`. `payer_id` and `payee_id` are deliberately outside that
list: an `AUTH-6` erasure may not delete a financial record, so detaching it is the only thing it can
do. A refund is a new row pointing at the old one, never an edit.

**5. A replayed webhook is a no-op, and the database says so.** `webhook_events (provider, event_id)`
is unique and the handler claims the delivery _before_ it dispatches, so two deliveries racing
resolve to one dispatch. A replay is recorded as `duplicate` rather than silently doing nothing.

**6. Signature verification is not behind the port.** It is a security control rather than an API
call, so `StripeWebhookController` calls `Stripe.webhooks.constructEvent` directly, in every
environment including the test one. Everything else Stripe does is behind `STRIPE_GATEWAY`, which is
what lets the integration suite run without the test keys this repository does not have.

## Layout

```
stripe/          stripe.gateway.ts (the port), stripe.client.ts (the real adapter)
billing/         billing profiles, saved methods, /me/billing
subscriptions/   the PLAN-3 lifecycle, dunning, /me/subscriptions
coupons/         validate then redeem, /admin/coupons
connect/         Express onboarding, /me/payouts and /businesses/:businessId/payouts
ledger/          LEDGER — every money movement
refunds/         a new row, never an edit
webhooks/        the claim, the dispatcher and five handlers
invoices/        Stripe's PDF, archived into the private bucket
finance/         MON-5's read models, /admin/finance; P77b's /admin/finance/transactions (?type=refund|payout)
                 and /admin/finance/disputes (with the charge's type) for Money ▸ Refunds, Payouts, Disputes
tickets/         P86b · RSVP-4: `TicketPaymentAnnouncer` alone — the feature is `modules/rsvp`'s (ADR-104)
dues/            P103a · RSVP-5: `DUES_BILLING` (PlatformChargeService told a payee and a fee) and
                 `DuesPaymentAnnouncer` (`dues.payment.updated`) — the feature is `modules/rsvp`'s (ADR-150)
donations/       P103b · RSVP-5: `DONATION_BILLING` (on-session only, payee and fee) and
                 `DonationPaymentAnnouncer` (`donation.payment.updated`) — the feature is `modules/rsvp`'s (ADR-151)
settlements/     P77 · CS-8, PAY-3: open on event.confirmed, charge at event.charge_at (saved card off-session, else a
                 pay link with retries, reminders and a window), venue payout after the event by Connect transfer net
                 of commission, deposits and cancellation refunds, dispute hold → T&S, /me/settlements /pay/:chargeId
                 /events/:id/settlement /businesses/:id/settlements /admin/settlements, the `settlement` queue
gifts/           P76 · HOME-5, COL-2: checkout (gift fee), activation on payment_intent.succeeded, redeem →
                 Connect transfer, cancel/refund, breakage sweep, dispute hold → T&S, /gifts /me/gifts
                 /businesses/:id/gifts /admin/gifts
store/           P78 · PAY-1 mobile: /me/store (products, account-token, purchases, restore), /webhooks/apple and
                 /webhooks/google, /admin/finance/store-parity; AppleSignedData (Apple's verifier, committed roots),
                 GooglePushVerifier (Pub/Sub OIDC), APP_STORE_GATEWAY and PLAY_GATEWAY, one StoreBillingService
wallet/          P68 · PAY-2: WALLET (spend/release/view), the lots/balances/append-only ledger store,
                 the SKU catalogue and regional prices (/admin/consumables), the Stripe pack purchase
                 (/me/wallet/purchases) credited on payment_intent.succeeded, the hourly wallet-sweep
```

## The wallet (P68, ADR-076)

- **One counter.** A weekly `dating.superswipe|spotlight|note` cell becomes a grant lot of its limit, expiring at
  the matrix's `resetsAt`, at the first wallet touch of the period; `QuotaService` never counts those keys.
- **Lots + snapshot + append-only ledger** under one per-account advisory lock; `walletViolations`
  (`@jeiger/contracts`) is the invariant, run over the rows by the integration suite. The ledger trigger refuses
  DELETE, TRUNCATE and every UPDATE but detaching `user_id`; erasure detaches lots and ledger, deletes the snapshot.
- **Every touch settles expiry first**; spends take the soonest expiry; a refusal after a settlement is raised
  outside the transaction. `wallet-sweep` (`wallet.expiry_sweep_cron`) is bookkeeping. The snapshot moves by
  UPDATE then INSERT — an `INSERT … ON CONFLICT` has its CHECK evaluated on the proposed row.
- **The catalogue ships empty.** A purchase records a pending `consumable` transaction before the PaymentIntent
  and is credited once on `payment_intent.succeeded` (`wallet_lots.transaction_id` unique).

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through `LEDGER` or `STRIPE_GATEWAY`,
  never through a repository and never by reading its eleven tables.
- Every product rule is a `billing.*` config row (PDD §21, ADR-033). The two that are licensing
  determinations — `billing.connect_countries`, `billing.connect_currencies` — ship with **no
  default**, so Connect onboarding answers 503 until an administrator sets them.
- Every admin route carries `@AdminOnly()` **and** names its permission; `test/admin-routes.e2e.test.ts`
  sweeps the shipped router to prove it.
- Every fee resolves through `FEE_ENGINE`. There is no amount in this module's code.

## Advertising payments (P79, ADR-087)

- **`AD_BILLING`** is how `modules/ads` takes money without reading a table: `chargeSaved` (a daily invoice,
  off-session on the billing member's default card; a decline is an outcome, never a throw), `checkout` (a
  promotion or a past-due invoice, on-session, with the client secret), `refund`, `hasSavedMethod`. The billing
  identity is a _person_ — the business's billing member — because every card here is (q501).
- **Rows**: `ad_spend` on stream `ad_cpc` and `boost` on stream `boost`, `fee_amount = amount` (advertising has no
  payee; q512), recorded `pending` before Stripe with `ad_reference` in the metadata.
- **The webhook** announces `ad.payment.updated` for both types with the intent's `jeiger_ad_reference`, and — the
  P77 pay-link rule — keeps an advertising row open through a browser-side decline, because the buyer may try
  another card on the same intent.
- **`API_BILLING`** (P91b, ADR-119) is `AD_BILLING`'s shape for the public API's monthly invoices:
  `chargeSaved`, `checkout` (pay-by-hand), `refund` (money for an invoice already paid), `hasSavedMethod` and
  `statusOf` (the billing run reconciles pending charges from the ledger). Rows are `api_overage` on stream
  `api_overage`, tier price and overage together (q759), with `api_invoice` in the metadata; the webhook announces
  `api.payment.updated` with the intent's `jeiger_api_invoice` and keeps an on-session row open through a decline.
  Both ports delegate to **`PlatformChargeService`** (`ad-billing/platform-charge.service.ts`), so the two platform
  sales keep one set of ledger, off-session and 3-D Secure rules.
- **`PARTNER_BILLING`** (P106b, ADR-163) is `API_BILLING`'s shape for the Certified Partner Program's monthly
  statements, on the same `PlatformChargeService`. Rows are `partner_statement` on stream `certified_membership`,
  membership and commission together (q1103), with `partner_statement` in the metadata; a statement that cites its
  membership's `fee_schedule` row passes it, so the ledger records the program as the row's `partner_id`. The webhook
  announces `partner.payment.updated` with the intent's `jeiger_partner_statement` and keeps an on-session row open
  through a decline.
- **`GIFT_FACTS`** (P106c, ADR-164) is read-only. It tells `monetization/affiliates` what a gift's purchase was worth
  (the product price), who sent it, when it was paid and whether the money has gone back. Money has gone back when
  the gift is refunded, charged back, or refunded at expiry; kept breakage counts as standing (`giftFactsOf`). The
  affiliates listener asks it on every `gift.updated`, so the event payload stays ids only.

## Store billing (P78, ADR-086)

- **One decider, state not events.** The phone's verify, a restore, Apple's Server Notifications v2 and Play's RTDN
  all end in `StoreBillingService.applySubscription`/`applyConsumable`. A subscription is re-derived from what the
  store says now; `store_state_at` refuses an older snapshot; `(store, store_original_id)` is one row whoever presents it.
- **Verification is not behind a port.** Apple's own `SignedDataVerifier` against `apps/api/assets/apple-roots`; the
  Pub/Sub push's OIDC token through `OAuth2Client`; a Play token is read back from the Developer API. The suites run
  both verifiers unmodified over keys they generate.
- **Ownership** is the account's `store_accounts.app_account_token`, signed back into the purchase (q491). Store
  subscriptions are managed at the store: cancel/snooze/resume/change answer `409 managed_by_store`.
- **Money**: each store charge one `transactions` row on `(provider, provider_ref)`, a sandbox one at zero (q493);
  a pack credited once and revoked on refund (`revoke`, q494); store-price parity recorded on every charge (q496).

## Settlements (P77, ADR-085)

- **Facts through ports, money here.** `COST_SHARE_SETTLEMENT` (costshare) answers a Confirmed event's final cost and
  parties; `VENUE_BOOKING_FACTS` (restaurant) whether the venue accepted. One `settlements` row per event, terms fixed at
  open; one `settlement_charges` row per paying party; an append-only `settlement_transitions` log.
- **Charge at `charge_due_at`**, carried by the job and re-checked under the lock: a saved card off-session (a
  `settlement` ledger row `pending` first, a new row per attempt), else — or on a decline — a pay link whose 256-bit token
  is rotated per ask and stored as SHA-256. Nobody is charged for an unpayable venue (`on_hold`). The sweep retries,
  reminds and closes the window (`unpaid`, not re-apportioned); stray money is refunded.
- **Commission out of the pot.** `commission_rps` / `commission_costshare` on each charge; a gross `payout` row with
  `commission_venue_booking` as its fee; the venue paid after the event for an accepted booking only.
- **Disputes hold** (ADR-009 q2) and file on the event; the ledger charge reads `disputed` and `closeDispute` settles it
  (q472). **Cancellation** refunds paid shares, keeping the deposit for a venue that accepted.

## Gifts (P76, ADR-084)

- **Money to the platform, only for a payable business.** Price + `gift_fee` on the PaymentIntent; the
  business is paid on redemption by Connect transfer of price − `commission_gift`, both fees resolved for the
  sender's region and fixed on the gift. No payouts-enabled Connect account → 409 `business_not_payable`.
- **The code is a credential.** 60 bits, SHA-256 stored (unique), sent by email/SMS only; "Show code" rotates it.
- **Decide, commit, then move money.** Lock → re-read → `GIFT_TRANSITIONS` → write + `gift_transitions` row
  (append-only) → commit → transfer/refund/announce. `gift-payout:<id>` / `gift-refund:<id>` make retries safe.
- **Expiry on every touch**; `gift-sweep` (`gift.expiry_sweep_cron`) is bookkeeping; a refusal after a
  settlement is raised outside the transaction. `gift.breakage_policy` refunds the sender unless set to `retain`.
- **Disputes** hold an active gift and file through `TRUST_DETECTIONS`; **erasure** unlinks, deletes nothing.
- **Suggestions (P84a, ADR-096).** `GET /gifts/suggestions?recipientUserId=` behind the `ai_gift_suggestions`
  flag (off). The model is shown products the platform already offers the _sender_ and, about the recipient,
  **only what is publicly readable**: `WISHLIST_GIFTS.publicWishlistProducts` — a method on content's port,
  because whether this sender may see that list is a collections rule — and the interest keys
  `PROFILE_ATTRIBUTES` calls public. It **picks by tag**, so an invented product is dropped; with nothing
  public the answer is `available: false` rather than a fallback about what the _sender_ likes. It answers
  rather than throwing, unlike the two event AI routes, because `gift.send` is a boolean and the guard
  spent nothing.

## Brand operators' rev-share (TASK-107i, ADR-171)

`brand-rev-share/` pays a white-label brand's operator its share of JEIGER's fee. The hourly
`brand-rev-share` job (`brand.rev_share_cron`) runs four idempotent steps:

1. **accrue** — every parentless brand row with a fee whose money arrived and that has no entry: the
   `brand_rev_share` row resolved by the brand, at the charge's own instant, capped at the fee; one entry
   per `transactions` row (`UNIQUE (transaction_id)`), a zero one when unpriced;
2. **reverse** — every settled refund or lost chargeback of an accrued charge, cumulatively rounded down,
   under the charge's advisory lock;
3. **decide** — ADR-167's `affiliatePayoutOf` per brand and currency under the brand's lock, for an
   active operator (`BRAND_OPERATORS`, `@Optional()`);
4. **pay** — the core's `payout` row, then a Connect transfer to the operator's business, both keyed
   `brand-payout:<id>`.

The reads and the console's retry leave through `BRAND_REV_SHARE`; `monetization/brands` serves them.
Both append-only tables carry row triggers only, because `TRUNCATE transactions … CASCADE` reaches them.
