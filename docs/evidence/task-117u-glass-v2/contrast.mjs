/**
 * TASK-117u2 evidence (Glass v2): WCAG 2.x contrast of text on the effective
 * glass panel and of every button label on its effective plate, both themes.
 *
 *   pnpm --filter @jeiger/config build && node docs/evidence/task-117u-glass-v2/contrast.mjs
 *
 * Every value is read from the token source (`packages/config` dist) and
 * converted oklch -> sRGB with the package's own gamut-mapped `oklchToRgba`.
 * Translucent layers are composited the way a browser paints them, in 8-bit
 * sRGB, bottom up:
 *
 *   canvas -> glow at its peak -> [glass panel -> panel sheen] -> plate -> plate sheen
 *
 * Grounds: bare canvas, and the brightest pixel each glow paints INSIDE the
 * viewport. The glows are fixed to the viewport (the consumer backdrop layer is
 * `fixed inset-0`; business and admin paint them on a `bg-fixed` body), so the
 * peak on screen is computed by sampling a 97 x 97 grid over a phone
 * (390 x 844) and a desktop (1440 x 900) viewport and painting all three glows
 * at each sample, bottom up (horizon, low UV, UV); a glow's centre outside the
 * viewport (the horizon's at 108%, the UV glow's at -15%) is never on screen.
 * "glows at their peaks, stacked" composites every glow's on-screen peak at
 * one point — an upper bound no pixel reaches, kept as the worst case. Stops
 * are interpolated in premultiplied 8-bit sRGB (browsers use Oklab for
 * `oklch()` stops; the alpha, which dominates, is linear either way).
 *
 * The sheen is `--gradient-glass-sheen`, a top-down linear fade. For a panel,
 * text is checked under the sheen's PEAK (its top edge — the worst case for a
 * short panel). A control (Button, IconButton, glass Badge) draws the same
 * sheen at `bg-size-[100%_50%]`: squeezed into its top half, so it is gone by
 * 22.5% of the control's height. Its label is checked where its glyphs start:
 * the font-size box is centred, so its top sits at (height - font size) / 2 —
 * 28% of an `sm` button (32px, 14px text), the smallest fraction of any
 * Button size; 25% of a `md` Badge (24px, 12px). The label is therefore
 * computed with the sheen at that height (zero), and, as a stricter bound, with
 * the sheen at its peak. Both the "on the page" and the "inside a glass panel"
 * placement are computed over every ground; the minimum is reported.
 *
 * The plates mirror `packages/ui/src/components/button.tsx` and `badge.tsx`:
 * a plate's alpha below must match the class it names. Not a test, never run in CI.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const configDist = resolve(here, '../../../packages/config/dist');
const { oklchToRgba } = await import(`file://${configDist}/color.js`);
const { jeigerTokens } = await import(`file://${configDist}/tailwind-preset.js`);

const { palette, semantic, gradient } = jeigerTokens;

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

/** Tailwind's `bg-x/NN`: the token's colour at its own alpha times NN%. */
function withAlpha(colour, factor) {
  return { ...colour, a: colour.a * factor };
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

function firstStop(css) {
  const m = /oklch\([^)]*\)/.exec(css);
  if (m === null) throw new Error(`no oklch stop in ${css}`);
  return m[0];
}

/** The sheen's colour at a height (0 = top), from its two stops and the end position. */
function sheenAt(css, fraction) {
  const stops = [...css.matchAll(/oklch\([^)]*\)/g)].map((m) => rgba(m[0]));
  const end = Number(/\) (\d+)%\)$/.exec(css)?.[1] ?? '100') / 100;
  const t = Math.min(fraction / end, 1);
  const [a, b] = stops;
  return { r: a.r, g: a.g, b: a.b, a: a.a + (b.a - a.a) * t };
}

/** `radial-gradient(Wx% Hy% at cx% cy%, c0, [c1 p1%,] transparent pEnd%)`. */
function parseRadial(css) {
  const m = /^radial-gradient\(([\d.]+)% ([\d.]+)% at (-?[\d.]+)% (-?[\d.]+)%, (.*)\)$/.exec(css);
  if (m === null) throw new Error(`not a radial gradient this script reads: ${css}`);
  const stops = m[5].split(/, (?=oklch|transparent)/).map((part, index) => {
    const at = /\) ([\d.]+)%$|^transparent ([\d.]+)%$/.exec(part);
    const pos = index === 0 ? 0 : Number(at?.[1] ?? at?.[2]) / 100;
    const colour = part.startsWith('transparent')
      ? { r: 0, g: 0, b: 0, a: 0 }
      : rgba(/oklch\([^)]*\)/.exec(part)[0]);
    return { pos, colour };
  });
  return { rx: +m[1] / 100, ry: +m[2] / 100, cx: +m[3] / 100, cy: +m[4] / 100, stops };
}

/** The glow's colour at a viewport point (premultiplied interpolation). */
function radialAt(g, x, y, width, height) {
  const d = Math.hypot((x - g.cx * width) / (g.rx * width), (y - g.cy * height) / (g.ry * height));
  const { stops } = g;
  if (d <= 0) return stops[0].colour;
  for (let i = 1; i < stops.length; i += 1) {
    const [a, b] = [stops[i - 1], stops[i]];
    if (d <= b.pos) {
      const t = (d - a.pos) / (b.pos - a.pos);
      const alpha = a.colour.a + (b.colour.a - a.colour.a) * t;
      if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
      const ch = (k) => (a.colour[k] * a.colour.a * (1 - t) + b.colour[k] * b.colour.a * t) / alpha;
      return { r: ch('r'), g: ch('g'), b: ch('b'), a: alpha };
    }
  }
  return { r: 0, g: 0, b: 0, a: 0 };
}

const VIEWPORTS = [
  [390, 844],
  [1440, 900],
];
const GRID = 96;

/** Button and badge plates: [label token, (tokens) => plate colour]. Mirrors the kit. */
const PLATES = {
  'Button primary': ['brand-foreground', (t) => rgba(t['glass-brand'])],
  'Button primary :hover': ['brand-foreground', (t) => withAlpha(rgba(t.brand), 0.9)],
  'Button primary :active': ['brand-foreground', (t) => rgba(t.brand)],
  'Button uv': ['uv-foreground', (t) => withAlpha(rgba(t.uv), 0.85)],
  'Button secondary / outline': ['foreground', (t) => rgba(t.glass)],
  'Button secondary :hover': ['foreground', (t) => withAlpha(rgba(t['surface-muted']), 0.6)],
  'Button ghost': ['foreground', (t) => withAlpha(rgba(t.glass), 0.5)],
  'Button danger': ['danger-foreground', (t) => rgba(t['glass-danger'])],
  'Badge glass': ['foreground', (t) => rgba(t.glass)],
};
/** Where the glyphs start, as a fraction of the sheen's own (half-height) box. */
const GLYPH_TOP = { Button: 0.28 / 0.5, Badge: 0.25 / 0.5 };

const STACKED = 'glows at their peaks, stacked';
const PANEL_TEXT = ['foreground', 'foreground-muted', 'foreground-subtle', 'link'];
const panelRows = [];
const peakRows = [];
const plateRows = [];

for (const theme of ['dark', 'light']) {
  const t = { ...semantic.dark, ...(theme === 'light' ? semantic.light : {}) };
  const g = gradient[theme];
  const canvas = rgba(t.canvas);
  const order = ['horizon-glow', 'uv-glow-low', 'uv-glow'];
  const glows = Object.fromEntries(order.map((name) => [name, parseRadial(g[name])]));
  /** Brightest on-screen pixel of one glow, and of all three painted together. */
  const peak = Object.fromEntries(order.map((name) => [name, { a: 0 }]));
  let stackedBrightest = { colour: canvas, lum: luminance(canvas) };
  for (const [width, height] of VIEWPORTS) {
    for (let i = 0; i <= GRID; i += 1) {
      for (let j = 0; j <= GRID; j += 1) {
        const [x, y] = [(width * i) / GRID, (height * j) / GRID];
        let pixel = canvas;
        for (const name of order) {
          const c = radialAt(glows[name], x, y, width, height);
          if (c.a > peak[name].a) peak[name] = c;
          if (c.a > 0) pixel = over(c, pixel);
        }
        const lum = luminance(pixel);
        if (theme === 'dark' ? lum > stackedBrightest.lum : lum < stackedBrightest.lum)
          stackedBrightest = { colour: pixel, lum };
      }
    }
  }
  const onCanvas = (c) => (c.a > 0 ? over(c, canvas) : canvas);
  const grounds = {
    canvas,
    'UV glow, on-screen peak': onCanvas(peak['uv-glow']),
    'horizon glow, on-screen peak': onCanvas(peak['horizon-glow']),
    'low UV glow, on-screen peak': onCanvas(peak['uv-glow-low']),
    'all glows, strongest pixel': stackedBrightest.colour,
    [STACKED]: over(peak['uv-glow'], over(peak['uv-glow-low'], onCanvas(peak['horizon-glow']))),
  };
  for (const name of order) {
    peakRows.push({ theme, glow: name, alpha: peak[name].a });
  }
  const glass = rgba(t.glass);
  const sheen = g['glass-sheen'];

  for (const [groundName, ground] of Object.entries(grounds)) {
    const panel = over(glass, ground);
    const panelSheen = over(sheenAt(sheen, 0), panel);
    for (const name of PANEL_TEXT) {
      const fg = rgba(t[name]);
      panelRows.push({
        theme,
        ground: groundName,
        text: name,
        ratio: Math.min(ratio(fg, panel), ratio(fg, panelSheen)),
      });
    }
  }

  for (const [plateName, [label, plateOf]] of Object.entries(PLATES)) {
    const glyphTop = GLYPH_TOP[plateName.split(' ')[0]];
    let worst = { ratio: Infinity, where: '' };
    let peakWorst = Infinity;
    let bound = Infinity;
    for (const [groundName, ground] of Object.entries(grounds)) {
      for (const [placement, base] of [
        ['page', ground],
        ['in a glass panel', over(glass, ground)],
      ]) {
        const fill = over(plateOf(t), base);
        const r = ratio(rgba(t[label]), over(sheenAt(sheen, glyphTop), fill));
        // The stacked peaks are an upper bound no pixel reaches: reported, not the verdict.
        if (groundName === STACKED) {
          bound = Math.min(bound, r);
          continue;
        }
        if (r < worst.ratio) worst = { ratio: r, where: `${groundName}, ${placement}` };
        peakWorst = Math.min(peakWorst, ratio(rgba(t[label]), over(sheenAt(sheen, 0), fill)));
      }
    }
    plateRows.push({ theme, plate: plateName, label, ...worst, peak: peakWorst, bound });
  }
}

const pad = (s, n) => String(s).padEnd(n);
console.log('On-screen glow peaks (alpha of the brightest sampled pixel)');
for (const row of peakRows) console.log(`- ${row.theme} ${row.glow}: ${row.alpha.toFixed(3)}`);
console.log('');
console.log('Panel text (glass panel; min of no sheen and sheen peak)\n');
console.log(
  `| ${pad('Theme', 5)} | ${pad('Ground under the panel', 29)} | ${pad('Text token', 17)} | Ratio | AA (4.5) |`,
);
console.log(`| ----- | ${'-'.repeat(29)} | ${'-'.repeat(17)} | ----- | -------- |`);
for (const row of panelRows) {
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.ground, 29)} | ${pad(row.text, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(row.ratio >= 4.5 ? 'pass' : '**fail**', 8)} |`,
  );
}
console.log('\nButton and badge labels (worst on-screen ground x placement)\n');
console.log(
  `| ${pad('Theme', 5)} | ${pad('Plate', 26)} | ${pad('Label token', 17)} | Ratio | ${pad('Worst at', 47)} | AA (4.5) | Under sheen peak | Stacked-peak bound |`,
);
console.log(
  `| ----- | ${'-'.repeat(26)} | ${'-'.repeat(17)} | ----- | ${'-'.repeat(47)} | -------- | ---------------- | ------------------ |`,
);
for (const row of plateRows) {
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.plate, 26)} | ${pad(row.label, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(row.where, 47)} | ${pad(row.ratio >= 4.5 ? 'pass' : '**fail**', 8)} | ${pad(row.peak.toFixed(2), 16)} | ${pad(row.bound.toFixed(2), 18)} |`,
  );
}
