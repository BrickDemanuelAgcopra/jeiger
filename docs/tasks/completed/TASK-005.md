- [x] TASK-005 · 2026-09-06 · PDD §3, §5.1 · ADR-001..005 · CLAUDE.md (Data, Background work) · 100 files, listed below · unit 301/301 · integration 26/26 under Testcontainers · coverage 94.62/83.42/96.03/96.74 · `db:migrate` created only `migrations` · `/ready` reports all four stores

  **Prompt:** P05. **Scope:** the data layer for `apps/api` — `src/infra/` (eight subsystems), the migration CLI, the Testcontainers harness and an `integration` Vitest project.

  **What shipped**

  | Subsystem      | Notable decisions                                                                                                                                                                                                                                                                                                                                                                         |
  | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `database/`    | Pure `dataSourceOptionsFrom` (ADR-001: `synchronize: false` is a literal, not derived from `NODE_ENV`); `migration-target.guard.ts` refuses a non-local `DATABASE_URL` unless `ALLOW_REMOTE_MIGRATIONS=true`; `DatabaseService` initialises at bootstrap inside a `try`, and `ensureInitialized()` shares one in-flight attempt between concurrent callers                                |
  | `cassandra/`   | `CassandraKeyspaceClient` applies `prepare: true` **last** on every path, so a caller cannot switch it off; the driver client is private, so no DDL path is reachable from domain code (ADR-002). `CqlMigrationRunner` holds the raw client and is the codebase's only unprepared statement                                                                                               |
  | `redis/`       | Three connections, because their requirements conflict: `cache` bounds `maxRetriesPerRequest` so an outage fails fast; `queue` and `streams` must leave it `null` (BullMQ throws otherwise, and a blocking `XREADGROUP` needs the same)                                                                                                                                                   |
  | `opensearch/`  | Prefixed names for the five ADR-004 indexes; an idempotent template runner with an empty registry — mappings are a P21 decision, and guessing an embedding dimension now would fix it before the model exists                                                                                                                                                                             |
  | `storage/`     | Signed URLs with a hard one-hour ceiling; `checkBucketVisibility` has three outcomes so MinIO's partial API degrades to `indeterminate`, never to a false "private"                                                                                                                                                                                                                       |
  | `queue/`       | `standardJobOptions` (5 attempts, jittered exponential backoff, bounded retention on both sets); `JeigerWorkerHost` writes to a per-queue dead-letter **queue**, not the `failed` set `removeOnFail` trims                                                                                                                                                                                |
  | `event-bus/`   | One stream per event name; a consumer group per _owning class_ (different classes fan out, replicas share); groups created at `0` not `$`, so a new subscriber does not skip history; acknowledge only on success; `XPENDING`-driven reclaim, because Redis exposes a delivery count nowhere else; dead-letter after four deliveries, and immediately for an entry that cannot be decoded |
  | `idempotency/` | Global interceptor: `SET NX` reservation, replay with `Idempotent-Replay: true`, 409 `idempotency_conflict` for a divergent fingerprint or an in-flight first attempt. **A failure releases the key** — a cached 500 would make a transient fault permanent for a day. `@RequiresIdempotencyKey()` makes the header mandatory                                                             |

  **Three properties hold across all of it** (recorded in `CLAUDE.md` and `apps/api/README.md`): boot never depends on a store being reachable — connect, log, carry on, and let `/health/ready` gate traffic; every store module is `@Global()`; every service depends on a narrow port in `*.types.ts` rather than a driver's whole surface, with `test/infra/port-compatibility.test.ts` asserting the real clients still satisfy them.

  **Dependencies** (`pnpm add pkg@latest`, exact pins; `pnpm outdated -r` clean beforehand): typeorm 1.1.1 · pg 8.23.0 · cassandra-driver 4.9.0 · ioredis 6.0.0 · @opensearch-project/opensearch 3.6.0 · @aws-sdk/client-s3 and s3-request-presigner 3.1127.0 · bullmq 6.3.4 · @nestjs/bullmq 12.0.0; dev: testcontainers and @testcontainers/{postgresql,redis,cassandra,opensearch} 12.1.0. `pnpm install --frozen-lockfile` reports no unmet peers.

  **APIs verified against the installed types, not recalled:** TypeORM 1.x still exposes `DataSource`, `MigrationInterface`, `poolSize` and `migrationsTableName` (checked in the unpacked tarball before writing against it) · Terminus 12's `HealthIndicatorService.check(key).attempt(fn).withTimeout().cacheFor()`, and that a `HealthCheckAttempt` is itself a valid `HealthIndicatorFunction` · `DiscoveryService.createDecorator()` plus `getMetadataByDecorator(decorator, wrapper, methodKey)` reading `Reflect.getMetadata` off the _method_ · BullMQ's `Job#shouldRetryJob` predicate, which `isFinalAttempt` mirrors exactly · ioredis 6's named ESM import and its stream-command signatures · Vitest 5's `test.projects` and `TestProject#provide`.

  **Four bugs found while proving the acceptance criteria, and fixed**

  1. **`infra/local` minted an invalid CA.** `openssl req -x509` emits `basicConstraints` itself, and the `-addext` added a second copy; X.509 forbids the duplicate, so OpenSSL and Node both rejected the CA (`unable to verify the first certificate`) and `sslmode=verify-full` could never have worked against the local stack. Introduced in TASK-002, found because `db:migrate` could not connect. Fixed in `infra/local/scripts/infra.mjs`; `openssl verify` now prints `OK`. Documented in `docs/LOCAL_SETUP.md` with the regeneration steps, because existing checkouts carry the bad pair.
  2. **`pg` lets a connection-string `sslmode` replace the `ssl` options object** rather than merge with it, so `?sslmode=verify-full` plus `ssl: { ca }` verified against the system trust store and never saw our CA. `dataSourceOptionsFrom` now strips `sslmode` when — and only when — it supplies a CA. Noted in ADR-001 and `.env.example`.
  3. **`@nestjs/config` re-read `.env` after Node had already loaded it**, so a key _deleted_ from `process.env` came back from the file. That is how the integration suite points the app at Testcontainers, and it silently pointed Postgres at the local TLS certificate instead. `ignoreEnvFile: true` makes `process.env` the single route.
  4. **Presigned upload URLs were unusable and did not bind the content type.** The AWS SDK signs `x-amz-checksum-crc32` into every presigned PUT, which a browser cannot compute (`requestChecksumCalculation: 'WHEN_REQUIRED'` removes it), and it does not sign `content-type` at all — so a URL issued for `image/webp` accepted `text/html`, which is stored XSS the moment a CDN fronts the bucket (`signableHeaders: new Set(['content-type'])`).

  Two smaller corrections in existing code. The global exception filter swallowed Terminus's readiness envelope, so `/ready` said only `service_unavailable` instead of naming the store; it now passes the envelope through **with each indicator's message stripped**, because `/ready` is `@Public()` and a driver message names hosts and ports (`test/health-envelope.test.ts`). And `db:migrate:revert` reported success when nothing was reverted; it now reads the bookkeeping table either side and says which migration it undid, or that there was none.

  **Verification (executed)**

  ```
  pnpm --filter api lint             → 0 findings
  pnpm --filter api typecheck        → clean
  pnpm test                          → 12/12 tasks; @jeiger/api 22 files, 301 tests passed
  pnpm --filter api test:integration → 5 files, 26 tests passed (Testcontainers: postgis/postgis:16-3.5,
                                        cassandra:5.0.9, redis:8.10.1, opensearchproject/opensearch:3.8.0)
  pnpm --filter api test:cov         → 94.62 stmts / 83.42 branch / 96.03 funcs / 96.74 lines (floor 80)
  pnpm build                         → 12/12
  pnpm lint                          → 10/10 tasks
  pnpm format:check                  → all matched files use Prettier code style

  pnpm --filter api db:migrate       → "no pending migrations; the `migrations` table is up to date."
  psql \dt                           → public.migrations only. (spatial_ref_sys, geometry_columns and the
                                        topology tables are the PostGIS extension, installed at container
                                        init by TASK-002, not by the migration runner.)
  DATABASE_URL=...db.staging.jeiger.app... db:migrate
                                     → exit 1, "Refusing to run migrations against
                                        db.staging.jeiger.app: it is not a local database."
  ...same, plus ALLOW_REMOTE_MIGRATIONS=true
                                     → passes the guard, then fails at DNS (ENOTFOUND). The override works
                                        and the guard is what was bypassed, not the connection.
  pnpm --filter api db:seed          → "no seeders registered yet."
  pnpm --filter api db:migrate:revert → "nothing to revert."
  ```

  Acceptance: all listed tests pass under Testcontainers ✓ · `db:migrate` creates the `migrations` table only ✓ · `/ready` reports all four stores — `postgres`, `cassandra`, `redis`, `opensearch`; the integration suite asserts all four `up`, the unit suite asserts that a single `down` produces a 503 ✓

  **Known and accepted**

  - **Throttler storage is still in-memory.** `apps/api/README.md` (written in TASK-004) forward-referenced this to P05, but the P05 prompt in `docs/IMPLEMENTATION_PLAN.md` does not list it and a shared counter needs a design of its own. With several replicas each pod enforces the configured limit independently, so the effective limit is limit × replicas — correct for one pod, weaker than the buckets in `security/` read as promising. Recorded in the README so it is not mistaken for done; it has to land before the API runs at more than one replica.
  - **`@nestjs/typeorm` is deliberately not installed.** No entities exist until P07, and its `forRootAsync` awaits `initialize()` — so a database down at boot would fail the process instead of failing readiness. P07 can layer `TypeOrmModule.forRootAsync({ dataSourceFactory })` over the same `DataSource`.
  - **`src/migrations` is empty on purpose.** The runner ships before the schema; each table arrives with the module that owns it. The up/down round-trip is proved against a fixture migration written to a temp directory.
  - **`INDEX_TEMPLATES` and `SEEDERS` are empty registries.** Mappings belong to P21 and reference data to the module that owns the table; filling either now would be inventing requirements.
  - **`queue.service.ts` sits at 31% unit coverage, by choice.** Constructing a BullMQ `Queue` opens a Redis connection, so its behaviour is proved in `test/integration/queue.integration.test.ts` (idempotency-key dedupe, key prefixing, dead-letter payload) rather than against a fake that would only test the fake. The 80% floor holds without excluding it.
  - **Coverage excludes `**/*.module.ts` and `database/scripts/**`** — declarative DI wiring and CLI entrypoints, the same rationale already applied to `main.ts` in TASK-004.
  - **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Nothing here depends on it.

  **Files (100)**

  - Created (73): `apps/api/src/infra/` — `health-timeouts.ts`, `infra.module.ts`; `database/{ca-certificate,data-source.cli,data-source.options,database.health,database.module,database.service,migration-target.guard}.ts` and `database/scripts/{migrate,revert,run-cli,seed,standalone-data-source}.ts`; `cassandra/{cassandra-keyspace.client,cassandra.constants,cassandra.health,cassandra.module,cassandra.service,cassandra.types,cql-migration.runner}.ts`; `redis/{redis.constants,redis.decorators,redis.factory,redis.health,redis.module,redis.registry,redis.types}.ts`; `opensearch/{index-names,index-template.runner,opensearch.health,opensearch.module,opensearch.service}.ts`; `storage/{bucket-visibility,storage.module,storage.service,storage.types}.ts`; `queue/{base.processor,job-options,queue.constants,queue.module,queue.service}.ts`; `event-bus/{event-bus.constants,event-bus.consumer,event-bus.module,event-bus.publisher,event-bus.registry,event-envelope,on-domain-event.decorator}.ts`; `idempotency/{idempotency.decorator,idempotency.interceptor,idempotency.module,idempotency.record}.ts`. Also `apps/api/src/common/exceptions/idempotency-conflict.exception.ts` and `apps/api/src/migrations/README.md`. Tests: `test/health-envelope.test.ts`; `test/infra/{cassandra,container-images,data-source.options,event-bus,event-bus.registry,idempotency,migration-target.guard,opensearch,port-compatibility,queue,redis,services,storage}.test.ts`; `test/infra/support/{env,fake-redis-streams,health}.ts`; `test/integration/{event-bus,health,idempotency,migrations,queue}.integration.test.ts`; `test/setup/{containers,global-setup,integration.setup}.ts`.
  - Modified (27): `apps/api/{package.json,README.md,.env.example,vitest.config.ts}`; `apps/api/src/{app.module.ts,env/env.module.ts,health/health.controller.ts,health/health.module.ts,common/filters/all-exceptions.filter.ts}`; `apps/api/test/{bootstrap.e2e.test.ts,support/env.setup.ts}`; `infra/local/scripts/infra.mjs`; `docs/{LOCAL_SETUP.md,adr/ADR-001.md}`; `CLAUDE.md`; `package.json`; `turbo.json`; `pnpm-lock.yaml`; `Pending_Tasks.md`; `Completed_Tasks.md`.
