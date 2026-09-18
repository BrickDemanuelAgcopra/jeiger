# ADR-076 — The consumables wallet, and Liked You, Notes, SuperSwipe, Spotlight and Discover over it

**Status** Accepted · 2026-09-18 · P68 · TASK-068
**References** PRD PAY-2 · DATE-5 · DATE-3 · PLAN-2 · AUTH-6 · NOT-2 · PDD §5.2 · §10 · §13 ("Ledger") · §21 ·
Feature map §15 rows 4, 6–9 · §28 (Consumables) · §29 ("SuperSwipes/wk, Spotlights/wk, Notes/wk … weekly
reset scheduler, credit expiry") · §32 ("SuperSwipe received") · §40 (Subscriptions ▸ Consumables) · ADR-021
(quotas; expiry as the absence of carry-over) · ADR-033 (the ledger) · ADR-073 (the candidate engine) ·
ADR-074 (swipes) · ADR-075 (matches) · PRD §12 q33, q388–q398

## Context

Three sources describe one mechanism from three sides. Feature map §29 prices "SuperSwipes/wk, Spotlights/wk,
Notes/wk" as **quota** cells of the entitlement matrix (`dating.superswipe`, `dating.spotlight`,
`dating.note` have been `quota`-kind keys since P14) and asks for a "weekly reset scheduler, credit expiry".
Feature map §28 sells **packs** of the same things — "SuperSwipes, Spotlights, Notes packs, credits,
wallet/ledger, expiry" — with a "consumables catalog, package manager, pricing, expiration" console. PDD §13
says "wallet/coins use an append-only ledger with balance snapshots". The P68 prompt names the tables:
`consumable_skus` (packs, regional pricing, expiry), `wallet_balances` and an append-only `wallet_ledger`.

The dating half is feature map §15: Liked You (blurred for Free, full for `dating.liked_you.full`, "Notes &
SuperSwipes prioritized, filters, instant match"), Notes ("pre-match message on photo/prompt, 150 chars,
weekly quota, purchasable, Review-Before-Send"), SuperSwipe ("star, notification, priority, weekly quota,
packs, expiry"), Spotlight ("visibility boost, duration, weekly credits, packs, expiry"; admin "boost engine,
multiplier") and Discover ("daily refresh (09:00), 4 Recommended for You, compatibility weights, like /
not-for-me / Note / SuperSwipe").

The collision to resolve: `QuotaService` already implements "a weekly allowance that expires" for any
`quota` key, and P66 established "do not write a second counter". But a Free account that bought a pack of
SuperSwipes must be able to spend it, which `@Requires('dating.superswipe')` refuses at the `plan` step.

## Decisions

### 1. The wallet is the one counter for consumables

`QuotaService` is **never incremented** for the three keys. A weekly allowance becomes a **grant lot** in the
wallet: on any wallet touch the service asks `can(<key>)` without consuming, and an allowed answer with a
finite `limit` opens one lot of that many credits expiring at the period end the matrix reports
(`resetsAt`), keyed `walletGrantKey(user, kind, resetsAt)` so a second grant for the period is a unique-key
no-op. So there is one counter (the lots), one reset semantics (the matrix's period, in
`quota.reset_timezone`, starting `quota.week_starts_on`) and one place a credit is spent from. An unlimited
cell spends nothing and writes nothing. `GET /me/can` for these keys therefore reports the full limit as
`remaining` — a client reads `/me/wallet` for what is left (q388).

### 2. Lots, a snapshot and an append-only ledger, under one advisory lock

`wallet_lots` (source `grant | purchase | adjustment`, `0 ≤ remaining ≤ quantity`, `grant_key` and
`transaction_id` unique), `wallet_balances` (`balance ≥ 0`), `wallet_ledger` (a row trigger refuses DELETE
and every UPDATE but detaching `user_id`; a statement trigger refuses TRUNCATE; the delta's sign is a CHECK of
its reason; `balance_after ≥ 0`). The invariant across them — **balance = Σ lot.remaining = Σ ledger.delta,
per lot the ledger sums to its remaining, the `balance_after` chain holds** — is `walletViolations` in
`@jeiger/contracts`, property-tested against a reference wallet and asserted over PostgreSQL's rows. Every
write takes `pg_advisory_xact_lock(hashtextextended('wallet:' || user, 0))` — per account, not per kind,
because the settlement that precedes every write touches every kind. The snapshot is moved by UPDATE then
INSERT: PostgreSQL checks `balance >= 0` on the row an `INSERT … ON CONFLICT` _proposes_, so the one-statement
upsert refused every debit (found by the integration suite).

### 3. Expiry is lazy and swept; spends take the soonest expiry

Every touch **settles** first — each lot past `expires_at` with credit left gets an `expire` row — so a
spend can never take an expired credit whatever the scheduler did. The `wallet-sweep` job
(`wallet.expiry_sweep_cron`, hourly) settles wallets nobody touches, which is bookkeeping (ADR-021's
argument). `spendOrder` is soonest expiry first, never-expiring last, then age, then id: a weekly grant is
spent before a pack, which is what makes a pack last. A refusal decided after a settlement is **returned and
raised outside the transaction**, or the rollback would undo the settlement (the P58/P67 rule; the unit suite
caught it).

### 4. `WALLET` is a port; spend before, release after; the route is waived `wallet`

`modules/dating` spends through commerce's `WALLET` (`spend`, `release`, `view`) — the like-quota shape:
the wallet commits in its own transaction before the caller's, the caller releases the receipt when its write
did not happen, and a second release of one receipt is a no-op. `spend` asks `can()`: a refusal at
`flag`/`geo`/`mode`/`role` refuses outright (**a pack does not buy past a regulator or Date Mode**), a
refusal at `plan`/`quota` only means there is no weekly grant. The three spending routes therefore carry no
`@Requires()` and the sweep gains a reason, **`wallet`**, which must be authenticated and must name `WALLET`
in its controller.

### 5. The catalogue ships empty; a purchase is credited when the money arrives, once

`consumable_skus` and `consumable_sku_prices` (one row per country plus at most one global row,
`NULLS NOT DISTINCT`) ship empty — PRD §12 q33's argument — and a SKU is created off sale; kind and quantity
never change. `POST /me/wallet/purchases` (waived `acquisition`, `@RequiresIdempotencyKey()`) quotes the
payer's country row else the global row else 404 `not_sold_here`, records the `consumable` transaction
**pending before Stripe** (fee via `FEE_ENGINE` on stream `consumables`, the sold terms in its metadata),
creates a PaymentIntent (a new, narrow gateway method, written against `stripe@22`'s types) and cites it.
`payment_intent.succeeded` advances the row and calls `fulfil`, idempotent on `wallet_lots.transaction_id`;
a webhook that beats the checkout to citing the intent claims the uncited row by the metadata JEIGER set. The
admin console is `/admin/consumables` (`permission.plan.read` / `.edit`, audited). No refund claw-back, no
per-account wallet view, no manual credit: no document names them (q397).

### 6. A SuperSwipe and a Note are likes with a signal

Each writes the pair's `dating_swipes` like — so P67 matches on it unchanged, the event published as
`dating.swiped {action: 'like', signal}` — and a `dating_like_signals` row (one per pair; a Note's text and
optional photo/prompt anchor, CHECKed). It spends its own credit and **no daily like**, and it is the like,
not an upgrade of one: a live plain like answers `already_liked` (q392). A Note is at most
`messaging.note_max_length` characters and passes `NoteReviewRegistry` — P71's Review Before You Send
registers there; nothing registered allows, the strictest answer wins, a contributor that throws blocks
(q398). A SuperSwipe sends `dating.superswipe_received` to the target, naming nobody (q396).

### 7. Liked You's shape is decided on the server

`can('dating.liked_you.full')`, peeked, picks `full` (ids, names, ages, distances, verification, what each
like carried, the basic filters, a cursor) or `blurred` (a count and, per like on the first page, only the
signal and the instant). **The blur is the absence of the facts**, not an image filter a client could
remove (q394). Notes and SuperSwipes share the first tier, newest first inside it (q393). The population is
live likes on the viewer the viewer has not answered, minus blocks (fail closed), missing profiles and
hidden Date-Mode-off accounts. Instant match is liking back through `POST /me/dating/swipes`. Behind the
`liked_you` flag, seeded off.

### 8. Spotlight is a window and a multiplier, both unset

One credit opens a `dating.spotlight_minutes` window; one used while another runs starts when it ends
(`spotlightWindow`, under the actor lock). While live, `rankCandidates` scores the person
`(1 + score) × dating.spotlight_multiplier` — the `1 +` is what lets a boost lift somebody out of a pool that
scores zero, which with the shipped weights is most of it. Both numbers are product decisions no document
states, so both are catalogued without a default and a Spotlight is refused 503 `unconfigured` **before** a
credit is spent (q390). The ranking treats an unreadable multiplier or window as no boost.

### 9. Discover is one stored set per person per Discover day

The day is `discoverDayOf` — the local date of the most recent `discover.refresh_time` in the region's
`locale.default_timezone`, DST-swept against the real zone reader. The set is drawn once from the feed's own
eligible pool (`CandidateEngine.recommend`), ranked by `discover.compatibility_weights` (every lever inert,
the ADR-073 argument — a seeded daily draw, q391) under `discover:<day>:<viewer>`, cut to
`discover.recommended_count`, and **stored** (`dating_discover_sets`, first write wins). A read draws a
missing set itself; the `dating-discover` job only warms today's for people who opened Discover within
`discover.precompute_lookback_days`, using the country recorded on their last set. Actions are the existing
routes; an acted-on person stays with `open: false`. Behind the `discover` flag, seeded off.

## Consequences

- A fresh deployment sells nothing, grants nothing (the matrix is empty) and boosts nobody (Spotlight is
  unconfigured); Liked You and Discover answer 403 `flag`. Each is one administrator decision away.
- Coins are not a kind: the RPS economy is P102's, behind `virtual_goods` and PDD §19 step 3 (q389).
- `wallet_ledger` and `transactions` are both append-only; an integration suite that resets them must disable
  their triggers for the reset, the only place any code may.

## Not decided here

Refund and chargeback claw-back of purchased credits, a per-account wallet console and manual adjustments
(q397); the Spotlight numbers (q390); the Discover weights (q391); store-product mapping and receipts (P78);
Review Before You Send itself (P71); the consumer screens (P72, P73).
