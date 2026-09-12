/**
 * One project, jsdom.
 *
 * `apps/web` has a second `bundle` project that greps the built chunks for
 * anything but `NEXT_PUBLIC_*`; that was P28's acceptance criterion and it
 * covers the code both apps share. This app adds one server-only value of its
 * own — `ADMIN_IP_ALLOWLIST` — and `test/unit/env.test.ts` asserts it is read
 * only behind `import 'server-only'`, which is the check that actually matters
 * here: an allow-list of the operator's office ranges must not be published to
 * every visitor.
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
