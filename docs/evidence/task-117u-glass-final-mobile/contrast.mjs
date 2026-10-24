/**
 * WCAG 2.x contrast of every text token and every glass label on the phone,
 * both themes, over every ground (TASK-117v, ADR-012 §6 "AA on glass"; it
 * replaces the TASK-117u4 script of the same name, which covered the control
 * labels only — `packages/config/src/glass-contrast.ts` `nativeContrastRows`
 * now holds them and adds the text on the `ScreenBackdrop`, in a
 * `GlassSurface`, in a glass `Card` and on the solid cards).
 *
 *   pnpm --filter @jeiger/config build
 *   node docs/evidence/task-117u-glass-final-mobile/contrast.mjs            # every row; exit 1 on a failing gated row
 *   node docs/evidence/task-117u-glass-final-mobile/contrast.mjs --before   # the same rows on the 450d2f84 tokens
 *   node docs/evidence/task-117u-glass-final-mobile/contrast.mjs --compare  # worst ground per row, before vs after
 *
 * The phone's platform values are `packages/ui-native/src/theme.ts`'s
 * (`PLATFORM_OVERRIDES.glass`, `LENS_PANEL_BOX`), restated here because a
 * plain Node script cannot load that React Native module;
 * `packages/ui-native/test/glass-contrast.test.ts` gates the same rows with
 * the values imported from the theme itself. `--before` also reports the
 * Reduce Transparency danger control as it was (bone on opaque `danger`).
 */

import {
  contrast,
  jeigerTokens,
  printComparison,
  printRows,
  shippedTokens,
  verdict,
} from '../task-117u-glass-final/contrast-report.mjs';

const NATIVE = { unblurredAlpha: { dark: 0.82, light: 0.86 }, lensPanelBox: 80 };
const mode = process.argv[2] ?? '';

if (mode === '--compare') {
  printComparison(
    contrast.nativeContrastRows(NATIVE, shippedTokens()),
    contrast.nativeContrastRows(NATIVE),
  );
  verdict(contrast.nativeContrastRows(NATIVE), 'phone, after');
} else {
  const tokens = mode === '--before' ? shippedTokens() : jeigerTokens;
  const rows = contrast.nativeContrastRows(NATIVE, tokens);
  printRows(rows);
  if (mode === '--before') {
    const failing = contrast.failingRows(rows).length;
    console.log(`\nphone, before (450d2f84): ${failing} gated rows under 4.5:1.`);
    console.log(
      'The Reduce Transparency danger control drew bone (`danger-foreground`) on opaque `danger` then:',
    );
    for (const theme of ['dark', 'light'])
      console.log(
        `- ${theme}: ${contrast.tokenPairRatio(theme, 'danger-foreground', 'danger', tokens).toFixed(2)}`,
      );
  } else {
    verdict(rows, 'phone');
  }
}
