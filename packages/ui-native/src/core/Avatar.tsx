import { Image, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface AvatarProps {
  src?: string;
  /** Required: it is both the accessible name and the initials fallback. */
  name: string;
  size?: AvatarSize | number;
  /** Identity-verified (feature map §30) — a UV ring, not a badge overlay. */
  verified?: boolean;
  online?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Diameters, expressed against the control scale so they track the token. */
const SIZES: Readonly<
  Record<AvatarSize, (control: { sm: number; md: number; lg: number; xl: number }) => number>
> = {
  xs: (c) => c.sm - 8,
  sm: (c) => c.sm,
  md: (c) => c.md,
  lg: (c) => c.xl,
  xl: (c) => c.xl + 24,
};

/** "Ava Reyes" → "AR". A single-word name gives one letter, not a truncation. */
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .filter((letter): letter is string => Boolean(letter))
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

/**
 * A user avatar with an initials fallback.
 *
 * The verified ring and the presence dot are visual only, so the accessible
 * name states them too — a ring colour conveys nothing to a screen reader
 * (WCAG 1.4.1). The imported kit put `accessibilityLabel` on the inner `Image`,
 * which meant an avatar without a photo had no name at all.
 */
export function Avatar({ src, name, size = 'md', verified, online, style, testID }: AvatarProps) {
  const theme = useTheme();
  const diameter = typeof size === 'number' ? size : SIZES[size](theme.control);
  const dot = Math.max(theme.space[2], Math.round(diameter * 0.26));

  const description = [name, verified && 'verified', online && 'online'].filter(Boolean).join(', ');

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="image"
      accessibilityLabel={description}
      style={[{ width: diameter, height: diameter }, style]}
    >
      <View
        style={{
          width: diameter,
          height: diameter,
          borderRadius: diameter / 2,
          overflow: 'hidden',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.colors.surfaceSunken,
          borderWidth: verified ? 2 : 0,
          borderColor: theme.colors.uv,
        }}
      >
        {src ? (
          <Image source={{ uri: src }} style={{ width: '100%', height: '100%' }} />
        ) : (
          <Text
            style={{
              fontFamily: theme.fonts.display.semibold,
              fontSize: Math.round(diameter * 0.36),
              lineHeight: Math.round(diameter * 0.42),
              color: theme.palette.bone,
              letterSpacing: -0.5,
            }}
          >
            {initialsOf(name)}
          </Text>
        )}
      </View>
      {online ? (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            backgroundColor: theme.colors.success,
            borderWidth: 2,
            borderColor: theme.colors.canvas,
          }}
        />
      ) : null}
    </View>
  );
}
