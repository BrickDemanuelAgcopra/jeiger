/**
 * The unit project's setup.
 *
 * Mirrors `packages/ui/test/setup.ts` — the same matchers and the same cleanup,
 * because a leaked Radix portal breaks the *next* test's queries rather than
 * the one that caused it.
 */

import * as matchers from '@testing-library/jest-dom/matchers';
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';

/*
 * The matchers on *this* app's `expect` (TASK-069), the form jest-dom's README
 * gives for "another Jest-compatible `expect`". `@testing-library/jest-dom/vitest`
 * imports `vitest` from its own directory, and since P68 held `@jeiger/ui` at
 * jsdom 30.0.1 pnpm links every importer's jest-dom to the vitest instance built
 * for `@jeiger/ui` — a second `expect` in this process, which broke
 * `rejects.toThrow` in six action tests and hid the matchers from `tsc`
 * (`jest-dom-vitest.d.ts` restates the types). Back to the one-line import when
 * the hold is lifted.
 */
expect.extend(matchers);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
