/**
 * WCAG 2.x contrast of every text token and every glass label on the web, both
 * themes, over every ground (TASK-117v, ADR-012 §6 "AA on glass"; it replaces
 * the TASK-117u4 script of the same name, whose layers, grounds and text
 * positions `packages/config/src/glass-contrast.ts` now holds).
 *
 *   pnpm --filter @jeiger/config build
 *   node docs/evidence/task-117u-glass-final/contrast.mjs            # every row; exit 1 on a failing gated row
 *   node docs/evidence/task-117u-glass-final/contrast.mjs --before   # the same rows on the 450d2f84 tokens
 *   node docs/evidence/task-117u-glass-final/contrast.mjs --compare  # worst ground per row, before vs after
 *
 * Grounds, placements and the gated/open split are documented in the module's
 * header. `packages/config/test/glass-contrast.test.ts` gates the same rows in CI.
 */

import {
  contrast,
  jeigerTokens,
  printComparison,
  printRows,
  shippedTokens,
  verdict,
} from './contrast-report.mjs';

const mode = process.argv[2] ?? '';

if (mode === '--compare') {
  printComparison(contrast.webContrastRows(shippedTokens()), contrast.webContrastRows());
  verdict(contrast.webContrastRows(), 'web, after');
} else {
  const tokens = mode === '--before' ? shippedTokens() : jeigerTokens;
  console.log('On-screen glow peaks (alpha of the brightest sampled pixel)');
  for (const row of contrast.glowPeaks(tokens))
    console.log(`- ${row.theme} ${row.glow}: ${row.alpha.toFixed(3)}`);
  console.log('');
  const rows = contrast.webContrastRows(tokens);
  printRows(rows);
  if (mode === '--before') {
    const failing = contrast.failingRows(rows).length;
    console.log(`\nweb, before (450d2f84): ${failing} gated rows under 4.5:1.`);
  } else {
    verdict(rows, 'web');
  }
}
