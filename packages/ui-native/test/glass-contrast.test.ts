import { failingRows, nativeContrastRows, type ContrastRow } from '@jeiger/config/glass-contrast';

import { glassRecipe } from '../src/core/glassRecipe';
import { PLATFORM_OVERRIDES, glass, makeTheme } from '../src/theme';

/**
 * TASK-117v (ADR-012 §6, "AA on glass"), the phone's half of the gate: every
 * text token on the `ScreenBackdrop`, in a `GlassSurface` (blurred and not),
 * in a glass `Card` and on the solid cards, and every glass control's label
 * (rest, pressed, the Reduce Transparency solids) passes 4.5:1 over every glow
 * and over the three glows' peaks stacked, both themes. The platform alphas are
 * read from this package, so a change to `PLATFORM_OVERRIDES` is checked too.
 * `docs/evidence/task-117u-glass-final-mobile/contrast.mjs` prints the table.
 */

const rows = nativeContrastRows({
  unblurredAlpha: PLATFORM_OVERRIDES.glass,
  lensPanelBox: glass.dark.lensPanelBox,
});
const describeRow = (row: ContrastRow) =>
  `${row.theme} ${row.placement} / ${row.ground} / ${row.text}: ${row.ratio.toFixed(2)} ${row.where}`;

describe('AA on glass (phone)', () => {
  it('passes 4.5:1 on every gated row, both themes', () => {
    expect(failingRows(rows).map(describeRow)).toStrictEqual([]);
    expect(rows.filter((row) => row.gated).length).toBeGreaterThan(300);
  });

  it('computes the Reduce Transparency solids the recipe actually draws', () => {
    for (const name of ['dark', 'light'] as const) {
      const c = makeTheme(name).colors;
      const danger = glassRecipe(makeTheme(name), 'danger').solid;
      expect(danger).toStrictEqual({
        fill: c.surface,
        pressedFill: c.surface,
        border: c.danger,
        foreground: c.danger,
      });
      expect(glassRecipe(makeTheme(name), 'brand').solid.foreground).toBe(c.brandForeground);
      expect(glassRecipe(makeTheme(name), 'neutral').solid).toMatchObject({
        fill: c.surfaceMuted,
        pressedFill: c.surfaceSunken,
        foreground: c.foreground,
      });
    }
  });
});
