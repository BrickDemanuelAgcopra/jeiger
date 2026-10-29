- [x] TASK-198c · 2026-10-28 · AUTH-1 · PRD §12 q1305 · `apps/business/src/components/auth/sign-up-form.tsx`, `apps/business/test/unit/sign-up-form.test.tsx` (new), `.claude/rules/web-consoles.md` · **The inline sign-in on `/signup` is filled with the address that was submitted, even one typed before hydration.** Verification: format, lint and typecheck locally; unit and Playwright in the PR's CI run.

  - **Found:** `business/e2e/sign-up.spec.ts:77` failed its first WebKit try on every main run since TASK-198 merged (40520872259 job 122287530981, 40644408856 job 122679924942), and all three tries in the nightly 40647159692 (job 122704428934): the inline sign-in's email was `""`.
  - **Cause:** the form carried the address in React state set by `onChange`. Under load, Playwright filled the field before hydration. The DOM held the address and the submit's `FormData` sent it, so the API answered `email_taken`, but no change handler had run, and the inline form's `defaultValue` was the empty state. A browser that autofills before hydration does the same to a person.
  - **Fix:** the email control is uncontrolled; `onSubmit` reads the address from the `FormData` it dispatches and keeps that for the inline sign-in. The PII rule is unchanged: the address still never enters a URL.
  - **Tests:** unit `sign-up-form.test.tsx` sets the control's value with no change event, submits, and expects the inline sign-in to hold that address; it is not run locally, so its first run is the PR's CI. The e2e is unchanged.
  - **Verification:** locally only format, lint and typecheck (owner ruling 2026-10-25). Unit and e2e: the PR's CI run.
  - **WebKit, first try (prod operator confirmed 2026-10-29):** main push run 40736678806 (bd51004f), "Playwright (business 2/2, webkit)" job 123023350080: `sign-up.spec.ts:77` ✓ 7.9 s, expected 122, flaky 0, unexpected 0. PR #178 CI: run 40669916571.

Part: Part I
