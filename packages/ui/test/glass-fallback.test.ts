import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buttonVariants } from '../src/components/button.js';
import { iconButtonVariants } from '../src/components/icon-button.js';
import { glassControl, glassFrames, glassRim, glassSurface } from '../src/lib/glass.js';

/**
 * TASK-117v (ADR-012 §6, "When the reader asks for less glass"): under
 * `prefers-reduced-transparency: reduce`, `prefers-contrast: more` and
 * `forced-colors: active`, every glass surface and control is opaque, with no
 * backdrop blur, no lens, no inner light and no specular rim, and the canvas
 * glows are gone. Asserted on the stylesheet the apps actually ship — the kit's
 * `tokens.css` compiled through the real Tailwind after the preset — so a
 * media block the compiler drops or rewrites fails here.
 */

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetPath = resolve(packageRoot, '../config/tailwind/preset.css');
const componentStyles = join(packageRoot, 'src/styles/tokens.css');

let css = '';
let workDir = '';

beforeAll(() => {
  workDir = mkdtempSync(join(packageRoot, '.tw-fallback-'));
  const input = join(workDir, 'input.css');
  const output = join(workDir, 'output.css');
  writeFileSync(
    input,
    [
      "@import 'tailwindcss';",
      `@import '${presetPath.replaceAll('\\', '/')}';`,
      `@import '${componentStyles.replaceAll('\\', '/')}';`,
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

/** The body of the first `@media` block whose query contains `query`, braces balanced. */
function mediaBlock(source: string, query: string): string {
  const at = source.search(new RegExp(`@media[^{]*${query.replace(/[()]/g, '\\$&')}`));
  expect(at, `no @media block for ${query}`).toBeGreaterThan(-1);
  const open = source.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (depth === 0) return source.slice(open + 1, i);
  }
  throw new Error(`unbalanced @media block for ${query}`);
}

/** The declarations of `selector` inside a block (the first rule with exactly that selector). */
function rule(block: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`).exec(block);
  expect(match, `no ${selector} rule`).not.toBeNull();
  return match![1]!;
}

/**
 * TASK-117u4's baked rasters: a panel's frame (its inner light, drop and rim as
 * a `border-image`) and the canvas glows (`jg-glow`, the dashboard's fixed
 * `jg-glow-fixed::before`) are glass too, so each fallback turns them off.
 */
function expectBakedLayersOff(block: string, outline: string): void {
  expect(rule(block, '.jg-glow')).toMatch(/background-image:\s*none/);
  expect(rule(block, '.jg-glow-fixed::before')).toMatch(/display:\s*none/);
  const frames = /((?:\.jg-glass-frame[\w-]*\s*,\s*)*\.jg-glass-frame[\w-]*)\s*\{([^}]*)\}/.exec(
    block,
  );
  expect(frames, 'no frame rule').not.toBeNull();
  expect(frames![1]!.split(',').map((s) => s.trim())).toEqual(
    Object.values(glassFrames).map((frame) => `.${frame}`),
  );
  expect(frames![2]).toMatch(/border-image-source:\s*none/);
  expect(frames![2]!.replace(/\s+/g, '')).toContain(`outline-color:${outline}`);
}

describe('the glass fallbacks (reduced transparency, more contrast, forced colours)', () => {
  for (const query of ['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)']) {
    it(`gives every glass surface and control an opaque surface under ${query}`, () => {
      const block = mediaBlock(css, query);
      const glass = rule(block, '.jg-glass');
      expect(glass).toMatch(/background-color:\s*var\(--color-surface\)/);
      expect(glass).toMatch(/background-image:\s*none/);
      expect(glass).toMatch(/(?:^|[\s;])backdrop-filter:\s*none/);
      expect(glass).toMatch(/-webkit-backdrop-filter:\s*none/);
      expect(glass).toMatch(/--tw-inset-shadow:\s*0 0 transparent/);
      expect(glass).toMatch(/border-color:\s*var\(--color-border-strong\)/);
      expect(rule(block, '.jg-glass::before')).toMatch(/display:\s*none/);
      expect(rule(block, '.jg-glass-brand')).toMatch(/background-color:\s*var\(--color-brand\)/);
      expect(rule(block, '.jg-glass-uv')).toMatch(/background-color:\s*var\(--color-uv\)/);
      const danger = rule(block, '.jg-glass-danger');
      expect(danger).toMatch(/background-color:\s*var\(--color-surface\)/);
      expect(danger).toMatch(/(?:^|[\s;])color:\s*var\(--color-danger\)/);
      // The canvas glows: the business/admin `<body>` and the web's backdrop layer.
      expect(rule(block, 'body')).toMatch(/background-image:\s*none/);
      expect(rule(block, "[data-slot='glass-backdrop']")).toMatch(/display:\s*none/);
      expectBakedLayersOff(block, 'var(--color-border-strong)');
    });
  }

  it('drops the blur, the gradients, the rim and the inner light under forced colours, in system colours', () => {
    const block = mediaBlock(css, '(forced-colors: active)');
    const glass = rule(block, '.jg-glass');
    expect(glass).toMatch(/background-color:\s*Canvas/);
    expect(glass).toMatch(/border-color:\s*CanvasText/);
    expect(glass).toMatch(/background-image:\s*none/);
    expect(glass).toMatch(/(?:^|[\s;])backdrop-filter:\s*none/);
    expect(glass).toMatch(/--tw-inset-shadow:\s*0 0 transparent/);
    expect(glass).not.toContain('forced-color-adjust');
    expect(rule(block, '.jg-glass::before')).toMatch(/display:\s*none/);
    const control = rule(block, '.jg-glass-control');
    expect(control).toMatch(/background-color:\s*ButtonFace/);
    expect(control).toMatch(/(?:^|[\s;])color:\s*ButtonText/);
    expect(rule(block, 'body')).toMatch(/background-image:\s*none/);
    expectBakedLayersOff(block, 'CanvasText');
  });

  it('is unlayered, so it wins over the glass utilities and their hover/active variants', () => {
    // Unlayered CSS beats every cascade layer; inside `@layer utilities` the
    // `hover:bg-brand/90` on a primary would beat the fallback's colour.
    const source = readFileSync(componentStyles, 'utf8');
    const start = source.indexOf('/* --- Glass, when the reader asks for less of it');
    const end = source.indexOf('/* --- Stretched link');
    const section = source.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(section).not.toContain('@layer');
    expect(section).not.toContain('!important');
  });

  it('puts the classes the fallbacks read on every glass surface and control', () => {
    expect(glassSurface.split(' ')).toContain('jg-glass');
    expect(glassControl.split(' ')).toEqual(
      expect.arrayContaining(['jg-glass', 'jg-glass-control']),
    );
    expect(glassRim.brand.split(' ')).toContain('jg-glass-brand');
    expect(glassRim.uv.split(' ')).toContain('jg-glass-uv');
    expect(glassRim.danger.split(' ')).toContain('jg-glass-danger');
    for (const variants of [buttonVariants, iconButtonVariants]) {
      expect(variants({ variant: 'primary' }).split(' ')).toContain('jg-glass-brand');
      expect(variants({ variant: 'uv' }).split(' ')).toContain('jg-glass-uv');
    }
    expect(buttonVariants({ variant: 'danger' }).split(' ')).toContain('jg-glass-danger');
  });
});
