# @jeiger/api

JEIGER REST/WebSocket API — a NestJS 12 modular monolith, ESM, strict TypeScript.

One codebase, four images (PDD §16): `api-core`, `api-worker`, `notification-worker`, `indexer`.
Only `api-core` exists today; the workers arrive with the queue layer in TASK-005.

**Scaffolded by:** P04 · TASK-004. **Source of truth:** `docs/JEIGER_PDD.md` §4, §14, §15, §17.

## Running it

```bash
pnpm infra:up                       # Postgres, Cassandra, Redis, OpenSearch, MinIO, collector, Jaeger
cp apps/api/.env.example apps/api/.env
pnpm --filter api dev               # http://localhost:3001
```

| URL                      | What                                                |
| ------------------------ | --------------------------------------------------- |
| `/api/v1/health/live`    | Liveness. Touches nothing external, by design.      |
| `/api/v1/health/ready`   | Readiness. Store indicators land in TASK-005.       |
| `/docs`, `/docs-json`    | OpenAPI UI and schema — **absent in production**.   |
| `http://localhost:16686` | Jaeger. Traces arrive via the local OTLP collector. |

## Scripts

| Script      | What it does                                                              |
| ----------- | ------------------------------------------------------------------------- |
| `dev`       | `tsc --watch` alongside `node --watch`, with the OTel preload             |
| `build`     | `tsc` → `dist/`                                                           |
| `start`     | Runs the build, telemetry preloaded (`--import ./dist/telemetry/otel.js`) |
| `lint`      | oxlint with the shared `nest` preset (ADR-008)                            |
| `typecheck` | `tsc --noEmit` over `src` **and** `test`                                  |
| `test`      | Vitest                                                                    |
| `test:cov`  | Vitest with the 80% coverage floor CLAUDE.md requires                     |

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
  modules/<28 folders>    one per PDD §4 module — READMEs only until each module's own prompt
```

## What is global, and why

| Concern        | Where                                     | Note                                                                                                 |
| -------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Environment    | `env/env.module.ts`                       | Validated at boot by `apiEnvSchema`; `override: false`, so a stale `.env` never beats a real env var |
| Authentication | `common/guards/jwt-auth.guard.ts`         | **Deny-by-default.** Placeholder until P10 — it refuses everything not marked `@Public()`            |
| Rate limiting  | `security/`                               | One `default` throttler; strict buckets are per-route overrides. In-memory until Redis (P05)         |
| Validation     | `common/pipes/validation.pipe.ts`         | `whitelist` + `forbidNonWhitelisted` + `transform`; failures become dotted-path `fieldErrors`        |
| Errors         | `common/filters/all-exceptions.filter.ts` | Every response is the `ErrorEnvelope` from `@jeiger/contracts`; causes are logged, never sent        |
| Logging        | `logging/`                                | pino JSON, request id in and out, `trace_id` from the active span, PII redacted before serialisation |
| Tracing        | `telemetry/otel.ts`                       | OTLP → local collector → Jaeger. See `docs/adr/ADR-010.md` for why not `@nestjs/observe`             |
| Versioning     | `bootstrap.ts`                            | `/api` + `VersioningType.URI` ⇒ `/api/v1/...`. Express 5 / path-to-regexp v8 route syntax            |

Adding a route means writing the controller and, if it mutates, `@Requires('<feature.key>')` (PDD §6, arrives
in TASK-014). None of the above needs touching again.

## Deliberately not here yet

Real JWT verification and `RolesGuard` (P10) · `@Requires()` / the `can()` pipeline (P14) · every data store,
the BullMQ queues, the Redis throttler storage and the `IdempotencyInterceptor` (P05) · every domain
controller and DTO. The `src/modules/` folders are empty on purpose: the boundary exists before the code
does, so no module gets quietly folded into its neighbour.
