# ADR-149 — The virtual-goods consoles: two homes, the guard shown twice, and a checklist held to its document

- **Status:** Accepted
- **Date:** 2026-10-02
- **Task:** P102d · TASK-102d (split from TASK-102; 102a the economy, 102b coin packs, 102c clients)
- **Refs:** PRD `RPS-8`, `MON-1` · PDD §9.4, §19 step 3 · feature map §13, §40 · ADR-146, ADR-147,
  ADR-148 · `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` · PRD §12 q1013–q1015, q1020, q1023

## Context

ADR-146 and ADR-147 built two admin APIs nobody called: the item catalogue
(`/admin/virtual-goods/items`, `permission.games.read`/`.manage`, a 422 `compliance` with the guard's
reasons) and the coin-pack catalogue (`/admin/coin-packs`, `permission.plan.read`/`.edit`). ADR-148
drew the economy for players. Every price and every pack is an administrator's (q1015, q1019), so
until a console exists the shop sells nothing. Feature map §13 names two administrator surfaces — an
**asset/skin manager** and **"virtual-goods catalog, coin economy, pricing, drop rates, gifting of
cosmetics, revenue reports"** — while §40 gives the economy one node, Monetization ▸ Virtual Goods,
and the Games section none.

## Decision

### 1. Two homes, chosen by the keys their routes ask

The **item catalogue** is the Games landing's "Assets and skins" panel; the **economy** — the flag,
the legal checklist, the two config rows and the coin packs — is Monetization ▸ Virtual Goods. Not
one page, because the two halves ask different keys held by different roles (a Community Manager
holds `games.*`, Finance/Billing `plan.*`), and a nav node must name what its routes ask (P55). Not
a sixth Games child, because `nav.test.ts` holds the nav to §40 and an invented node would break the
only check on it; the Games landing has carried the panel by name since P64. Virtual Goods names
`permission.plan.read`, the coin packs' key, and counts the items with a link back.

### 2. The compliance guard is shown twice

A write's refusal comes back as a 422 whose `details.violations` the action words **per reason**
(`ITEM_COMPLIANCE_COPY`, `PACK_COMPLIANCE_COPY`, swept against the contracts lists) and lists in full
under one path — an operator whose name was refused for two words learns both at once. And because
the API runs the guard **again at the till**, the console runs the same contracts function
(`virtualGoodComplianceViolations`) over every stored row and marks one that would be refused —
the hand-edited row ADR-146 tested — before a buyer meets it. The active drop rates' sum is stated
as the chance a decided game drops something, and over 100% as the refusal every write will get.

### 3. Assets are typed per kind and stored at the column's precision

The create form draws the boxes its kind's `.strict()` schema accepts (`ASSET_FIELDS`, held equal to
`VIRTUAL_GOOD_ASSET_SCHEMAS` by a test) and redraws them when the kind changes; an edit's kind is
fixed. Colours are typed as text, so a wrong one reaches the guard and is refused as invalid assets
rather than silently coerced by a colour picker. A drop rate is typed as a percentage and stored to
`numeric(7,6)`'s six places, so editing an item's price never rounds a rate the API was given.

### 4. The checklist is a typed copy held to the document

The page draws `VIRTUAL-GOODS-SIGNOFF.md`'s row ids, section titles, status and section E from a
constant in `virtual-goods-consoles.ts`; `virtual-goods-consoles.test.ts` reads the document and
fails when any of them differ. When counsel signs, the test fails until the constant says so — the
document stays the record, the console its mirror. The flag is **explained, never edited** here
(System ▸ Feature Flags is its editor); a flag that is on while nothing is signed is stated as a
contradiction, in the pilot scripts' words.

### 5. "Unset" and "unreadable" are sentences, never zeros

`virtual_goods.earn_rules` ships unset (q1014): the page says a game earns nothing, not "0 coins".
A value the viewer may not read names the key it needs (`permission.flag.read`,
`permission.config.read`) instead of a state the page would be guessing.

### 6. The unrecovered figure needed a narrow read

q1020 records coins a reversal could not take back on the purchase row, and nothing exposed it.
`GET /admin/coin-packs/sales` answers per pack: purchases, credited, coins credited, coins taken back
and coins unrecovered — **totals, never a buyer** — under the pack list's `permission.plan.read`; a
pack nobody bought is absent rather than a row of zeros. When it is unreadable the three columns are
dashes.

## Consequences

- An administrator can now price items, sell coin packs and set earning; the flag still holds all of
  it off until the checklist is signed.
- q1023's open half (a light and a dark palette per item) is unchanged: an item still carries one
  palette, because the asset schemas are `.strict()` contracts shared with the room and both clients.
- Coin-pack sales are totals only; a per-purchase view of who owes coins is B5's question, not a
  console's.
