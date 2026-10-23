import type { GlassTone, Shadow, Theme } from '../theme';

/**
 * What a glass control paints, per accent (TASK-117u2).
 *
 * Every button in the system is glass now — the owner asked for "the floating
 * glass outline … in all the buttons of all pages" (2026-10-21). Three plates:
 *
 * - **`neutral`** — `secondary`, `outline`, `ghost`, `glass`: the control glass
 *   (`glass-control` tint, `glass-border` outline, the neutral rim), `foreground` text.
 * - **`brand`** / **`uv`** / **`danger`** — the accent as a translucent plate
 *   (`theme.glass.plates`) with a tinted rim and the accent's own foreground.
 *
 * `solid` is the fallback the same control draws when the device asks for
 * reduced transparency: the pre-glass palette, opaque, unchanged.
 */
export type GlassAccent = GlassTone;

export interface GlassRecipe {
  /** The tint over a drawn blur. */
  fill: string;
  /** The tint where nothing blurs (Android outside a `GlassScene`, nested glass). */
  unblurredFill: string;
  pressedFill: string;
  border: string;
  foreground: string;
  /** The opaque fallback for reduced transparency, and the label it carries. */
  solid: { fill: string; pressedFill: string; border: string; foreground: string };
}

export function glassRecipe(theme: Theme, accent: GlassAccent): GlassRecipe {
  const c = theme.colors;
  const p = theme.glass.plates;
  switch (accent) {
    case 'neutral':
      return {
        fill: theme.glass.controlFill,
        unblurredFill: theme.glass.unblurredFill,
        pressedFill: c.surfaceMuted,
        border: theme.glass.border,
        foreground: c.foreground,
        solid: {
          fill: c.surfaceMuted,
          pressedFill: c.surfaceSunken,
          border: c.borderStrong,
          foreground: c.foreground,
        },
      };
    case 'brand':
      return {
        fill: p.brand,
        unblurredFill: p.brand,
        pressedFill: p.brandPressed,
        border: p.brandBorder,
        foreground: c.brandForeground,
        solid: {
          fill: c.brand,
          pressedFill: c.brandPress,
          border: c.brand,
          foreground: c.brandForeground,
        },
      };
    case 'uv':
      return {
        fill: p.uv,
        unblurredFill: p.uv,
        pressedFill: p.uvPressed,
        border: p.uvBorder,
        foreground: c.uvForeground,
        solid: { fill: c.uv, pressedFill: c.uvHover, border: c.uv, foreground: c.uvForeground },
      };
    case 'danger':
      return {
        fill: p.danger,
        unblurredFill: p.danger,
        pressedFill: p.dangerPressed,
        border: p.dangerBorder,
        foreground: c.dangerForeground,
        /* TASK-117v: bone on opaque `danger` is 3.6:1 in the dark theme, so the
         * solid danger control is the outlined one — `danger` text and border
         * on `surface` (5.1:1 dark, 5.0:1 light), pressed answered by the scale. */
        solid: { fill: c.surface, pressedFill: c.surface, border: c.danger, foreground: c.danger },
      };
  }
}

/**
 * A chip or a segment on glass (`Tag`, `Tabs variant="segmented"`, TASK-117u4).
 *
 * Off, it is the neutral control glass. **On**, it inverts — `foreground` with
 * the `foreground-inverse` label, the decision `Tag` made before glass, for the
 * same reason: at chip size a tint does not read as "on", and an ember plate
 * per selected filter would put many primaries on one screen. The inverted
 * fill is opaque, so its label contrast is the opaque pair's whatever is
 * behind it; pressed, it keeps the fill and answers with the press scale.
 * Reduced transparency draws the pre-glass chip colours.
 */
export function glassChipRecipe(theme: Theme, selected: boolean): GlassRecipe {
  const c = theme.colors;
  if (selected) {
    return {
      fill: c.foreground,
      unblurredFill: c.foreground,
      pressedFill: c.foreground,
      border: c.foreground,
      foreground: c.foregroundInverse,
      solid: {
        fill: c.foreground,
        pressedFill: c.foreground,
        border: c.foreground,
        foreground: c.foregroundInverse,
      },
    };
  }
  return {
    ...glassRecipe(theme, 'neutral'),
    solid: {
      fill: c.surfaceMuted,
      pressedFill: c.surfaceSunken,
      border: c.border,
      foreground: c.foreground,
    },
  };
}

/** The label colour a glass control draws for its current layers. */
export function glassForeground(recipe: GlassRecipe, layers: { reduced: boolean }): string {
  return layers.reduced ? recipe.solid.foreground : recipe.foreground;
}

/** The tint a glass control draws for its current layers and press state. */
export function glassFill(
  recipe: GlassRecipe,
  layers: { reduced: boolean; blurred: boolean },
  pressed: boolean,
): string {
  if (layers.reduced) return pressed ? recipe.solid.pressedFill : recipe.solid.fill;
  if (pressed) return recipe.pressedFill;
  return layers.blurred ? recipe.fill : recipe.unblurredFill;
}

/**
 * The outer shadow a glass control casts (TASK-117u3): a warm ember or UV lift
 * under the accent plates, the plain `sm` shadow otherwise and whenever the
 * device asks for reduced transparency (the solid fallback is not lit glass).
 */
export function glassLift(theme: Theme, tone: GlassTone, reduced: boolean): Shadow {
  return reduced ? theme.shadows.sm : theme.glass.lift[tone];
}
