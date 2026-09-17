/**
 * Metro turns a `require('…/x.wav')` into an asset id (a number) that
 * `expo-audio` accepts as a source. Nothing in the SDK's own declarations
 * covers `.wav`, so the module shape is declared here, next to its one
 * consumer (`feedback.ts`).
 */
declare module '*.wav' {
  const assetId: number;
  export default assetId;
}
