/**
 * The JEIGER design tokens — the single place any colour, size, radius, shadow
 * or motion value in the product is written down.
 *
 * Imported from the Claude Design project `411fa410-99a3-4930-866b-3f80064b90e5`
 * (`tokens/colors.css`, `typography.css`, `spacing.css`, `effects.css`,
 * `base.css`) by **P04b · TASK-004b**, replacing the placeholder palette
 * TASK-002 shipped so that P03's shadcn primitives had something to compile
 * against.
 *
 * ## Why TypeScript is the source and CSS is generated
 *
 * Tailwind v4 is CSS-first: the theme *is* a stylesheet. But three consumers
 * need these numbers as data, not as CSS — `apps/mobile` (React Native has no
 * Tailwind theme, P34), the Storybook token stories, and the tests that prove
 * no component hard-codes a colour. Keeping the values here and generating
 * `tailwind/preset.css` from `buildPresetCss()` means there is exactly one
 * place to change a value, and `test/tailwind.preset.test.ts` fails if the
 * committed CSS ever drifts from this file.
 *
 * ## Three layers of custom property, and who owns each
 *
 * ```
 *   --color-surface: var(--jeiger-surface, var(--jg-surface));
 *                        ^^^^^^^^^^^^^^^^      ^^^^^^^^^^^^^
 *                        admin override        design theme value
 * ```
 *
 * - `--jg-*` is the **design system's** value. The dark defaults sit in
 *   `:root`; the light theme reassigns them under `prefers-color-scheme` and
 *   `[data-theme]`.
 * - `--jeiger-*` is the **Super Admin's** override (feature map §38 Central
 *   Settings: "Site name, logo, favicon, brand colors, … default radius").
 *   Because it sits *outside* the theme blocks, an override written once
 *   survives a theme flip instead of being clobbered by it — the flaw in the
 *   single-level indirection TASK-002 used.
 * - `--color-*` / `--radius-*` / `--text-*` … are the **Tailwind** tokens the
 *   utilities compile against. Components only ever name these.
 *
 * ## Two deliberate deviations from the imported CSS
 *
 * 1. **px → rem** for the type scale and the spacing grid. Identical at the
 *    default 16px root — so a rendering stays pixel-faithful to the kit — but
 *    it honours the reader's browser font-size setting, which px does not
 *    (WCAG 2.1 AA, 1.4.4 Resize Text).
 * 2. **Composite type roles are `@utility` classes**, not the `font:` shorthand
 *    copied into each component's inline style. Same declarations, but they
 *    reach components as `class="type-h1"`, which keeps CLAUDE.md's "no inline
 *    styles that bypass tokens" true.
 */

/* -------------------------------------------------------------------------
 * Palette — theme-independent ramps (imported `tokens/colors.css`)
 *
 * Two accents share one lightness/chroma and differ only by hue: Ember (hue 42)
 * is action and warmth, UV (hue 290) is intelligence and system signal.
 * Neutrals are warm-tinted ("regolith") so black never reads as pure #000.
 * ---------------------------------------------------------------------- */

const palette = {
  'ember-300': 'oklch(0.82 0.13 45)',
  'ember-400': 'oklch(0.76 0.17 43)',
  'ember-500': 'oklch(0.70 0.19 42)',
  'ember-600': 'oklch(0.60 0.19 40)',
  'ember-700': 'oklch(0.50 0.17 38)',

  'uv-300': 'oklch(0.82 0.12 292)',
  'uv-400': 'oklch(0.76 0.16 291)',
  'uv-500': 'oklch(0.70 0.19 290)',
  'uv-600': 'oklch(0.60 0.19 289)',
  'uv-700': 'oklch(0.50 0.17 288)',

  'regolith-0': 'oklch(0.10 0.012 45)',
  'regolith-50': 'oklch(0.13 0.013 45)',
  'regolith-100': 'oklch(0.17 0.014 45)',
  'regolith-200': 'oklch(0.22 0.016 45)',
  'regolith-300': 'oklch(0.29 0.018 45)',
  'regolith-400': 'oklch(0.40 0.018 45)',
  'regolith-500': 'oklch(0.55 0.014 45)',
  'regolith-600': 'oklch(0.70 0.012 50)',
  'regolith-700': 'oklch(0.84 0.010 55)',
  'regolith-800': 'oklch(0.93 0.008 58)',
  'regolith-900': 'oklch(0.975 0.006 60)',
  bone: 'oklch(0.99 0.004 70)',

  'green-500': 'oklch(0.70 0.17 150)',
  'amber-500': 'oklch(0.78 0.16 80)',
  'red-500': 'oklch(0.64 0.21 25)',
} as const;

/* -------------------------------------------------------------------------
 * Semantic colour — the tokens components actually name.
 *
 * `dark` is the shipped default (the imported system is dark-first);
 * `light` lists only what changes, exactly as the imported CSS does. A key
 * absent from `light` deliberately keeps its dark value — the soft state
 * washes and `state-draft` / `state-expired` are the imported cases.
 * ---------------------------------------------------------------------- */

const semanticDark = {
  /* Surfaces: page → chrome → card → raised/hover → pressed/inputs. */
  canvas: 'var(--color-regolith-0)',
  chrome: 'var(--color-regolith-50)',
  surface: 'var(--color-regolith-100)',
  'surface-muted': 'var(--color-regolith-200)',
  'surface-sunken': 'var(--color-regolith-300)',
  overlay: 'oklch(0.13 0.013 45 / 0.72)',
  /* Glass v2 (owner, 2026-10-21, ADR-012 §6): a translucent fill, a luminous
   * neutral outline, and the ember action colour as a translucent plate for the
   * primary button with an ember-300 rim, and the danger colour as the
   * destructive button's plate. Every value is a neutral or an existing
   * palette value at an alpha — no new hue, no new chroma. */
  /* Liquid glass v3 (owner, 2026-10-21, ADR-012 §6): the panel fill is a touch
   * denser than a control's, so muted text holds over a glow; the base outline
   * is the theme's own warm light (bone), and the specular rim, lens and inner
   * light are the `glass-*` gradients and inset shadows below. */
  glass: 'oklch(0.17 0.014 45 / 0.5)',
  'glass-control': 'oklch(0.17 0.014 45 / 0.42)',
  'glass-border': 'oklch(0.99 0.004 70 / 0.12)',
  'glass-brand': 'oklch(0.70 0.19 42 / 0.82)',
  'glass-brand-border': 'oklch(0.82 0.13 45 / 0.6)',
  'glass-danger': 'oklch(0.64 0.21 25 / 0.7)',

  /* Text. `foreground-inverse` is for text sitting on `foreground` itself —
   * a selected filter chip inverts, rather than tinting.
   *
   * AA on glass (TASK-117v, ADR-012 §6): every text token passes 4.5:1 on the
   * page, in a glass panel and on a solid card, over every glow and over all
   * three glows' peaks stacked (`src/glass-contrast.ts`, gated by
   * `test/glass-contrast.test.ts`). regolith-600 is 3.47:1 over the stacked
   * glows and regolith-500 is 4.21:1 even on the bare canvas, so `muted` is
   * regolith-700 and `subtle` shares it — no darker neutral passes. Hover
   * keeps ember-300 (ember-400 is 3.95:1 over the stacked glows) and answers
   * with the underline, the light theme's rule. */
  foreground: 'var(--color-regolith-900)',
  'foreground-muted': 'var(--color-regolith-700)',
  'foreground-subtle': 'var(--color-regolith-700)',
  'foreground-inverse': 'var(--color-regolith-0)',
  link: 'var(--color-ember-300)',
  'link-hover': 'var(--color-ember-300)',

  /* Hairlines. `border` is the quiet one, `border-strong` the deliberate one. */
  border: 'oklch(1 0 0 / 0.08)',
  'border-strong': 'oklch(1 0 0 / 0.14)',
  input: 'oklch(1 0 0 / 0.08)',
  ring: 'var(--color-uv-400)',

  /* Ember — the action colour. */
  brand: 'var(--color-ember-500)',
  'brand-hover': 'var(--color-ember-400)',
  'brand-press': 'var(--color-ember-600)',
  'brand-soft': 'oklch(0.70 0.19 42 / 0.16)',
  'brand-foreground': 'var(--color-regolith-0)',

  /* UV — AI, Date Mode, system signal. */
  uv: 'var(--color-uv-500)',
  'uv-hover': 'var(--color-uv-400)',
  'uv-soft': 'oklch(0.70 0.19 290 / 0.16)',
  'uv-foreground': 'var(--color-regolith-0)',

  /* `accent` keeps its shadcn meaning — the subtle hover *surface* the P03
   * primitives already compile against — so re-pointing it at the imported
   * palette does not silently change what `hover:bg-accent` means. The
   * imported system's "accent" (ember) is `brand` above. */
  accent: 'var(--color-regolith-200)',
  'accent-foreground': 'var(--color-regolith-900)',

  success: 'var(--color-green-500)',
  'success-soft': 'oklch(0.70 0.17 150 / 0.16)',
  'success-foreground': 'var(--color-regolith-0)',
  warning: 'var(--color-amber-500)',
  'warning-soft': 'oklch(0.78 0.16 80 / 0.16)',
  'warning-foreground': 'var(--color-regolith-0)',
  danger: 'var(--color-red-500)',
  'danger-soft': 'oklch(0.64 0.21 25 / 0.16)',
  'danger-foreground': 'var(--color-bone)',
  /* The imported system has no separate "info" hue: UV *is* the signal colour.
   * `info` stays in the vocabulary because P03 already uses it. */
  info: 'var(--color-uv-500)',
  'info-soft': 'oklch(0.70 0.19 290 / 0.16)',
  'info-foreground': 'var(--color-regolith-0)',

  /* Event state machine (feature map §11, PDD §8.2). */
  'state-draft': 'var(--color-regolith-500)',
  'state-sent': 'var(--color-uv-400)',
  'state-partial': 'var(--color-amber-500)',
  'state-confirmed': 'var(--color-green-500)',
  'state-cancelled': 'var(--color-red-500)',
  'state-expired': 'var(--color-regolith-400)',

  /* Rock-Paper-Scissors (PDD §9). */
  'rps-rock': 'var(--color-ember-500)',
  'rps-paper': 'var(--color-regolith-800)',
  'rps-scissors': 'var(--color-uv-500)',
} as const;

const semanticLight = {
  canvas: 'var(--color-regolith-900)',
  chrome: 'var(--color-bone)',
  surface: 'var(--color-bone)',
  'surface-muted': 'var(--color-regolith-800)',
  'surface-sunken': 'var(--color-regolith-700)',
  overlay: 'oklch(0.17 0.014 45 / 0.55)',
  glass: 'oklch(0.99 0.004 70 / 0.55)',
  'glass-control': 'oklch(0.99 0.004 70 / 0.55)',
  'glass-border': 'oklch(0.55 0.014 45 / 0.24)',
  /* Owner, 2026-10-21 (ADR-012 §6, "Darker orange that sits well with the
   * text"): the light action colour is ember-700, so the plate is ember-700
   * at the same alpha and its outline one step darker (ember-500). */
  'glass-brand': 'oklch(0.50 0.17 38 / 0.85)',
  'glass-brand-border': 'oklch(0.70 0.19 42 / 0.7)',
  'glass-danger': 'oklch(0.55 0.21 25 / 0.95)',

  foreground: 'var(--color-regolith-50)',
  'foreground-muted': 'var(--color-regolith-400)',
  /* TASK-117v: regolith-500 is 3.14:1 over the stacked glows (4.55 on the
   * bare canvas), so `subtle` shares `muted`'s regolith-400. */
  'foreground-subtle': 'var(--color-regolith-400)',
  'foreground-inverse': 'var(--color-bone)',
  /* Owner, 2026-10-21: the darker orange for text too. There is no darker
   * ember, so hover keeps ember-700 and answers with the underline. */
  link: 'var(--color-ember-700)',
  'link-hover': 'var(--color-ember-700)',

  border: 'oklch(0 0 0 / 0.08)',
  'border-strong': 'oklch(0 0 0 / 0.14)',
  input: 'oklch(0 0 0 / 0.08)',
  ring: 'var(--color-uv-500)',

  /* Hover never lightens the plate under the bone label: it stays ember-700
   * (the button fills in and its rim brightens). */
  brand: 'var(--color-ember-700)',
  'brand-hover': 'var(--color-ember-700)',
  'brand-press': 'var(--color-ember-700)',
  'brand-soft': 'oklch(0.60 0.19 40 / 0.12)',
  'brand-foreground': 'var(--color-bone)',

  /* The same rule on the sibling accent (owner, 2026-10-21): uv-600 under a
   * bone label is 4.12:1 even solid, so the light UV is uv-700. */
  uv: 'var(--color-uv-700)',
  'uv-hover': 'var(--color-uv-700)',
  'uv-soft': 'oklch(0.60 0.19 289 / 0.12)',
  'uv-foreground': 'var(--color-bone)',

  accent: 'var(--color-regolith-800)',
  'accent-foreground': 'var(--color-regolith-50)',

  success: 'oklch(0.55 0.17 150)',
  'success-foreground': 'var(--color-bone)',
  warning: 'oklch(0.66 0.16 75)',
  'warning-foreground': 'var(--color-regolith-50)',
  danger: 'oklch(0.55 0.21 25)',
  'danger-foreground': 'var(--color-bone)',
  info: 'var(--color-uv-600)',
  'info-foreground': 'var(--color-bone)',

  'state-sent': 'var(--color-uv-600)',
  'state-partial': 'oklch(0.66 0.16 75)',
  'state-confirmed': 'oklch(0.55 0.17 150)',
  'state-cancelled': 'oklch(0.55 0.21 25)',

  'rps-paper': 'var(--color-regolith-300)',
} as const;

/* -------------------------------------------------------------------------
 * Typography (imported `tokens/typography.css`)
 * ---------------------------------------------------------------------- */

const font = {
  display: '"Sora", "Helvetica Neue", Arial, sans-serif',
  body: '"Manrope", "Helvetica Neue", Arial, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
} as const;

/**
 * The imported scale in px, kept for documentation and for `apps/mobile`,
 * which measures in density-independent pixels and has no root font size to
 * scale from. The CSS emits the `rem` column.
 */
const textScalePx = {
  '2xs': 10,
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 22,
  '2xl': 28,
  '3xl': 36,
  '4xl': 48,
  '5xl': 64,
  '6xl': 88,
} as const;

const leading = {
  tight: '1.05',
  snug: '1.2',
  normal: '1.5',
  relaxed: '1.65',
} as const;

const tracking = {
  display: '-0.03em',
  tight: '-0.015em',
  normal: '0',
  /** Uppercase mono labels — the "telemetry" voice. */
  label: '0.08em',
  /* The wordmark is set tighter than any running text: the monogram tile is
   * optically one glyph, and "JEIGER" reads as a lockup rather than a word. */
  wordmark: '-0.04em',
  monogram: '-0.06em',
} as const;

const weight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
  black: '800',
} as const;

/**
 * The imported composite roles (`--type-hero`, `--type-h1`, …). Emitted as
 * `@utility` classes so a component writes `class="type-h1"` instead of an
 * inline `font:` shorthand.
 */
const typeRoles = {
  hero: { weight: 'bold', size: '5xl', leading: 'tight', font: 'display', tracking: 'display' },
  h1: { weight: 'bold', size: '3xl', leading: 'tight', font: 'display', tracking: 'display' },
  h2: { weight: 'semibold', size: '2xl', leading: 'snug', font: 'display', tracking: 'display' },
  h3: { weight: 'semibold', size: 'xl', leading: 'snug', font: 'display', tracking: 'tight' },
  title: { weight: 'semibold', size: 'lg', leading: 'snug', font: 'display', tracking: 'tight' },
  body: { weight: 'regular', size: 'md', leading: 'normal', font: 'body', tracking: 'normal' },
  'body-sm': { weight: 'regular', size: 'sm', leading: 'normal', font: 'body', tracking: 'normal' },
  caption: { weight: 'medium', size: 'xs', leading: 'normal', font: 'body', tracking: 'normal' },
  label: { weight: 'medium', size: '2xs', leading: '1', font: 'mono', tracking: 'label' },
  mono: { weight: 'medium', size: 'sm', leading: 'normal', font: 'mono', tracking: 'normal' },
  price: { weight: 'semibold', size: 'md', leading: '1', font: 'mono', tracking: 'normal' },
  timer: { weight: 'semibold', size: '4xl', leading: '1', font: 'mono', tracking: 'normal' },
} as const;

/** `type-label` is the only role that also uppercases — the imported kit always
 * pairs `--type-label` with `text-transform: uppercase`. */
const uppercaseRoles = new Set<string>(['label']);

/* -------------------------------------------------------------------------
 * Space, radius, controls, layout (imported `tokens/spacing.css`)
 * ---------------------------------------------------------------------- */

/** 4px grid. `--spacing` is Tailwind's multiplier, so `p-4` is 16px. */
const spacingBase = '0.25rem';

const radius = {
  xs: '0.25rem',
  sm: '0.5rem',
  md: '0.75rem',
  lg: '1rem',
  xl: '1.5rem',
  '2xl': '2rem',
  pill: '999px',
} as const;

/** Radii are generous by intent: buttons are pills, cards are 16px. */
const radiusRoles = {
  card: 'lg',
  button: 'pill',
  input: 'md',
  sheet: 'xl',
  /* Liquid glass v3: a floating glass panel or bar is rounder than a card. */
  glass: 'xl',
} as const;

const control = {
  sm: '2rem',
  md: '2.5rem',
  lg: '3rem',
  xl: '3.5rem',
  /** WCAG 2.1 AA 2.5.5 target size; every icon-only control pads out to it. */
  'hit-target': '2.75rem',
} as const;

/** Emitted into Tailwind's `--container-*` namespace, so `max-w-app`, `w-sidebar`. */
const layout = {
  app: '1440px',
  sidebar: '248px',
  mobile: '390px',
} as const;

/* -------------------------------------------------------------------------
 * Depth, blur, 3D and motion (imported `tokens/effects.css`)
 * ---------------------------------------------------------------------- */

const shadowDark = {
  edge: 'inset 0 1px 0 oklch(1 0 0 / 0.06)',
  sm: '0 1px 2px oklch(0 0 0 / 0.35)',
  md: '0 6px 18px -6px oklch(0 0 0 / 0.45), 0 2px 6px oklch(0 0 0 / 0.25)',
  lg: '0 24px 48px -16px oklch(0 0 0 / 0.55), 0 8px 20px -8px oklch(0 0 0 / 0.35)',
  float: '0 40px 80px -24px oklch(0 0 0 / 0.6), 0 12px 32px -12px oklch(0 0 0 / 0.4)',
} as const;

const shadowLight = {
  edge: 'inset 0 1px 0 oklch(1 0 0 / 0.9)',
  sm: '0 1px 2px oklch(0.2 0.02 45 / 0.10)',
  md: '0 6px 18px -6px oklch(0.2 0.02 45 / 0.16), 0 2px 6px oklch(0.2 0.02 45 / 0.06)',
  lg: '0 24px 48px -16px oklch(0.2 0.02 45 / 0.22), 0 8px 20px -8px oklch(0.2 0.02 45 / 0.10)',
  float: '0 40px 80px -24px oklch(0.2 0.02 45 / 0.28), 0 12px 32px -12px oklch(0.2 0.02 45 / 0.12)',
} as const;

/** Theme-independent glows; the focus ring punches a hole in the page colour. */
const shadowStatic = {
  'glow-ember': '0 0 0 1px oklch(0.70 0.19 42 / 0.5), 0 0 32px -4px oklch(0.70 0.19 42 / 0.55)',
  'glow-uv': '0 0 0 1px oklch(0.70 0.19 290 / 0.5), 0 0 32px -4px oklch(0.70 0.19 290 / 0.55)',
  'ring-focus': '0 0 0 2px var(--color-canvas), 0 0 0 4px var(--color-ring)',
  /* Liquid glass v3: the glass primary and UV buttons' warm drop, the glow at
   * low strength and pushed down so it reads as depth, not a halo. */
  'glass-ember':
    '0 10px 28px -12px oklch(0.70 0.19 42 / 0.5), 0 2px 6px -2px oklch(0.60 0.19 40 / 0.3)',
  'glass-uv':
    '0 10px 28px -12px oklch(0.70 0.19 290 / 0.5), 0 2px 6px -2px oklch(0.60 0.19 289 / 0.3)',
} as const;

/**
 * Liquid glass v3 inner light (Tailwind's inset-shadow channel, so it composes
 * with a drop shadow and the focus ring). Three layers, none reaching a label:
 * a 1px top highlight just under the specular rim, a soft shade along the
 * bottom edge, and a faint glow from the edges tinted by the variant. Every
 * colour is a neutral or a shipped colour at an alpha.
 */
const insetShadowDark = {
  glass:
    'inset 0 3px 1px -1px oklch(0.99 0.004 70 / 0.12), inset 0 -5px 4px -5px oklch(0.10 0.012 45 / 0.45), inset 0 0 10px -6px oklch(0.99 0.004 70 / 0.06)',
  'glass-brand':
    'inset 0 3px 1px -1px oklch(0.82 0.13 45 / 0.55), inset 0 -5px 4px -5px oklch(0.60 0.19 40 / 0.5), inset 0 0 10px -6px oklch(0.82 0.13 45 / 0.35)',
  'glass-uv':
    'inset 0 3px 1px -1px oklch(0.82 0.12 292 / 0.55), inset 0 -5px 4px -5px oklch(0.60 0.19 289 / 0.5), inset 0 0 10px -6px oklch(0.82 0.12 292 / 0.35)',
} as const;

const insetShadowLight = {
  glass:
    'inset 0 3px 1px -1px oklch(0.99 0.004 70 / 0.95), inset 0 -5px 4px -5px oklch(0.55 0.014 45 / 0.16), inset 0 0 10px -6px oklch(0.76 0.17 43 / 0.08)',
  'glass-brand':
    'inset 0 3px 1px -1px oklch(0.82 0.13 45 / 0.6), inset 0 -5px 4px -5px oklch(0.50 0.17 38 / 0.45), inset 0 0 10px -6px oklch(0.82 0.13 45 / 0.3)',
  'glass-uv':
    'inset 0 3px 1px -1px oklch(0.82 0.12 292 / 0.6), inset 0 -5px 4px -5px oklch(0.50 0.17 288 / 0.45), inset 0 0 10px -6px oklch(0.82 0.12 292 / 0.3)',
} as const;

const blur = {
  /* Liquid glass v3: 25px, the largest radius expo-blur's Android intensity
   * (capped at 100, divided by 4) still matches exactly. */
  glass: '25px',
  overlay: '8px',
} as const;

const space3d = {
  perspective: '1100px',
  'tilt-max': '7deg',
  'lift-hover': '-4px',
  'press-scale': '0.97',
} as const;

const ease = {
  out: 'cubic-bezier(0.16, 1, 0.3, 1)',
  'in-out': 'cubic-bezier(0.65, 0, 0.35, 1)',
  spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
} as const;

const duration = {
  fast: '120ms',
  base: '220ms',
  slow: '420ms',
  cinematic: '900ms',
} as const;

const opacity = {
  disabled: '0.4',
  muted: '0.64',
} as const;

/** Imported `tokens/base.css` — the kit's shared keyframes. */
const keyframes = {
  'jg-fade-in': 'from { opacity: 0; } to { opacity: 1; }',
  'jg-fade-up':
    'from { opacity: 0; transform: translateY(0.5rem); } to { opacity: 1; transform: none; }',
  'jg-pulse': '0%, 100% { opacity: 1; } 50% { opacity: 0.45; }',
  'jg-spin': 'to { transform: rotate(360deg); }',
  'jg-scan': 'from { transform: translateY(-100%); } to { transform: translateY(100%); }',
  'jg-shake':
    '0%, 100% { transform: rotate(0); } 25% { transform: rotate(-14deg) translateY(-0.375rem); } 75% { transform: rotate(6deg); }',
  /* P102c · the four RPS victory animations (`RPS_VICTORY_ANIMATIONS`), played once. */
  'jg-victory-fall':
    'from { opacity: 0; transform: translateY(-2rem) rotate(0); } 15% { opacity: 1; } to { opacity: 0; transform: translateY(70dvh) rotate(540deg); }',
  'jg-victory-pop':
    'from { opacity: 0; transform: scale(0.2); } 40% { opacity: 1; } to { opacity: 0; transform: scale(1.6); }',
  'jg-victory-sweep':
    'from { opacity: 0; transform: translateX(-30%); } 50% { opacity: 0.8; } to { opacity: 0; transform: translateX(30%); }',
  'jg-victory-ring':
    'from { opacity: 0.9; transform: scale(0.1); } to { opacity: 0; transform: scale(2.4); }',
  /*
   * TASK-154 (PRD §12 q1251) · the arena's motion. A pick tile is drawn as a
   * line, snaps open into its slanted panel and settles; the arena opens like
   * a vault door around its lock. The hands are cartoon characters
   * (`RpsCharacter`): they breathe and blink, hop and laugh when hovered,
   * squash-pop and fling bits when chosen while the others doze, pump on
   * "rock, paper, scissors" and, after the shot, win proud or lose dizzy.
   */
  'jg-tile-build':
    '0% { opacity: 0; transform: scaleY(0.04) skewX(-10deg); } 40% { opacity: 1; transform: scaleY(0.04) skewX(-10deg); } 72% { transform: scaleY(1.06) skewX(-3deg); } 100% { opacity: 1; transform: none; }',
  'jg-char-breathe':
    '0%, 100% { transform: translateY(0) scale(1, 1); } 50% { transform: translateY(-2%) scale(1.025, 0.975); }',
  'jg-char-blink': '0%, 93%, 100% { transform: scaleY(1); } 96% { transform: scaleY(0.08); }',
  'jg-char-hop':
    '0% { transform: none; } 28% { transform: translateY(2.5%) scale(1.12, 0.86); } 58% { transform: translateY(-10%) scale(0.93, 1.09); } 80% { transform: translateY(0) scale(1.05, 0.95); } 100% { transform: none; }',
  'jg-char-bang':
    '0% { opacity: 0; transform: translateY(8%) scale(0.3) rotate(-20deg); } 100% { opacity: 1; transform: none; }',
  'jg-char-flex': 'from { transform: rotate(0); } to { transform: rotate(-9deg) translateY(-2%); }',
  'jg-char-wave': 'from { transform: rotate(-7deg); } to { transform: rotate(7deg); }',
  'jg-char-snip-a': 'from { transform: rotate(0); } to { transform: rotate(10deg); }',
  'jg-char-snip-b': 'from { transform: rotate(0); } to { transform: rotate(-10deg); }',
  'jg-char-pop':
    '0% { transform: none; } 18% { transform: translateY(4%) scale(1.24, 0.72); } 44% { transform: translateY(-17%) scale(0.86, 1.24) rotate(-4deg); } 66% { transform: translateY(0) scale(1.1, 0.92); } 100% { transform: scale(1.08); }',
  'jg-char-proud':
    '0%, 100% { transform: scale(1.08) translateY(0); } 50% { transform: scale(1.1, 1.06) translateY(-2.5%); }',
  'jg-char-doze': 'to { transform: translateY(4%) scale(0.9) rotate(-3deg); }',
  'jg-char-fly':
    '0% { opacity: 1; transform: translate(0, 0) scale(0.2) rotate(0); } 70% { opacity: 1; } 100% { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(1) rotate(var(--r)); }',
  'jg-char-pow':
    '0% { opacity: 0.9; transform: scale(0.2) rotate(-20deg); } 100% { opacity: 0; transform: scale(1.35) rotate(10deg); }',
  'jg-char-pump':
    'from { transform: translateY(0) rotate(0); } to { transform: translateY(-13%) rotate(-8deg); }',
  'jg-char-dizzy':
    '0% { transform: none; } 30% { transform: rotate(-10deg) translateX(-3%); } 60% { transform: rotate(8deg) translateX(2%); } 100% { transform: translateY(6%) scale(0.9) rotate(-4deg); }',
  'jg-door-left': 'from { transform: none; } to { transform: translateX(-101%); }',
  'jg-door-right': 'from { transform: none; } to { transform: translateX(101%); }',
  'jg-door-lock':
    '0% { opacity: 1; transform: rotate(0) scale(1); } 60% { opacity: 1; transform: rotate(-120deg) scale(1); } 100% { opacity: 0; transform: rotate(-120deg) scale(1.3); }',
} as const;

const animation = {
  /* A scrim has nowhere to travel from, so it fades without translating. */
  'fade-in': 'jg-fade-in var(--dur-base) var(--ease-out)',
  'fade-up': 'jg-fade-up var(--dur-base) var(--ease-out)',
  'pulse-soft': 'jg-pulse 1.6s var(--ease-in-out) infinite',
  spin: 'jg-spin 0.9s linear infinite',
  scan: 'jg-scan var(--dur-cinematic) var(--ease-in-out) infinite',
  shake: 'jg-shake var(--dur-slow) var(--ease-in-out)',
  'victory-fall': 'jg-victory-fall 2.4s var(--ease-in-out) both',
  'victory-pop': 'jg-victory-pop 1.2s var(--ease-out) both',
  'victory-sweep': 'jg-victory-sweep 2.4s var(--ease-in-out) both',
  'victory-ring': 'jg-victory-ring 1.6s var(--ease-out) both',
  /*
   * TASK-154. Durations and delays are the `--dur-*` tokens, so the reduced-
   * motion block below zeroes them and every one of these lands on its last
   * frame at once (WCAG 2.3.3); `@jeiger/ui` also stops the characters' loops
   * outright under reduced motion. Nothing here flashes.
   */
  'tile-build':
    'jg-tile-build calc(var(--dur-slow) * 1.25) var(--ease-out) calc(var(--jg-order, 0) * var(--dur-fast)) both',
  'char-breathe': 'jg-char-breathe calc(var(--dur-cinematic) * 2.9) var(--ease-in-out) infinite',
  'char-blink': 'jg-char-blink calc(var(--dur-slow) * 10) linear infinite',
  'char-hop': 'jg-char-hop calc(var(--dur-slow) * 1.67) var(--ease-spring) both',
  'char-bang': 'jg-char-bang calc(var(--dur-slow) * 1.43) var(--ease-spring) var(--dur-fast) both',
  'char-flex':
    'jg-char-flex calc(var(--dur-slow) * 1.2) var(--ease-in-out) var(--dur-base) 2 alternate',
  'char-wave': 'jg-char-wave var(--dur-slow) var(--ease-in-out) var(--dur-fast) 4 alternate',
  'char-snip-a': 'jg-char-snip-a var(--dur-base) var(--ease-in-out) var(--dur-fast) 6 alternate',
  'char-snip-b': 'jg-char-snip-b var(--dur-base) var(--ease-in-out) var(--dur-fast) 6 alternate',
  'char-pop': 'jg-char-pop calc(var(--dur-slow) * 1.8) var(--ease-spring) both',
  'char-proud':
    'jg-char-proud calc(var(--dur-cinematic) * 1.55) var(--ease-in-out) calc(var(--dur-slow) * 1.8) infinite',
  'char-doze': 'jg-char-doze calc(var(--dur-slow) * 1.2) var(--ease-out) both',
  'char-fly': 'jg-char-fly var(--dur-cinematic) var(--ease-out) var(--jg-delay, 0s) both',
  'char-pow': 'jg-char-pow calc(var(--dur-slow) * 1.3) var(--ease-out) both',
  'char-pump': 'jg-char-pump calc(var(--dur-slow) * 0.86) var(--ease-in-out) 4 alternate',
  'char-dizzy': 'jg-char-dizzy var(--dur-cinematic) var(--ease-in-out) both',
  'door-left': 'jg-door-left var(--dur-cinematic) var(--ease-in-out) var(--dur-slow) both',
  'door-right': 'jg-door-right var(--dur-cinematic) var(--ease-in-out) var(--dur-slow) both',
  'door-lock': 'jg-door-lock var(--dur-cinematic) var(--ease-in-out) both',
} as const;

/* -------------------------------------------------------------------------
 * Atmosphere (imported `tokens/colors.css`)
 * ---------------------------------------------------------------------- */

/* The canvas glows. TASK-117v (ADR-012 §6, "AA on glass") capped them at 60% of
 * their shipped alphas in the dark theme and 70% in the light one — same hues,
 * same ellipses — so that text over all three glows' peaks stacked at one point
 * still passes 4.5:1 on the page and in a glass panel. Shipped (TASK-117u4):
 * dark horizon 0.5 / 0.2, UV 0.42, low UV 0.24; light horizon 0.3, UV 0.24,
 * low UV 0.18. */
const gradientDark = {
  'horizon-glow':
    'radial-gradient(120% 80% at 50% 108%, oklch(0.70 0.19 42 / 0.3), oklch(0.60 0.19 40 / 0.12) 40%, transparent 72%)',
  'uv-glow': 'radial-gradient(80% 80% at 85% -15%, oklch(0.70 0.19 290 / 0.25), transparent 68%)',
  /* Glass v2: UV again at the left, half-way down, so a long page has colour
   * behind its glass across its whole height. */
  'uv-glow-low': 'radial-gradient(60% 55% at 0% 55%, oklch(0.70 0.19 290 / 0.14), transparent 70%)',
  /* The glass top sheen: neutral light from above, gone by 45%. Glass v2's;
   * the web draws the v3 lens below instead, the phone still reads this one. */
  'glass-sheen': 'linear-gradient(180deg, oklch(1 0 0 / 0.12), oklch(1 0 0 / 0) 45%)',
  /* Liquid glass v3 specular rim, drawn as a 1px ring: the theme's warm light
   * brightest at the top-left, fading along the sides, and a glint of the
   * variant's colour at the bottom-right. */
  'glass-rim':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.62) 0%, oklch(0.99 0.004 70 / 0.18) 24%, oklch(0.99 0.004 70 / 0.05) 52%, oklch(0.76 0.17 43 / 0.1) 76%, oklch(0.76 0.17 43 / 0.42) 100%)',
  'glass-rim-brand':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.62) 0%, oklch(0.82 0.13 45 / 0.4) 30%, oklch(0.82 0.13 45 / 0.22) 60%, oklch(0.82 0.13 45 / 0.75) 100%)',
  'glass-rim-uv':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.6) 0%, oklch(0.82 0.12 292 / 0.38) 30%, oklch(0.82 0.12 292 / 0.2) 60%, oklch(0.82 0.12 292 / 0.7) 100%)',
  'glass-rim-danger':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.5) 0%, oklch(0.64 0.21 25 / 0.45) 35%, oklch(0.64 0.21 25 / 0.3) 60%, oklch(0.64 0.21 25 / 0.85) 100%)',
  /* The lens: a curved highlight across the top, warm light, gone by half of
   * its box (a control draws it in its top 56%, so it ends above the label). */
  'glass-lens':
    'radial-gradient(72% 100% at 50% 0%, oklch(0.99 0.004 70 / 0.24), oklch(0.99 0.004 70 / 0.06) 15%, transparent 50%)',
  'glass-lens-press':
    'radial-gradient(72% 100% at 50% 0%, oklch(0.99 0.004 70 / 0.12), oklch(0.99 0.004 70 / 0.03) 15%, transparent 50%)',
} as const;

const gradientLight = {
  'horizon-glow':
    'radial-gradient(130% 70% at 50% 110%, oklch(0.76 0.17 43 / 0.21), transparent 64%)',
  'uv-glow': 'radial-gradient(70% 70% at 80% -10%, oklch(0.76 0.16 291 / 0.17), transparent 64%)',
  'uv-glow-low': 'radial-gradient(60% 55% at 0% 55%, oklch(0.76 0.16 291 / 0.13), transparent 70%)',
  'glass-sheen': 'linear-gradient(180deg, oklch(1 0 0 / 0.5), oklch(1 0 0 / 0) 45%)',
  'glass-rim':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.95) 0%, oklch(0.99 0.004 70 / 0.6) 24%, oklch(0.99 0.004 70 / 0.2) 52%, oklch(0.70 0.19 42 / 0.1) 76%, oklch(0.70 0.19 42 / 0.32) 100%)',
  'glass-rim-brand':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.72) 0%, oklch(0.82 0.13 45 / 0.45) 30%, oklch(0.82 0.13 45 / 0.25) 60%, oklch(0.76 0.17 43 / 0.85) 100%)',
  'glass-rim-uv':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.7) 0%, oklch(0.82 0.12 292 / 0.42) 30%, oklch(0.82 0.12 292 / 0.22) 60%, oklch(0.76 0.16 291 / 0.8) 100%)',
  'glass-rim-danger':
    'linear-gradient(150deg, oklch(0.99 0.004 70 / 0.65) 0%, oklch(0.64 0.21 25 / 0.45) 35%, oklch(0.64 0.21 25 / 0.3) 60%, oklch(0.64 0.21 25 / 0.85) 100%)',
  'glass-lens':
    'radial-gradient(72% 100% at 50% 0%, oklch(0.99 0.004 70 / 0.9), oklch(0.99 0.004 70 / 0.35) 15%, transparent 50%)',
  'glass-lens-press':
    'radial-gradient(72% 100% at 50% 0%, oklch(0.99 0.004 70 / 0.45), oklch(0.99 0.004 70 / 0.18) 15%, transparent 50%)',
} as const;

/** Fractal-noise film grain, inlined so no network request is needed. */
const grain =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.06 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/* -------------------------------------------------------------------------
 * Masonry and breakpoints
 * ---------------------------------------------------------------------- */

/**
 * The home feed (PDD §7, feature map §6).
 *
 * The imported system derives the column count from a minimum column width
 * rather than from a breakpoint ladder, so the feed reflows continuously. The
 * explicit `columns` ladder is the **admin-overridable default** — feature map
 * §6 lists "column/breakpoint config" under Super Admin (P23
 * `/admin/feed/rules`), but names no config key and gives no values, so
 * nothing is catalogued in `packages/contracts` (PRD §12 question 9). A
 * component reads these as props or CSS custom properties; none of them is
 * hard-coded into a layout rule.
 */
const masonry = {
  'col-min': '220px',
  gap: '1rem',
  'columns-sm': '2',
  'columns-md': '3',
  'columns-lg': '4',
  'columns-xl': '5',
} as const;

/** Tailwind's defaults, restated so this file is the only place they are read. */
const breakpoints = {
  sm: '40rem',
  md: '48rem',
  lg: '64rem',
  xl: '80rem',
  '2xl': '96rem',
} as const;

/* -------------------------------------------------------------------------
 * The brand-toned glass (TASK-117u4, TASK-107g)
 * ---------------------------------------------------------------------- */

/**
 * The glass painted in the **action colour** — the primary button's plate,
 * outline, specular rim, inner light and warm drop — on a white-label
 * storefront. The values above are the core look and are emitted unchanged
 * (the phone, the contrast evidence and the guard test read them as data);
 * without this every brand's primary button showed JEIGER ember, because the
 * plate stopped being `bg-brand` at Glass v2.
 *
 * - **The plate and its outline** (`brandPlates`) read the brand's own
 *   colours before the theme's: `--color-glass-brand:
 *   var(--jeiger-glass-brand, var(--jeiger-brand, var(--jg-glass-brand)))`.
 *   A brand's `brand` paints the plate itself, opaque, exactly as it painted
 *   the solid button before glass; with no override the chain ends at the
 *   theme's value, so the core is the same declaration it always resolved to.
 * - **The rim, the inner light and the drop** (`brandToned`) are tones at an
 *   alpha, so on a storefront (`<html data-brand>`, `apps/web`'s root
 *   layout) each **ember step** in them is written as that step mixed with
 *   `transparent` at the token's own alpha, read through the brand first:
 *   `oklch(0.82 0.13 45 / 0.4)` (ember-300) becomes `color-mix(in oklab,
 *   var(--jeiger-brand, var(--color-ember-300)) 40%, transparent)`. Mixing
 *   with `transparent` keeps the colour and scales the alpha (CSS Color 5
 *   interpolates premultiplied), so a storefront with no colours of its own
 *   draws the core's tones. The neutral stops (the bone light) stay. Outside
 *   a storefront none of this is emitted.
 *
 * `packages/ui-native`'s `brandTheme` applies the same two rules.
 */
const brandPlates = {
  'glass-brand': ['brand'],
  'glass-brand-border': ['brand-hover', 'brand'],
} as const satisfies Partial<Record<keyof typeof semanticDark, readonly string[]>>;

const brandToned = {
  insetShadow: ['glass-brand'],
  gradient: ['glass-rim-brand'],
  shadowStatic: ['glass-ember'],
} as const;

const emberStepByLch: ReadonlyMap<string, PaletteToken> = new Map(
  (Object.entries(palette) as [PaletteToken, string][])
    .filter(([name]) => name.startsWith('ember-'))
    .map(([name, value]) => [value.replace(/^oklch\(|\)$/g, ''), name]),
);

/** The ember step a token colour is (its exact L C H, at any alpha), or `undefined`. */
export function brandToneStep(oklch: string): PaletteToken | undefined {
  const match = /^oklch\(([\d.]+ [\d.]+ [\d.]+)(?: \/ [\d.]+)?\)$/.exec(oklch.trim());
  return match ? emberStepByLch.get(match[1] as string) : undefined;
}

/** A brand-toned token value as the stylesheet writes it (see `brandToned`). */
export function brandToneCss(value: string): string {
  return value.replace(/oklch\([\d.]+ [\d.]+ [\d.]+ \/ ([\d.]+)\)/g, (colour, alpha: string) => {
    const step = brandToneStep(colour);
    if (step === undefined) return colour;
    const percent = Number((Number(alpha) * 100).toFixed(4));
    return `color-mix(in oklab, var(--jeiger-brand, var(--color-${step})) ${percent}%, transparent)`;
  });
}

/** The brand-toned values of one token family, as a storefront's block writes them. */
function toned(
  values: Readonly<Record<string, string>>,
  keys: readonly string[],
  prefix: string,
): string[] {
  return keys.map((name) => `--${prefix}${name}: ${brandToneCss(values[name] as string)};`);
}

/* -------------------------------------------------------------------------
 * The exported token tree
 * ---------------------------------------------------------------------- */

export const jeigerTokens = {
  palette,
  semantic: { dark: semanticDark, light: semanticLight },
  font,
  textScalePx,
  leading,
  tracking,
  weight,
  typeRoles,
  spacingBase,
  radius,
  radiusRoles,
  control,
  layout,
  shadow: { dark: shadowDark, light: shadowLight, static: shadowStatic },
  insetShadow: { dark: insetShadowDark, light: insetShadowLight },
  blur,
  space3d,
  ease,
  duration,
  opacity,
  keyframes,
  animation,
  gradient: { dark: gradientDark, light: gradientLight },
  brandPlates,
  brandToned,
  grain,
  masonry,
  breakpoints,
} as const;

export type JeigerTokens = typeof jeigerTokens;
/** Every semantic colour name — `bg-<name>`, `text-<name>`, `border-<name>`. */
export type ColorToken = keyof typeof semanticDark;
export type PaletteToken = keyof typeof palette;
export type TypeRole = keyof typeof typeRoles;
export type TextSize = keyof typeof textScalePx;
export type RadiusToken = keyof typeof radius;
export type MasonryToken = keyof typeof masonry;

/** The imported px scale converted to the rem values the CSS emits. */
export function remFromPx(px: number): string {
  return `${px / 16}rem`;
}

/* -------------------------------------------------------------------------
 * CSS emission
 * ---------------------------------------------------------------------- */

const INDENT = '  ';

function block(selector: string, declarations: readonly string[], indent = ''): string {
  return [
    `${indent}${selector} {`,
    // An empty entry is a blank separator line, and a blank line carrying
    // indentation is trailing whitespace that Prettier would reformat — which
    // would then fail the generated-file drift test on the next run.
    ...declarations.map((d) => (d === '' ? '' : `${indent}${INDENT}${d}`)),
    `${indent}}`,
  ].join('\n');
}

function decls(entries: Readonly<Record<string, string>>, prefix: string): string[] {
  return Object.entries(entries).map(([name, value]) => `--${prefix}${name}: ${value};`);
}

/**
 * The semantic colours a *theme* owns, written as `--jg-*`. `emitThemeVars`
 * produces one such block per theme; `emitThemeBridge` produces the single
 * `@theme` mapping that routes `--color-*` through the admin override.
 */
function emitThemeVars(
  scheme: Readonly<Record<string, string>>,
  shadows: Readonly<Record<string, string>>,
  insetShadows: Readonly<Record<string, string>>,
  gradients: Readonly<Record<string, string>>,
  colorScheme: 'dark' | 'light',
): string[] {
  return [
    ...decls(scheme, 'jg-'),
    ...decls(shadows, 'jg-shadow-'),
    ...decls(insetShadows, 'jg-inset-shadow-'),
    ...decls(gradients, 'jg-gradient-'),
    `color-scheme: ${colorScheme};`,
  ];
}

function emitTypeUtilities(): string {
  return Object.entries(typeRoles)
    .map(([role, spec]) => {
      const size = `var(--text-${spec.size})`;
      const lead = spec.leading === '1' ? '1' : `var(--leading-${spec.leading})`;
      const body = [
        `font: var(--font-weight-${spec.weight}) ${size} / ${lead} var(--font-${spec.font});`,
        `letter-spacing: var(--tracking-${spec.tracking});`,
        ...(uppercaseRoles.has(role) ? ['text-transform: uppercase;'] : []),
      ];
      return block(`@utility type-${role}`, body);
    })
    .join('\n\n');
}

/**
 * Build `tailwind/preset.css`.
 *
 * Emission is deterministic — same tokens in, byte-identical CSS out — because
 * `test/tailwind.preset.test.ts` compares the committed file against this
 * function's output to catch a hand-edit of the generated stylesheet.
 */
export function buildPresetCss(): string {
  const paletteDecls = Object.entries(palette).map(
    ([name, value]) => `--color-${name}: var(--jeiger-${name}, ${value});`,
  );

  const semanticDecls = Object.keys(semanticDark).map((name) => {
    // A brand plate reads the brand's own colours before the theme's (`brandPlates`).
    const chain = (brandPlates[name as keyof typeof brandPlates] ?? []).reduceRight(
      (fallback: string, token: string) => `var(--jeiger-${token}, ${fallback})`,
      `var(--jg-${name})`,
    );
    return `--color-${name}: var(--jeiger-${name}, ${chain});`;
  });

  const fontDecls = Object.entries(font).map(
    ([name, value]) => `--font-${name}: var(--jeiger-font-${name}, ${value});`,
  );

  /* Tailwind ships a line-height alongside each default `--text-*`. Setting the
   * companion to `initial` removes it, so `text-lg` sets size only and leading
   * stays an explicit decision — which is how the imported composite roles pair
   * size with leading. */
  const textDecls = Object.entries(textScalePx).flatMap(([name, px]) => [
    `--text-${name}: ${remFromPx(px)};`,
    `--text-${name}--line-height: initial;`,
  ]);

  const radiusDecls = [
    ...Object.entries(radius).map(([name, value]) => `--radius-${name}: ${value};`),
    ...Object.entries(radiusRoles).map(
      ([role, base]) => `--radius-${role}: var(--jeiger-radius-${role}, var(--radius-${base}));`,
    ),
  ];

  const shadowDecls = [
    ...Object.keys(shadowDark)
      .filter((name) => name !== 'edge')
      .map((name) => `--shadow-${name}: var(--jg-shadow-${name});`),
    /* The edge light is an inset, so it belongs to Tailwind's inset-shadow
     * channel — that is what lets `inset-shadow-edge shadow-md` compose into a
     * single box-shadow instead of the second utility replacing the first. */
    '--inset-shadow-edge: var(--jg-shadow-edge);',
    ...Object.keys(insetShadowDark).map(
      (name) => `--inset-shadow-${name}: var(--jg-inset-shadow-${name});`,
    ),
    /* A drop a storefront re-tones (`brandToned`) goes through `--jg-shadow-*`,
     * which the storefront block can reassign; the rest are written in place. */
    ...Object.entries(shadowStatic).map(([name, value]) =>
      (brandToned.shadowStatic as readonly string[]).includes(name)
        ? `--shadow-${name}: var(--jg-shadow-${name});`
        : `--shadow-${name}: ${value};`,
    ),
  ];

  const sections: string[] = [];

  sections.push(
    [
      '/*',
      ' * JEIGER Tailwind preset — GENERATED FILE, DO NOT EDIT.',
      ' *',
      ' * Source of truth: packages/config/src/tailwind-preset.ts',
      ' * Regenerate with: pnpm --filter @jeiger/config build',
      ' *',
      ' * Imported from Claude Design project 411fa410-99a3-4930-866b-3f80064b90e5',
      ' * by P04b · TASK-004b. `test/tailwind.preset.test.ts` fails if this file',
      ' * and `buildPresetCss()` disagree.',
      ' *',
      " * Consume it from an app's global stylesheet:",
      ' *',
      " *   @import 'tailwindcss';",
      " *   @import '@jeiger/config/tailwind/preset.css';",
      " *   @import '@jeiger/ui/styles.css';",
      ' */',
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Fonts ----------------------------------------------------------------',
      ' * Sora (display) · Manrope (body) · JetBrains Mono (telemetry labels, prices,',
      ' * timers). The families are declared below as `--font-*`; loading the faces',
      " * is the *app's* job, not this preset's, for two reasons:",
      ' *',
      " * 1. A nested `@import url(…)` would land after Tailwind's own rules in the",
      ' *    compiled sheet, where CSS ordering makes it invalid and it is dropped.',
      ' * 2. Pulling faces from fonts.gstatic.com at render time is a third-party',
      ' *    request on every page view and a hole in the CSP. `next/font` self-hosts',
      ' *    them instead, with no layout shift and no external origin.',
      ' *',
      ' * apps/{web,business,admin}: `next/font/local` (packages/ui/fonts) → assign to `--jeiger-font-*`.',
      ' * packages/ui Storybook: `.storybook/preview-head.html`.',
      ' * apps/mobile: `expo-font`, reading the families from @jeiger/ui tokens.',
      ' */',
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Tailwind theme -------------------------------------------------------',
      ' * Every token routes through two custom properties:',
      ' *',
      ' *   --color-surface: var(--jeiger-surface, var(--jg-surface));',
      ' *                        ^ Super Admin override   ^ design theme value',
      ' *',
      ' * `--jeiger-*` is written by Central Settings (feature map §38) and sits',
      ' * outside the theme blocks, so an override survives a light/dark flip.',
      ' */',
      block('@theme', [
        '/* Base palette — theme-independent ramps. */',
        ...paletteDecls,
        '',
        '/* Semantic colour — resolved per theme below. */',
        ...semanticDecls,
        '',
        '/* Type. */',
        ...fontDecls,
        `--default-font-family: var(--font-body);`,
        `--default-mono-font-family: var(--font-mono);`,
        ...textDecls,
        ...decls(leading, 'leading-'),
        ...decls(tracking, 'tracking-'),
        ...decls(weight, 'font-weight-'),
        '',
        "/* 4px grid: `p-4` is 16px. rem rather than px so the reader's browser",
        ' * font size still scales the layout (WCAG 2.1 AA, 1.4.4). */',
        `--spacing: ${spacingBase};`,
        '',
        '/* Radius — buttons are pills, cards are 16px. */',
        ...radiusDecls,
        '',
        '/* Layout widths: `max-w-app`, `w-sidebar`, `w-mobile`. */',
        ...decls(layout, 'container-'),
        '',
        '/* Depth. */',
        ...shadowDecls,
        ...decls(blur, 'blur-'),
        '',
        '/* Motion. */',
        ...decls(ease, 'ease-'),
        `--default-transition-duration: var(--dur-base);`,
        `--default-transition-timing-function: var(--ease-out);`,
        `--perspective-scene: ${space3d.perspective};`,
        ...decls(animation, 'animate-'),
        '',
        '/* Breakpoints. */',
        ...decls(breakpoints, 'breakpoint-'),
      ]),
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Values no utility references ----------------------------------------',
      ' * `static` because Tailwind tree-shakes an ordinary @theme variable that no',
      ' * utility names, and these are read through var() — `duration-(--dur-base)`,',
      ' * `h-(--control-md)`, `bg-(image:--gradient-uv-glow)` — rather than through a',
      ' * utility namespace of their own.',
      ' */',
      block('@theme static', [
        '/* Durations. Tailwind has no duration namespace: `duration-(--dur-base)`. */',
        ...decls(duration, 'dur-'),
        '',
        '/* Control heights and the WCAG target size. */',
        ...decls(control, 'control-'),
        '',
        '/* 3D card tilt (masonry product card). */',
        `--tilt-max: ${space3d['tilt-max']};`,
        `--lift-hover: ${space3d['lift-hover']};`,
        `--press-scale: ${space3d['press-scale']};`,
        '',
        '/* Atmosphere. */',
        ...Object.keys(gradientDark).map(
          (name) => `--gradient-${name}: var(--jg-gradient-${name});`,
        ),
        `--texture-grain: ${grain};`,
        '',
        '/* State opacity. */',
        ...decls(opacity, 'opacity-'),
        '',
        '/* Masonry (PDD §7). Column counts are admin-overridable defaults, not',
        ' * layout constants — see tokens.ts in @jeiger/ui and PRD §12 q9. */',
        ...decls(masonry, 'masonry-'),
      ]),
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Composite type roles -------------------------------------------------',
      ' * The imported system pairs weight, size, leading, family and tracking as',
      ' * one decision. These are that pairing as utilities, so a component writes',
      ' * `class="type-h1"` and never an inline `font:` shorthand.',
      ' */',
      emitTypeUtilities(),
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Theme: dark is the default ------------------------------------------- */',
      block(':root', [
        ...emitThemeVars(semanticDark, shadowDark, insetShadowDark, gradientDark, 'dark'),
        ...brandToned.shadowStatic.map((name) => `--jg-shadow-${name}: ${shadowStatic[name]};`),
      ]),
    ].join('\n'),
  );

  const lightVars = emitThemeVars(
    semanticLight,
    shadowLight,
    insetShadowLight,
    gradientLight,
    'light',
  );
  sections.push(
    [
      '/* --- Theme: light ---------------------------------------------------------',
      ' * Only what changes is restated, exactly as the imported system does: the',
      ' * soft state washes, `state-draft` and `state-expired` keep their dark',
      ' * values by design.',
      ' *',
      ' * Both the OS preference and an explicit `data-theme` are honoured, and',
      ' * `data-theme="dark"` must win over an OS light preference — hence `:not()`.',
      ' */',
      '@media (prefers-color-scheme: light) {',
      block(":root:not([data-theme='dark'])", lightVars, INDENT),
      '}',
      '',
      block(":root[data-theme='light']", lightVars),
    ].join('\n'),
  );

  const storefront = (theme: 'dark' | 'light') => [
    ...toned(
      theme === 'dark' ? insetShadowDark : insetShadowLight,
      brandToned.insetShadow,
      'jg-inset-shadow-',
    ),
    ...toned(theme === 'dark' ? gradientDark : gradientLight, brandToned.gradient, 'jg-gradient-'),
    ...(theme === 'dark' ? toned(shadowStatic, brandToned.shadowStatic, 'jg-shadow-') : []),
  ];
  sections.push(
    [
      '/* --- A white-label storefront (TASK-117u4, TASK-107g) ---------------------',
      " * `apps/web` marks a brand's domain `<html data-brand>` and writes its",
      ' * `site.brand_colors` as `--jeiger-*` beside it. The brand plates read',
      ' * those in the `@theme` bridge above; these are the tones drawn at an',
      ' * alpha — the rim, the inner light, the drop — with each ember step read',
      ' * through `--jeiger-brand` first (`brandToned`). Nowhere else matches.',
      ' */',
      block(':root[data-brand]', storefront('dark')),
      '',
      '@media (prefers-color-scheme: light) {',
      block(":root[data-brand]:not([data-theme='dark'])", storefront('light'), INDENT),
      '}',
      '',
      block(":root[data-brand][data-theme='light']", storefront('light')),
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Keyframes ------------------------------------------------------------ */',
      Object.entries(keyframes)
        .map(([name, body]) => `@keyframes ${name} {\n${INDENT}${body}\n}`)
        .join('\n\n'),
    ].join('\n'),
  );

  sections.push(
    [
      '/* --- Reduced motion -------------------------------------------------------',
      ' * WCAG 2.1 AA, 2.3.3. Collapsing the duration tokens and the tilt at the',
      ' * source disarms every transition and 3D hover in the system at once,',
      ' * without each component having to remember a `motion-reduce:` variant.',
      ' */',
      '@media (prefers-reduced-motion: reduce) {',
      block(
        ':root',
        [
          ...Object.keys(duration).map((name) => `--dur-${name}: 0ms;`),
          '--tilt-max: 0deg;',
          '--lift-hover: 0px;',
          '--press-scale: 1;',
        ],
        INDENT,
      ),
      '}',
    ].join('\n'),
  );

  return `${sections.join('\n\n')}\n`;
}
