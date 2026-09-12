/**
 * One project, jsdom.
 *
 * `apps/web` has a second `bundle` project that greps the built chunks for
 * anything but `NEXT_PUBLIC_*`; that was P28's acceptance criterion and it
 * covers the code all three apps share. This app adds no server-only value of
 * its own beyond what `webEnvSchema` already declares, so the check that
 * matters here is `test/unit/server-boundary.test.ts` — which walks the import
 * graph from every Client Component and fails the one that reaches a
 * `server-only` module, the class of mistake P32 spent an afternoon on.
 */

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // The same alias `tsconfig.json` declares. Vitest does not read `paths`,
      // so it has to be stated twice.
      '@': resolve(import.meta.dirname, 'src'),
      // The real package throws on import outside a React Server Component,
      // which is what makes it useful in a build and useless in a test runner.
      'server-only': resolve(import.meta.dirname, 'test/stubs/server-only.ts'),
    },
  },
  test: {
    name: 'unit',
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./test/setup.ts'],
    include: ['test/unit/**/*.test.ts', 'test/unit/**/*.test.tsx'],
  },
});
