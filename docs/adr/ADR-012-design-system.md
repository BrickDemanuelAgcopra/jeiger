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

### 6. Floating glass (owner, 2026-10-21, TASK-117u)

**Added by TASK-117u.** The owner asked for "floating glass design in all the pages for web and mobile
versions". The palette is unchanged (Claude Design as shipped, dark first): the glass is the system's own —
the semantic `glass` fill, `blur.glass` (18 px), the `border-strong` hairline, the `edge` inset light and the
`lg`/`float` shadows, all already in `tailwind-preset.ts`. No colour value and no new token was added for it.

The rule, on every surface:

- **The shell floats.** The top bar is glass, inset from the viewport by a gap, rounded like a card, ringed
  by `border-strong`, lit by `edge` and lifted by `shadow-float`, and it sticks that same gap below the top.
  On a phone the gap shrinks but the bar stays glass.
- **Content panels float as glass over a glow.** A page's own panels (a section, a list's container, a
  card that is not a photo card, an empty-state sentence standing where a list would be) are the kit's
  `Card variant="glass"` surface. Glass needs something to blur, so the page has a backdrop: the design's
  two atmosphere gradients (`uv-glow` above, `horizon-glow` below) held behind everything.
- **Inputs stay solid.** A text box, select or textarea keeps `bg-surface-sunken`/`bg-surface`: a box you
  type into never shows the page through it. **Dense tables stay solid** too wherever they are the content
  of a console screen.
- **No glass inside glass.** A panel inside a glass panel is the solid default card or an outline. Two
  stacked backdrop blurs smear, and the inner one would blur only its parent's paint — a
  `backdrop-filter` element is a backdrop root for its descendants (Filter Effects 2), so a glass menu
  opening from inside the glass header blurs nothing. That is why the header's own dropdowns (account
  menu, CMS submenu, search suggestions) keep a **solid** fill with the floating radius, hairline and
  shadow.
- **The masonry card menu stays solid.** TASK-117q made `.jg-menu` an opaque surface because a card's
  title and price read through a glass menu between its entries (WCAG 1.4.3); floating glass does not
  reopen that. Photo cards (`ProductCard`, `BusinessCard`, `EventCard`) keep their own design, and the
  kit's dialogs and sheets keep their solid surface over the blurred overlay (no glass path in the kit).

Per surface:

- **Consumer web (`apps/web`).** `components/shell/header-frame.tsx` passes the floating classes to the
  kit's `AppHeader` through `className` (the kit and the consoles keep their full-width strip); the
  `(consumer)` layout draws the fixed glow layer (`data-slot="glass-backdrop"`, `aria-hidden`,
  `pointer-events-none`); panels use `glassPanel()` from `lib/glass.ts`, which is `cardVariants({ variant:
'glass' })` minus the Card's `flex flex-col` — the panels are existing `<section>`/`<li>`/`<p>` elements
  whose children lay out in normal flow, and a flex column would stretch their buttons and break a
  sentence around its link. A unit test holds `glassPanel` to the kit's variant.
- **Mobile (`apps/mobile`, `packages/ui-native`).** The same rule with `BlurView` from `expo-blur` behind
  the same `glass` token; when the OS asks for reduced transparency the surface falls back to the opaque
  `surface` colour rather than a blur.
- **Business dashboard and admin console (`apps/business`, `apps/admin`).** A floating glass shell and glass
  content panels over the same backdrop; dense tables, filters and every input stay solid, because those
  screens are read and edited for hours.

The contrast of the text tokens on the effective glass (glass over `canvas`, and over each glow at its
peak) is computed from the token source in `docs/evidence/task-117u-web/` (`contrast.mjs`, README). The
pairs that miss AA there are the shipped palette's own (the palette AA question), unchanged by this
section: glass composites the same tokens a step lighter (dark) or brighter (light) than `canvas`.

#### Glass v2: visible outline, sheen, glass buttons — owner 2026-10-21 (TASK-117u2)

The owner, after seeing the first glass: "I hardly see any difference between the before and after the
floating glass. I want to see the floating glass outline and also in all the buttons of all pages." The
first glass was a dark fill barely lighter than `surface` with the `border-strong` hairline over an almost
black canvas, so it read as a plain dark card. Glass v2 makes it unmistakable, still with **no new hue and
no new chroma**: every value below is a neutral (chroma 0) or a shipped colour's exact L C H at an alpha,
and `packages/config/test/tailwind.preset.test.ts` holds that.

| Token (`tailwind-preset.ts`)   | Dark                                                                    | Light                                        |
| ------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------- |
| `glass` (fill)                 | regolith-100 at 0.42 (was 0.62)                                         | bone at 0.55 (was 0.72)                      |
| `glass-border` (the outline)   | white at 0.20                                                           | black at 0.16                                |
| `glass-brand` (primary plate)  | ember-500 at 0.82                                                       | ember-600 at 0.85                            |
| `glass-brand-border` (its rim) | ember-300 at 0.60                                                       | ember-400 at 0.70                            |
| `glass-danger` (danger plate)  | red-500 at 0.70                                                         | light `danger` at 0.95                       |
| `gradient.glass-sheen`         | white 0.12 at the top, gone by 45%                                      | white 0.50 at the top, gone by 45%           |
| `gradient.uv-glow-low` (new)   | uv-500 at 0.24, left edge, half-way down                                | uv-400 at 0.18, same place                   |
| `gradient.uv-glow`             | 80% ellipse (was 70%), 0.42 (was 0.38)                                  | 70% (was 60%), 0.24 (was 0.18)               |
| `gradient.horizon-glow`        | 120% × 80% (was 110% × 70%), stop 0.5, mid 0.20 (was 0.18), ends at 72% | 130% × 70% (was 120% × 60%), 0.30 (was 0.22) |
| `blur.glass`                   | 24px (was 18px)                                                         | same                                         |

The recipe is one place, `packages/ui/src/lib/glass.ts`, exported from `@jeiger/ui`:

- **`glassSurface`** — `border-glass-border`, `bg-glass` with the sheen as its image, a 24px backdrop
  blur with `backdrop-saturate-150`, and the `edge` inset light. `Card variant="glass"` is
  `glassSurface` plus `shadow-lg`, so every existing glass panel (the consumer `glassPanel()`, the events
  `panels.ts`, business `glass()`, admin `Panel` and the shells built on `cardVariants`) took the new look
  without an app edit. The kit's `AppHeader` strip draws it with the outline along the bottom only; the
  consumer's floating bar restores all four sides. A panel nested in a glass panel also drops the sheen.
- **`glassControl`** — the same blur, sheen and edge light for a control, with the sheen squeezed into
  the control's top half (`bg-size-[100%_50%]`): it is gone by 22.5% of the height, above where any
  label's glyphs start (28% of the smallest button), so it never lowers a label's contrast.
- **Every button is glass.** `Button` and `IconButton`: `primary` is the `glass-brand` plate with the
  `glass-brand-border` rim and the ember glow; hover is the brand colour at 90%, press is solid. `uv` is
  UV at 85% with a UV rim. `secondary`, `outline` and `glass` are the glass fill with the outline; `ghost`
  is the outline over half the fill; `danger` is the `glass-danger` plate with a danger rim. `link` stays
  a link. The glass `Badge` and the toast's buttons use the same recipe. The apps' hand-styled buttons and
  button-styled links moved onto `Button`/`buttonVariants`/`iconButtonVariants`, so every button on every
  page is the kit's.
- **Still solid:** inputs, selects and textareas; the masonry card menu (`.jg-menu`, TASK-117q) and the
  header's own menus; photo cards' media; dense console tables; dialogs and sheets. The price chip over a
  photo (`.jg-price`) keeps a fuller plate (`surface` at 72%) rather than following the thinner glass.
- **The backdrop has colour across its height:** the consumer's `GlassBackdrop` (now also behind the
  sign-in pages) and the business and admin bodies paint `uv-glow`, `uv-glow-low` and `horizon-glow`.

Contrast was recomputed for v2 (that evidence folder was removed at TASK-117v; the current computation is
`docs/evidence/task-117u-glass-final/contrast.mjs`), over the
brightest pixel each glow paints in a phone and a desktop viewport. Every button label passes 4.5:1
in the dark theme. In the light theme the `primary` (3.44) and `uv` (3.25) labels cannot: bone on **solid**
ember-600 is already 4.16 and on solid uv-600 4.12 on origin/main, so no alpha of those colours reaches
4.5; that is the palette AA question (PRD §12 q1234), recorded with the computed alternative (the shipped
ember-700 / uv-700 at 0.85: 4.81 / 4.55) rather than applied. The thinner panels also bring dark
`foreground-muted` below 4.5 (3.64–4.37) where a glow is at its brightest on screen; it passes on plain
canvas. `packages/ui-native` derives every new semantic colour automatically (its token-sync test passed
unchanged); its surface test pins the glow geometry and was updated to the new radii and stops.

#### Liquid glass v3 (owner 2026-10-21, TASK-117u3)

The owner, after Glass v2: "Can you do liquid glass without distorting the text and make them jibe with
the overall theme?" v2's white outline and linear sheen read as generic cold glass. v3 is **liquid glass
made of light**: a lit specular rim, a curved lens highlight, inner light and rounder forms, all warmed by
the theme's own colours — and still **no new hue and no new chroma** (the guard test in
`packages/config/test/tailwind.preset.test.ts` now covers every glass token, rims, lens, inner light and
drops included).

**The no-distortion rule.** Nothing in the recipe refracts, displaces or filters anything readable: no SVG
`feDisplacementMap`/`feTurbulence` in a `backdrop-filter: url(…)` or `filter`, no `filter` on an element
that holds text, no hover scale on a Button (the only transforms are v2's 1px hover lift and the press
scale, `--press-scale`, which reduced motion sets to 1). Apple-style lensing bends what is behind the
glass — on these surfaces that is the page's own text and photos — so the liquid feel comes from light
alone. A label on glass is drawn exactly as on a solid plate. `packages/ui/test/button.test.tsx` holds
every Button variant to no filter utility, no `url(` and no hover scale; `packages/ui/test/tokens.test.ts`
holds the rim stylesheet to no `filter`/`backdrop-filter` and no `url(`, and the kit stylesheet to no
`feDisplacementMap`.

| Token (`tailwind-preset.ts`)                    | Dark                                                                                                        | Light                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `gradient.glass-rim` (neutral rim, new)         | 150°: bone 0.62 → 0.18 (24%) → 0.05 (52%) → ember-400 0.10 (76%) → ember-400 0.42                           | bone 0.95 → 0.60 → 0.20 → ember-500 0.10 → ember-500 0.32                   |
| `gradient.glass-rim-brand` / `-uv` / `-danger`  | bone 0.62 / 0.60 / 0.50 at the top-left → ember-300 / uv-300 / red-500, brightest again at the bottom-right | the same shape, bone 0.72 / 0.70 / 0.65, glint ember-400 / uv-400 / red-500 |
| `gradient.glass-lens` (new)                     | radial 72% × 100% at the top centre: bone 0.24 → 0.06 at 15% → gone at 50%                                  | bone 0.90 → 0.35 → gone at 50%                                              |
| `gradient.glass-lens-press` (new)               | half the lens (0.12 → 0.03)                                                                                 | 0.45 → 0.18                                                                 |
| `insetShadow.glass` (new, `inset-shadow-glass`) | 1px top highlight bone 0.12 · bottom shade regolith-0 0.45 · edge glow bone 0.06                            | bone 0.95 · regolith-500 0.16 · ember-400 0.08                              |
| `insetShadow.glass-brand` / `glass-uv` (new)    | ember-300 / uv-300 0.55 · ember-600 / uv-600 0.50 · ember-300 / uv-300 0.35                                 | ember-300 / uv-300 0.60 · ember-700 / uv-700 0.45 · ember-300 / uv-300 0.30 |
| `shadow.glass-ember` / `glass-uv` (new, static) | `0 10px 28px -12px` ember-500 / uv-500 0.5, `0 2px 6px -2px` ember-600 / uv-600 0.3                         | same                                                                        |
| `glass` (panel fill)                            | regolith-100 at 0.50 (was 0.42)                                                                             | bone at 0.55 (unchanged)                                                    |
| `glass-control` (control fill, new)             | regolith-100 at 0.42 (v2's panel and control value)                                                         | bone at 0.55                                                                |
| `glass-border` (outline under the rim)          | bone at 0.12 (was white 0.20)                                                                               | regolith-500 at 0.24 (was black 0.16)                                       |
| `radiusRoles.glass` (new, `rounded-glass`)      | `xl` (24px), for glass panels and bars; buttons stay pills, icon buttons circles                            | same                                                                        |
| `blur.glass`                                    | 25px (was 24px): the largest radius `expo-blur`'s Android intensity (capped at 100, ÷ 4) matches exactly    | same                                                                        |

`gradient.glass-sheen` is unchanged and kept for `packages/ui-native`, which still reads it; the web no
longer draws it.

The recipe is still one place, `packages/ui/src/lib/glass.ts`, and every surface inherits it:

- **Fill** — `bg-glass` (panels) or `bg-glass-control` (controls) over a 25px blur with
  `backdrop-saturate-160`.
- **Lens** — `bg-(image:--gradient-glass-lens)`, on a panel in its top `min(100%, 5rem)` box (so 12px down,
  where the first line of the tightest panel can start, it is the 0.06 stop and fading), on a Button or
  IconButton in its top 56% (gone by 28% of the height, where the smallest button's glyphs start), on a
  glass Badge in its top half (gone by 25%, where its glyphs start). Pressing swaps it for the press lens.
- **Inner light** — `inset-shadow-glass` (neutral, danger, panels), `-brand` (primary), `-uv` (uv): a 1px
  highlight just under the rim, a bottom shade within ~4px of the edge, a 10px edge glow; computed not to
  move any label's contrast.
- **Specular rim** — the kit stylesheet's `.jg-glass::before`: a 1px ring masked to the padding edge (just
  inside the outline), painted with `var(--glass-rim, var(--gradient-glass-rim))`; `glassRim.brand`/`.uv`/
  `.danger` set `--glass-rim` per variant. It is in `@layer components`, so the `position: relative` it
  needs never beats a caller's `sticky`/`fixed`/`absolute` utility, and a nested panel's `before:hidden`
  hides it. On a control the ring brightens on hover (0.85 → 0.95) and on press (1.0).
- **Shape** — `Card variant="glass"` is `rounded-glass` (the other Card variants keep `rounded-card`), the
  consumer's floating bar too; buttons stay pills and icon buttons circles.
- **Variants** — `primary`: the ember plate, the brand rim, ember inner light and the warm `glass-ember`
  drop (replacing the v2 ember halo); `uv`: the same in UV; `secondary`/`outline`/`glass`/`ghost`: the
  control fill (ghost at half) with the warm neutral rim; `danger`: the danger plate and the danger rim.
  Inputs, `.jg-menu`, the header's menus, dialogs and dense tables stay solid; a panel inside a glass
  panel drops the fill, blur, lens, inner light and rim (business `in-data-glass:`, admin `[.bg-glass_&]:`)
  and keeps the outline.

Contrast was recomputed for v3 (folder removed at TASK-117v; now `docs/evidence/task-117u-glass-final/`): fill, lens and inner
light composited at the text's own position (a label at the top, middle and bottom of its font box at every
size; panel text 12px from the top and bottom edge), over canvas and each glow at its on-screen peak, rest /
hover / pressed. **No text pair is worse than v2.** The denser panel fill fixes v2's dark
`foreground-muted` over a glow (3.64–4.37 → 4.68–5.45, now passing everywhere a pixel reaches). The light
`primary` (3.44) and `uv` (3.25) labels are unchanged and still the owner's open palette decision (PRD §12
q1234); the remaining fails are the shipped palette's own (dark `foreground-subtle`, light `link` and
light `foreground-subtle` over a glow), each the same or better than v2.

#### The darker orange (owner 2026-10-21, TASK-117u4)

The owner, choosing the light-theme orange (PRD §12 q1234, the palette AA question): "Darker orange that
sits well with the text. I think it will be good enough. … Roll this out and implement in all the pages of
web and mobile versions." **The light theme's action colour and its orange text are now `ember-700`**, the
shipped ramp's own darkest step (no new value). The dark theme is unchanged. The same rule — darker, so it
sits well with its bone label — is applied to the sibling accent, UV, because its light plate had the same
gap (3.25:1) and `uv-700` is the step that passes; that is the owner's rule on the second accent, not a new
decision.

| Light token          | Before            | After                 |
| -------------------- | ----------------- | --------------------- |
| `brand`              | ember-600         | ember-700             |
| `brand-hover`        | ember-500         | ember-700             |
| `brand-press`        | ember-700         | ember-700 (unchanged) |
| `glass-brand`        | ember-600 at 0.85 | ember-700 at 0.85     |
| `glass-brand-border` | ember-400 at 0.70 | ember-500 at 0.70     |
| `link`               | ember-600         | ember-700             |
| `link-hover`         | ember-700         | ember-700 (unchanged) |
| `uv`                 | uv-600            | uv-700                |
| `uv-hover`           | uv-500            | uv-700                |

Hover no longer lightens a plate under its label: a primary or UV button's hover is the same colour filling
in (`bg-brand/90`, `bg-uv/95`) with its rim brightening, and a link's hover is the underline (there is no
darker ember). The primary plate's outline moves one step darker with the plate so it still reads as a lit
edge. `brand-soft`, `uv-soft`, `info`, `state-sent` and `ring` are unchanged.

Recomputed in `docs/evidence/task-117u-glass-final/` (`contrast.mjs`, README), with every v3 layer at the
label's position, over canvas and each glow's on-screen peak, on the page and inside a glass panel: the
light primary label is **4.81** at rest, 5.29 on hover, 6.29 pressed (was 3.44 / 3.65 / 4.16), the light UV
label **4.55** / 5.61 / 6.27 (was 3.25 / 3.82 / 4.12), and the light link 6.03 on canvas, 5.01–5.32 over a
glow and 5.69–6.18 on a glass panel (was 4.09 on glass). **q1234's orange gap is closed.** What still
misses AA is `foreground-subtle` (dark everywhere, light over a glow), unchanged and not part of this
decision. `packages/ui-native` derives the new values (token-sync unchanged); its known-gap list for the
light accent plates is now empty.

#### Glass on every page (owner 2026-10-21, TASK-117u4)

The same instruction ("implement in all the pages") closes the sweep. Two kit additions, both in a module
without `'use client'` (`packages/ui/src/lib/chip.ts`), so a Server Component composes them:

- **`chipVariants({ size, selected })`** — a pill a reader picks from: resting it is the neutral glass plate
  (`glassControl`, the control fill, the outline, the warm rim, the lens in the top half so it is gone by 25%
  of the height), selected it inverts to a solid `foreground` pill, as `Tag` always did. `Tag` uses it (a
  removable `Tag` keeps the solid material, because its × shares the pill's border run and stays solid), and
  so do the apps' list switchers, sort rows and section tab strips (an underline strip becomes a chip row).
  The segmented `TabsList` is the same plate.
- **`sidebarLinkVariants({ current })`** — a console sidebar row: only the current page is a glass pill, so a
  200-row tree paints one blur, not 200.

The apps' page-level status notices, empty states and sections that were still plain or `bg-surface-muted`
now use the glass panel (`glassPanel`/`glassNotice` on the web, `glass()`/`Panel` on the dashboard,
`GLASS_NOTICE`/`Panel` on the admin). Everything the rules above keep solid still is: inputs, `.jg-menu` and
the header menus, photo media, map pins, the tag ×, underline text links, code blocks, dense tables and
calendar cells, dialogs, and anything inside a glass panel. Labels on the new plates (chip rest and hover,
the segmented switcher's muted trigger, the current sidebar row) are in `contrast.mjs` and pass in both
themes (dark ≥ 5.23, light ≥ 8.13).

#### The blur is chrome's alone (TASK-117u4)

On Playwright's WebKit 1.64 in its Linux image (CI's WebKit shards), a page of in-flow `backdrop-filter`
elements starved the engine of animation frames: a console page changing one label every 50 ms drew 35–55
frames in 3 s with the in-flow filters and 127–138 without them, and clicks — which wait for two stable
frames — timed out on admin, business and web. Nothing passes behind an in-flow surface but the fixed canvas,
whose wide gradients a 25px blur leaves as they are, so the filter drew nothing a reader could see. So the
recipe is split structurally, not conditionally:

- **`glassSurface`** (`Card variant="glass"`, the consumer `glassPanel()`, business `glass()`, admin `Panel`)
  and **`glassControl`** (every `Button`/`IconButton` variant, chips, glass badges, the segmented `TabsList`,
  the current sidebar row) carry **no** `backdrop-filter`. Fill, lens, rim, inner light, outline and shadow
  are unchanged.
- **`glassChrome`** (`Card variant="chrome"`) is `glassSurface` plus the saturating 25px blur, applied by
  name only where content passes under: the kit's sticky `AppHeader`, toasts and the dashboard's sticky top
  bar (business `glassChrome()`). A section's sticky sidebar keeps its own column, so it has none. Dialog and sheet
  overlays keep `backdrop-blur-overlay`; mobile (`expo-blur`) is unchanged.
- **A panel's inner light, drop and rim are baked, not drawn at run time.** Removing the in-flow blur was
  not enough: Linux WebKit also re-blurred every panel's `shadow-lg` and `inset-shadow-glass` and
  composited every masked rim on each repaint. `Card variant="glass"` (`glassPanel`) draws that same stack
  from a 9-slice image Linux WebKit rendered once from the panel's own box-shadows and masked rim on a
  `rounded-glass` box (`jg-glass-frame`: `border-image`, the `glass-border` hairline as an outline, one
  lossless WebP per theme in `packages/ui/src/styles/frames/`). Boxes far from a panel's proportions take a
  frame rendered at theirs (`glassFrames`: `float` for the lifted hero and auth card, `tall` for a sticky
  section sidebar, `bar`/`barFloat` for the sticky bars, `strip` for a one-line tab bar or notice). The
  canvas glows are one stretched raster (`jg-glow`, `jg-glow-fixed`): every stop is a percentage of the box,
  so the stretched image is the same ellipse at any size. The sticky bars keep their live backdrop blur.
- **Measured** (Linux WebKit 1.64, 1280×720 at 2x, 2 CPUs): repaint while one label changes every 50 ms,
  business analytics 4–29 → 168–180 frames in 3 s, the web event page ~30 → 180. Against e945236d at
  1440×1000, 1x, pixels changed by more than 2/255: business 0.35–1.3% (max 14–55, on 1px rim lines), web
  home 0.2–0.6% (max 20–41), the web event page 1.2% dark and 6.1% light (max 19 outside the event's time,
  which differs between the two runs: a soft drop under the hero).
- **The Super Admin is solid** (owner, 2026-10-21: "just remove the liquid glass UI from the admin pages"):
  `apps/admin` is back to its pre-glass surfaces; user-facing pages keep the glass.

#### AA on glass (prod reviewer's gate on PR #123, 2026-10-21, TASK-117v)

The rule: **every neutral text token (`foreground`, `foreground-muted`, `foreground-subtle`, `link`,
`link-hover`) and every glass control label passes 4.5:1 (WCAG 2.1 1.4.3)** on the page, in a glass panel,
in a nested (outline) panel and on the solid cards, over the bare canvas, each glow's on-screen peak, the
strongest pixel and **all three glows' peaks stacked at one point** — a ground no pixel reaches, gated
anyway — in both themes, on the web and on the phone. One computation holds it,
`packages/config/src/glass-contrast.ts` (`webContrastRows`, `nativeContrastRows`); CI gates it in
`packages/config/test/glass-contrast.test.ts` and `packages/ui-native/test/glass-contrast.test.ts` (with the
phone's platform alphas imported from `theme.ts`), and `docs/evidence/task-117u-glass-final/contrast.mjs` /
`-mobile/contrast.mjs` print it and exit non-zero on a failing row. A new plate or text token goes into
that module before it ships.

The levers, the smallest set that passes everywhere (no new hue or chroma; every value an existing ramp
step or a shipped colour at an alpha):

| Token (theme)                     | Before (450d2f84)            | After                              |
| --------------------------------- | ---------------------------- | ---------------------------------- |
| `foreground-muted` (dark)         | regolith-600                 | regolith-700                       |
| `foreground-subtle` (dark)        | regolith-500                 | regolith-700 (shares `muted`)      |
| `link-hover` (dark)               | ember-400                    | ember-300 (hover is the underline) |
| `foreground-subtle` (light)       | regolith-500                 | regolith-400 (shares `muted`)      |
| `horizon-glow` (dark)             | ember-500 0.5, ember-600 0.2 | 0.3, 0.12                          |
| `uv-glow` / `uv-glow-low` (dark)  | uv-500 0.42 / 0.24           | 0.25 / 0.14                        |
| `horizon-glow` (light)            | ember-400 0.3                | 0.21                               |
| `uv-glow` / `uv-glow-low` (light) | uv-400 0.24 / 0.18           | 0.17 / 0.13                        |

The glows are capped at 60% (dark) and 70% (light) of their alphas, same hues and ellipses; since
TASK-117u4 draws them from baked rasters, those were re-baked from the capped tokens in Linux WebKit
(`docs/evidence/task-117v/bake-glow.mjs`, which reproduces the earlier rasters exactly from the earlier
alphas; peak alpha 108 → 65 dark, 59 → 42 light). The panel fill
(`glass`, `glass-control`) is unchanged — the denser-panel lever was not needed. Why these: dark
regolith-500 is 4.21:1 on the bare canvas, so `subtle` had to move whatever the glass did, and over the
stacked glows only regolith-700 and lighter pass on the page at any glow strength that still reads as
colour (regolith-600 needs the glows at 42% of their shipped alphas or less); light regolith-500 is 4.55 on the bare canvas and 3.14
over the stacked glows. So the text hierarchy is two tones (`foreground`, `muted` = `subtle`) in both
themes; the token names stay, so a later palette step can split them again. Dark `link` on the page over
the stacked glows needed the cap (3.04 → 5.00).

**Open (reported, not gated):** the status and accent colours used as text — `danger`, `success`,
`warning`, `brand`, `uv` — miss 4.5:1 over the glows (light `warning` 2.97:1 and light `success` 4.12:1
even on the bare canvas; dark `danger` 2.54:1 over the stacked glows). Closing them needs a step of those
hues the palette does not have: the owner's decision, PRD §12 q1234.

#### When the reader asks for less glass (TASK-117v)

The web follows the phone's Reduce Transparency rule. In `packages/ui/src/styles/tokens.css`, **unlayered**
(so it beats the glass utilities and their `hover:`/`active:` variants):

- `prefers-reduced-transparency: reduce` and `prefers-contrast: more` — every `.jg-glass` surface and control
  is an opaque `surface` with the `border-strong` hairline: no backdrop blur, no lens or sheen
  (`background-image: none`), no inner light (`--tw-inset-shadow` cleared), no specular rim (`::before`
  hidden). The accent controls carry tone markers from `glassRim` (`jg-glass-brand`, `jg-glass-uv`,
  `jg-glass-danger`): primary is solid `brand`, UV solid `uv`, and danger the outlined control — `danger`
  text and border on `surface` — because bone on opaque `danger` is 3.6:1 in the dark theme. The canvas glows
  go (the `<body>` gradient, the web's `glass-backdrop` layer and the baked `jg-glow` / `jg-glow-fixed`
  rasters): the page is the bare canvas. A panel's baked frame (`jg-glass-frame*`, TASK-117u4) is its inner
  light, drop and rim, so it goes too (`border-image-source: none`, the outline in the hairline's colour).
- `forced-colors: active` — the same removals, in system colours (`Canvas`/`CanvasText` for surfaces,
  `ButtonFace`/`ButtonText` for controls), `forced-color-adjust` left at `auto`. Chromium's UA drops the
  gradients itself but **keeps `backdrop-filter` and a translucent background** (probed 2026-10-21), so the
  block is needed.

The phone's Reduce Transparency danger control changed to the same outlined form (`glassRecipe` `solid`
now carries its label colour, `glassForeground`), for the same 3.6:1 reason. Held by
`packages/ui/test/glass-fallback.test.ts` (the compiled stylesheet) and `apps/web/e2e/glass-fallback.spec.ts`
(Chromium: forced colours and more contrast through `emulateMedia`, reduced transparency through CDP, which
Playwright 1.64's `emulateMedia` does not offer).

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
- **Mobile glass (TASK-117u).** The floating glass the web draws with `backdrop-filter` is a real blur
  on the phone too: `GlassSurface` in `packages/ui-native` puts `expo-blur`'s `BlurView` (`57.0.3`, the
  version Expo SDK 57 bundles — `check-sdk-pins` holds it) under the `glass` colour at the platform
  alpha `PLATFORM_OVERRIDES` already declares, with the `shadow-edge` light, a `border-strong`
  hairline and the `lg`/`float` shadow. Its intensity is derived (`blur.glass` × `expo-blur`'s
  Android reduction factor of 4, so Android blurs by exactly the web's 18px), and `GlassScene` paints
  the web's two atmosphere glows from the gradient tokens behind it. Android blurs only the
  `GlassScene` backdrop it is handed (expo-blur's Dimezis method needs a named target); outside one,
  and wherever iOS Reduce Transparency is on, the surface is the opaque or translucent token alone. No
  colour value was added or changed. `packages/ui-native/DESIGN.md` §8 has the detail.
- **Mobile glass v2 (owner, 2026-10-21, TASK-117u2).** _"I hardly see any difference between the before
  and after the floating glass. I want to see the floating glass outline and also in all the buttons of
  all pages."_ Every piece of glass on the phone now draws one `GlassMaterial`: the blur, the tint —
  the web's own `glass` alpha wherever a blur is drawn, the denser `PLATFORM_OVERRIDES` alpha only where
  none is — the `glass-sheen` gradient (parsed into `expo-linear-gradient` stops), the `shadow-edge`
  line and a **1pt `glass-border` outline** in place of v1's `border-strong` hairline. `blur.glass`
  (24px) still derives the intensity (×4 = 96), and the backdrop paints the third glow,
  `uv-glow-low`. **Every `Button`, `IconButton` and glass `Badge` is glass**: `primary` on the
  `glass-brand` plate with its `glass-brand-border` rim, `danger` on `glass-danger`, `uv` on the same
  recipe in its own colour (alphas read off the brand pair, no new number), and `secondary`, `outline`,
  `ghost` and `glass` on the panel glass; Reduce Transparency draws the pre-glass solid colours. Label
  contrast on the composited plates is held by a unit test: every dark plate and the light neutral and
  danger plates pass 4.5:1; the light ember (3.44) and UV (3.26) plates do not — their opaque pairs
  already miss AA (4.16, 4.12; PRD §12 q1234), so no alpha can reach it and the glass lowers them
  further. That is recorded, not tuned: the palette and the token alphas are the owner's.
- **Mobile liquid glass v3 (owner, 2026-10-21, TASK-117u3).** _"Can you do liquid glass without
  distorting the text and make them jibe with the overall theme?"_ The phone's `GlassMaterial` draws
  the web's v3 tokens: a **specular rim** (`glass-rim`, `-brand`, `-uv`, `-danger`, a 150deg gradient
  stroked as an SVG rounded rect over the 1pt `glass-border`, 1.25pt on the pixel grid), a **lens**
  (`glass-lens` as an SVG radial gradient in a control's top half or a panel's top 80pt, gone before a
  label) and the **inner light** (`inset-shadow-glass*`, evaluated per axis as a browser paints an
  inset shadow, since React Native has none); `glass-control` is the control tint, `radius-glass` the
  panel radius and `shadow-glass-ember`/`-uv` the primary and UV lift. No refraction or displacement
  anywhere — every layer is a flat paint under the text, which is drawn untouched. Pressed, a second
  rim fades in and the lens crossfades to `glass-lens-press` on the native driver; under reduced
  motion both jump and the press scale is 1. The sheen and edge line of v2 are gone, replaced as on
  the web. Label contrast is unchanged from v2 on every plate (now `docs/evidence/task-117u-glass-final-mobile`);
  the light ember (3.44) and UV (3.25 inside a panel) gaps remain the owner's (PRD §12 q1234).
- **Mobile: the darker orange and glass on every screen (owner, 2026-10-21, TASK-117u4).** _"Darker
  orange that sits well with the text. … Roll this out and implement in all the pages of web and
  mobile versions."_ `packages/ui-native` derives the darker light `brand`, `glass-brand` and `uv` from
  the tokens above with no change of its own; the phone's composited labels are now light primary
  **4.81** at rest / 6.29 pressed and light UV **4.55** / 6.27, page and panel
  (`docs/evidence/task-117u-glass-final-mobile/contrast.mjs`), and the known-gap list is empty. Every
  `apps/mobile` screen is on the glass: single panels are `GlassSurface` (65 sites, from 7), per-item
  cards `Card variant="glass"` (41, from 2), separator lists glass rows, and the chips and segmented
  tabs the design system's glass `Tag` and `Tabs` (new in the package: `glassChipRecipe`, a chip
  inverts when on). Inputs, photo and media frames, the arena HUD, insets inside glass and a progress
  track stay solid; a source sweep test names each and fails on anything else.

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
