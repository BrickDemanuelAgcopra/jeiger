import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

export type ButtonVariant =
  'primary' | 'uv' | 'secondary' | 'ghost' | 'outline' | 'danger' | 'glass';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ButtonProps {
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconLeft?: ReactNode;
  iconRight?: ReactNode;
  fullWidth?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  /** Required when `children` is not a plain string — an icon-only button has no name otherwise. */
  accessibilityLabel?: string;
  testID?: string;
}

interface Palette {
  background: string;
  foreground: string;
  border: string;
}

function palette(theme: Theme, variant: ButtonVariant, pressed: boolean): Palette {
  const c = theme.colors;
  switch (variant) {
    case 'primary':
      return {
        background: pressed ? c.brandPress : c.brand,
        foreground: c.brandForeground,
        border: 'transparent',
      };
    case 'uv':
      return {
        background: pressed ? c.uvHover : c.uv,
        foreground: c.uvForeground,
        border: 'transparent',
      };
    case 'secondary':
      return {
        background: pressed ? c.surfaceSunken : c.surfaceMuted,
        foreground: c.foreground,
        border: c.border,
      };
    case 'ghost':
      return {
        background: pressed ? c.surfaceMuted : 'transparent',
        foreground: c.foreground,
        border: 'transparent',
      };
    case 'outline':
      return {
        background: pressed ? c.surfaceMuted : 'transparent',
        foreground: c.foreground,
        border: c.borderStrong,
      };
    case 'danger':
      return {
        background: c.danger,
        foreground: c.dangerForeground,
        border: 'transparent',
      };
    case 'glass':
      return {
        background: pressed ? c.surfaceMuted : c.glass,
        foreground: c.foreground,
        border: c.borderStrong,
      };
  }
}

/** Horizontal padding grows with the control height, keeping the pill proportionate. */
const PADDING_STEP: Record<ButtonSize, 4 | 5 | 6 | 8> = { sm: 4, md: 5, lg: 6, xl: 8 };

/**
 * The pill button. One primary per screen; `uv` is reserved for Date Mode and
 * anything the system itself is doing.
 *
 * Two things the imported kit got wrong and this does not:
 *
 * - It computed the palette twice per render, once for the text colour and
 *   again inside the style callback, so a pressed button drew pressed
 *   background under unpressed text.
 * - It fell through to `undefined` for an unknown variant. The switch here is
 *   exhaustive over the union, so a new variant is a compile error rather than
 *   an unstyled button.
 */
export function Button({
  children,
  variant = 'primary',
  size = 'md',
  iconLeft,
  iconRight,
  fullWidth,
  disabled,
  loading,
  onPress,
  style,
  accessibilityLabel,
  testID,
}: ButtonProps) {
  const theme = useTheme();
  const busy = Boolean(loading);
  const inert = Boolean(disabled) || busy;

  const horizontal = theme.space[PADDING_STEP[size]];

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={inert}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: inert, busy }}
      // A small button's visual height is 32; the touch target must still
      // reach 44 (WCAG 2.5.5, Apple HIG).
      hitSlop={Math.max(0, (theme.control.hitTarget - theme.control[size]) / 2)}
      style={({ pressed }) => {
        const p = palette(theme, variant, pressed && !inert);
        return [
          styles.base,
          {
            height: theme.control[size],
            paddingHorizontal: horizontal,
            borderRadius: theme.radius.button,
            gap: theme.space[2],
            backgroundColor: p.background,
            borderColor: p.border,
            alignSelf: fullWidth ? 'stretch' : 'flex-start',
            opacity: inert ? theme.opacity.disabled : 1,
            transform: [{ scale: pressed && !inert ? theme.motion.pressScale : 1 }],
          },
          variant === 'ghost' || variant === 'outline' ? null : theme.shadows.sm,
          style,
        ];
      }}
    >
      {busy ? (
        <ActivityIndicator size="small" color={palette(theme, variant, false).foreground} />
      ) : (
        iconLeft
      )}
      {typeof children === 'string' ? (
        <Text
          style={[
            theme.type.bodySm,
            {
              fontFamily: theme.fonts.body.semibold,
              fontSize: theme.type[size === 'xl' ? 'body' : 'bodySm'].fontSize,
              color: palette(theme, variant, false).foreground,
            },
          ]}
        >
          {children}
        </Text>
      ) : (
        children
      )}
      {iconRight}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
});
