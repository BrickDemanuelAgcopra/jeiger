import { useState } from 'react';
import { Animated, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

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
  dozing = false,
  style,
  testID,
}: RpsHandProps) {
  const theme = useTheme();
  const color = theme.colors[HAND_COLOR[kind]];
  const depth = Math.round(size * 0.1);
  const corner = size * 0.22;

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
            backgroundColor: theme.colors.surface,
            opacity: 0.55,
          }}
        />

        <View
          style={[
            {
              width: size,
              height: size,
              borderRadius: corner,
              backgroundColor: hidden ? theme.colors.surfaceMuted : theme.colors.surface,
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
            <>
              {/* A tint of the hand's colour behind its character (a rock on a
                  solid rock square would vanish). */}
              <View
                style={{
                  position: 'absolute',
                  top: size * 0.06,
                  left: size * 0.06,
                  right: size * 0.06,
                  bottom: size * 0.06,
                  borderRadius: corner * 0.8,
                  backgroundColor: color,
                  opacity: 0.2,
                }}
              />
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
