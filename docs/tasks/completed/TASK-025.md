- [x] TASK-025 · 2026-09-10 · TS-1, TS-2 · 47 files, listed below · all four acceptance criteria executed; `pnpm lint typecheck test` green (3 598 unit tests over 205 files); 19 new integration tests against a real PostgreSQL; migration applied and inspected in `psql`

  **Prompt:** P25 · **Refs:** PRD `TS-1`, `TS-2` · PDD §4 `trust`, §5.2 `cases`, §6 step 3 · Feature map §31, §35, §38 · ADR-032

  **The four acceptance criteria, and where each is executed**

  | Criterion                                           | Where                                                                              | Result                                                                                                                                                                                                                                                  |
  | --------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | report → case → action → audit chain                | `test/integration/trust.integration.test.ts` (real PostgreSQL)                     | ✅ a report opens a case on the right desk, a decision appends to `cases.actions_json` **and** writes `admin_audit` in the same transaction, and a later `UPDATE`/`DELETE` on that audit row **raises** — the P07 trigger, asserted rather than assumed |
  | restricted user cannot create events (`can()` deny) | `test/modules/trust/restrictions.test.ts`                                          | ✅ through the **real** `EntitlementResolver`: `deny('mode')` with **no `upgradePath`**, for both `event.create.date` and `event.create.meetup`, and allowed again the moment the restriction is lifted or lapses                                       |
  | appeal state machine                                | `packages/contracts/test/trust.test.ts` + `test/modules/trust/appeals.test.ts`     | ✅ every allowed **and** every forbidden pair enumerated from the total transition table, plus the three rules a table cannot state (decided case, window, ceiling) and the overturn path                                                               |
  | moderator role separation                           | `packages/contracts/test/trust.test.ts` + `test/modules/trust/enforcement.test.ts` | ✅ roles seeded from the **real** `roleDefinition(...)` grants: Content Moderator works `content` only and cannot ban; Review Moderator works `reviews` only; Trust & Safety works three desks and cannot revoke a badge                                |

  **Verification output**

  ```
  pnpm lint        → Tasks: 10 successful, 10 total       (0 warnings, 0 errors, 933 files)
  pnpm typecheck   → Tasks: 12 successful, 12 total
  pnpm test        → @jeiger/contracts  38 files   872 passed
                     @jeiger/api       205 files  3598 passed | 1 skipped
                     @jeiger/ui          9 files   180 passed
                     @jeiger/config      3 files    59 passed
  pnpm --filter api test:integration
                   → Test Files 26 passed (26)   Tests 541 passed (541)   453s
  npx vitest run --project integration test/integration/trust.integration.test.ts
                   → Test Files 1 passed (1)     Tests 19 passed (19)
  pnpm --filter api db:migrate
                   → Migration CreateTrustTables1789001800000 has been executed successfully.
  pnpm --filter api db:seed
                   → db:seed: ran config defaults (CFG-1) / RBAC: 30 roles, 69 permissions (CFG-2)
  ```

  Inspected in `psql` after the migration: `cases` carries PDD §5.2's twelve columns plus
  `queue`/`tier`/`report_count`/`notes`/`appeal_*`/`resolved_at`, ten `CHECK` constraints and the
  partial unique index `cases_open_entity_unique`; `user_restrictions` carries
  `user_restrictions_live_unique` (partial, `WHERE lifted_at IS NULL`) and `ON DELETE SET NULL` to
  `cases`. The eight `trust.*` config rows seed with `routing_rules = []`,
  `auto_escalate_report_count = null` and `restriction_default_days = null`.
  `permission.case.read` resolves to seven roles including `readonly_auditor` **by derivation**,
  `permission.case.work` to five and `permission.case.manage` to two.

  **Files touched**

  - **Contracts (new):** `packages/contracts/src/trust.ts` — `CASE_ENTITY_TYPES` (feature map §31's seventeen), `CASE_QUEUES` + `CASE_QUEUE_PERMISSION`, `DEFAULT_QUEUE_FOR_ENTITY`, `CASE_STATUSES` + `CASE_TRANSITIONS`, `APPEAL_STATUSES` + `APPEAL_TRANSITIONS`, `ENFORCEMENT_ACTIONS` + `ENFORCEMENT_PERMISSION` + `DELEGATED_ACTIONS`, `RESTRICTION_KINDS` + `RESTRICTION_GATES`, `routeCase()`, `ReportInputSchema`, `ReportReasonMetadataSchema`, `CaseRoutingRuleSchema`, `PolicyScanResultSchema`, `SUPPORT_SECTIONS`
  - **Contracts (edited):** `index.ts` (export), `domain-events.ts` (`trust.action`), `profile.ts` (`USER_MODES` gains `restriction`), `rbac.ts` (`permission.case.read` and `permission.case.work` added; grants for the four moderation roles and Customer Support), `config-keys.ts` (eight `trust.*` keys)
  - **Contracts tests:** `test/trust.test.ts` (new — the two machines and the two permission maps), `test/profile.test.ts` (`USER_MODES`)
  - **Migration:** `apps/api/src/migrations/1789001800000-CreateTrustTables.ts` — `cases`, `reports`, `user_restrictions`
  - **`modules/trust` (new, 30 files):** `trust.module.ts`, `trust.events.ts`, `trust-context.ts`, `trust-data-rights.contributor.ts`, `trust-support.contributor.ts`, `README.md`; `entities/{case,report,user-restriction}.entity.ts`; `reports/{report.service,report.store,reports.controller}.ts`; `reasons/report-reason.service.ts`; `cases/{case.service,case.store,case-routing.service,case.presenter,admin-cases.controller}.ts`; `appeals/{appeal.service,me-appeals.controller,admin-appeals.controller}.ts`; `enforcement/{enforcement.service,restriction.service,restriction.store,restriction.port,restriction-eligibility.hook,admin-restrictions.controller}.ts`; `queues/{moderation-queue.registry,admin-queues.controller}.ts`; `policy/{policy-scan.port,policy-scan.service}.ts`; `support/{support-console.registry,support-conversations.port,admin-support.controller}.ts`; `dto/{trust,admin-trust}.dto.ts`
  - **Cross-module (new):** `modules/identity/admin/trust-enforcement.listener.ts`, `modules/identity/admin/identity-support.contributor.ts`, `modules/profile/badges/trust-badge.listener.ts`, `modules/entitlement/support/entitlement-support.contributor.ts`, `modules/business/submissions/business-queue.contributor.ts`, `modules/social/support/support-conversations.service.ts`
  - **Cross-module (edited):** `modules/social/messaging/message.service.ts` (the `RESTRICTIONS` check, step 3 of eight), `messaging/conversations.controller.ts` (`restricted` → 403), `social.module.ts` (binds `SUPPORT_CONVERSATIONS`), the four module files that register the new contributors, `infra/database/entity-registry.ts`, `app.module.ts`, `api-worker.module.ts`
  - **Tests (new):** `test/modules/trust/{reports,cases,enforcement,appeals,restrictions,queues-and-console,trust.controllers}.test.ts` + `support/trust-fakes.ts`, `test/integration/trust.integration.test.ts`
  - **Tests (edited):** `test/admin-routes.e2e.test.ts` (five new admin controllers in the sweep), `test/modules/social/conversations.test.ts` (the new `MessageService` dependency)
  - **Docs:** `docs/adr/ADR-032-trust-cases-and-enforcement.md` + `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 questions 89–96, `apps/api/src/modules/trust/README.md`
  - **Config:** `apps/api/vitest.config.ts` (`src/modules/trust/**` removed from the coverage exclusion list), `apps/api/package.json` (`@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1129.0 → 3.1130.0, the only two rows `pnpm outdated` reported)

  **Decisions, in ADR-032**

  1. **N reports → one case**, `cases_open_entity_unique` partial in both directions.
  2. **`admin_audit` is the record**, `cases.actions_json` is the case's own copy.
  3. **Seven of thirteen actions are `trust.action` events**, because `trust` may not write
     `users.status`, `user_badges`, `events` or `groups`.
  4. **A restriction is a row and reaches `can()` at step 3** — before the plan step, because
     `plan` is the first denial that carries an `upgradePath`.
  5. **Role separation is the queue, not the route**: `permission.case.read` / `.work` / `.manage`.
  6. **A case on another desk is a 404**, and a reporter is never told which case they joined.
  7. **Six case states and six appeal states**, both as total transition tables.
  8. **`report_reasons` per entity type is the catalogue's `metadata`** — no second CMS.
  9. **Two registries** (`ModerationQueueRegistry`, `SupportConsoleRegistry`) for §31 row 5 and §38.
  10. **Cases about an account survive its erasure**; the reports it filed do not.
  11. **No background work**, so no `forRoot({ processors })`.

  **APIs verified before use, not recalled**

  - `Throttle(options: Record<string, ThrottlerMethodOrControllerOptions>)` read from
    `@nestjs/throttler`'s `throttler.decorator.d.ts` — and then **not used**: CLAUDE.md names four
    surfaces that get a stricter bucket and reporting is not one, so no fifth bucket was invented
    (`trust.report_rate_per_day` is the control).
  - PostgreSQL partial-index conflict inference (`ON CONFLICT (…) WHERE … DO NOTHING` and
    `DO UPDATE`) exercised against the real database in the integration suite rather than assumed.
  - `AuditService.record(record, manager)`, `CatalogService.items(catalog, locale)`,
    `RbacService.can(userId, permission, scopeId?)`, `NotificationsService.trigger(...)`,
    `ModeEligibilityRegistry.register(hook)`, `DataRightsRegistry.register({name, erase, exportFor})`,
    `ErasureOutcome.retained`, `BADGE_KEYS`, `ActivityEvent`'s fields and `UserDevice`'s columns each
    read from the source before being called; two of them (`ActivityEvent.detail`,
    `UserDevice.label`) did not exist and the code was corrected before it ran.

  **One real bug, found by the integration suite and fixed**

  `CaseStore.openOrAttach` originally inserted and caught the unique violation. That works outside a
  transaction and fails inside one: in PostgreSQL a constraint violation **aborts the enclosing
  transaction**, so the recovery read failed with `current transaction is aborted` and took the
  report down with it. Three integration tests failed on it. Replaced with
  `ON CONFLICT (entity_type, entity_id) WHERE status NOT IN ('actioned','dismissed') DO NOTHING`,
  which makes the loser's insert a no-op that waits for the winner and then reads it. ADR-032 §1
  records why `DO UPDATE` would have been worse.

  **Known and accepted**

  - **The coverage floor is failing, and it was failing before this task.** Measured rather than
    asserted: with `src/modules/trust/**` still excluded the project sits at 82.07 stmts /
    **71.23 branches** / **77.26 funcs** / 83.52 lines — already under the 80 floor on two of the
    four. With `modules/trust` measured (its exclusion removed, as that list's own comment
    instructs) it is 81.79 / 71.18 / 76.57 / 83.15, a drag of about 0.3 on each. The new module's
    `appeals`, `queues`, `reasons` and `support` folders are 95–100%; the drag is its three
    **stores** (`case.store.ts`, `report.store.ts`, `restriction.store.ts`), where every branch is a
    database semantic — a partial index resolving a race, a `GREATEST` that must not shorten an
    indefinite restriction, a `jsonb ||` append under concurrent writers — and a fake ORM would
    raise the number without raising assurance. That is the position P10 recorded for
    `session.service.ts` and P24 for its four stores, and it is what the 19 integration tests
    answer. Restoring the gate is P35's task.
  - **Reporting an entity that does not exist opens a case.** `modules/trust` cannot check
    existence without a registry whose only effect would be an enumeration oracle. PRD §12
    question 90.
  - **Only an account can be appealed for.** A case about a photo has no appellant until the owning
    module can name an owner. PRD §12 question 92.
  - **Trust & Safety cannot revoke a badge, cancel an event, freeze payments or refund attendees.**
    Two readings of feature map §38 disagree and the console composes permissions rather than
    overriding them; the refusal names the missing permission. PRD §12 question 91.
  - **Four of the `trust.action` effects have no consumer** — `cancel_event`, `suspend_group`,
    `close_group`, `refund_attendees` — until P42, P43 and P77, so those actions are recorded and
    published and the case says `delivered: false`, visible in the console rather than inferred.
  - **`reviews_content.moderation_result` is still a placeholder** (catalogued by P09, copy
    pending), so notifying a subject produces an answerable `notification_log` refusal rather than
    an email. Inventing the copy would ship a product decision as code.
  - **`pnpm format:check` still fails on the same pre-existing file P14 and P17–P24 recorded.**
    Checked per file rather than asserted: `prettier --list-different` over the 47 touched files
    named `packages/contracts/src/config-keys.ts` alone, and diffing that file against its own
    prettier output with line endings normalised showed six hunks, all at lines 1456–1608 and all
    **outside** the `trustKeys` block this task added (which starts at line 1739 and is formatted).
    Every other touched file was formatted, and lint, typecheck and the full unit and integration
    suites were re-run afterwards and are unchanged.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds.
    Unchanged since TASK-001.
