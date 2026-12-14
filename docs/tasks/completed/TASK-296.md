- [x] TASK-296 · 2026-12-14 · BIZ-12 · services: duration, price type, Book (E) · files: see Built below (commit fed6914b, fakes 65a6083b) · verification: CI run 49070720069 green on 65a6083b; duration and price walked on v0.7.116 (below); Book walked on v0.7.118 (deploy run 49203858800) 2026-12-14: with `appointments` declared on the test listing, `GET /products/5b9a4671…` answered `booking.takesAppointments: true` and the test haircut's page showed "45 min · from ₱250" and Book → `/biz/brick-agcopra/book`; that page opened and said the business does not take appointments on JEIGER, which is the listing's separate appointment-mode gate (q530), not this task's rule. Haircut archived again (404), answers cleared.

Opened as: TASK-296 · BIZ-12 · **Services: duration, price type, Book (E).** PDD §8.15 E, PRD §12 q1500. A product type of `kind = service` (Barber & Salon Services, Spa, Auto Service) asks for `duration_minutes` (or a range) and a `price_type`: fixed, starts at, or a range up to `price_max_minor`. A service has no stock and uses the booking status words. The web and phone product pages show "45 min · from ₱250" and Book, linking to `/biz/:slug/book` when the business takes appointments.

- **Acceptance:** a haircut shows its duration and "from" price. A range price requires a maximum at or above the minimum. Book opens the business's appointments. CI is green.

Part: Part G

**Built 2026-12-12** (not committed; tests are CI's):

- **Contracts:** `product-service-terms.ts` — `PRODUCT_PRICE_TYPES` (fixed | starts_at | range),
  `ProductServiceTermsSchema` (5–1440 min, "up to" ≥ duration, `priceMaxMinor` exactly for a range),
  `validateServiceTerms(terms, priceMinor)` (range max ≥ price; starts at / range need a price),
  `formatServiceTerms` / `formatServicePrice` / `formatServiceDuration(Range)` ("45 min · from ₱250",
  "1 h 30 min · ₱500", "30–60 min · ₱300–₱800"), words per surface. `product.ts`: `serviceTerms` on the
  product, write and summary schemas; `ProductBookingSchema` (`booking` on the view fields);
  `stockVocabularyFor(root, kind)` — a service is booked whatever its root, goods keep q1491.
- **Migration** `1789018400000-ProductServiceTerms`: `duration_minutes`, `duration_max_minutes`,
  `price_type` (`${list(PRODUCT_PRICE_TYPES)}`), `price_max_minor` + CHECKs; snapshot updated.
- **API:** `ProductTypeStore.serviceTermsFor/setServiceTerms` (raw SQL); `ProductTypeService.plan` refuses
  `service_terms_invalid` (field paths), `not_for_services` (unit price on a service),
  `service_terms_required` (live service without a duration, and at `setStatus('active')`); leaving a
  service clears the terms, becoming one clears the unit price; a price edit is judged against stored
  terms. Public `GET /products/:id` carries `serviceTerms` and, for a service, `booking`
  (`takesAppointments` = the listing declares `appointments`, `resolveBusinessActions`' Book rule, via
  `BusinessService.declaredAttributeKeys`; `businessSlug`). Search summaries carry `serviceTerms`.
- **Dashboard:** `ProductServiceTermsFields` (Duration, Up to, Price type, Maximum price for a range,
  preview) replaces the unit price box when the type is a service; booking stock words; en/es.
- **Web/phone:** the line under the title, booking words only, Book → `/biz/:slug/book` when the listing
  takes appointments; the catalogue grid shows "from ₱X" / a range.
- **Verification:** contracts build/typecheck/lint, api typecheck/lint, business typecheck/lint, web
  typecheck/lint, mobile typecheck/lint all exit 0; prettier --check clean. Unit tests added (contracts,
  API service, business component, web schema, phone screen) and one integration case — to run on CI.

**Walk 2026-12-13 (v0.7.116):** the service form (Duration, Up to, Price type) and the public "45 min · from ₱250" line, Specifications and option picker were seen on jeiger.com with a test haircut (archived). **Book was not seen and cannot be yet:** it needs the listing's `appointments` attribute, and production's attribute catalogue is empty (all eleven groups read "This group has no attributes" in admin). Unblocked by TASK-291 (seed Yelp's attributes); then declare it on a test listing and check Book → the book page.
