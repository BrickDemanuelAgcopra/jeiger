- [x] TASK-016 · 2026-09-08 · TAX-1, TAX-2, TAX-3, TAX-4, PROF-3 · 75 files (contracts, `modules/taxonomy`, `modules/profile`, migration, docs) · unit 2273/2273 · integration 256/256 · coverage 91.26% statements / 81.41% branches

  **Prompt:** P16 · **Commits:** `d4d6480` chore(deps): the four compatible upgrades pnpm outdated reported, `7fb1147` feat(contracts): the taxonomy, content-catalog and profile-field vocabulary, `e6cae75` feat(taxonomy,profile): categories, topics, attributes, eligibility and the catalogs, `b36c495` test(taxonomy,profile): the merge, the eligibility hook and the seeded limits, plus the docs commit below.

  **What shipped**

  `modules/taxonomy` in full — the `TAX-1` category hierarchy over four kinds,
  `TAX-2` topics with the merge tool and trending, the `TAX-3`
  `categories → attribute_groups → attributes → options` chain with its stored
  filter mapping, `TAX-4` per-category feature eligibility as the second
  contributor to PDD §6 step 3, and feature map §35's nine content catalogs — and
  `PROF-3`'s `profile_fields` catalogue in `modules/profile`, where PDD §4 puts
  it. Ten tables, nothing that consumes them: P18, P19, P20, P21, P42 and P43 are
  the readers and each arrives with its own module.

  **Files touched**

  - `packages/contracts/src/`: **new** `taxonomy.ts`, `content-catalogs.ts`,
    `profile-fields.ts`; edits to `profile.ts` (`USER_MODES` gains `category`),
    `domain-events.ts` (`taxonomy.updated`), `config-keys.ts` (five
    `taxonomy.*`), `rbac.ts` (four permissions), `index.ts`
  - `packages/contracts/test/`: **new** `taxonomy.test.ts`,
    `content-catalogs.test.ts`, `profile-fields.test.ts`; `profile.test.ts` updated
  - `apps/api/src/migrations/1789000900000-CreateTaxonomyAndCatalogs.ts` — ten
    tables, one trigger, the two seeds
  - `apps/api/src/modules/taxonomy/`: nine entities, `taxonomy.constants.ts`,
    `taxonomy.events.ts`, `taxonomy.controller.ts`, `taxonomy.module.ts`,
    `categories/` (store, service, admin controller), `topics/` (service, admin
    controller), `attributes/` (service, three admin controllers), `eligibility/`
    (service, `can()` hook, admin controller), `catalogs/` (service, admin
    controller), `dto/`, `seed/attribute-group-defaults.ts`, `README.md`
  - `apps/api/src/modules/profile/`: `entities/profile-field.entity.ts`,
    `profile.constants.ts`, `fields/` (service, two controllers),
    `dto/profile-field.dto.ts`, `seed/profile-field-defaults.ts`,
    `profile.module.ts`, `README.md`
  - `apps/api/src/modules/entitlement/`: `mode/mode-eligibility.types.ts` and
    `.registry.ts` (the hook signature and `categoryIds`),
    `can/entitlement-context.ts`, `can/entitlement-resolver.service.ts`
  - `apps/api/src/`: `app.module.ts`, `api-worker.module.ts`,
    `infra/database/entity-registry.ts`, `infra/database/scripts/seed.ts`,
    `modules/profile/mode/dating-mode.hook.ts`
  - `apps/api/test/`: **new** `modules/taxonomy/` (9 files),
    `modules/profile/profile-field.service.test.ts`,
    `profile-field-seed.test.ts`, `profile-field.controllers.test.ts`,
    `integration/taxonomy.integration.test.ts`; `admin-routes.e2e.test.ts`
    inventory and `vitest.config.ts` coverage list updated
  - Docs: **new** `docs/adr/ADR-023-taxonomy-and-catalogs.md`;
    `docs/adr/README.md`, PRD §12 questions 40–43 and §12.1

  **Acceptance criteria, executed**

  ```
  pnpm lint          10 tasks successful · oxlint 0 warnings 0 errors on 550 api files
  pnpm typecheck     12 tasks successful
  pnpm test          12 tasks successful · api 2273/2273 in 132 files · contracts 487/487 in 24
  pnpm --filter api test:integration
                     15 files, 256/256 under Testcontainers (Postgres+PostGIS, Redis,
                     Cassandra, OpenSearch, MinIO, Mailpit); `taxonomy.integration.test.ts` 25/25
  pnpm --filter api test:cov
                     Statements 91.26% · Branches 81.41% · Functions 93.08% · Lines 92.80%
  ```

  - **topic merge test re-points references** — asserted twice.
    `topic.service.test.ts` proves the _decision_: every reference moves, a
    reference the target already had is de-duplicated **and counted**, the source
    survives as a `merged` row naming what absorbed it, and a second merge follows
    the chain so nothing ends up two hops from a live topic.
    `taxonomy.integration.test.ts` proves it again on stored rows, through the
    real `ON CONFLICT DO NOTHING` re-point and the real CHECK.
  - **eligibility hook test** — `category-eligibility.test.ts`, fifteen tests over
    the five states: an empty table allows and never queries a category, the most
    specific category on the path wins, any one qualifying category is enough, a
    request with no category is refused, and an unreadable table denies through
    the real `ModeEligibilityRegistry`. The integration file runs the same
    assertions against the real recursive ancestor walk and flips the answer back
    when the rule is removed.
  - **field catalog seed test asserts limits (2/3/3/10)** — also twice, and the
    two are not the same test. `profile-field-seed.test.ts` asserts the values the
    `INSERT` binds; `taxonomy.integration.test.ts` asserts the rows it wrote. A
    catalogue with the right limits and a seeder that dropped `max_selections`
    passes the first and produces a database where prompts are uncapped.

  **Things worth knowing**

  - **The tests caught three real bugs.** The topic limit was checked on the _raw_
    id list rather than the resolved one, so a client holding a pre-merge id was
    refused a set that was within the limit; `CategoryStore.findBySlug` passed a
    bare `null` for a root, which TypeORM refuses outright (the unit fakes matched
    on `===` and were happy either way — the integration suite is what found it);
    and the nested attribute-create DTO required a `groupId` its own URL already
    named.
  - **A merged topic is not a deleted topic, and that is the whole design.**
    `TAX-2` asks the merge tool to preserve references, and a reference only
    survives if the row it points at does. So the source stays as a `merged` row
    carrying `merged_into_id`, a CHECK ties the two together in both directions,
    and there is **no `DELETE /admin/topics/:id`** — that would be the single
    operation that loses what the merge exists to preserve.
  - **`category_feature_eligibility` is a deliberate copy of
    `geo_feature_rules`.** Same three semantics, same fail-closed posture, same
    "ships empty so the migration changes nothing", one step further down the
    pipeline. Two differences: a caller holding several categories is eligible if
    **any one** of them is (PDD §6 step 5's reading for permissions), and a rule
    may only name the five keys `TAX-4` lists.
  - **There is a trap in the eligibility table worth stating plainly.**
    `request.categoryIds` is server-attached and **P19 is what attaches it**;
    until then a rule refuses every caller for the key it names. That is the
    correct posture and it means **writing the first eligibility row before P19
    lands will refuse the capability to everybody.** It is in the module README
    and in ADR-023.
  - **`ModeEligibilityHook.eligible` changed shape** to `(featureKey, context)`,
    matching `GeoEligibilityHook`: a hook claiming five keys has to answer per
    key, because a rule is written per capability. There was exactly one existing
    hook and it is updated.
  - **Almost nothing is seeded, and that is the decision rather than the
    shortcut.** The rule is one line: a requirement that _enumerates_ something is
    seeded, copy is not. So the eleven `TAX-3` attribute families and the thirty
    feature-map §2 profile fields arrive as rows, and every attribute, option,
    prompt, interest, quality, cause, category and topic does not. Several of
    those lists — gender, ethnicity, religion, political views — are decisions a
    jurisdiction may constrain, and a seeder that invented one would ship a legal
    decision as behaviour. PRD §12 question 41.
  - **`premium` ships false on every field and `required` on `birthdate` alone**,
    on the `entitlements` precedent (question 33). `filterable` is _derived_ from
    the field's type rather than chosen, and `recSignal` is never set on a
    demographic field — **ethnicity is filterable and is not a recommendation
    signal**, because silently ranking candidates on a protected characteristic is
    not something any document asks for and is not something to arrive at by
    default.
  - **The two region-rule unknowns fail closed in opposite directions**, and both
    are reasoned in `resolveProfileFieldForCountry`: an allow-listed field is
    _hidden_ from a caller whose country is unknown (a jurisdiction may forbid
    collecting the answer at all), while a `requiredIn` field is still _required_
    of one (the cost of being wrong is one extra prompt; the cost the other way is
    an obligation waived by an outage).
  - **`profile_fields` went to `modules/profile`, not `modules/taxonomy`.** PDD §4
    gives that row "field catalog" in words, CLAUDE.md says one module per §4 row,
    and P11's README already recorded that P18 extends _this_ module with it —
    which also keeps P18's `profile_field_values` validating against a catalogue
    inside one folder rather than across a boundary. The content catalogs went the
    other way for the same kind of reason: PDD §4's taxonomy row names them.
  - **The taxonomy folder was removed from the coverage exclusion list**, as the
    comment there instructs. Doing so dropped branch coverage below the 80% floor
    until the controller, store and event tests were added; it is 81.41% now.
  - **The e2e suites need `pnpm infra:up` running**, which is not new and is not
    written down anywhere obvious: seven files boot the whole Nest application
    through `createApp()`, and TypeORM's connection retry makes an absent
    PostgreSQL look exactly like a hang. Half an hour went into establishing that
    the failure predated this task.
  - **No new dependency.** `pnpm -r outdated` reported four at session start —
    `lucide-react` and `lucide-react-native` 1.42.0 → 1.43.0, `expo` 57.0.20 →
    57.0.21, `babel-preset-expo` 57.0.10 → 57.0.11 — all in the two UI packages and
    none touched here; they are the `chore` commit above.
  - **`pnpm format:check` was already failing before this task and still is.** The
    57 files P14 recorded as unformatted are unchanged; every file this task
    touched is formatted. It remains a commit of its own.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
