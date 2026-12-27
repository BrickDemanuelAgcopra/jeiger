- [ ] TASK-307 · AUTH-1, AUTH-2 · **The water pictures on the sign-in screens and in the phone app** (owner, 2026-12-27; PRD §12 q1510). `packages/contracts/src/liquid-shapes.ts`, `showcase.ts` (moved from `apps/web/src/lib`), `apps/web` `/login`, `apps/mobile/src/components/brand/LiquidProducts.tsx`, `app/(auth)/login.tsx`, `register.tsx`.
- **Acceptance:**
  - `/login` shows three random product pictures at a time, as `/register` does, never over the logo, the form or the "Hide pictures" button.
  - The phone app's sign-in and sign-up screens show them beside the logo and below the form, for 3 seconds a set, then three others.
  - On the phone they can be hidden, hold still under Reduce Motion, and stop while another screen covers this one.
  - Web and phone draw the same shapes from one table.
  - No Apple button is offered until the Apple Developer enrollment is approved and its credentials are deployed.
- **Shipped 2026-12-27, v0.7.126** (deploy run 52160541792; CI 52157622401 green on 35636d61). Seen on jeiger.com `/login` at 1440 and 390 px: three products a set, a different three next, none over the logo, the form or the button; "Hide pictures" removes them; Google is the only provider.
- **Phone:** Android build 7 (`play-internal`, EAS d81e3a11, commit 35636d61), released to Play internal testing 2026-12-27 15:17.
- **Open:** the sign-in and sign-up screens seen on a phone running build 7.

Part: Part H
