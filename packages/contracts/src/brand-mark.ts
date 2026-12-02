/**
 * JEIGER's logo and mark as geometry (TASK-231), so the web (`@jeiger/ui`
 * `JeigerLogo` / `JeigerMark`), the phone (`@jeiger/ui-native`) and the
 * generated icon files draw the same strokes.
 *
 * - **The logo** is "jeiger" written in one continuous monoline stroke, with
 *   the dots of the j and the i added after it, the way a hand writes it. It
 *   is drawn by tracing that stroke (`stroke-dashoffset`), held, then wiped
 *   from where it started, over and over — never under reduced motion.
 * - **The mark** is a script capital J on a rounded regolith tile: the
 *   favicon, the app icon and every slot too small for the word.
 *
 * Both stroke with one gradient from ember to UV, the two accents the palette
 * already pairs (`tailwind-preset.ts`: same lightness, different hue), so the
 * logo adds no colour of its own.
 */

/** The logo's frame: the stroke at `JEIGER_LOGO_STROKE` with its round caps inside. */
export const JEIGER_LOGO_VIEWBOX = '0 38 306 120' as const;

/** The logo's width over its height, for a caller sizing the box by one side. */
export const JEIGER_LOGO_ASPECT = 306 / 120;

/** The logo's stroke width in its own units. */
export const JEIGER_LOGO_STROKE = 7;

/**
 * The opacity of the still word drawn under the traced one while it animates
 * (owner, 2026-12-02: the sign-in logo looked broken). The trace wipes the word
 * off and starts again from one stroke, so without it the logo is blank for over
 * a second and then reads as a "1"; with it the word is always there, faint, and
 * the bright stroke writes over it.
 */
export const JEIGER_LOGO_GHOST_OPACITY = 0.28;

/** "jeiger", one stroke: j, e, i, g, e, r, joined, slanted 8° about the baseline. */
export const JEIGER_LOGO_PATH =
  'M22.2 70C29.3 62 37.6 60 38.8 66L29.8 130C26.7 152 4.1 156 4.4 140C4.6 124 38.3 112 58 100' +
  'C71.1 92 90.2 84 91.9 72C93.6 60 75.6 60 69.7 74C63.4 90 71.7 102 83.7 102' +
  'C93.7 102 102.8 94 110 86C115.4 76 120.8 66 123.6 60C119.4 76 112.3 98 121.7 102' +
  'C129.4 104 138.6 96 148.2 84C156.2 70 171.3 62 180.8 66C167.9 58 150.2 70 148 86' +
  'C145.7 102 165.4 104 175.7 88L181.1 64L170.9 136C167.8 158 141.6 160 143.8 144' +
  'C146.1 128 178.3 112 200 100C213.1 92 228.2 84 229.7 74C231.3 62 213.3 62 207.4 76' +
  'C201.1 92 209.7 102 221.7 102C231.7 102 240.8 94 248 86C251.4 76 254.8 66 257.6 60' +
  'C260.2 70 266.8 66 271.3 62C271.4 76 269.4 90 274 100C279.4 104 292.6 96 301.7 88';

/**
 * The stroke's length in its own units, measured with `getTotalLength()` in
 * Chromium. The phone dashes by it (react-native-svg has no `pathLength`); the
 * web uses `pathLength="1"` and needs no number.
 */
export const JEIGER_LOGO_PATH_LENGTH = 1049.3;

/** The dots over the j and the i, each a zero-length stroke its round cap draws. */
export const JEIGER_LOGO_DOTS = ['M44.5 43L44.6 43.2', 'M126.5 43L126.6 43.2'] as const;

/** The mark's frame and tile. */
export const JEIGER_MARK_VIEWBOX = '0 0 64 64' as const;
export const JEIGER_MARK_RADIUS = 15;
export const JEIGER_MARK_STROKE = 8.5;

/** A script capital J: the swash across the top, then the stem and its curl. */
export const JEIGER_MARK_PATH =
  'M18 16C28 11.5 41 10.5 49 13.5M39 13.5C39.5 27 39 39 37 46.5C34.5 55.5 21 56 17.5 49' +
  'C15.5 44.5 19 40.5 25 41.5';

/**
 * The gradient both are stroked with, as palette steps (`tailwind-preset.ts`)
 * so each surface resolves them through its own theme: ember-300 → ember-400 →
 * uv-400 on the dark theme (the shipped default), the 600/700 steps on the
 * light one, where the 300s wash out on bone. Left to right on the logo,
 * corner to corner on the mark, whose tile is regolith-50 in both.
 */
export const JEIGER_BRAND_GRADIENT = {
  dark: ['ember-300', 'ember-400', 'uv-400'],
  light: ['ember-600', 'ember-700', 'uv-600'],
} as const;

/** Where the three gradient stops sit along it. */
export const JEIGER_BRAND_GRADIENT_OFFSETS = [0, 0.5, 1] as const;

/**
 * One loop of the logo, in milliseconds, and where its phases end as a
 * fraction of it: trace, hold, wipe. The web's keyframes
 * (`@jeiger/ui/styles.css`, `jg-logo-trace`) and the phone's timing read the
 * same numbers.
 */
export const JEIGER_LOGO_LOOP_MS = 7_000;
export const JEIGER_LOGO_PHASES = { traced: 0.55, held: 0.8, wiped: 1 } as const;
