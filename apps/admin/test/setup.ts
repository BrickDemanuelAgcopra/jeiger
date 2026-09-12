/**
 * The unit project's setup.
 *
 * Mirrors `packages/ui/test/setup.ts` — the same matchers and the same cleanup,
 * because a leaked Radix portal breaks the *next* test's queries rather than
 * the one that caused it.
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
