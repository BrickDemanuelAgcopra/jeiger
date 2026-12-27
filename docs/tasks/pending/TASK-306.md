- [ ] TASK-306 · AUTH-1, AUTH-2, AUTH-3 · **Sign-up: an emailed code, Google repaired, a livelier page** (owner, 2026-12-27; PRD §12 q1509). `apps/api/src/modules/identity`, `packages/contracts/src/identity.ts`, `apps/web` `/register`, `/verify-email`, OAuth callback.
- **Acceptance:**
  - Registering emails a 6-digit code. Typing it on the page that follows confirms the address and goes to the profile (or to where the visitor was heading).
  - A page left waiting moves on by itself once the address is confirmed on another device, and on a refresh.
  - Google sign-up and sign-in complete on jeiger.com.
  - Google sign-in completes in the phone app, and an account registered there can type its code there.
  - `/register` shows three random product pictures in different places, sizes and water shapes, for 3 seconds, then three others; on a desktop and on a phone, never over the form.
  - The pictures can be hidden, and hold still under reduced motion.

Part: Part H
