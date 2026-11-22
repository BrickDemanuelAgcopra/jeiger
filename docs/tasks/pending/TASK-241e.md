- [ ] TASK-241e · BIZ-9 · **Venue verification tiers** (ADR-180 §6). **Scope:** `venueTier()` in contracts; tier on venue search results and `minTier` filter; an unclaimed listing receives no request; instant booking gated by `venue.instant_book_min_tier`; tier badge on web, tier column in admin; flag `venue_tiers` (off). **Acceptance:** an unclaimed venue shows "Listed" and cannot be requested; a verified one shows "Verified" and may turn on instant booking; CI run id green.

Part: Part G
