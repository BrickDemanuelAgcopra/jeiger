- [ ] TASK-280 · EVT-25, RST-5 · **Venue availability API** (owner, 2026-12-12: "the booking dates should state whether the courts are open/available on those dates"). PRD §12 q1493, PDD §8.5d.
- **Scope:** contracts `venueAvailabilityDays` (pure; property: every start it calls free is one `pickVenueUnits` can take); `GET /businesses/:businessId/venue-availability` (`@Public()`); config `venue.calendar_slot_minutes` (60), `venue.calendar_max_days` (42); flag `venue_availability_calendar` (off).
- **Acceptance:** unit tests for open/limited/full/closed/unavailable days, turnaround, shared cells and DST; the route answers 404 for a type not offered; CI run id green.

Part: Part G
