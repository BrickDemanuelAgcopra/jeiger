- [ ] TASK-312 · BIZ-14 · **Phone: redeem a gift and reply to reviews** (proposed 2026-12-27; owner’s go-ahead 2026-12-28; PRD §12 q1512, PDD §8.16). `apps/mobile/app/b/`. After TASK-310.
- **Acceptance:**
  - A gift code is typed or scanned and redeemed once; spent, expired and held codes each say so.
  - A review is read and answered, in the audiences the API allows.
  - Lint and typecheck clean locally; tests on CI.
- **State (2026-12-28):** code complete (47995d0d), CI 52256819334 green; v0.7.131 live (deploy 52260638467, smoke 29/29), which carries the gift code's QR on the web. Android build 9 (`play-internal`, EAS 97119930, commit 47995d0d) released to Play internal testing 2026-12-28 04:26. **Left:** an iPhone build, a look at the screens on a phone with a real scan, then the owner turns `mobile_business` on.

Part: Part H
