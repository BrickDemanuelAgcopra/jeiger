- [ ] TASK-243b · RST-6 · **Bowling lane rules: turnaround, bowlers per lane, neighbouring lanes** (ADR-181 §1).
- **Scope:** `business_venue_types.turnaround_minutes`, `max_per_unit`, `adjacency`; contracts `venueHoldSlot`, `venueUnitsNeeded`, `pickVenueUnits(…, { adjacency })`; the hold, the acceptance and the unit choices apply them; business venue form fields (en/es).
- **Acceptance:** an 8-bowler hold at a center with 6 per lane and adjacency required takes two neighbouring lanes; a booking 18:00–20:00 with 15 min turnaround refuses a 20:00 start on those lanes; CI run id green.

Part: Part G
