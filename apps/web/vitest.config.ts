/**
 * Two projects, because they test two different things in two environments.
 *
 * | Project | Environment | What it covers |
 * | --- | --- | --- |
 * | `unit` | jsdom | the pure logic and the React components |
 * | `bundle` | node | the **built** `.next/static` chunks |
 *
 * The split matters: `bundle` reads build output, so it cannot run on a clean
 * checkout and must not be part of `pnpm test`. It is P28's acceptance
 * criterion — "only `NEXT_PUBLIC_*` in client bundle (bundle grep test)" — and
 * runs as `pnpm test:bundle` after a build, and in CI after the build step.
 *
 * Putting it in the default `test` script instead would mean either a failing
 * suite on a fresh clone or a test that silently skips itself, and a skipped
 * acceptance criterion is not one.
 */

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // The same alias `tsconfig.json` declares. Vitest does not read
      // `paths`, so it has to be stated twice — and a test that failed to
      // resolve `@/…` would look like a missing module rather than a missing
      // alias.
      '@': resolve(import.meta.dirname, 'src'),
      // See `test/stubs/server-only.ts`: the real package throws on import
      // outside a React Server Component, which is what makes it useful in a
      // build and useless in a test runner.
      'server-only': resolve(import.meta.dirname, 'test/stubs/server-only.ts'),
    },
  },
  test: {
    projects: [
      {
        // No `plugins` or `resolve` here: since Vitest 5 an inline project
        // extends the config that declares it, so the React plugin and the `@`
        // alias above already apply. Repeating them applies them twice.
        test: {
          name: 'unit',
          environment: 'jsdom',
          globals: false,
          // TASK-165: JEIGER_CLOCK_SHIFT_DAYS / JEIGER_CLOCK_AT; nothing when unset.
          setupFiles: ['../../packages/config/testing/clock-shift.js', './test/setup.ts'],
          include: ['test/unit/**/*.test.ts', 'test/unit/**/*.test.tsx'],
        },
      },
      {
        test: {
          name: 'bundle',
          // Node, not jsdom: this project reads files off disk and never
          // renders anything.
          environment: 'node',
          globals: false,
          include: ['test/bundle/**/*.test.ts'],
        },
      },
    ],
  },
});
