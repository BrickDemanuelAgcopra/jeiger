import { useState } from 'react';
import { Animated, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon, type IconName } from '../core/Icon';

export type Hand = 'rock' | 'paper' | 'scissors';

export interface RpsHandProps {
  kind: Hand;
  size?: number;
  selected?: boolean;
  /** The pick is committed; the tile no longer responds. */
  locked?: boolean;
  /** The opponent's tile before the reveal — a face-down slab. */
  hidden?: boolean;
  onSelect?: (kind: Hand) => void;
  /** Caption under the tile. `null` hides it. */
  label?: string | null;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const ICON: Readonly<Record<Hand, IconName>> = {
  rock: 'grab',
  paper: 'hand',
  scissors: 'scissors',
};

const HAND_COLOR = {
  rock: 'rpsRock',
  paper: 'rpsPaper',
  scissors: 'rpsScissors',
} as const;

/**
 * A pick tile for the 2D Rock-Paper-Scissors fallback.
 *
 * This is what `rps.render_mode = "2d"` renders (PDD §9.3, `rps.render_mode`
 * from PDD §21): three tiles, a `CountdownRing` and a Lock button. The 3D mode
 * is a React Three Fiber scene over `expo-gl`, with these same colours; the
 * fallback exists so a low-end device, a GL failure or an accessibility
 * preference never blocks a game that money depends on.
 *
 * **The tile never decides anything.** Selecting one is a local intent; the
 * commit-reveal handshake and the result are the server's (CLAUDE.md,
 * Real-time — clients never compute results).
 */
export function RpsHand({
  kind,
  size = 104,
  selected,
  locked,
  hidden,
  onSelect,
  label,
  style,
  testID,
}: RpsHandProps) {
  const theme = useTheme();
  const color = theme.colors[HAND_COLOR[kind]];
  const depth = Math.round(size * 0.1);
  const corner = size * 0.22;

  const [scale] = useState(() => new Animated.Value(1));
  const press = (to: number) => {
    Animated.spring(scale, {
      toValue: to,
      useNativeDriver: true,
      speed: 30,
      bounciness: 10,
    }).start();
  };

  const caption = label === undefined ? kind : label;

  return (
    <Pressable
      testID={testID}
      disabled={locked || hidden}
      accessibilityRole="button"
      accessibilityLabel={hidden ? 'Opponent pick, hidden' : `Pick ${kind}`}
      accessibilityState={{ selected: Boolean(selected), disabled: Boolean(locked || hidden) }}
      onPress={() => onSelect?.(kind)}
      onPressIn={() => press(0.94)}
      onPressOut={() => press(1)}
      style={[{ alignItems: 'center', gap: theme.space[2] + theme.space[1] / 2 }, style]}
    >
      <Animated.View style={{ width: size + depth, height: size + depth, transform: [{ scale }] }}>
        {/* Two offset slabs read as an extruded edge — the flat stand-in for
            the 3D mode's actual geometry. */}
        <View
          style={{
            position: 'absolute',
            left: depth * 0.6,
            top: depth,
            width: size,
            height: size,
            borderRadius: corner,
            backgroundColor: theme.tileShadowFace,
          }}
        />
        <View
          style={{
            position: 'absolute',
            left: depth * 0.4,
            top: depth * 0.7,
            width: size,
            height: size,
            borderRadius: corner,
            backgroundColor: color,
            opacity: 0.55,
          }}
        />

        <View
          style={[
            {
              width: size,
              height: size,
              borderRadius: corner,
              backgroundColor: hidden ? theme.colors.surfaceMuted : color,
              alignItems: 'center',
              justifyContent: 'center',
              borderWidth: selected ? 2 : 1,
              borderColor: selected ? theme.palette.bone : theme.colors.borderStrong,
              opacity: locked && !selected ? theme.opacity.disabled : 1,
            },
            selected
              ? kind === 'scissors'
                ? theme.shadows.glowUv
                : theme.shadows.glowEmber
              : theme.shadows.lg,
          ]}
        >
          {hidden ? (
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
              locked
            </Text>
          ) : (
            <Icon
              name={ICON[kind]}
              size={size * 0.46}
              strokeWidth={1.6}
              // Paper is the light tile, so its glyph inverts. The other two are
              // saturated, so bone reads on both.
              color={kind === 'paper' ? theme.palette.regolith0 : theme.palette.bone}
            />
          )}
        </View>
      </Animated.View>

      {caption === null ? null : (
        <Text
          style={{
            ...theme.type.label,
            color: selected ? theme.colors.foreground : theme.colors.foregroundSubtle,
          }}
        >
          {caption}
        </Text>
      )}
    </Pressable>
  );
}
