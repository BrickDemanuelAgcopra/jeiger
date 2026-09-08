import { useState } from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, Line, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

export type ArenaTone = 'ember' | 'uv';

export interface ArenaFloorProps {
  /**
   * Which glow the arena is lit by. `ember` is the default Phobos skin; `uv`
   * is what the design switches to for the waiting room and the reveal.
   */
  tone?: ArenaTone;
  /** Fraction of the parent's height the floor occupies, measured up from the bottom. */
  heightFraction?: number;
  /** Cells across. The design's grid is a 48pt cell on a phone. */
  columns?: number;
  /** Depth rows. More rows read as a longer floor. */
  rows?: number;
  /** Draw the lit horizon line where the floor meets the sky. */
  horizon?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The arena floor — a receding grid under a lit horizon.
 *
 * This is the one piece of the RPS design that is pure atmosphere, and it is
 * shared: the 2D fallback draws it behind the hand tiles, and the 3D scene
 * (P63) draws the same grid in the GL context, so the two modes are recognisably
 * the same room.
 *
 * ## Why it is SVG rather than a transformed background
 *
 * The web kit builds this from two repeating linear gradients under
 * `transform: perspective(500px) rotateX(62deg)` and fades it out with a mask.
 * React Native has no background image, no repeating gradient and no mask
 * image — the closest equivalent would be an `expo-linear-gradient` stack under
 * a transformed `View`, which produces a *sheared* grid rather than a
 * perspective one because the lines stay parallel. So the recession is computed
 * here instead: depth lines converge on a vanishing point and the rungs bunch
 * toward it, which is what the transform was approximating in the first place.
 *
 * The fade is per-line opacity rather than a mask, for the same reason.
 *
 * Purely decorative, and hidden from the accessibility tree.
 */
export function ArenaFloor({
  tone = 'ember',
  heightFraction = 0.4,
  columns = 12,
  rows = 7,
  horizon = true,
  style,
  testID,
}: ArenaFloorProps) {
  const theme = useTheme();
  const [size, setSize] = useState({ width: 0, height: 0 });

  const color = tone === 'uv' ? theme.colors.uv : theme.colors.brand;

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) =>
      current.width === width && current.height === height ? current : { width, height },
    );
  };

  const floorHeight = size.height * heightFraction;
  const ready = size.width > 0 && floorHeight > 0;

  return (
    <View
      testID={testID}
      onLayout={onLayout}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, style]}
    >
      {ready ? (
        <Svg
          width={size.width}
          height={floorHeight}
          style={{ position: 'absolute', left: 0, bottom: 0 }}
        >
          {horizon ? (
            <Defs>
              {/* The horizon fades out at both ends rather than butting into
                  the frame, which is what makes it read as distance. */}
              <LinearGradient id="jg-arena-horizon" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor={color} stopOpacity={0} />
                <Stop offset="0.5" stopColor={color} stopOpacity={HORIZON_OPACITY} />
                <Stop offset="1" stopColor={color} stopOpacity={0} />
              </LinearGradient>
            </Defs>
          ) : null}

          {/* Depth lines, converging on the vanishing point. Drawn wider than
              the frame so the outermost pair still crosses the near edge. */}
          {range(columns + 1).map((index) => {
            const spread = (index / columns - 0.5) * size.width * DEPTH_SPREAD;
            return (
              <Line
                key={`depth-${index}`}
                x1={size.width / 2 + spread}
                y1={floorHeight}
                x2={size.width / 2}
                y2={0}
                stroke={color}
                strokeWidth={1}
                opacity={LINE_OPACITY}
              />
            );
          })}

          {/* Rungs. `depthAt` bunches them toward the horizon; the opacity
              falls with them, which is the mask the web version applies. */}
          {range(rows).map((index) => {
            const depth = depthAt(index, rows);
            const y = floorHeight * (1 - depth);
            return (
              <Line
                key={`rung-${index}`}
                x1={0}
                y1={y}
                x2={size.width}
                y2={y}
                stroke={color}
                strokeWidth={1}
                opacity={LINE_OPACITY * depth}
              />
            );
          })}

          {horizon ? (
            <Rect x={0} y={0} width={size.width} height={1} fill="url(#jg-arena-horizon)" />
          ) : null}
        </Svg>
      ) : null}
    </View>
  );
}

/** The web token's grid alpha (`oklch(… / 0.2)`), matched. */
const LINE_OPACITY = 0.2;
/** The lit horizon is brighter than the grid it terminates. */
const HORIZON_OPACITY = 0.7;
/** How far past the frame the near edge of the floor spreads. */
const DEPTH_SPREAD = 2.6;

/**
 * Where the `index`-th rung sits, as a fraction of the floor depth.
 *
 * `1` is the near edge and `0` the horizon. Squaring is what puts the rungs
 * closer together as they recede — evenly spaced rungs read as a flat ladder,
 * not a floor.
 */
function depthAt(index: number, rows: number): number {
  const t = (index + 1) / (rows + 1);
  return t * t;
}

function range(count: number): number[] {
  return [...Array.from({ length: count }).keys()];
}
