/**
 * TASK-117u4 evidence (the owner's darker orange, 2026-10-21): WCAG 2.x
 * contrast of text on the page and on the effective glass panel, and of every
 * button label on its effective plate, both themes, rest / hover / pressed.
 * `../task-117u-glass-v3/contrast.mjs` plus two tables: text straight on the
 * page (no panel), and the light primary / uv labels per ground x placement.
 *
 *   pnpm --filter @jeiger/config build && node docs/evidence/task-117u-glass-final/contrast.mjs
 *
 * Every value is read from the token source (`packages/config` dist) and
 * converted oklch -> sRGB with the package's own gamut-mapped `oklchToRgba`.
 * Translucent layers are composited the way a browser paints them, in 8-bit
 * sRGB, bottom up:
 *
 *   canvas -> glows -> [glass panel -> panel lens -> panel inner light]
 *          -> plate -> plate lens -> plate inner light -> label
 *
 * The specular rim is a 1px ring at the element's edge and never under a glyph,
 * so it is not part of any text pair.
 *
 * Grounds: bare canvas, and the brightest pixel each glow paints INSIDE a phone
 * (390 x 844) and a desktop (1440 x 900) viewport (97 x 97 sample grid, all
 * three glows painted bottom up: horizon, low UV, UV). "glows at their peaks,
 * stacked" composites every glow's on-screen peak at one point — an upper
 * bound no pixel reaches, reported beside the verdict, never as it.
 *
 * The lens (`--gradient-glass-lens`) is a radial highlight centred on the top
 * edge, its vertical radius the height of its box, gone by half of it. A panel
 * draws it over its top `min(100%, 5rem)`; panel text is checked where the
 * first line can start, 12px below the top edge (the tightest padding a glass
 * surface uses: a phone header's `py-3`), in the tallest lens box (80px, the
 * worst case at a fixed height), and with no lens; the lens PEAK (the top edge,
 * where no text sits) is reported beside it as a stricter bound. A Button or
 * IconButton draws it at `bg-size-[100%_56%]`, so it is gone by 28% of the
 * control's height; a glass Badge at `[100%_50%]`, gone by 25%. A label is
 * checked at the top, the middle and the bottom of its font-size box (top at
 * (height - font size) / 2: 28% of an `sm` button, 25% of a Badge), each with
 * the lens's actual alpha there, and with the lens peak as a stricter bound.
 *
 * The inner light (`--inset-shadow-glass*`) is three inset box-shadows. Along
 * the control's vertical centre line each is `alpha * (1 - hole coverage)`,
 * with the hole the padding box grown by -spread, moved by the y offset, and
 * blurred with a Gaussian of sigma = blur / 2; the horizontal sides are far
 * from a label and ignored. Panel text is checked 12px in from the top and
 * the bottom edge.
 *
 * Both the "on the page" and the "inside a glass panel" placement of a control
 * are computed over every ground; the minimum is reported. The plates mirror
 * `packages/ui/src/components/button.tsx` and `badge.tsx`. Not a test, never
 * run in CI.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const configDist = resolve(here, '../../../packages/config/dist');
const { oklchToRgba } = await import(`file://${configDist}/color.js`);
const { jeigerTokens } = await import(`file://${configDist}/tailwind-preset.js`);

const { palette, semantic, gradient, insetShadow } = jeigerTokens;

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
  if (top.a <= 0) return bottom;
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

/** The gradient's colour at a point of its box (premultiplied interpolation). */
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

/** The lens on the centre line at a height, its box `boxHeight` tall. */
function lensAt(lens, y, boxHeight) {
  if (y >= boxHeight) return { r: 0, g: 0, b: 0, a: 0 };
  return radialAt(lens, 0.5, y, 1, boxHeight);
}

/** `inset X Y B S oklch(…)`, comma-separated. */
function parseInset(css) {
  return css.split(/, (?=inset)/).map((part) => {
    const m =
      /^inset (-?[\d.]+)(?:px)? (-?[\d.]+)(?:px)? ([\d.]+)(?:px)? (-?[\d.]+)(?:px)? (oklch\([^)]*\))$/.exec(
        part,
      );
    if (m === null) throw new Error(`not an inset shadow this script reads: ${part}`);
    return { y: +m[2], blur: +m[3], spread: +m[4], colour: rgba(m[5]) };
  });
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf). */
function phi(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496735) * t + 0.254829592) *
      t *
      Math.exp(-((x / Math.SQRT2) ** 2));
  return 0.5 * (1 + Math.sign(x) * erf);
}

/** Each inset layer's colour at height `y` of an element `height` tall. */
function insetAt(layers, y, height) {
  return layers.map(({ y: dy, blur, spread, colour }) => {
    const top = spread + dy;
    const bottom = height - spread + dy;
    const sigma = blur / 2;
    const inside =
      sigma === 0
        ? y >= top && y < bottom
          ? 1
          : 0
        : phi((y - top) / sigma) - phi((y - bottom) / sigma);
    return withAlpha(colour, Math.max(0, 1 - inside));
  });
}

function paint(base, layers) {
  return layers.reduce((acc, layer) => over(layer, acc), base);
}

const VIEWPORTS = [
  [390, 844],
  [1440, 900],
];
const GRID = 96;

/** [label token, plate colour, inner light, pressed?]. Mirrors the kit. */
const PLATES = {
  'Button primary': ['brand-foreground', (t) => rgba(t['glass-brand']), 'glass-brand'],
  'Button primary :hover': [
    'brand-foreground',
    (t) => withAlpha(rgba(t.brand), 0.9),
    'glass-brand',
  ],
  'Button primary :active': ['brand-foreground', (t) => rgba(t.brand), 'glass-brand', true],
  'Button uv': ['uv-foreground', (t) => withAlpha(rgba(t.uv), 0.85), 'glass-uv'],
  'Button uv :hover': ['uv-foreground', (t) => withAlpha(rgba(t.uv), 0.95), 'glass-uv'],
  'Button uv :active': ['uv-foreground', (t) => rgba(t.uv), 'glass-uv', true],
  'Button secondary / outline': ['foreground', (t) => rgba(t['glass-control']), 'glass'],
  'Button secondary :hover': [
    'foreground',
    (t) => withAlpha(rgba(t['surface-muted']), 0.6),
    'glass',
  ],
  'Button secondary :active': [
    'foreground',
    (t) => withAlpha(rgba(t['surface-muted']), 0.6),
    'glass',
    true,
  ],
  'Button ghost': ['foreground', (t) => withAlpha(rgba(t['glass-control']), 0.5), 'glass'],
  'Button ghost :hover': ['foreground', (t) => withAlpha(rgba(t['surface-muted']), 0.6), 'glass'],
  'Button danger': ['danger-foreground', (t) => rgba(t['glass-danger']), 'glass'],
  'Button danger :active': ['danger-foreground', (t) => rgba(t['glass-danger']), 'glass', true],
  'Badge glass': ['foreground', (t) => rgba(t['glass-control']), 'glass'],
  /* TASK-117u4: the kit's glass chip (`chipVariants`, Tag and the apps' navigation
   * chips) and the segmented switcher's resting trigger, on the same plate. */
  'Chip glass': ['foreground', (t) => rgba(t['glass-control']), 'glass'],
  'Chip glass :hover': ['foreground', (t) => withAlpha(rgba(t['surface-muted']), 0.6), 'glass'],
  'Segmented muted trigger': ['foreground-muted', (t) => rgba(t['glass-control']), 'glass'],
  'Sidebar current row': ['foreground', (t) => rgba(t['glass-control']), 'glass'],
};
/** [height px, font-size px] per control size. */
/** The lens box as a fraction of the control's height: `bg-size-[100%_56%]`, a Badge `[100%_50%]`. */
const LENS_BOX = { Button: 0.56, Badge: 0.5, Chip: 0.5, Segmented: 0.5, Sidebar: 0.5 };
const SIZES = {
  Button: [
    [32, 14],
    [40, 14],
    [48, 16],
    [56, 18],
  ],
  Badge: [
    [20, 10],
    [24, 12],
  ],
  /* h-7 / h-8.5 chips (12 / 14px). */
  Chip: [
    [28, 12],
    [34, 14],
  ],
  /* The switcher is the plate: an h-8.5 trigger + p-1 + the 1px border = 44px. */
  Segmented: [[44, 14]],
  /* py-1.5 + a 14px line (20px) + the 1px border. */
  Sidebar: [[34, 14]],
};

const STACKED = 'glows at their peaks, stacked';
const PANEL_TEXT = ['foreground', 'foreground-muted', 'foreground-subtle', 'link'];
const PANEL_INSET_PROBE = 12;
const PANEL_HEIGHT = 200;
/** A panel's lens box: `bg-size-[100%_min(100%,5rem)]`; the tallest box is the worst case at a fixed height. */
const PANEL_LENS_BOX = 80;
const panelRows = [];
const pageRows = [];
const detailRows = [];
const peakRows = [];
const plateRows = [];

for (const theme of ['dark', 'light']) {
  const t = { ...semantic.dark, ...(theme === 'light' ? semantic.light : {}) };
  const g = gradient[theme];
  const canvas = rgba(t.canvas);
  const order = ['horizon-glow', 'uv-glow-low', 'uv-glow'];
  const glows = Object.fromEntries(order.map((name) => [name, parseRadial(g[name])]));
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
  for (const name of order) peakRows.push({ theme, glow: name, alpha: peak[name].a });

  const panelFill = rgba(t.glass);
  const lens = parseRadial(g['glass-lens']);
  const lensPress = parseRadial(g['glass-lens-press']);
  const inner = Object.fromEntries(
    Object.entries(insetShadow[theme]).map(([name, css]) => [name, parseInset(css)]),
  );
  const lensPeak = lensAt(lens, 0, 1);

  /** A glass panel's backdrop where a control sits: the fill only (lens and inner light at the edges). */
  const panelUnder = (ground) => over(panelFill, ground);

  for (const [groundName, ground] of Object.entries(grounds)) {
    const panel = panelUnder(ground);
    const lensBox = paint(
      over(lensAt(lens, PANEL_INSET_PROBE, PANEL_LENS_BOX), panel),
      insetAt(inner.glass, PANEL_INSET_PROBE, PANEL_HEIGHT),
    );
    const bottom = paint(
      panel,
      insetAt(inner.glass, PANEL_HEIGHT - PANEL_INSET_PROBE, PANEL_HEIGHT),
    );
    for (const name of PANEL_TEXT) {
      const fg = rgba(t[name]);
      pageRows.push({ theme, ground: groundName, text: name, ratio: ratio(fg, ground) });
      panelRows.push({
        theme,
        ground: groundName,
        text: name,
        ratio: Math.min(ratio(fg, panel), ratio(fg, lensBox), ratio(fg, bottom)),
        peak: ratio(fg, over(lensPeak, panel)),
      });
    }
  }

  for (const [plateName, [label, plateOf, innerName, pressed]] of Object.entries(PLATES)) {
    const kind = plateName.split(' ')[0];
    const sizes = SIZES[kind];
    const plateLens = pressed === true ? lensPress : lens;
    let worst = { ratio: Infinity, where: '' };
    let peakWorst = Infinity;
    let bound = Infinity;
    for (const [groundName, ground] of Object.entries(grounds)) {
      for (const [placement, base] of [
        ['page', ground],
        ['in a glass panel', panelUnder(ground)],
      ]) {
        const fill = over(plateOf(t), base);
        let here = Infinity;
        for (const [height, font] of sizes) {
          const top = (height - font) / 2;
          for (const y of [top, height / 2, top + font]) {
            const bg = paint(
              over(lensAt(plateLens, y, height * LENS_BOX[kind]), fill),
              insetAt(inner[innerName], y, height),
            );
            const r = ratio(rgba(t[label]), bg);
            here = Math.min(here, r);
            if (groundName === STACKED) {
              bound = Math.min(bound, r);
              continue;
            }
            if (r < worst.ratio) worst = { ratio: r, where: `${groundName}, ${placement}` };
            const underPeak = paint(
              over(lensAt(plateLens, 0, 1), fill),
              insetAt(inner[innerName], y, height),
            );
            peakWorst = Math.min(peakWorst, ratio(rgba(t[label]), underPeak));
          }
        }
        if (theme === 'light' && /^Button (primary|uv)/.test(plateName))
          detailRows.push({ plate: plateName, ground: groundName, placement, ratio: here });
      }
    }
    plateRows.push({ theme, plate: plateName, label, ...worst, peak: peakWorst, bound });
  }
}

const pad = (s, n) => String(s).padEnd(n);
console.log('On-screen glow peaks (alpha of the brightest sampled pixel)');
for (const row of peakRows) console.log(`- ${row.theme} ${row.glow}: ${row.alpha.toFixed(3)}`);
console.log('');
console.log(
  'Panel text (glass panel; min of no lens, and the lens + inner light 12px from the top and the bottom edge)\n',
);
console.log(
  `| ${pad('Theme', 5)} | ${pad('Ground under the panel', 29)} | ${pad('Text token', 17)} | Ratio | AA (4.5) | Under lens peak |`,
);
console.log(
  `| ----- | ${'-'.repeat(29)} | ${'-'.repeat(17)} | ----- | -------- | --------------- |`,
);
for (const row of panelRows) {
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.ground, 29)} | ${pad(row.text, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(row.ratio >= 4.5 ? 'pass' : '**fail**', 8)} | ${pad(row.peak.toFixed(2), 15)} |`,
  );
}
console.log('\nText straight on the page (no panel)\n');
console.log(
  `| ${pad('Theme', 5)} | ${pad('Ground', 29)} | ${pad('Text token', 17)} | Ratio | AA (4.5) |`,
);
console.log(`| ----- | ${'-'.repeat(29)} | ${'-'.repeat(17)} | ----- | -------- |`);
for (const row of pageRows) {
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.ground, 29)} | ${pad(row.text, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(row.ratio >= 4.5 ? 'pass' : '**fail**', 8)} |`,
  );
}
console.log('\nButton and badge labels (worst on-screen ground x placement x size x glyph row)\n');
console.log(
  `| ${pad('Theme', 5)} | ${pad('Plate', 26)} | ${pad('Label token', 17)} | Ratio | ${pad('Worst at', 47)} | AA (4.5) | Under lens peak | Stacked-peak bound |`,
);
console.log(
  `| ----- | ${'-'.repeat(26)} | ${'-'.repeat(17)} | ----- | ${'-'.repeat(47)} | -------- | --------------- | ------------------ |`,
);
for (const row of plateRows) {
  console.log(
    `| ${pad(row.theme, 5)} | ${pad(row.plate, 26)} | ${pad(row.label, 17)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(row.where, 47)} | ${pad(row.ratio >= 4.5 ? 'pass' : '**fail**', 8)} | ${pad(row.peak.toFixed(2), 15)} | ${pad(row.bound.toFixed(2), 18)} |`,
  );
}
console.log('\nLight primary and uv labels per ground and placement (worst size x glyph row)\n');
console.log(
  `| ${pad('Plate', 26)} | ${pad('Ground', 29)} | ${pad('Placement', 16)} | Ratio | AA (4.5) |`,
);
console.log(`| ${'-'.repeat(26)} | ${'-'.repeat(29)} | ${'-'.repeat(16)} | ----- | -------- |`);
for (const row of detailRows) {
  const verdict = row.ground === STACKED ? 'bound' : row.ratio >= 4.5 ? 'pass' : '**fail**';
  console.log(
    `| ${pad(row.plate, 26)} | ${pad(row.ground, 29)} | ${pad(row.placement, 16)} | ${row.ratio.toFixed(2).padStart(5)} | ${pad(verdict, 8)} |`,
  );
}
