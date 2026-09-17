/**
 * Vitest for `apps/game`, in two projects like `apps/api` (PDD §18).
 *
 * **unit** — pure modules and fakes; what `pnpm test` runs.
 *
 * **integration** — `test/integration/`: a real Colyseus server on a real
 * socket, SDK clients, and the in-process API from `test/support/fake-api.ts`.
 * It needs no Docker, but it binds ports and waits on state patches, so it is
 * kept out of the unit run and executed by `pnpm test:integration`.
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['test/**/*.test.ts'],
          exclude: ['test/integration/**'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.test.ts'],
          // One server, one port, one matchmaker: the files must not interleave.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
