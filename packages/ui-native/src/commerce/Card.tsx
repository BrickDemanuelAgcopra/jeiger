import type { ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

export type CardVariant = 'default' | 'raised' | 'glass' | 'outline';

export interface CardProps {
  children?: ReactNode;
  variant?: CardVariant;
  /** Inner padding. Defaults to the 20pt step. */
  padding?: number;
  radius?: number;
  onPress?: () => void;
  /** Required when the card is pressable — a card with no name is an unlabelled button. */
  accessibilityLabel?: string;
  /** A pressable card is a `button` unless it navigates somewhere, where it is a `link`. */
  accessibilityRole?: 'button' | 'link';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function surface(theme: Theme, variant: CardVariant): ViewStyle {
  const c = theme.colors;
  switch (variant) {
    case 'default':
      return { backgroundColor: c.surface, borderColor: c.border, ...theme.shadows.sm };
    case 'raised':
      return { backgroundColor: c.surfaceMuted, borderColor: c.border, ...theme.shadows.md };
    case 'glass':
      return { backgroundColor: c.glass, borderColor: c.borderStrong, ...theme.shadows.lg };
    case 'outline':
      return { backgroundColor: 'transparent', borderColor: c.borderStrong };
  }
}

/**
 * The surface container every other card builds on.
 *
 * Four depths, each saying where the surface sits rather than how important it
 * is: `default` on the page, `raised` above other cards, `glass` over content
 * that must stay partly visible, `outline` a grouping that is not a separate
 * plane.
 *
 * `glass` here is a translucent fill, not a blur. React Native has no backdrop
 * filter; `GlassSurface` is the real blur (`expo-blur`), for the single
 * panels and bars where one matters (TASK-117u).
 */
export function Card({
  children,
  variant = 'default',
  padding,
  radius,
  onPress,
  accessibilityLabel,
  accessibilityRole = 'button',
  style,
  testID,
}: CardProps) {
  const theme = useTheme();

  const base: StyleProp<ViewStyle> = [
    {
      borderRadius: radius ?? theme.radius.card,
      padding: padding ?? theme.space[5],
      borderWidth: 1,
    },
    surface(theme, variant),
    style,
  ];

  if (!onPress) {
    return (
      <View testID={testID} style={base}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [base, { transform: [{ scale: pressed ? 0.985 : 1 }] }]}
    >
      {children}
    </Pressable>
  );
}
