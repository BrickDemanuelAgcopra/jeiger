/**
 * Vitest for `apps/api`.
 *
 * Vitest transforms TypeScript with esbuild, which implements
 * `experimentalDecorators` but *not* `emitDecoratorMetadata` — so under the
 * default pipeline every Nest provider would lose its `design:paramtypes` and
 * DI would fail with "Nest can't resolve dependencies". SWC implements both,
 * so it replaces esbuild for this workspace only. The production build still
 * goes through `tsc` (see package.json `build`).
 */

import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        target: 'es2023',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Loads .env.example into process.env, so the schema every deployable
    // validates against is checked against the file developers actually copy.
    setupFiles: ['./test/support/env.setup.ts'],
    // Nest apps bind an HTTP server per suite; running files in one process
    // keeps port and OTel-provider state from interleaving.
    pool: 'forks',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        // Composition roots and the pre-load telemetry bootstrap: exercised by
        // `pnpm --filter api dev` and the boot test, not unit-testable without
        // asserting on the framework itself.
        'src/main.ts',
        'src/telemetry/otel.ts',
        // Domain module folders are empty stubs until their own prompts.
        'src/modules/**',
      ],
      // CLAUDE.md, Testing & quality gates: coverage floor 80% on apps/api.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
    },
  },
});
