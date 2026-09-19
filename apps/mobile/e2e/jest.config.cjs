/**
 * Jest, for Detox.
 *
 * A second Jest configuration rather than a project inside the first one,
 * because the two run *completely different* things and sharing a config makes
 * that invisible:
 *
 * - `jest.config.cjs` at the root runs in Node with `jest-expo`'s React Native
 *   transform. It renders components and calls functions.
 * - this one runs in Detox's own environment, which drives a **binary on a
 *   device**. There is no React, no `jest-expo`, and `render()` means nothing.
 *
 * A shared config would let a unit test import `detox` and pass locally, and a
 * Detox spec import `@testing-library/react-native` and hang.
 *
 * `maxWorkers: 1` because Detox drives one device per worker and the
 * configurations here name one AVD and one simulator. Raising it needs more
 * devices, not more threads.
 */

module.exports = {
  rootDir: '..',
  testMatch: ['<rootDir>/e2e/**/*.test.ts'],
  testTimeout: 180_000,
  maxWorkers: 1,
  globalSetup: 'detox/runners/jest/globalSetup',
  globalTeardown: 'detox/runners/jest/globalTeardown',
  testEnvironment: 'detox/runners/jest/testEnvironment',
  reporters: ['detox/runners/jest/reporter'],
  verbose: true,
  /*
   * The fixtures run in Node and read the real environment. Left to itself
   * `babel-preset-expo` rewrites `process.env.EXPO_PUBLIC_*` into an import of
   * `expo/virtual/env` (an ES module Jest cannot require) — right for the app
   * bundle, wrong for a spec. `preserveEnvVars` is the preset's own switch for
   * "leave env reads alone" (`getInlineEnvVarsEnabled`). Found by P73's first run.
   */
  transform: {
    '\\.[jt]sx?$': ['babel-jest', { caller: { name: 'detox-e2e', preserveEnvVars: true } }],
  },
};
