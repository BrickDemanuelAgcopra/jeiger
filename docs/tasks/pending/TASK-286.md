- [ ] TASK-286 · BIZ-11 · **Court rules agreed before holding (q1498 (8))** — an offer's `court_rules` (one per line, at most 8) are shown on the hold panel with one box; a hold without it is refused `rules`; the rules as agreed are copied to `venue_booking_rule_consents`. PRD §12 q1498, PDD §8.5d.
- **Acceptance:** CI green; on prod a venue with rules refuses a hold until the box is ticked, and the consent row exists.
- **Status (2026-12-12):** built; awaiting CI and the deploy.

Part: Part G
