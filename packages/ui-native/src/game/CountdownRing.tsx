import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

export interface CountdownRingProps {
  /** Cycle length in seconds — `rps.cycle_minutes × 60` (PDD §21), never assumed here. */
  total: number;
  /** Seconds left. Clamped, so a late tick cannot draw a negative arc. */
  remaining: number;
  size?: number;
  stroke?: number;
  tone?: 'ember' | 'uv';
  /** Caption under the clock. `null` hides it. */
  label?: string | null;
  /**
   * What the timer announces, if the caption does not compose into a sentence.
   *
   * The default is "{clock} remaining in the {label}", which reads correctly for
   * a noun phrase ("the pick window", "the grace period") and badly for the
   * design's own verb-phrase captions ("in the to commit"). The clock is
   * prepended either way, so a caller supplies only the tail.
   */
  announce?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Below this fraction the ring turns danger — the last tenth of the window. */
const URGENT_FRACTION = 0.1;

/**
 * The pick-window ring for a Rock-Paper-Scissors cycle (PDD §9).
 *
 * **This is display only.** The deadline lives in Postgres `rps_cycles` with a
 * Redis TTL, and a BullMQ job resolves a forfeit whether or not any client is
 * connected — the room is a view, not the truth (CLAUDE.md, Real-time). A ring
 * that has run out means nothing until the server says so.
 *
 * The remaining time is announced as text as well as drawn, because an arc
 * conveys nothing to a screen reader, and it is a polite live region so the
 * countdown does not interrupt every second.
 */
export function CountdownRing({
  total,
  remaining,
  size = 160,
  stroke = 8,
  tone = 'ember',
  label = 'pick window',
  announce,
  style,
  testID,
}: CountdownRingProps) {
  const theme = useTheme();

  const seconds = Math.max(0, Math.min(remaining, total));
  const fraction = total > 0 ? seconds / total : 0;
  const urgent = fraction < URGENT_FRACTION;

  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const color = urgent ? theme.colors.danger : tone === 'uv' ? theme.colors.uv : theme.colors.brand;

  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(Math.floor(seconds % 60)).padStart(2, '0');
  // One text node, not three: `{minutes}:{secs}` renders as separate children,
  // which breaks text selection and makes a screen reader read the colon.
  const clock = `${minutes}:${secs}`;

  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="timer"
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${clock} ${announce ?? (label ? `remaining in the ${label}` : 'remaining')}`}
      style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Svg
        width={size}
        height={size}
        style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}
      >
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={theme.colors.surfaceSunken}
          strokeWidth={stroke}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${circumference}`}
          strokeDashoffset={circumference * (1 - fraction)}
        />
      </Svg>

      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          fontFamily: theme.fonts.mono.semibold,
          fontSize: Math.round(size * 0.24),
          lineHeight: Math.round(size * 0.28),
          letterSpacing: -0.5,
          color: theme.colors.foreground,
        }}
      >
        {clock}
      </Text>

      {label ? (
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            ...theme.type.label,
            color: theme.colors.foregroundSubtle,
            marginTop: theme.space[1],
          }}
        >
          {label}
        </Text>
      ) : null}
    </View>
  );
}
