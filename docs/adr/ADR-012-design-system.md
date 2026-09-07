# ADR-012 — `packages/ui` is the single source of design truth

- **Status:** Accepted
- **Date:** 2026-09-06
- **Task:** P04b · TASK-004b
- **Refs:** CLAUDE.md (Frontend, Mobile) · PDD §2 Web client · Feature map §0, §5, §6, §9, §11, §12, §38 ·
  `packages/ui/DESIGN.md` · Claude Design project `411fa410-99a3-4930-866b-3f80064b90e5`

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

**`packages/ui` is the single source of design truth for web, business and admin, and for tokens on
mobile.** No app defines a colour, a size, a radius, a shadow or a motion value of its own.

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

### 4. Mobile takes the tokens, not the components

`apps/mobile` is React Native — no DOM, no Tailwind, no shadcn. It imports `@jeiger/ui/tokens` for the
values and implements its own primitives. Trying to share components across DOM and RN would mean an
abstraction layer over both, which is a larger commitment than JEIGER has a reason for.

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
