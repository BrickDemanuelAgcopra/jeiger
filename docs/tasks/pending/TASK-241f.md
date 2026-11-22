- [ ] TASK-241f · BIZ-10 · **Location-only listings** (ADR-180 §6). **Scope:** `businesses.venue_mode` bookable | location_only (owner toggle, admin audited); venue search shows places "Location only — no booking"; picking one stores `event_venue_setups.place_business_id` and fills the address with no `venue_business_id`; flag `venue_location_only` (off). **Acceptance:** a park marked location-only is picked in Create Event, the event shows its address, no venue request is made; CI run id green.

Part: Part G
