- [x] TASK-088c · 2026-09-25 · PRD SOC-4 · PDD §4 (`event`), §6 · Feature map §19, §11, §38, §40
      · **Community Managers and official community events — API + admin.** ADR-114; PRD §12 q700–q703.

  **What was built.**
  - `modules/event/official/official-event-rules.ts` (`OfficialEventRules`): the four rules an
    official (`community`) event obeys — the community team runs it; it is asked of switches
    (`FlagsService.allowsFeature` for the event's own country), never of a staff member's plan; it is
    free and books no venue (q701); it is standalone (q702).
  - `EventAccess.canEdit`: an official event is editable by `permission.community.manage` alone, so
    any Community Manager edits it, answers its RSVP consoles and door, and broadcasts to it — and its
    creator loses it on leaving the team.
  - `EventService`: `EventActor.staff`; an official event is created and published only by the
    console — the consumer create, copy, template apply and publish refuse the kind with 403
    `not_permitted`, and the console refuses any other kind. `community_events` is asked at create
    and publish only; edit, cancel, archive, restore and delete are never gated.
  - `/admin/community/events` (`AdminOfficialEventsController`): create, edit, publish, cancel,
    archive, restore, delete on `permission.community.manage`, audited through `EventService`, and
    `GET rules` on `permission.community.read`. `CreateOfficialEventDto`/`UpdateOfficialEventDto`
    omit `type`, `draftId`, `groupId`, `venueBusinessId`, `isPaid`, so the pipe answers 400.
  - `@jeiger/contracts`: `AdminOfficialEventRulesSchema` (`.strict()`).
  - "Platform broadcasts" (q700): **nothing new registered**. The `event` source's `mayBroadcast`
    is `roleOf` → `canEdit`, so the team can already broadcast to an official event's audiences. A
    platform-wide population is not built; it belongs to CMS-1 (P90).

  **Files.** `apps/api/src/modules/event/{official/official-event-rules.ts,
admin-official-events.controller.ts, dto/official-event.dto.ts, access/event-access.service.ts,
lifecycle/event.service.ts, event.module.ts, README.md}`,
  `apps/api/src/modules/rsvp/contributors/event-broadcast-audience.ts` (header),
  `packages/contracts/src/admin-community.ts`,
  `apps/api/test/modules/event/{event-lifecycle.test.ts, admin-official-events.test.ts}`,
  `apps/api/test/admin-routes.e2e.test.ts`, `apps/api/test/contract/openapi-surface.json`
  (additions only: eight operations), `docs/adr/ADR-114-official-community-events.md`,
  `docs/JEIGER_PRD.md` (q700–q703), `docs/jeiger-feature-map.md` (§19).

  **Verification.**
  - Unit: `event-lifecycle.test.ts` gains 19 official-event tests over the real `EventService` and
    `EventAccess`: create, the non-Community-Manager refusal, every wrong door, the four shape
    refusals, the flag and format switches with the event's country, a colleague's edit, cancel and
    archive, the ex-member's 404, the editor answer broadcasts ask, publication, and cancel with the
    switch off. `admin-official-events.test.ts` (8) pins the gates as metadata, derives from the RBAC
    catalogue that only `community_manager` and `super_admin` hold `permission.community.manage`
    (the auditor holds only the read), and checks the DTO refusals and `GET rules`. Two mutations
    were run — removing the `canEdit` rule (4 fail) and removing the wrong-door and staff checks
    (3 fail).
  - Sweeps: `admin-routes`, `requires-sweep`, `route-shadowing`, `public-routes`,
    `openapi-contract` and `composition-roots` pass (the admin controller list and the digest were
    updated deliberately).
  - **Live walk against `api-core`** (the dev watcher's rebuild), three registered accounts, two
    granted `community_manager` via `user_roles`:
    - an outsider on the console → 403;
    - with the flag off: `rules` → `flagOn: false`, create → 403 `flag`;
    - with the flag on: `isPaid` → 400 whitelist; create → 201 `community`/`draft`;
      `POST /events {type:community}` and the consumer publish → 403 `not_permitted`;
    - an outsider `PATCH /events/:id` → 404; a colleague → 200; the colleague's console publish →
      200 `published`;
    - with `organizer_broadcasts` on, the colleague's audience count → 200, and the outsider's → 403;
    - after the creator's role was removed, their `PATCH` → 404;
    - with the flag off again: create → 403 `flag`, cancel → 200;
    - `admin_audit` holds create (A), update, publish, cancel (B). Both flags restored to `disabled`.
    - The first walk found that the console's POST transitions answered 201 while documenting 200;
      they now carry `@HttpCode(OK)`.
  - **Gates.** `pnpm format:check`, `pnpm lint` (10/10) and `pnpm typecheck` (13/13) green.
    Tests: config 68, contracts 2,359, ui 296, game 49, business 271 (on its own — under the
    parallel turbo run it failed to start workers), web 516 (one Review-Before-Send test timed out
    at 6 s under full load; it passes alone, twice). The rest of the turbo run was green. API: 8,419
    passed, 5 skipped, 11 failed. All 11 are the untracked `test/quality/claude-md.test.ts` from the
    unfinished `.claude/rules` move. `production-mode.e2e` hit a boot-hook timeout in the full run
    and passes 4/4 with `--no-file-parallelism`.
  - `test:integration` was **not run**: no SQL, migration or entity changed. The new rules sit
    above `EventStore`, and the walk exercised them against the real database.
