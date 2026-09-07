/**
 * Babel is only here for Jest: `jest-expo` needs it to strip Flow types out of
 * the React Native source and to transform JSX. Nothing in this package is
 * bundled by Babel at build time — `packages/ui-native` ships TypeScript source
 * and the consuming Expo app's Metro pipeline compiles it.
 */
module.exports = { presets: [['babel-preset-expo', { jsxRuntime: 'automatic' }]] };
