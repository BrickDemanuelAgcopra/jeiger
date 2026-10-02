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
 * The matchers on *this* app's `expect` — `apps/web`'s TASK-069 fix, the third
 * app to need it (TASK-102a's lockfile change; business took it at TASK-089).
 * `@testing-library/jest-dom/vitest` imports `vitest` from its own directory,
 * and with `@jeiger/ui` held at jsdom 30.0.1 pnpm builds several peer instances
 * of vitest; which one jest-dom links to moved with the lockfile, and a second
 * `expect` in this process broke `rejects.toThrow('…')` in the enterprise-ads
 * and organization action tests. `jest-dom-vitest.d.ts` restates the types.
 * Back to the one-line import when the hold is lifted.
 */
expect.extend(matchers);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
