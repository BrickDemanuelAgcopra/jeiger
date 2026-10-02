import { useEffect, useState } from 'react';
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native';
import type { RpsVictoryAnimation } from '@jeiger/contracts';

import { useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

export interface RpsVictoryBurstProps {
  /** The match winner's equipped animation (`RpsViewState.victory`). */
  animation: RpsVictoryAnimation;
  /**
   * WCAG 2.3.3: nothing plays. The result sheet already says who won, so the
   * burst is decoration and there is nothing to replace it with. A prop, as
   * `RpsArena2D` takes it, so a test drives both without a native module.
   */
  reducedMotion?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Where each particle starts, as a fraction of the width, so every run is the same picture. */
const SPOTS = [0.08, 0.22, 0.35, 0.48, 0.61, 0.74, 0.87, 0.15, 0.42, 0.68] as const;

/**
 * The winner's victory animation over the arena (P102c · `RPS-8`; PDD §9.4).
 *
 * The native half of `packages/ui/src/game/rps-victory-burst.tsx`, and built
 * to the same rule: **decoration only** — hidden from the accessibility tree,
 * `pointerEvents="none"`, absent under reduced motion — and drawn in theme
 * tokens, so a catalogue item names one of the four `RPS_VICTORY_ANIMATIONS`
 * and never a colour. One `Animated.Value` runs once from 0 to 1 and every
 * particle is an interpolation of it.
 */
export function RpsVictoryBurst({
  animation,
  reducedMotion = false,
  style,
  testID,
}: RpsVictoryBurstProps) {
  const theme = useTheme();
  const [progress] = useState(() => new Animated.Value(0));
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (reducedMotion) return undefined;
    progress.setValue(0);
    const run = Animated.timing(progress, {
      toValue: 1,
      duration: theme.motion.cinematic * 3,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [reducedMotion, progress, theme.motion.cinematic]);

  if (reducedMotion) return null;

  return (
    <View
      testID={testID}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[
        { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden' },
        style,
      ]}
    >
      {particles(animation, progress, width, theme)}
    </View>
  );
}

function particles(
  animation: RpsVictoryAnimation,
  progress: Animated.Value,
  width: number,
  theme: Theme,
) {
  const fade = progress.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 1, 0] });
  const size = theme.space[2];
  switch (animation) {
    case 'confetti':
      return SPOTS.map((spot, index) => (
        <Animated.View
          key={spot}
          style={{
            position: 'absolute',
            top: 0,
            left: spot * width,
            width: size,
            height: size,
            borderRadius: theme.radius.xs,
            backgroundColor: [theme.colors.brand, theme.colors.uv, theme.colors.warning][index % 3],
            opacity: fade,
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-size, theme.space[20] * (4 + (index % 3))],
                }),
              },
              {
                rotate: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: ['0deg', '540deg'],
                }),
              },
            ],
          }}
        />
      ));
    case 'fireworks':
      return [0.25, 0.5, 0.75].map((spot) => (
        <Animated.View
          key={spot}
          style={{
            position: 'absolute',
            top: theme.space[16],
            left: spot * width - theme.space[12],
            width: theme.space[12] * 2,
            height: theme.space[12] * 2,
            borderRadius: theme.radius.pill,
            borderWidth: 2,
            borderStyle: 'dotted',
            borderColor: theme.colors.brand,
            opacity: fade,
            transform: [
              { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1.6] }) },
            ],
          }}
        />
      ));
    case 'spotlight':
      return (
        <Animated.View
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: width / 4,
            width: width / 2,
            borderRadius: theme.radius.pill,
            backgroundColor: theme.colors.brandSoft,
            opacity: fade,
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-width / 4, width / 4],
                }),
              },
            ],
          }}
        />
      );
    default:
      return [0, 1].map((ring) => (
        <Animated.View
          key={ring}
          style={{
            position: 'absolute',
            top: '50%',
            left: width / 2 - theme.space[20],
            width: theme.space[20] * 2,
            height: theme.space[20] * 2,
            marginTop: -theme.space[20],
            borderRadius: theme.radius.pill,
            borderWidth: 2,
            borderColor: theme.colors.uv,
            opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
            transform: [
              {
                scale: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.1 + ring * 0.3, 2.4],
                }),
              },
            ],
          }}
        />
      ));
  }
}
