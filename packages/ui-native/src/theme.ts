/**
 * The JEIGER theme for React Native — **derived**, never transcribed.
 *
 * Every colour, size, radius and duration in this file is computed from
 * `jeigerTokens` in `@jeiger/config/tailwind-preset`, the same object the web
 * Tailwind preset is generated from. There is no second copy of a value here,
 * so web and native cannot drift: change a token once and both platforms move.
 *
 * ## Why this file exists at all
 *
 * The web consumes the tokens as CSS. React Native cannot: a style takes a
 * number or an sRGB string, has no `oklch()`, no `rem`, no `var()`, no
 * `box-shadow`. So this module performs three translations — colour space,
 * units, and shadow model — and nothing else.
 *
 * ## The imported kit's `theme.ts` is not this file
 *
 * `docs/design/Jeiger.zip` shipped a hand-written theme with 25 hand-converted
 * hex values. Measured against Chrome's own rasteriser they are wrong by up to
 * 48/255 per channel (`ember-600` blue `0x00` vs the kit's `0x22`), and its type
 * scale had drifted too (`hero` 48 vs the web's 64). Deriving is what makes
 * that class of error impossible rather than something review has to catch.
 *
 * ## Naming
 *
 * Semantic names are the **web's**, camelCased: `surface`, `foregroundMuted`,
 * `brand`, `stateConfirmed`. The kit used a second vocabulary (`bg2`, `text2`,
 * `accent`); `DESIGN.md` carries the mapping table for anyone arriving from it.
 */

import { oklchToCss, oklchToHex, type ColorToken, jeigerTokens } from '@jeiger/config';
import { Platform } from 'react-native';

/* -------------------------------------------------------------------------
 * Units
 * ---------------------------------------------------------------------- */

/** The root font size every `rem` in the token file is relative to. */
const ROOT_FONT_PX = 16;

/** `'1rem'` → `16`, `'999px'` → `999`, `'2'` → `2`. */
function toPx(value: string): number {
  const numeric = Number.parseFloat(value);
  if (value.endsWith('rem')) return numeric * ROOT_FONT_PX;
  return numeric;
}

/* -------------------------------------------------------------------------
 * Palette — the oklch ramps, converted once
 * ---------------------------------------------------------------------- */

type PaletteKey = keyof typeof jeigerTokens.palette;

/**
 * `{ 'ember-500': 'oklch(…)' }` → `{ ember500: '#FB6C2B' }`.
 *
 * Keys lose the hyphen so a style can write `palette.ember500` without a
 * bracket lookup.
 */
function camel(key: string): string {
  return key.replaceAll(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

export const palette = Object.fromEntries(
  Object.entries(jeigerTokens.palette).map(([key, value]) => [camel(key), oklchToHex(value)]),
) as { [K in PaletteKey as Camel<K>]: string };

/** `'ember-500'` → `'ember500'`, at the type level. */
type Camel<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}${Capitalize<Camel<Tail>>}`
  : S;

/* -------------------------------------------------------------------------
 * Semantic colour
 * ---------------------------------------------------------------------- */

export type ThemeName = 'dark' | 'light';

/** Every semantic colour name, camelCased from the web token names. */
export type ColorName = Camel<ColorToken>;
export type Colors = Readonly<Record<ColorName, string>>;

/**
 * A semantic token is either a reference to a palette entry —
 * `var(--color-ember-500)` — or a literal `oklch()`, usually a translucent
 * wash. Both resolve to something React Native accepts.
 */
function resolveToken(value: string, paletteHex: Readonly<Record<string, string>> = {}): string {
  const reference = /^var\(--color-([a-z0-9-]+)\)$/.exec(value.trim());
  if (reference) {
    const name = reference[1] as PaletteKey;
    // A brand's palette override (`brandTheme`), the web's `--jeiger-<ramp>`.
    const brand = paletteHex[name];
    if (brand !== undefined) return brand;
    const resolved = jeigerTokens.palette[name];
    if (resolved === undefined) {
      throw new Error(`semantic token references an unknown palette entry: ${value}`);
    }
    return oklchToHex(resolved);
  }
  return oklchToCss(value);
}

/**
 * Platform differences, declared rather than discovered.
 *
 * `test/token-sync.test.ts` asserts that web and native agree on **every**
 * token except the entries below, so a difference that is not written here is
 * a bug rather than a decision.
 */
export const PLATFORM_OVERRIDES = {
  /**
   * The glass surfaces are more opaque than on the web.
   *
   * The web pairs `--color-glass` with `backdrop-filter: blur(18px)`, which is
   * most of what makes a 0.62-alpha panel readable. React Native has no
   * backdrop filter; without `expo-blur` there is nothing blurring behind the
   * panel, so the same alpha leaves body text sitting on raw content. Raising
   * it is the minimum that keeps the surface legible (WCAG 1.4.3).
   *
   * An app that wraps these surfaces in `expo-blur`'s `BlurView` can pass the
   * web alpha back in; the token stays the default, not a constant.
   */
  glass: { dark: 0.82, light: 0.86 },
} as const;

function buildColors(name: ThemeName, paletteHex: Readonly<Record<string, string>> = {}): Colors {
  const merged = {
    ...jeigerTokens.semantic.dark,
    ...(name === 'light' ? jeigerTokens.semantic.light : {}),
  };

  const entries = Object.entries(merged).map(([token, value]) => {
    const resolved = resolveToken(value, paletteHex);
    if (token === 'glass') {
      // Re-alpha the resolved colour to the declared platform value.
      const opaque = resolved.startsWith('rgba')
        ? resolved.replace(/,\s*[\d.]+\)$/, ')').replace('rgba', 'rgb')
        : resolved;
      return [camel(token), withAlpha(opaque, PLATFORM_OVERRIDES.glass[name])];
    }
    return [camel(token), resolved];
  });

  return Object.freeze(Object.fromEntries(entries)) as Colors;
}

/** `#201C19` or `rgb(32, 28, 25)` → `rgba(32, 28, 25, α)`. */
function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('rgb(')) {
    return color.replace('rgb(', 'rgba(').replace(')', `, ${alpha})`);
  }
  const value = Number.parseInt(color.slice(1), 16);
  // eslint-disable-next-line no-bitwise -- the standard way to split a packed hex triplet.
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

export const colors = {
  dark: buildColors('dark'),
  light: buildColors('light'),
} as const;

/* -------------------------------------------------------------------------
 * Typography
 * ---------------------------------------------------------------------- */

/**
 * `@expo-google-fonts` family names, keyed the way the tokens are.
 *
 * Load them with `useFonts` before rendering — a missing family silently falls
 * back to the system face, which is the most common way a native design system
 * looks subtly wrong. `REQUIRED_FONTS` lists exactly the faces the type roles
 * reference, so an app cannot load half of them.
 */
export const fonts = {
  display: {
    regular: 'Sora_400Regular',
    medium: 'Sora_500Medium',
    semibold: 'Sora_600SemiBold',
    bold: 'Sora_700Bold',
    black: 'Sora_800ExtraBold',
  },
  body: {
    regular: 'Manrope_400Regular',
    medium: 'Manrope_500Medium',
    semibold: 'Manrope_600SemiBold',
    bold: 'Manrope_700Bold',
    // Manrope's 800 is an ExtraBold; the display face carries the black weight.
    black: 'Manrope_800ExtraBold',
  },
  mono: {
    regular: 'JetBrainsMono_400Regular',
    medium: 'JetBrainsMono_500Medium',
    semibold: 'JetBrainsMono_600SemiBold',
    bold: 'JetBrainsMono_700Bold',
    black: 'JetBrainsMono_800ExtraBold',
  },
} as const;

export type FontFamilyGroup = keyof typeof fonts;
export type FontWeightName = keyof typeof fonts.display;

/** The font size scale, in points, from the web's px scale. */
export const fontSize = Object.fromEntries(
  Object.entries(jeigerTokens.textScalePx).map(([name, px]) => [name, px]),
) as { [K in keyof typeof jeigerTokens.textScalePx]: number };

export interface TypeRoleStyle {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  textTransform?: 'uppercase';
}

/** `-0.03em` at 36pt → `-1.08`. React Native measures tracking in points. */
function trackingToPoints(tracking: string, size: number): number {
  const em = Number.parseFloat(tracking);
  return Number.isNaN(em) ? 0 : Number((em * size).toFixed(2));
}

/** The one role the web also uppercases — the mono "telemetry" label. */
const UPPERCASE_ROLES = new Set<string>(['label']);

function buildType(): Readonly<Record<TypeRoleName, TypeRoleStyle>> {
  const entries = Object.entries(jeigerTokens.typeRoles).map(([role, spec]) => {
    // `body-sm` → `bodySm`, so a style reads `t.type.bodySm` rather than a
    // bracket lookup — the same camelCasing the colour names get.
    const size = jeigerTokens.textScalePx[spec.size];
    const leading =
      spec.leading === '1' ? 1 : Number.parseFloat(jeigerTokens.leading[spec.leading as 'tight']);

    const style: TypeRoleStyle = {
      fontFamily: fonts[spec.font][spec.weight],
      fontSize: size,
      // Rounded: fractional line heights make text jitter between rows on Android.
      lineHeight: Math.round(size * leading),
      letterSpacing: trackingToPoints(jeigerTokens.tracking[spec.tracking as 'normal'], size),
      ...(UPPERCASE_ROLES.has(role) ? { textTransform: 'uppercase' as const } : {}),
    };
    return [camel(role), style];
  });

  return Object.freeze(Object.fromEntries(entries)) as Readonly<
    Record<TypeRoleName, TypeRoleStyle>
  >;
}

export type TypeRoleName = Camel<keyof typeof jeigerTokens.typeRoles>;
export const type = buildType();

/** Exactly the faces the type roles reference, plus the wordmark's black. */
export const REQUIRED_FONTS: readonly string[] = Object.freeze([
  ...new Set([...Object.values(type).map((role) => role.fontFamily), fonts.display.black]),
]);

/* -------------------------------------------------------------------------
 * Space, radius, controls
 * ---------------------------------------------------------------------- */

/**
 * The 4pt grid, indexed the way Tailwind indexes it: `space[4]` is 16pt.
 *
 * Every whole step to 12 plus the larger jumps, because the web side can ask
 * Tailwind for any multiplier (`p-7` is legal there) and a native component
 * that needed 28pt would otherwise reach for a literal.
 */
const SPACE_STEPS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24] as const;
const spacingUnit = toPx(jeigerTokens.spacingBase);

export const space = Object.freeze(
  Object.fromEntries(SPACE_STEPS.map((step) => [step, step * spacingUnit])),
) as Readonly<Record<(typeof SPACE_STEPS)[number], number>>;

export const radius = Object.freeze({
  ...(Object.fromEntries(
    Object.entries(jeigerTokens.radius).map(([name, value]) => [camel(name), toPx(value)]),
  ) as Record<Camel<keyof typeof jeigerTokens.radius>, number>),
  ...(Object.fromEntries(
    Object.entries(jeigerTokens.radiusRoles).map(([role, base]) => [
      role,
      toPx(jeigerTokens.radius[base]),
    ]),
  ) as Record<keyof typeof jeigerTokens.radiusRoles, number>),
});

export const control = Object.freeze(
  Object.fromEntries(
    Object.entries(jeigerTokens.control).map(([name, value]) => [camel(name), toPx(value)]),
  ) as Record<Camel<keyof typeof jeigerTokens.control>, number>,
);

/**
 * The home feed's layout (PDD §7, feature map §6).
 *
 * `columns` is the phone default from the shared ladder, not a constant:
 * `MasonryFeed` takes it as a prop so P23 `/admin/feed/rules` can supply a
 * configured value without a change here — the same contract `MasonryGrid`
 * honours on the web.
 */
export const masonry = Object.freeze({
  columns: Number(jeigerTokens.masonry['columns-sm']),
  gap: toPx(jeigerTokens.masonry.gap),
  colMin: toPx(jeigerTokens.masonry['col-min']),
});

/* -------------------------------------------------------------------------
 * Depth — the one thing that cannot be derived
 * ---------------------------------------------------------------------- */

export interface Shadow {
  shadowColor: string;
  shadowOffset: { width: number; height: number };
  shadowRadius: number;
  shadowOpacity: number;
  elevation: number;
}

/**
 * iOS `shadow*` plus Android `elevation`.
 *
 * A CSS `box-shadow` string cannot be translated into either — the web ladder
 * composes several shadows per step and an inset edge light, and React Native
 * supports one shadow with no inset. So this ladder is a platform expression of
 * the same *intent* (a soft ambient shadow, deepening by step), and it is
 * declared in `PLATFORM_OVERRIDES`' spirit rather than derived. Its colours do
 * come from tokens.
 */
function shadow(
  height: number,
  blur: number,
  opacity: number,
  elevation: number,
  color: string,
): Shadow {
  return {
    shadowColor: color,
    shadowOffset: { width: 0, height },
    shadowRadius: blur,
    shadowOpacity: opacity,
    elevation,
  };
}

const SHADOW_BLACK = '#000000';
/** Light-theme shadows are tinted with the neutral ramp, never neutral grey. */
const SHADOW_TINT = palette.regolith200;

export const shadows = {
  dark: Object.freeze({
    sm: shadow(1, 2, 0.35, 1, SHADOW_BLACK),
    md: shadow(6, 12, 0.45, 4, SHADOW_BLACK),
    lg: shadow(16, 28, 0.55, 10, SHADOW_BLACK),
    float: shadow(28, 48, 0.6, 18, SHADOW_BLACK),
    glowEmber: shadow(0, 20, 0.6, 8, colors.dark.brand),
    glowUv: shadow(0, 20, 0.6, 8, colors.dark.uv),
  }),
  light: Object.freeze({
    sm: shadow(1, 2, 0.1, 1, SHADOW_TINT),
    md: shadow(6, 12, 0.16, 4, SHADOW_TINT),
    lg: shadow(16, 28, 0.22, 10, SHADOW_TINT),
    float: shadow(28, 48, 0.28, 18, SHADOW_TINT),
    glowEmber: shadow(0, 20, 0.45, 8, colors.light.brand),
    glowUv: shadow(0, 20, 0.45, 8, colors.light.uv),
  }),
} as const;

export type Shadows = typeof shadows.dark;
export type ShadowName = keyof Shadows;

/* -------------------------------------------------------------------------
 * Motion and opacity
 * ---------------------------------------------------------------------- */

export const motion = Object.freeze({
  fast: Number.parseInt(jeigerTokens.duration.fast, 10),
  base: Number.parseInt(jeigerTokens.duration.base, 10),
  slow: Number.parseInt(jeigerTokens.duration.slow, 10),
  cinematic: Number.parseInt(jeigerTokens.duration.cinematic, 10),
  pressScale: Number.parseFloat(jeigerTokens.space3d['press-scale']),
  liftHover: Number.parseFloat(jeigerTokens.space3d['lift-hover']),
});

export const opacity = Object.freeze({
  disabled: Number.parseFloat(jeigerTokens.opacity.disabled),
  muted: Number.parseFloat(jeigerTokens.opacity.muted),
});

export const blur = Object.freeze({
  glass: toPx(jeigerTokens.blur.glass),
  overlay: toPx(jeigerTokens.blur.overlay),
});

/**
 * The photo protection ramp.
 *
 * A product image is arbitrary, so the card's caption gets its contrast from a
 * gradient rather than from luck (WCAG 1.4.3). It is theme-independent black —
 * the caption sits on the photo, not on the surface — and it lives here so no
 * component carries a literal colour. Same stops as the web's `jg-card-scrim`.
 */
export const scrim = Object.freeze({
  colors: Object.freeze([
    'rgba(0, 0, 0, 0.35)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0.72)',
  ] as const),
  locations: Object.freeze([0, 0.32, 0.55, 1] as const),
});

/**
 * The extruded shadow face under an RPS tile — again theme-independent, because
 * the tile is lit by the arena, not by the surface it sits on.
 */
export const tileShadowFace = 'rgba(0, 0, 0, 0.45)';

/**
 * The two colours a QR code is drawn in (`RSVP-3`; P86c).
 *
 * Theme-independent for a stronger reason than the scrim's: this is not a
 * contrast *preference* but a **scanner requirement**. A decoder finds the
 * code by thresholding what the camera sees, so the dark modules have to be
 * the darkest thing in the frame and the quiet zone the lightest — a dark-mode
 * surface behind a dark path is a code nothing reads, and a "nearly black"
 * token would be a design decision taken on behalf of a camera.
 *
 * Here for `scrim`'s reason as well: so no component carries a literal colour.
 * `apps/web` draws the same code with the same two values.
 */
export const qrCode = Object.freeze({ dark: '#000000', light: '#ffffff' });

export const isIOS = Platform.OS === 'ios';

/* -------------------------------------------------------------------------
 * The theme object components read
 * ---------------------------------------------------------------------- */

export interface Theme {
  name: ThemeName;
  colors: Colors;
  /**
   * The raw ramps, for the handful of places a colour is deliberately
   * theme-independent: the wordmark's inverse tile and the initials on an
   * avatar are always bone, on either theme, because they sit on the brand.
   */
  palette: typeof palette;
  shadows: Shadows;
  type: typeof type;
  space: typeof space;
  radius: typeof radius;
  control: typeof control;
  motion: typeof motion;
  opacity: typeof opacity;
  blur: typeof blur;
  masonry: typeof masonry;
  fonts: typeof fonts;
  scrim: typeof scrim;
  tileShadowFace: typeof tileShadowFace;
}

const THEMES: Readonly<Record<ThemeName, Theme>> = Object.freeze({
  dark: Object.freeze({
    name: 'dark',
    colors: colors.dark,
    palette,
    shadows: shadows.dark,
    type,
    space,
    radius,
    control,
    motion,
    opacity,
    blur,
    masonry,
    fonts,
    scrim,
    tileShadowFace,
  }),
  light: Object.freeze({
    name: 'light',
    colors: colors.light,
    palette,
    shadows: shadows.light,
    type,
    space,
    radius,
    control,
    motion,
    opacity,
    blur,
    masonry,
    fonts,
    scrim,
    tileShadowFace,
  }),
});

/** Both themes are built once at module load; there is nothing per-render here. */
export function makeTheme(name: ThemeName): Theme {
  return THEMES[name];
}

/* -------------------------------------------------------------------------
 * A white-label brand's colours (TASK-107h · `MON-4`)
 * ---------------------------------------------------------------------- */

const BRAND_HEX = /^#[0-9a-f]{6}$/iu;

/**
 * `theme` with a brand's `site.brand_colors` painted over it — the phone's
 * twin of the web's `--jeiger-*` layer (`buildPresetCss`), and the same
 * cascade: a key is a design-token name without the prefix, so
 *
 * - a **palette** step (`ember-500`) replaces that ramp entry, and every
 *   semantic colour that references it (`brand: var(--color-ember-500)`)
 *   follows, exactly as `--color-brand` follows `--color-ember-500` on the web;
 * - a **semantic** name (`brand`, `brand-foreground`) replaces that colour
 *   outright, on both themes, as one `--jeiger-brand` does.
 *
 * A name that is neither, or a value that is not `#rrggbb`, is ignored — the
 * caller has already judged the pairs (`brandColorsDrawn`), and this package
 * judges them again rather than trusting a style it is handed. The shadows
 * and the type are the core's: no brand setting names them.
 */
export function brandTheme(theme: Theme, brandColors: Readonly<Record<string, string>>): Theme {
  const paletteHex: Record<string, string> = {};
  const semanticHex: Record<string, string> = {};
  for (const [token, colour] of Object.entries(brandColors)) {
    if (typeof colour !== 'string' || !BRAND_HEX.test(colour)) continue;
    const hex = colour.toUpperCase();
    if (Object.hasOwn(jeigerTokens.palette, token)) paletteHex[token] = hex;
    else if (Object.hasOwn(jeigerTokens.semantic.dark, token)) semanticHex[camel(token)] = hex;
  }
  if (Object.keys(paletteHex).length === 0 && Object.keys(semanticHex).length === 0) return theme;

  const painted = { ...buildColors(theme.name, paletteHex), ...semanticHex } as Colors;
  return Object.freeze({
    ...theme,
    colors: Object.freeze(painted),
    palette: Object.freeze({
      ...theme.palette,
      ...Object.fromEntries(Object.entries(paletteHex).map(([key, hex]) => [camel(key), hex])),
    }) as typeof palette,
  });
}
