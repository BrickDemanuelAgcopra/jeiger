/**
 * Jest, via `jest-expo` — the same arrangement `packages/ui-native` uses.
 *
 * `jest-expo` supplies the React Native transform, the mocks for native modules
 * that have no JavaScript implementation, and the `react-native` preset paths.
 * Plain Jest fails on the first Flow-typed React Native import.
 *
 * **What these tests are, and are not.** They cover the logic the app is made
 * of: the API client's error mapping, the session's refresh-once rule, the deep
 * link resolver, the push registration, the form validators, the `can()`
 * gating. They do not drive a device — that is Detox, in `e2e/` — so a test
 * here can prove that a 401 triggers exactly one refresh, and cannot prove that
 * the login button is reachable with VoiceOver.
 *
 * `transformIgnorePatterns` has to name the workspace packages: they ship
 * TypeScript source, and several React Native dependencies ship untranspiled
 * ESM, so both have to go through Babel.
 */

/**
 * The packages that have to go through Babel.
 *
 * Workspace packages ship TypeScript source, and several React Native
 * dependencies ship untranspiled ESM, so neither can be handed to Jest as
 * CommonJS.
 *
 * ## pnpm's virtual store needs every scoped name spelled twice
 *
 * A dependency resolves to a real path inside `.pnpm`, where a scoped name is
 * encoded with a `+`:
 *
 * ```
 * node_modules/.pnpm/@shopify+flash-list@2.3.2_.../node_modules/@shopify/flash-list/dist/index.js
 * ```
 *
 * `transformIgnorePatterns` is an unanchored match, so the pattern gets a shot
 * at *both* `node_modules/` segments. At the second one the negative lookahead
 * sees `@shopify/flash-list` and correctly declines to ignore the file — but at
 * the first it sees `@shopify+flash-list`, which a pattern naming only the
 * slashed form does not recognise, so it matches and the file is left
 * untransformed. The failure is `Must use import to load ES Module`, pointing at
 * a file in `node_modules` that the config appears to have already allowed.
 *
 * So both spellings are generated from one list, rather than written out twice
 * and kept in step by hand.
 */
const TRANSPILED = [
  'react-native',
  '@react-native',
  'expo',
  '@expo',
  '@shopify/flash-list',
  'lucide-react-native',
  'react-native-svg',
  'react-native-safe-area-context',
  'react-native-screens',
  '@jeiger',
].flatMap((name) => (name.includes('/') ? [name, name.replace('/', '+')] : [name]));

module.exports = {
  preset: 'jest-expo',
  // Jest's 5 s default is a promise about an idle machine; under `pnpm test`
  // Turbo runs this beside the API's suites and a screen test that renders,
  // reads and re-renders took 6–9 s (P73). A hang still fails, at 20 s.
  testTimeout: 20_000,
  testEnvironment: 'node',
  // RNTL v14's auto-cleanup does not await the promise `cleanup()` returns,
  // which leaves an unmount in flight when the next test starts. Disabled here
  // and awaited in `test/setup.ts`, exactly as in `packages/ui-native`.
  setupFiles: [
    // TASK-165: JEIGER_CLOCK_SHIFT_DAYS / JEIGER_CLOCK_AT; nothing when unset.
    '<rootDir>/../../packages/config/testing/clock-shift.js',
    '@testing-library/react-native/dont-cleanup-after-each',
    // `src/lib/env.ts` reads `process.env` at module scope, so the values have
    // to exist before a test module is evaluated. See the file's own header.
    '<rootDir>/test/test-env.js',
  ],
  setupFilesAfterEnv: [
    // First, and for a reason the file explains at length: it resolves Expo's
    // lazy WinterCG globals while a `require` is still legal.
    '<rootDir>/test/materialise-expo-globals.js',
    '<rootDir>/test/setup.ts',
  ],
  testMatch: ['<rootDir>/test/**/*.test.ts', '<rootDir>/test/**/*.test.tsx'],
  // Metro resolves `@/*` from tsconfig's `paths` (Expo turns that on by
  // default); Jest does not read tsconfig at all, so the same alias has to be
  // declared again here. Two declarations of one mapping is unfortunate and
  // unavoidable — the alternative is relative imports five levels deep from
  // every route file.
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  transformIgnorePatterns: [`node_modules/(?!(?:\.pnpm/)?(?:jest-)?(?:${TRANSPILED.join('|')}))`],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', 'app/**/*.tsx'],
};
