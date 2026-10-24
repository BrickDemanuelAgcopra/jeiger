/**
 * TASK-117u evidence: WCAG 2.x contrast of the text tokens on the EFFECTIVE
 * glass background, in both themes.
 *
 *   node docs/evidence/task-117u-web/contrast.mjs
 *
 * Reads every value from the token source (`packages/config` dist — run
 * `pnpm --filter @jeiger/config build` first) and converts oklch → sRGB with
 * the package's own gamut-mapped `oklchToRgba`. Translucent layers are
 * composited the way a browser paints them, in 8-bit sRGB, bottom up:
 *
 *   canvas → (glow at its peak) → glass (`--color-glass`, its own alpha)
 *
 * The glows are radial gradients; at a peak the colour is the gradient's first
 * stop at its stated alpha. The horizon (ember) glow's centre sits below the
 * viewport (`at 50% 108%`), so the stop alpha is an upper bound for what is
 * ever on screen — the conservative case for a light text token, the generous
 * one for a dark text token. The backdrop blur averages a smooth gradient into
 * itself, so it does not change these figures. Not a test, never run in CI.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const configDist = resolve(here, '../../../packages/config/dist');
const { oklchToRgba } = await import(`file://${configDist}/color.js`);
const { jeigerTokens } = await import(`file://${configDist}/tailwind-preset.js`);

const { palette, semantic, gradient } = jeigerTokens;

/** Resolve `var(--color-x)` against the palette; leave literals alone. */
function resolveToken(value) {
  const ref = /^var\(--color-([a-z0-9-]+)\)$/.exec(value);
  if (ref === null) return value;
  const target = palette[ref[1]];
  if (target === undefined) throw new Error(`unknown palette ref ${value}`);
  return target;
}

function rgba(value) {
  const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(oklchToRgba(resolveToken(value)));
  return { r: +m[1], g: +m[2], b: +m[3], a: +m[4] };
}

function over(top, bottom) {
  const mix = (t, b) => Math.round(t * top.a + b * (1 - top.a));
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

function luminance({ r, g, b }) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The first `oklch(...)` in a gradient — its first stop. */
function firstStop(css) {
  const m = /oklch\([^)]*\)/.exec(css);
  if (m === null) throw new Error(`no oklch stop in ${css}`);
  return m[0];
}

const TEXT = ['foreground', 'foreground-muted', 'foreground-subtle', 'link'];
const rows = [];

for (const theme of ['dark', 'light']) {
  // A key absent from `light` keeps its dark value (the preset's rule).
  const tokens = { ...semantic.dark, ...(theme === 'light' ? semantic.light : {}) };
  const canvas = rgba(tokens.canvas);
  const glass = rgba(tokens.glass);
  const grounds = {
    'glass over canvas': over(glass, canvas),
    'glass over UV-glow peak': over(
      glass,
      over(rgba(firstStop(gradient[theme]['uv-glow'])), canvas),
    ),
    'glass over ember (horizon) glow peak': over(
      glass,
      over(rgba(firstStop(gradient[theme]['horizon-glow'])), canvas),
    ),
  };
  for (const [ground, bg] of Object.entries(grounds)) {
    for (const name of TEXT) {
      rows.push({ theme, ground, text: name, ratio: ratio(rgba(tokens[name]), bg) });
    }
  }
}

const pad = (s, n) => String(s).padEnd(n);
console.log(
  `| ${pad('Theme', 5)} | ${pad('Background', 36)} | ${pad('Text token', 17)} | Ratio | AA (4.5) |`,
);
console.log(`| ${'-'.repeat(5)} | ${'-'.repeat(36)} | ${'-'.repeat(17)} | ----- | -------- |`);
for (const row of rows) {
  const pass = row.ratio >= 4.5;
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.ground, 36)} | ${pad(row.text, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(pass ? 'pass' : '**fail**', 8)} |`,
  );
}
