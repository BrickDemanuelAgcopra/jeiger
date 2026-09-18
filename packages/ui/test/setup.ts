import * as jestDom from '@testing-library/jest-dom/matchers';
import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';

/*
 * The matchers on *this* package's `expect` (TASK-070), the form jest-dom's
 * README gives for "another Jest-compatible `expect`" — the fix TASK-069 made
 * in `apps/web`, now needed here. This package holds jsdom at 30.0.1 while the
 * apps take 30.1.0, so pnpm installs two peer instances of vitest 5.0.1 and
 * links jest-dom to *one* of them; which one moved when the lighthouse upgrade
 * re-resolved the lockfile, and `@testing-library/jest-dom/vitest` then
 * registered its matchers on the other package's `expect`.
 * `jest-dom-vitest.d.ts` restates the types. Back to the one-line import when
 * the jsdom hold is lifted (the two instances become one again).
 */
// The module is `export =`, so the namespace carries a synthetic `default`
// beside the matchers; it is not a matcher and `expect.extend` refuses its type.
const { default: _default, ...matchers } = jestDom as typeof jestDom & { default?: unknown };
expect.extend(matchers);

// Radix portals render outside the container React Testing Library creates, so
// an uncleaned test leaks a dialog into the next one's queries.
afterEach(() => {
  cleanup();
});
