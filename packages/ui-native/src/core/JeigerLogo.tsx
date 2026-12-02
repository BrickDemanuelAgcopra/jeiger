import { useEffect, useId, useState } from 'react';
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import {
  JEIGER_BRAND_GRADIENT,
  JEIGER_BRAND_GRADIENT_OFFSETS,
  JEIGER_LOGO_ASPECT,
  JEIGER_LOGO_DOTS,
  JEIGER_LOGO_GHOST_OPACITY,
  JEIGER_LOGO_LOOP_MS,
  JEIGER_LOGO_PATH,
  JEIGER_LOGO_PATH_LENGTH,
  JEIGER_LOGO_PHASES,
  JEIGER_LOGO_STROKE,
  JEIGER_LOGO_VIEWBOX,
  JEIGER_MARK_PATH,
  JEIGER_MARK_RADIUS,
  JEIGER_MARK_STROKE,
  JEIGER_MARK_VIEWBOX,
} from '@jeiger/contracts';

import { useTheme } from '../ThemeProvider';
import { useReducedMotion } from '../lib/useReducedMotion';
import type { Theme } from '../theme';

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** `'ember-300'` → the theme's `palette.ember300`. */
function paletteColour(theme: Theme, step: string): string {
  const key = step.replace(/-(\d)/u, '$1') as keyof Theme['palette'];
  return theme.palette[key];
}

/** The gradient's three stops for this theme (`JEIGER_BRAND_GRADIENT`). */
function useStops(): readonly string[] {
  const theme = useTheme();
  return JEIGER_BRAND_GRADIENT[theme.name].map((step) => paletteColour(theme, step));
}

/** The dash's ends sit just past the stroke's, so no round cap shows at rest (the web's ±1.05). */
const OFF = JEIGER_LOGO_PATH_LENGTH * 1.05;

export interface JeigerLogoProps {
  /** The logo's height in points; the width follows its aspect. */
  height?: number;
  /**
   * Trace the word, hold it, wipe it, over and over (TASK-231) — the sign-in
   * screens. Drawn still under the system's Reduce Motion either way.
   */
  animated?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * JEIGER's logo: "jeiger" in one handwritten stroke, ember into UV — the web's
 * `JeigerLogo`, from the same geometry (`@jeiger/contracts` `brand-mark.ts`).
 *
 * The phone has no `pathLength`, so the stroke is dashed by its measured
 * length (`JEIGER_LOGO_PATH_LENGTH`). The loop runs on the JS thread (an SVG
 * prop cannot use the native driver), which is why only the sign-in screens
 * animate it. One accessible name, "JEIGER".
 */
export function JeigerLogo({ height = 40, animated = false, style, testID }: JeigerLogoProps) {
  const stops = useStops();
  const gradient = `jg-logo-${useId().replaceAll(':', '')}`;
  const reduced = useReducedMotion();
  const moving = animated && !reduced;
  // State, not a ref: the values are drawn by the paths below, and one
  // instance each must live as long as the logo does.
  const [trace] = useState(() => new Animated.Value(0));
  const [dots] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!moving) {
      trace.setValue(0);
      dots.setValue(1);
      return undefined;
    }
    const { traced, held } = JEIGER_LOGO_PHASES;
    const ms = (fraction: number): number => Math.round(JEIGER_LOGO_LOOP_MS * fraction);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.sequence([
            Animated.timing(trace, { toValue: OFF, duration: 0, useNativeDriver: false }),
            Animated.timing(trace, {
              toValue: 0,
              duration: ms(traced),
              easing: Easing.bezier(0.45, 0, 0.3, 1),
              useNativeDriver: false,
            }),
          ]),
          Animated.sequence([
            Animated.timing(dots, { toValue: 0, duration: 0, useNativeDriver: false }),
            Animated.delay(ms(traced - 0.01)),
            Animated.timing(dots, { toValue: 1, duration: ms(0.05), useNativeDriver: false }),
          ]),
        ]),
        Animated.delay(ms(held - traced - 0.04)),
        Animated.parallel([
          Animated.timing(trace, {
            toValue: -OFF,
            duration: ms(1 - held),
            easing: Easing.bezier(0.6, 0, 0.6, 1),
            useNativeDriver: false,
          }),
          Animated.sequence([
            Animated.delay(ms(0.04)),
            Animated.timing(dots, { toValue: 0, duration: ms(0.1), useNativeDriver: false }),
          ]),
        ]),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [dots, moving, trace]);

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="header"
      accessibilityLabel="JEIGER"
      style={[{ height, width: Math.round(height * JEIGER_LOGO_ASPECT) }, style]}
    >
      <Svg width="100%" height="100%" viewBox={JEIGER_LOGO_VIEWBOX}>
        <Defs>
          <LinearGradient
            id={gradient}
            gradientUnits="userSpaceOnUse"
            x1="4"
            y1="0"
            x2="302"
            y2="0"
          >
            {JEIGER_BRAND_GRADIENT_OFFSETS.map((offset, index) => (
              <Stop key={offset} offset={offset} stopColor={stops[index]} />
            ))}
          </LinearGradient>
        </Defs>
        <G
          fill="none"
          stroke={`url(#${gradient})`}
          strokeWidth={JEIGER_LOGO_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/*
            The word, faint and still, under the trace, so the moving logo is
            never blank between loops (owner, 2026-12-02; the web's rule).
          */}
          {moving ? (
            <G opacity={JEIGER_LOGO_GHOST_OPACITY} testID="jeiger-logo-ghost">
              <Path d={JEIGER_LOGO_PATH} />
              {JEIGER_LOGO_DOTS.map((dot) => (
                <Path key={dot} d={dot} />
              ))}
            </G>
          ) : null}
          <AnimatedPath
            d={JEIGER_LOGO_PATH}
            {...(moving
              ? {
                  strokeDasharray: [JEIGER_LOGO_PATH_LENGTH, JEIGER_LOGO_PATH_LENGTH * 1.1],
                  strokeDashoffset: trace,
                }
              : {})}
          />
          {JEIGER_LOGO_DOTS.map((dot) => (
            <AnimatedPath key={dot} d={dot} {...(moving ? { strokeOpacity: dots } : {})} />
          ))}
        </G>
      </Svg>
    </View>
  );
}

export interface JeigerMarkProps {
  /** The tile's side in points. */
  size?: number;
  /** Draw the regolith tile behind the J; off for a J on a surface. */
  tile?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** JEIGER's mark: the script J on its rounded regolith tile — the app icon at any size. */
export function JeigerMark({ size = 32, tile = true, style, testID }: JeigerMarkProps) {
  const theme = useTheme();
  const stops = useStops();
  const gradient = `jg-mark-${useId().replaceAll(':', '')}`;
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="image"
      accessibilityLabel="JEIGER"
      style={[{ width: size, height: size }, style]}
    >
      <Svg width="100%" height="100%" viewBox={JEIGER_MARK_VIEWBOX}>
        <Defs>
          <LinearGradient
            id={gradient}
            gradientUnits="userSpaceOnUse"
            x1="14"
            y1="10"
            x2="50"
            y2="56"
          >
            {JEIGER_BRAND_GRADIENT_OFFSETS.map((offset, index) => (
              <Stop key={offset} offset={offset} stopColor={stops[index]} />
            ))}
          </LinearGradient>
        </Defs>
        {tile ? (
          <Rect width="64" height="64" rx={JEIGER_MARK_RADIUS} fill={theme.palette.regolith50} />
        ) : null}
        <Path
          d={JEIGER_MARK_PATH}
          fill="none"
          stroke={`url(#${gradient})`}
          strokeWidth={JEIGER_MARK_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    </View>
  );
}
