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
          // `VITEST_SKIP_APP_BOOTS=1` leaves out the twelve `*.e2e.test.ts` files,
          // which boot the whole application against the stores `pnpm infra:up`
          // runs. CI's two store-less unit shards set it, and a third part runs
          // the twelve on the local stack (ci.yml, TASK-108f). It is an
          // environment variable because a CLI `--exclude` does not reach a
          // project's own list. Unset — every local run — nothing changes.
          exclude: [
            'test/integration/**',
            ...(process.env['VITEST_SKIP_APP_BOOTS'] === '1' ? ['test/**/*.e2e.test.ts'] : []),
          ],
          // Loads .env.example into process.env, so the schema every deployable
          // validates against is checked against the file developers actually copy.
          // TASK-165: JEIGER_CLOCK_SHIFT_DAYS / JEIGER_CLOCK_AT; nothing when unset.
          setupFiles: [
            '../../packages/config/testing/clock-shift.js',
            './test/support/env.setup.ts',
          ],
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
          // 300 s, the integration project's figure (TASK-108f). Under coverage
          // on a 2-4 vCPU hosted runner, the eleven files whose `beforeAll`
          // boots the whole application took over 120 s and failed there while
          // passing locally and in CI without coverage. Still a hang detector:
          // a boot that never finishes fails in five minutes rather than two.
          // `--hookTimeout` on the CLI does not override a project's own value,
          // which is why it is set here and not in ci.yml.
          hookTimeout: 300_000,
          /*
           * Run before the integration project, never beside it.
           *
           * P35 put both projects in one `vitest run --coverage`, so the
           * coverage floor measures the whole service. Without an order, Vitest
           * runs projects in parallel — and sixteen unit forks saturating the
           * machine while an integration test waits 30 s for an email through
           * Mailpit is a gate that fails on the hardware rather than on the
           * code. It did, once, on `notification-pipeline`.
           *
           * Unit first because it is the one that fails fast: a broken
           * assertion should not cost four containers and ten minutes first.
           */
          sequence: { groupOrder: 0 },
        },
      },
      {
        plugins: [swcPlugin],
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.integration.test.ts'],
          globalSetup: ['./test/setup/global-setup.ts'],
          setupFiles: [
            '../../packages/config/testing/clock-shift.js',
            './test/setup/integration.setup.ts',
          ],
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
          // After the unit project, alone on the machine. See its comment.
          sequence: { groupOrder: 1 },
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
        // `pnpm --filter api notify:probe`, the same category, added at P41a
        // after this list was written and missed then. It is a top-level
        // `await NestFactory.createApplicationContext(AppModule)` that sends a
        // REAL email and a REAL SMS through whichever providers the deployment
        // is configured with, then polls `notification_log`. Importing it in a
        // unit test boots the whole application and tries to send; there is no
        // decision in it that is not `NotificationsService.trigger`'s, and
        // that is covered. Its wiring is proved by running the command.
        'src/modules/notification/scripts/provider-probe.ts',
        // Migrations are SQL. They are applied, asserted and reverted against a
        // real PostgreSQL in `test/integration/`, which is the only place the
        // statements mean anything; counting them here would measure whether a
        // file was imported, not whether the schema is right.
        'src/migrations/**',
        /*
         * Module folders that are still **empty**, and only those.
         *
         * P35 found seven implemented modules on this list — `ai` (P27),
         * `analytics`, `commerce` (P26), `event` (P23's drafts), `feed` (P23),
         * `monetization` (P26) and `search` (P21) — twenty-one thousand lines
         * that the floor had stopped measuring because each prompt added its
         * module and left the exclusion behind. The gate was passing on a
         * shrinking fraction of the service, which is the one failure mode a
         * coverage floor must not have.
         *
         * So the rule is now mechanical rather than remembered, and
         * `test/coverage-exclusions.test.ts` enforces it: **a folder may be
         * excluded only while it contains no TypeScript at all.** The prompt
         * that fills one does not have to remember to edit this list — the
         * moment it writes a file, the test fails and says so.
         */
      ],
      // CLAUDE.md, Testing & quality gates: coverage floor 80% on apps/api.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
  },
});
