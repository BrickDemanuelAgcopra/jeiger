/**
 * React Three Fiber's JSX elements, declared for **this** app's React types.
 *
 * R3F ships the same augmentation (`three-types.d.ts`: `declare module 'react'
 * { namespace JSX { interface IntrinsicElements extends ThreeElements } }`),
 * but a module augmentation applies to whichever `react` resolves from the
 * file that declares it. Under pnpm's isolated layout R3F lives in the root
 * store and resolves `@types/react` to the workspace root's copy — the web
 * apps' 19.3 — while this app compiles against its own 19.2 in
 * `apps/mobile/node_modules`. So `<mesh />` type-checked as an unknown element
 * here until the augmentation was restated from inside the app, where `react`
 * is the app's. Verified by probe at P63: the same lines in a scratch `.tsx`
 * made the errors disappear, while the same lines in a sibling `.d.ts` did
 * not — so this is a module the scene imports for its side effect, which TS
 * 7 honours, rather than an ambient declaration it did not.
 *
 * Nothing here changes runtime behaviour (the module body is empty); it is
 * the SDK-pin arrangement (`check-sdk-pins.mjs`) meeting a library that
 * assumes one React.
 */

import type { ThreeElements } from '@react-three/fiber';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements extends ThreeElements {}
  }
}

declare module 'react/jsx-runtime' {
  namespace JSX {
    interface IntrinsicElements extends ThreeElements {}
  }
}
