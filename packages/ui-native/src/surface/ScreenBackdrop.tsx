import { BlurTargetView } from 'expo-blur';
import { createContext, useContext, useRef, type ReactNode, type RefObject } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';
import type { Glow } from '../theme';

/**
 * What an Android `GlassSurface` blurs.
 *
 * iOS's `UIVisualEffectView` blurs whatever is behind it. Android's blur
 * (`expo-blur`'s Dimezis method) blurs one **named** view — a `BlurTargetView`
 * that must not contain the blur itself — so the backdrop below is that view,
 * and this context hands its ref to every glass surface drawn above it. With
 * no target (a surface outside a `GlassScene`), Android draws the translucent
 * token alone rather than `expo-blur`'s own grey fallback, which is not a
 * colour of this system.
 */
const GlassTargetContext = createContext<RefObject<View | null> | null>(null);

/** The nearest `GlassScene`'s backdrop, or `null` outside one. */
export function useGlassTarget(): RefObject<View | null> | null {
  return useContext(GlassTargetContext);
}

/** One token glow as an SVG radial gradient filling its box. */
function GlowLayer({ id, glow }: { id: string; glow: Glow }) {
  return (
    <>
      <Defs>
        <RadialGradient
          id={id}
          cx={glow.cx}
          cy={glow.cy}
          rx={glow.rx}
          ry={glow.ry}
          fx={glow.cx}
          fy={glow.cy}
          gradientUnits="objectBoundingBox"
        >
          {glow.stops.map((stop) => (
            <Stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={stop.color}
              stopOpacity={stop.opacity}
            />
          ))}
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width="100%" height="100%" fill={`url(#${id})`} />
    </>
  );
}

export interface ScreenBackdropProps {
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The page behind the glass: `canvas`, then the atmosphere glows the web
 * paints on `<body>` — the ember horizon rising from below, the UV wash in
 * the top corner and its second, lower wash at the left edge
 * (`--gradient-horizon-glow`, `--gradient-uv-glow`, `--gradient-uv-glow-low`).
 *
 * Both come from the token strings through `theme.glows`, so the ellipse and
 * the stops are the web's own. Purely decorative: hidden from assistive
 * technology and from touches.
 */
export function ScreenBackdrop({ style, testID }: ScreenBackdropProps) {
  const theme = useTheme();

  return (
    <View
      testID={testID}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.canvas }, style]}
    >
      <Svg width="100%" height="100%">
        <GlowLayer id="jg-glow-horizon" glow={theme.glows.horizon} />
        <GlowLayer id="jg-glow-uv" glow={theme.glows.uv} />
        <GlowLayer id="jg-glow-uv-low" glow={theme.glows.uvLow} />
      </Svg>
    </View>
  );
}

export interface GlassSceneProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A screen's root: the backdrop, and the glass that floats over it.
 *
 * The backdrop sits in a `BlurTargetView` (a plain `View` on iOS) and its ref
 * goes down through context, so every `GlassSurface` inside blurs the glow on
 * Android as it does on iOS. The children are siblings of the target, never
 * inside it — Android's blur cannot sample a view that contains it.
 */
export function GlassScene({ children, style, testID }: GlassSceneProps) {
  const theme = useTheme();
  const target = useRef<View>(null);

  return (
    <GlassTargetContext.Provider value={target}>
      <View testID={testID} style={[{ flex: 1, backgroundColor: theme.colors.canvas }, style]}>
        <BlurTargetView ref={target} pointerEvents="none" style={StyleSheet.absoluteFill}>
          <ScreenBackdrop />
        </BlurTargetView>
        {children}
      </View>
    </GlassTargetContext.Provider>
  );
}
