import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface WordmarkProps {
  /** Cap height of the word, in points. The monogram tile scales with it. */
  size?: number;
  /** `mark` renders the tile alone — a collapsed header, a small avatar slot. */
  variant?: 'full' | 'mark';
  tone?: 'default' | 'inverse';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The JEIGER wordmark: a monogram tile plus a Sora type treatment.
 *
 * No logo asset exists yet, so this *is* the logo. Rendering it as text rather
 * than an image means it inherits the theme and scales with the OS text-size
 * setting.
 *
 * The whole lockup carries one accessible name and the tile is hidden from the
 * accessibility tree, so a screen reader says "JEIGER" once rather than "J,
 * JEIGER" — the imported kit left both visible to it.
 */
export function Wordmark({
  size = 22,
  variant = 'full',
  tone = 'default',
  style,
  testID,
}: WordmarkProps) {
  const theme = useTheme();
  const tile = Math.round(size * 1.15);
  const tileBackground = tone === 'inverse' ? theme.palette.bone : theme.colors.brand;
  const tileForeground = tone === 'inverse' ? theme.colors.canvas : theme.colors.brandForeground;

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="header"
      accessibilityLabel="JEIGER"
      style={[{ flexDirection: 'row', alignItems: 'center', gap: Math.round(size * 0.4) }, style]}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          {
            width: tile,
            height: tile,
            borderRadius: Math.round(tile * 0.3),
            backgroundColor: tileBackground,
            alignItems: 'center',
            justifyContent: 'center',
          },
          theme.shadows.sm,
        ]}
      >
        <Text
          style={{
            fontFamily: theme.fonts.display.black,
            fontSize: Math.round(size * 0.82),
            lineHeight: Math.round(size * 0.95),
            letterSpacing: -size * 0.06,
            color: tileForeground,
          }}
        >
          J
        </Text>
      </View>
      {variant === 'full' ? (
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            fontFamily: theme.fonts.display.black,
            fontSize: size,
            lineHeight: Math.round(size * 1.1),
            letterSpacing: -size * 0.04,
            color: tone === 'inverse' ? theme.palette.bone : theme.colors.foreground,
          }}
        >
          JEIGER
        </Text>
      ) : null}
    </View>
  );
}
