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

| Group    | Components                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core     | `Icon` `Wordmark` `Button` `IconButton` `Badge` `Tag` `Avatar`                                                                                                       |
| Forms    | `Input` `Select` `Checkbox` `Radio` `Switch` `Tabs`                                                                                                                  |
| Overlay  | `Sheet` `Toast`                                                                                                                                                      |
| Commerce | `Card` `ProductCard` `MasonryFeed` `CostShareTable`                                                                                                                  |
| Game     | `CountdownRing` `RpsHand` `MechGlyph` `ArenaFloor` `RpsHud` `RpsPickPanel` `RpsArena2D` `RpsChallengeCard` `RpsResultSheet` `RpsFallbackNotice` `RpsHistoryRow` — §7 |
| Theme    | `ThemeProvider` `useTheme` `useThemeScheme`                                                                                                                          |

### Feature-map surfaces

| Section                            | Components                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| **§6** Masonry home feed           | `MasonryFeed` `ProductCard` (Share · Visit Site · meatball → the actions sheet) `Tag` `Input` |
| **§12** Cost sharing & invitations | `CostShareTable` `Radio` `Sheet` `Badge state=`                                               |
| **§13** RPS                        | The whole `src/game/` folder — §7 maps every screen to the PDD §9.1 state machine             |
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

---

## 7. Rock-Paper-Scissors (P12b · TASK-012b)

Imported from `ui_kits/rps-mobile` in the Claude Design project, read together with `ui_kits/rps-flow`
(the same nine screens at desktop width) and `ui_kits/rps-game` (the corner-bracket HUD).
`packages/ui/src/game/` is the web half: same component names, same props. `RpsPickPanel` (P63) is the
controls on their own — the three tiles, Commit, Reveal and the emote row — so the 3D arena in
`apps/mobile` composes the same tree over its GL view that `RpsArena2D` draws over the floor, and
`rps.render_mode` changes what is drawn behind a pick, never how a pick is made.

### The rule the whole folder exists to keep

**It renders; it does not decide.** Every component takes an `RpsViewState` and emits only an
`RpsClientMessage`, both from `@jeiger/contracts`. Three consequences, each enforced by a test rather
than by review (`test/rps-purity.test.ts`, and the same file in `packages/ui`):

- **No networking.** A component that could open a socket would be a second client for the room, with
  its own idea of the state — and PDD §9.2 makes the room a view over Postgres and Redis precisely so
  there is only one.
- **No winner rule.** `RPS-6` makes picks server-authoritative with commit-reveal. A beats-table on
  the client is an answer that can disagree with the server's, and the disagreement decides who pays.
  The winning hand is _identified_ from `lastCycleResult.outcome`, never by comparing the two picks.
- **No timers.** `now` is a prop. A design-system component owning an interval would tick in a
  backgrounded app and in every unmounted test, and the deadline it counts to is `closesAt` — the
  server's, held in `rps_cycles` with a Redis TTL and enforced by a BullMQ job whether or not anyone
  is connected.

`rps.best_of`, `rps.cycle_minutes`, `rps.reminders` and `rps.outage_grace_minutes` all arrive as
props. Nothing here assumes best-of-three or a thirty-minute window; they are PDD §21 config rows.

### Screen → state machine

Nine screens in `RpsMobileApp.jsx`, mapped to PDD §9.1:

| Design screen                  | PDD §9.1 state | `phase`        | Component                                                |
| ------------------------------ | -------------- | -------------- | -------------------------------------------------------- |
| Play dashboard · challenge row | Created        | `challenge`    | `RpsChallengeCard`                                       |
| Waiting room                   | Created        | `waiting`      | `RpsArena2D` + `RpsHud`                                  |
| Cycle pick                     | InProgress     | `commit`       | `RpsArena2D` + `CountdownRing`                           |
| Tap-to-reveal                  | InProgress     | `reveal`       | `RpsArena2D`                                             |
| Round result                   | InProgress     | `cycle_result` | `RpsResultSheet`                                         |
| Forfeit · no pick              | InProgress     | `cycle_result` | `RpsResultSheet` (`forfeit`)                             |
| Forfeit · both no-pick         | InProgress     | `cycle_result` | `RpsResultSheet` (`double_no_pick`)                      |
| Match result                   | Finished       | `match_result` | `RpsResultSheet`                                         |
| Forfeit · outage grace         | Fallback       | `fallback`     | `RpsFallbackNotice`                                      |
| History & leaderboard          | —              | terminal       | `RpsHistoryRow` `RpsStatsGrid` `RpsLeaderboardRow` (P64) |
| Arena skins                    | —              | —              | `skins.arena` only; P102 owns the picker                 |

Three states the design covers without a screen of their own: the **best-of scoreboard** (the arena
header, in `RpsHud`), **opponent disconnected / reconnecting** (the player status line and the
connection badge), and **cancelled / expired** (the dashboard row's "64h left").

### Three states the design does not contain

Recorded as PRD §12 questions 27–29, answered with the PDD §21 default rather than invented:

1. **The terminal `FIFTY_FIFTY` fallback.** The mock draws the _grace period_ — "paused for 60
   minutes, resumes automatically" — and stops. PDD §9.2 says that after `rps.outage_grace_minutes`
   the cost share falls back to `FIFTY_FIFTY` so event confirmation never blocks. `RpsFallbackNotice`
   renders both, and **`closesAt` is what separates them**: a clock still running means "hold on", a
   null one means "it is settled, and not by the game". A separate boolean would be a second way to
   say the same thing, and the two could disagree.
2. **T-10 / T-1 countdown reminders.** `RpsGameApp.jsx` lists them as _outbound_ channels, not as an
   in-app state. `CountdownRing` already turns danger inside the last tenth of the window, and
   `RpsHud` renders whatever `rps.reminders` it is handed. The notification copy is P60's.
3. **Cancelled and expired.** `rps.double_no_pick` defaults to `replay` once and then `cancel`; the
   mock draws the replay and not the cancel, and nothing draws an unanswered challenge.
   `RpsFallbackNotice` covers both with the terminal copy pattern the "both no-pick" screen sets.

### Where the two platforms deliberately differ

| Piece          | Native                                              | Web                                                                         | Why                                                                                                |
| -------------- | --------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `ArenaFloor`   | perspective computed, drawn as SVG lines            | two repeating gradients under `perspective() rotateX()`, masked             | React Native has no background image, no repeating gradient and no mask                            |
| Pick tiles     | a `Pressable` per hand                              | `<input type="radio">` in a `<fieldset>`                                    | the browser then owns arrow-key roving focus and the "3 of 3" announcement; RN has no such control |
| Reduced motion | `useReducedMotion()` and a `reducedMotion` prop     | nothing — `prefers-reduced-motion` zeroes the duration tokens in the preset | RN has no media queries and no cascade                                                             |
| Result sheet   | `Sheet` (a `Modal`)                                 | Radix dialog, `side="bottom"`                                               | each platform's own focus and dismissal behaviour                                                  |
| `colors.rps.*` | `theme.colors.rpsRock` / `rpsPaper` / `rpsScissors` | `bg-rps-rock` / `text-rps-scissors`                                         | the camelCase rule §2 sets out; the same token either way                                          |

### Two shapes that are not obvious from the props

- **`RpsHud` is an overlay, not a header.** It is absolutely positioned over a transparent parent,
  paints no background, and sets `pointerEvents="box-none"` (`pointer-events-none` on the web). That
  is what lets P63 stack `<GLView/>` and then `<RpsHud/>` for `rps.render_mode = "3d"` and reuse the
  identical HUD above the React Three Fiber scene. Without it the HUD would swallow every tap on a 3D
  hand.
- **A commit is composed by the caller.** This package holds no crypto and never sees a nonce:
  `sha256(pick ‖ nonce)` needs the nonce to survive until the reveal, which means secure storage owned
  by the app, not a component that unmounts on navigation. `RpsMessageComposer` is the seam, and
  `useRpsSender` supplies the in-flight state the design draws ("Sealing…") plus the guard that makes a
  double-tap produce one commit rather than two nonces the server cannot both hold.

### Story chrome

`src/stories/RpsStoryScreen.tsx` renders every fixture, and `src/stories/IosFrame.tsx` is the device
frame from the design's `ios-frame.jsx`, cut down to what a native story needs. **Neither is exported
from the package barrel** — `test/rps-story-screen.test.tsx` asserts it. Shipping a fake iPhone inside
a React Native design system would invite somebody to render a real screen in one.
