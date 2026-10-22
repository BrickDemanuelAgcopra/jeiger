- [x] TASK-004 · 2026-09-06 · CLAUDE.md (Backend, Security, Testing) · PDD §4, §14, §15, §17 · PRD §12 (gains question 8) · 52 files, listed below · boots, all five acceptance criteria executed against the running local stack, 85 tests green, coverage 99.23% statements / 90.27% branches against the 80% floor

  **Prompt:** P04 — `apps/api` NestJS 12 skeleton with global security.

  `apps/api` was a one-line placeholder from TASK-001. Every backend prompt after this one builds inside it,
  so the cross-cutting posture — validation, authz default, error shape, logging redaction, rate limiting,
  tracing — had to land before the first domain module exists; these are the things that never get
  retrofitted evenly. `apps/api` is the first runtime consumer of both TASK-002's `@jeiger/config` and
  TASK-003's `@jeiger/contracts`.

  **Files touched**
  - Bootstrap: `src/main.ts`, `src/bootstrap.ts`, `src/app.module.ts`
  - Environment: `src/env/env.module.ts`, `src/env/env.service.ts`
  - Telemetry: `src/telemetry/otel.ts`, `src/telemetry/span-attributes.ts`
  - Logging: `src/logging/logging.module.ts`, `src/logging/redaction.ts`
  - Security: `src/security/throttling.module.ts`, `src/security/throttle-buckets.ts`
  - Cross-cutting: `src/common/decorators/public.decorator.ts`, `src/common/guards/jwt-auth.guard.ts`,
    `src/common/pipes/validation.pipe.ts`, `src/common/filters/all-exceptions.filter.ts`,
    `src/common/exceptions/validation-failed.exception.ts`
  - Health: `src/health/health.module.ts`, `src/health/health.controller.ts`
  - Module skeleton: `src/modules/<28>/README.md` (one per PDD §4 row)
  - Tests: `test/bootstrap.e2e.test.ts`, `test/production-mode.e2e.test.ts`, `test/error-mapping.test.ts`,
    `test/redaction.test.ts`, `test/throttle-buckets.test.ts`, `test/jwt-auth.guard.test.ts`,
    `test/span-attributes.test.ts`, `test/env.test.ts`, `test/support/probe.module.ts`,
    `test/support/env.setup.ts`
  - Workspace config: `apps/api/package.json`, `tsconfig.json`, `tsconfig.test.json`, `vitest.config.ts`,
    `README.md`; `src/index.ts` deleted
  - Outside `apps/api`: `packages/config/package.json`, `tsconfig.json`, `tsconfig.test.json`,
    `oxlint/nest.json` (new), `README.md`; `packages/contracts/src/errors.ts`, `test/errors.test.ts`;
    `turbo.json`, root `package.json`; `docs/adr/ADR-010.md` (new), `docs/adr/README.md`,
    `docs/JEIGER_PRD.md`

  **Verification**

  ```
  $ pnpm outdated -r                     → nothing outdated (start and end of session)
  $ pnpm audit --audit-level high        → No known vulnerabilities found
  $ pnpm lint                            → 9 successful, 9 total (0 warnings, 0 errors)
  $ pnpm typecheck                       → 11 successful, 11 total
  $ pnpm test                            → 11 successful, 11 total
      @jeiger/api        8 files, 85 tests passed
      @jeiger/contracts  7 files, 63 tests passed
      @jeiger/config     2 files, 34 tests passed
      @jeiger/ui         4 files, 21 tests passed
  $ pnpm build                           → 4 successful, 4 total
  $ pnpm format:check                    → All matched files use Prettier code style!
  $ pnpm --filter api test:cov
      Statements 99.23% (129/130) · Branches 90.27% (65/72) · Functions 100% (38/38) · Lines 99.14%
      → clears the CLAUDE.md 80% floor, which vitest.config.ts now enforces as a threshold
  ```

  **Acceptance criteria, executed against `pnpm --filter api dev` with the local stack up**

  ```
  GET /api/v1/health/live      → HTTP 200  {"status":"ok"}                                    [ACCEPTANCE]
  GET /api/v1/health/ready     → HTTP 200  {"status":"ok","info":{},"error":{},"details":{}}
  GET /docs                    → HTTP 200  (swagger-ui); /docs-json lists /api/v1/health/live  [ACCEPTANCE]
  GET /api/v1/no-such          → HTTP 404  {"code":"not_found","fieldErrors":[],"requestId":"bb07bb13-…"}
  x-request-id: acceptance-004 → echoed back on the response
  Jaeger  /api/traces?service=jeiger-api-core → 22 traces                                      [ACCEPTANCE]
      root span "GET /api*path" → url.path=/api/v1/acceptance-004, status 404, 12 spans
      resource deployment.environment.name=development, telemetry.sdk.version=2.11.0
      no /health/ spans — probes are dropped at the instrumentation, not sampled away later
  ```

  The fourth criterion — "a request with an unknown DTO field returns 400 with `fieldErrors`" — has no live
  route to exercise, because no domain DTO exists until P07. It is proved instead by
  `test/bootstrap.e2e.test.ts`, which boots the app through the _same_ `createApp()` that `main.ts` calls,
  adds one probe controller, and asserts `{"code":"validation_failed", fieldErrors:[{path:"isAdmin",
code:"whitelistValidation"}]}` at HTTP 400, plus `participants.0.sharePct` for a nested failure.
  [ACCEPTANCE]

  **Decisions recorded, not invented**
  - **PRD §12 gains question 8, and ADR-010.** The prompt named `@nestjs/observe` as the OpenTelemetry
    layer. Reading the published package (0.1.8) first, as CLAUDE.md requires, showed it is not
    OpenTelemetry at all: `ObserveOptions` _requires_ an `appKey`/`appSecret` issued by
    `observe.nestjs.com`, it posts a proprietary wire contract to its own hosted collector rather than
    OTLP, and `sourceContext` defaults to uploading application source. It cannot feed
    `infra/local/otel/collector.yaml`, so the prompt's own acceptance criterion ("traces visible in
    Jaeger") is unreachable through it. Confirmed with the user, then implemented with the OpenTelemetry
    SDK, which is what PDD §17 actually describes. Whether to _also_ buy the hosted APM is a product
    question, so it is recorded rather than silently answered.
  - **Instrumentations are listed one by one** (`http`, `express`, `pino`) instead of
    `auto-instrumentations-node`: the store instrumentations belong with the stores in TASK-005, and a
    package that silently patches thirty libraries has no business in a service whose dependencies do not
    exist yet. The ESM loader hook (`@opentelemetry/instrumentation/hook.mjs`) is registered because JEIGER
    is ESM and instrumentation patches through `require` — without it the service emits no spans and says
    nothing about it.
  - **28 module folders, not the 27 the prompt says.** PDD §4's table has 28 rows; CLAUDE.md lists the same 28. Each README cites the module's PRD range and the prompt that implements it, read out of
    `docs/IMPLEMENTATION_PLAN.md` rather than guessed. The env wiring lives in `src/env/`, not
    `src/config/`, so it cannot be mistaken for the CFG-\* `modules/config` module.
  - **One `default` throttler, overridden per route.** `@nestjs/throttler` applies _every_ named throttler
    to _every_ route, so registering `auth`/`otp`/`invitation`/`game` as named throttlers would have
    subjected the masonry feed to the OTP limit. The strict buckets are `@Throttle({ default: … })`
    overrides exposed as `@AuthThrottle()`, `@OtpThrottle()`, `@InvitationThrottle()`, `@GameThrottle()`,
    ready for the controllers that arrive in P10+. Rate limits are a security control, not a product rule,
    so they are reviewed constants rather than PDD §21 `config` rows.
  - **An oversize request body is a 413, not a 500.** Nest's `ExpressAdapter#mapException` maps only
    `SyntaxError` and `URIError`, so `body-parser`'s `PayloadTooLargeError` — a plain `Error` carrying
    `status: 413`, the `http-errors` convention every Express middleware follows — fell through to the
    filter's default branch and became a 500 with an `error`-level "Unhandled exception". That pages
    someone for a client mistake and buries the signal that somebody is probing with large bodies. The
    filter now honours a middleware error's own **4xx** status (5xx is still ours to keep quiet about), and
    413/415 map to `validation_failed`. Found by probing the running server during self-review; verified
    `HTTP 413 {"code":"validation_failed","message":"request entity too large"}`.
  - **The invitation bucket is 120/hour, not 30.** A test asserting "OTP is the tightest bucket" failed and
    was right to: at 30/hour, an organizer could not invite a full event, since PDD §21 caps
    `event.max_participants` at 50. The limit was raised above two full events.
  - **`fieldErrorsFromZod` now emits dotted paths** (`participants.1.share_pct`), not zod's
    `participants[1].share_pct`. TASK-003's own docstring promised the dotted form while the code emitted
    brackets; the mismatch only became visible here, where `class-validator` (which produces
    `participants.0.sharePct`) and zod both feed the same `FieldError`. Two path syntaxes in one envelope
    defeats the point of having one type, so contracts was aligned to what it already documented.
  - **`packages/config` now builds to `dist/`.** Its `exports` pointed at `src/*.ts`, which is fine for
    tooling presets resolved by path but impossible for a Node process: `apps/api` is the first deployable
    to _execute_ `apiEnvSchema`, and it failed to boot with `ERR_MODULE_NOT_FOUND` on `env.schema.js`. It
    now compiles like `packages/contracts`; the preset paths are unchanged.
  - **`setGlobalPrefix('/api')` with the leading slash.** Nest stores the prefix verbatim and the Express
    adapter mounts its 404 handler with `use(prefix, router)`; under Express 5 / path-to-regexp v8 a mount
    path of `api` compiles to a pattern that never matches, so unknown paths fell through to Express's own
    HTML error page. A terminal handler added after `app.init()` covers paths outside the prefix too, so
    every error response is the contracts envelope — asserted for both cases.
  - **`@nestjs/cli` is not installed.** It bundles `typescript ~6.0.2` and drives the tsc **JS API**, which
    TypeScript 7 (this repo's pinned Go port) no longer exposes. `tsc` compiles the watch build and the
    release build alike, so the two cannot diverge. Vitest transforms with **SWC**, because esbuild does not
    implement `emitDecoratorMetadata` and Nest's constructor injection needs `design:paramtypes` — verified
    empirically that tsgo 7.0.2 _does_ emit it.
  - **`.env.example` is what the test suite boots from** (`process.loadEnvFile`), so a key added to
    `apiEnvSchema` but not to the file a developer copies fails the suite rather than the next onboarding.
  - **`packages/config/oxlint/nest.json`** is a new shared preset: `no-extraneous-class` with
    `allowWithDecorator` (an empty decorated class _is_ a `@Module`) and `no-unassigned-import` allowing
    `reflect-metadata` by name. Both narrow allowances rather than disabled rules; `apps/game` will use the
    same preset.
  - **Coverage moved to a `test:cov` turbo task** with `outputs: ["coverage/**"]`, rather than putting the
    output on `test`, which warned on every workspace that emits none — the TODO TASK-003 left in
    `turbo.json`.

  **Known and accepted**
  - `@nestjs/throttler@6.5.0` declares peers up to `@nestjs/common@^11`; 6.5.0 is the latest published and
    the mismatch is only a stale range. `pnpm install` warns; the guard is exercised end to end (the
    `x-ratelimit-*` headers in the acceptance run come from it) and by test.
  - Throttler storage is in-memory, so a limit is per-pod until the Redis storage lands with `RedisModule`
    in TASK-005. `/health/ready` reports no store indicators for the same reason.
  - `JwtAuthGuard` refuses every route without `@Public()`. That is deliberate for a placeholder — a
    placeholder that lets traffic through is indistinguishable from a working guard until it matters — and
    it warns once at boot so the state is never invisible.

  **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
  succeeds. Nothing in this task depends on it.
