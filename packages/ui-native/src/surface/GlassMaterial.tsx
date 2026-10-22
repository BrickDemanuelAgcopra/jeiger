import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { createContext, useContext, useEffect, useId, useState } from 'react';
import {
  Animated,
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Svg, {
  Defs,
  LinearGradient as SvgLinear,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { useTheme } from '../ThemeProvider';
import { useReducedMotion } from '../lib/useReducedMotion';
import { useReducedTransparency } from '../lib/useReducedTransparency';
import { gradientLine, innerLight, type AngledGradient, type GlassTone, type Glow } from '../theme';
import { useGlassTarget } from './ScreenBackdrop';

/** Glass is one plane: anything inside a glass surface draws its tint and no second blur. */
export const InsideGlass = createContext(false);

export interface GlassLayers {
  /** The device (or a prop) asked for less transparency: draw the solid fallback. */
  reduced: boolean;
  /** Paint the `expo-blur` view at all. */
  blurred: boolean;
  /** Android only: the backdrop to blur (`GlassScene`), or none. */
  target: ReturnType<typeof useGlassTarget>;
}

/**
 * Which layers a piece of glass draws, decided in one place for every surface
 * and every glass button.
 *
 * - **Reduced transparency** → the caller's solid fallback, no blur, no light.
 * - **iOS** → the system blur, always: `UIVisualEffectView` samples whatever is behind it.
 * - **Android** → the blur only over a `GlassScene`'s backdrop. Without one
 *   `expo-blur` paints a grey of its own, so the token tint is drawn alone.
 * - **Nested** (inside a `GlassSurface`) → the tint only; glass on glass is one blur too many.
 */
export function useGlassLayers(reducedTransparency?: boolean): GlassLayers {
  const deviceReduced = useReducedTransparency();
  const nested = useContext(InsideGlass);
  const target = useGlassTarget();
  const reduced = reducedTransparency ?? deviceReduced;
  if (reduced) return { reduced, blurred: false, target: null };
  const platformCanBlur = Platform.OS === 'ios' || (Platform.OS === 'android' && target !== null);
  return { reduced, blurred: platformCanBlur && !nested, target };
}

/**
 * The frame's own background under a `GlassMaterial`.
 *
 * Android casts `elevation` only from a view with a background, so there the
 * frame always carries the fill — under the blur where one is drawn (the blur
 * covers it), as the tint itself where none is. iOS draws the fill above the
 * blur, so its frame is clear whenever it blurs.
 */
export function frameFill(layers: GlassLayers, fill: string): string {
  return Platform.OS === 'android' || !layers.blurred ? fill : 'transparent';
}

/**
 * The press scale a glass control applies — the token's, or none when the
 * device asks for reduced motion (WCAG 2.3.3).
 */
export function usePressScale(): (pressed: boolean) => number {
  const theme = useTheme();
  const still = useReducedMotion();
  return (pressed) => (pressed && !still ? theme.motion.pressScale : 1);
}

export interface GlassMaterialProps {
  layers: GlassLayers;
  radius: number;
  /** The tint drawn over the blur; where nothing blurs the frame carries it (`frameFill`). */
  fill: string;
  /** The base 1pt outline (`glass-border`, a plate's rim colour, or the solid fallback's). */
  border: string;
  /** Which rim, inner light and lift the glass wears (`theme.glass.rims`, `inner`). */
  tone?: GlassTone;
  intensity: number;
  /** A control's press: the rim brightens and the lens dims, animated on the native driver. */
  pressed?: boolean;
  /**
   * A control: the lens is drawn in its top half (the web's `bg-size-[100%_50%]`),
   * so it is gone by a quarter of the height, above the label's first glyph.
   */
  compact?: boolean;
  /**
   * Draw the tint here even where nothing blurs — for a frame that carries no
   * background of its own (a `Badge`, which casts no shadow).
   */
  ownsFill?: boolean;
  testID?: string;
}

/** `react-native-svg` gradient ids must be valid XML names; `useId` gives `:r1:`. */
function svgId(raw: string, suffix: string): string {
  return `jg${raw.replace(/[^a-zA-Z0-9]/g, '')}${suffix}`;
}

/** A gradient's stops as `react-native-svg` children (a gradient takes an array of `Stop`). */
function stopsOf(gradient: { stops: Glow['stops'] }) {
  return gradient.stops.map((stop) => (
    <Stop
      key={stop.offset}
      offset={stop.offset}
      stopColor={stop.color}
      stopOpacity={stop.opacity}
    />
  ));
}

/** The specular ring: an angled gradient stroked inside the rounded box. */
function Rim({
  id,
  rim,
  width,
  height,
  radius,
  stroke,
}: {
  id: string;
  rim: AngledGradient;
  width: number;
  height: number;
  radius: number;
  stroke: number;
}) {
  const line = gradientLine(rim.angle, width, height);
  const corner = Math.max(0, Math.min(radius, width / 2, height / 2) - stroke / 2);
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
      <Defs>
        <SvgLinear id={id} gradientUnits="userSpaceOnUse" {...line}>
          {stopsOf(rim)}
        </SvgLinear>
      </Defs>
      <Rect
        x={stroke / 2}
        y={stroke / 2}
        width={Math.max(0, width - stroke)}
        height={Math.max(0, height - stroke)}
        rx={corner}
        ry={corner}
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth={stroke}
      />
    </Svg>
  );
}

/** An elliptical radial highlight (the lens) drawn in the top `box` points of the shape. */
function Lens({
  id,
  glow,
  width,
  height,
  box,
}: {
  id: string;
  glow: Glow;
  width: number;
  height: number;
  /** The height of the lens's box: the ellipse is sized against it, as the web's `bg-size` does. */
  box: number;
}) {
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
      <Defs>
        <RadialGradient
          id={id}
          gradientUnits="userSpaceOnUse"
          cx={glow.cx * width}
          cy={glow.cy * box}
          fx={glow.cx * width}
          fy={glow.cy * box}
          rx={glow.rx * width}
          ry={glow.ry * box}
        >
          {stopsOf(glow)}
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width={width} height={box} fill={`url(#${id})`} />
    </Svg>
  );
}

/**
 * The liquid-glass stack under a glass surface's content (TASK-117u3), bottom up:
 *
 * 1. the native blur (where `useGlassLayers` draws one) and the tint;
 * 2. the **inner light** — the tone's `inset-shadow-glass*`: a highlight just
 *    under the top edge, a soft shade along the bottom and a faint tinted glow
 *    from the sides, evaluated per axis (`innerLight`);
 * 3. the **lens** — the curved `glass-lens` highlight across the top, in the
 *    control's top half or a panel's top `lensPanelBox` points, so it is gone
 *    before a label's first glyph;
 * 4. the base 1pt `glass-border` outline and, over it, the **specular rim** —
 *    the tone's `glass-rim*` gradient stroked around the shape: warm light at
 *    the top-left fading along the sides to a glint of the tone below.
 *
 * Nothing refracts or warps: every layer is a flat paint over the blur, and the
 * content above it — the text — is drawn untouched. Pressed, a second rim fades
 * in (the rim brightens) and the lens crossfades to `glass-lens-press`, on the
 * native driver, or jumps there under reduced motion. Reduced transparency
 * draws the solid fallback's outline and none of the light.
 *
 * Hidden from assistive technology and from touches; the content above it is
 * what a screen reader reaches.
 */
export function GlassMaterial({
  layers,
  radius,
  fill,
  border,
  tone = 'neutral',
  intensity,
  pressed = false,
  compact = false,
  ownsFill = false,
  testID,
}: GlassMaterialProps) {
  const theme = useTheme();
  const still = useReducedMotion();
  const lit = !layers.reduced;
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  // A lazy `useState` initializer, as `ProductCard` does: a ref read in render is a lint error.
  const [press] = useState(() => new Animated.Value(pressed ? 1 : 0));
  const id = useId();

  useEffect(() => {
    const to = pressed ? 1 : 0;
    if (still) {
      press.setValue(to);
      return undefined;
    }
    const animation = Animated.timing(press, {
      toValue: to,
      duration: theme.motion.fast,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [pressed, still, press, theme.motion.fast]);

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((previous) =>
      previous?.width === width && previous.height === height ? previous : { width, height },
    );
  };

  const g = theme.glass;
  const rim = g.rims[tone];
  const stroke = g.rimWidth;
  const resting = press.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const sub = (suffix: string) => (testID === undefined ? undefined : `${testID}-${suffix}`);
  const lensBox = size ? (compact ? size.height / 2 : Math.min(size.height, g.lensPanelBox)) : 0;

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={sub('material')}
      onLayout={onLayout}
      style={[
        StyleSheet.absoluteFill,
        { borderRadius: radius, overflow: 'hidden', borderWidth: 1, borderColor: border },
      ]}
    >
      {layers.blurred ? (
        <BlurView
          testID={sub('blur')}
          tint={g.tint}
          intensity={intensity}
          {...(Platform.OS === 'android' && layers.target !== null
            ? { blurTarget: layers.target, blurMethod: 'dimezisBlurViewSdk31Plus' as const }
            : {})}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {layers.blurred || ownsFill ? (
        <View testID={sub('fill')} style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} />
      ) : null}
      {lit && size ? (
        <>
          <LinearGradient
            testID={sub('inner')}
            {...innerLight(g.inner[tone], size.height, 'vertical')}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={absoluteOutside(1)}
          />
          <LinearGradient
            {...innerLight(g.inner[tone], size.width, 'horizontal')}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={absoluteOutside(1)}
          />
          <Animated.View testID={sub('lens')} style={[absoluteOutside(1), { opacity: resting }]}>
            <Lens id={svgId(id, 'l')} glow={g.lens} box={lensBox} {...size} />
          </Animated.View>
          <Animated.View style={[absoluteOutside(1), { opacity: press }]}>
            <Lens id={svgId(id, 'q')} glow={g.lensPress} box={lensBox} {...size} />
          </Animated.View>
          <View testID={sub('rim')} style={absoluteOutside(1)}>
            <Rim id={svgId(id, 'r')} rim={rim} radius={radius} stroke={stroke} {...size} />
          </View>
          <Animated.View
            testID={sub('rim-pressed')}
            style={[absoluteOutside(1), { opacity: press }]}
          >
            <Rim id={svgId(id, 'p')} rim={rim} radius={radius} stroke={stroke} {...size} />
          </Animated.View>
        </>
      ) : null}
    </View>
  );
}

/**
 * The full outer box from inside a frame with a `border` points wide border:
 * the measured size is the border box, so the light layers step back over the
 * border to land on the shape's own edge.
 */
function absoluteOutside(border: number): ViewStyle {
  return { position: 'absolute', top: -border, left: -border, right: -border, bottom: -border };
}
