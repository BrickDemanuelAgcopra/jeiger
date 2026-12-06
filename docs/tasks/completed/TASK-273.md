- [x] TASK-273 · 2026-12-06 · TAX-1, BIZ-2, BIZ-3, HOME-1 · Categories mirror Yelp's list, searchable where they are picked

**Report (owner, prod):** on `/b/f38c27d7-…/products/new` the category box had nothing for a bowling alley — "You
should have checked with Yelp in terms of how they categorize their listing." Read on prod: the product tree had 7
roots and 21 kinds; Bowling Alleys existed only in the business tree (TASK-243a). The owner chose a full mirror of
Yelp's list (PRD §12 q1490).

**Change**

- `apps/api/src/migrations/1789017500000-YelpCategoryTree.ts`: Yelp Fusion's published list (22 groups, every US
  subcategory; docs.developer.yelp.com, read 2026-12-06) in the product **and** business trees, two levels:
  26 roots, 1,312 kinds. Merged into the existing roots and slugs (Active Life → `sports-recreation`, Bowling →
  `bowling-alleys`, Coffee & Tea / Flowers & Gifts / Fashion under JEIGER's roots of those names); Yelp's alias for
  every other slug. Idempotent; `down()` refuses while a row is in use and keeps every pre-existing slug.
- `GET /feed/masonry/categories` (`ProductFeedPort.categoriesInUse`): categories an eligible product is filed
  under. `productTreeInUse` (contracts) prunes the consumer tree to them — web header/chips/home sections and the
  phone — so no surface draws a thousand links or a feed read per kind. Create Event's sport hint keeps the full tree.
- Business dashboard: `CategorySearchSelect` (product editor: search narrows the native select, the chosen option
  is never filtered away); `CategoryChecklist` (add form + listing editor: folds per root drawn on open, search by
  path, chosen ids sent from hidden inputs, chips remove). Messages en/es (`categoryPicker.*`, `products.category*`).
- Admin taxonomy console: at most 100 rows (most recently changed, or a `?q=` search), row forms mount on open,
  the public list is counted, parent picker labelled by path — CI run 47694966862 had timed out on 2,700 rows.

**Tests:** `yelp-category-tree.test.ts` (data), `yelp-category-tree.integration.test.ts` (both trees, idempotent,
down refuses/keeps), masonry integration (`categoriesInUse`), feed controller route, `product-tree-in-use.test.ts`,
`category-picker.test.tsx`, admin `taxonomy-console.test.ts`, `add-business.spec.ts` rewritten for the picker;
195b integration expectation updated (its roots now parent Yelp kinds); OpenAPI snapshot.

**Evidence:** CI run 47701315897 green on `f1c227cc` (47694966862 on `f17e7ef4` failed on the admin console and
lint, fixed). Released `v0.7.106`, deploy run 47703786049 success. Prod: `GET /taxonomy/categories?kind=product`
→ 1,344 rows, 26 roots, `sports-recreation/bowling-alleys` present; `/feed/masonry/categories` → 200. In Chrome on
`business.jeiger.com/b/f38c27d7-…/products/new`: 1,320 options; typing "bowling" leaves "Sports & Courts ›
Bowling Alleys" ("1 category matches"). Nothing submitted.

**Open (q1490):** merged root names ("Sports & Courts", "Venues & Spaces"), icons for new roots, whether
Government/Religious/Mass Media belong in a product catalogue.
