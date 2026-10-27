- [ ] TASK-198 · AUTH-1 · PRD §12 q1305, q1306 · **Business sign-up on business.jeiger.com.** `/login` gets "New to JEIGER? Create a business account" → `/signup`. Same fields, password rules, consent and email verification as the consumer register, through the business BFF to the existing `POST /auth/register` (no new table, no migration).
  - **409 `email_taken`:** "You already have a JEIGER account with this email. Sign in with that account." with Sign in prefilled and `next=/start`. The text is identical whatever the account type, and the stricter `/auth/*` throttle stays.
  - **Not registered:** the account is created and signed in, then goes to `/start`, the Add / Claim page that already exists (reused; nothing new built there). The same login works on jeiger.com.
  - **No `signup_surface` column.**
  - **Docs first,** as the PR's first commit: feature map §8 row, PRD §12 q1305 (the sign-up rule) and q1306 (= Option A: business-plan capabilities resolve from the business being acted on; owner, 2026-10-26).
  - **Playwright** (Chromium + WebKit, on the VPS): a new email → `/start`; a consumer email → the message → Sign in → `/start`; the consumer site signs in with the business-made account.
  - Prod operator, 2026-10-26: approved, right after TASK-199.

Part: Part I
