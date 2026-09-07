/**
 * OKLCH → sRGB, for the platforms that cannot parse `oklch()`.
 *
 * The design tokens in `tailwind-preset.ts` are authored in OKLCH, which is
 * what the web consumes directly. React Native has no colour-space support at
 * all: a style takes `#RRGGBB` or `rgba()` and nothing else. So
 * `packages/ui-native` derives its palette through this module rather than
 * carrying a second, hand-maintained copy of every colour.
 *
 * ## Why this is not a naive matrix multiply
 *
 * OKLCH describes colours sRGB cannot show. Converting one of those naively
 * produces a channel outside 0…1, and clamping it shifts both hue and
 * lightness — a saturated ember reds out, a deep green goes black. CSS Color 4
 * §13.2 specifies what a browser does instead: reduce chroma, keeping lightness
 * and hue, until the colour fits, using OKLab ΔE to decide when clipping the
 * remainder is imperceptible.
 *
 * That algorithm is implemented here, so a token renders the same in the app as
 * it does in the browser.
 *
 * ## Provenance
 *
 * The expected values in `test/color.test.ts` were measured from Chrome's own
 * canvas rasteriser, not from this implementation, so the test is an
 * independent check rather than a restatement. That measurement is also what
 * showed the imported React Native kit's hand-converted palette to be wrong by
 * up to 48/255 per channel (TASK-004c).
 */

/** `L` 0…1, `C` ≥ 0, `h` in degrees, `alpha` 0…1. */
export interface Oklch {
  l: number;
  c: number;
  h: number;
  alpha: number;
}

/** Linear-light sRGB, nominally 0…1 but unbounded before gamut mapping. */
type LinearRgb = readonly [number, number, number];

/*
 * Björn Ottosson's OKLab ↔ linear sRGB matrices.
 * https://bottosson.github.io/posts/oklab/
 */

function oklabToLinearRgb(l: number, a: number, b: number): LinearRgb {
  const lCube = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mCube = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sCube = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;

  return [
    4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube,
    -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube,
    -0.0041960863 * lCube - 0.7034186147 * mCube + 1.707614701 * sCube,
  ];
}

function linearRgbToOklab([r, g, b]: LinearRgb): readonly [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function lchToLinearRgb(l: number, c: number, hDegrees: number): LinearRgb {
  const hRadians = (hDegrees * Math.PI) / 180;
  return oklabToLinearRgb(l, c * Math.cos(hRadians), c * Math.sin(hRadians));
}

/** A hair of slack, so a colour that lands exactly on the boundary is not mapped. */
const GAMUT_EPSILON = 1e-6;

function inGamut([r, g, b]: LinearRgb): boolean {
  return [r, g, b].every((v) => v >= -GAMUT_EPSILON && v <= 1 + GAMUT_EPSILON);
}

function clip([r, g, b]: LinearRgb): LinearRgb {
  return [r, g, b].map((v) => Math.min(1, Math.max(0, v))) as unknown as LinearRgb;
}

function deltaEOk(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * CSS Color 4 §13.2 gamut mapping: binary-search the chroma down until the
 * colour fits sRGB, stopping early once the difference between the reduced
 * colour and its clipped form is below one just-noticeable difference.
 */
function toGamut(l: number, c: number, h: number): LinearRgb {
  if (l >= 1) return [1, 1, 1];
  if (l <= 0) return [0, 0, 0];

  const direct = lchToLinearRgb(l, c, h);
  if (inGamut(direct)) return clip(direct);

  /** One just-noticeable difference in OKLab, per the specification. */
  const JND = 0.02;
  const PRECISION = 0.0001;

  let min = 0;
  let max = c;
  let minInGamut = true;

  while (max - min > PRECISION) {
    const chroma = (min + max) / 2;
    const current = lchToLinearRgb(l, chroma, h);

    if (minInGamut && inGamut(current)) {
      min = chroma;
      continue;
    }

    const clipped = clip(current);
    const difference = deltaEOk(linearRgbToOklab(clipped), linearRgbToOklab(current));

    if (difference < JND) {
      // Close enough that clipping the rest is invisible.
      if (JND - difference < PRECISION) return clipped;
      minInGamut = false;
      min = chroma;
    } else {
      max = chroma;
    }
  }

  return clip(lchToLinearRgb(l, min, h));
}

/** Linear-light → gamma-encoded sRGB, 0…255. */
function encode(channel: number): number {
  const encoded =
    channel <= 0.0031308 ? 12.92 * channel : 1.055 * Math.pow(channel, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
}

/** CSS accepts either `0.7` or `70%` for lightness and alpha. */
function asFraction(raw: string): number {
  return raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
}

/**
 * Parse the CSS `oklch()` forms the token file uses:
 * `oklch(0.7 0.19 42)` and `oklch(0.7 0.19 42 / 0.16)`, with the lightness
 * optionally written as a percentage.
 */
export function parseOklch(value: string): Oklch {
  const match = /^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/i.exec(
    value.trim(),
  );
  if (!match) throw new Error(`not an oklch() colour: ${value}`);

  const [, rawL, rawC, rawH, rawAlpha] = match as unknown as [
    string,
    string,
    string,
    string,
    string | undefined,
  ];

  return {
    l: asFraction(rawL),
    c: Number.parseFloat(rawC),
    h: Number.parseFloat(rawH),
    alpha: rawAlpha === undefined ? 1 : asFraction(rawAlpha),
  };
}

/** `oklch(0.7 0.19 42)` → `#FB6C2B`. Alpha, if present, is dropped. */
export function oklchToHex(value: string): string {
  const { l, c, h } = parseOklch(value);
  return `#${toGamut(l, c, h)
    .map((channel) => encode(channel).toString(16).padStart(2, '0').toUpperCase())
    .join('')}`;
}

/** `oklch(0.7 0.19 42 / 0.16)` → `rgba(251, 108, 43, 0.16)`. */
export function oklchToRgba(value: string): string {
  const { l, c, h, alpha } = parseOklch(value);
  const [r, g, b] = toGamut(l, c, h).map(encode);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Either form, choosing by whether the colour is translucent — which is what a
 * token map needs, since `--color-brand` and `--color-brand-soft` sit side by
 * side.
 */
export function oklchToCss(value: string): string {
  return parseOklch(value).alpha < 1 ? oklchToRgba(value) : oklchToHex(value);
}
