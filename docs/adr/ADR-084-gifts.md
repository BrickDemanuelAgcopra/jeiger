# ADR-084 — "Gift this": gifts, redemption, payouts, refunds and breakage

**Status** Accepted · 2026-09-19 · P76 · TASK-076a
**References** PRD `HOME-5`, `COL-2`, `PAY-3`, `NOT-2`, `MON-1`, `MON-2`, `CFG-1` · PDD §5.2 `gifts`,
§12 (gift triggers), §13 "Gifts", §21 `gift.expiry_days` · Feature map §6, §18, §39 · ADR-033
(commerce), ADR-054 (single-use credentials), ADR-076 (the wallet) · PRD §12 q462–q473

## Context

PDD §13 states the whole flow in one line — "PaymentIntent with gift fee → `gifts` row →
recipient notification with redeem code → business fulfilment marks redeemed → payout.
Unredeemed gifts follow breakage policy after `gift.expiry_days`." — and P26 had already laid
the rails it runs on: a `gift` transaction type, `transactions.gift_id`, the `gift_fee` and
`commission_gift` fee streams, the `gift_this` flag gating `gift.send`, three placeholder
templates. What the line leaves out is everything that decides whether money is safe: who is
paid, when, what a code is, what happens when nobody redeems, when a card is disputed, when a
transfer fails.

## Decisions

### 1. Gifts live in `modules/commerce`, and read everything else through ports

PDD §4 files gifts under commerce. The product and its business are `ProductService.getPublic`
and `BusinessService.get` (exported by the `@Global()` business module); a wishlist's owner is a
new narrow content port, `WISHLIST_GIFTS.giftTarget`, which answers `{ownerId, productId}` or
nothing — the same `null` for "private", "not a wishlist", "not that product" and "your own", so
it cannot be used to probe a list. An address or number is sealed through `CONTACT_VAULT` with
two new fields (`gifts.recipient_email`, `gifts.recipient_phone`); a block either way and an
account with no profile are the same 404.

### 2. Money goes to the platform, and only for a business that can be paid

The PaymentIntent is price + gift fee on the platform account; the business is paid on
redemption by Connect transfer. A business with no payouts-enabled Connect account cannot be
gifted (409 `business_not_payable`): holding money for a payee that may never exist is a
liability with no owner (q462).

Both fees resolve through `FEE_ENGINE` for the **sender's region** at purchase and are **stored on
the gift** with the commission's `fee_schedule` row — a fee edit between purchase and redemption
does not change the terms either party saw (q469). The `gift` ledger row is `stream gift_fee`,
`fee_amount` = the gift fee; the `payout` row is **gross** (amount = price, `fee_amount` =
commission, stream `commission_gift`, citing the net transfer), so revenue by stream is
answerable from the ledger alone (q470).

### 3. The code is a credential: 60 bits, hashed, shown once, rotated to reveal

12 Crockford base32 characters from `randomBytes(8)`; only the SHA-256 is stored, unique. It is
minted in the transaction that activates the gift and handed to the notification after commit.
Email and SMS carry it; push and inbox never do (ADR-054's rule), so an account recipient — whom
the engine reaches by push and inbox only (q247) — issues a fresh code from the gift page, which
retires the previous one (q468). A business redeems scoped to itself: another business's code is
the same 404 as no code. `normalizeRedeemCode` forgives case, spaces, hyphens and the Crockford
confusables and nothing else; the route sits in the invitation throttle bucket.

### 4. Two machines, and the decision before the money

`status` (`GIFT_TRANSITIONS`: pending → active → redeemed | expired | refunded | disputed;
disputed → active | charged_back) is what the recipient can still do; `payout_status` (none →
pending → paid | failed) is whether the business was paid. A redeemed gift whose transfer failed
is still redeemed. Every decision locks the row, re-reads, asks the table, writes the status and
an append-only `gift_transitions` row, **commits, then moves money and sends messages** — a
Stripe call inside a row lock holds a connection across a network round trip, and a rolled-back
decision must have moved nothing. The payout row is recorded `pending` before the transfer and
the transfer carries `gift-payout:<id>`, so a retry (the console's) reuses the row and cannot pay
twice; refunds go through `RefundService` keyed `gift-refund:<id>`.

### 5. Expiry is settled on every touch; the sweep is bookkeeping

Reveal, redeem and cancel each settle an overdue gift under the same lock, so an expired code can
never be redeemed whether or not the hourly `gift-sweep` ran. When a touch finds it expired, the
settlement **commits and the refusal is raised outside the transaction** (P58). Breakage is
`gift.breakage_policy`: `refund_sender` (default, consumer-protective, reversible — q464) or
`retain` (no money moves; `breakage_amount` recorded and totalled on Money ▸ Gifts).

### 6. Refunds, disputes and erasure

The sender may cancel an active gift under `gift.refund_rules` (q465); an administrator
(`permission.refund.issue`) may refund one, audited in the decision's transaction. A card
dispute holds an active gift and opens a Trust & Safety case through `TRUST_DETECTIONS` under
`gift.dispute_report_reason`; won reinstates, lost ends (q467). Erasure unlinks — sender,
recipient and the log's actor — and deletes nothing: a gift is part of a financial record.

### 7. Everything a gift says is after commit, best-effort, and ids-only on the bus

`GiftAnnouncer` triggers `new.gift_received` (or `new.wishlist_item_gifted`) and
`new.gift_redeemed`, and publishes `gift.updated` (`change: sent | cancelled | refunded | expired
| disputed | reinstated | charged_back`) and `gift.redeemed` — ids only. `modules/business`
counts a gift on its product when `change: 'sent'` arrives (`HOME-6`), so the counter is gifts
paid for, not sheets opened.

### 8. The surfaces (TASK-076b)

- **Web**: the card's Gift this, a shared Wishlist's "Gift this" and the phone all lead to one page,
  `/gifts/new`. It asks `can('gift.send')` before drawing anything, because the quote route is ungated.
  It words a refusal by its step, and draws Stripe Elements only where a publishable key exists (CSP
  widened for Stripe's three origins only then). The `Idempotency-Key` is minted when the person commits.
  `/gifts/received/:id` issues a code; `/gifts/sent` cancels.
- **Phone**: opens the web checkout in the system browser (q474). The gift and "Show code" are native.
- **Business**: **Gifts** under `permission.gift.redeem`, a redeem form and the list with each
  gift's payout. A code that is not this business's is the same sentence as a typo.
- **Admin**: **Money ▸ Gifts** under `permission.finance.manage`, with per-currency GMV and breakage.
  `permission.refund.issue` refunds and the finance permission retries a payout. The wire shape carries
  `refundTransactionId`, so a refund that never reached Stripe reads "not issued — retry" instead
  of "refund issued" (`giftAwaitsRefund`).

## Consequences

- A business must finish Connect onboarding before it can be gifted; the masonry does not yet
  hide Gift this for one that has not (q462).
- The acceptance runs against `FakeStripeGateway` with the webhook's real signature verification;
  the repository still has no Stripe test keys, and the live adapter test does not yet cover
  transfers (a test-mode transfer needs a funded balance and an onboarded account).
- A payout retry reuses `gift-payout:<id>`, which is what makes it safe against a transfer that succeeded
  at Stripe while the answer was lost — and also means a transfer Stripe _refused_ is refused again for the
  24 hours Stripe keeps an idempotency key's result. Retrying after that window, or after the business fixes
  its account, is the console's path; minting a new key per attempt would trade that wait for the chance of
  paying twice.
- Found on the way, recorded for P77: a full-amount chargeback marks its charge `refunded`, so the
  dispute handler's `disputed` / `succeeded` advances are refused (q472).
