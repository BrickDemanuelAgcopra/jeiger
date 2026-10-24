- [x] TASK-018 · 2026-09-09 · PRD `PROF-1`, `PROF-2`, `PROF-3`, `PROF-5` (and `PROF-4`'s completion and preview) · PDD §5.2 `profiles`/`profile_field_values`, §6 step 2, §11 · feature map §2, §16, §30, §40 · 47 files, listed below · lint + typecheck clean; 567 contracts and 2 571 api unit tests pass; 293 integration tests pass against Testcontainers, including 17 new ones for the migration, the constraints and the erasure

  **Prompt:** P18 · **Decision record:** [ADR-025](docs/adr/ADR-025-profile-privacy-and-completion.md) · **Open questions raised:** PRD §12 48–52.

  **What was built**

  The profile proper. P11 had left `modules/profile` with one column and P16 with a
  catalogue nothing answered against; this adds PDD §5.2's remaining five `profiles`
  columns, `profile_field_values`, `user_badges`, and the services that make them a
  product — validation, privacy, completion, badges, statistics, Spotify, and the
  preview.

  It also unblocks three prompts that were waiting on it:

  - **`can()` step 2's age dimension works for the first time.**
    `packages/contracts/src/eligibility.ts` had said "`ageYears` arrives from the
    profile module once P18 stores a birthdate"; until now every `eligibility_rules`
    row naming an age band denied everybody, correctly and uselessly.
  - **`modules/content` gave the `profile` media owner back.** P17's contributor said
    in its own comment that P18 would replace it; its `isVisible` answered "the owner
    and nobody else", so a profile photo was invisible to every viewer.
  - **`ProfileStatRegistry` and `ViewerRelationRegistry`** are the seams P22, P24, P48
    and P65 register into rather than reworking this module.

  **Files touched**

  - **`packages/contracts`** — `profile.ts` (privacy, viewer relations, the two wire
    shapes, `computeProfileCompletion`, `checkDisplayName`), `profile-values.ts` (new:
    the one validator for all nine field types), `badges.ts` (new: the six-badge
    catalogue), `profile-fields.ts` (`SENSITIVE_PROFILE_FIELD_KEYS`, derived
    `sensitive`), `config-keys.ts` (eight `profile.*` keys plus `spotify.integration`),
    `rbac.ts` (`permission.badge.manage` → Community Manager), `account-data.ts`
    (the export section, widened), `index.ts`.
  - **`packages/config`** — `env.schema.ts`: `SPOTIFY_CLIENT_SECRET`, optional.
  - **`apps/api` migration** — `1789001100000-CreateProfileTables.ts`.
  - **`apps/api/src/modules/profile`** — `profile.store.ts`, `profile.service.ts`,
    `profile.events.ts`, `me-profile.controller.ts`, `profiles.controller.ts`,
    `fields/profile-value.service.ts`, `privacy/{profile-privacy.service,viewer-relation.registry}.ts`,
    `completion/profile-completion.service.ts`, `stats/profile-stat.registry.ts`,
    `badges/{badge.service,admin-badges.controller}.ts`,
    `spotify/{spotify.types,spotify-http.client,spotify.service,me-spotify.controller}.ts`,
    `media/profile-media-owner.contributor.ts`, `age/{profile-age.service,profile-age.guard}.ts`,
    `entities/{profile,profile-field-value,user-badge}.entity.ts`,
    `dto/{profile,badge,spotify}.dto.ts`, `profile.constants.ts`,
    `profile-data-rights.contributor.ts`, `profile.module.ts`, `README.md`.
  - **`apps/api/src/modules/content`** — `media-lookup.port.ts` (new),
    `media.store.ts` (`profileMediaIds`), `content.module.ts`;
    `owners/profile-owner.contributor.ts` **deleted**.
  - **`apps/api/src/modules/identity`** — `activity/member-since.contributor.ts` (new),
    `identity.module.ts`.
  - **Composition roots** — `app.module.ts` (`ProfileAgeGuard` between `JwtAuthGuard`
    and `CaptchaGuard`; `ProfileModule` moved last), `api-worker.module.ts`,
    `infra/database/entity-registry.ts`.
  - **Tests** — 3 new contracts suites, 8 new api unit suites plus
    `test/modules/profile/support/fakes.ts`, 1 new integration suite; edits to
    `admin-routes.e2e.test.ts`, `media-internals.test.ts`,
    `data-rights-contributors.test.ts`, `identity.integration.test.ts`,
    `account-erasure.integration.test.ts`.
  - **Docs** — `ADR-025`, `docs/adr/README.md`, PRD §12 (questions 48–52) and §12.1,
    both task files.

  **The four acceptance criteria, each with the file that proves it**

  | Criterion                                       | Where                                                                                                                                                                                                                                         |
  | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | validation tests per field type                 | `packages/contracts/test/profile-values.test.ts` — one block per type, plus options, `maxSelections` (asserting `PROF-2`'s 2/3/3/10 off the seed), region availability and media ownership                                                    |
  | region test (Opening Moves mandatory in CA)     | `apps/api/test/modules/profile/profile-region.test.ts` — the form, the completion report, the refusal to clear, and the write refused in a country that hides a field; all against the real seed and the real `resolveProfileFieldForCountry` |
  | privacy test (hidden field absent from preview) | `apps/api/test/modules/profile/profile-preview.test.ts` — asserts the key is **not in the response**, not that a flag beside it is false; plus `matches`, `hideInterests`, `hideStats`, blocks and the preview-is-the-public-route property   |
  | completion % test                               | `packages/contracts/test/profile-completion.test.ts` (the rule) and `apps/api/test/modules/profile/profile-completion.test.ts` (which elements exist, and that the percentage is stored)                                                      |

  **Verification**

  ```
  pnpm outdated -r        → nothing outdated; no dependency added by this task
  pnpm lint               → 10/10 tasks successful, 0 warnings and 0 errors
  pnpm typecheck          → 12/12 tasks successful
  pnpm --filter @jeiger/contracts test → 28 files, 567 tests passed
  pnpm --filter api test  → 156 files, 2 571 passed | 1 skipped
  vitest run --project integration → 17 files, 293 tests passed (Testcontainers)
  ```

  **Notes for the next session**

  - **The Spotify endpoints were fetched, not recalled.** The authorize and token URLs,
    the Basic-header token request and `GET /me/top/artists` with `user-top-read` all
    come from Spotify's published Web API documentation, read during the task. No
    dependency was added — two `fetch` calls and a `URLSearchParams`.
  - **`ProfileModule` became `@Global()` and moved to the end of both composition
    roots.** It now reaches `MEDIA_LOOKUP`, `CatalogService` and `LocationService`, and
    `ProfileMediaOwnerContributor` registers into `MediaOwnerRegistry` at init — so it
    has to be constructed after `ContentModule`. `test/composition-roots.test.ts` is
    what would have caught getting that wrong.
  - **Two existing integration suites grew their migration chain.** `identity` and
    `account-erasure` build a schema by hand, and the `Profile` entity now declares
    columns that only exist after P18's migration — so both run geo, taxonomy and
    profile too (and `CREATE EXTENSION postgis`, because `DROP SCHEMA public CASCADE`
    takes it). The identity revert test also runs P18's `down()` first, which is what
    "newest migration first" means now that two tables reference `profiles`.
  - **The sensitive-field correction is the one migration statement that touches
    existing data.** It is `WHERE updated_by IS NULL`, so an administrator's own
    decision about orientation, religion or political views survives it, and on a fresh
    installation it matches nothing — asserted three ways in the integration suite. Its
    `down()` deliberately does not reverse it: putting those three back to `public`
    would be a migration publishing sensitive answers on the way down.
  - **`ValidationFailedException` is a 400, not a 422.** The controller was written
    against a 422 and corrected: every validation refusal in this repository is a 400
    whose envelope carries `fieldErrors` (PDD §8.3), and a form must not have to branch
    on a status code to find out where to look. The 422 is kept for the one refusal
    that is a _state_ rather than a payload — clearing a required field while Date Mode
    is on.
  - **`@jeiger/ui-native` exits 1 under `pnpm test` and passes alone** (309/309, 10/10
    suites) — a jest fake-timers teardown warning in `rps-game.test.tsx` under parallel
    load. P18 changed no file in that package (`git status` shows none). The same class
    of flake P17 recorded for `@jeiger/ui`.
  - **`pnpm format:check` still fails only on `Completed_Tasks.md`**, as P14 and P17
    recorded. Every code and doc file this task touched is Prettier-clean, checked
    explicitly; `docs/adr/README.md`, `docs/JEIGER_PRD.md` and `Pending_Tasks.md` are
    clean after their edits.
  - **P19/P20/P22/P42/P43 still owe a `MediaOwnerContributor`** each. `profile` is now
    claimed by this module; every other owner type is still a 403.
  - **What P22, P24, P26, P48, P65 and P70 inherit:** a `ProfileStatContributor` each
    for `review_count`/`rsvp_count`, a `ViewerRelationContributor` for matches and one
    for blocks, and the `awardedBy` classes on `BADGES` that say which prompt owns
    which badge's automation. None of them needs to change a line in this module.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
