- [x] TASK-031 · 2026-09-11 · CFG-1, CFG-2, FLAG-1, AUTH-7 · 107 files in `apps/admin` plus 9 edited elsewhere, listed below · all three acceptance criteria executed in a real browser; `pnpm lint typecheck test` green (141 admin unit tests, 3 827 api, 1 002 contracts, 278 ui, 195 web, 64 config); 46 Playwright tests across Chromium and WebKit against a real API, PostgreSQL and Redis; 613 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch; two defects found and fixed in code this prompt consumes

  **Prompt:** P31 · **Commits:** `ee14a8b` feat(api,contracts) the two reads, `d860470` feat(api,contracts,config) `userId` and `adminEnvSchema`, `bc71316` fix(api,ui) the throttle bucket and the cascade layer, `f2839ec` feat(admin) the console, and this entry's own docs commit. · **Requirements:** `CFG-1` (central settings), `CFG-2` (roles, permissions, audit), `FLAG-1` (feature flags), `AUTH-7` (support console, impersonation) · **Design:** CLAUDE.md (Frontend) · Feature map §38, §40 · **ADR-038**

  **The three acceptance criteria, executed**

  1. **Toggle a flag and see `/flags/evaluate` change.** `e2e/flags.spec.ts`. End to end through the chain that matters: the console's form → a Server Action that checks CSRF and the permission → `PUT /admin/flags/:key` → a `feature_flags` row and an `admin_audit` row in one transaction → the `DEL flags:v1:<key>` that busts the 60-second Redis cache → the **public** `/flags/evaluate`, read with no session at all. Two more tests assert that removing the row returns the flag to its shipped default (off, which the button says) and that the change is in the audit log with both sides of it.
  2. **Edit config with audit diff visible.** `e2e/config.spec.ts`. Two edits so the entry has a real `before` rather than `null`, then the audit viewer filtered to `config` / `rps.best_of@global`, with the disclosure opened and both values asserted in the diff table. This is the criterion that needed `GET /admin/audit`. A second test asserts an even value is refused with the **catalogue's own** reason ("best_of must be odd so a match cannot draw") rather than a generic 422, and a third that the per-row history link lands on that row's entries.
  3. **Read-only Auditor sees read-only UI.** `e2e/readonly.spec.ts`, five tests. The values render, no editor is drawn, and the missing permission is _named_ on screen rather than silently absent. The last one is the one worth having: it forces the write at the API with that account's own token and asserts **403**, then asserts the read it does hold still answers 200 — so the refusal is about the permission rather than about a broken account.

  Plus `e2e/a11y.spec.ts` (axe over fifteen screens, one `<h1>` each, the skip link, the sidebar landmark) and `e2e/csp.spec.ts` (the report-only policy clean across ten screens, the hardening headers, the signed-out redirect, and the catch-all's 404 behaviour).

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            @jeiger/config     Tests   64 passed (64)
                         @jeiger/contracts  Tests 1002 passed (1002)
                         @jeiger/ui         Tests  278 passed (278)
                         @jeiger/web        Tests  195 passed (195)
                         @jeiger/admin      Tests  141 passed (141)
                         @jeiger/api        Tests 3827 passed | 1 skipped (3828)

  $ pnpm --filter @jeiger/admin build        ✓ 19 routes
  $ pnpm --filter @jeiger/admin test:e2e     # chromium + webkit, real API + Postgres + Redis
                         46 passed (3.7m)

  $ pnpm --filter @jeiger/web test:e2e -- a11y csp   # the shared-package change, regression-checked
                         39 passed (1.6m)

  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                         Tests      613 passed | 6 skipped (619)
                         Duration   835.12s
  ```

  **What was built**

  `apps/admin` gains 19 routes and the whole of feature map §40. The scaffold is P28's security shape adapted rather than shared — its own `proxy.ts`, `lib/security/*`, `lib/server/*` and `next.config.ts` — because the two are separate deployables with separate cookies and separate CSP origins, and a shared package would couple two apps' security boundaries to one release.

  Built consoles: **Dashboard** (store health, the flag catalogue's split, overridden config keys, moderation queue depths, recent audit rows — and an honest statement of the two tiles that need TASK-089); **Users** (exact-match search, the seven §40 cohorts, an account viewer with roles, enforcement and impersonation); **System** (Feature Flags with a targeting editor, Global Settings, Security, Cron, Maintenance, Roles & Permissions, Support Console, Audit Logs, Health). Experiments is the placeholder the prompt asks for, named to TASK-105.

  **The two API reads this needed, added first**

  Nothing let a client learn its own roles — `Principal.roles` is built per request and `AuthenticatedUser` omits it — so `GET /me/roles` is new: authenticated, no `@AdminOnly()`, permissions **derived** from the catalogue so the Read-only Auditor is correct by construction. And `permission.audit.read` had been catalogued since P13 and gated nothing, so `GET /admin/audit` is new: keyset-paged on `(at, id)`, filterable on the two indexes the table carries, and with **no write route of any kind**.

  **Two defects found in code this prompt consumes**

  `GET /me/mfa` inherited its controller's `auth` throttle bucket — 20 a minute, sized for credential stuffing — and a console that reads it before rendering a gated surface hit 429 within a few page views and correctly failed closed, which looked like a broken 2FA gate. Fixed with a new `@DefaultThrottle()`.

  `@jeiger/ui`'s base rules were **unlayered**, and unlayered CSS beats every cascade layer whatever the specificity — so `a { text-decoration: none }` won against Tailwind's `.underline`, which means `hover:underline` on a link had never worked anywhere in this platform and neither had a colour utility on an `<a>`. Found by axe reporting `link-in-text-block` on a link whose class list said `underline`. Now `@layer base`; `apps/web`'s own axe and CSP sweeps pass unchanged.

  **Files touched**
  - `apps/admin` (new): `next.config.ts`, `postcss.config.mjs`, `vitest.config.ts`, `playwright.config.ts`, `scripts/serve-standalone.mjs`; `src/proxy.ts`; `src/lib/` (`nav.ts`, `routes.ts`, `cookies.ts`, `csrf-field.ts`, `ip-allowlist.ts`, `audit-diff.ts`, `operator.ts`, `maintenance.ts`, `zod-config.ts`, `security/{csp,headers,csrf-token}.ts`); `src/lib/server/` (`env`, `api-client`, `session`, `csrf`, `bff`, `read`, `roles`, `mfa`, `flags`, `config`, `audit`, `users`, `support`, `health`, `dashboard`); `src/actions/` (`action-result`, `guard`, `session`, `flags`, `config`, `roles`, `users`, `maintenance`); `src/components/` (13); `src/app/` (19 routes plus the shell, error boundaries and two route handlers); `test/unit/` (7 suites); `e2e/` (5 specs and 3 support modules).
  - `apps/api`: `modules/config/rbac/me-roles.controller.ts`, `modules/config/rbac/dto/rbac.dto.ts`, `modules/identity/mfa/me-mfa.controller.ts`, `security/throttle-buckets.ts`, `test/throttle-buckets.test.ts`, `test/modules/config/me-roles.controller.test.ts`, `test/infra/dockerfiles.test.ts`.
  - `packages/contracts`: `src/rbac.ts` (`MyRolesSchema.userId`). `packages/config`: `src/env.schema.ts` (`adminEnvSchema`), `test/env.schema.test.ts`. `packages/ui`: `src/styles/tokens.css`.
  - `infra/docker/images.json` (`web-admin` buildable). `docs/adr/ADR-038-admin-console.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 questions 135–145).
