/**
 * The jest-dom matchers on *this* app's `vitest` (`apps/web`'s TASK-069 fix, needed here since TASK-102a).
 *
 * `@testing-library/jest-dom/vitest` augments `declare module 'vitest'` as
 * resolved from jest-dom's own directory. Since P68 held `@jeiger/ui` at
 * jsdom 30.0.1 while this app took 30.1.0, pnpm installs two peer instances
 * of vitest 5.0.1 (jsdom is one of its peers) and links every importer's
 * jest-dom to the one built for `@jeiger/ui`. The augmentation then lands on
 * a module this app never imports, and `tsc` reports every `toBeInTheDocument`
 * as missing even though the runtime setup (`test/setup.ts`) registers them.
 *
 * Restating the augmentation here resolves `'vitest'` from this app, which is
 * the instance its tests import. Remove it when the jsdom hold on `@jeiger/ui`
 * is lifted (MEMORY: jsdom-ui-pin) and the two instances become one again.
 */

import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';

declare module 'vitest' {
  // oxlint-disable-next-line no-explicit-any -- the upstream declaration's own signature
  interface Assertion<T = any> extends TestingLibraryMatchers<any, T> {}
  // oxlint-disable-next-line no-explicit-any -- the upstream declaration's own signature
  interface AsymmetricMatchersContaining extends TestingLibraryMatchers<any, any> {}
}
