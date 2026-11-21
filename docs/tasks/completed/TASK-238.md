- [x] TASK-238 · 2026-11-21 · AUTH-1 · packages/contracts/src/identity.ts, packages/contracts/test/identity.test.ts, apps/api/src/modules/identity/{crypto/password-hasher.ts,auth-error.mapper.ts,phone.service.ts,registration.service.ts}, apps/api/src/modules/identity/scripts/names-revealing-passwords{,.lib}.ts, apps/api/package.json, apps/api/test/modules/identity/{services,names-revealing-passwords}.test.ts, apps/api/test/infra/script-mode.test.ts, apps/web/src/actions/auth.actions.ts, apps/web/src/components/auth/phone-otp-form.tsx · verification:
  - `pnpm --filter @jeiger/contracts|@jeiger/api|@jeiger/web typecheck` and `lint` clean; prettier clean on every touched file. Unit tests run on CI (owner, 2026-10-25).
  - Prod evidence for the defect (2026-11-21): `/profile` for the owner's account was sent a 14-character `displayName` by the server (`input.defaultValue === input.value`, `:autofill` false), read in Chrome without printing the value.

  Original task:
  - [ ] TASK-238 · AUTH-1 · **A display name can never hold the password** (owner, 2026-11-21).
  - **Why:** the owner's prod account showed their password as their display name. Every layer from the form to the database stores the name box as the name. The value was in the name box: on the phone sign-up's code step, Display name sat directly below Password, where a browser's suggested password can fill it. A name is public (profiles, events, invitations) and `users.display_name` goes into account emails and the admin console.
  - **Scope:**
    1. One contracts rule, `displayNameRevealsPassword` (the name, trimmed and case-folded, contains the whole password), asked by the web's email and phone register actions (a field error on `displayName` before any request) and by the API's `RegistrationService` and `PhoneService` (`DisplayNameRevealsPasswordError` → 400, `reason: display_name_is_password`).
    2. The phone code step puts Display name above Password, as the email form does.
    3. `identity:names-revealing-passwords [--clear]`: checks every account's `users` and `profiles` names against its own Argon2 hash (as stored and trimmed) and prints only account ids. `--clear` sets the matching names to `NULL` so the person can set a new one. Run in an `api-core` pod after the release.
  - **Acceptance:** a sign-up whose name contains its password is refused beside the name box on web and by the API; the script reports and clears the owner's account on prod.

Part: Part G
