- [x] TASK-236 · 2026-11-20 · AUTH-1 · AUTH-2 · PRD §12 q1340 · apps/web/messages/en.json, apps/web/messages/es.json, apps/web/test/unit/phone-otp-captcha.test.tsx, docs/JEIGER_PRD.md · verification:
  - `pnpm --filter @jeiger/web lint` and `typecheck` clean; prettier check clean on the four files.
  - Unit test `phone-otp-captcha.test.tsx` now also asserts "message frequency varies"; it runs on CI (tests run on the CI box only, owner 2026-10-25): ci.yml run 44753579415 on 1f444934 was still queued when this record was written. It was cancelled; runs on main stopped at unrelated red packages until TASK-237 and the TASK-231 test fixes. **CI run 44771806852 (f3e20b78): `test/unit/phone-otp-captcha.test.tsx` passed (4 tests).**
  - Released as `v0.7.38`: `deploy.yml` run 44753636150 completed with success (build, Helm, smoke).
  - Live check (2026-11-20): `curl https://jeiger.com/register/phone` contains "message frequency varies with how often you ask for a code."
  - Owner test (2026-11-20): a US phone sign-up on prod received the code and registered successfully.
  - Telnyx was asked (from support@, on the CWQT914 thread) to apply the record corrections with the new sentence, or to tell us first if that needs a resubmission or a fee.

  Original task:
  - [ ] TASK-236 · AUTH-1 · AUTH-2 · PRD §12 q1340 · **The phone form's SMS consent states message frequency** (owner, 2026-11-20).
  - **Why:** campaign CWQT914 is approved. Telnyx's pre-flight check of https://jeiger.com/register/phone found every required item except an explicit message-frequency line ("Message frequency may vary" or similar). It called this advisory, but carriers compare the page with the campaign record.
  - **Scope:** `auth.phone.smsConsent` in en and es gets one clause saying message frequency varies with how often the person asks for a code. The unit test asserts it, and PRD q1340 records it. Telnyx also suggested an unchecked opt-in checkbox; it was not added (q1340 says why).
  - **Acceptance:** the live /register/phone shows the new clause in English and Spanish.

Part: Part G
