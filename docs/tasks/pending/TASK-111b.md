- [ ] TASK-111b · AUTH-2 · AUTH-4 · PRD §12 q1221 (TASK-111's follow-up; prod operator, 2026-10-29) · **The phone code's CAPTCHA, everywhere it is asked for.** `POST /auth/phone/start` is `@RequiresCaptcha('otp_start')` and `POST /auth/phone/resend` is `@RequiresCaptcha('otp_resend')`. `security.captcha_required_on` defaults to `['registration', 'otp_resend']`, so by default only the resend demands a solution; `otp_start` does once an administrator adds it. PR #186 made the consumer web's resend form send one. Two gaps remain, and both only bite once a CAPTCHA provider is deployed (prod has none today):
  1. **Mobile.** `apps/mobile/app/(auth)/phone.tsx` calls `startPhoneOtp({ phone })` and `resendPhoneOtp({ challengeId })` with no `captchaToken`, though `lib/api/identity.ts` already accepts one. So the resend is refused by default, and the start too if `otp_start` is added. The app needs a native widget for the provider the web uses. Before any code, record which widget, verified against the installed packages or the provider's official docs (Expo-compatible, no ejecting, and how its token reaches the same `@RequiresCaptcha` check). **Any new dependency goes to the prod operator first, before it is added.**
  2. **Web reset after a refusal.** When a start or resend is refused (CAPTCHA rejected, the 60 s cooldown, the IP limit), `CaptchaField` keeps the token it already spent, so the next press is refused too. Reset the widget when the action returns an error result, with a test that fails on main first.

  **Acceptance:**
  - With a CAPTCHA provider configured, a phone start and a resend each succeed on web and on mobile.
  - A refused attempt followed by a retry succeeds without reloading the page or screen.
  - Each fix has a test that fails without it. The native widget's choice and its docs URL are written in this task's record.

Part: Part G
