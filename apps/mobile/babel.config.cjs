/**
 * Babel, for Metro and for Jest.
 *
 * `babel-preset-expo` is the whole configuration: it carries the React Native
 * JSX transform, the Flow stripping that React Native's own source needs, and
 * `expo-router`'s route-manifest transform. Adding plugins here is almost
 * always the wrong answer — a transform Metro applies and `jest-expo` does not
 * is a test suite that passes against code the device cannot run.
 *
 * The one deliberate setting is the React Compiler, which CLAUDE.md turns on
 * for the web apps. It is left **off** here: `babel-preset-expo` gates it
 * behind a flag that is still experimental for React Native, and a memoisation
 * pass that misreads the masonry's recycled FlashList cells would show up as
 * stale cards rather than as an error. Recorded in PRD §12.
 */

module.exports = function babelConfig(api) {
  api.cache(true);
  return { presets: [['babel-preset-expo', { jsxRuntime: 'automatic' }]] };
};
