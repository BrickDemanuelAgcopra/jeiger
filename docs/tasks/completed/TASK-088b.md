- [x] TASK-088b · 2026-09-25 · PRD SOC-4 · PDD §4 (`social`), §5.2, §21 · Feature map §19
      ("Talk forum (categories/cities, threads, replies, report)"), §31 ("Talk post"), §40
      (`Content ├ … ├ Talk`) · ADR-113 (new) · **PRD §12 q696–q699 (new)** ·
      **Acceptance — thread/reply lifecycle tests; report reaches trust; flag off refuses new posts only.**

  **Built.**
  - `modules/social/forum` (a provider set inside `SocialModule`, exporting nothing): store, service,
    errors, DTOs, `ForumController` (`/forum`), `AdminForumController` (`/admin/forum`),
    `ForumEnforcementListener` (`trust.action` → `talk_post`), `ForumDataRightsContributor`.
  - **One vocabulary.** A thread is filed under a supported geo `city` and an active taxonomy category,
    checked through `LocationService`/`CategoryService` at the write, with no foreign key across the
    boundary (q696). A category's board includes its descendants (`forumCategoryScope`).
  - **The flag stops new posts only.** `talk_forum` (`gates: []` since P08) is asked in the service for
    the caller and the thread's city's country, at a new thread and a new reply, and nowhere else. The
    refusal is 403 `{ reason: 'flag' }`; reading, editing, withdrawing and reporting carry on.
  - Threads and replies follow P50's shape, flattened (q698):
    - a withdrawn thread with replies is a tombstone that stays listed; one with none is deleted and
      cascades;
    - a withdrawn reply is deleted;
    - a moderator's removal is a tombstone with its reason;
    - `reply_count` is recomputed under the thread's row lock;
    - the city and category cannot be edited (q697);
    - blocks hide both ways;
    - the daily allowance is counted from rows, refused 403 `quota` with `resetsAt`.
  - **Reports** go to Trust & Safety alone, through `TRUST_REPORTS` as `talk_post`, in the thread's
    region. A withdrawn or removed post is 410.
  - **Content ▸ Talk** (`permission.content.moderate`): every thread and reply in any status, remove and
    lock (audited in-transaction, nothing written when nothing changed), the taxonomy read (thread counts
    per category and city, `null` names), and the settings explained, not edited.
  - Config `forum.limits` (region) and `forum.default_sort` (brand), ADR-113 working defaults (q699).
  - Files:
    - `packages/contracts/src/forum.ts` (+ `config-keys`, `index`);
    - `apps/api/src/modules/social/forum/*`, `entities/forum.entity.ts`, `social.module.ts`,
      `infra/database/entity-registry.ts`;
    - migration `1789007800000-CreateTalkForum`;
    - `test/requires-sweep.e2e.test.ts` (waiver `universal`), `test/admin-routes.e2e.test.ts`,
      `test/contract/openapi-surface.json` (additions only),
      `test/quality/check-catalogues.snapshot.json`;
    - ADR-113; PRD, PDD, feature map, social README, CLAUDE.md, and the TASK-088d line.

  **Acceptance, proven three ways.**
  - **Contracts** (`test/forum.test.ts`, 11): `forumCategoryScope` is swept against the naive
    "walk the parents" definition over arbitrary forests; also the listing and open predicates, the
    strict wire shapes, and the config defaults. Two mutations (no descent, tombstones never listed)
    each fail the suite.
  - **API unit** (`test/modules/social/forum.test.ts`, 30, against a fake store that enforces the
    CHECKs):
    - the full thread and reply lifecycle;
    - flag off refuses a thread and a reply and still reads, edits, withdraws and reports, with the flag
      asked for `{ userId, country: 'GB' }`;
    - field errors for a non-city, an unknown city, an unsupported city, and a disabled or unknown
      category;
    - the city's limits and the allowance's `resetsAt`;
    - lock (including a lock landing between the check and the write), blocks, and reports reaching
      trust as `talk_post` in the thread's region;
    - removal idempotence, the enforcement listener, the taxonomy read and AUTH-6.

    Nine mutations were run: dropping the reply's flag check, flagging an edit, skipping the recount,
    the entity type, the under-lock re-check (caught after a test was added for it), always
    hard-deleting, no category scope, and a lost region context. Each fails at least one test.

  - **Integration** (`forum.integration.test.ts`, 13, real PostgreSQL):
    - every CHECK constructed in the state it refuses;
    - the lifecycle through the real SQL, the cascade, the board's block filter, the removal CTE
      matching once, and `writtenSince` returning a `Date`;
    - **ten concurrent replies count ten**. Mutation-checked: with the thread lock replaced by a plain
      read, `reply_count` was **2**;
    - erasure, and the taxonomy counts.

    `migrations.integration` and `account-erasure.integration` also pass with the new migration and
    contributor (27 across the three files).

  **Live walk against `api-core`**, after `db:migrate` as `jeiger_api`, `db:seed`, and a watcher
  restart on the new build:
  - flag off: `POST /forum/threads` → 403 `flag`;
  - flag on: rules `open: true`; a thread in London/Restaurants → 201; a category id as the city →
    422 `cityId not_found`;
  - a reply → 201; the board by city and category, and an anonymous replies read;
  - a report → 201 and a `cases` row with `entity_type = 'talk_post'`; reporting your own post → 403
    `own_post`;
  - flag off again: a reply → 403 `flag`, while GET, PATCH and a reply report still succeed;
  - as a Content Moderator: taxonomy, settings and the list; lock → `applied: true` then `false`;
    remove a reply → `true` then `false`, and the reply reads back as a `removed` tombstone; a consumer
    on `/admin/forum` → 403;
  - `admin_audit` holds exactly one `forum.thread.lock` and one `forum.reply.remove`;
  - withdrawing the thread → 204, leaving a `deleted` tombstone with title and body null, still
    locked.

  Two observations, not changes:
  - Field errors ride in `details.fieldErrors`, the platform convention P88a also follows.
  - A freshly registered account's `displayName` is `null` until it has a profile row, the same on
    every surface that uses `PROFILE_NAMES`.

  **Gates.**
  - `pnpm format:check`, `pnpm lint` (10/10) and `pnpm typecheck` (13/13) green.
  - Tests:

    | package   | result                                 |
    | --------- | -------------------------------------- |
    | config    | 68                                     |
    | contracts | 2,359                                  |
    | ui        | 296                                    |
    | ui-native | 324                                    |
    | game      | 49                                     |
    | web       | 516                                    |
    | admin     | 343                                    |
    | business  | 271                                    |
    | mobile    | 281                                    |
    | api       | 8,395 passed, 1 skipped, **13 failed** |

    Of the 13 API failures:
    - **2** were `check-catalogues`, since fixed. My migration writes the status CHECK in the plain
      `IN (${list(…)})` form, so `COMMUNITY_POST_STATUSES` is watched for the first time; its snapshot
      entry was added, and the file then passed 159/159.
    - **11** are the untracked `test/quality/claude-md.test.ts` from the unfinished `.claude/rules`
      move, identical to P88a.
