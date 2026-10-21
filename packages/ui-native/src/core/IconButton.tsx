import type { ReactNode } from 'react';
import { Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { GlassMaterial, frameFill, useGlassLayers, usePressScale } from '../surface/GlassMaterial';
import type { Theme } from '../theme';
import { glassFill, glassLift, glassRecipe, type GlassAccent } from './glassRecipe';

export type IconButtonVariant = 'secondary' | 'ghost' | 'glass' | 'primary' | 'uv';
export type IconButtonSize = 'sm' | 'md' | 'lg';

export interface IconButtonProps {
  children: ReactNode;
  /**
   * The accessible name. Required, not optional: an icon-only control with no
   * name is unusable with VoiceOver or TalkBack, and every action on a feed
   * card is icon-only.
   */
  label: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  /** Reflected as `accessibilityState.selected`, so a toggle announces its state. */
  active?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  /** Forces the opaque fallback; left out, the device's Reduce Transparency setting decides. */
  reducedTransparency?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Which glass plate each variant stands on (`glassRecipe`, TASK-117u2). */
const ACCENT: Readonly<Record<IconButtonVariant, GlassAccent>> = {
  secondary: 'neutral',
  ghost: 'neutral',
  glass: 'neutral',
  primary: 'brand',
  uv: 'uv',
};

/**
 * The colour an `Icon` inside this button should take.
 *
 * Exported because the icon is the caller's child — the button cannot reach
 * into it — and leaving each call site to guess is how a UV button ends up
 * with a foreground-coloured glyph sitting on it.
 */
export function iconButtonColor(
  theme: Theme,
  variant: IconButtonVariant = 'secondary',
  active?: boolean,
): string {
  if (variant === 'primary') return theme.colors.brandForeground;
  if (variant === 'uv') return theme.colors.uvForeground;
  return active ? theme.colors.brand : theme.colors.foreground;
}

/**
 * A round, icon-only control: header actions, card overlays, row affordances.
 *
 * `hitSlop` pads whatever the visible circle is out to a 44pt target, which is
 * the floor on both platforms (WCAG 2.5.5, Apple HIG, Material). A 32pt button
 * therefore still takes a 44pt tap.
 *
 * Glass, like `Button` (TASK-117u2): a round `GlassMaterial` on the neutral
 * plate for `secondary`/`ghost`/`glass`, the brand or UV plate otherwise.
 */
export function IconButton({
  children,
  label,
  variant = 'secondary',
  size = 'md',
  active,
  disabled,
  onPress,
  reducedTransparency,
  style,
  testID,
}: IconButtonProps) {
  const theme = useTheme();
  const layers = useGlassLayers(reducedTransparency);
  const scale = usePressScale();
  const tone = ACCENT[variant];
  const recipe = glassRecipe(theme, tone);
  const diameter = theme.control[size];

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled), selected: active }}
      hitSlop={Math.max(0, (theme.control.hitTarget - diameter) / 2)}
      style={({ pressed }) => [
        {
          width: diameter,
          height: diameter,
          borderRadius: diameter / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: frameFill(layers, glassFill(recipe, layers, pressed && !disabled)),
          opacity: disabled ? theme.opacity.disabled : 1,
          transform: [{ scale: scale(pressed && !disabled) }],
        },
        variant === 'ghost' ? null : glassLift(theme, tone, layers.reduced),
        style,
      ]}
    >
      {({ pressed }) => (
        <>
          <GlassMaterial
            layers={layers}
            radius={diameter / 2}
            fill={glassFill(recipe, layers, pressed && !disabled)}
            border={layers.reduced ? recipe.solid.border : recipe.border}
            tone={tone}
            pressed={pressed && !disabled}
            compact
            intensity={theme.glass.intensity}
            {...(testID === undefined ? {} : { testID })}
          />
          {children}
        </>
      )}
    </Pressable>
  );
}
