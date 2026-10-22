- [x] TASK-013 · 2026-09-08 · AUTH-7, CFG-2 · PDD §6 (steps 2 and 5), §5.2, §15 · Feature map §1, §10, §38 · 64 files, listed below · contracts 357/357 · api unit 1617/1617 across 94 files · api integration 159/159 across 12 files under Testcontainers · coverage 90.46 stmts / 81.47 branches / 91.48 funcs / 91.33 lines · every `@AdminOnly()` route reachable by the right internal role for the first time since P07

  **What this closes.** Since P07 every admin route answered **403 to everybody** — `AdminGuard` read
  `request.user.roles` and nothing filled it in — and `admin_audit.actor_id` was hard-coded `null` on
  all four consoles. P13 replaces the placeholder with the real thing: a sourced role and permission
  catalogue, a scoped `RolesGuard`, `Principal.roles` from `user_roles`, the `AUTH-7` support console,
  a country and age eligibility engine registered as PDD §6 step 2, audited impersonation, and feature
  map §38's business team.

  **Decisions worth naming** (all recorded in `docs/adr/ADR-020-rbac-and-impersonation.md`, and the
  three that were genuinely underspecified in PRD §12 questions **30–32**):

  - **The catalogue is code; the tables are for the auditor.** `packages/contracts/src/rbac.ts` holds
    30 roles and 48 permissions; `roles`/`permissions`/`role_permissions` are **upserted** from it on
    every deploy — inverting the `DO NOTHING` rule the config and flag seeders follow, because those
    rows are administrator decisions and these are a copy of the code. `user_roles` is never touched by
    a seeder.
  - **The Read-only Auditor is derived, not listed** — every internal permission whose `mutating` flag
    is false. A mutating permission added by a later prompt is outside its grant the moment it is
    catalogued, which is what makes the acceptance criterion a property rather than a promise.
  - **A permission is always asked at a scope.** `RolesGuard` calls
    `RbacService.can(userId, permission, scopeId)` rather than deriving from `principal.roles`, because
    the derived answer is scope-blind: a Manager of one business would satisfy
    `permission.business.edit` on another business's route. `scope_id NULL` means every scope, which is
    how the Super Admin works with **no special case in the resolver**.
  - **Roles are read per request and fail closed.** Not a token claim — a revoked role has to stop
    working on the next request, not at the next expiry. The asymmetry with `RevocationCache` (which
    fails _open_) is deliberate and asserted: an unreachable revocation marker that refused everything
    would turn a Redis blip into an outage; an unreachable role store that _granted_ roles would hand
    out administrative power during that same incident.
  - **An impersonation is a real, revocable session** with no refresh token, carrying `act`/`imp`
    (`AUTH-7`'s "banner flag in JWT"). Five refusals: a reason is mandatory, an internal-role holder may
    not be impersonated (otherwise it is a two-step escalation to Super Admin), an operator may not
    impersonate themselves, chaining is refused, and `RolesGuard` refuses every gated route to an
    impersonated session. `DELETE /me/impersonation` is deliberately **outside** `@AdminOnly()` — the
    caller holds a principal for the subject, so a stop route on the admin controller would be refused
    by the very guard that makes impersonation safe.
  - **Age eligibility denies with reason `geo`** because `DENY_REASONS` is closed by PDD §6 and step 2
    is where an availability rule acts. `eligibility_rules` ships **empty**, `deny` wins over `allow`,
    and a `deny` rule whose dimension the context cannot answer still denies — so an age rule written
    today refuses everybody until P18 stores a birthdate, which is the fail-closed reading
    CLAUDE.md's "age gating enforced server-side" requires.

  **Acceptance criteria, each against the evidence:**

  - **"matrix unit tests"** — `packages/contracts/test/rbac.test.ts`, 38 assertions over the catalogue:
    the sixteen internal roles in feature map §38's order, the eight-rung ladder in §38's order, §10's
    six organizer roles; Super Admin holds all 48 permissions and Read-only Auditor holds none that
    mutate; Owner ⊇ every other business role and Owner ⊇ Administrator ⊇ Manager; only the Primary
    Organizer may close, transfer or change privacy; only the Super Admin may assign roles; no role
    holds a permission outside its own scope (Super Admin excepted, by name); every gated feature key's
    audience is exactly `['business']`. `test/modules/config/rbac/rbac-defaults.test.ts` proves the
    seeder sends the same matrix, and `test/integration/rbac.integration.test.ts` proves the _database_
    agrees cell for cell.
  - **"impersonation without reason → 400"** — three levels. `ImpersonationStartDto` requires a reason
    of at least 10 characters, so the global `ValidationPipe` refuses before a handler runs
    (`test/modules/identity/admin-users.test.ts`); `ImpersonationService.requireReasonLength` applies
    `security.impersonation_reason_min_length`, which may only _raise_ the floor; and
    `test/admin-routes.e2e.test.ts` asserts the published OpenAPI schema marks `reason` required with
    `minLength: 10`.
  - **"every admin mutation writes `admin_audit`"** — `RbacService.grant`/`revoke`,
    `EligibilityService.create`/`update`/`remove` and `AdminUsersService.changeStatus` all write inside
    their own transaction (unit-tested for `inTransaction: true`), and impersonation writes at both
    ends. The integration suite proves a real grant and revoke produce `role.grant` and `role.revoke`
    rows attributed to the actor, that a failed grant leaves **no** audit row, and that the P07
    append-only trigger still refuses `UPDATE` and `DELETE` on a P13 row. The three pre-existing
    consoles now pass a real `principal.id` where they passed `null`.
  - **"Read-only Auditor cannot mutate anything (test sweep over admin routes)"** —
    `test/admin-routes.e2e.test.ts` boots `createApp()`, walks every controller Nest instantiated via
    `ModulesContainer`, and asserts: it found all seven admin controllers (so a green sweep means
    something), every `@AdminOnly()` route declares a catalogued permission, **no non-GET route is
    gated by a permission in `READ_ONLY_PERMISSIONS`**, every mutating admin route is gated by a
    `mutating` one, and every `scopeParam` names a parameter its path actually declares. The
    integration suite asserts the same in SQL against the seeded matrix.

  **Files — `packages/contracts` (3 new, 3 modified, 2 new test files)**

  - new: `src/rbac.ts` (30 roles, 48 permissions, `BUSINESS_MODULES`, `rbacAllows`, `grantAllows`,
    the wire shapes), `src/eligibility.ts` (`evaluateEligibility`, `ageInYears`),
    `src/admin-users.ts` (`AdminUserSummary`, the four verbs, `ImpersonationSession`, the mandatory
    reason)
  - modified: `src/index.ts`, `src/account-data.ts` (six `AUTH-7` activity actions),
    `src/config-keys.ts` (`security.impersonation_ttl_minutes = 15`,
    `security.impersonation_reason_min_length = 10`)
  - tests: `test/rbac.test.ts`, `test/eligibility.test.ts`

  **Files — `apps/api` (24 new source, 1 deleted, 20 modified source, 10 new tests, 12 modified tests)**

  - `src/modules/config/rbac/`: `entities/{role,permission,role-permission,user-role}.entity.ts`,
    `rbac.types.ts`, `rbac-cache.ts`, `rbac.service.ts`, `roles.guard.ts`, `admin-roles.controller.ts`,
    `dto/rbac.dto.ts`, `rbac-data-rights.contributor.ts`, `seed/rbac-defaults.ts`
  - `src/modules/config/eligibility/`: `entities/eligibility-rule.entity.ts`, `eligibility.service.ts`,
    `eligibility.hook.ts`, `admin-eligibility.controller.ts`, `dto/eligibility.dto.ts`
  - `src/modules/entitlement/geo/`: `geo-eligibility.registry.ts`, `geo-eligibility.types.ts`
  - `src/modules/identity/admin/`: `admin-users.service.ts`, `admin-users.controller.ts`,
    `impersonation.service.ts`, `me-impersonation.controller.ts`; plus `dto/admin-users.dto.ts`
  - `src/modules/business/`: `business.module.ts`, `business-team.controller.ts`,
    `dto/business-team.dto.ts`
  - `src/migrations/1789000600000-CreateRbacAndEligibility.ts`
  - **deleted:** `src/modules/config/guards/admin.guard.ts` (the P07 placeholder) and its test
  - modified: `config.module.ts`, `admin-config.controller.ts`, `flags/admin-flags.controller.ts`,
    `notification/admin-notification-templates.controller.ts`,
    `identity/account/admin-data-requests.controller.ts`, `identity/identity.service.ts`,
    `identity/identity.types.ts`, `identity/identity.module.ts`,
    `identity/entities/user-session.entity.ts`, `identity/session/session.service.ts`,
    `identity/tokens/access-token.service.ts`, `identity/mfa/mfa.service.ts`,
    `entitlement/entitlement.module.ts`, `app.module.ts`, `api-worker.module.ts`,
    `infra/database/entity-registry.ts`, `infra/database/scripts/seed.ts`, `vitest.config.ts`,
    and four module READMEs
  - tests: `test/admin-routes.e2e.test.ts`, `test/integration/rbac.integration.test.ts`,
    `test/modules/config/rbac/{rbac.service,roles.guard,rbac-defaults,rbac.dto,admin-roles.controller}.test.ts`
    plus `support/fakes.ts`, `test/modules/config/eligibility.test.ts`,
    `test/modules/entitlement/geo-eligibility.test.ts`,
    `test/modules/identity/{admin-users,admin-users.controller}.test.ts`

  **Docs:** `docs/adr/ADR-020-rbac-and-impersonation.md` (new, 13 decisions) · `docs/adr/README.md`
  (ADR-019 was missing from the index as well as ADR-020) · `docs/JEIGER_PRD.md` §12 questions 30–32
  and their §12.1 rows · `CLAUDE.md` gains the RBAC pattern paragraph and the step-2 note.

  **Verification, executed**

  ```
  pnpm lint          10 tasks successful — 0 warnings, 0 errors across every workspace
  pnpm typecheck     12 tasks successful
  pnpm test          contracts 357/357 (18 files) · api 1617/1617 (94 files)
                     ui 180/180 · ui-native 309/309 · config 3 files
  pnpm --filter api test:integration
                     12 files, 159/159 under Testcontainers (Postgres, Redis, Cassandra, OpenSearch, MinIO)
  pnpm --filter api test:cov
                     Statements 90.46% (4186/4627) · Branches 81.47% (2076/2548)
                     Functions  91.48% (1117/1221) · Lines    91.33% (3869/4236)
  ```

  **Things worth knowing**

  - **A doubly-attached guard runs twice, and it was measured rather than assumed.** A controller
    marked `@AdminOnly()` whose handler carries `@RequiresPermission()` attaches `RolesGuard` at both
    levels, and Nest concatenates the two lists rather than deduplicating them — a throwaway probe
    counted 3 runs for one request with a global, a class-level and a method-level attachment. Both
    runs of ours read the same metadata and reach the same answer, so the second was pure cost: one
    extra Redis round trip on every admin request. `RolesGuard` now memoises its verdict on the request
    object under `Symbol.for('jeiger:rolesGuard:allowed')`, with a test for both the memo and the fact
    that it does not survive into the next request.
  - **A token carrying `imp` without a usable `act` is now refused outright.** The first draft mapped
    it to an empty operator id, which would have put an unusable value in `admin_audit`; the other
    reading — treating it as an ordinary session — would have dropped the banner and the guard's
    refusal. Neither is safe, so `AccessTokenService.verify` throws, exactly as it does for a wrong
    `typ`.
  - **Customer Support and Security were given `permission.user.reinstate`.** The first draft left
    `reinstate` with Trust & Safety alone, which meant a role that could suspend could not undo it —
    turning every mistaken suspension into a Trust & Safety ticket. Banning and unbanning stay with
    Trust & Safety, which is the split §38 actually draws.
  - **`ConfigModule` imports `EntitlementModule` explicitly** even though it is `@Global()`, because
    `EligibilityHook` is a provider of `ConfigModule` and depends on it. Relying on globality made
    `notification-worker` — which loads `ConfigModule` for `ConfigStore` and nothing else — fail to
    start with a resolution error naming a module it has no reason to know about;
    `composition-roots.test.ts` caught it.
  - **Two erasure integration tests failed once and have not since.** On the first run after the P13
    migration was added to `account-erasure.integration.test.ts`'s setup, "builds an export that
    satisfies its contract" and "writes the export to the account's own prefix" failed; both touch
    MinIO. Three subsequent runs — the file in isolation and the whole suite twice — were green
    (12/12 files, 159/159). Recorded rather than explained: it was not reproduced, and both tests
    concern object storage rather than anything this task changed.
  - **`src/modules/business/` was removed from the coverage exclusion list**, since the module now has
    code and tests.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
