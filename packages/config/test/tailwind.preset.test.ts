import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildPresetCss, jeigerTokens, remFromPx } from '../src/tailwind-preset.js';

/**
 * `tailwind/preset.css` is generated, so it needs two guarantees a type checker
 * cannot give:
 *
 * 1. **It matches its source.** Someone editing the stylesheet by hand instead
 *    of `src/tailwind-preset.ts` would silently create a second place where a
 *    colour is defined, which is exactly what TASK-004b set out to prevent.
 * 2. **It compiles.** The only way to know a CSS preset is valid is to run the
 *    real Tailwind CLI over it and assert on the output — that the tokens
 *    produce usable utilities, that the two-level override indirection survives
 *    compilation, and that the values no utility references are not
 *    tree-shaken away.
 */

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetPath = join(packageRoot, 'tailwind/preset.css');

let css = '';
let workDir = '';

beforeAll(() => {
  // Inside the package so `@import 'tailwindcss'` resolves from its node_modules.
  workDir = mkdtempSync(join(packageRoot, '.tailwind-test-'));
  const input = join(workDir, 'input.css');
  const output = join(workDir, 'output.css');

  writeFileSync(
    input,
    [
      "@import 'tailwindcss';",
      `@import '${presetPath.replaceAll('\\', '/')}';`,
      // Reference one utility per namespace so Tailwind has to resolve them.
      '.probe-brand { @apply bg-brand text-brand-foreground hover:bg-brand-hover; }',
      '.probe-uv { @apply bg-uv text-uv-foreground bg-uv-soft; }',
      '.probe-surface { @apply bg-canvas bg-chrome bg-surface bg-surface-muted bg-surface-sunken; }',
      '.probe-text { @apply text-foreground text-foreground-muted text-foreground-subtle; }',
      '.probe-border { @apply border-border border-border-strong ring-ring border-input; }',
      '.probe-state { @apply text-success bg-warning border-danger outline-info bg-state-confirmed; }',
      '.probe-rps { @apply text-rps-rock bg-rps-paper border-rps-scissors; }',
      '.probe-accent { @apply bg-accent text-accent-foreground bg-overlay bg-glass; }',
      '.probe-type { @apply type-h1 type-label; }',
      '.probe-roles { @apply type-price type-body-sm font-display font-mono; }',
      '.probe-size { @apply text-2xs; }',
      '.probe-scale { @apply text-6xl leading-tight tracking-label font-semibold; }',
      '.probe-space { @apply p-4 gap-6 rounded-card rounded-button rounded-input rounded-sheet; }',
      '.probe-depth { @apply shadow-md inset-shadow-edge shadow-glow-uv backdrop-blur-glass; }',
      '.probe-motion { @apply duration-(--dur-base) ease-spring animate-fade-up perspective-scene; }',
      '.probe-layout { @apply max-w-app w-sidebar h-(--control-md); }',
      '.probe-glow { @apply bg-(image:--gradient-uv-glow) opacity-(--opacity-disabled); }',
      '.probe-glass { @apply border-glass-border bg-glass-brand border-glass-brand-border bg-glass-danger bg-(image:--gradient-glass-sheen) bg-(image:--gradient-uv-glow-low); }',
      '.probe-liquid { @apply bg-glass-control rounded-glass inset-shadow-glass inset-shadow-glass-brand inset-shadow-glass-uv shadow-glass-ember shadow-glass-uv bg-(image:--gradient-glass-lens); }',
      '',
    ].join('\n'),
  );

  execFileSync(
    process.execPath,
    [join(packageRoot, 'node_modules/@tailwindcss/cli/dist/index.mjs'), '-i', input, '-o', output],
    { cwd: workDir, stdio: 'pipe' },
  );

  css = readFileSync(output, 'utf8');
}, 60_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('generated stylesheet', () => {
  it('matches its TypeScript source', () => {
    expect(
      readFileSync(presetPath, 'utf8'),
      'tailwind/preset.css is generated — edit src/tailwind-preset.ts and run `pnpm --filter @jeiger/config build`',
    ).toBe(buildPresetCss());
  });

  it('is deterministic, so a rebuild never produces a spurious diff', () => {
    expect(buildPresetCss()).toBe(buildPresetCss());
  });

  it('says it is generated, so nobody hand-edits it', () => {
    expect(readFileSync(presetPath, 'utf8')).toContain('GENERATED FILE, DO NOT EDIT');
  });
});

describe('tailwind preset', () => {
  it('compiles with the installed Tailwind', () => {
    expect(css).toContain('tailwindcss v4');
  });

  it('turns every semantic colour into a usable utility', () => {
    expect(css).toContain('background-color: var(--color-brand)');
    expect(css).toContain('color: var(--color-foreground)');
    expect(css).toContain('border-color: var(--color-danger)');
    expect(css).toContain('border-radius: var(--radius-card)');
    expect(css).toContain('background-color: var(--color-state-confirmed)');
  });

  it('routes every semantic colour through the admin override, then the theme value', () => {
    // feature map §38 Central Settings: brand colours and default radius are
    // configuration. `--jeiger-*` sits outside the theme blocks so an override
    // survives a light/dark flip; `--jg-*` is what the theme blocks reassign.
    for (const token of ['brand', 'surface', 'foreground', 'border'] as const) {
      expect(css).toMatch(
        new RegExp(`--color-${token}:\\s*var\\(--jeiger-${token},\\s*var\\(--jg-${token}\\)\\)`),
      );
    }
    expect(css).toMatch(/--radius-card:\s*var\(--jeiger-radius-card,\s*var\(--radius-lg\)\)/);
    // The ramps take an override directly — one knob restyles everything
    // derived from it.
    expect(css).toMatch(/--color-ember-500:\s*var\(--jeiger-ember-500,\s*oklch/);
  });

  it('ships dark as the default theme and light behind both switches', () => {
    expect(css).toMatch(/:root\s*{[^}]*color-scheme:\s*dark/s);
    expect(css).toContain('(prefers-color-scheme: light)');
    expect(css).toContain("[data-theme='light']");
    // An explicit dark choice must beat an OS light preference.
    expect(css).toContain(":root:not([data-theme='dark'])");
  });

  it('emits the composite type roles as one font declaration, not as inline styles', () => {
    // `@apply`-ed into `.probe-type`, so assert on the declarations it produced.
    expect(css).toMatch(
      /\.probe-type\s*{[^}]*font:\s*var\(--font-weight-bold\) var\(--text-3xl\) \/ var\(--leading-tight\) var\(--font-display\)/s,
    );
    expect(css).toMatch(/\.probe-type\s*{[^}]*text-transform:\s*uppercase/s);
  });

  it('drops the line-height Tailwind pairs with each default font size', () => {
    // The imported system pairs size with leading explicitly through the type
    // roles, so `text-2xs` must not smuggle in Tailwind's own leading.
    expect(css).toMatch(/\.probe-size\s*{\s*font-size:\s*var\(--text-2xs\);\s*}/);
  });

  it('composes the inset edge light with an ambient shadow instead of replacing it', () => {
    expect(css).toMatch(/box-shadow:\s*var\(--tw-inset-shadow\),[^;]*var\(--tw-shadow\)/);
  });

  it('emits the values no utility references, which would otherwise be tree-shaken', () => {
    for (const token of [
      '--masonry-col-min',
      '--masonry-gap',
      '--masonry-columns-sm',
      '--masonry-columns-xl',
      '--dur-base',
      '--control-md',
      '--control-hit-target',
      '--tilt-max',
      '--press-scale',
      '--texture-grain',
      '--opacity-disabled',
    ]) {
      expect(css, `${token} was tree-shaken — it needs @theme static`).toContain(token);
    }
  });

  it('collapses motion at the token level for a reduced-motion reader', () => {
    // WCAG 2.1 AA, 2.3.3: zeroing the duration tokens disarms every transition
    // in the system, so no component has to remember a `motion-reduce:` variant.
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*{\s*:root\s*{[^}]*--dur-base:\s*0ms/s,
    );
  });

  it('loads no third-party font at render time', () => {
    // Faces are the app's job (next/font self-hosts them); a nested @import
    // would also land after Tailwind's rules and be dropped as invalid.
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');
  });
});

describe('token tree', () => {
  it('converts the imported px scale to rem at a 16px root', () => {
    expect(remFromPx(16)).toBe('1rem');
    expect(remFromPx(jeigerTokens.textScalePx['2xs'])).toBe('0.625rem');
    expect(remFromPx(jeigerTokens.textScalePx['6xl'])).toBe('5.5rem');
  });

  it('gives every light-theme key a dark counterpart', () => {
    // The light theme restates only what changes; a key that exists *only* in
    // light would never resolve, because `--jg-*` is seeded by the dark block.
    const dark = new Set(Object.keys(jeigerTokens.semantic.dark));
    for (const key of Object.keys(jeigerTokens.semantic.light)) {
      expect(dark, `light theme defines "${key}" with no dark default`).toContain(key);
    }
  });

  it('builds the glass from neutrals and the shipped palette only: no new hue, no new chroma', () => {
    // Owner, 2026-10-21 (ADR-012 §6 "Glass v2", "Liquid glass v3"): the
    // outline, the sheen, the translucent action plates, the extra glow, the
    // specular rims, the lens, the inner light and the warm drops are a neutral
    // (chroma 0) or an existing palette colour's exact L C H at an alpha.
    // The ramps, plus the opaque colours a theme writes out (light `danger`).
    const shipped = new Set(
      [
        ...Object.values(jeigerTokens.palette),
        ...Object.values(jeigerTokens.semantic.dark),
        ...Object.values(jeigerTokens.semantic.light),
      ]
        .filter((value) => /^oklch\([\d.]+ [\d.]+ [\d.]+\)$/.test(value))
        .map((value) => value.replace(/^oklch\(|\)$/g, '')),
    );
    const values = [
      ...(
        [
          'glass',
          'glass-control',
          'glass-border',
          'glass-brand',
          'glass-brand-border',
          'glass-danger',
        ] as const
      ).flatMap((key) => [jeigerTokens.semantic.dark[key], jeigerTokens.semantic.light[key]]),
      ...(
        [
          'glass-sheen',
          'uv-glow-low',
          'glass-rim',
          'glass-rim-brand',
          'glass-rim-uv',
          'glass-rim-danger',
          'glass-lens',
          'glass-lens-press',
        ] as const
      ).flatMap((key) => [jeigerTokens.gradient.dark[key], jeigerTokens.gradient.light[key]]),
      ...Object.values(jeigerTokens.insetShadow.dark),
      ...Object.values(jeigerTokens.insetShadow.light),
      jeigerTokens.shadow.static['glass-ember'],
      jeigerTokens.shadow.static['glass-uv'],
    ];
    let checked = 0;
    for (const value of values) {
      for (const [, lch] of value.matchAll(/oklch\(([\d.]+ [\d.]+ [\d.]+) \/ [\d.]+\)/g)) {
        const [, chroma] = (lch as string).split(' ');
        expect(
          Number(chroma) === 0 || shipped.has(lch as string),
          `${lch} is neither a neutral nor a shipped palette colour`,
        ).toBe(true);
        checked += 1;
      }
    }
    // Every token above carries at least one colour, so a reformatted value the
    // pattern no longer reads cannot pass by matching nothing.
    expect(checked).toBeGreaterThanOrEqual(values.length);
    expect(css).toContain('--gradient-glass-sheen');
    expect(css).toContain('--gradient-glass-lens');
    expect(css).toContain('--tw-inset-shadow: var(--jg-inset-shadow-glass-brand)');
    // 25px: the largest radius expo-blur's Android intensity (capped at 100,
    // divided by 4) matches exactly (packages/ui-native surface test).
    expect(jeigerTokens.blur.glass).toBe('25px');
  });

  it('draws the liquid glass rim brightest at the top-left with a coloured glint at the bottom-right', () => {
    for (const theme of ['dark', 'light'] as const) {
      for (const key of [
        'glass-rim',
        'glass-rim-brand',
        'glass-rim-uv',
        'glass-rim-danger',
      ] as const) {
        const stops = [...jeigerTokens.gradient[theme][key].matchAll(/\/ ([\d.]+)\) (\d+)%/g)].map(
          ([, alpha, at]) => ({ alpha: Number(alpha), at: Number(at) }),
        );
        expect(jeigerTokens.gradient[theme][key], key).toMatch(/^linear-gradient\(150deg, /);
        expect(stops.at(0)?.at, key).toBe(0);
        expect(stops.at(-1)?.at, key).toBe(100);
        const middle = Math.min(...stops.slice(1, -1).map((stop) => stop.alpha));
        expect(stops[0]!.alpha, key).toBeGreaterThan(middle);
        expect(stops.at(-1)!.alpha, key).toBeGreaterThan(middle);
      }
    }
  });

  it('keeps the masonry ladder monotonic, so a wider viewport never loses a column', () => {
    const { masonry } = jeigerTokens;
    const ladder = [
      Number(masonry['columns-sm']),
      Number(masonry['columns-md']),
      Number(masonry['columns-lg']),
      Number(masonry['columns-xl']),
    ];
    expect(ladder).toStrictEqual(ladder.toSorted((a, b) => a - b));
    expect(new Set(ladder).size).toBe(ladder.length);
  });
});
