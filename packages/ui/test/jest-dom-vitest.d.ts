/**
 * The jest-dom matchers on *this* app's `vitest` (apps/web since TASK-069; this package since TASK-070).
 *
 * `@testing-library/jest-dom/vitest` augments `declare module 'vitest'` as
 * resolved from jest-dom's own directory. This package holds jsdom at 30.0.1
 * while the apps take 30.1.0, so pnpm installs two peer instances of vitest
 * 5.0.1 (jsdom is one of its peers) and links jest-dom to one of them; since the
 * TASK-070 lockfile resolution that is the apps' instance, and `tsc` here
 * reports every `toBeInTheDocument` as missing.
 *
 * Restating the augmentation resolves `'vitest'` from this package, the
 * instance its tests import. Remove it when the jsdom hold is lifted
 * (MEMORY: jsdom-ui-pin) and the two instances become one again.
 */

import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';

declare module 'vitest' {
  // oxlint-disable-next-line no-explicit-any -- the upstream declaration's own signature
  interface Assertion<T = any> extends TestingLibraryMatchers<any, T> {}
  // oxlint-disable-next-line no-explicit-any -- the upstream declaration's own signature
  interface AsymmetricMatchersContaining extends TestingLibraryMatchers<any, any> {}
}
