- [x] TASK-275 · 2026-12-06 · BIZ-3 · venues, spaces and courts say Open, Fully booked, Temporarily closed

**Owner (PRD §12 q1491):** "Stock options for venues, spaces, courts, etc should include 'Open, Fully Booked,
etc' Research with other platforms" — on the bowling center's product editor.

**Research:** schema.org `ItemAvailability` (InStock, LimitedAvailability, SoldOut, PreOrder/PreSale,
Discontinued); Eventbrite "Sold out", "Sales ended"; Playtomic "No slots available"; Google Business Profile
"Temporarily closed", "Permanently closed"; Peerspace blocks dates and pauses Instant Book (no status label).

**Change**

- `packages/contracts/src/product.ts`: `BOOKING_STOCK_STATUSES` (open, limited_availability, fully_booked,
  temporarily_closed, opening_soon, permanently_closed) appended to `STOCK_STATUSES`; `stockAvailabilityOf`
  (available / upcoming / paused / gone), `stockGiftable`, `FEED_HIDDEN_STOCK_STATUSES` derived (discontinued,
  permanently_closed), `BOOKING_CATEGORY_ROOTS`, `stockVocabularyOfRoot`, `stockStatusInVocabulary`.
- `apps/api/src/migrations/1789017700000-BookingStockStatuses.ts`: re-creates `products_stock_status_check`
  from the catalogue; no row rewritten; `down` refuses while a booking status is in use.
- Gift quote asks `stockGiftable`; OpenAPI and CHECK-catalogue snapshots updated.
- Business editor: the stock box follows the category (`stockVocabularyForCategory`, `stockStatusChoices`;
  `CategorySearchSelect.onChosen`), labelled "Availability" for booking roots, a saved status carried to its
  meaning there.
- Web product page and listing grid word all ten (en/es); the phone labels stock instead of the raw key.

**Open:** existing products are not converted (rollback safety); a data migration a release later can convert
the venue products. "Fully booked" is set by the business, not derived from the booking calendar.

**Evidence:** CI run 47724292139 success; `v0.7.109`, deploy run 47724296883 success. Prod: the owner's bowling
product (`Active Life › Bowling Alleys`) editor shows "Availability" with the six options, opening on `open`
(saved `in_stock`); nothing saved.
