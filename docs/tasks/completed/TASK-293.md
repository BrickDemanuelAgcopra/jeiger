- [x] TASK-293 · 2026-12-13 · BIZ-12 · unit price (B) · files: see Built below (commit 24c48312) · verification: CI run 49070720069 green on 65a6083b; released v0.7.116 (deploy run 49149330511); browser walk on jeiger.com 2026-12-13: a test can of sardines (₱35, Contains 155 g, priced per 100 g) previewed "Shown as ₱22.58 / 100 g" in the dashboard and the public page showed "₱35.00 · ₱22.58 / 100 g"; a service type hid the Unit price block; test product archived (404).

Opened as: TASK-293 · BIZ-12 · **Unit price (B).** PDD §8.15 B, PRD §12 q1500. Products get `unit_measure_value`/`_unit` and `unit_base_value`/`_unit` (mg/g/kg, ml/cl/l, ct; one unit family). The pure `unitPriceMinor` rounds half up. The dashboard asks "Contains" and "Price per". The web and phone product pages and the cards show "₱24.19 / 100 g". Fruit is sold per kg (measure and base 1 kg).

- **Acceptance:** sardines 155 g at ₱37.50 show ₱24.19 / 100 g. Mixing families (g with ml) is refused. Unit tests cover the rounding. CI is green.

Part: Part G

**Built 2026-12-12** (not committed; lint, typecheck and prettier only — tests run on CI)

- **Contracts** `packages/contracts/src/product-unit-price.ts`: `PRODUCT_UNITS` (mg, g, kg, ml, cl, l, ct),
  `PRODUCT_UNIT_TABLE` (family + factor), `productUnitsOf`, `ProductUnitQuantitySchema` (> 0, ≤ 1,000,000, ≤ 3
  decimals), `ProductUnitPricingSchema` (refuses two families at `base.unit`), `unitPriceMinor` (BigInt, half up,
  null without a price), `defaultUnitBase` (100 g / 100 ml / 1 ct; 1 kg and 1 l for kg and l), `formatUnitPrice`
  ("₱24.19 / 100 g", "₱120.00 / kg"). `unitPricing` on `ProductSchema`, `ProductWriteSchema` (nullish) and
  `ProductSummarySchema` (optional).
- **Migration** `1789018100000-ProductUnitPricing`: four nullable columns on `products`, `products_unit_measure_unit_check`
  and `products_unit_base_unit_check` (`${list(PRODUCT_UNITS)}`, snapshot updated), `products_unit_pricing_check`
  (all or none, values > 0, one family). Additive; `ProductRow` does not map them.
- **API**: `ProductTypeStore.unitPricingFor`/`setUnitPricing` (raw SQL, TASK-292's posture); `ProductTypeService.plan`
  parses `unitPricing` (422 `unit_family_mismatch` at `unitPricing.base.unit`, else `unit_pricing_invalid`), `apply`
  writes it in the product's transaction, `specsFor` returns it on single reads; a unit-price-only update never asks
  for the specifications. DTOs `ProductUnitQuantityDto`/`ProductUnitPricingDto` (class-validator, nested).
  `GET /products/search` adds `unitPricing` to the items that state one.
- **Dashboard**: `ProductUnitPricingFields` ("Contains", "Price per" limited to the family, live preview through
  `formatUnitPrice`); `parseUnitPricingFields`; `unitPricing` control and messages (en, es).
- **Shown on**: web product page, web listing products grid (`/biz/:slug/products`), phone product screen.
  Not on the masonry card (the feed's card schema is its own read; left for a follow-up).
- **Tests added**: `packages/contracts/test/product-unit-price.test.ts`, `apps/api/test/modules/business/product-types.test.ts`
  (unit price block), `apps/api/test/integration/product-types.integration.test.ts` (round trip + CHECKs),
  `apps/business/test/unit/product-unit-pricing.test.tsx`, `apps/web/test/unit/theme-product-view.test.ts`,
  `apps/mobile/test/task-182-product-toggles.test.tsx`.
