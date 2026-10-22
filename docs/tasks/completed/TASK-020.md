- [x] TASK-020 · 2026-09-10 · BIZ-3, HOME-3 (data side), HOME-6 (data side) · PDD §5.1 `product_action_log`, §5.2 `products`, §7 step 4 · feature map §6, §7, §40 · 42 files, listed below · `pnpm lint typecheck` clean, 658 contracts + 2 833 API unit tests, 369 integration tests (Testcontainers), both migration chains applied locally, all four acceptance criteria asserted

  **Prompt:** P20 · **Commits:** `5af56f9` chore(deps): zod 4.6.1, nodemailer 10.0.2, aws-sdk 3.1129.0, `d966dcf` feat(contracts): the product vocabulary, its money rule and URL moderation, `7f049db` feat(business): the product catalogue, card actions and counters.

  **Files touched**

  - Contracts: `packages/contracts/src/product.ts` (new — vocabularies, `ProductWriteSchema`, `isProductUrlAllowed`, `ProductActionSchema`, `ProductStatsSchema`, `PRODUCT_STAT_FIELDS`, `ProductSearchQuerySchema`), `feature-keys.ts` (`masonry.featured.buy` → `kind: 'limit'`), `config-keys.ts` (seven `product.*` keys), `rbac.ts` (two widened descriptions), `index.ts`; `packages/contracts/test/product.test.ts`.
  - Migrations: `apps/api/src/migrations/1789001300000-CreateProductTables.ts` (new — `products`, `product_stats`, `product_stats_daily`), `migrations/cql/product-action-log.ts` (new — `product_action_log`, `product_actions_by_user`), `migrations/cql/index.ts`.
  - Module: `apps/api/src/modules/business/products/` — `product.store.ts`, `product.service.ts`, `product-search.service.ts`, `product-action.service.ts`, `product-stats.processor.ts`, `product.presenter.ts`, `product.events.ts`, `product.constants.ts`, `product-media-owner.contributor.ts`, `product-data-rights.contributor.ts`, `products.controller.ts`, `business-products.controller.ts`, `admin-products.controller.ts`, `dto/product.dto.ts`, `entities/product.entity.ts`, `entities/product-stats.entity.ts` (all new); `business.module.ts` (now `forRoot({processors})`), `README.md`.
  - Cross-module: `infra/queue/queue.constants.ts` (`product-stats`), `infra/database/entity-registry.ts`, `modules/content/media/media-lookup.port.ts` + `media.store.ts` (`mediaIdsFor`), `src/app.module.ts`, `src/api-worker.module.ts`.
  - Infra: `infra/local/init/postgres/01-extensions.sql` (`pg_trgm` — a P19 defect, see below).
  - Tests: `test/modules/business/products.service.test.ts`, `product-actions.test.ts`, `product-search.test.ts`, `product-registries.test.ts`, `products.controllers.test.ts`, `support/product-fakes.ts`, `test/integration/products.integration.test.ts` (all new); `test/admin-routes.e2e.test.ts` and `test/infra/cql-migrations.test.ts` extended.
  - Docs: `docs/adr/ADR-027-products-and-action-log.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 questions 58–62.

  **Verification**

  ```
  pnpm lint        Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  pnpm typecheck   Tasks: 12 successful, 12 total
  pnpm test        Tasks: 12 successful, 12 total
                   @jeiger/contracts  31 files,   658 passed
                   @jeiger/api       170 files, 2 833 passed | 1 skipped
                   @jeiger/ui          9 files,   180 passed
                   @jeiger/config      3 files,    59 passed
  pnpm --filter api test:integration   19 files, 369 passed   (Testcontainers)
  ```

  Migrations, applied against the local stack:

  ```
  db:migrate:      Migration CreateProductTables1789001300000 has been executed successfully.
  db:migrate:cql:  jeiger_core applied 0002-user-audit-trail, 0003-product-action-log.
  ```

  `\d products` shows `price_minor bigint`, the eight CHECKs, and all seven indexes including
  `products_name_trgm_idx gin (name gin_trgm_ops)` and `products_tags_idx gin (tags)`;
  `DESCRIBE TABLE jeiger_core.product_action_log` shows `PRIMARY KEY ((product_id, day), ts, action_id)`.

  **The four acceptance criteria**

  - _Minor-unit price validation (no floats)_ — `packages/contracts/test/product.test.ts` (`19.99`
    and `-1` refused, `3500` JPY kept, `featured`/`status` refused by `.strict()`);
    `products.service.test.ts` (reaches the column as `'1999'`); `products.integration.test.ts`
    (`products_price_check` refuses a negative, and a float sent straight to SQL rounds to 20 —
    which is _why_ the DTO and the schema are the real defence).
  - _Featured quota deny_ — `products.service.test.ts`: allowed at the limit, refused past it, the
    product being featured not counted against itself, unmetered skipped, un-featuring works with
    the grant gone, a non-live product refused; `products.controllers.test.ts` asserts the decorator
    split and that the limit comes from `@Entitlement()`.
  - _Action log write + aggregate job_ — `product-actions.test.ts`: both Cassandra tables in **one**
    batch, every value bound, `now()` server-side, a 50-action burst enqueuing **one** job, the
    roll-up idempotent across runs, moving down on a lower recount, and skipping an unknown type;
    `products.integration.test.ts` proves the same idempotency against real SQL.
  - _Theme search_ — `products.integration.test.ts`: name, description and tag matches, tag-array
    narrowing, featured first, `%` treated as text, and — the one that matters — a draft, an
    archived product and a product of an unpublished listing all absent rather than unranked.

  **Notes and decisions**

  - **`masonry.featured.buy` changed from `boolean` to `limit`, agreed with the user before
    implementation.** A boolean can only say "this plan may feature products", which is _unlimited_
    featured products for anybody on any paid plan — `masonry_featured_ratio` then picks at random
    and there is no ladder to sell. The alternative (a `plan`-scoped `config` row) was rejected
    because the business module cannot learn its owner's plan id without widening
    `EntitlementMatrixService`'s export, which would make `can()` step 4 reachable from outside the
    module that owns it. `plan-defaults.ts` seeds no entitlement cells, so no data moved. ADR-027 §1.
  - **`product_actions_by_user` is a compliance requirement, not an optimisation.** Cassandra deletes
    only by primary key and the log's key is the product; without the second table `AUTH-6` erasure
    could not find a person's rows and would leave every one of them, silently.
    `product-registries.test.ts` pins the delete order — log rows first, index partition last — so a
    failure halfway is resumable.
  - **The counters are split into a daily table and a total** so the roll-up moves totals by a
    _delta_ and a redelivered job is a no-op. The totals row is seeded by a **separate statement**:
    every CTE in one statement reads the same snapshot, so a row inserted in a CTE is invisible to an
    `UPDATE` in the same statement and the first roll-up of every product would silently update
    nothing. That was found while writing the statement, not after.
  - **The debounce is the BullMQ job id, not a timer.** `FakeQueue` reproduces `Queue.add`'s refusal
    of a duplicate id, because a fake that appended every call would let a broken debounce pass.
  - **`CreateProductDto` is the base and `UpdateProductDto` the subclass**, not the other way round.
    `class-validator` accumulates metadata down the prototype chain, so a subclass can loosen an
    inherited rule with `@IsOptional()` but cannot tighten one by omitting it — deriving Create from
    a fully-optional base would have made `name` optional on create, silently. The
    `TopicCreateDto`/`TopicUpdateDto` arrangement, for the same reason.
  - **A P19 defect this task inherited and fixed.** `infra/local/init/postgres/01-extensions.sql`
    installs three extensions and states that "migrations never issue `CREATE EXTENSION`, because the
    application roles are not superusers" — while P19's business migration issues exactly that for
    `pg_trgm`. `pnpm db:migrate` therefore failed at `CreateBusinessTables1789001200000` with
    `permission denied to create extension "pg_trgm"` on a fresh local stack, and P20's migration
    carries the same line. Adding `pg_trgm` to the init script is what that comment prescribes;
    `CREATE EXTENSION IF NOT EXISTS` is a no-op notice once it exists, so neither migration needed
    editing. The Testcontainers suite never saw it because it runs as a superuser.
  - **The React family was _not_ upgraded, and the reason is recorded in `5af56f9`.**
    `@types/react` 19.2.18 → 19.3.0 breaks JSX typing in both UI packages: `packages/ui`'s
    lucide-backed `Icon` loses `className`, and every `react-native-svg` class in
    `packages/ui-native` fails as "not a valid JSX element type … missing context, setState,
    forceUpdate, props, state". A `pnpm.overrides` pin collapsing the tree to a single 19.3.0 copy
    was tried and does **not** fix it, so it is the types release rather than a duplicate resolution.
    `react`, `react-dom` and `react-test-renderer` stay at 19.2.8 beside their types. Worth a task of
    its own. The other six packages (zod, nodemailer, two `@aws-sdk`) are current.
  - **`pnpm audit` reports the same 5 high advisories, all `multer`, and none of them P20's.** They
    are transitive through `@nestjs/platform-express` and the count is byte-identical before and
    after this task, which added no dependency. Unchanged since P19 recorded it; the fix is a Nest
    platform bump rather than anything a feature prompt can do.
  - **`pnpm format:check` fails on 46 pre-existing files**, as P14, P17, P18 and P19 recorded. Every
    code and doc file this task touched is Prettier-clean, checked explicitly.
  - **Deferred by design, and named where they are deferred:** a wishlist is a P22 collection, a
    rating is a P22 review (P20 counts them, P22 averages them), `create_event` is P23's pre-filled
    draft, `gift` is P76's payment flow and is refused _by name_ rather than logged. PRD §12
    questions 58–62.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
