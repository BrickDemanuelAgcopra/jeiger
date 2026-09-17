# JEIGER design system

`packages/ui` is the single source of design truth for `apps/web`, `apps/business`, `apps/admin` and —
for tokens only — `apps/mobile`. See [`docs/adr/ADR-012-design-system.md`](../../docs/adr/ADR-012-design-system.md).

Imported by **P04b · TASK-004b** from the Claude Design project
`411fa410-99a3-4930-866b-3f80064b90e5`, whose `ui_kits/consumer-web/index.html` is the reference
rendering of feature map §6.

```bash
pnpm --filter @jeiger/ui storybook        # the reference implementation, both themes
pnpm --filter @jeiger/ui build-storybook  # compiles every class the stories name
pnpm --filter @jeiger/ui test             # DOM snapshots + axe, per story
```

---

## 1. Where a value lives

Exactly one place: **`packages/config/src/tailwind-preset.ts`**.

`tailwind/preset.css` is generated from it during `pnpm --filter @jeiger/config build` and committed,
because Tailwind v4 needs a stylesheet while `apps/mobile` and the tests need the values as data.
`test/tailwind.preset.test.ts` fails if the two ever disagree, so hand-editing the CSS is caught rather
than merged.

`packages/ui/test/tokens.test.ts` enforces the other half: no literal colour and no hard-coded length in
any component, and every class name the components use resolves to a real utility.

### Three layers of custom property

```
--color-surface: var(--jeiger-surface, var(--jg-surface));
                     ^^^^^^^^^^^^^^^^      ^^^^^^^^^^^^^
                     Super Admin           design theme value
```

| Layer                                   | Owner                                           | Where it is set                                                                                       |
| --------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `--jg-*`                                | the design system                               | `:root` (dark), then the light theme's `prefers-color-scheme` and `[data-theme]` blocks               |
| `--jeiger-*`                            | Super Admin, Central Settings (feature map §38) | a CMS-emitted `:root` block — **outside** the theme blocks, so an override survives a light/dark flip |
| `--color-*`, `--radius-*`, `--text-*` … | Tailwind                                        | what components name                                                                                  |

A component names only the third layer. Overriding `--jeiger-ember-500` restyles every ember surface in
the product with no rebuild, because the semantics derive from the ramp rather than restating it.

### Themes

Dark is the default — the imported system is dark-first. Absent a `data-theme` attribute the OS
preference decides; `data-theme="dark"` and `data-theme="light"` are an explicit user choice and win in
both directions.

---

## 2. Tokens

### Colour

Two accents share one lightness and chroma and differ only by hue. **Ember** (hue 42) is action and
warmth; **UV** (hue 290) is intelligence, Date Mode and anything the system itself is doing. Neutrals
("regolith") are warm-tinted.

| Ramp         | Steps                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| `ember-*`    | 300 · 400 · 500 · 600 · 700                                               |
| `uv-*`       | 300 · 400 · 500 · 600 · 700                                               |
| `regolith-*` | 0 · 50 · 100 · 200 · 300 · 400 · 500 · 600 · 700 · 800 · 900, plus `bone` |
| signal       | `green-500` `amber-500` `red-500`                                         |

Semantic tokens, all available as `bg-*` / `text-*` / `border-*`:

| Group                | Tokens                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Surfaces             | `canvas` `chrome` `surface` `surface-muted` `surface-sunken` `overlay` `glass`                 |
| Text                 | `foreground` `foreground-muted` `foreground-subtle` `foreground-inverse` `link` `link-hover`   |
| Lines                | `border` `border-strong` `input` `ring`                                                        |
| Ember                | `brand` `brand-hover` `brand-press` `brand-soft` `brand-foreground`                            |
| UV                   | `uv` `uv-hover` `uv-soft` `uv-foreground`                                                      |
| shadcn hover surface | `accent` `accent-foreground`                                                                   |
| Status               | `success` `warning` `danger` `info`, each with `-soft` and `-foreground`                       |
| Event state          | `state-draft` `state-sent` `state-partial` `state-confirmed` `state-cancelled` `state-expired` |
| RPS                  | `rps-rock` `rps-paper` `rps-scissors`                                                          |

Two naming decisions worth knowing:

- **`accent` keeps its shadcn meaning** — the subtle hover _surface_ the P03 primitives already compile
  against. The imported system's "accent" (ember) is `brand`. Nothing silently changed meaning.
- **`info` maps to UV.** The imported system has no separate info hue; UV _is_ the signal colour.
  `info` stays in the vocabulary because P03 already uses it.

### Typography

Sora (display) · Manrope (body) · JetBrains Mono (labels, prices, timers).

**The preset declares the families but loads no faces.** An app self-hosts them with `next/font`; the
Storybook uses `.storybook/preview-head.html`; `apps/mobile` uses `expo-font`. A nested `@import url(…)`
would land after Tailwind's own rules in the compiled sheet, where CSS ordering makes it invalid — and it
would put a third-party request on every page view.

Composite roles ship as utilities, so a component writes `class="type-h1"` rather than an inline `font:`
shorthand: `type-hero` `type-h1` `type-h2` `type-h3` `type-title` `type-body` `type-body-sm`
`type-caption` `type-label` `type-mono` `type-price` `type-timer`.

Scale: `text-2xs` (10px) · `xs` 12 · `sm` 14 · `md` 16 · `lg` 18 · `xl` 22 · `2xl` 28 · `3xl` 36 ·
`4xl` 48 · `5xl` 64 · `6xl` 88. Tailwind's paired line-height is removed from each step, because the
imported system pairs size with leading through the type roles instead.

### Space, radius, controls

4px grid via `--spacing`, so `p-4` is 16px and `h-10` is 40px.

Radii are generous: `xs` 4 · `sm` 8 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 · `pill` 999, with the
roles `rounded-card` (lg) `rounded-button` (pill) `rounded-input` (md) `rounded-sheet` (xl).

Control heights are custom properties, used as `h-(--control-md)`: `sm` 32 · `md` 40 · `lg` 48 ·
`xl` 56, plus `--control-hit-target` 44 (WCAG 2.5.5).

Layout widths land in Tailwind's container namespace: `max-w-app` (1440) · `w-sidebar` (248) ·
`w-mobile` (390).

### Depth and motion

`shadow-sm|md|lg|float` for ambient depth, `inset-shadow-edge` for the one-pixel edge light — they
_compose_ into a single box-shadow rather than replacing one another. `shadow-glow-ember` /
`shadow-glow-uv` for lit controls. `blur-glass` (18px) and `blur-overlay` (8px).

Durations have no Tailwind namespace, so they are custom properties used as `duration-(--dur-base)`:
`fast` 120ms · `base` 220ms · `slow` 420ms · `cinematic` 900ms. Easings are `ease-out` `ease-in-out`
`ease-spring`. `perspective-scene` (1100px), `--tilt-max`, `--lift-hover`, `--press-scale` drive the
card tilt.

**`prefers-reduced-motion` is handled once, at the token level**: the preset zeroes every duration and
`--tilt-max`, so no component has to remember a `motion-reduce:` variant for it to work (WCAG 2.3.3).

### Masonry — admin-configurable, not hard-coded

The home feed's column count derives from `--masonry-col-min` (220px), so it reflows continuously. An
explicit ladder (`sm` 2 · `md` 3 · `lg` 4 · `xl` 5) is the **override path**, exposed as
`masonryDefaults` in `src/tokens.ts` and taken by `MasonryGrid` as a prop, which writes it to the
element as custom properties. Nothing about the column count is compiled into the bundle.

Feature map §6 puts "column/breakpoint config" under Super Admin (P23 `/admin/feed/rules`) but names no
config key and gives no numbers, so nothing is catalogued in `packages/contracts` —
[PRD §12 question 9](../../docs/JEIGER_PRD.md).

---

## 3. Two deliberate deviations from the imported CSS

1. **px → rem** for the type scale and the spacing grid. Identical at the default 16px root, so a
   rendering stays pixel-faithful to the kit, but it honours the reader's browser font-size setting,
   which px does not (WCAG 1.4.4 Resize Text).
2. **Composite type roles are `@utility` classes**, not the `font:` shorthand copied into each
   component's inline style. Same declarations; CLAUDE.md's "no inline styles that bypass tokens" stays
   true.

---

## 4. Component inventory

Every component is presentation and accessibility only. **None of them decides whether the user may do
something** — that is the `can()` Decision from `@jeiger/contracts`, resolved by the caller. A component
that hid a control based on a plan would be the client-side plan conditional CLAUDE.md forbids.

### Extended from the P03 shadcn base

| Component                                | What TASK-004b added                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Button`                                 | `uv` and `glass` variants, `xl` size, pill radius, `iconLeft`/`iconRight`, `loading`, `fullWidth`         |
| `Card`                                   | `variant`: `default` · `raised` · `glass` · `outline`; `interactive`                                      |
| `Dialog`                                 | `placement`: `centered` · `sheet` (bottom sheet, with a drawn grab handle)                                |
| `Tabs`                                   | `variant`: `segmented` · `underline`; `size`; `count` chips                                               |
| `Toast`                                  | `NotificationToast` glass surface plus `notify()`, which renders it through the existing sonner `Toaster` |
| `Sheet`, `Skeleton`, `Form`, `DataTable` | re-pointed at the imported tokens                                                                         |

### Ported from the imported kit

`Icon` · `Wordmark` · `IconButton` · `Badge` · `Tag` · `Avatar` · `Input` · `Select` · `Checkbox` ·
`Switch` · `RadioGroup` · `MasonryGrid` / `MasonryItem` · `ProductCard` · `CostShareTable` ·
`AppHeader` · `SearchBar` · `FilterBar` · `BusinessCard` · `EventCard` · `InvitationSummary` ·
`InvitationDecisionBar` · `CounterProposalPanel` · `InvitationOutcome`.

### Feature-map surfaces

| Section                               | Components                                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **§5** Search & discovery             | `SearchBar` `FilterBar` `Tag` `BusinessCard`                                                                                                                         |
| **§6** Masonry home feed              | `MasonryGrid` `ProductCard` (Share · Visit Site · meatball → Like, Wishlist, Rate, Gift this, Create Event ▸ Meetup / Date) `AppHeader` `Badge`                      |
| **§9** Business detail & result cards | `BusinessCard` `Card` `Badge` `Avatar`                                                                                                                               |
| **§11** Unified event engine          | `EventCard` `Badge state=` (the six-state machine) `Tabs` (Meetup / Date)                                                                                            |
| **§12** Cost sharing & invitations    | `CostShareTable` `RadioGroup` `InvitationSummary` `InvitationDecisionBar` `CounterProposalPanel` `InvitationOutcome`                                                 |
| **§13** Rock-Paper-Scissors           | `src/game/*` — `RpsHud` `RpsArena2D` `RpsHand` `CountdownRing` `MechGlyph` `ArenaFloor` `RpsChallengeCard` `RpsResultSheet` `RpsFallbackNotice` `RpsHistoryRow` (§7) |
| **§38** Central Settings              | the `--jeiger-*` override layer; `Wordmark`                                                                                                                          |

---

## 5. What the port changed for accessibility

The imported source is a visual mock. These are the places production markup had to differ, each with
the reason:

- **`ProductCard`'s meatball is a real menu** (Radix): Escape closes, arrows move, typeahead works, focus
  returns to the trigger, and Create Event is a genuine submenu. The imported version is a positioned
  `div` with no keyboard path at all.
- **Card actions reveal on `group-focus-within` as well as `group-hover`**, so tabbing into a card shows
  the controls rather than moving focus to something invisible (WCAG 2.1.1).
- **One stretched control per card.** The product name is a real button whose `::after` covers the
  surface, so a feed of twenty cards is twenty tab stops for "open this", not eighty.
- **`Tag`'s remove control is a sibling button.** The imported version nests a `<span onClick>` inside
  the chip button — invalid HTML and unreachable by keyboard.
- **`Switch`, `Checkbox` and `RadioGroup` are Radix primitives.** The imported versions put a `role` on a
  `<span tabIndex={0}>`: five options meant five tab stops with dead arrow keys, and none of them
  participated in a form.
- **Heading levels are a prop** (`headingLevel`) on `ProductCard`, `BusinessCard` and `EventCard`. A card
  does not know how deep it sits, and a document whose levels skip is a real navigation failure — axe
  caught exactly this in the kit story.
- **Hints and errors are wired through `aria-describedby`**, `aria-invalid` is set, and errors are
  `role="alert"`. The imported inputs leave the constraint unassociated.
- **`aria-current="page"` on the active nav item**, plus real `href`s and a skip link. The imported nav
  marks the current section with a background colour alone and uses `href="#"` throughout.
- **Live regions are `<output>`**, which carries an implicit `role="status"` — announced politely rather
  than interrupting.
- **Colour is never the only channel.** Event state is a dot _plus_ its label; an unbalanced
  apportionment says so in words as well as in red; a verified avatar states it in hidden text.

---

## 6. Checks

`pnpm --filter @jeiger/ui test` runs four things:

| Test                          | What it proves                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stories.test.tsx`            | every story renders to a committed DOM snapshot, and passes `axe-core` with zero violations                                                      |
| `tokens.test.ts`              | no literal colour or length in any component; every class name resolves to a real utility (fed through `@apply`, which errors on an unknown one) |
| `fixtures.test.ts`            | demo data cannot reach an app through the barrel; prices are integer minor units                                                                 |
| `button/card/form/data-table` | the P03 primitives' own behaviour                                                                                                                |

**The snapshots are structural, not pixel.** jsdom has no layout engine and no webfonts, so they capture
markup and class lists — enough to catch a dropped `aria-current`, a `<button>` turned into a `<div>`,
or a changed token. Pixel baselines belong with Playwright in P28, where a real browser is already part
of the toolchain (CLAUDE.md, Testing).

**Colour contrast is checked in the browser, not in jsdom.** axe computes contrast from resolved styles;
jsdom applies no stylesheet, so every element would be black on transparent and the rule would report on
a page that does not exist. The rule is disabled in the Vitest run and enabled in the Storybook a11y
addon, which runs against the compiled CSS.

`build-storybook` is the only place this package's CSS is actually compiled — `packages/ui` ships source
and the consuming app runs Tailwind — so it is the check that the stories' own classes resolve.

---

## 7. The game layer (P12b · TASK-012b)

`src/game/` is the Rock-Paper-Scissors design (PDD §9, feature map §13), imported from
`ui_kits/rps-flow` and `ui_kits/rps-game` in the Claude Design project. It is the web half of
`packages/ui-native/src/game/`: **the same component names and the same props**, so P62's
`rps.render_mode = "2d"` fallback and P63's are one design rather than two.

`packages/ui-native/DESIGN.md` §7 carries the full screen → state-machine mapping, the three states
the imported design does not contain (PRD §12 questions 27–29), and the table of deliberate
platform differences. What follows is only what is specific to the web.

### It renders; it does not decide

Every component takes an `RpsViewState` from `@jeiger/contracts` and emits only an
`RpsClientMessage`. `test/rps-purity.test.ts` reads the source and fails on any networking import,
any map from one hand to another, and any comparison of the two picks — the `RPS-6` rule, which no
type and no per-component test can express. `now` is a prop and nothing here starts a timer.

### The controls are `RpsPickPanel` (P62 · TASK-062)

The three tiles, Commit, Reveal and the emote row were extracted from `RpsArena2D` into
`src/game/rps-pick-panel.tsx`, and `RpsArena2D` composes it. The web's 3D arena
(`apps/web/src/components/play/rps-arena-3d.tsx`) composes the same panel over an `aria-hidden`
canvas, so `rps.render_mode` decides what is drawn behind a pick and never how a pick is made:
the roving radio focus, the Commit button's name and the `rps-tile-*` test ids are one DOM in both
modes. The panel also renders the sender's refusal as an alert (`rps-send-error`) — a commit that
silently failed would leave the player believing they had picked. There is no native twin yet;
P63 decides whether `RpsArena2D`'s native half gets the same split.

### Three web-specific choices

- **The pick tiles are real radios.** `<input type="radio" class="sr-only">` inside a `<fieldset>`,
  the tile art as the label. One choice among three is what a radio group _is_, and using the real
  control means the browser supplies arrow-key roving focus, the "3 of 3" announcement and the
  tab-stop semantics rather than this package reimplementing them and getting one subtly wrong.
  (jsdom does not implement radio arrow-key navigation, so the unit tests cover focus and selection;
  the arrow keys themselves are exercised in P62's Playwright run.)
- **The arena floor lives in `styles/tokens.css`.** `.jg-arena-grid` and `.jg-arena-horizon` are two
  repeating gradients under a `perspective() rotateX()` with a mask — the imported kit's own
  recipe, and a multi-declaration effect rather than a utility, so it sits beside `.jg-card-scrim`
  for the same reason. Writing it inline would put a length and a colour back into a component and
  fail `tokens.test.ts`. Its colours are still `--color-brand` / `--color-uv`; `.jg-arena-uv` swaps
  which. `.jg-tile-shadow` is theme-independent black, like the card scrim.
- **Reduced motion needs no prop.** The preset zeroes every duration token inside
  `prefers-reduced-motion`, and the orbit carries `motion-reduce:animate-none`. The native side
  takes a `reducedMotion` prop only because React Native has no media queries.

### Stories

`src/stories/rps.stories.tsx` has one story per state in the inventory, driven by
`src/fixtures/rps.ts` — fixed timestamps, never `Date.now()`, so a countdown snapshot is
reproducible. `stories.test.tsx` snapshots and axe-audits all of them.
