- [x] TASK-042 · 2026-09-13 · PRD GRP-1, GRP-2, GRP-3 · Feature map §10, §31 row 5, §32 · PDD §4 `group`, §5.1, §6, §11 · ADR-050 · PRD §12 q219–222 (new) · **`modules/group` built from an empty folder, and the six seams earlier prompts left open for it now work**: `group_index` has a source, `group` media uploads stop returning 403, both §31 queues show on the board, `suspend_group`/`close_group` actually change a group, and `group.updated` has a publisher

  **Acceptance, and where each criterion is proven**

  | Criterion                         | Proven by                                                                                                                                                                                                                                                                                    |
  | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Approval state machine            | `packages/contracts/test/group.test.ts` checks all 36 status pairs; `apps/api/test/modules/group/group-approval.test.ts` drives every allowed and forbidden move through `GroupService.setStatus`, plus the decision rules (a rejection needs a reason; only a pending group can be decided) |
  | Private group excluded from index | `group-search.contributor.test.ts`: `load` answers `null` (delete) for a private group, with or without hide options, and for every status except `approved`; `group.test.ts` checks `groupVisibilityFor(...).indexable`                                                                     |
  | Role permission matrix enforced   | `group-roles.test.ts`: every group role × group permission cell, written out from §10 rather than derived from `rbac.ts`, plus route metadata — each organizer route names the right permission scoped to `groupId`; admin routes name `permission.community.manage`                         |
  | Question limit                    | `group-membership.test.ts`: 6 refused, 5 accepted, and a config override to 2 refuses 3                                                                                                                                                                                                      |

  **Verification (executed)**

  ```
  $ pnpm lint                         Tasks: 10 successful, 10 total
  $ pnpm typecheck                    Tasks: 13 successful, 13 total
  $ pnpm test                         Tasks: 13 successful, 13 total
      contracts 46 files / 1067 passed · api 272 files / 5202 passed, 1 skipped
      config 67 · ui 278 · web 203 · admin 210 · business 148
  $ pnpm --filter api vitest run --project integration test/integration/group.integration.test.ts
      Test Files 1 passed · Tests 30 passed (Testcontainers PostgreSQL)
  $ prettier --check <changed files>  All matched files use Prettier code style!
  ```

  The sweeps that catch a forgotten seam all pass with `GroupModule` in place: `composition-roots.test.ts` (all four roots compile), `admin-routes.e2e.test.ts` (`AdminGroupsController` added to the expected set), `requires-sweep.e2e.test.ts` (join/leave waived as `universal`), `coverage-exclusions.test.ts` (`group` removed from the exclude list, since it now has code), and the OpenAPI digest regenerated with 23 new operations.

  **Found by the integration suite:** `GroupStore.deleteMembershipsFor` read TypeORM's Postgres result for `DELETE … RETURNING` as rows, but it is `[rows, rowCount]` (checked in `PostgresQueryRunner.js` lines 214–217). The erasure receipt would therefore always have reported "2". Fixed, and the reason is recorded in the method's comment.

  **Files touched**

  - **New — contracts (2):** `packages/contracts/src/group.ts`, `test/group.test.ts`.
  - **New — api (27):** migration `1789002400000-CreateGroupTables.ts`; `modules/group/{group.module,group.store,group.events,group.constants,group-errors,group-viewer.service,group-data-rights.contributor,groups.controller,group-listing.controller,group-members.controller,group-organizers.controller,admin-groups.controller}.ts`, `entities/{group,group-member,group-question}.entity.ts`, `listing/group.service.ts`, `approval/{group-approval.service,group-duplicate.service,group-queue.contributor}.ts`, `membership/group-membership.service.ts`, `activity/group-activity.service.ts`, `search/group-search.contributor.ts`, `media/group-media-owner.contributor.ts`, `trust/group-enforcement.listener.ts`, `dto/{group,group-member,group-response}.dto.ts`; `modules/profile/directory/profile-names.{port,service}.ts`; `modules/notification/seed/group-copy.ts`.
  - **New — tests (9):** `test/modules/group/{group-approval,group-membership,group-roles,group-search.contributor,group-privacy-and-registries,group.controllers,group.service,group-admin-and-services}.test.ts`, `support/group-fakes.ts`; `test/integration/group.integration.test.ts`.
  - **New — docs (1):** `docs/adr/ADR-050-groups-membership-and-approval.md`.
  - **Amended — contracts:** `index.ts`; `config-keys.ts` (10 `group.*` keys and `moderation.prohibited_terms`); `rbac.ts` (`permission.group.roles`); `notification-templates.ts` (`events.join_request`/`join_approved` given variables and copy); `test/notification-templates.test.ts`.
  - **Amended — api:** `app.module.ts`, `api-worker.module.ts`, `indexer.module.ts`; `infra/database/entity-registry.ts`; `modules/profile/profile.module.ts` (`PROFILE_NAMES`); `modules/taxonomy/topics/topic.service.ts` (`assignedToMany`); `modules/trust/policy/policy-scan.{port,service}.ts` (the `prohibited_term` rule); `modules/notification/seed/notification-template-defaults.ts`; `modules/group/README.md`; `vitest.config.ts`; tests `admin-routes.e2e`, `requires-sweep.e2e`, `coverage-exclusions`, `infra/staging-seed` (the q216 sweep extended to `groupId`), `contract/openapi-surface.json`, `modules/notification/seed-and-dto`, `modules/trust/queues-and-console`.
  - **Amended — docs:** `docs/JEIGER_PRD.md` §12 (q219–222), `docs/adr/README.md`, `Pending_Tasks.md`.
  - **Dependencies:** none added. `pnpm -r outdated` lists only the React Native / Expo group (P34's).

  **Known and accepted**

  - **Nobody can create a group until `groups.max` is granted.** It is an organizer-audience key, so a consumer gets reason `plan` (matching §10), and there is no default organizer plan (q219).
  - **Discussions, group statistics and reputation (`GRP-4`) are not here**; they are P50. "Member activity" is the scoped `admin_audit` read, and RSVP and discussion activity arrive with P43 and P50.
  - **The Read-only Auditor cannot read `/admin/groups`** (q220). A banned member keeps any organizer role until it is revoked (q221). A transfer leaves the outgoing organizer with no role (q222).
  - **Environment:** during verification the Docker Desktop engine hung (ports accepted connections but never answered). I restarted it with the user's approval (`wsl --shutdown`, relaunch). The integration run then needed `jeiger-k3s` stopped for its duration, also approved, because OpenSearch could not reach healthy on a CPU-starved machine. k3s was restarted after every run and is up. Only the group integration file was run, not the full `test:integration` suite. Local Node is still v22.20.0 against the pinned 24.20.0.
