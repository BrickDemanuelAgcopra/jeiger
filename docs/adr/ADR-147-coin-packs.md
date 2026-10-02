# ADR-147 — Coin packs: buying coins with money, and taking them back

- **Status:** Accepted
- **Date:** 2026-10-02
- **Task:** P102b · TASK-102b (split from TASK-102; 102a the economy, 102c clients, 102d consoles)
- **Refs:** PRD `RPS-8`, `MON-1`, `PAY-1`, `PAY-2`, §2 (non-goals) · PDD §9.4, §13 · feature map §13, §40 ·
  ADR-076 (consumable packs), ADR-086 (store billing), ADR-146 (the coin economy) ·
  `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` B1, B4, B5, C1, D1, D2 · PRD §12 q1015, q1017, q1019–q1021

## Context

ADR-146 built coins and left one door open: `COIN_WALLET`, for money purchases and their reversals.
This task opens it on two billing rails — Stripe on the web, App Store and Play on the phone — and has to
say what a refund does to coins somebody may already have spent. Checklist B5 asks exactly that and is
unanswered; the flag stays `disabled` until it is, so the code needs a default that is safe to reverse.

## Decision

### 1. Money buys coins, as fixed packs, and nothing else

A **coin pack** is a code and a fixed number of coins (`coin_packs`), priced per country with a global
fallback (`coin_pack_prices`) — the P68 consumables shape, because it is the same commercial object.
Items stay priced in coins: PDD §9.4's `price_money_json` is not built, so there is one path from a card
into the economy and one thing a reversal has to undo (q1019). A pack's code passes the item guard's two
vocabularies (no money words, no chance words) and holds no bonus roll: nothing about a purchase is
random (B1). Both tables ship empty; a pack is created off sale.

Every coin charge is a `transactions` row of **type and stream `virtual_goods`**, its fee resolved through
`FEE_ENGINE` — the `virtual_goods` `fee_schedule` row is the platform's share of each sale, as
`consumables` is for packs. `fee_schedule` has no per-pack key, so it cannot be the price itself.

### 2. The coins a charge bought are fixed beside it

`coin_pack_purchases` is one row per charge: the coins sold, `credited_at`, `revoked_coins` and
`unrecovered_coins`, with CHECKs that the two never exceed the pack and that nothing is taken back
from coins never given. It is commerce's table; the coins themselves are only ever reached through
`COIN_WALLET`, so commerce never reads `coin_ledger`.

### 3. Credit once, whichever door arrives first

Web: the age gate (`COIN_WALLET.eligibility`) is asked **before** the card, then the P68 order — ledger
row `pending`, PaymentIntent, and `payment_intent.succeeded` (or a synchronous success, or an uncited row
claimed by its metadata) calls `fulfil`. Phone: P78's decider asks the coin catalogue first for every
store consumable and records the charge as `virtual_goods`. Both end in `fulfil`, which locks the
purchase row, credits through `COIN_WALLET.credit` keyed `coin-pack:<transaction>` and stamps
`credited_at` — so eight racing deliveries credit once. A store sale is credited whatever the flag or
the age gate say now: the store took the money (q1021).

### 4. A reversal takes back what the money paid for, up to the balance

Every reversal door — the finance console's refund, a decided dispute, a store refund or revocation —
calls one method. For Stripe, `coinsToTakeBack(coins, amount, refunded)` is the reversed share **rounded
up** (property-tested: a full reversal is the whole pack, it only grows, and the coins kept are never more
than the money kept paid for); a `disputed` charge is undecided and changes nothing. A store revocation is
the whole pack. The wallet's `takeBack` takes `min(owed, balance)` under the account lock and the rest is
recorded as `unrecovered_coins`: the balance never goes negative, items already bought stay, and coins
earned later are not clawed back. Each take-back is keyed by what was settled before it, so a retried door
replays rather than repeats. A reversal recorded before the credit is applied as the credit is made.

This is **provisional** for B5 (q1020): it is the reversible, consumer-neutral choice — no self-service
refund of coins, nothing pursued beyond the balance — and counsel's answer may change it.

### 5. One store product means one thing

A store product id a plan, a consumable SKU or another pack already maps is refused at the write, in
both catalogues (`product_taken`), and a unique index per store backs the packs' half. The decider never
has to choose.

### 6. `GameModule` is global

`COIN_WALLET` lives in `modules/game`; importing `GameModule.forRoot` into `CommerceModule` would build
it twice. `GameModule` became `@Global()` for this one export — `CostShareModule`'s arrangement.

## Consequences

- Nothing can be bought: `virtual_goods` is `disabled`, no pack exists, and B5 is recorded as provisional.
- P102c draws `GET /me/coins/packs` (web, priced) and `GET /me/coins/store-packs` (phone, the store's
  price), and reads `kind: 'coins'` from `POST /me/store/purchases`.
- P102d builds the console over `/admin/coin-packs`; unrecovered coins are a finance figure to show there.
- A self-service coin refund, a negative balance or item claw-back are each a later decision (q1020).
