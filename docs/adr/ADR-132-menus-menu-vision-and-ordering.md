# ADR-132 — Menus, Menu Vision and ordering: a menu is the restaurant's own, a model writes drafts, a commission is an attribution

- **Status:** Accepted
- **Date:** 2026-09-28
- **Task:** P98a · TASK-098a
- **Refs:** PRD `RST-3`, `MON-1`, `MON-2`, `MED-1`, `AI-1` · feature map §22 row 5, §29, §33, §39 · PDD §8.10,
  §13, §21 · ADR-089 (reservations), ADR-098 (vision calls), ADR-099 (media moderation), ADR-121 (revenue
  attribution), ADR-130/131 (the Guest Manager, `PosRegistry`) · PRD §12 q881–q888 (and q122, q591, q613,
  q788, q868, q872)

## Context

Feature map §22 row 5 is one line: "menu URL, categories, items, prices, popular dishes, dish photos, Menu
Vision, order online, delivery/takeout/catering, dietary attributes", with a Super Admin column of
"Taxonomy, import, currency, AI extraction, ordering integration registry". §39 prices "transaction
commissions … food ordering/delivery" with "attribution (originating surface)". The acceptance is "menu
import from fixture image with mocked vision; commission attribution".

Already catalogued and waiting: the `menu_vision` flag and feature key (business, granted by no plan), and
`permission.menu.manage` (gates `['menu_vision']`). Nothing documents a menu schema, a provider, a stream
or a window. TASK-098 is split like TASK-097: **098a** the API (this ADR), **098b** the dashboard's menu
manager, Menu Vision review and ordering links, **098c** the consumer menu page and Order button (web and
mobile) and admin Restaurants ▸ Menus/Ordering.

## Decision

### 1. A menu is the restaurant's own three levels, not the product catalogue

`restaurant_menus → restaurant_menu_sections → restaurant_menu_items` in `modules/restaurant`. `products`
(P20) is what the masonry and Theme search sell, with moderation, stock and a card per row; a dish is
priced per menu, archived with its section and never a home-feed card. Popular Offerings keep reading
`products` (q591 stays open).

- **Money:** `price_minor bigint` in the **menu's** currency, fixed when the menu is created (an update
  cannot re-denominate it); `NULL` is a dish printed without a price.
- **Popular dishes:** a boolean the restaurant sets (q881). No model, count or review decides it.
- **Dietary:** the keys of the active attributes in the taxonomy's `dietary` group (`TAX-3`), checked
  through `AttributeService` at every write (q885). A fresh deployment has none, and that is correct.
- **Photos:** business-owned media (`MEDIA_LOOKUP`); the public read resolves them through `MEDIA_CARDS`,
  so a photo in moderation is absent, not blurred.
- **Nothing is deleted.** Archiving cascades, so a referral or an import that names a row still reads.
- Raw SQL stores, no TypeORM entities (ADR-130 §7); every `UPDATE … RETURNING` inside a CTE.

### 2. A model writes a draft; a person publishes it

Menu Vision reads a photograph from the business's gallery through `MEDIA_PIXELS` — a **derived** variant
(`menu.vision_image`, 2048 px, because small print is the whole of a menu), never the EXIF-bearing
original — and calls `AI_ENGINE.vision` with the prompt `menu.vision_prompt_key`, which **ships
unregistered** (q883). The variables are the currency and the catalogued dietary keys; nothing about a
person.

The model answers each price **as printed**. `parsePrintedPrice` (contracts, pure) decides the minor
units: a currency symbol or code and either decimal separator are accepted, and a range ("12/18"), a
thousands separator ("1,250.00") or more decimals than the currency has are `null` rather than a guess —
a dish priced a thousand times too high is worse than a dish with no price, which the reviewer fills in.
A dietary word no key matches is kept in `unmatched_dietary`, shown to the reviewer and never stored on a
dish. A Markdown fence around the JSON is tolerated; prose is `vision_unreadable` (422).

The result is a `draft` row. `apply` takes the **reviewed** draft (the same `.strict()` schema, so an
edit cannot produce a shape the import could not) and writes it as a new menu in one transaction under
the import's row lock — two reviewers pressing Apply make one menu. `discard` closes it.

Gates, in order: the `restaurant` flag (service), **the owner's plan** — `can('menu_vision')` on the
business's owner (q868), because `@Requires('menu_vision')` on the route reads the caller's plans and a
manager holds none — then the pixels, then `AiService`, which asks the prompt row's own feature key again
of the owner. Each refusal comes before anything is stored or sent. `apply` and `discard` ask no plan:
finishing a reading already paid for is not a second use (ADR-089 §2).

### 3. Ordering is a registry of somebody else's checkouts

JEIGER takes no food order. `OrderingRegistry` — the `PosRegistry` shape: registered ∩
`ordering.providers` — offers adapters that answer three questions: is this reference yours
(`validateRef`), where does a guest go (`orderUrl`, carrying the referral id), and optionally what orders
happened (`verifyCallback`, the provider's own signature over the raw body).

Only **`direct`** ships: the restaurant's own https ordering page (§22's "menu URL"), opened as it is. It
reports nothing, so it can never earn a commission (q883). No delivery provider's API is documented, and
an adapter written against a guessed API would compute a commission on numbers nobody verified. A later
task adds a reporting adapter with its contract in hand.

A link is one active row per `(business, provider, mode)`. The Order tap is `@Public()` and a `beacon`:
it writes a `restaurant_order_referrals` row with the business, link, provider, mode and surface — and
**never who tapped** (q887) — and answers the provider URL.

### 4. A commission is an attribution, recorded and not collected

A provider's callback (`POST /webhooks/ordering/:provider`, `signed-callback`) is verified by a
**registered** adapter — whether or not the platform still offers it, because taps already sent there
still earn. Each event is handled on its own:

- `completed`, with a referral that is **this provider's** and an `occurredAt` within
  `ordering.attribution_window_hours` after the tap (q884): priced by
  `FEE_ENGINE.resolveFee({ stream: 'commission_ordering', region: <restaurant's country> })` and recorded
  by `LEDGER.record` as `type: 'order'`, `payerId` none, `payeeId` the restaurant, `amount` the subtotal,
  `feeAmount` the commission (capped at the subtotal; 0 when the schedule prices another currency, the
  settlement precedent), `surface` from the tap, `provider: 'internal'`,
  `providerRef: ordering:<provider>:<order id>`, **`status: 'pending'`** — then `restaurant_orders`
  `ON CONFLICT DO NOTHING`. **Ledger first**: it is idempotent on the reference, so a crash between the
  two writes is repaired by the provider's own redelivery.
- no referral, a forged one, another provider's, or out of the window: acknowledged, recorded nowhere.
- `cancelled` for a recorded order: its `pending` row moves to `cancelled` (nothing was collected); a row
  a reconciliation already settled is reversed in full (q888).

`commission_ordering` is a new stream (`wave: null, named: null` — §39 names it and `MON-2` does not;
payer audience `business`) and `order` a new transaction type, both widened in `OrderingFeeStream`
(P75's rule). `order` is **not** a sale type: JEIGER took no money for the food, so its subtotal is no
part of GMV, and it is attributed where it earns (stream, region, surface) — `attributionGapsOf` finds
nothing on it, in the unit suite and on the real ledger. No plan or partner is passed to `resolveFee`:
no account pays, and no partner registry exists yet (q788, q882). Invoicing the provider and settling the
claim are TASK-106's.

### 5. Gates

`permission.menu.manage` at the business on every dashboard route (the Owner, Manager and Restaurant Host
roles hold it). No feature key but `menu_vision`, on the import alone (q886): §29 sells nothing else here,
and a key no plan grants refuses everybody at `plan` (q543). The `restaurant` flag is asked in the service
on every write; archiving, applying, discarding and unlinking are never gated. The guest's reads answer an
empty list — not a 404 — for an unpublished listing or with the flag off.

## Consequences

- A restaurant can publish a menu by hand or from a photograph, and send guests to its own ordering page,
  with no plan; only reading a photograph is sold.
- A fresh deployment reads no photograph (unregistered prompt) and earns no commission (only `direct`, an
  empty `fee_schedule`) — three independent reasons nothing leaves or is charged by default.
- The Order button (`BUSINESS_ACTION_DEFINITIONS.order`) still keys on the uncatalogued `delivery`
  attribute (q122); TASK-098c decides whether it reads the links.
- Erasure forgets who edited a menu or link and who asked for an import; menus and orders stay (they are
  the restaurant's), and a referral names nobody to forget.

- **P98b (the dashboard) added one read and widened one parser.** `GET /businesses/:id/menu-imports`
  lists the open drafts (without it a draft somebody walked away from could only be found by its id), and
  `parsePrintedPrice` reads up to nine whole digits, because at seven a VND or JPY dish priced in the
  millions was stored and could not be read back by its own form. Who may upload the photograph is q889.

- **P98c (the guest's menu, the Order button, the consoles) moved the button onto the links.** Order is
  a `listing` precondition (`ordering`: the restaurant offers a link) with no account, not the `delivery`
  attribute — a tap opens somebody else's page, so it is Call's case, and a declared attribute with no
  link would be a button that opens nothing (q887). The tap goes out with **no session** on both
  clients, the answered URL is parsed (`https:` only) before a browser or the OS is handed it, and the
  dietary reading is one contracts function (`dietaryMarksOf`) the dashboard and both guest surfaces
  share, over the `DIETARY_GROUP_KEY` the service now imports from the same place — written without ES2023 copy methods, because the phone runs it on
  Hermes (q856). The admin rules read gained `menus`, whose providers are `OrderingRegistry.catalogue()`
  — the answer a restaurant's link form gets — so a configured key no adapter implements is visibly
  offered to nobody.

## Alternatives rejected

- **Menus as `products` rows.** Moderation, stock and a masonry card per dish, and a price per product
  rather than per menu; a menu would be a query nobody could archive as a unit.
- **Letting the model return minor units.** A number a model wrote reads exactly like one the restaurant
  printed; the text is the evidence, and the server's parser is testable.
- **Publishing the import directly.** A model's reading of a photograph on a public page, with nobody
  having looked at it.
- **Recording the commission as `succeeded`, or as a `payout`.** Nothing was collected and nothing was
  paid out; `pending` says what is true until reconciliation says otherwise.
- **A priced to-go ticket** (ADR-131's rejected alternative, again): a second menu and a second checkout.
