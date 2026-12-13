- [x] TASK-294 · 2026-12-13 · BIZ-12 · variants (C) · files: see Built below (commits 2c76c661, 771d5205, 5b22047b) · verification: CI run 49070720069 green on 65a6083b; released v0.7.116 (deploy run 49149330511); browser walk on jeiger.com 2026-12-13: axes editor generated Short/Long combinations priced ₱250/₱350, the public page showed "from ₱250" and a Hair length picker, picking Long switched the price to ₱350 and set ?variant=, Gift this opened `/gifts/new?…&variantId=…` totalling ₱350.00 (not paid); test product archived (404).

Opened as: TASK-294 · BIZ-12 · **Variants (C).** PDD §8.15 C, PRD §12 q1500. `products.variant_axes` holds at most 2 axes, with options and an optional photo per option. `product_variants` holds each combination, with its own price, stock status, SKU and photo. The product's price is the lowest active variant ("from ₱X"). In the dashboard, an axes editor generates the combinations to price. The web and phone product pages get pickers (Lazada "Color Family" × "Size", "Storage Capacity", "Tire Size"). A gift, a wishlist entry and Create Event carry the `variantId`, and the server charges the variant's own price.

- **Acceptance:** a dress in 3 colours × 4 sizes gets 12 combinations, each priced and stocked. A sold-out combination cannot be picked or gifted. A gift charges the variant's price, never a price the client sends. A third axis is refused. CI is green.

Part: Part G

**Built 2026-12-12** (not committed; lint, typecheck, contracts build and prettier only — tests run on CI)

- **Contracts** `packages/contracts/src/product-variant-axes.ts` (no dependency on `product.ts`, which embeds it):
  `MAX_VARIANT_AXES = 2`, `ProductVariantOptionSchema` (value ≤ 40, `imageId|null`), `ProductVariantAxisSchema`
  (name ≤ 40, 1..30 options, no value twice ignoring case), `ProductVariantAxesSchema` (≤ 2, names distinct),
  `variantCombinations` (cartesian, first axis slowest), `variantKeyOf`, `sameVariantOptions`, `variantLabelOf`
  ("Navy / M"), `TOO_MANY_VARIANT_AXES`. `packages/contracts/src/product-variants.ts`: `PRODUCT_VARIANT_STATUSES`,
  `reconcileVariants` (keep / archive / add), `fromPriceMinor`, `stockStatusOfVariants` (best availability wins),
  `variantSelectable`, `validateVariantWrites` (`variant_invalid` at `variants.<i>.<field>`), `variantFor`,
  `variantOptionSelectable`, `initialVariantSelection`, `variantSelectionAfter`, `VARIANT_REQUIRED`,
  `VARIANT_UNAVAILABLE`. In `product.ts`: `ProductVariantSchema`, `ProductVariantWriteSchema`, `VARIANT_SKU_MAX`;
  optional `variantAxes`/`variants` on `ProductSchema`, `variantAxes`/`variants` on `ProductWriteSchema` (uncapped,
  so a third axis is the API's 422), optional `hasVariants` on `ProductSummarySchema`. Gifts: `variantId` on
  `GiftCreateRequestSchema` (nullish) and `variantId`/`variantLabel` on `GiftQuoteSchema` (optional);
  `giftCheckoutPath(productId, wishlist?, variantId?)`.
- **Migrations** (additive, backward-compatible): `1789018200000-ProductVariants` (`products.variant_axes jsonb
NOT NULL DEFAULT '[]'` with a ≤ 2 CHECK; `product_variants` with `UNIQUE (product_id, options)`, price ≥ 0, SKU ≤ 64,
  `product_variants_stock_status_check` over `STOCK_STATUSES`, `product_variants_status_check` over
  `PRODUCT_VARIANT_STATUSES` (snapshot updated), `ON DELETE CASCADE`); `1789018210000-ProductTypeVariantAxes`
  (suggested axes → Lazada's pickers: dresses Color Family × Size, smartphones Color Family × Storage Capacity, tires
  Tire Size, hair care Variant, fresh meat and prepared food Size; only where TASK-292's seed value is still held;
  the seed defaults carry the new values); `1789018220000-GiftVariant` (`gifts.variant_id`, `gifts.variant_label`,
  both or neither).
- **API**: `ProductVariantStore` (raw SQL; `ProductRow` and `GiftRow` map nothing new) and `ProductVariantService`
  (plan before the transaction, apply inside it, TASK-292's shape). Create/update accept `variantAxes` and
  `variants`: a third axis is 422 `too_many_variant_axes`; an off-shape axis, a combination that is not the axes',
  a repeated one or a stock word of the other vocabulary is 422 `variant_invalid` with `details.fieldErrors`; every
  option or combination photo must be one of the product's own uploads (`unknown_image`). An axis edit keeps rows
  that still exist (ids kept, archived ones brought back), archives the rest, adds the new unpriced. The product's
  `price_minor` becomes the lowest active priced combination's and its `stock_status` follows them, written in the
  same transaction; an edit of the product's price or stock recomputes both. Single reads (public and dashboard)
  carry `variantAxes` and the active `variants`; `GET /products/search` adds `hasVariants`.
- **Gift** (`HOME-5`): `ProductService.saleVariant` is the port commerce reads (no table access). A product with
  active variants needs a `variantId` (422 `variant_required`); a sold-out, archived, foreign or unknown one — or an
  id for a product without variants — is 422 `variant_unavailable`. The quote and the charge use the variant's own
  price read on the server; the gift row stores `variant_id` and `variant_label`; the ledger metadata carries
  `variant_id`. `GET /gifts/quote?variantId=` and `POST /gifts` `{ variantId }`; `openapi-surface.json` updated.
- **Dashboard**: `ProductVariantFields` (up to two axes, the product type's suggested axes as one-tap buttons,
  option chips with an optional photo of the product's, then the grid of combinations: price, stock, SKU, photo),
  serialised to one hidden field read by `parseVariantsField`; `variantAxes`/`variants` controls; en/es messages.
- **Web**: `/products/:id` pickers as links (`?variant=`, works without script; `lib/product-variant-view.ts`), an
  unavailable option disabled and said; the chosen combination drives the price, stock badge, unit price and photo;
  "from ₱X" when none can be bought; Gift this carries `variantId` to `/gifts/new` → quote → `sendGift`, and is
  disabled with a sentence when the chosen one cannot be bought. Listing products grid shows "from ₱X". en/es.
- **Phone**: `VariantPicker` on the product screen (press moves by `variantSelectionAfter`), price/stock/unit price
  of the chosen combination, Gift this disabled when it cannot be bought and carries `variantId` to the web checkout.
- **Tests added**: `packages/contracts/test/product-variants.test.ts`, `apps/api/test/modules/business/product-variants.test.ts`,
  `apps/api/test/modules/commerce/gifts/gift-checkout.test.ts` (variants block),
  `apps/api/test/integration/product-variants.integration.test.ts` (store via `applyFullSchema`, CHECKs, seeded axes,
  gift CHECK), `apps/business/test/unit/product-variants.test.tsx`, `apps/web/test/unit/product-variant-view.test.ts`,
  `apps/mobile/test/task-182-product-toggles.test.tsx` (variants block), `apps/mobile/test/gifts-api.test.ts`.
  Updated: `product-types.integration.test.ts` (dress axes), `gifts.integration.test.ts` (`saleVariant` stub).

**Wishlist, Create Event and gift lists (same day, second pass)**

- **Migrations** (additive, nullable, each pair set together or not at all): `1789018230000-CollectionItemVariant`
  (`collection_items.variant_id`, `variant_label`) and `1789018240000-EventThemeVariant` (`event_drafts.from_variant_id`,
  `from_variant_label`; `event_themes.variant_id`, `variant_label`). No entity maps them; the stores read and write them by
  name. The hand-listing integration suites gained the new migrations: `EventThemeVariant` in the 19 event suites (down
  and up again in `event.integration`), `CollectionItemVariant` in `content` and `product-likes`, `GiftVariant` in `gifts`.
- **Wishlist**: `PUT /products/:id/wishlist?variantId=` stores the combination wished for on the entry (an active option
  of the product, sold out or not; otherwise 422 `variant_unavailable`); a re-wish moves it. `CONTENT_QUICK_ACTIONS.save`
  takes the variant; `CollectionStore.setItemVariant` / `itemVariants`. The collection item lists (`GET
/collections/:id/items`, the share-link list) carry `variantId`/`variantLabel` (optional on `CollectionItemSchema`).
  `WISHLIST_GIFTS.giftTarget` answers the entry's `variantId`, and a wishlist gift uses it unless the sender chose one,
  so `variant_required` no longer fires for a wish that named one. An entry with none (wished before variants) is quoted
  `variant_required`, and `/gifts/new` then draws the buyable combinations as links back to the checkout — the
  combination is chosen there, never refused silently. Web and phone pass the chosen combination when wishing; the
  web wishlist rows and the phone's `CollectionItems` show the label and their Gift this carries `variantId`.
- **Create Event**: `POST /events/drafts { fromProductId, variantId }` checks the combination through
  `ProductService.saleVariant` (422 `variant_unavailable`; a `variantId` without a product is 400 `not_supported`) and
  stores it on the draft; converting the draft writes it on the Theme row; `replaceThemes` keeps a staying product's
  combination and a series occurrence copies its source's. The negotiation snapshot carries `themeVariants`, and the
  estimate prices a Theme product at its combination's price (`ProductService.activeVariant`), falling back to the
  product's "from" price when the combination has been archived. Web and phone Create Event (Meetup, Set Up a Date,
  the occasions) pass the chosen combination. `openapi-surface.json` updated (wishlist query + 422, draft 422).
- **Gift lists**: sent, received (list and one), the business list and the redemption answer carry `variantLabel`
  (`GiftStore.variantLabels`, `GiftViewsService.businessView`); `giftItemName` in contracts ("Dress · Navy / M") is
  what the web, dashboard and phone lists draw.
- **Tests added/updated**: `product-actions.test.ts` (wish with a combination), `event-drafts.test.ts` (draft
  combination), `estimate.test.ts` (combination price, archived fallback), `gift-checkout.test.ts` (wishlist entry's
  combination; none → `variant_required`), `gift-views-and-controllers.test.ts` (labels on the lists and the
  redemption), `wishlist-gifts.test.ts` and `gifts.test.ts` (the port's `variantId`), contracts
  (`giftItemName`, `giftCheckoutPath` with a variant), mobile (wish carries the combination), the variants integration
  suite (the three new CHECKs). Fakes updated: `event-fakes.ts`, `event-negotiation-provider.test.ts`,
  `event-lifecycle.test.ts`, `product-fakes.ts`.

**Follow-ups left deliberately**

- **Masonry card** "from ₱X": the feed's own card read (`feedProductSchema`) does not carry `hasVariants` yet (the
  TASK-293 unit price follow-up has the same gap).
- **Phone option photos**: the phone's product screen draws no photos at all yet, so option swatches are web-only.
