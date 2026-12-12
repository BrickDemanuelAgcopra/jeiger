- [x] TASK-280 · 2026-12-12 · EVT-25, RST-5 · venue availability calendar read

**Change:** `venueCalendarDays` (contracts, pure) over the venue's availability or opening hours, notice, booking window, turnaround and live cell holds — its free test is the hold's own `pickVenueUnits`; `GET /businesses/:businessId/venue-availability` (`@Public()`, by `venueTypeId` or `venueTypeKey`; 404 while `venue_availability_calendar` is off, for a type not offered, an external offer, a `places` type or a listing with no zone); config `venue.calendar_slot_minutes` (60), `venue.calendar_max_days` (42).

**Files:** `packages/contracts/src/venue-calendar.ts` (+ `test/venue-calendar.test.ts`), `config-keys.ts`, `flag-keys.ts`; `apps/api/src/modules/restaurant/venue-availability.{service,controller}.ts`, `restaurant.module.ts`; `modules/business/venue/venue.service.ts` (`calendarTerms`); OpenAPI surface; phase flag scripts.

**Verification:** CI run 49000000679 green. Released in v0.7.113; its deploy (run 49002466660) was rolled back for the GHCR pull token, so the route is not on prod yet.
