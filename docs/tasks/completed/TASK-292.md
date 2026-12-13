- [x] TASK-292 · 2026-12-13 · BIZ-12, BIZ-3 · product types and specifications (A) · files: see Built below (commits 0a0be74e, 257028d0) · verification: CI run 49070720069 green on 65a6083b; released v0.7.116 (deploy run 49149330511, smoke passed); prod `GET /api/v1/product-types` returns the 10 seeded types; browser walk on jeiger.com 2026-12-13: Barbers → Barber & Salon Services offered, its Type of service checkboxes rendered, a published test haircut showed the Specifications block (Type of service: Haircut) on the public page, then archived (404).

Opened as: TASK-292 · BIZ-12, BIZ-3 · **Product types and specifications (A).** PDD §8.15 A, PRD §12 q1500. Tables `product_types`, `product_type_categories`, `product_spec_fields`, `product_spec_values`, and `products.product_type_id`. The pure `validateSpecValues` in contracts handles the field inputs `text`, `number`, `quantity`, `date`, `single_select`, `multi_select` and `boolean`, plus `allow_custom` and `required`. Required fields are checked only at publishing. A seed of the types and fields read on Lazada (research §6) covers Canned Fish & Seafood, Fresh Fruit, Fresh Meat (lechon), Prepared Food, Passenger Car Tires, Dresses, Smartphones, Hair Care, Bath & Body, and Barber & Salon Services. Each type is linked to its Yelp categories. In the dashboard, a Product type box follows the category, and that type's fields are rendered. The web and phone product pages show a Specifications block.

- **Acceptance:** the sardines, dress and phone types render their own fields. A draft saves half-filled. Publishing refuses an empty required field (`spec_required`). A bad value is refused at its field path. The web and phone pages list the specifications in field order. Unit tests cover `validateSpecValues`. An integration test covers the store, and a seeded re-run keeps an administrator's edits. CI is green.

Part: Part G

**Built 2026-12-12 (not yet verified by CI; tests not run locally per owner rule).**

- Contracts: `packages/contracts/src/product-specs.ts` (`PRODUCT_TYPE_KINDS`, `PRODUCT_TYPE_STATUSES`,
  `PRODUCT_SPEC_INPUTS`, type/field/value/spec schemas, `validateSpecValues`, `cleanSpecValues`,
  `specValueLabels`, `formatProductSpec`), exported from `index.ts`; `product.ts` — `ProductSchema` gains
  optional `productTypeId` and `specs` (single reads only), `ProductWriteSchema` gains `productTypeId`, `specs`.
  Test: `packages/contracts/test/product-specs.test.ts`.
- Migration `apps/api/src/migrations/1789018000000-ProductTypesAndSpecs.ts`: `product_types`,
  `product_type_categories`, `product_spec_fields`, `product_spec_values`, `products.product_type_id`
  (nullable, `ON DELETE SET NULL`); CHECKs in the `${list(X)}` form (snapshot updated). Seed
  `modules/business/products/seed/product-type-defaults.ts` (10 types from research §6, linked to Yelp product
  categories), applied by the migration and by `pnpm db:seed` (`ON CONFLICT DO NOTHING`).
- API: `product-type.store.ts` (raw SQL; `ProductRow` does not map the new column, so suites that hand-list
  migrations keep working), `product-type.service.ts` (offered types, write plan, `spec_invalid` /
  `spec_required` / `unknown_product_type` as 422 with `details.fieldErrors`), `product-types.controller.ts`
  (`GET /product-types?categoryId=`, public); `ProductService` plans before and applies inside the product's
  transaction, refuses publishing (`setStatus` → `active`) while a required field is empty; DTOs accept
  `productTypeId` + `specs`; single reads (dashboard get/create/update, public `GET /products/:id`) carry
  `productTypeId` + `specs`. Tests: `test/modules/business/product-types.test.ts`,
  `test/integration/product-types.integration.test.ts`; OpenAPI digest gains `/api/v1/product-types`.
- Dashboard: `components/products/product-spec-fields.tsx` (type box after the category, fields by input),
  `product-editor.tsx`, `lib/product-form.ts` (`parseSpecFields`, `productTypesForCategory`, `specErrorsOf`),
  `lib/server/products.ts` (`productTypes()`), `lib/server/api-failure.ts` (`apiFailureWithDetails`), product
  actions, both product pages, en/es messages. Test: `test/unit/product-specs.test.tsx`.
- Web: Specifications block on `/products/[productId]` (en/es); phone: same block on
  `app/products/[productId].tsx`. Tests: `apps/web/test/unit/theme-product-view.test.ts`,
  `apps/mobile/test/task-182-product-toggles.test.tsx`.
- Local gates: `pnpm lint` and `typecheck` for contracts, api, business, web, mobile (admin typecheck), and
  `prettier --check` over every touched file — all clean.
