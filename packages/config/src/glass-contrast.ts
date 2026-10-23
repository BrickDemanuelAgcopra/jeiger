/**
 * WCAG 2.x contrast of every text token and every glass label in the product,
 * over every ground the liquid glass can sit on, both themes, web and phone
 * (TASK-117v, ADR-012 §6 "AA on glass").
 *
 * One computation, three readers: `docs/evidence/task-117u-glass-final/contrast.mjs`
 * and `docs/evidence/task-117u-glass-final-mobile/contrast.mjs` print it (and
 * exit non-zero on a failing row), `test/glass-contrast.test.ts` here and
 * `packages/ui-native/test/glass-contrast.test.ts` fail CI on it. Every value is
 * read from the token tree and converted oklch -> sRGB with the package's own
 * gamut-mapped `oklchToRgba`; translucent layers are composited the way a
 * browser paints them, in 8-bit sRGB, bottom up:
 *
 *   canvas -> glows -> [glass panel -> panel lens -> panel inner light]
 *          -> plate -> plate lens -> plate inner light -> label
 *
 * The specular rim is a 1px ring at the element's edge and never under a glyph,
 * so it is in no text pair.
 *
 * ## Grounds
 *
 * Web: the bare canvas; the brightest pixel each glow paints inside a phone
 * (390 x 844) and a desktop (1440 x 900) viewport (97 x 97 sample grid); the
 * strongest pixel of all three painted together; and **every glow's on-screen
 * peak composited at one point** ("glows at their peaks, stacked"). No pixel
 * reaches the stacked ground (the glows' peaks sit at three different edges),
 * and it is gated anyway: the prod reviewer's rule for TASK-117v.
 *
 * Phone: the bare canvas, the canvas under each glow's first (peak) stop —
 * brighter than any pixel the ellipse paints on a phone — and the three peak
 * stops stacked.
 *
 * ## Placements
 *
 * - `page` — text straight on the ground.
 * - `glass panel` — the panel fill over the ground, with the lens and inner
 *   light where the first line can start (12px below the top edge, the
 *   tightest padding a glass surface uses) and 12px above the bottom edge; the
 *   minimum is reported. The lens is sized to its tallest box (80px).
 * - `nested outline panel` — a panel inside glass drops its own glass
 *   (`bg-transparent`, no lens, no inner light), so its ground is the glass
 *   fill alone.
 * - `solid surface` / `solid surface-muted` — the opaque cards, and what every
 *   glass surface falls back to (reduced transparency, more contrast, forced
 *   colours). Ground-independent.
 *
 * ## Gated and open
 *
 * The neutral text tokens and every control label are **gated**: a row under
 * 4.5:1 fails the tests. The status and accent colours used as text
 * (`danger`, `success`, `warning`, `brand`, `uv`) are computed over the same
 * grounds and reported as **open**: closing them needs a darker or lighter step
 * of a status hue the palette does not have, which is the owner's decision
 * (PRD §12 q1234), not this table's.
 */

import { oklchToRgba } from './color.js';
import { jeigerTokens } from './tailwind-preset.js';

/** WCAG 2.1 SC 1.4.3 for body text. No row here is large text. */
export const AA_TEXT = 4.5;

export type ContrastTheme = 'dark' | 'light';
export type ContrastPlatform = 'web' | 'native';

type Css = Readonly<Record<string, string>>;

/** The slice of `jeigerTokens` the computation reads, so a test can pass a variant. */
export interface ContrastTokens {
  readonly palette: Css;
  readonly semantic: { readonly dark: Css; readonly light: Css };
  readonly gradient: { readonly dark: Css; readonly light: Css };
  readonly insetShadow: { readonly dark: Css; readonly light: Css };
  readonly control: Css;
}

export interface ContrastRow {
  readonly platform: ContrastPlatform;
  readonly theme: ContrastTheme;
  /** `text` for a token drawn on a ground; `label` for a control's label on its plate. */
  readonly kind: 'text' | 'label';
  /** `page`, `glass panel`, … for text; the control and state for a label. */
  readonly placement: string;
  readonly ground: string;
  /** The text token (a label row names its label token). */
  readonly text: string;
  readonly ratio: number;
  /** For a label: the size and glyph row of the worst sample. */
  readonly where: string;
  readonly minimum: number;
  /** Gated rows fail the tests under `minimum`; open rows are reported only. */
  readonly gated: boolean;
}

/** The neutral text tokens every surface draws as running text. Gated. */
export const GATED_TEXT = [
  'foreground',
  'foreground-muted',
  'foreground-subtle',
  'link',
  'link-hover',
] as const;

/** Status and accent colours used as text. Reported, not gated (see the header). */
export const OPEN_TEXT = ['danger', 'success', 'warning', 'brand', 'uv'] as const;

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const CLEAR: Rgba = { r: 0, g: 0, b: 0, a: 0 };

function resolver(tokens: ContrastTokens) {
  return (value: string): string => {
    const ref = /^var\(--color-([a-z0-9-]+)\)$/.exec(value);
    if (ref === null) return value;
    const target = tokens.palette[ref[1]!];
    if (target === undefined) throw new Error(`unknown palette ref ${value}`);
    return target;
  };
}

function rgbaOf(css: string): Rgba {
  const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(oklchToRgba(css));
  if (m === null) throw new Error(`not a colour: ${css}`);
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
}

/** Tailwind's `bg-x/NN`: the colour at its own alpha times NN%. */
function withAlpha(colour: Rgba, factor: number): Rgba {
  return { ...colour, a: colour.a * factor };
}

function over(top: Rgba, bottom: Rgba): Rgba {
  if (top.a <= 0) return bottom;
  const mix = (t: number, b: number) => Math.round(t * top.a + b * (1 - top.a));
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

/** One sRGB channel, 0-255, to linear light. */
function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance({ r, g, b }: Rgba): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The WCAG contrast ratio of two opaque colours. */
export function contrastRatio(
  fg: { r: number; g: number; b: number },
  bg: { r: number; g: number; b: number },
): number {
  const [hi, lo] = [luminance({ ...fg, a: 1 }), luminance({ ...bg, a: 1 })].toSorted(
    (x, y) => y - x,
  );
  return (hi! + 0.05) / (lo! + 0.05);
}

interface Stop {
  pos: number;
  colour: Rgba;
}
interface Radial {
  rx: number;
  ry: number;
  cx: number;
  cy: number;
  stops: Stop[];
}

/** `radial-gradient(Wx% Hy% at cx% cy%, c0, [c1 p1%,] transparent pEnd%)`. */
function parseRadial(css: string): Radial {
  const m = /^radial-gradient\(([\d.]+)% ([\d.]+)% at (-?[\d.]+)% (-?[\d.]+)%, (.*)\)$/.exec(css);
  if (m === null) throw new Error(`not a radial gradient this reads: ${css}`);
  const stops = m[5]!.split(/, (?=oklch|transparent)/).map((part, index) => {
    const at = /\) ([\d.]+)%$|^transparent ([\d.]+)%$/.exec(part);
    const pos = index === 0 ? 0 : Number(at?.[1] ?? at?.[2]) / 100;
    const colour = part.startsWith('transparent') ? CLEAR : rgbaOf(/oklch\([^)]*\)/.exec(part)![0]);
    return { pos, colour };
  });
  return {
    rx: Number(m[1]) / 100,
    ry: Number(m[2]) / 100,
    cx: Number(m[3]) / 100,
    cy: Number(m[4]) / 100,
    stops,
  };
}

/** The gradient's colour at a point of its box (premultiplied interpolation). */
function radialAt(g: Radial, x: number, y: number, width: number, height: number): Rgba {
  const d = Math.hypot((x - g.cx * width) / (g.rx * width), (y - g.cy * height) / (g.ry * height));
  const { stops } = g;
  if (d <= 0) return stops[0]!.colour;
  for (let i = 1; i < stops.length; i += 1) {
    const [a, b] = [stops[i - 1]!, stops[i]!];
    if (d <= b.pos) {
      const t = (d - a.pos) / (b.pos - a.pos);
      const alpha = a.colour.a + (b.colour.a - a.colour.a) * t;
      if (alpha <= 0) return CLEAR;
      const ch = (k: 'r' | 'g' | 'b') =>
        (a.colour[k] * a.colour.a * (1 - t) + b.colour[k] * b.colour.a * t) / alpha;
      return { r: ch('r'), g: ch('g'), b: ch('b'), a: alpha };
    }
  }
  return CLEAR;
}

/** The lens on the centre line at a height, its box `boxHeight` tall. */
function lensAt(lens: Radial, y: number, boxHeight: number): Rgba {
  if (y >= boxHeight) return CLEAR;
  return radialAt(lens, 0.5, y, 1, boxHeight);
}

interface Inset {
  y: number;
  blur: number;
  spread: number;
  colour: Rgba;
}

/** `inset X Y B S oklch(…)`, comma-separated. */
function parseInset(css: string): Inset[] {
  return css.split(/, (?=inset)/).map((part) => {
    const m =
      /^inset (-?[\d.]+)(?:px)? (-?[\d.]+)(?:px)? ([\d.]+)(?:px)? (-?[\d.]+)(?:px)? (oklch\([^)]*\))$/.exec(
        part,
      );
    if (m === null) throw new Error(`not an inset shadow this reads: ${part}`);
    return {
      y: Number(m[2]),
      blur: Number(m[3]),
      spread: Number(m[4]),
      colour: rgbaOf(m[5]!),
    };
  });
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf). */
function phi(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496735) * t + 0.254829592) *
      t *
      Math.exp(-((x / Math.SQRT2) ** 2));
  return 0.5 * (1 + Math.sign(x) * erf);
}

/**
 * Each inset layer's colour at height `y` of an element `height` tall: along the
 * vertical centre line a layer is `alpha * (1 - hole coverage)`, the hole the
 * padding box grown by -spread, moved by the y offset, blurred with a Gaussian
 * of sigma = blur / 2.
 */
function insetAt(layers: readonly Inset[], y: number, height: number): Rgba[] {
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

function paint(base: Rgba, layers: readonly Rgba[]): Rgba {
  return layers.reduce((acc, layer) => over(layer, acc), base);
}

const STACKED = 'glows at their peaks, stacked';
const PANEL_INSET_PROBE = 12;
const PANEL_HEIGHT = 200;
const PANEL_LENS_BOX = 80;
const GLOWS = ['horizon-glow', 'uv-glow-low', 'uv-glow'] as const;

interface Theme {
  t: Css;
  colour: (name: string) => Rgba;
  g: Css;
  inner: Record<string, Inset[]>;
  lens: Radial;
  lensPress: Radial;
}

function themeOf(tokens: ContrastTokens, theme: ContrastTheme): Theme {
  const resolve = resolver(tokens);
  const t = { ...tokens.semantic.dark, ...(theme === 'light' ? tokens.semantic.light : {}) };
  const colour = (name: string) => {
    const value = t[name];
    if (value === undefined) throw new Error(`unknown semantic token ${name}`);
    return rgbaOf(resolve(value));
  };
  const g = tokens.gradient[theme];
  const inner = Object.fromEntries(
    Object.entries(tokens.insetShadow[theme]).map(([name, css]) => [name, parseInset(css)]),
  );
  return {
    t,
    colour,
    g,
    inner,
    lens: parseRadial(g['glass-lens']!),
    lensPress: parseRadial(g['glass-lens-press']!),
  };
}

/** The web grounds: canvas, each glow's on-screen peak, the strongest pixel, the stacked peaks. */
/** Web viewports: a phone and a desktop. */
const WEB_VIEWPORTS = [
  [390, 844],
  [1440, 900],
] as const;

/** Phone screens a `GlassScene` fills: small, common and large portrait, and landscape. */
const NATIVE_VIEWPORTS = [
  [360, 640],
  [390, 844],
  [430, 932],
  [844, 390],
] as const;

function groundsOf(
  th: Theme,
  theme: ContrastTheme,
  viewports: readonly (readonly [number, number])[],
): Record<string, Rgba> {
  const canvas = th.colour('canvas');
  const glows = Object.fromEntries(GLOWS.map((name) => [name, parseRadial(th.g[name]!)]));
  const peak: Record<string, Rgba> = Object.fromEntries(GLOWS.map((name) => [name, CLEAR]));
  let strongest = { colour: canvas, lum: luminance(canvas) };
  const grid = 96;
  for (const [width, height] of viewports) {
    for (let i = 0; i <= grid; i += 1) {
      for (let j = 0; j <= grid; j += 1) {
        const [x, y] = [(width * i) / grid, (height * j) / grid];
        let pixel = canvas;
        for (const name of GLOWS) {
          const c = radialAt(glows[name]!, x, y, width, height);
          if (c.a > peak[name]!.a) peak[name] = c;
          if (c.a > 0) pixel = over(c, pixel);
        }
        const lum = luminance(pixel);
        if (theme === 'dark' ? lum > strongest.lum : lum < strongest.lum)
          strongest = { colour: pixel, lum };
      }
    }
  }
  const onCanvas = (c: Rgba) => over(c, canvas);
  return {
    canvas,
    'UV glow, on-screen peak': onCanvas(peak['uv-glow']!),
    'horizon glow, on-screen peak': onCanvas(peak['horizon-glow']!),
    'low UV glow, on-screen peak': onCanvas(peak['uv-glow-low']!),
    'all glows, strongest pixel': strongest.colour,
    [STACKED]: over(peak['uv-glow']!, over(peak['uv-glow-low']!, onCanvas(peak['horizon-glow']!))),
  };
}

/** The alpha of each glow's brightest on-screen pixel, for the evidence header. */
export function glowPeaks(
  tokens: ContrastTokens = jeigerTokens,
): { theme: ContrastTheme; glow: string; alpha: number }[] {
  const rows: { theme: ContrastTheme; glow: string; alpha: number }[] = [];
  for (const theme of ['dark', 'light'] as const) {
    const th = themeOf(tokens, theme);
    for (const name of GLOWS) {
      const glow = parseRadial(th.g[name]!);
      let alpha = 0;
      for (const [width, height] of [
        [390, 844],
        [1440, 900],
      ] as const)
        for (let i = 0; i <= 96; i += 1)
          for (let j = 0; j <= 96; j += 1)
            alpha = Math.max(
              alpha,
              radialAt(glow, (width * i) / 96, (height * j) / 96, width, height).a,
            );
      rows.push({ theme, glow: name, alpha });
    }
  }
  return rows;
}

/** Text tokens on the page, in a glass panel, in a nested panel and on the solid cards. */
function textRows(
  platform: ContrastPlatform,
  theme: ContrastTheme,
  th: Theme,
  grounds: Record<string, Rgba>,
  panels: Record<string, (ground: Rgba) => Rgba[]>,
): ContrastRow[] {
  const rows: ContrastRow[] = [];
  const push = (placement: string, ground: string, text: string, ratio: number) =>
    rows.push({
      platform,
      theme,
      kind: 'text',
      placement,
      ground,
      text,
      ratio,
      where: '',
      minimum: AA_TEXT,
      gated: (GATED_TEXT as readonly string[]).includes(text),
    });
  for (const text of [...GATED_TEXT, ...OPEN_TEXT]) {
    const fg = th.colour(text);
    for (const [groundName, ground] of Object.entries(grounds)) {
      push('page', groundName, text, contrastRatio(fg, ground));
      for (const [placement, backdrops] of Object.entries(panels)) {
        const ratios = backdrops(ground).map((bg) => contrastRatio(fg, bg));
        push(placement, groundName, text, Math.min(...ratios));
      }
    }
    for (const solid of ['surface', 'surface-muted']) {
      push(`solid ${solid}`, 'opaque', text, contrastRatio(fg, th.colour(solid)));
    }
  }
  return rows;
}

/** A glass panel's backdrops at the text probes: no lens, lens + inner top, inner bottom. */
function panelBackdrops(th: Theme, fill: Rgba, lensBox = PANEL_LENS_BOX) {
  return (ground: Rgba): Rgba[] => {
    const panel = over(fill, ground);
    return [
      panel,
      paint(
        over(lensAt(th.lens, PANEL_INSET_PROBE, lensBox), panel),
        insetAt(th.inner.glass!, PANEL_INSET_PROBE, PANEL_HEIGHT),
      ),
      paint(panel, insetAt(th.inner.glass!, PANEL_HEIGHT - PANEL_INSET_PROBE, PANEL_HEIGHT)),
    ];
  };
}

type PlateFill = (th: Theme) => Rgba;
interface Plate {
  label: string;
  fill: PlateFill;
  inner: string;
  pressed?: boolean;
  kind: keyof typeof WEB_SIZES;
}

/** [height px, font-size px] per control kind (`button.tsx`, `badge.tsx`, `lib/chip.ts`). */
const WEB_SIZES = {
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
} as const;

/** The lens box as a fraction of the control's height: `bg-size-[100%_56%]`, the rest `[100%_50%]`. */
const WEB_LENS_BOX: Record<keyof typeof WEB_SIZES, number> = {
  Button: 0.56,
  Badge: 0.5,
  Chip: 0.5,
  Segmented: 0.5,
  Sidebar: 0.5,
};

const c =
  (name: string): PlateFill =>
  (th) =>
    th.colour(name);
const ca =
  (name: string, factor: number): PlateFill =>
  (th) =>
    withAlpha(th.colour(name), factor);
/** The colour at an absolute alpha (the phone's plates). */
const at =
  (name: string, a: number): PlateFill =>
  (th) => ({ ...th.colour(name), a });

/** The web plates, mirroring `packages/ui/src/components/button.tsx`, `badge.tsx` and `lib/chip.ts`. */
const WEB_PLATES: Record<string, Plate> = {
  'Button primary': {
    label: 'brand-foreground',
    fill: c('glass-brand'),
    inner: 'glass-brand',
    kind: 'Button',
  },
  'Button primary :hover': {
    label: 'brand-foreground',
    fill: ca('brand', 0.9),
    inner: 'glass-brand',
    kind: 'Button',
  },
  'Button primary :active': {
    label: 'brand-foreground',
    fill: c('brand'),
    inner: 'glass-brand',
    pressed: true,
    kind: 'Button',
  },
  'Button uv': { label: 'uv-foreground', fill: ca('uv', 0.85), inner: 'glass-uv', kind: 'Button' },
  'Button uv :hover': {
    label: 'uv-foreground',
    fill: ca('uv', 0.95),
    inner: 'glass-uv',
    kind: 'Button',
  },
  'Button uv :active': {
    label: 'uv-foreground',
    fill: c('uv'),
    inner: 'glass-uv',
    pressed: true,
    kind: 'Button',
  },
  'Button secondary / outline': {
    label: 'foreground',
    fill: c('glass-control'),
    inner: 'glass',
    kind: 'Button',
  },
  'Button secondary :hover': {
    label: 'foreground',
    fill: ca('surface-muted', 0.6),
    inner: 'glass',
    kind: 'Button',
  },
  'Button secondary :active': {
    label: 'foreground',
    fill: ca('surface-muted', 0.6),
    inner: 'glass',
    pressed: true,
    kind: 'Button',
  },
  'Button ghost': {
    label: 'foreground',
    fill: ca('glass-control', 0.5),
    inner: 'glass',
    kind: 'Button',
  },
  'Button ghost :hover': {
    label: 'foreground',
    fill: ca('surface-muted', 0.6),
    inner: 'glass',
    kind: 'Button',
  },
  'Button danger': {
    label: 'danger-foreground',
    fill: c('glass-danger'),
    inner: 'glass',
    kind: 'Button',
  },
  'Button danger :active': {
    label: 'danger-foreground',
    fill: c('glass-danger'),
    inner: 'glass',
    pressed: true,
    kind: 'Button',
  },
  'Badge glass': { label: 'foreground', fill: c('glass-control'), inner: 'glass', kind: 'Badge' },
  'Chip glass': { label: 'foreground', fill: c('glass-control'), inner: 'glass', kind: 'Chip' },
  'Chip glass :hover': {
    label: 'foreground',
    fill: ca('surface-muted', 0.6),
    inner: 'glass',
    kind: 'Chip',
  },
  'Segmented muted trigger': {
    label: 'foreground-muted',
    fill: c('glass-control'),
    inner: 'glass',
    kind: 'Segmented',
  },
  'Sidebar current row': {
    label: 'foreground',
    fill: c('glass-control'),
    inner: 'glass',
    kind: 'Sidebar',
  },
};

/**
 * What a glass control falls back to under `prefers-reduced-transparency`,
 * `prefers-contrast: more` (packages/ui `tokens.css`): an opaque plate, no
 * lens, no inner light. `[label, plate]`.
 */
export const WEB_FALLBACK_PLATES: Readonly<Record<string, readonly [string, string]>> = {
  'Button primary (fallback)': ['brand-foreground', 'brand'],
  'Button uv (fallback)': ['uv-foreground', 'uv'],
  'Button danger (fallback)': ['danger', 'surface'],
  'neutral control, chip, badge (fallback)': ['foreground', 'surface'],
  'Segmented muted trigger (fallback)': ['foreground-muted', 'surface'],
  'Chip selected': ['foreground-inverse', 'foreground'],
};

function labelRow(
  platform: ContrastPlatform,
  theme: ContrastTheme,
  placement: string,
  ground: string,
  text: string,
  ratio: number,
  where: string,
): ContrastRow {
  return {
    platform,
    theme,
    kind: 'label',
    placement,
    ground,
    text,
    ratio,
    where,
    minimum: AA_TEXT,
    gated: true,
  };
}

/** Every web row, both themes. */
export function webContrastRows(tokens: ContrastTokens = jeigerTokens): ContrastRow[] {
  const rows: ContrastRow[] = [];
  for (const theme of ['dark', 'light'] as const) {
    const th = themeOf(tokens, theme);
    const grounds = groundsOf(th, theme, WEB_VIEWPORTS);
    const glass = th.colour('glass');
    const panel = panelBackdrops(th, glass);
    rows.push(
      ...textRows('web', theme, th, grounds, {
        'glass panel': panel,
        'nested outline panel': (ground) => [over(glass, ground)],
      }),
    );

    for (const [plateName, plate] of Object.entries(WEB_PLATES)) {
      const sizes = WEB_SIZES[plate.kind];
      const plateLens = plate.pressed === true ? th.lensPress : th.lens;
      const fg = th.colour(plate.label);
      for (const [groundName, ground] of Object.entries(grounds)) {
        for (const [placement, base] of [
          ['page', ground],
          ['in a glass panel', over(glass, ground)],
        ] as const) {
          const fill = over(plate.fill(th), base);
          let worst = { ratio: Infinity, where: '' };
          for (const [height, font] of sizes) {
            const top = (height - font) / 2;
            for (const [row, y] of [
              ['top', top],
              ['middle', height / 2],
              ['bottom', top + font],
            ] as const) {
              const bg = paint(
                over(lensAt(plateLens, y, height * WEB_LENS_BOX[plate.kind]), fill),
                insetAt(th.inner[plate.inner]!, y, height),
              );
              const ratio = contrastRatio(fg, bg);
              if (ratio < worst.ratio)
                worst = { ratio, where: `${height}px, ${row} of the glyphs` };
            }
          }
          rows.push(
            labelRow(
              'web',
              theme,
              `${plateName}, ${placement}`,
              groundName,
              plate.label,
              worst.ratio,
              worst.where,
            ),
          );
        }
      }
    }
    for (const [plateName, [label, plateToken]] of Object.entries(WEB_FALLBACK_PLATES)) {
      rows.push(
        labelRow(
          'web',
          theme,
          plateName,
          'opaque',
          label,
          contrastRatio(th.colour(label), th.colour(plateToken)),
          '',
        ),
      );
    }
  }
  return rows;
}

/** The phone's platform alphas, read from `packages/ui-native/src/theme.ts` by its caller. */
export interface NativeOptions {
  /** `PLATFORM_OVERRIDES.glass`: the glass alpha where nothing blurs. */
  readonly unblurredAlpha: { readonly dark: number; readonly light: number };
  /** `theme.glass.lensPanelBox`. */
  readonly lensPanelBox: number;
}

const rem = (v: string) => Number.parseFloat(v) * 16;

/**
 * Every phone row, both themes: text on the `ScreenBackdrop`, in a
 * `GlassSurface` (over a drawn blur: the `glass` token's own alpha; where
 * nothing blurs: the platform alpha; reduced transparency: opaque `surface`),
 * in a `Card variant="glass"` (the platform alpha, no blur), and every glass
 * control's label as `GlassMaterial` paints it (`glassRecipe`, rest and
 * pressed, on the page and in a panel, plus the reduced-transparency solids).
 */
export function nativeContrastRows(
  options: NativeOptions,
  tokens: ContrastTokens = jeigerTokens,
): ContrastRow[] {
  const rows: ContrastRow[] = [];
  for (const theme of ['dark', 'light'] as const) {
    const th = themeOf(tokens, theme);
    const grounds = groundsOf(th, theme, NATIVE_VIEWPORTS);
    const glass = th.colour('glass');
    const unblurred = { ...glass, a: options.unblurredAlpha[theme] };
    rows.push(
      ...textRows('native', theme, th, grounds, {
        'GlassSurface (blurred)': panelBackdrops(th, glass, options.lensPanelBox),
        'GlassSurface (unblurred)': panelBackdrops(th, unblurred, options.lensPanelBox),
        'glass Card': (ground) => [over(unblurred, ground)],
      }),
    );

    const plateAlpha = th.colour('glass-brand').a;
    const plates: Record<
      string,
      { label: string; inner: string; fills: Record<string, PlateFill> }
    > = {
      primary: {
        label: 'brand-foreground',
        inner: 'glass-brand',
        fills: { rest: c('glass-brand'), pressed: at('brand', 1) },
      },
      uv: {
        label: 'uv-foreground',
        inner: 'glass-uv',
        fills: { rest: at('uv', plateAlpha), pressed: at('uv', 1) },
      },
      danger: {
        label: 'danger-foreground',
        inner: 'glass',
        fills: { rest: c('glass-danger'), pressed: c('glass-danger') },
      },
      'neutral (and chip, off)': {
        label: 'foreground',
        inner: 'glass',
        fills: {
          rest: c('glass-control'),
          'rest, unblurred': () => unblurred,
          pressed: at('surface-muted', 1),
        },
      },
      'chip, on': {
        label: 'foreground-inverse',
        inner: 'glass',
        fills: { rest: at('foreground', 1) },
      },
    };
    const sizes = {
      Button: [
        [rem(tokens.control.sm!), 14],
        [rem(tokens.control.md!), 14],
        [rem(tokens.control.lg!), 14],
        [rem(tokens.control.xl!), 16],
      ],
      Badge: [
        [20, 12],
        [24, 12],
      ],
    } as const;
    for (const [name, plate] of Object.entries(plates)) {
      const fg = th.colour(plate.label);
      for (const kind of name.startsWith('neutral')
        ? (['Button', 'Badge'] as const)
        : (['Button'] as const)) {
        for (const [state, fillOf] of Object.entries(plate.fills)) {
          if (kind === 'Badge' && state === 'pressed') continue;
          const lens = state === 'pressed' ? th.lensPress : th.lens;
          for (const [groundName, ground] of Object.entries(grounds)) {
            for (const [placement, base] of [
              ['page', ground],
              ['in a panel', over(glass, ground)],
            ] as const) {
              const fill = over(fillOf(th), base);
              let worst = { ratio: Infinity, where: '' };
              for (const [height, font] of sizes[kind]) {
                const top = (height - font) / 2;
                for (const [row, y] of [
                  ['top', top],
                  ['middle', height / 2],
                  ['bottom', top + font],
                ] as const) {
                  const bg = over(
                    lensAt(lens, y, height / 2),
                    paint(fill, insetAt(th.inner[plate.inner]!, y, height)),
                  );
                  const ratio = contrastRatio(fg, bg);
                  if (ratio < worst.ratio)
                    worst = { ratio, where: `${height}pt, ${row} of the glyphs` };
                }
              }
              const label = kind === 'Badge' ? 'glass Badge' : name;
              rows.push(
                labelRow(
                  'native',
                  theme,
                  `${label}, ${state}, ${placement}`,
                  groundName,
                  plate.label,
                  worst.ratio,
                  worst.where,
                ),
              );
            }
          }
        }
      }
    }
    for (const [plateName, [label, plateToken]] of Object.entries(NATIVE_FALLBACK_PLATES)) {
      rows.push(
        labelRow(
          'native',
          theme,
          plateName,
          'opaque',
          label,
          contrastRatio(th.colour(label), th.colour(plateToken)),
          '',
        ),
      );
    }
  }
  return rows;
}

/**
 * `glassRecipe(theme, tone).solid` and its label, the controls a phone draws
 * under Reduce Transparency (`packages/ui-native/src/core/glassRecipe.ts`).
 * `[label, fill]`, rest and pressed.
 */
export const NATIVE_FALLBACK_PLATES: Readonly<Record<string, readonly [string, string]>> = {
  'primary, reduced transparency': ['brand-foreground', 'brand'],
  'primary, reduced transparency, pressed': ['brand-foreground', 'brand-press'],
  'uv, reduced transparency': ['uv-foreground', 'uv'],
  'uv, reduced transparency, pressed': ['uv-foreground', 'uv-hover'],
  'danger, reduced transparency': ['danger', 'surface'],
  'danger, reduced transparency, pressed': ['danger', 'surface'],
  'neutral, reduced transparency': ['foreground', 'surface-muted'],
  'neutral, reduced transparency, pressed': ['foreground', 'surface-sunken'],
};

/** The gated rows under their minimum. */
export function failingRows(rows: readonly ContrastRow[]): ContrastRow[] {
  return rows.filter((row) => row.gated && row.ratio < row.minimum);
}

/** The contrast of two opaque semantic tokens in a theme (`brand-foreground` on `brand`). */
export function tokenPairRatio(
  theme: ContrastTheme,
  fg: string,
  bg: string,
  tokens: ContrastTokens = jeigerTokens,
): number {
  const th = themeOf(tokens, theme);
  return contrastRatio(th.colour(fg), th.colour(bg));
}
