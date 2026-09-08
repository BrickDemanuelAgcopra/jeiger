/**
 * Vitest for `apps/api`, split into two projects (PDD §18).
 *
 * **unit** — everything in `test/`, no Docker, no network. This is what
 * `pnpm test` runs and what the coverage floor is measured against.
 *
 * **integration** — `test/integration/`, against real PostgreSQL, Redis,
 * Cassandra and OpenSearch started by Testcontainers. Run separately
 * (`pnpm --filter api test:integration`) because it needs a Docker daemon and
 * takes minutes rather than seconds; CI runs both.
 *
 * Vitest transforms TypeScript with esbuild, which implements
 * `experimentalDecorators` but *not* `emitDecoratorMetadata` — so under the
 * default pipeline every Nest provider would lose its `design:paramtypes` and
 * DI would fail with "Nest can't resolve dependencies". SWC implements both, so
 * it replaces esbuild for this workspace only. The production build still goes
 * through `tsc` (see package.json `build`).
 */

import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const swcPlugin = swc.vite({
  module: { type: 'es6' },
  jsc: {
    target: 'es2023',
    parser: { syntax: 'typescript', decorators: true },
    transform: { legacyDecorator: true, decoratorMetadata: true },
  },
});

export default defineConfig({
  test: {
    // Stopping four containers is slower than Vitest's 10s default, and a
    // teardown that times out leaves them running on the developer's machine.
    teardownTimeout: 120_000,
    projects: [
      {
        plugins: [swcPlugin],
        test: {
          name: 'unit',
          environment: 'node',
          include: ['test/**/*.test.ts'],
          exclude: ['test/integration/**'],
          // Loads .env.example into process.env, so the schema every deployable
          // validates against is checked against the file developers actually copy.
          setupFiles: ['./test/support/env.setup.ts'],
          // Nest apps bind an HTTP server per suite; running files in one process
          // keeps port and OTel-provider state from interleaving.
          pool: 'forks',
          /*
           * Vitest's defaults (5s per test, 10s per hook) are calibrated for
           * pure unit tests. This project is not only that: `include` covers
           * every file outside `test/integration/`, and several of them boot a
           * whole Nest application or construct the AWS, OpenSearch and
           * Cassandra clients — work that is legitimately seconds long and that
           * pays the module-graph evaluation for its file.
           *
           * The defaults were fine on an idle machine and produced **false
           * failures under load**: with the fork pool saturated, a 244ms test
           * (`env.test.ts`, the first in its file to build a Nest testing
           * module) and a 216ms one (`services.test.ts`, the first to construct
           * an OpenSearch client) both exceeded 5s, and a full boot exceeded the
           * 60s its own `beforeAll` asked for. CI runners have fewer cores than
           * a workstation and run the other workspace test tasks alongside, so
           * this is a gate that fails on the machine rather than on the code.
           *
           * These bounds exist to catch a **hang**, not to enforce a
           * performance budget — PDD §18 puts performance in the k6 suite. They
           * are the same shape as the integration project's below, and setting
           * them here is what let the two e2e files drop the three per-call
           * numbers they had each invented: a per-call timeout *overrides* this
           * one, including downward, so those were the binding constraint.
           */
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
      {
        plugins: [swcPlugin],
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.integration.test.ts'],
          globalSetup: ['./test/setup/global-setup.ts'],
          setupFiles: ['./test/setup/integration.setup.ts'],
          pool: 'forks',
          // One store, one truth: two files migrating the same database or
          // draining the same consumer group would race each other.
          fileParallelism: false,
          // Pulling and starting four images is minutes on a cold cache. Both
          // are larger than the unit project's for the obvious reason, and both
          // are here for the same one: a timeout catches a hang, and a hang in
          // a container start looks exactly like a slow image pull until it is
          // given long enough to prove otherwise.
          hookTimeout: 300_000,
          testTimeout: 60_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        // Composition roots and the pre-load telemetry bootstrap: exercised by
        // `pnpm --filter api dev` and the boot test, not unit-testable without
        // asserting on the framework itself. The three worker entrypoints are
        // one `await` at module scope each; what they call is
        // `worker-entrypoint.ts`, which is covered.
        'src/main.ts',
        'src/worker.ts',
        'src/notification.ts',
        'src/indexer.ts',
        'src/telemetry/otel.ts',
        // The two worker composition roots and their one-`await` entrypoints,
        // for the same reason as `main.ts`: what they wire up is covered, and
        // what they add is framework assembly.
        'src/notification-worker.module.ts',
        'src/api-worker.module.ts',
        'src/**/*.module.ts',
        // CLI entrypoints. Like `main.ts` they are a `await run(...)` at module
        // scope; their behaviour is `runDatabaseCli` plus the guard, both of
        // which are covered, and the wiring is proved by `pnpm db:migrate`
        // and the migration integration test.
        'src/infra/database/scripts/**',
        'src/infra/database/data-source.cli.ts',
        // `db:migrate:cql`, for the same reason: its body is a Cassandra client
        // and a loop, and the part with a decision in it —
        // `cql-migration-target.guard.ts` — is a module of its own and is
        // covered. The wiring is proved by running the command.
        'src/infra/cassandra/scripts/migrate-cql.ts',
        // Migrations are SQL. They are applied, asserted and reverted against a
        // real PostgreSQL in `test/integration/`, which is the only place the
        // statements mean anything; counting them here would measure whether a
        // file was imported, not whether the schema is right.
        'src/migrations/**',
        // Domain module folders are empty stubs until their own prompts.
        // `config` (P07, plus P13's RBAC engine and eligibility rules), `flags`
        // (P08), `notification` (P09), `identity` (P10–P13), `entitlement`
        // (P11's mode registry and P13's geo registry), `profile` (P11's Date
        // Mode slice) and `business` (P13's team surface) are implemented and
        // are measured; the rest are removed from this list by the prompt that
        // fills them.
        'src/modules/ads/**',
        'src/modules/ai/**',
        'src/modules/analytics/**',
        'src/modules/cms/**',
        'src/modules/commerce/**',
        'src/modules/content/**',
        'src/modules/costshare/**',
        'src/modules/dating/**',
        'src/modules/event/**',
        'src/modules/feed/**',
        'src/modules/game/**',
        'src/modules/geo/**',
        'src/modules/group/**',
        'src/modules/monetization/**',
        'src/modules/restaurant/**',
        'src/modules/rsvp/**',
        'src/modules/search/**',
        'src/modules/services/**',
        'src/modules/social/**',
        'src/modules/taxonomy/**',
        'src/modules/trust/**',
      ],
      // CLAUDE.md, Testing & quality gates: coverage floor 80% on apps/api.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
  },
});
