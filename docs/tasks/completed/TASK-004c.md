- [x] TASK-004c · 2026-09-06 · CLAUDE.md (Mobile, Dependencies, Absolute prohibitions) · PDD §2 Mobile client, §8.1, §8.3, §9.3 · Feature map §6, §11, §12, §13 · 48 files, listed below · `pnpm --filter @jeiger/ui-native lint|typecheck|test` green (233 tests, 7 suites, one per exported component); token-sync test passes; `check-tokens` finds no literal colour, size or AsyncStorage outside `theme.ts`; lint/typecheck/test/format green across all 12 workspace tasks

  **What was imported.** `docs/design/Jeiger.zip` → `react-native/` (27 files, all read): `theme.ts` ·
  `ThemeProvider.tsx` · `index.ts` · `README.md` · `ExampleApp.tsx` · `package.json` ·
  `core/{Icon,Wordmark,Button,IconButton,Badge,Tag,Avatar}.tsx` ·
  `forms/{Input,Select,Checkbox,Radio,Switch,Tabs}.tsx` · `overlay/{Sheet,Toast}.tsx` ·
  `commerce/{Card,ProductCard,MasonryFeed,CostShareTable}.tsx` ·
  `game/{CountdownRing,RpsHand}.tsx`. The zip is left in place as the provenance record.

  **The kit is a design-system port, not a shipped package**, and says so: _"No native tests were run
  here … Type-check with `tsc --noEmit` in your app."_ It would not have compiled here, it broke two
  CLAUDE.md rules, and its palette did not match the web. Every correction is listed in
  `packages/ui-native/DESIGN.md` §5; the load-bearing ones are below.

  **Tokens — derived, not transcribed**

  - **`packages/config/src/color.ts`** (new): OKLCH → sRGB with **CSS Color 4 §13.2 gamut mapping**.
    Naive clamping shifts hue and lightness on an out-of-gamut colour, which is most of the ember ramp.
  - **The expected values were measured from Chrome**, not from the implementation: each token was
    painted to a 1×1 sRGB `<canvas>` and the pixel read back, so `test/color.test.ts` is an
    independent check. My converter matched the browser on all 21 samples to within one unit.
  - **`packages/ui-native/src/theme.ts`** derives palette, semantic colours (both themes), the twelve
    type roles, spacing, radii, control heights and the masonry defaults from `jeigerTokens` — the same
    object the web preset is generated from. There is no second copy of a value in the package.
  - **`test/token-sync.test.ts`** asserts key-set equality and value equality against the web for every
    token, and fails on **any** difference not declared in `PLATFORM_OVERRIDES`.

  **`PLATFORM_OVERRIDES` — two, both forced by the platform**

  - `glass` alpha 0.62/0.72 → **0.82/0.86**. The web pairs the token with `backdrop-filter: blur(18px)`;
    React Native has no backdrop filter, so the web alpha leaves body text on raw content (WCAG 1.4.3).
  - `shadows` — a CSS `box-shadow` cannot be translated: the web ladder composes several shadows plus an
    inset edge light, and RN supports one shadow with no inset. Colours still come from tokens.

  **Contracts — `packages/contracts/src/event.ts` (new)**

  `EventState`, `CostShareScheme`, `CostShareRow`, `FeedProduct` and `ProductCardAction` were in
  `packages/ui`, a UI package, while PDD §8.1/§8.3 and feature map §6 define them and `apps/api` will
  validate them. Promoted with zod schemas and imported by both UI packages.

  - Event states now carry the **PDD §8.1 spelling**: `Draft` `Sent` `PartiallyAccepted` `Confirmed`
    `Cancelled` `Expired`. The web's lowercase `partial` is renamed accordingly.
  - `ProductCardAction` splits Create Event into `create-meetup-event` / `create-date-event` — the kit
    had one `"create_event"` plus an `extra` argument, which lets a caller handle "create" generically
    when the two take different forms and different entitlements.
  - `PRODUCT_CARD_ACTION_FEATURE_KEYS` maps the gated actions onto real `FeatureKey`s, so the _caller_
    has one place to look up which `can()` decision an action needs.

  **Package.** `packages/ui-native` — ESM, TS strict, 23 components across `core/ forms/ overlay/
commerce/ game/`, plus `theme.ts`, `ThemeProvider.tsx`, `lib/money.ts` and the story screen. Ships
  TypeScript source with no build step: the consuming Expo app's Metro pipeline compiles it, which is
  what lets a token change reach the app without one. Picked up by `pnpm-workspace.yaml`'s
  `packages/*` glob and by turbo's existing `lint`/`typecheck`/`test` tasks with no `turbo.json`
  change; CI itself is TASK-006 and will run the same root scripts.

  **Verification executed**

  - `pnpm --filter @jeiger/config test` → **59 passed (3 files)**: the converter matches Chrome on
    every sample, maps out-of-gamut colours by chroma reduction rather than clamping, converges on the
    gamut boundary, and keeps lightness monotonic. The preset drift guard still passes.
  - `pnpm --filter @jeiger/contracts test` → **80 passed (8 files)**, including that the old
    lowercase `partial` and the old `create_event` no longer parse.
  - `pnpm --filter @jeiger/ui-native test` → **233 passed (7 suites)**. Every exported component has a
    suite: render, accessible name and role, ≥44pt target where it is a control, and both
    `ThemeProvider` schemes. `StoryScreen` renders all six sections in both themes in CI.
  - `pnpm --filter @jeiger/ui-native lint` → oxlint clean, then `check-tokens: no literal colours,
sizes or storage outside src/theme.ts`. The guard was proved to fire by injecting a literal colour,
    a `fontSize: 11`, a `padding: 7` and an `AsyncStorage` import — it reported all four and exited 1.
  - `pnpm --filter @jeiger/ui test` → **80 passed**, still green after the contract rename.
  - Root: `pnpm lint` 10/10 tasks, 0 warnings 0 errors · `pnpm typecheck` 12/12 · `pnpm test` 12/12
    (config 59, contracts 80, api 85, ui 80, ui-native 233 = **537 tests**) · `pnpm format:check` clean.
  - `pnpm outdated -r` → nothing outdated. New dependencies pinned exact: `react-native` 0.87.1 ·
    `expo` 57.0.20 · `react-native-svg` 15.15.5 · `lucide-react-native` 1.41.0 · `expo-font` 57.0.3 ·
    `expo-linear-gradient` 57.0.1 · `@shopify/flash-list` 2.3.2 ·
    `@expo-google-fonts/{sora,manrope}` 0.4.2, `jetbrains-mono` 0.4.1 · dev: `jest` 30.5.1 ·
    `jest-expo` 57.0.5 · `@testing-library/react-native` 14.0.1 · `react-test-renderer` 19.2.8 ·
    `babel-preset-expo` 57.0.10 · `@react-native/assets-registry` 0.87.1.

  **API corrections to the imported kit** (it had never been type-checked)

  - **`lucide-react-native` exports no `icons` object.** v1.41.0's entry point exports named
    components, `createLucideIcon`, `useLucideContext` and the types — so the kit's
    `import { icons }` and `IconName = keyof typeof icons` were a compile error, and a ~1,600-member
    union besides. Replaced with a curated registry keyed by **the web's kebab names**, so both
    platforms name a glyph identically.
  - **FlashList v2 has no `MasonryFlashList` export** (that was v1); masonry is a prop on `FlashList`.
    Using it deleted the kit's hand-rolled shortest-column loop, whose `out[i].push(p)` was a type
    error under `noUncheckedIndexedAccess`.
  - `expo-linear-gradient` needs `colors` as a tuple of at least two, inline or `as const`.
  - `Product.id: string | number` narrowed to the contract's `string`; `ICON: Record<Hand, any>` typed.
  - **React Native Testing Library v14 made `render`, `unmount` and `fireEvent` asynchronous.** An
    un-awaited call does not throw — it returns a `Promise` whose queries are `undefined`, and the
    failure surfaces a line later as "getByTestId is not a function". Its auto-cleanup also does not
    await, which leaves an unmount in flight when the next test starts; `jest.config.cjs` disables it
    and `test/setup.ts` awaits `cleanup()`.

  **CLAUDE.md violations fixed**

  - **Float money.** `ProductCard` took `price?: number` in major units and formatted with
    `toLocaleString()`; `CostShareTable` computed `total * pct / 100` and printed `toFixed(2)`. Both now
    use integer minor units through `lib/money.ts` — `$48 + $24 = $72.00` splits 40/30/30 as
    `$28.80 / $21.60 / $21.60` with no cent lost.
  - **~40 hard-coded colours and sizes** (`'#FCFBF9'`, `'rgba(23,20,18,0.72)'`, `fontSize: 11`) meant
    the product card ignored the light theme entirely. All replaced by tokens, and
    `scripts/check-tokens.mjs` now fails the build on a new one.
  - **No `AsyncStorage`** anywhere, asserted by the guard and by a test on the built surface.

  **The kit's palette was wrong.** Its 25 hand-converted hex values are off by up to **48/255 per
  channel** against what the web paints — `ember-500` `#E7733A` vs `#FB6C2B`, `ember-600` `#C75A22` vs
  `#D84A00`, `amber-500` `#E8B23B` vs `#ECAA0B`, light `success` `#2E8A50` vs `#008B35`. Its type scale
  had drifted too: `hero` 48 against the web's 64, `h1` 32 against 36, `h2` 26 against 28. Deriving
  removes the class of error rather than correcting the instances.

  **Accessibility the port added** (the kit is a visual mock)

  - `Input` wires the label as the accessible name and the hint/error as the accessible hint; the kit
    rendered both as loose `Text`, so a reader announced an unlabelled field and never read the
    constraint.
  - `Sheet` exposes an `escape` accessibility action. The kit's only exit was a scrim **outside** the
    modal, which `accessibilityViewIsModal` makes unreachable — a screen-reader user was trapped.
  - `Toast` uses `accessibilityLiveRegion="polite"`; the kit used `role="alert"`, which interrupts the
    reader and does nothing at all on Android without a live region.
  - `Select` announces its current value and expanded state, and names its rows; the kit named none.
  - `Tag`'s remove control is a sibling, not a `Pressable` nested inside another one.
  - `Avatar` names itself; the kit put the label on the inner `Image`, so a photoless avatar had none.
  - `Radio`'s unselected well is transparent; the kit filled it, which on a light card reads as chosen.
  - `ProductCard` advertises its long-press reveal as an accessibility action — a gesture that is the
    only route to three controls is otherwise invisible.
  - `Button` computes its palette once per press state; the kit drew pressed background under
    unpressed text.
  - Every control meets the 44pt target through `hitSlop` where the visible size is smaller, asserted
    per component.

  **Smaller fixes.** `Toast`'s `useEffect` had an empty dependency array while closing over theme
  values. `CountdownRing` clamps `remaining` to `0…total`, survives `total: 0`, and renders its clock as
  one text node rather than three. Animated values use a lazy `useState` initializer rather than
  `useRef(new Animated.Value(…)).current`, which allocated on every render and read a ref during it.

  **Documented decisions**

  - `docs/adr/ADR-012-design-system.md` **amended**: one token source, two component packages that
    share tokens and contracts but never code; §4 supersedes the original "mobile takes the tokens and
    implements its own primitives", since the zip delivered the port. Records that the `--jeiger-*`
    Central Settings override layer has no runtime equivalent in RN.
  - `packages/ui-native/DESIGN.md` — the derivation, the full web→native mapping table (from the kit's
    README), `PLATFORM_OVERRIDES`, the component inventory, the feature-map surfaces, every correction,
    and the RNTL v14 notes.

  **Known and accepted**

  - **`StoryScreen` is a component, not Storybook.** `@storybook/react-native` needs a host app to
    render in — which does not exist until P34 — plus a Metro config and a generated story index, and
    it cannot run in CI without a simulator. A plain component renders on a device _and_ under RNTL, so
    all six sections are covered on every CI run. P34 mounts it at `app/(dev)/design-system.tsx`.
  - **`lib/money.ts` is duplicated from `packages/ui`**, deliberately: an eight-line pure module is not
    worth a fourth workspace package, and both packages assert the same behaviour.
  - `@shopify/flash-list` is stood in for by a plain view in `test/setup.ts`. The list's _layout_ is not
    what these tests assert — the cards it renders are — and its native recycler has no JS
    implementation under Jest.
  - `react-native-svg` does not forward `testID` to its host view and encodes a stroke as a packed
    integer, so the `Icon` and `CountdownRing` tests assert on the rendered tree rather than on a test
    id or a hex string.
  - **No CI workflow exists yet** — `.github/workflows` is TASK-006. The package is already in the
    `packages/*` workspace glob and in turbo's `lint`/`typecheck`/`test` pipelines, so the CI that lands
    there will run it through the same root scripts with no further change.
  - **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install`
    warns and succeeds. Nothing here depends on it.

  **Files (48)**

  - Created (39): `packages/config/src/color.ts`, `packages/config/test/color.test.ts`;
    `packages/contracts/src/event.ts`, `packages/contracts/test/event.test.ts`;
    `packages/ui-native/{package.json,tsconfig.json,jest.config.cjs,babel.config.cjs,DESIGN.md,README.md}`;
    `packages/ui-native/scripts/check-tokens.mjs`;
    `packages/ui-native/src/{theme.ts,ThemeProvider.tsx,index.ts}`;
    `packages/ui-native/src/lib/money.ts`;
    `packages/ui-native/src/core/{Icon,Wordmark,Button,IconButton,Badge,Tag,Avatar}.tsx`;
    `packages/ui-native/src/forms/{Input,Select,Checkbox,Radio,Switch,Tabs}.tsx`;
    `packages/ui-native/src/overlay/{Sheet,Toast}.tsx`;
    `packages/ui-native/src/commerce/{Card,ProductCard,MasonryFeed,CostShareTable}.tsx`;
    `packages/ui-native/src/game/{CountdownRing,RpsHand}.tsx`;
    `packages/ui-native/src/stories/{StoryScreen.tsx,fixtures.ts}`;
    `packages/ui-native/test/{setup.ts,helpers.tsx,token-sync.test.ts,core.test.tsx,forms.test.tsx,overlay.test.tsx,commerce.test.tsx,game.test.tsx,story-screen.test.tsx}`.
  - Modified (9): `packages/config/{src/index.ts,package.json}`; `packages/contracts/src/index.ts`;
    `packages/ui/{package.json,src/tokens.ts}` and
    `packages/ui/src/components/{badge,cost-share-table,event-card,invitation-outcome,product-card}.tsx`
    plus `src/stories/events.stories.tsx` and `test/__snapshots__/stories.test.tsx.snap`;
    `docs/adr/{ADR-012-design-system.md,README.md}`; `Pending_Tasks.md`; `Completed_Tasks.md`;
    `pnpm-lock.yaml`.
