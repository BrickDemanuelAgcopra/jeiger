/**
 * Materialise Expo's lazily-installed WinterCG globals before any test module
 * is evaluated.
 *
 * ## The failure this exists to prevent
 *
 * `expo/src/winter/runtime.native.ts` installs `URL`, `URLSearchParams`,
 * `structuredClone`, `fetch`, `__ExpoImportMetaRegistry` and the `TextDecoder`
 * family as **lazy** globals: a property whose getter `require()`s the
 * implementation on first access. That is right on a device — nothing pays for
 * a polyfill it never touches — and wrong under Jest, because `jest-runtime`
 * refuses a `require` that happens outside a test body:
 *
 * ```
 * ReferenceError: You are trying to `require` a file outside of the scope of
 * the test code.
 *   at TestState.throwIfBetweenTests
 *   at require (expo/src/winter/runtime.native.ts:52)
 *   at Proxy.get (expo/src/winter/installGlobal.ts:44)
 * ```
 *
 * The stack names nothing of ours, which is why this file is a file rather than
 * a comment: the next person to see that error will not otherwise find their
 * way here.
 *
 * Reading each one during `setupFilesAfterEnv` — inside Jest's own setup phase,
 * before the first test module loads — resolves the getter once and leaves a
 * plain value behind, so nothing later triggers a require.
 *
 * ## It is a workaround for a pre-existing, upstream breakage
 *
 * `expo@57.0.22` + `jest-expo@57.0.5` + `jest@30` fail this way with **no
 * project code at all**: an empty test against the bare `jest-expo` preset
 * reproduces it. `packages/ui-native`'s suite has been failing on it since the
 * SDK 57 pins landed (P04c), which is how it was found. So this is not a P34
 * decision about how to write tests; it is the two lines that let any Jest
 * suite in a React Native package run.
 *
 * `.js` rather than `.ts`: it has no types to declare and runs before anything
 * interesting in the transform chain.
 */

'use strict';

/**
 * Every global `expo/src/winter/runtime.native.ts` installs lazily.
 *
 * Listed rather than discovered, because discovering them would mean
 * enumerating `globalThis` — which reads every property and would trigger the
 * very requires this file exists to control the timing of.
 */
const LAZY_GLOBALS = [
  'TextDecoder',
  'TextDecoderStream',
  'TextEncoderStream',
  'URL',
  'URLSearchParams',
  'DOMException',
  'structuredClone',
  'fetch',
  '__ExpoImportMetaRegistry',
];

for (const name of LAZY_GLOBALS) {
  try {
    // The read is the point. Assigning the result back is deliberate too: it
    // replaces the getter with a value even on an Expo version where the
    // getter does not replace itself.
    const value = globalThis[name];
    if (value !== undefined) globalThis[name] = value;
  } catch {
    // A global this version of Expo does not install, or one whose descriptor
    // is not writable. Either is fine — the point is that nothing after this
    // file has to be the first reader.
  }
}
