- [ ] TASK-284 · EVT-25, BIZ-11 · **The calendar as the venues show it (q1498 (1)–(5), (7))** — a "Next day" row before starts past midnight; each free court's price for the slot; a venue's own blocks (blocked, coaching, open play, tournament: `venue_blocks`, folded into `cellHolds`, triggers both ways) named on the court they take; several courts at one start make one pick, sent to the edit page (`?units=`) and ticked on the hold; the month stops at the venue's booking window. Dashboard: Your own hours panel. PRD §12 q1498, PDD §8.5d.
- **Acceptance:** CI green; on prod with `venue_availability_calendar` on, a block shows as its kind and refuses a hold over it, a two-court pick holds those two courts.
- **Status (2026-12-12):** built; awaiting CI and the deploy (blocked on the `ghcr-pull` token).

Part: Part G
