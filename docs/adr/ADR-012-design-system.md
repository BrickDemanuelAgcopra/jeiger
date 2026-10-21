# ADR-012 — one token source for web and native

- **Status:** Accepted
- **Date:** 2026-09-06
- **Task:** P04b · TASK-004b; amended by P04c · TASK-004c and by TASK-117t (2026-10-21)
- **Refs:** CLAUDE.md (Frontend, Mobile) · PDD §2 Web client, §2 Mobile client, §8.1, §8.3, §9.3 ·
  Feature map §0, §5, §6, §9, §11, §12, §13, §38 · `packages/ui/DESIGN.md` ·
  `packages/ui-native/DESIGN.md` · Claude Design project `411fa410-99a3-4930-866b-3f80064b90e5` ·
  `docs/design/Jeiger.zip`

## Context

TASK-002 and TASK-003 shipped a **placeholder** design layer so P03's shadcn primitives had something to
compile against: a light-default indigo palette, one radius, four state colours. No brand existed.

One now does. The Claude Design project holds the finished JEIGER system — dark-first, warm-neutral
("regolith"), two hue-paired accents (Ember 42 = action, UV 290 = AI, Date Mode, system signal), a
Sora/Manrope/JetBrains-Mono stack, a 4px grid, pill buttons and layered depth — plus six UI kits, of
which `ui_kits/consumer-web/index.html` is the reference rendering of feature map §6.

Four surfaces will consume it: `apps/web` (P28), `apps/business` (P29), `apps/admin` (P30) and
`apps/mobile` (P34). Without a decision about where the design lives, each would re-derive it, and the
three web surfaces would drift apart within a quarter — the failure this ADR exists to prevent.

Three things about the imported source shaped the decision:

- It is **React with inline `style={{}}` objects** reading CSS custom properties. CLAUDE.md forbids
  inline styles that bypass tokens.
- It is a **visual mock**: hover-only affordances, `role` attributes on `<span>`s, `href="#"` navigation,
  a "menu" that is a positioned `div`. None of it is keyboard-reachable.
- Its **values are CSS**, but `apps/mobile` has no Tailwind theme to compile against and needs the same
  numbers as data.

## Decision

**One token source; two component packages that never disagree.**
`packages/config/src/tailwind-preset.ts` holds every design value. `packages/ui` compiles it to CSS for
web, business and admin; `packages/ui-native` derives it to a typed theme for iOS and Android. No app
defines a colour, a size, a radius, a shadow or a motion value of its own.

Four consequences follow, each deliberate:

### 1. Tokens are TypeScript; the stylesheet is generated

`packages/config/src/tailwind-preset.ts` holds every value. `tailwind/preset.css` is generated from it by
`scripts/emit-preset-css.mjs` during `build` and committed, because Tailwind v4 resolves `@import` before
any JavaScript runs. A test compares the committed CSS against `buildPresetCss()`, so hand-editing the
generated file fails CI rather than quietly creating a second source of truth.

The alternative — hand-authoring the CSS and hand-maintaining a TypeScript mirror for mobile — puts the
same number in two files with nothing but review to keep them equal.

### 2. Three layers of custom property, so Central Settings survives a theme flip

```
--color-surface: var(--jeiger-surface, var(--jg-surface));
```

`--jg-*` is the design system's theme value, reassigned by the light-theme blocks. `--jeiger-*` is the
Super Admin override (feature map §38: "brand colors, … default radius"), and it sits **outside** those
blocks, so an override written once holds in both themes. TASK-002's single-level indirection reassigned
the same property the CMS writes, so a brand override was clobbered by a theme change; this supersedes
that mechanism.

Indirection is applied at the **ramp** level rather than to all ~60 semantics: overriding
`--jeiger-ember-500` restyles everything derived from it, with no rebuild and no per-token CMS form.

### 3. The port fixes the mock's accessibility rather than reproducing it

Radix supplies the menu, switch, checkbox, radio group and avatar behaviour the mock hand-rolled;
hover-only reveals also respond to `focus-within`; each card exposes exactly one stretched control;
heading level is a prop because a card cannot know its own depth. `packages/ui/DESIGN.md` §5 lists every
change and its reason.

This is the point of centralising: these fixes are made once, and every surface built on the package
inherits them. Had each app ported the kit itself, each would have re-imported the same defects.

### 4. Mobile gets its own components, from the same tokens

**Amended by TASK-004c.** ADR-012 originally said mobile would take the tokens and implement its own
primitives. `docs/design/Jeiger.zip` then delivered the system already ported to React Native, so
`packages/ui-native` exists as a sibling to `packages/ui` rather than as something `apps/mobile`
builds for itself.

The two packages share **tokens and contracts, never code**. React Native has no DOM, no Tailwind and
no shadcn; an abstraction over both renderers would be a larger commitment than JEIGER has a reason
for. What they do share:

- **Values.** `packages/ui-native/src/theme.ts` derives its palette, type scale, spacing, radii and
  masonry defaults from `jeigerTokens`. `test/token-sync.test.ts` fails on any difference not declared
  in `PLATFORM_OVERRIDES` — currently two, both forced by the platform (see
  `packages/ui-native/DESIGN.md` §3).
- **Names and props.** `Button`, `Badge`, `Tag`, `Sheet`, `ProductCard`, `CostShareTable` and the rest
  carry the same names and the same prop vocabulary on both sides, including the semantic colour names
  (`surface`, `foregroundMuted`, `brand`), so a design mocked in the web kit ships in RN without
  translation.
- **Domain shapes.** `EventState`, `CostShareScheme`, `CostShareRow`, `FeedProduct` and
  `ProductCardAction` moved into `@jeiger/contracts` and are imported by both — an event badge means
  the same thing on a phone, in the dashboard and at the API.

Two things RN needs that CSS does not, and that therefore live in `packages/config`:

- **`src/color.ts`**, an OKLCH → sRGB conversion with CSS Color 4 §13.2 gamut mapping. Naive clamping
  shifts hue and lightness on out-of-gamut colours, which is most of the ember ramp. Its expected
  values are measured from Chrome, so the test is an independent check rather than a restatement.
- The **`--jeiger-*` override layer does not reach native.** Central Settings restyles the web by
  writing custom properties into a `:root` block; there is no equivalent at runtime in RN. A configured
  brand reaches the app through the token source at build time until a mobile mechanism exists.

### 5. The game layer is presentational only, over a server-authoritative view-state

**Added by TASK-012b.** The Rock-Paper-Scissors design lives in `packages/ui/src/game/` and
`packages/ui-native/src/game/`, and it is the first part of the design system where getting the
boundary wrong costs money rather than pixels: `RPS-5` binds the match result to the cost share, so a
component that formed its own opinion about a result would be a component that could charge the wrong
person.

So the game layer is defined by a contract rather than by convention.
`packages/contracts/src/rps-view-state.ts` declares `RpsViewState` — everything a surface renders —
and `RpsClientMessage` — the three things a surface may emit (`commit`, `reveal`, `emote`). Every
component in both folders takes the first and emits only the second. P58's DTOs and P59's Colyseus
room schema exist to satisfy it.

Four rules follow, and each is enforced by something other than review:

- **No component computes an outcome.** `lastCycleResult` and `finalResult` arrive decided, and the
  winning hand is _identified_ from `outcome`, never by comparing the two picks. `RPS-6` makes picks
  server-authoritative with commit-reveal precisely so there is one answer; a beats-table on the
  client is a second one. `test/rps-purity.test.ts` in both packages reads the source and fails on a
  hand-to-hand map, on a pick comparison, and on any networking import — a rule no type can express.
- **`RPS-5`'s 0 % / 100 % is data, not arithmetic.** The percentages come from `finalResult`, because
  PDD §8.3 apportionment is what charges a card and a screen must not show a figure the ledger might
  not agree with. The sheet renders them with the same `shareOf` the apportionment table uses, so the
  two cannot round differently.
- **The clock is the server's, and the package starts none of its own.** `closesAt` is an absolute
  instant; `now` is a prop. The deadline lives in Postgres `rps_cycles` with a Redis TTL and a BullMQ
  delayed job resolves the forfeit whether or not any client is connected (PDD §9.2) — the room is a
  view, not the truth. A component that owned an interval would also keep ticking in a background tab
  and in every unmounted test, and a fixture whose deadline moved with the wall clock would give a
  different snapshot on every CI run.
- **No crypto crosses the boundary.** A commit is `sha256(pick ‖ nonce)`, and the nonce has to survive
  until the reveal — which means the app's secure storage (`expo-secure-store` on mobile), not a
  component that unmounts on navigation. `RpsMessageComposer` is the seam: the component decides
  _when_ to ask for a message, the app decides what it contains.

Product rules stay props for the same reason they stay config rows everywhere else: `rps.best_of`,
`rps.cycle_minutes`, `rps.reminders` and `rps.outage_grace_minutes` are all passed in, and nothing in
either folder assumes best-of-three or a thirty-minute window.

One shape is worth naming because P63 depends on it: **`RpsHud` is an overlay, not a header.** It is
absolutely positioned over a transparent parent and lets pointer events through, so the same HUD sits
above the 2D fallback and above a React Three Fiber `GLView` when `rps.render_mode = "3d"`. Without
that, the 3D mode would need a second HUD, and the two would drift.

Where the design was silent, the working default is PDD §9.2's own wording and the question is
recorded rather than answered in code: PRD §12 questions 27–29 cover the terminal `FIFTY_FIFTY`
fallback, the in-app countdown reminders, and the cancelled and expired states.

## Consequences

- **`apps/web`, `apps/business` and `apps/admin` add no design layer of their own.** Each imports
  `tailwindcss`, then `@jeiger/config/tailwind/preset.css`, then `@jeiger/ui/styles.css`, and names
  utilities. A colour appearing in an app's source is a bug with a test that catches it.
- **Storybook is the reference implementation and the CSS compile.** `packages/ui` ships source, so the
  consuming app runs Tailwind; `pnpm --filter @jeiger/ui build-storybook` is the only place the
  package's own classes are compiled, and therefore the check that they resolve.
- **The accessibility floor is enforced here.** Every story is audited by `axe-core` in the test run and
  by the Storybook a11y addon in a browser. A violation in this package is a violation on every JEIGER
  surface, so it is a gate rather than an annotation.
- **Regression cover is structural, not pixel-level.** jsdom has no layout engine or webfonts, so the
  committed snapshots capture markup and class lists. Pixel baselines wait for P28, where Playwright is
  already part of the toolchain (CLAUDE.md, Testing) and the fonts can be vendored for determinism.
- **The masonry column ladder ships as an overridable default, not as a config key.** Feature map §6 puts
  "column/breakpoint config" under Super Admin but names no key and no numbers, and
  `packages/contracts/src/config-keys.ts` catalogues nothing the documents do not name. `MasonryGrid`
  therefore takes the ladder as a prop and writes it to CSS custom properties, so P23 can supply live
  values without a change here. Recorded as PRD §12 open question 9.
- **Webfonts are the app's responsibility.** The preset declares the families and loads no faces:
  `next/font` on web, `expo-font` on mobile, a `<link>` in Storybook. A nested `@import url(…)` would be
  ordered after Tailwind's rules and dropped, and would put a third-party request on every page view.
- **Adding a design value is one edit in one file**, followed by `pnpm --filter @jeiger/config build`.
  Forgetting the rebuild fails the drift test rather than shipping a stale stylesheet.
- **`packages/ui-native` ships TypeScript source and has no build step.** The consuming Expo app's
  Metro pipeline compiles it, which is what lets a token change reach the app without one. Its gates
  are `typecheck`, `lint` (oxlint plus `scripts/check-tokens.mjs`, the no-literal-values rule oxlint
  cannot express) and Jest with React Native Testing Library — one suite per exported component,
  covering render, accessible name and role, the 44pt target, and both themes.
- **The story screen replaces Storybook on mobile.** `@storybook/react-native` needs a host app to
  render in, which does not exist until P34, plus a Metro config and a generated index, and it cannot
  run in CI without a simulator. `StoryScreen` is a plain exported component instead: P34 mounts it
  under a dev route, and `test/story-screen.test.tsx` renders every section of it in both themes on
  every CI run.
- **The RPS design layer renders a server-authoritative view-state and nothing else.** `RpsViewState`
  and `RpsClientMessage` in `@jeiger/contracts` are the boundary; `test/rps-purity.test.ts` in both
  UI packages reads the source and fails on a networking import, a hand-to-hand map or a comparison of
  the two picks. `RpsHud` is a transparent overlay so P63 can reuse it above a `GLView` for
  `rps.render_mode = "3d"`. See §5.
- **A design value can now be wrong in a way review would not catch, and a test will.** The imported
  kit's hand-converted palette was off by up to 48/255 per channel and its display type had drifted by
  a full step; both were found by deriving rather than by reading. `packages/ui-native/DESIGN.md` §5
  records every such correction.

## Amendment — 2026-10-21 (TASK-117t): the owner keeps the shipped palette, and dark is the default everywhere

The owner reviewed four token-only palettes side by side on the same screens, in both themes and at
phone and desktop width: Claude Design as it ships (Ember 42 action, UV 290 signal, warm "regolith"
neutrals), an indigo accent on cool dark neutrals, a teal accent on graphite, and a light-first calm
blue. The comparison page is a private Claude artifact
(`https://claude.ai/artifact/MAMpfAsqNJAkyEHCysbsfJ`); its generator was never merged.

**Decision (owner, 2026-10-21):** keep the Claude Design palette as it ships, and make the dark theme
the first thing every user sees on every surface, whatever the operating system prefers. The token
source (`packages/config/src/tailwind-preset.ts`) is unchanged; only the theme defaults moved:

| Surface                       | Default before                                     | Default now                                                                 |
| ----------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| `apps/web`                    | the OS preference (light on a light-mode OS)       | dark; a stored `jg-theme` and the header toggle still win (TASK-117s, #121) |
| `apps/business`, `apps/admin` | the OS preference (`colorScheme: 'light dark'`)    | dark, written by the server as `data-theme="dark"` on `<html>`; no toggle   |
| `apps/mobile`                 | `ThemeProvider initial="system"`, Expo `automatic` | `ThemeProvider` defaults to `dark`, Expo `userInterfaceStyle: 'dark'`       |

The light theme stays in the token source and in every component's tests: the consumer web's toggle
still reaches it, and `ThemeProvider initial="system"` still follows the OS for an app that asks.

**Known gap, carried rather than fixed.** Measured from the token source, the shipped palette misses
WCAG 2.1 AA (4.5:1) on some text pairs, among them dark `foreground-subtle` on `canvas` (4.22:1),
light `link` on `canvas` (3.99:1) and light `brand-foreground` on `brand` (4.16:1); the full list is
pinned in the comparison page's table. CLAUDE.md requires AA. Changing a colour is the owner's call,
so the values are not touched here: the pairs stay tracked as before (the dashboards' `color-contrast`
axe rule is disabled and tracked separately; the consumer web's known-defect test runs in the light
theme) and PRD §12 q1234 records the question.
