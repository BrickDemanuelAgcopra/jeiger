- [ ] TASK-287 · BIZ-11, EVT-26 · **Venue promo codes (q1498 (9))** — behind `venue_promo_codes`: a venue makes codes (percent or amount off the courts, per offer, window, uses), stops and restarts them; an organizer types one on the hold; applied under the venue lock and copied to `venue_booking_promos`; the discount comes off the courts when the payment opens (card and QR rails). PRD §12 q1498, PDD §8.5d.
- **Acceptance:** CI green; on prod with the flag on, a code takes the stated money off a court payment and its uses count only standing bookings.
- **Status (2026-12-12):** built; awaiting CI and the deploy.

Part: Part G
