- [x] TASK-255 · 2026-12-04 · BIZ-3 · **The product editor offers only the stock statuses the API accepts** (owner, 2026-12-04: "Navigate again to the business.jeiger.com as a merchant and add a products (just 2 products) and see if the flow works end to end", then "fix the stock bug with the contracts list").

  Prod walk on v0.7.92 as the Casa Lumbre Kitchen merchant: "Horchata - TEST" (ad73d22d, Food & Drink, $6.25) and "Tamales de Rajas (2) - TEST" (ba82b741, Restaurants, $11.75) were each created as a Draft, given a photo on the product page (uploaded on pick, Save said "Saved") and published; the list reads both Live. The first try at the tamales with Stock = Low stock answered "Validation failed", marked no box and emptied every field; the same values with In stock saved.

  Cause: `product-editor.tsx` kept its own list (`in_stock, low_stock, out_of_stock, made_to_order`) and `product-form.ts` its own `z.enum` of it, while the API's `@IsIn(STOCK_STATUSES)` and the `products_stock_status_check` CHECK take `@jeiger/contracts`' `in_stock, out_of_stock, preorder, discontinued`. Two of four choices could never be saved, and a `preorder`/`discontinued` product (written by any other client) had no label on the dashboard's products list.

  Fix: the editor's options are `STOCK_STATUSES` and the form schema is `StockStatusSchema`, both from contracts; `products.stockStatuses` in en/es now words exactly those four (Pre-order / Preventa, Discontinued / Descatalogado). `forms.test.ts` holds it: every contracts status parses, `low_stock`/`made_to_order` are refused before any request, and both catalogues label exactly the contracts list.

  Files: `apps/business/src/components/products/product-editor.tsx`, `apps/business/src/lib/product-form.ts`, `apps/business/messages/en.json`, `apps/business/messages/es.json`, `apps/business/test/unit/forms.test.ts`. Verification: `pnpm --filter @jeiger/business typecheck` and `lint` clean, prettier clean, oxlint clean on the test file (suites run on CI, owner rule 2026-10-25).

  CI run 47359204641 green on f283c680 (`forms.test.ts` 48 tests, the five new cases included). Released **v0.7.93** (deploy 47363848920 success). On prod, signed in as the merchant: the tamales' Stock box offers exactly In stock, Out of stock, Pre-order, Discontinued; Pre-order saved ("Saved") and the products list read "Pre-order"; set back to In stock, saved, and the list read "In stock".

  Not fixed here: the editor is still a plain `<form action>` (React 19 empties it on any refusal, P88e/TASK-195b), and an API 400's field errors are not drawn beside their box. Consumer visibility of the two products was not walked: Casa Lumbre is `removed`, so the public product reads answer 404 by design (`PUBLIC_BUSINESS_STATUSES`).

Part: Part G
