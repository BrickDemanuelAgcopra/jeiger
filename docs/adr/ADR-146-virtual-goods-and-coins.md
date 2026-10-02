# ADR-146 — Virtual goods and the coin economy (non-gambling)

- **Status:** Accepted
- **Date:** 2026-10-02
- **Task:** P102a · TASK-102a (split from TASK-102; 102b money purchases, 102c clients, 102d consoles)
- **Refs:** PRD `RPS-8`, §2 (non-goals: no cash prizes or wagering), §12.1 #6 (age 18) · PDD §4 (`game`),
  §9.4, §13 (ledger) · feature map §13, §39, §40 · ADR-009 · ADR-076 (the wallet) ·
  `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` · PRD §12 q337, q389, q1013–q1018

## Context

`RPS-8` asks for cosmetics earned or bought with coins, and the PRD's non-goals forbid anything that
makes the RPS game — which already decides who pays for a date — a gamble. Before this task there was a
client-side stub, a `virtual_goods` transaction type and fee stream nobody wrote, and a flag held off for
a legal checklist with no answers. The economy has to exist without answering that checklist in code,
and every non-gambling promise has to be a shape somebody can test rather than a sentence.

## Decision

### 1. The catalogue is cosmetic by construction

`virtual_goods` holds five kinds (`arena_theme`, `skin`, `animation`, `emote`, `badge`), each with a
`.strict()` assets schema — an asset key nobody draws is a key somebody could misuse (q1013). A SKU is
also the id the room and clients use, so it obeys the emote-id shape for every kind. A SKU and kind never
change once sold.

**The compliance guard** (`virtualGoodComplianceViolations`, `@jeiger/contracts`) refuses: a kind that is
not cosmetic; any word or asset key (tokenised, camelCase and snake_case split, whole words) from a
cash-out/transfer/wager vocabulary; any from a random-container vocabulary (a loot box); assets off their
kind's schema; a free default that is also sold or dropped. The catalogue rule adds that the active drop
rates sum to at most one. It runs on every administrator write (inside a catalogue advisory lock, so two
edits cannot together exceed one) **and again at the till**, so a row edited by hand is not sold.

### 2. Coins are the game module's own ledger, not a wallet kind

P68's wallet is lots that expire, granted by a plan's quota cells; coins are neither. So coins are
`coin_balances` (the snapshot) and the append-only `coin_ledger` — P68's trigger (UPDATE/DELETE/TRUNCATE
refused, only the erasure detach allowed), signs by reason, `balance_after ≥ 0` — written under one
per-account advisory lock (`coins:<user>`), with `coinLedgerViolations` as the invariant the integration
suite checks over real rows. **There is no `transfer` reason** and no port method names two accounts.
`COIN_WALLET` (`credit`, `balanceOf`) is the only door another module gets, for P102b's money purchases
and their reversals, idempotent on the caller's key.

A ledger id is read as text (a `bigint` loses precision in JavaScript), so **every `ORDER BY` names
`coin_ledger.id`**: a bare `id` binds to the text alias and sorts "10" before "9". The mutation run found it.

### 3. The one transfer is an item

A gift spends the sender's coins and inserts the recipient's inventory row (`gifted_by`) in the sender's
transaction; the recipient's `UNIQUE (user_id, item_id)` rolls the spend back if they already own it. The
recipient must pass the flag, the age gate and the block check, and every refusal is the same answer
(`recipient_ineligible`), so a sender learns nothing about anybody's age or blocks (q1018). An owned item
never moves.

### 4. The age gate is in the service, not an eligibility row

`eligibility_rules` ships empty, and an operator's omission must not sell coins to a minor. So the service
checks `ProfileAgeService.ageYearsOf` against `virtual_goods.min_age_years` (region-scoped, default 18,
schema minimum 18, and `max(value, 18)` again in code) on buying, gifting (both people), equipping,
earning and the room's read; an unknown age is refused (`age_unknown`), never assumed.

### 5. Earning is participation; randomness is never paid for

`rps.result` earns both players of a game decided by play the same coins (`virtual_goods.earn_rules`,
**no default**, so nothing is earned until somebody decides the amount — q1014), once per game and player
(the ledger key), under a UTC-day cap. A forfeit and the 50/50 fallback earn nothing. A free item may drop
by `drop_rate` on the same event (one cryptographic roll laid over the rates in SKU order; a duplicate drops
nothing). No route sells a random outcome.

### 6. The room reads cosmetics at join

The per-poll room view stays at the two reads P59/P84c budgeted; cosmetics change between games, so the
room asks `GET /internal/game/rooms/:gameId/cosmetics` when a seat joins or reconnects (single-flight;
a failure keeps the defaults) and copies `arenaSkin`, `skin`, `victoryAnimation` and `badge` onto
`RpsSeatState`. The emote list stays in the room — it is what the relay enforces, not something an
opponent needs — and an emote outside it is dropped. A player the flag is off for, or the gate refuses,
shows the defaults (q1016).

## Consequences

- The economy is complete and unreachable: `virtual_goods` is `disabled`, `earn_rules` is unset, and no
  coin can be bought until P102b, which must answer checklist B5 (q1017) before it ships.
- P102c replaces both clients' stubs with `GET /me/virtual-goods` and draws the new seat fields; the default
  arena's glow moves from the stub's palette to the client's own default, since a glow is a `skin` now.
- P102d builds the consoles over `/admin/virtual-goods/items`.
