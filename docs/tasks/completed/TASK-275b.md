- [x] TASK-275b · 2026-12-07 · BIZ-3 · existing venues, spaces and courts converted to the booking words

**Owner (PRD §12 q1491):** "yes, convert them in the next release".

**Change:** `apps/api/src/migrations/1789017800000-ConvertVenueStockStatuses.ts` — every product beneath a
booking root (`BOOKING_CATEGORY_ROOTS`, root found by a bounded recursive walk of `parent_id`) still carrying a
goods status takes its meaning in the booking words, mapped by `stockStatusInVocabulary` (in_stock → open,
out_of_stock → fully_booked, preorder → opening_soon, discontinued → permanently_closed). A booking status a
business chose and every other root are untouched; `down` maps booking statuses back to goods. v0.7.109 reads
every booking status, so a rollback is safe. The search index keeps the old value until the product is next
indexed (no surface draws it).

**Tests:** `convert-venue-stock-statuses.integration.test.ts` (each mapping under Active Life › Bowling
Alleys, a chosen booking status kept, another root untouched, down).

**Evidence:** CI run 47727393163 success; `v0.7.110`, deploy run 47727397638 success. Prod:
`GET /api/v1/products/109a3939-…` (Jeb Bowling Center) → `"stockStatus":"open"`, `updatedAt`
2026-12-07T01:21:38Z (the migration).
