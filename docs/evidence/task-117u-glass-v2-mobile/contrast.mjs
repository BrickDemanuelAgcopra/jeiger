/**
 * TASK-117u2 evidence: WCAG 2.x contrast of every glass button label on its
 * plate, phone side, both themes.
 *
 *   node docs/evidence/task-117u-glass-v2-mobile/contrast.mjs
 *
 * Reads the token source (`packages/config` dist — `pnpm --filter
 * @jeiger/config build` first) and derives the plates the way
 * `packages/ui-native/src/theme.ts` does: brand = `glass-brand`, danger =
 * `glass-danger`, UV = `uv` at the `glass-brand` alpha, pressed = the
 * opaque accent for a pressed brand/UV plate (danger keeps its plate), neutral = `glass` (web alpha,
 * over a blur) and the `PLATFORM_OVERRIDES` alpha (no blur). Composited in
 * 8-bit sRGB over the canvas, and over the canvas under each glow's peak stop.
 * The solid pre-glass pair is printed beside it for comparison.
 * Not a test, never run in CI — `test/glass-controls.test.tsx` holds the floor.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../../../packages/config/dist');
const { oklchToRgba } = await import(`file://${dist}/color.js`);
const { jeigerTokens } = await import(`file://${dist}/tailwind-preset.js`);
const { palette, semantic, gradient } = jeigerTokens;
const UNBLURRED = { dark: 0.82, light: 0.86 };

const ref = (v) => {
  const m = /^var\(--color-([a-z0-9-]+)\)$/.exec(v);
  return m ? palette[m[1]] : v;
};
const rgba = (v) => {
  const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(oklchToRgba(ref(v)));
  return { r: +m[1], g: +m[2], b: +m[3], a: +m[4] };
};
const over = (t, b) => {
  const mix = (x, y) => Math.round(x * t.a + y * (1 - t.a));
  return { r: mix(t.r, b.r), g: mix(t.g, b.g), b: mix(t.b, b.b), a: 1 };
};
const lum = ({ r, g, b }) => {
  const l = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * l(r) + 0.7152 * l(g) + 0.0722 * l(b);
};
const ratio = (a, b) => {
  const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (h + 0.05) / (l + 0.05);
};
const firstStop = (css) => /oklch\([^)]*\)/.exec(css)[0];

for (const theme of ['dark', 'light']) {
  const t = { ...semantic.dark, ...(theme === 'light' ? semantic.light : {}) };
  const g = { ...gradient.dark, ...(theme === 'light' ? gradient.light : {}) };
  const canvas = rgba(t.canvas);
  const grounds = { canvas };
  for (const k of ['horizon-glow', 'uv-glow', 'uv-glow-low'])
    grounds[k] = over(rgba(firstStop(g[k])), canvas);
  const plate = rgba(t['glass-brand']).a;
  const at = (v, a) => ({ ...rgba(v), a });
  const plates = {
    'primary (brand)': {
      fg: t['brand-foreground'],
      fills: { rest: rgba(t['glass-brand']), pressed: at(t.brand, 1) },
      solid: t.brand,
    },
    uv: {
      fg: t['uv-foreground'],
      fills: { rest: at(t.uv, plate), pressed: at(t.uv, 1) },
      solid: t.uv,
    },
    danger: {
      fg: t['danger-foreground'],
      fills: { rest: rgba(t['glass-danger']), pressed: rgba(t['glass-danger']) },
      solid: t.danger,
    },
    'secondary/outline/ghost/glass': {
      fg: t.foreground,
      fills: {
        'over blur': rgba(t.glass),
        unblurred: at(t.glass, UNBLURRED[theme]),
        pressed: at(t['surface-muted'], 1),
      },
      solid: t['surface-muted'],
    },
  };
  console.log(`\n${theme}`);
  for (const [name, p] of Object.entries(plates)) {
    const fg = rgba(p.fg);
    const cells = [];
    let worst = Infinity;
    for (const [state, fill] of Object.entries(p.fills)) {
      for (const [gname, ground] of Object.entries(grounds)) {
        const r = ratio(fg, over(fill, ground));
        worst = Math.min(worst, r);
        cells.push(`${state}/${gname} ${r.toFixed(2)}`);
      }
    }
    const solid = ratio(fg, over(rgba(p.solid), canvas));
    console.log(
      `  ${name}: worst ${worst.toFixed(2)} | solid pre-glass ${solid.toFixed(2)}\n    ${cells.join(' · ')}`,
    );
  }
}
