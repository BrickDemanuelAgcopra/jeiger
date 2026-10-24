/**
 * Shared by `contrast.mjs` (web) and `../task-117u-glass-final-mobile/contrast.mjs`
 * (phone): the token tree as PR #123 shipped it at 450d2f84 (TASK-117u4), for
 * the BEFORE column, and the table printers. The computation itself is
 * `packages/config/src/glass-contrast.ts`, which the tests gate on.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../../../packages/config/dist');
const load = (file) => import(pathToFileURL(resolve(dist, file)).href);

export const contrast = await load('glass-contrast.js');
const { jeigerTokens } = await load('tailwind-preset.js');
export { jeigerTokens };

/** The values TASK-117v changed, as they were at 450d2f84. */
export function shippedTokens() {
  const t = structuredClone(jeigerTokens);
  Object.assign(t.semantic.dark, {
    'foreground-muted': 'var(--color-regolith-600)',
    'foreground-subtle': 'var(--color-regolith-500)',
    'link-hover': 'var(--color-ember-400)',
  });
  Object.assign(t.semantic.light, { 'foreground-subtle': 'var(--color-regolith-500)' });
  Object.assign(t.gradient.dark, {
    'horizon-glow':
      'radial-gradient(120% 80% at 50% 108%, oklch(0.70 0.19 42 / 0.5), oklch(0.60 0.19 40 / 0.2) 40%, transparent 72%)',
    'uv-glow': 'radial-gradient(80% 80% at 85% -15%, oklch(0.70 0.19 290 / 0.42), transparent 68%)',
    'uv-glow-low':
      'radial-gradient(60% 55% at 0% 55%, oklch(0.70 0.19 290 / 0.24), transparent 70%)',
  });
  Object.assign(t.gradient.light, {
    'horizon-glow':
      'radial-gradient(130% 70% at 50% 110%, oklch(0.76 0.17 43 / 0.3), transparent 64%)',
    'uv-glow': 'radial-gradient(70% 70% at 80% -10%, oklch(0.76 0.16 291 / 0.24), transparent 64%)',
    'uv-glow-low':
      'radial-gradient(60% 55% at 0% 55%, oklch(0.76 0.16 291 / 0.18), transparent 70%)',
  });
  return t;
}

const pad = (s, n) => String(s).padEnd(n);
const fmt = (r) => (r === undefined ? '—' : r.toFixed(2));

/** Every row, one line each. */
export function printRows(rows) {
  console.log(
    `| Theme | ${pad('Placement', 58)} | ${pad('Ground', 29)} | ${pad('Text / label', 18)} | Ratio | Verdict  |`,
  );
  console.log(
    `| ----- | ${'-'.repeat(58)} | ${'-'.repeat(29)} | ${'-'.repeat(18)} | ----- | -------- |`,
  );
  for (const row of rows) {
    const verdict = !row.gated
      ? row.ratio >= row.minimum
        ? 'open ok'
        : 'open'
      : row.ratio >= row.minimum
        ? 'pass'
        : '**fail**';
    console.log(
      `| ${pad(row.theme, 5)} | ${pad(row.placement, 58)} | ${pad(row.ground, 29)} | ${pad(row.text, 18)} | ${fmt(row.ratio).padStart(5)} | ${pad(verdict, 8)} |`,
    );
  }
}

/** The worst ground per theme x placement x token (text) or per plate (labels), before and after. */
export function printComparison(before, after) {
  const key = (row) =>
    row.kind === 'text'
      ? `${row.theme}\u0000${row.placement}\u0000${row.text}`
      : `${row.theme}\u0000${row.placement.replace(/, (?:page|in a glass panel|in a panel)$/, '')}\u0000${row.text}`;
  const worst = (rows) => {
    const out = new Map();
    for (const row of rows) {
      const k = key(row);
      const seen = out.get(k);
      if (seen === undefined || row.ratio < seen.ratio) out.set(k, row);
    }
    return out;
  };
  const [b, a] = [worst(before), worst(after)];
  console.log(
    `| Theme | ${pad('Placement / control', 52)} | ${pad('Text / label', 18)} | Before (worst ground)                 | After (worst ground)                  | AA     |`,
  );
  console.log(
    `| ----- | ${'-'.repeat(52)} | ${'-'.repeat(18)} | ------------------------------------- | ------------------------------------- | ------ |`,
  );
  for (const [k, row] of a) {
    const [theme, placement, text] = k.split('\u0000');
    const prior = b.get(k);
    const cell = (r) => (r === undefined ? pad('—', 37) : pad(`${fmt(r.ratio)} (${r.ground})`, 37));
    const verdict = !row.gated ? 'open' : row.ratio >= row.minimum ? 'pass' : '**fail**';
    console.log(
      `| ${pad(theme, 5)} | ${pad(placement, 52)} | ${pad(text, 18)} | ${cell(prior)} | ${cell(row)} | ${pad(verdict, 6)} |`,
    );
  }
}

/** Print the gated failures and set the exit code: a failing row fails the script. */
export function verdict(rows, label) {
  const failing = contrast.failingRows(rows);
  const gated = rows.filter((row) => row.gated).length;
  const open = rows.filter((row) => !row.gated && row.ratio < row.minimum).length;
  console.log(
    `\n${label}: ${gated - failing.length} of ${gated} gated rows pass 4.5:1; ${failing.length} fail. ` +
      `${open} open (status-colour) rows under 4.5:1, reported and not gated.`,
  );
  for (const row of failing)
    console.log(
      `FAIL ${row.theme} ${row.placement} / ${row.ground} / ${row.text}: ${row.ratio.toFixed(2)} ${row.where}`,
    );
  if (failing.length > 0) process.exitCode = 1;
}
