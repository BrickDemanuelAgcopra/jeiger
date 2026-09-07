# @jeiger/api

JEIGER REST/WebSocket API — a NestJS 12 modular monolith, ESM, strict TypeScript.

One codebase, four images (PDD §16): `api-core`, `api-worker`, `notification-worker`, `indexer`.
Only `api-core` exists today; the worker entrypoints arrive with their Dockerfiles in TASK-006.

**Scaffolded by:** P04 · TASK-004. **Data layer:** P05 · TASK-005.
**Source of truth:** `docs/JEIGER_PDD.md` §3, §4, §5.1, §14, §15, §17.

## Running it

```bash
pnpm infra:up                       # Postgres, Cassandra, Redis, OpenSearch, MinIO, collector, Jaeger
cp apps/api/.env.example apps/api/.env
pnpm --filter api dev               # http://localhost:3001
```

| URL                      | What                                                |
| ------------------------ | --------------------------------------------------- |
| `/api/v1/health/live`    | Liveness. Touches nothing external, by design.      |
| `/api/v1/health/ready`   | Readiness. Postgres, Cassandra, Redis, OpenSearch.  |
| `/docs`, `/docs-json`    | OpenAPI UI and schema — **absent in production**.   |
| `http://localhost:16686` | Jaeger. Traces arrive via the local OTLP collector. |

## Scripts

| Script                | What it does                                                              |
| --------------------- | ------------------------------------------------------------------------- |
| `dev`                 | `tsc --watch` alongside `node --watch`, with the OTel preload             |
| `build`               | `tsc` → `dist/`                                                           |
| `start`               | Runs the build, telemetry preloaded (`--import ./dist/telemetry/otel.js`) |
| `lint`                | oxlint with the shared `nest` preset (ADR-008)                            |
| `typecheck`           | `tsc --noEmit` over `src` **and** `test`                                  |
| `test`                | Vitest, `unit` project — no Docker, no network                            |
| `test:integration`    | Vitest, `integration` project — Testcontainers; **needs Docker**          |
| `test:cov`            | Vitest with the 80% coverage floor CLAUDE.md requires                     |
| `db:migrate`          | Apply pending migrations. Refuses a non-local `DATABASE_URL`              |
| `db:migrate:revert`   | Undo the most recent migration, one step only                             |
| `db:migrate:generate` | TypeORM CLI, against the compiled `data-source.cli.js`                    |
| `db:seed`             | Reference data. The seeder registry is empty until P07                    |

There is no `@nestjs/cli`: it bundles its own `typescript ~6.0.2` and drives the tsc **JS API**, which
TypeScript 7 (the Go port this repo pins) no longer exposes. `tsc` compiles both the watch build and the
release build, so "works in dev, breaks in build" cannot happen.

Vitest transforms with **SWC** rather than esbuild, because esbuild does not implement
`emitDecoratorMetadata` and Nest's constructor injection needs `design:paramtypes`.

## Layout

```
src/
  main.ts                 entry point — reflect-metadata, then listen
  bootstrap.ts            every global concern, in one function the tests also call
  app.module.ts           composition root; registers the two global guards
  env/                    validated environment (@jeiger/config `apiEnvSchema`) + typed EnvService
  telemetry/              OpenTelemetry preload; PDD §17 span attributes
  logging/                pino wiring + the PII redaction path list
  security/               throttler module + the rate-limit buckets and their decorators
  health/                 Terminus liveness and readiness
  common/                 @Public(), the global guard, the ValidationPipe, the exception filter
  infra/                  the data layer (below) — the only place a store client is constructed
  migrations/             TypeORM migrations. Empty until P07; the runner ships before the schema
  modules/<28 folders>    one per PDD §4 module — READMEs only until each module's own prompt
```

## The data layer (`src/infra`, TASK-005)

| Folder         | What it owns                                                                           | Refs      |
| -------------- | -------------------------------------------------------------------------------------- | --------- |
| `database/`    | The TypeORM `DataSource`, the migration CLI and the guard that refuses a remote target | ADR-001   |
| `cassandra/`   | Per-keyspace clients that can only issue **prepared** statements, and the CQL runner   | ADR-002   |
| `redis/`       | Three connections — `cache`, `queue`, `streams` — with the options each role requires  | PDD §5.1  |
| `opensearch/`  | The client, the prefixed index names and the index-template runner                     | ADR-004   |
| `storage/`     | S3 signed URLs and the "is this bucket public?" check                                  | ADR-005   |
| `queue/`       | BullMQ with one retry/retention policy and a dead-letter queue per queue               | PDD §12   |
| `event-bus/`   | Domain events on Redis Streams: publish, consumer groups, reclaim, dead-letter         | ADR-003   |
| `idempotency/` | The global `Idempotency-Key` interceptor and `@RequiresIdempotencyKey()`               | CLAUDE.md |

Three properties hold across all of them:

- **Boot never depends on a store being reachable.** Each service attempts its connection at bootstrap,
  logs a failure and carries on; `/health/ready` is what keeps traffic away. A pod that crash-loops on a
  database blip turns a thirty-second outage into a rolling restart of every replica.
- **Every store module is `@Global()`.** A domain module takes a repository, a keyspace client or the event
  publisher by constructor injection, without importing anything.
- **Each service depends on a narrow port**, not on the driver's whole surface, so unit tests supply a
  small fake. `test/infra/port-compatibility.test.ts` asserts the real clients still satisfy the ports.

## What is global, and why

| Concern        | Where                                     | Note                                                                                                 |
| -------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Environment    | `env/env.module.ts`                       | Validated at boot by `apiEnvSchema`; `override: false`, so a stale `.env` never beats a real env var |
| Authentication | `common/guards/jwt-auth.guard.ts`         | **Deny-by-default.** Placeholder until P10 — it refuses everything not marked `@Public()`            |
| Rate limiting  | `security/`                               | One `default` throttler; strict buckets are per-route overrides. **Still in-memory** — see below     |
| Validation     | `common/pipes/validation.pipe.ts`         | `whitelist` + `forbidNonWhitelisted` + `transform`; failures become dotted-path `fieldErrors`        |
| Errors         | `common/filters/all-exceptions.filter.ts` | Every response is the `ErrorEnvelope` from `@jeiger/contracts`; causes are logged, never sent        |
| Logging        | `logging/`                                | pino JSON, request id in and out, `trace_id` from the active span, PII redacted before serialisation |
| Tracing        | `telemetry/otel.ts`                       | OTLP → local collector → Jaeger. See `docs/adr/ADR-010.md` for why not `@nestjs/observe`             |
| Versioning     | `bootstrap.ts`                            | `/api` + `VersioningType.URI` ⇒ `/api/v1/...`. Express 5 / path-to-regexp v8 route syntax            |

Adding a route means writing the controller and, if it mutates, `@Requires('<feature.key>')` (PDD §6, arrives
in TASK-014). None of the above needs touching again.

## Deliberately not here yet

Real JWT verification and `RolesGuard` (P10) · `@Requires()` / the `can()` pipeline (P14) · every domain
controller, DTO and migration. The `src/modules/` folders are empty on purpose: the boundary exists before
the code does, so no module gets quietly folded into its neighbour.

**Throttler storage is still in-memory.** `@nestjs/throttler` counts per process, so with several replicas
each pod enforces the configured limit on its own and the effective limit is that limit times the replica
count. It is correct for one pod and for local development, and it is not a correctness bug — but it is a
weaker guarantee than the buckets in `security/` read as promising, and it needs a shared counter before
the API runs at more than one replica. It is not part of TASK-005 (the P05 prompt in
`docs/IMPLEMENTATION_PLAN.md` does not list it) and is recorded here so it is not mistaken for done.
