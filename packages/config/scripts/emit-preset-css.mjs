/**
 * Regenerate `tailwind/preset.css` from `src/tailwind-preset.ts`.
 *
 * Runs after `tsc` in the package's `build` script, so the compiled
 * `dist/tailwind-preset.js` is what we import — the generator never needs its
 * own TypeScript toolchain.
 *
 * The stylesheet is committed rather than produced at install time: apps import
 * it by path (`@jeiger/config/tailwind/preset.css`) from their global CSS, and
 * a Tailwind build resolves that import before any JavaScript runs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(packageRoot, 'tailwind/preset.css');

const { buildPresetCss } = await import(
  new URL('../dist/tailwind-preset.js', import.meta.url).href
);

const next = buildPresetCss();
const current = (() => {
  try {
    return readFileSync(target, 'utf8');
  } catch {
    return null;
  }
})();

if (current === next) {
  process.stdout.write('tailwind/preset.css is up to date\n');
} else {
  writeFileSync(target, next);
  process.stdout.write(`tailwind/preset.css ${current === null ? 'created' : 'regenerated'}\n`);
}
