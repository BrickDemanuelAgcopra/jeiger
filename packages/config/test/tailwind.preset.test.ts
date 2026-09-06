import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * A CSS preset has no type checker, so the only way to know it is valid is to
 * compile it. This runs the real Tailwind CLI once and asserts on the output:
 * that the semantic tokens produce utilities, that the runtime override
 * indirection survives compilation, and that the masonry tokens — which no
 * utility references — are still emitted.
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
      '.probe { @apply bg-brand text-brand-foreground rounded-card border-border; }',
      '.probe-state { @apply text-success bg-warning border-danger outline-info; }',
      '.probe-surface { @apply bg-surface text-foreground; }',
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

describe('tailwind preset', () => {
  it('compiles with the installed Tailwind', () => {
    expect(css).toContain('tailwindcss v4');
  });

  it('turns every semantic colour into a usable utility', () => {
    expect(css).toContain('background-color: var(--color-brand)');
    expect(css).toContain('color: var(--color-foreground)');
    expect(css).toContain('border-color: var(--color-danger)');
    expect(css).toContain('border-radius: var(--radius-card)');
  });

  it('keeps the runtime override indirection, so the CMS can restyle without a rebuild', () => {
    // feature map §Central settings: brand colours and default radius are
    // configuration, so the token must resolve through --jeiger-*, not a literal.
    expect(css).toMatch(/--color-brand:\s*var\(--jeiger-brand,/);
    expect(css).toMatch(/--radius-card:\s*var\(--jeiger-radius,/);
  });

  it('emits the masonry tokens even though no utility references them', () => {
    for (const token of [
      '--masonry-columns-sm',
      '--masonry-columns-md',
      '--masonry-columns-lg',
      '--masonry-columns-xl',
      '--masonry-gap',
    ]) {
      expect(css, `${token} was tree-shaken — it needs @theme static`).toContain(token);
    }
  });
});
