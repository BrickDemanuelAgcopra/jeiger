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
import { GlassMaterial, frameFill, useGlassLayers, usePressScale } from '../surface/GlassMaterial';
import {
  glassFill,
  glassForeground,
  glassLift,
  glassRecipe,
  type GlassAccent,
} from './glassRecipe';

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
  /**
   * For a button that opens and closes a group below it (the card sheet's
   * Create Event, q1290): announced as expanded or collapsed. Left out, the
   * button states nothing about it.
   */
  expanded?: boolean;
  /**
   * Forces the opaque fallback. Left out, the device's Reduce Transparency
   * setting decides; a prop so a test can drive both without a native module.
   */
  reducedTransparency?: boolean;
  testID?: string;
}

/** Which glass plate each variant stands on (`glassRecipe`). */
const ACCENT: Readonly<Record<ButtonVariant, GlassAccent>> = {
  primary: 'brand',
  uv: 'uv',
  danger: 'danger',
  secondary: 'neutral',
  outline: 'neutral',
  ghost: 'neutral',
  glass: 'neutral',
};

/** Horizontal padding grows with the control height, keeping the pill proportionate. */
const PADDING_STEP: Record<ButtonSize, 4 | 5 | 6 | 8> = { sm: 4, md: 5, lg: 6, xl: 8 };

/**
 * The pill button. One primary per screen; `uv` is reserved for Date Mode and
 * anything the system itself is doing.
 *
 * **Every variant is glass (TASK-117u2).** The pill is a `GlassMaterial` —
 * the blur where the platform draws one, a tint, the `glass-sheen` light, the
 * edge line and a 1pt outline — and the variant picks the plate: `primary`
 * the `glass-brand` plate with its `glass-brand-border` rim, `uv` and
 * `danger` the same recipe in their own colour, and `secondary`, `outline`,
 * `ghost` and `glass` the neutral panel glass. Reduce Transparency draws the
 * opaque pre-glass colours instead.
 *
 * Two things the imported kit got wrong and this does not:
 *
 * - It computed the palette twice per render, once for the text colour and
 *   again inside the style callback, so a pressed button drew pressed
 *   background under unpressed text. The fill and the label read one recipe.
 * - It fell through to `undefined` for an unknown variant. `ACCENT` is a
 *   record over the union, so a new variant is a compile error rather than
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
  expanded,
  reducedTransparency,
  testID,
}: ButtonProps) {
  const theme = useTheme();
  const layers = useGlassLayers(reducedTransparency);
  const scale = usePressScale();
  const tone = ACCENT[variant];
  const recipe = glassRecipe(theme, tone);
  const busy = Boolean(loading);
  const inert = Boolean(disabled) || busy;
  const border = layers.reduced ? recipe.solid.border : recipe.border;

  const horizontal = theme.space[PADDING_STEP[size]];

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={inert}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{
        disabled: inert,
        busy,
        ...(expanded === undefined ? {} : { expanded }),
      }}
      // A small button's visual height is 32; the touch target must still
      // reach 44 (WCAG 2.5.5, Apple HIG).
      hitSlop={Math.max(0, (theme.control.hitTarget - theme.control[size]) / 2)}
      style={({ pressed }) => {
        const fill = glassFill(recipe, layers, pressed && !inert);
        return [
          styles.base,
          {
            height: theme.control[size],
            paddingHorizontal: horizontal,
            borderRadius: theme.radius.button,
            gap: theme.space[2],
            backgroundColor: frameFill(layers, fill),
            alignSelf: fullWidth ? 'stretch' : 'flex-start',
            opacity: inert ? theme.opacity.disabled : 1,
            transform: [{ scale: scale(pressed && !inert) }],
          },
          variant === 'ghost' ? null : glassLift(theme, tone, layers.reduced),
          style,
        ];
      }}
    >
      {({ pressed }) => (
        <>
          <GlassMaterial
            layers={layers}
            radius={theme.radius.button}
            fill={glassFill(recipe, layers, pressed && !inert)}
            border={border}
            tone={tone}
            pressed={pressed && !inert}
            compact
            intensity={theme.glass.intensity}
            {...(testID === undefined ? {} : { testID })}
          />
          {busy ? (
            <ActivityIndicator size="small" color={glassForeground(recipe, layers)} />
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
                  color: glassForeground(recipe, layers),
                },
              ]}
            >
              {children}
            </Text>
          ) : (
            children
          )}
          {iconRight}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
