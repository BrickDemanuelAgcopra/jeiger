# JEIGER design system — React Native

`packages/ui-native` is the native half of the design system `packages/ui` renders on the web. Both
derive every value from one token source and type their domain shapes against one contract, so a
colour, a size or an event state means the same thing on either platform
([ADR-012](../../docs/adr/ADR-012-design-system.md)).

Imported by **P04c · TASK-004c** from `docs/design/Jeiger.zip`, with the corrections in §5.

```bash
pnpm --filter @jeiger/ui-native typecheck   # tsc --noEmit
pnpm --filter @jeiger/ui-native lint        # oxlint + scripts/check-tokens.mjs
pnpm --filter @jeiger/ui-native test        # Jest + React Native Testing Library
```

---

## 1. Where a value lives

**`packages/config/src/tailwind-preset.ts`** — the same file the web Tailwind preset is generated
from. `src/theme.ts` computes the native theme from it at module load; there is no second copy of a
value anywhere in this package.

`test/token-sync.test.ts` asserts that: it fails if a value is typed in by hand, and it fails on **any**
difference between web and native that is not declared in `PLATFORM_OVERRIDES`.

### The three translations

The web consumes tokens as CSS. React Native cannot — a style takes a number or an sRGB string, with
no `oklch()`, no `rem`, no `var()`, no `box-shadow`. So `theme.ts` does exactly three things:

|              | From                 | To                                  | How                                    |
| ------------ | -------------------- | ----------------------------------- | -------------------------------------- |
| Colour space | `oklch(0.7 0.19 42)` | `#FB6C2B`                           | `oklchToHex` in `@jeiger/config/color` |
| Units        | `1rem`, `0.25rem`    | `16`, `4`                           | ×16 at the documented root size        |
| Depth        | `box-shadow` string  | iOS `shadow*` + Android `elevation` | declared, not derived — see below      |

### The colour conversion is gamut-mapped, and that matters

OKLCH describes colours sRGB cannot show. Converting one naively pushes a channel outside 0…1, and
clamping it shifts hue and lightness. `@jeiger/config/src/color.ts` implements CSS Color 4 §13.2 —
reduce chroma, keep lightness and hue, stop when the residual clip is below one JND — which is what a
browser does. Its expected values in `packages/config/test/color.test.ts` were **measured from
Chrome's canvas rasteriser**, not produced by the implementation, so the test is an independent check.

That measurement is also how the imported kit's palette was found to be wrong: see §5.

---

## 2. Web → native mapping

The imported kit renamed every semantic token (`--bg-2` → `bg2`). This package uses the **web's names,
camelCased**, so there is one vocabulary rather than two. The table is the migration path for anyone
arriving from the kit.

| CSS custom property          | Kit's name             | Native                                                                     |
| ---------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| `--color-canvas`             | `bg0`                  | `colors.canvas`                                                            |
| `--color-chrome`             | `bg1`                  | `colors.chrome`                                                            |
| `--color-surface`            | `bg2`, `surfaceCard`   | `colors.surface`                                                           |
| `--color-surface-muted`      | `bg3`, `surfaceRaised` | `colors.surfaceMuted`                                                      |
| `--color-surface-sunken`     | `bg4`                  | `colors.surfaceSunken`                                                     |
| `--color-overlay`            | `surfaceOverlay`       | `colors.overlay`                                                           |
| `--color-glass`              | `surfaceGlass`         | `colors.glass`                                                             |
| `--color-foreground`         | `text1`                | `colors.foreground`                                                        |
| `--color-foreground-muted`   | `text2`                | `colors.foregroundMuted`                                                   |
| `--color-foreground-subtle`  | `text3`                | `colors.foregroundSubtle`                                                  |
| `--color-foreground-inverse` | `textInverse`          | `colors.foregroundInverse`                                                 |
| `--color-border`             | `border1`              | `colors.border`                                                            |
| `--color-border-strong`      | `border2`              | `colors.borderStrong`                                                      |
| `--color-ring`               | `borderFocus`          | `colors.ring`                                                              |
| `--color-brand`*             | `accent`               | `colors.brand`, `brandHover`, `brandPress`, `brandSoft`, `brandForeground` |
| `--color-uv`*                | `accent2`              | `colors.uv`, `uvHover`, `uvSoft`, `uvForeground`                           |
| `--color-state-*`            | `state.*`              | `colors.stateDraft` … `colors.stateExpired`                                |
| `--color-rps-*`              | `rps.*`                | `colors.rpsRock`, `rpsPaper`, `rpsScissors`                                |
| `font: var(--type-h3)`       | `{...t.type.h3}`       | `{...theme.type.h3}` — family, size, leading, tracking                     |
| `--space-4`                  | `space[4]`             | `theme.space[4]`                                                           |
| `--radius-card`              | `radius.card`          | `theme.radius.card`                                                        |

And the structural mappings, which are unchanged from the kit's own README:

| Web                                   | Native                                  | Note                                            |
| ------------------------------------- | --------------------------------------- | ----------------------------------------------- |
| `Dialog` / `Dialog placement="sheet"` | `Sheet centered` / `Sheet`              | body scrolls, header and footer pinned          |
| hover reveal on a product card        | long-press, or `revealed`               | touch has no hover                              |
| `MasonryGrid` (CSS columns)           | `MasonryFeed`                           | FlashList `masonry` + `optimizeItemArrangement` |
| meatball dropdown                     | `onMore` → open a `Sheet`               | see `StoryScreen`                               |
| `backdrop-filter` glass               | `colors.glass` (or wrap in `expo-blur`) | see `PLATFORM_OVERRIDES`                        |
| 3D tilt on hover                      | press scale + shadow                    | no pointer to track                             |
| focus ring                            | UV border on focus, `selectionColor` UV |                                                 |

---

## 3. `PLATFORM_OVERRIDES` — the only declared differences

Two, both forced by the platform. Anything else that differs is a bug, and the sync test says so.

**`glass` opacity** — 0.62/0.72 on the web, **0.82/0.86** here. The web pairs the token with
`backdrop-filter: blur(18px)`, which is most of what makes a 0.62-alpha panel readable. React Native
has no backdrop filter, so the same alpha leaves body text on raw content (WCAG 1.4.3). An app that
wraps these surfaces in `expo-blur` can pass the web alpha back in.

**Shadows** — a CSS `box-shadow` string cannot be translated: the web ladder composes several shadows
per step plus an inset edge light, and React Native supports one shadow with no inset. The ladder here
is a platform expression of the same intent; its _colours_ still come from tokens.

---

## 4. Component inventory

Every component is presentation and accessibility only. **None decides whether the user may do
something** — that is the `can()` Decision from `@jeiger/contracts`, resolved by the caller.

| Group    | Components                                                                 |
| -------- | -------------------------------------------------------------------------- |
| Core     | `Icon` `Wordmark` `Button` `IconButton` `Badge` `Tag` `Avatar`             |
| Forms    | `Input` `Select` `Checkbox` `Radio` `Switch` `Tabs`                        |
| Overlay  | `Sheet` `Toast`                                                            |
| Commerce | `Card` `ProductCard` `MasonryFeed` `CostShareTable`                        |
| Game     | `CountdownRing` `RpsHand` — the `rps.render_mode="2d"` fallback (PDD §9.3) |
| Theme    | `ThemeProvider` `useTheme` `useThemeScheme`                                |

### Feature-map surfaces

| Section                            | Components                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| **§6** Masonry home feed           | `MasonryFeed` `ProductCard` (Share · Visit Site · meatball → the actions sheet) `Tag` `Input` |
| **§12** Cost sharing & invitations | `CostShareTable` `Radio` `Sheet` `Badge state=`                                               |
| **§13** RPS                        | `CountdownRing` `RpsHand` `Toast tone="uv"`                                                   |
| **§11** Event engine               | `Badge state=` — the six-state machine from PDD §8.1                                          |

### Contract alignment

`ProductCard` takes `FeedProduct` and emits `ProductCardAction`; `CostShareTable` takes `CostShareRow`
and `CostShareScheme`; `Badge` takes `EventState` — all from `@jeiger/contracts`, all shared with the
web. `ProductCardAction` covers Share, Visit Site, Like, Wishlist, Rate, Gift this and **two** Create
Event members (`create-meetup-event`, `create-date-event`), because the two take different forms and
different entitlements.

`MasonryFeed`'s `columns` is a **prop defaulting to the shared masonry token**, not a constant:
feature map §6 puts column configuration under Super Admin (P23 `/admin/feed/rules`), recorded as
PRD §12 question 9.

---

## 5. Corrections made to the imported kit

The kit says of itself: _"No native tests were run here — this is a design-system port, not a shipped
package."_ These are what that turned out to mean.

### It would not have compiled

|                                               |                                                                                                                                                                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `import { icons } from 'lucide-react-native'` | **There is no `icons` export.** v1.41.0's entry point exports named components, `createLucideIcon`, `useLucideContext` and the types. `IconName = keyof typeof icons` was a type error, and a ~1,600-member union besides. Replaced with a curated registry keyed by the web's kebab names. |
| `MasonryFeed`'s column dealing                | `out[i].push(p)` on a possibly-undefined element — a type error under `noUncheckedIndexedAccess`. Replaced wholesale by FlashList's own `masonry` + `optimizeItemArrangement`. (Note: **v2 has no `MasonryFlashList` export**; that was v1.)                                                |
| `Product.id: string \| number`                | Narrowed to the contract's `string`.                                                                                                                                                                                                                                                        |
| `ICON: Record<Hand, any>`                     | Typed as `IconName`.                                                                                                                                                                                                                                                                        |

### It broke CLAUDE.md rules

|                   |                                                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Float money       | `ProductCard` took `price?: number` in major units and formatted with `toLocaleString()`; `CostShareTable` computed `total * pct / 100` and printed `toFixed(2)`. Both now use integer minor units through `lib/money.ts`.         |
| Hard-coded values | ~40 literal colours and sizes (`'#FCFBF9'`, `'rgba(23,20,18,0.72)'`, `fontSize: 11`) meant the product card ignored the light theme entirely. All replaced by tokens; `scripts/check-tokens.mjs` now fails the build on a new one. |

### Its palette did not match the web

The kit carried 25 hand-converted hex values. Measured against Chrome, they are off by up to **48/255
per channel**:

| Token           | Kit       | What the web paints |
| --------------- | --------- | ------------------- |
| `ember-500`     | `#E7733A` | `#FB6C2B`           |
| `ember-600`     | `#C75A22` | `#D84A00`           |
| `amber-500`     | `#E8B23B` | `#ECAA0B`           |
| light `success` | `#2E8A50` | `#008B35`           |

Its type scale had drifted too — `hero` 48 against the web's 64, `h1` 32 against 36, `h2` 26 against 28. Both are now derived, so the class of error is gone rather than corrected.

### Accessibility the port added

- **`Input`** wires the label as the accessible name and the hint/error as the accessible hint. The kit
  rendered both as loose `Text`, so a screen reader announced an unlabelled field and never read the
  constraint.
- **`Select`** announces its current value (`"Timezone: Europe/Berlin"`) and whether the sheet is
  expanded; its rows are named. The kit named none of them.
- **`Sheet`** exposes an `escape` accessibility action. The kit's only exit was a scrim outside the
  modal — which `accessibilityViewIsModal` makes unreachable, so a screen-reader user was trapped.
- **`Toast`** uses `accessibilityLiveRegion="polite"`. The kit used `role="alert"`, which interrupts
  the reader and does nothing at all on Android without a live region.
- **`Tag`**'s remove control is a sibling, not a `Pressable` nested inside another one.
- **`Avatar`** names itself; the kit put the label on the inner `Image`, so a photoless avatar had none.
- **`Wordmark`** announces "JEIGER" once instead of "J, JEIGER".
- **`Radio`**'s unselected well is transparent; the kit filled it, which on a light card reads as
  selected.
- **`ProductCard`** advertises its long-press reveal as an accessibility action, because a gesture that
  is the only route to three controls is otherwise invisible.
- **`Button`** computes its palette once per press state; the kit drew pressed background under
  unpressed text.
- **Every control meets the 44pt target** through `hitSlop` where the visible size is smaller, asserted
  per component.

### Smaller fixes

- `Toast`'s `useEffect` had an empty dependency array while closing over theme values.
- `CountdownRing` clamps `remaining` to `0…total` and survives `total: 0`; it renders its clock as one
  text node rather than three.
- Animated values are created with a lazy `useState` initializer rather than
  `useRef(new Animated.Value(…)).current`, which allocated on every render and read a ref during it.

---

## 6. Testing

Jest + `jest-expo` + React Native Testing Library. Every exported component has a suite covering:
render, accessible name and role, ≥44pt targets on controls, and both `ThemeProvider` schemes.

Three things about RNTL v14 that cost time and are worth knowing:

- **`render`, `unmount` and `fireEvent` all return promises.** Forgetting an `await` does not throw —
  it hands back a `Promise` whose queries are `undefined`, and the failure surfaces a line later as
  "getByTestId is not a function".
- **One render per test.** A second render, or an un-awaited `unmount()`, opens an `act` scope before
  the previous one settles, and queries then resolve against a half-built tree.
- **Its auto-cleanup does not await.** `jest.config.cjs` disables it and `test/setup.ts` awaits
  `cleanup()` instead.

`scripts/check-tokens.mjs` is the design-system lint rule oxlint cannot express: no literal colour, no
literal font property, no magic spacing outside `src/theme.ts`, and no `AsyncStorage` anywhere.

`@shopify/flash-list` is stood in for by a plain view in `test/setup.ts` — the list's _layout_ is not
what these tests assert, the cards it renders are.
