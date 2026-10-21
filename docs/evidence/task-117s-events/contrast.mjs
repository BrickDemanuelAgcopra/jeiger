/**
 * TASK-117s PR-2: the README's contrast table. `node docs/evidence/task-117s-events/contrast.mjs`
 *
 * Token values copied from packages/config/tailwind/preset.css (generated from
 * src/tailwind-preset.ts). oklch -> sRGB with gamut clipping; alpha composited
 * in gamma-encoded sRGB, as a browser paints. Not a test, never run in CI.
 */
const L = (l, c, h, a = 1) => ({ l, c, h, a });

function oklchToSrgb({ l, c, h }) {
  const hr = (h * Math.PI) / 180;
  const A = c * Math.cos(hr);
  const B = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = l - 0.0894841775 * A - 1.291485548 * B;
  const [lc, mc, sc] = [l_ ** 3, m_ ** 3, s_ ** 3];
  const lin = [
    4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ];
  return lin.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  });
}
const over = (top, bottom) => {
  const t = oklchToSrgb(top);
  return t.map((v, i) => top.a * v + (1 - top.a) * bottom[i]);
};
const lum = (rgb) =>
  rgb
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (fg, bg) => {
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

const R = {
  0: L(0.1, 0.012, 45),
  50: L(0.13, 0.013, 45),
  100: L(0.17, 0.014, 45),
  200: L(0.22, 0.016, 45),
  400: L(0.4, 0.018, 45),
  500: L(0.55, 0.014, 45),
  600: L(0.7, 0.012, 50),
  800: L(0.93, 0.008, 58),
  900: L(0.975, 0.006, 60),
};
const bone = L(0.99, 0.004, 70);
const T = {
  dark: {
    canvas: R[0],
    surface: R[100],
    surfaceMuted: R[200],
    glass: L(0.17, 0.014, 45, 0.62),
    fg: R[900],
    muted: R[600],
    subtle: R[500],
    inverse: R[0],
    link: L(0.82, 0.13, 45),
    brandSoft: L(0.7, 0.19, 42, 0.16),
    glow: L(0.7, 0.19, 290, 0.38),
  },
  light: {
    canvas: R[900],
    surface: bone,
    surfaceMuted: R[800],
    glass: L(0.99, 0.004, 70, 0.72),
    fg: R[50],
    muted: R[400],
    subtle: R[500],
    inverse: bone,
    link: L(0.6, 0.19, 40),
    brandSoft: L(0.6, 0.19, 40, 0.12),
    glow: L(0.76, 0.16, 291, 0.18),
  },
};

const byPair = new Map();
for (const [theme, t] of Object.entries(T)) {
  const canvas = oklchToSrgb(t.canvas);
  const glassOnCanvas = over(t.glass, canvas);
  const glassOnGlow = over(t.glass, over(t.glow, canvas));
  const surface = oklchToSrgb(t.surface);
  const surfaceMuted = oklchToSrgb(t.surfaceMuted);
  const brandSoftRow = over(t.brandSoft, glassOnCanvas);
  const text = (k) => oklchToSrgb(t[k]);
  const add = (pair, fg, bg) => {
    const entry = byPair.get(pair) ?? {};
    entry[theme] = ratio(fg, bg);
    byPair.set(pair, entry);
  };
  for (const k of ['fg', 'muted', 'subtle', 'link']) {
    add(`${k} / glass over canvas`, text(k), glassOnCanvas);
    add(`${k} / glass over the UV-glow peak`, text(k), glassOnGlow);
  }
  add('fg / surface', text('fg'), surface);
  add('muted / surface', text('muted'), surface);
  add('fg / surface-muted', text('fg'), surfaceMuted);
  add('muted / surface-muted', text('muted'), surfaceMuted);
  add('fg / brand-soft over glass', text('fg'), brandSoftRow);
  add('muted / brand-soft over glass', text('muted'), brandSoftRow);
  add('inverse / foreground', text('inverse'), text('fg'));
}
const cell = (r) => (r < 4.5 ? `**${r.toFixed(2)}**` : r.toFixed(2));
console.log('| Pair | Dark | Light |\n| --- | --- | --- |');
for (const [pair, e] of byPair) console.log(`| ${pair} | ${cell(e.dark)} | ${cell(e.light)} |`);
