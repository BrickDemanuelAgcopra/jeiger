// TASK-117u contrast: text tokens on glass composited over canvas and over the glow peaks.
// Run from anywhere after `pnpm --filter @jeiger/config build`: node docs/evidence/task-117u-business/contrast.mjs
// Values are copied from packages/config/src/tailwind-preset.ts (palette, semantic dark/light, gradients).
const { oklchToRgba } = await import(
  new URL('../../../packages/config/dist/color.js', import.meta.url).href
);

const P = {
  'regolith-0': 'oklch(0.10 0.012 45)',
  'regolith-50': 'oklch(0.13 0.013 45)',
  'regolith-400': 'oklch(0.40 0.018 45)',
  'regolith-500': 'oklch(0.55 0.014 45)',
  'regolith-600': 'oklch(0.70 0.012 50)',
  'regolith-900': 'oklch(0.975 0.006 60)',
  'ember-300': 'oklch(0.82 0.13 45)',
  'ember-600': 'oklch(0.60 0.19 40)',
};

function rgba(value) {
  const m = oklchToRgba(value).match(/rgba?\(([^)]+)\)/u);
  const parts = m[1]
    .split(/[ ,/]+/u)
    .filter(Boolean)
    .map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
}
const over = (top, bottom) => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});
const lin = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
const ratio = (a, b) => {
  const [x, y] = [L(a), L(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const hex = (c) =>
  '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

const themes = {
  dark: {
    canvas: P['regolith-0'],
    glass: 'oklch(0.17 0.014 45 / 0.62)',
    uvPeak: 'oklch(0.70 0.19 290 / 0.38)',
    emberPeak: 'oklch(0.70 0.19 42 / 0.5)',
    text: {
      foreground: P['regolith-900'],
      muted: P['regolith-600'],
      subtle: P['regolith-500'],
      link: P['ember-300'],
    },
  },
  light: {
    canvas: P['regolith-900'],
    glass: 'oklch(0.99 0.004 70 / 0.72)',
    uvPeak: 'oklch(0.76 0.16 291 / 0.18)',
    emberPeak: 'oklch(0.76 0.17 43 / 0.22)',
    text: {
      foreground: P['regolith-50'],
      muted: P['regolith-400'],
      subtle: P['regolith-500'],
      link: P['ember-600'],
    },
  },
};

for (const [name, t] of Object.entries(themes)) {
  const canvas = rgba(t.canvas);
  const glass = rgba(t.glass);
  const backdrops = {
    canvas,
    'uv-glow peak': over(rgba(t.uvPeak), canvas),
    'ember (horizon) glow peak': over(rgba(t.emberPeak), canvas),
  };
  for (const [where, back] of Object.entries(backdrops)) {
    const bare = Object.entries(t.text).map(([k, v]) => `${k} ${ratio(rgba(v), back).toFixed(2)}`);
    console.log(`${name} | no glass, ${where} (${hex(back)}) | ${bare.join(' | ')}`);
    const surface = over(glass, back);
    const cells = Object.entries(t.text).map(
      ([k, v]) => `${k} ${ratio(rgba(v), surface).toFixed(2)}`,
    );
    console.log(`${name} | glass over ${where} (${hex(surface)}) | ${cells.join(' | ')}`);
  }
}
