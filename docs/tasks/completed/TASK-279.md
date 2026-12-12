- [x] TASK-279 · 2026-12-12 · BIZ-11, TAX-5 · court details and a final-with-resale cancellation policy

**Owner (2026-12-12):** capture what court owners list (research: OpenCourt.ph); courts' default cancellation is "OpenCourt's 'final, with resale'" (PRD §12 q1497).

**Change:** court types gain `surface`, `court_rules` and `max_players_per_court` (`VENUE_COURT_DETAIL_FIELDS`, appended by `1789017910000-VenueCourtDetails` only where the key is absent); `business_venue_types.cancellation_policy` (`cutoff` | `final_resale`, every existing offer `cutoff`); the payment copies it (`1789017900000-VenuePaymentPolicy`) and `venueFacilityRefundable` never refunds an organizer's withdrawal under `final_resale`; the business Venue page proposes final, with resale for a new sport offer; the organizer's payment panel states the policy.

**Files:** `packages/contracts/src/venue-types.ts`, `venue-units.ts` (+ tests); `apps/api/src/migrations/1789017900000-VenuePaymentPolicy.ts`, `1789017910000-VenueCourtDetails.ts`; `modules/business/venue/{business-venue-type.entity,venue-offers.service}.ts`; `modules/restaurant/{entities/venue-booking-payment.entity,venue-booking-payment.service}.ts`; `apps/business/src/{components/venue/venue-form.tsx,lib/venue-form.ts}`, messages; `apps/web/src/components/events/venue-payment-panel.tsx`, messages; CHECK snapshot; two hand-listed suites.

**Verification:** CI run 49000000679 green (67d004f8..60025091). Released in v0.7.113, whose deploy (run 49002466660) was rolled back: the cluster's `ghcr-pull` token is refused by GHCR (403), so prod still runs v0.7.112.
