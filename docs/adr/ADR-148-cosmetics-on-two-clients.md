# ADR-148 — The shop on two clients, and drawing each seat's cosmetics

- **Status:** Accepted
- **Date:** 2026-10-02
- **Task:** P102c · TASK-102c (split from TASK-102; 102a the economy, 102b coin packs, 102d consoles)
- **Refs:** PRD `RPS-8`, `PAY-1`, `PAY-2` · PDD §9.3, §9.4 · feature map §13 · ADR-012 (native tokens),
  ADR-070 / ADR-071 (the two arenas), ADR-086 (store billing), ADR-146, ADR-147 ·
  PRD §12 q337, q1016, q1018, q1021, q1022, q1023

## Context

ADR-146 and ADR-147 built the economy's API: a catalogue, coins, purchases with coins and with money,
cosmetic gifts and four equip slots, and a room that syncs each seat's equipped SKUs. Neither client
drew any of it: both arenas resolved SKUs against a three-arena, four-emote `virtual-goods-stub.ts`
written at P62/P63, and no screen could buy, gift or equip. Two clients over one answer is P56's
situation — anything that could decide differently in a second copy must not be copied.

## Decision

### 1. What an item is to a viewer is decided once, in the contracts

`virtual-goods-shop.ts` answers the three questions both clients ask of `GET /me/virtual-goods`:
**owned** (an inventory row, or a free default), **equipped** (the slot names it — or, for the arena,
the slot is empty and this is the default, because that is what the room shows), and **buyable /
affordable / giftable** (on sale, not owned, the age gate open; a gift does not require the sender not
to own it). `shopSections` and `inventorySections` group by kind in `VIRTUAL_GOOD_KINDS` order and keep
the API's order within a kind. Written without ES2023 copy methods, with a test that deletes them,
because the phone runs Hermes.

### 2. A SKU becomes a colour through the catalogue, parsed by kind

`cosmeticsLookup` parses each item's assets with its kind's `.strict()` schema and answers an arena's
floor/grid/accent, a skin's glow, a badge's glyph and name, and an emote's glyph and name. An item whose
assets do not parse is unknown and drawn as the default. The lookup always knows
`SEEDED_DEFAULT_COSMETICS` — the rows the 102a migration seeds, held equal to it by the API's
integration suite — so a viewer the flag or the age gate shuts out, or whose read failed, still draws
the default arena and sends the four free emotes, which is exactly what the room shows and relays for
such a seat. The catalogue is the **active** one: a seat that equipped an item since withdrawn shows the
default to an opponent (a cosmetic, never a rule).

### 3. The projection carries each seat's look; the clients resolve it

`toViewState` gains two resolvers beside P62's `arenaSkinOf`: `glowOf` (a seat's skin SKU, or `null`)
and `badgeOf` (a seat's badge as `{ glyph, label }`). The view state carries `skins.glow` for both
seats, a `badge` on each `RpsPlayer`, and `victory` — the match winner's equipped animation, in
`match_result` only, read from the room snapshot (a page drawn from the API alone plays none). `poseFor`
passes both glows to the scene. The ring is lit by the viewer's glow and each hand by its own seat's;
the floor is the viewer's arena. Nothing changes a hand's shape (P12b).

The design layers draw the badge in `RpsHud` (a glyph, its name for a screen reader) and the animation
as `RpsVictoryBurst` — decoration only, hidden from the accessibility tree, taking no clicks, and absent
under reduced motion; four kinds drawn in system tokens, so a catalogue item names an animation and
never a colour or an asset URL.

### 4. On the phone, the default arena is the theme's and a catalogue arena is its own

ADR-012 keeps literal colours out of the app so every screen follows the light and dark themes, and
P63 drew all three stub arenas as theme tokens. A catalogue item's colours are **data** an
administrator chose and the asset schema checked — drawing them is the item — so the free default
arena and the default glow stay theme tokens and an equipped arena or skin paints its own colours
(q1023). The web, whose scene is WebGL and cannot read a CSS variable, draws hex throughout as before.

### 5. Gifts go to friends

`POST /me/virtual-goods/gifts` takes an account id. The one list of people both clients already read
with ids and names, mutual by construction, is the friends list (§19), so the gift screen offers this
person's friends, named through their profiles (q1022). Where `friends_enabled` is off the screen says
gifting needs friends instead of offering a box to paste an id into. Every recipient refusal is the
API's one `recipient_ineligible` (q1018) and is worded once.

### 6. Coins are bought on each client's own rail

The web buys a pack through `POST /me/coins/purchases` with P94b's checkout (a saved card at once, or
Stripe Elements, the outcome a closed `?done=` list). The phone lists `GET /me/coins/store-packs` and
buys through the one store session (ADR-086 §7), which now asks the store for those products itself —
they are not in the plans-and-packs catalogue, and Play will not open a sheet for a product it has not
returned. A `kind: 'coins'` purchase is **finished as a consumable**: before this task the phone
finished only `kind: 'consumable'` that way, so an Android coin pack would have stayed unconsumed and
the same pack could not have been bought twice; its sentence said "Your plan is active." Only an adult
is offered a pack on either client (q1021).

## Consequences

- Both `virtual-goods-stub.ts` files are gone; a new kind, rarity, refusal or ledger reason is a
  compile error on the phone (`satisfies Record<…>`) and a failing copy test on the web until worded.
- The room still reads cosmetics at join (q1016), so equipping mid-match shows at the next join, and
  the inventory says so.
- An opponent's withdrawn item draws as the default; a public catalogue read would fix it and is not
  built.
- The arena's drawing of each seat is proved by unit tests over the projection, the pose and both
  arenas plus `apps/game`'s room integration; no e2e drives two browsers through a dressed match.

## References

`packages/contracts/src/virtual-goods-shop.ts`, `rps-projection.ts`, `rps-view-state.ts`;
`packages/ui/src/game/rps-victory-burst.tsx`; `packages/ui-native/src/game/RpsVictoryBurst.tsx`;
`apps/web/src/app/(consumer)/games/{shop,inventory,coins}`; `apps/web/src/lib/game/cosmetics.ts`;
`apps/mobile/app/games/{shop,inventory,coins,gift/[itemId]}.tsx`; `apps/mobile/src/lib/game/cosmetics.ts`;
`apps/mobile/src/lib/billing/{store-session,purchase-flow}.ts`.
