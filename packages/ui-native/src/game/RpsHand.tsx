import { useState } from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';
import { RpsBurst, RpsCharacter } from './RpsCharacter';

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
  /**
   * Another tile in the row was chosen: this one dozes off, eyes shut
   * (TASK-155). `RpsPickPanel` knows; a tile alone does not.
   */
  dozing?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const HAND_COLOR = {
  rock: 'rpsRock',
  paper: 'rpsPaper',
  scissors: 'rpsScissors',
} as const;

/** A chosen tile's edge, in its sign's colour. */
const EDGE = { rock: 'ember300', paper: 'bone', scissors: 'uv300' } as const;

/**
 * A pick tile for the 2D Rock-Paper-Scissors fallback.
 *
 * This is what `rps.render_mode = "2d"` renders (PDD §9.3, `rps.render_mode`
 * from PDD §21): three tiles, a `CountdownRing` and a Lock button. The 3D mode
 * draws an arena behind these same tiles; the
 * fallback exists so a low-end device, an arena that will not draw or an accessibility
 * preference never blocks a game that money depends on.
 *
 * One dark face with a hairline edge, lit faintly from above in its sign's
 * colour; chosen, the edge and a glow say so. The web's tile (`rps-hand.tsx`),
 * with the same character standing in it (TASK-297).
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
  dozing = false,
  style,
  testID,
}: RpsHandProps) {
  const theme = useTheme();
  const color = theme.colors[HAND_COLOR[kind]];
  const corner = size * 0.24;

  const [scale] = useState(() => new Animated.Value(1));
  const [pressed, setPressed] = useState(false);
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
      onPressIn={() => {
        press(0.94);
        setPressed(true);
      }}
      onPressOut={() => {
        press(1);
        setPressed(false);
      }}
      // A chosen character stands in front of its neighbours.
      style={[{ alignItems: 'center', gap: theme.space[2], zIndex: selected ? 1 : 0 }, style]}
    >
      <Animated.View style={{ width: size, height: size, transform: [{ scale }] }}>
        <View
          style={[
            {
              width: size,
              height: size,
              borderRadius: corner,
              backgroundColor: hidden ? theme.colors.surfaceMuted : theme.colors.surface,
              alignItems: 'center',
              justifyContent: 'center',
              borderWidth: 1,
              borderColor: hidden
                ? theme.colors.borderStrong
                : selected
                  ? theme.palette[EDGE[kind]]
                  : theme.colors.border,
              opacity: locked && !selected ? theme.opacity.disabled : 1,
            },
            selected
              ? kind === 'scissors'
                ? theme.shadows.glowUv
                : theme.shadows.glowEmber
              : theme.shadows.md,
          ]}
        >
          {hidden ? (
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
              locked
            </Text>
          ) : (
            <>
              {/* A tint of the hand's colour behind its character (a rock on a
                  solid rock square would vanish). */}
              <Svg width={size - 2} height={size - 2} style={StyleSheet.absoluteFill}>
                <Defs>
                  <LinearGradient id="tint" x1="0%" y1="0%" x2="0%" y2="100%">
                    <Stop offset="0" stopColor={color} stopOpacity={0.25} />
                    <Stop offset="1" stopColor={color} stopOpacity={0.05} />
                  </LinearGradient>
                </Defs>
                <Rect width={size - 2} height={size - 2} rx={corner - 1} fill="url(#tint)" />
              </Svg>
              <RpsCharacter
                kind={kind}
                size={Math.round(size * 0.9)}
                mood={dozing ? 'asleep' : selected || pressed ? 'happy' : 'idle'}
                act={dozing ? 'doze' : selected ? 'pop' : pressed ? 'hop' : 'rest'}
                still={onSelect === undefined}
                testID={testID === undefined ? undefined : `${testID}-character`}
              />
              {selected && onSelect !== undefined ? (
                <RpsBurst
                  key={kind}
                  size={size}
                  color={color}
                  testID={testID === undefined ? undefined : `${testID}-burst`}
                />
              ) : null}
            </>
          )}
        </View>
      </Animated.View>

      {caption === null ? null : (
        <Text
          style={{
            ...theme.type.bodySm,
            textTransform: 'capitalize',
            color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
          }}
        >
          {caption}
        </Text>
      )}
    </Pressable>
  );
}
