- [ ] TASK-241g · REV-4 · **Verified-booking reviews** (ADR-180 §7). **Scope:** `review_verified_bookings`; `ReviewVerificationRegistry` (content) the restaurant registers into; `review.verified_window_days` (365), `review.business_verified_only` (false); `verifiedBooking` on review views, web chip + filter; flag `reviews_verified_booking` (off). **Acceptance:** after an event at a venue, the organizer\x27s review shows "Verified booking" and a stranger\x27s does not; with the switch on the stranger is refused; CI run id green.

Part: Part G
