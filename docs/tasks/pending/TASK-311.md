- [ ] TASK-311 · BIZ-14 · **Phone: venue bookings, reservations and the waitlist** (owner’s go-ahead 2026-12-28; PRD §12 q1512, PDD §8.16). `apps/mobile/app/b/`. After TASK-310.
- **Acceptance:**
  - A booking request is accepted, declined or given another time.
  - The day’s reservations and the waitlist are run from the phone, offering only the actions the API would accept.
  - Dates and times are the venue’s own.
  - Lint and typecheck clean locally; tests on CI.
- **State (2026-12-28):** code complete (687eb964), CI 52246574721 green; no API change, so nothing to deploy. Android build 9 carries the screens (Play internal testing, 2026-12-28 04:26). **Left:** an iPhone build, a look at the screens on a phone, then the owner turns `mobile_business` on.

Part: Part H
