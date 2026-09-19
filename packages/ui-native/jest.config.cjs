/**
 * `jest-expo` supplies the React Native transform, the module mocks for native
 * modules that have no JS implementation, and the `react-native` preset paths.
 * Running plain `jest` here would fail on the first Flow-typed RN import.
 */
module.exports = {
  preset: 'jest-expo',
  // Jest's 5 s default assumes an idle machine; under `pnpm test` Turbo runs
  // this beside the API's suites and single renders took over 5 s (P73). A
  // hang still fails, at 20 s. The same bound as `apps/mobile`.
  testTimeout: 20_000,
  testEnvironment: 'node',
  // RNTL's own auto-cleanup does not await the promise `cleanup()` returns in
  // v14, which leaves an unmount in flight when the next test starts. Turning
  // it off here (this sets RNTL_SKIP_AUTO_CLEANUP before the library loads)
  // and awaiting it in `test/setup.ts` is what keeps React's act scopes sane.
  setupFiles: ['@testing-library/react-native/dont-cleanup-after-each'],
  setupFilesAfterEnv: [
    // First: it resolves Expo's lazy WinterCG globals while a `require` is
    // still legal. Without it every suite here fails to run at all — see the
    // file's own header.
    '<rootDir>/test/materialise-expo-globals.js',
    '<rootDir>/test/setup.ts',
  ],
  testMatch: ['<rootDir>/test/**/*.test.ts', '<rootDir>/test/**/*.test.tsx'],
  // The workspace packages ship TypeScript source, and several RN dependencies
  // ship untranspiled ESM, so both have to go through the transform.
  transformIgnorePatterns: [
    'node_modules/(?!(?:.pnpm/)?(?:jest-)?(?:react-native|@react-native|expo|@expo|@shopify/flash-list|lucide-react-native|react-native-svg|@jeiger))',
  ],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/index.ts'],
};
