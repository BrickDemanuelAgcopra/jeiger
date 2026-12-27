- [ ] TASK-306 · AUTH-1, AUTH-2, AUTH-3 · **Sign-up: an emailed code, Google repaired, a livelier page** (owner, 2026-12-27; PRD §12 q1509). `apps/api/src/modules/identity`, `packages/contracts/src/identity.ts`, `apps/web` `/register`, `/verify-email`, OAuth callback.
- **Acceptance:**
  - Registering emails a 6-digit code. Typing it on the page that follows confirms the address and goes to the profile (or to where the visitor was heading).
  - A page left waiting moves on by itself once the address is confirmed on another device, and on a refresh.
  - Google sign-up and sign-in complete on jeiger.com.
  - Google sign-in completes in the phone app, and an account registered there can type its code there.
  - `/register` shows three random product pictures in different places, sizes and water shapes, for 3 seconds, then three others; on a desktop and on a phone, never over the form.
  - The pictures can be hidden, and hold still under reduced motion.
- **Shipped 2026-12-27, v0.7.125** (deploy run 52144042579; CI 52141164415 and full run 52141195238 green on 1299b49a). Seen on jeiger.com: the pictures change and stay off the form at 1440 and 390 px; `/verify-email` serves the code form and the API refuses a wrong code; Google starts with the right return address; an `app.` answer is handed to `jeiger://auth`.
- **Phone:** Android build 6 (`play-internal`, EAS df0e6352, commit d2bf6a1b, CI 52147334823 green). Builds 4 and 5 failed on a Maven Central 429, fixed by `plugins/with-jitpack-only.js`.
- **Open:** the owner completes a Google sign-in on the web and on a phone running build 7 (build 6 was never released on Play, where testers had build 3 until 2026-12-27), and registers with a real inbox.

Part: Part H
