- [x] TASK-222 · 2026-10-31 · CS-8 · PAY-3 · PRD §12 q1341 (owner, 2026-10-31: option B), q1342 (new) · **A venueless Meetup pays its organizer.** Flag `meetup_organizer_payee` (off). `settlements.payee_user_id` (migration `1789012850000`, additive; at most one payee); `SettlementService.open` charges every guest but the organizer; the charge, hold release and payout ask `payeePayable()`; the payout goes to the organizer's own Connect account less the `commission_costshare` fees, with no venue commission and no booking check; Send of a venueless Meetup (any scheme but `ORGANIZER_ALL`) is refused `payout_account_required` until the organizer can be paid, and the web Send panel offers the payout setup in place (en + es); the admin settlement view gains `payeeUserId`. Acceptance: unit tests (open / charge / payout / Send gate, mutation-checked), CI green on the push, then the flag turned on in prod by its own step.

Part: Part H

## Verification (2026-10-31)

- Local: `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0 on the combined main.
- CI **41237469448** on `a3f49c00`: every job green, including the API unit and integration parts, web/packages and native unit tests, and all six Playwright shards on WebKit.
- Released as **v0.7.14**: deploy 41245016746, smoke 29 passed / 0 failed against v0.7.14 in prod.
- Prod flags: `infra/k8s/data/evidence/meetup-flags-prod-2026-10-31.blocks.txt` (V0 taken 2026-10-31T22:05Z on v0.7.14; F1/F2 are the owner's).
- Unit: `settlement-organizer-payee.test.ts` 9/9 and `organizer-payout-send.test.ts` 4/4; mutation (the payee helper returning nobody) turned 4 red.
