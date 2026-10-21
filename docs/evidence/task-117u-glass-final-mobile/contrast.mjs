/**
 * TASK-117u4 (mobile) evidence: WCAG 2.x contrast of every glass button, chip
 * and badge label on its liquid-glass plate, phone side, both themes, on the
 * owner's darker light orange (light `brand` ember-700, `uv` uv-700, 2026-10-21).
 * `../task-117u-glass-v3-mobile/contrast.mjs` with rest and pressed reported
 * apart and the glass chips (`Tag`, segmented `Tabs`, `glassChipRecipe`) added.
 *
 *   pnpm --filter @jeiger/config build && node docs/evidence/task-117u-glass-final-mobile/contrast.mjs
 *
 * Every value is read from the token source (`packages/config` dist) and the
 * plates are derived the way `packages/ui-native/src/theme.ts` and
 * `src/core/glassRecipe.ts` do:
 *
 * - primary: `glass-brand` (pressed: opaque `brand`), inner light `inset-shadow-glass-brand`;
 * - uv: `uv` at the `glass-brand` alpha (pressed: opaque `uv`), `inset-shadow-glass-uv`;
 * - danger: `glass-danger` (pressed: the same), the neutral inner light;
 * - neutral (secondary/outline/ghost/glass, glass Badge): `glass-control` over a
 *   blur, `glass` at the `PLATFORM_OVERRIDES` alpha where nothing blurs, pressed
 *   opaque `surface-muted`; the neutral inner light.
 *
 * Composited in 8-bit sRGB, bottom up, as `GlassMaterial` paints it:
 *
 *   ground -> [panel `glass`, when the control sits in a GlassSurface] -> plate
 *          -> inner light -> lens (rest `glass-lens`, pressed `glass-lens-press`) -> label
 *
 * Grounds are v2's: the bare canvas, and the canvas under each glow at its
 * peak stop (a conservative bound: the peak stop is brighter than any pixel
 * the ellipse paints on a phone). The blur averages a smooth glow into itself,
 * so it does not change the figure. The lens on a control is drawn in its top
 * half (`GlassMaterial` `compact`), so it is sampled on the centre line at the
 * top, middle and bottom of the label's font box — top at (height - font) / 2.
 * The inner light is evaluated exactly as `innerLight()` paints it (each inset
 * layer's hole blurred with sigma = blur / 2, vertical axis). The specular rim is
 * a 1-1.5pt ring at the edge and never under a glyph, so it is in no text pair.
 *
 * The "v3" column is v3's page worst from `../task-117u-glass-v3-mobile/README.md`
 * (the same formula on the tokens before the darker orange). Not a test, never
 * run in CI — `test/glass-controls.test.tsx` holds the floor.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../../../packages/config/dist');
const { oklchToRgba } = await import(`file://${dist}/color.js`);
const { jeigerTokens } = await import(`file://${dist}/tailwind-preset.js`);
const { palette, semantic, gradient, insetShadow, control } = jeigerTokens;
const UNBLURRED = { dark: 0.82, light: 0.86 };
const V3 = {
  dark: { primary: 5.0, uv: 4.97, danger: 4.59, neutral: 11.75, 'glass Badge': 11.18 },
  light: { primary: 3.44, uv: 3.26, danger: 5.0, neutral: 16.39, 'glass Badge': 17.27 },
};

const ref = (v) => {
  const m = /^var\(--color-([a-z0-9-]+)\)$/.exec(v);
  return m ? palette[m[1]] : v;
};
const rgba = (v) => {
  const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(oklchToRgba(ref(v)));
  return { r: +m[1], g: +m[2], b: +m[3], a: +m[4] };
};
const over = (t, b) => {
  if (t.a <= 0) return b;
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
const rem = (v) => Number.parseFloat(v) * 16;

/** `radial-gradient(Wx% Hy% at cx% cy%, …)`. */
function parseRadial(css) {
  const m = /^radial-gradient\(([\d.]+)% ([\d.]+)% at (-?[\d.]+)% (-?[\d.]+)%, (.*)\)$/.exec(css);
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

/** The lens on the centre line `y` points down, its box `box` tall. */
function lensAt(g, y, box) {
  if (y >= box) return { r: 0, g: 0, b: 0, a: 0 };
  const d = Math.abs(y - g.cy * box) / (g.ry * box);
  const { stops } = g;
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

function parseInset(css) {
  return css.split(/, (?=inset)/).map((part) => {
    const m =
      /^inset 0(?:px)? (-?[\d.]+)(?:px)? ([\d.]+)(?:px)? (-?[\d.]+)(?:px)? (oklch\([^)]*\))$/.exec(
        part,
      );
    return { y: +m[1], blur: +m[2], spread: +m[3], colour: rgba(m[4]) };
  });
}

function phi(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496735) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  return 0.5 * (1 + Math.sign(x) * erf);
}

function insetAt(layers, y, height) {
  return layers.map(({ y: dy, blur, spread, colour }) => {
    const sigma = blur / 2;
    const inside = phi((y - (spread + dy)) / sigma) - phi((y - (height - spread + dy)) / sigma);
    return { ...colour, a: colour.a * Math.max(0, 1 - inside) };
  });
}

const paint = (base, layers) => layers.reduce((acc, layer) => over(layer, acc), base);

const SIZES = {
  Button: [
    [rem(control.sm), 14],
    [rem(control.md), 14],
    [rem(control.lg), 14],
    [rem(control.xl), 16],
  ],
  Badge: [
    [20, 12],
    [24, 12],
  ],
};

const rows = [];
for (const theme of ['dark', 'light']) {
  const t = { ...semantic.dark, ...(theme === 'light' ? semantic.light : {}) };
  const g = gradient[theme];
  const canvas = rgba(t.canvas);
  const grounds = { canvas };
  for (const k of ['horizon-glow', 'uv-glow', 'uv-glow-low'])
    grounds[k] = over(rgba(firstStop(g[k])), canvas);
  const plateAlpha = rgba(t['glass-brand']).a;
  const at = (v, a) => ({ ...rgba(v), a });
  const inner = Object.fromEntries(
    Object.entries(insetShadow[theme]).map(([k, css]) => [k, parseInset(css)]),
  );
  const lens = { rest: parseRadial(g['glass-lens']), pressed: parseRadial(g['glass-lens-press']) };
  const panel = rgba(t.glass);

  const plates = {
    primary: {
      fg: t['brand-foreground'],
      inner: inner['glass-brand'],
      fills: { rest: rgba(t['glass-brand']), pressed: at(t.brand, 1) },
    },
    uv: {
      fg: t['uv-foreground'],
      inner: inner['glass-uv'],
      fills: { rest: at(t.uv, plateAlpha), pressed: at(t.uv, 1) },
    },
    danger: {
      fg: t['danger-foreground'],
      inner: inner.glass,
      fills: { rest: rgba(t['glass-danger']), pressed: rgba(t['glass-danger']) },
    },
    neutral: {
      fg: t.foreground,
      inner: inner.glass,
      fills: {
        rest: rgba(t['glass-control']),
        'rest, unblurred': at(t.glass, UNBLURRED[theme]),
        pressed: at(t['surface-muted'], 1),
      },
    },
    // A selected chip or segment inverts (`glassChipRecipe`); off, it is `neutral`.
    'chip, on': {
      fg: t['foreground-inverse'],
      inner: inner.glass,
      fills: { rest: at(t.foreground, 1), pressed: at(t.foreground, 1) },
    },
  };

  for (const [name, p] of Object.entries(plates)) {
    const kinds = name === 'neutral' ? ['Button', 'Badge'] : ['Button'];
    for (const kind of kinds) {
      const fg = rgba(p.fg);
      // worst[state][placement] = { r, where }
      const worst = {};
      for (const [stateName, fill] of Object.entries(p.fills)) {
        if (kind === 'Badge' && stateName === 'pressed') continue;
        const state = stateName === 'pressed' ? 'pressed' : 'rest';
        const l = state === 'pressed' ? lens.pressed : lens.rest;
        for (const [gname, ground] of Object.entries(grounds)) {
          for (const [placement, base] of [
            ['page', ground],
            ['panel', over(panel, ground)],
          ]) {
            const plate = over(fill, base);
            for (const [height, font] of SIZES[kind]) {
              const top = (height - font) / 2;
              for (const y of [top, height / 2, top + font]) {
                const bg = over(
                  lensAt(l, y, height / 2),
                  paint(plate, insetAt(p.inner, y, height)),
                );
                const r = ratio(fg, bg);
                worst[state] ??= {};
                const cell = (worst[state][placement] ??= { r: Infinity, where: '' });
                if (r < cell.r) {
                  cell.r = r;
                  cell.where = `${stateName}/${gname}, ${height}pt`;
                }
              }
            }
          }
        }
      }
      const label =
        kind === 'Badge' ? 'glass Badge' : name === 'neutral' ? 'neutral (and chip, off)' : name;
      rows.push({
        theme,
        plate: label,
        worst,
        v3: V3[theme][kind === 'Badge' ? 'glass Badge' : name] ?? null,
      });
    }
  }
}

const f = (cell) => (cell === undefined ? '—' : cell.r.toFixed(2));
console.log(
  '| Theme | Plate | rest, page | rest, in a panel | pressed, page | pressed, in a panel | worst at | v3 page worst | AA |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  const cells = [
    r.worst.rest?.page,
    r.worst.rest?.panel,
    r.worst.pressed?.page,
    r.worst.pressed?.panel,
  ];
  const present = cells.filter((c) => c !== undefined);
  const min = present.reduce((a, c) => (c.r < a.r ? c : a));
  console.log(
    `| ${r.theme} | ${r.plate} | ${cells.map(f).join(' | ')} | ${min.where} | ${r.v3 === null ? '—' : r.v3.toFixed(2)} | ${min.r >= 4.5 ? 'pass' : '**fail**'} |`,
  );
}
