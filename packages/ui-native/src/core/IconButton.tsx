import type { ReactNode } from 'react';
import { Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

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
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function background(theme: Theme, variant: IconButtonVariant, pressed: boolean): string {
  const c = theme.colors;
  switch (variant) {
    case 'secondary':
      return pressed ? c.surfaceSunken : c.surfaceMuted;
    case 'ghost':
      return pressed ? c.surfaceMuted : 'transparent';
    case 'glass':
      return pressed ? c.surfaceMuted : c.glass;
    case 'primary':
      return pressed ? c.brandHover : c.brand;
    case 'uv':
      return pressed ? c.uvHover : c.uv;
  }
}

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
 */
export function IconButton({
  children,
  label,
  variant = 'secondary',
  size = 'md',
  active,
  disabled,
  onPress,
  style,
  testID,
}: IconButtonProps) {
  const theme = useTheme();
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
          backgroundColor: background(theme, variant, pressed && !disabled),
          borderWidth: 1,
          borderColor:
            variant === 'glass' || variant === 'secondary' ? theme.colors.border : 'transparent',
          opacity: disabled ? theme.opacity.disabled : 1,
          transform: [{ scale: pressed && !disabled ? theme.motion.pressScale : 1 }],
        },
        variant === 'ghost' ? null : theme.shadows.sm,
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}
