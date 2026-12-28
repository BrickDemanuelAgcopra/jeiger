- [ ] TASK-310 · BIZ-14 · **Phone: My businesses, messages and leads** (owner’s go-ahead 2026-12-28; PRD §12 q1512, PDD §8.16). `apps/mobile/app/b/`, the You tab, the `mobile_business` flag. After TASK-309.
- **Acceptance:**
  - A member sees My businesses with the flag on; nobody else does.
  - Only the sections their permissions allow at that listing are offered, and a business can be switched.
  - A thread is read, answered and given a lead status; an alert opens it.
  - Any other section opens the web dashboard.
  - Lint and typecheck clean locally; tests on CI.
- **State (2026-12-28):** code complete (828e47ad, 77b8bd52), CI 52208217862 green; v0.7.130 live (deploy 52211051099), `mobile_business` answers `false` in production. Android build 8 (`play-internal`, EAS 1c19eedc, commit 77b8bd52) released to Play internal testing 2026-12-28 01:55. **Left:** an iPhone build, a look at the screens on a phone, then the owner turns the flag on.

Part: Part H
