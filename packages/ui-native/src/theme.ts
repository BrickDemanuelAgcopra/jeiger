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

import {
  brandToneStep,
  oklchToCss,
  oklchToHex,
  parseOklch,
  type ColorToken,
  jeigerTokens,
} from '@jeiger/config';
import { PixelRatio, Platform } from 'react-native';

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
   * `colors.glass` — the glass colour **where nothing blurs behind it** — is
   * more opaque than on the web.
   *
   * The web pairs `--color-glass` with `backdrop-filter: blur(var(--blur-glass))`,
   * which is most of what makes a translucent panel readable. A plain React
   * Native fill has no backdrop filter, so the web alpha would leave body text
   * sitting on raw content (a photo under `ProductCard`'s chips, a list under a
   * `Toast`, an Android surface outside a `GlassScene`). Raising it is the
   * minimum that keeps those surfaces legible (WCAG 1.4.3).
   *
   * Where `expo-blur` **does** draw (`GlassSurface` and the glass buttons over
   * a `GlassScene`, every iOS surface) the web's own alpha is used instead —
   * `theme.glass.fill`, derived from the token unchanged (TASK-117u2).
   */
  glass: { dark: 0.82, light: 0.86 },
} as const;

/**
 * What a brand paints over an ember step inside a brand-toned glass tone
 * (`jeigerTokens.brandToned`: the rim, the inner light, the drop), as
 * `#RRGGBB` — or `undefined` to keep the step. The web storefront's
 * `var(--jeiger-brand, var(--color-<step>))`: the brand's `brand` first, then
 * its override of that ramp step.
 */
type Follow = (step: PaletteKey) => string | undefined;

/** A token `oklch()` as an opaque hex and its alpha, an ember step following the brand. */
function tokenColour(value: string, follow?: Follow): { hex: string; alpha: number } {
  const step = follow === undefined ? undefined : brandToneStep(value);
  const painted = step === undefined || follow === undefined ? undefined : follow(step);
  return { hex: painted ?? oklchToHex(value), alpha: parseOklch(value).alpha };
}

function buildColors(name: ThemeName, paletteHex: Readonly<Record<string, string>> = {}): Colors {
  const merged = {
    ...jeigerTokens.semantic.dark,
    ...(name === 'light' ? jeigerTokens.semantic.light : {}),
  };

  const entries = Object.entries(merged).map(([token, value]) => {
    const resolved = resolveToken(value, paletteHex);
    if (token === 'glass') {
      // Re-alpha the resolved colour to the declared platform value.
      return [camel(token), withAlpha(opaque(resolved), PLATFORM_OVERRIDES.glass[name])];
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

/* -------------------------------------------------------------------------
 * Glass — the blur a `GlassSurface` asks `expo-blur` for (TASK-117u)
 * ---------------------------------------------------------------------- */

/**
 * `expo-blur`'s default `blurReductionFactor`: on Android its `BlurView` blurs
 * by `intensity / blurReductionFactor`, so multiplying the token by it makes
 * the Android radius **exactly** the web's `backdrop-filter: blur(18px)`. iOS
 * reads `intensity` as a 1–100 strength of the system material; the same
 * number is the nearest honest reading there.
 */
export const BLUR_REDUCTION_FACTOR = 4;

function blurIntensity(radiusPx: number): number {
  return Math.min(100, Math.max(1, Math.round(radiusPx * BLUR_REDUCTION_FACTOR)));
}

/** A gradient as `expo-linear-gradient` takes it (colours and 0…1 locations). */
export interface Sheen {
  colors: readonly [string, string, ...string[]];
  locations: readonly [number, number, ...number[]];
}

/** An `rgba(…)`/`rgb(…)`/`#hex` colour without its alpha. */
function opaque(color: string): string {
  return color.startsWith('rgba')
    ? color.replace(/,\s*[\d.]+\)$/, ')').replace('rgba', 'rgb')
    : color;
}

/**
 * The tinted glass plates the buttons stand on (TASK-117u2).
 *
 * `brand`, `brandBorder` and `danger` are the `glass-brand`,
 * `glass-brand-border` and `glass-danger` tokens as they are. What has no
 * token of its own is **the same recipe applied to its own colour**: UV at the
 * `glass-brand` alpha for the plate, and an accent at the `glass-brand-border`
 * alpha for its rim. Nothing here is a new number — every alpha is read off a
 * token.
 *
 * **Pressed**, a brand or UV plate fills in to the opaque accent: of the
 * shades available that is the one whose label contrast is never below the
 * resting plate's (the darker `brand-press`/`uv-hover` at the plate alpha
 * drops the dark-theme label to 3.5:1, `docs/evidence/task-117u-glass-v2-mobile`).
 * `danger` has no pressed shade and its opaque colour reads worse than its
 * plate in the dark theme, so a pressed danger plate keeps its fill and
 * answers with the press scale alone.
 */
function plates(c: Colors, name: ThemeName) {
  // The alphas are the tokens', not the colours': a brand's plate is its own
  // colour, opaque, and UV must not follow it (`brandTheme`).
  const token = {
    ...jeigerTokens.semantic.dark,
    ...(name === 'light' ? jeigerTokens.semantic.light : {}),
  };
  const plate = parseOklch(token['glass-brand']).alpha;
  const rim = parseOklch(token['glass-brand-border']).alpha;
  const tint = (color: string, alpha: number) => withAlpha(opaque(color), alpha);
  return Object.freeze({
    brand: c.glassBrand,
    brandPressed: c.brand,
    brandBorder: c.glassBrandBorder,
    uv: tint(c.uv, plate),
    uvPressed: c.uv,
    uvBorder: tint(c.uv, rim),
    danger: c.glassDanger,
    dangerPressed: c.glassDanger,
    dangerBorder: tint(c.danger, rim),
  });
}

/** The glass tones: a rim, an inner light and a lift each (TASK-117u3). */
export type GlassTone = 'neutral' | 'brand' | 'uv' | 'danger';

/**
 * The rim's stroke: the web's 1px ring, rounded to the device's pixel grid so
 * it never smears across two rows of pixels (1–1.5pt on every density).
 */
const RIM_WIDTH = Math.max(1, PixelRatio.roundToNearestPixel(1.25));

/** `min(100%, 5rem)` — the web's panel lens box, in points. */
const LENS_PANEL_BOX = 80;

/** One `inset 0 Y B S oklch(…)` layer of an inset box-shadow. */
export interface InsetLayer {
  y: number;
  blur: number;
  spread: number;
  /** Opaque `#RRGGBB`; the token's alpha is `opacity`. */
  color: string;
  opacity: number;
}

const INSET =
  /^inset\s+0(?:px)?\s+(-?[\d.]+)(?:px)?\s+([\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+(oklch\([^)]*\))$/;

function insetLayers(css: string, follow?: Follow): readonly InsetLayer[] {
  return Object.freeze(
    css.split(/,(?![^(]*\))/).map((part) => {
      const match = INSET.exec(part.trim());
      if (!match) throw new Error(`not an inset shadow this theme can read: ${part}`);
      const { hex, alpha } = tokenColour(match[4] as string, follow);
      return Object.freeze({
        y: Number(match[1]),
        blur: Number(match[2]),
        spread: Number(match[3]),
        color: hex,
        opacity: alpha,
      });
    }),
  );
}

/** The standard normal CDF (Abramowitz–Stegun 7.1.26) — a Gaussian blur's edge. */
function phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496735) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  return 0.5 * (1 + Math.sign(x) * erf);
}

/** A layer's alpha at `at` along an edge `length` long: what the blurred hole leaves uncovered. */
function insetAlpha(layer: InsetLayer, at: number, length: number, offset: number): number {
  const start = layer.spread + offset;
  const end = length - layer.spread + offset;
  const sigma = layer.blur / 2;
  const inside =
    sigma === 0
      ? at >= start && at < end
        ? 1
        : 0
      : phi((at - start) / sigma) - phi((at - end) / sigma);
  return layer.opacity * Math.max(0, 1 - inside);
}

/** Where along an edge the inner light is sampled: dense at both edges, one stop between. */
const INSET_SAMPLES = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 13, 16] as const;

/**
 * The inner light along one axis as one `expo-linear-gradient` (TASK-117u3).
 *
 * React Native has no inset shadow, so each layer of the token is evaluated the
 * way a browser paints it — the padding box grown by −spread, moved by the
 * offset (vertical axis only) and blurred with σ = blur / 2 — sampled near both
 * edges, and the layers composited bottom up into one stop per sample. The
 * middle of the box, where a label sits, gets what the layers leave there.
 */
export function innerLight(
  layers: readonly InsetLayer[],
  length: number,
  axis: 'vertical' | 'horizontal',
): Sheen {
  // Hermes has no ES2023 copy methods (`toReversed`), so the far edge is read back to front.
  const near = INSET_SAMPLES.filter((at) => at < length / 2);
  const positions = [
    ...near,
    length / 2,
    ...near.map((_, index) => length - (near[near.length - 1 - index] as number)),
  ];
  const colours = positions.map((at) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (const layer of layers) {
      const alpha = insetAlpha(layer, at, length, axis === 'vertical' ? layer.y : 0);
      const value = Number.parseInt(layer.color.slice(1), 16);
      // eslint-disable-next-line no-bitwise -- splitting a packed hex triplet.
      const [lr, lg, lb] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
      const out = alpha + a * (1 - alpha);
      if (out > 0) {
        r = (lr * alpha + r * a * (1 - alpha)) / out;
        g = (lg * alpha + g * a * (1 - alpha)) / out;
        b = (lb * alpha + b * a * (1 - alpha)) / out;
      }
      a = out;
    }
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(4))})`;
  });
  return {
    colors: colours as unknown as Sheen['colors'],
    locations: positions.map((at) =>
      length > 0 ? at / length : 0,
    ) as unknown as Sheen['locations'],
  };
}

/**
 * A static drop shadow (`--shadow-glass-ember`) as one native shadow: its
 * first, larger layer — offset, half its blur as the iOS radius (CSS blur is
 * twice a Gaussian's σ, `shadowRadius` is about one), its colour and alpha —
 * with an Android `elevation` declared in the `md` step's spirit (the colour
 * reaches Android 9+ through `shadowColor`).
 */
function dropShadow(css: string, follow?: Follow): Shadow {
  const match = /^0(?:px)?\s+(-?[\d.]+)px\s+([\d.]+)px\s+(-?[\d.]+)px\s+(oklch\([^)]*\))/.exec(
    css.trim(),
  );
  if (!match) throw new Error(`not a drop shadow this theme can read: ${css}`);
  const { hex, alpha } = tokenColour(match[4] as string, follow);
  return shadow(Number(match[1]), Number(match[2]) / 2, alpha, 6, hex);
}

/**
 * The glass for one theme. A brand (`brandTheme`) passes its painted colours
 * and its `follow`, which reaches exactly the tokens the web's stylesheet
 * writes through `--jeiger-brand` (`jeigerTokens.brandToned`): the brand
 * plate and outline (through `c`), its rim, its inner light and its drop.
 */
function buildGlass(name: ThemeName, c: Colors = colors[name], follow?: Follow) {
  const toned = jeigerTokens.brandToned;
  const tone = (list: readonly string[], key: string) => (list.includes(key) ? follow : undefined);
  const token = {
    ...jeigerTokens.semantic.dark,
    ...(name === 'light' ? jeigerTokens.semantic.light : {}),
  };
  const gradients = name === 'light' ? jeigerTokens.gradient.light : jeigerTokens.gradient.dark;
  const inset = jeigerTokens.insetShadow[name];
  const sh = shadows[name];
  return Object.freeze({
    intensity: blurIntensity(blur.glass),
    overlayIntensity: blurIntensity(blur.overlay),
    tint: name,
    /** A panel's fill over a drawn blur: the web's `glass` token at its own alpha. */
    fill: oklchToCss(token.glass),
    /** A control's fill over a drawn blur: `glass-control`, a touch lighter than a panel's. */
    controlFill: oklchToCss(token['glass-control']),
    /** The fill with nothing blurring behind it: `colors.glass` (`PLATFORM_OVERRIDES`). */
    unblurredFill: c.glass,
    /** The base 1pt outline under the rim (`--color-glass-border`). */
    border: c.glassBorder,
    /** The specular rim per tone (`--gradient-glass-rim*`), stroked `rimWidth` wide. */
    rims: Object.freeze({
      neutral: angledGradient(gradients['glass-rim']),
      brand: angledGradient(gradients['glass-rim-brand'], tone(toned.gradient, 'glass-rim-brand')),
      uv: angledGradient(gradients['glass-rim-uv']),
      danger: angledGradient(gradients['glass-rim-danger']),
    }) satisfies Readonly<Record<GlassTone, AngledGradient>>,
    rimWidth: RIM_WIDTH,
    /** The curved highlight across the top, and its dimmer pressed state. */
    lens: radialGlow(gradients['glass-lens']),
    lensPress: radialGlow(gradients['glass-lens-press']),
    /**
     * The tallest box a panel's lens is drawn in — the web's
     * `bg-size-[100%_min(100%,5rem)]`; a control draws it in its top half.
     */
    lensPanelBox: LENS_PANEL_BOX,
    /** The inner light per tone (`--inset-shadow-glass*`); danger wears the neutral one. */
    inner: Object.freeze({
      neutral: insetLayers(inset.glass),
      brand: insetLayers(inset['glass-brand'], tone(toned.insetShadow, 'glass-brand')),
      uv: insetLayers(inset['glass-uv']),
      danger: insetLayers(inset.glass),
    }) satisfies Readonly<Record<GlassTone, readonly InsetLayer[]>>,
    /** The outer shadow a control casts: a warm drop under the accent plates. */
    lift: Object.freeze({
      neutral: sh.sm,
      brand: dropShadow(
        jeigerTokens.shadow.static['glass-ember'],
        tone(toned.shadowStatic, 'glass-ember'),
      ),
      uv: dropShadow(jeigerTokens.shadow.static['glass-uv']),
      danger: sh.sm,
    }) satisfies Readonly<Record<GlassTone, Shadow>>,
    plates: plates(c, name),
  });
}

/* -------------------------------------------------------------------------
 * Atmosphere — the canvas glows (`--gradient-horizon-glow`, `--gradient-uv-glow`)
 * ---------------------------------------------------------------------- */

export interface GlowStop {
  /** 0…1 along the gradient's radius. */
  offset: number;
  /** Opaque `#RRGGBB`; the token's alpha is `opacity`. */
  color: string;
  opacity: number;
}

/** One radial glow, in fractions of the box it paints (SVG `objectBoundingBox`). */
export interface Glow {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  stops: readonly GlowStop[];
}

const RADIAL =
  /^radial-gradient\(\s*([\d.]+)%\s+([\d.]+)%\s+at\s+(-?[\d.]+)%\s+(-?[\d.]+)%\s*,(.*)\)$/;
const STOP = /^(oklch\([^)]*\)|transparent)(?:\s+([\d.]+)%)?$/;

/**
 * `radial-gradient(110% 70% at 50% 108%, oklch(…), oklch(…) 40%, transparent 70%)`
 * → the same ellipse and stops as data `react-native-svg` can draw.
 *
 * Parsed from the token rather than restated, for `palette`'s reason: a glow
 * typed in here would be a second copy of the web's atmosphere. `transparent`
 * takes the neighbouring stop's colour at zero opacity, which is what CSS's
 * premultiplied interpolation paints; a shape this does not read throws at
 * module load rather than drawing something else.
 */
function radialGlow(css: string): Glow {
  const match = RADIAL.exec(css.trim());
  if (!match) throw new Error(`not a radial-gradient this theme can read: ${css}`);
  const [, rx, ry, cx, cy, body] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return Object.freeze({
    cx: Number(cx) / 100,
    cy: Number(cy) / 100,
    rx: Number(rx) / 100,
    ry: Number(ry) / 100,
    stops: gradientStops(body, css),
  });
}

/**
 * A gradient's comma-separated stops → `GlowStop`s, for the radial glows, the
 * lens and the angled rims alike. `transparent` takes the neighbouring stop's
 * colour at zero opacity (CSS's premultiplied interpolation); a gradient may
 * not open on it.
 */
function gradientStops(body: string, css: string, follow?: Follow): readonly GlowStop[] {
  const raw = body.split(/,(?![^(]*\))/).map((part) => {
    const stop = STOP.exec(part.trim());
    if (!stop) throw new Error(`a gradient stop this theme cannot read: ${part}`);
    return { colour: stop[1] as string, at: stop[2] };
  });

  let previous = '';
  const stops = raw.map(({ colour, at }, index) => {
    const offset =
      at === undefined
        ? index === 0
          ? 0
          : index === raw.length - 1
            ? 1
            : Number.NaN
        : Number(at) / 100;
    if (Number.isNaN(offset)) throw new Error(`a middle gradient stop needs a position: ${css}`);
    if (colour === 'transparent') {
      if (previous === '') throw new Error(`a gradient cannot open on transparent: ${css}`);
      return { offset, color: previous, opacity: 0 };
    }
    const { hex, alpha } = tokenColour(colour, follow);
    previous = hex;
    return { offset, color: previous, opacity: alpha };
  });
  return Object.freeze(stops);
}

/** An angled linear gradient (the glass rims), as `react-native-svg` draws it. */
export interface AngledGradient {
  /** CSS degrees: 0 points up, 90 to the right, 180 down. */
  angle: number;
  stops: readonly GlowStop[];
}

const ANGLED = /^linear-gradient\(\s*(-?[\d.]+)deg\s*,(.*)\)$/;

/** `linear-gradient(150deg, oklch(…) 0%, …)` → its angle and stops; another shape throws. */
function angledGradient(css: string, follow?: Follow): AngledGradient {
  const match = ANGLED.exec(css.trim());
  if (!match) throw new Error(`not an angled linear-gradient this theme can read: ${css}`);
  return Object.freeze({
    angle: Number(match[1]),
    stops: gradientStops(match[2] as string, css, follow),
  });
}

/**
 * The CSS gradient line for `angle` across a `width` × `height` box, as SVG
 * `userSpaceOnUse` end points: through the centre, long enough that the
 * corners sit on the 0 % and 100 % lines (CSS Images 3 §3.1).
 */
export function gradientLine(
  angle: number,
  width: number,
  height: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return { x1: cx - dx * half, y1: cy - dy * half, x2: cx + dx * half, y2: cy + dy * half };
}

export const glows = {
  dark: Object.freeze({
    horizon: radialGlow(jeigerTokens.gradient.dark['horizon-glow']),
    uv: radialGlow(jeigerTokens.gradient.dark['uv-glow']),
    uvLow: radialGlow(jeigerTokens.gradient.dark['uv-glow-low']),
  }),
  light: Object.freeze({
    horizon: radialGlow(jeigerTokens.gradient.light['horizon-glow']),
    uv: radialGlow(jeigerTokens.gradient.light['uv-glow']),
    uvLow: radialGlow(jeigerTokens.gradient.light['uv-glow-low']),
  }),
} as const;

export type Glows = (typeof glows)[ThemeName];

export const glass = {
  dark: buildGlass('dark'),
  light: buildGlass('light'),
} as const;

export type Glass = (typeof glass)[ThemeName];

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
  /** What a `GlassSurface` asks `expo-blur` for, and its edge light. */
  glass: Glass;
  /** The canvas glows `ScreenBackdrop` paints. */
  glows: Glows;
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
    glass: glass.dark,
    glows: glows.dark,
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
    glass: glass.light,
    glows: glows.light,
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
 * judges them again rather than trusting a style it is handed. The glass
 * follows the web storefront (TASK-117u4): the brand plate and its outline are
 * the brand's own colours, opaque (`jeigerTokens.brandPlates`: `glass-brand`
 * ← `brand`, `glass-brand-border` ← `brand-hover` ← `brand`), and the rim,
 * inner light and drop take the brand at the core's alphas (`Follow`). The
 * shadows and the type are the core's: no brand setting names them.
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

  // The brand plates read the brand's colours before the theme's, as the web's
  // `--color-glass-brand` does; a plate the brand names itself wins.
  const plateHex = Object.fromEntries(
    Object.entries(jeigerTokens.brandPlates).flatMap(([token, chain]) => {
      const hex = [token, ...chain].map((name) => semanticHex[camel(name)]).find(Boolean);
      return hex === undefined ? [] : [[camel(token), hex]];
    }),
  );
  // The tones follow `brand` first, then the ramp step they are drawn in.
  const follow: Follow = (step) => semanticHex.brand ?? paletteHex[step];
  const painted = Object.freeze({
    ...buildColors(theme.name, paletteHex),
    ...plateHex,
    ...semanticHex,
  }) as Colors;
  return Object.freeze({
    ...theme,
    colors: painted,
    glass: buildGlass(theme.name, painted, follow),
    palette: Object.freeze({
      ...theme.palette,
      ...Object.fromEntries(Object.entries(paletteHex).map(([key, hex]) => [camel(key), hex])),
    }) as typeof palette,
  });
}
