import type { RpsHandKind } from '@jeiger/contracts';
import { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Polygon, Rect } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';
import { useReducedMotion } from '../lib/useReducedMotion';

/**
 * Rock, paper and scissors as cartoon characters — the phone's half of
 * `packages/ui/src/game/rps-character.tsx` (TASK-155, PRD §12 q1251): the same
 * drawing on the same 200 × 200 box, the same moods, the same palette steps.
 *
 * The web moves its parts with CSS keyed to ancestor state; here the caller
 * passes the `act` and this component runs it with `Animated` on the native
 * driver: the body breathes at rest, hops when pressed, pops when chosen,
 * dozes when another was, pumps on "rock, paper, scissors", goes dizzy when it
 * loses. It does not blink: the game layer starts no timers (`rps-purity`), so
 * nothing ticks in a backgrounded app. Under reduced motion nothing moves; the
 * moods still read, because they only swap eyes and mouths.
 *
 * Decoration: hidden from accessibility, like `MechGlyph`. The signal and the
 * outcome are always in words beside it.
 */

export type RpsCharacterMood = 'idle' | 'happy' | 'asleep' | 'dizzy';
export type RpsCharacterAct = 'rest' | 'hop' | 'pop' | 'doze' | 'pump' | 'dizzy';

export interface RpsCharacterProps {
  kind: RpsHandKind;
  mood?: RpsCharacterMood;
  act?: RpsCharacterAct;
  size?: number;
  /** No breathing: a row of small chips. */
  still?: boolean;
  /** Mirror it, to face the other seat. */
  mirrored?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

interface Colours {
  readonly ink: string;
  readonly white: string;
  readonly blush: string;
  readonly body: string;
  readonly lite: string;
  readonly deep: string;
}

function Face({
  c,
  x,
  y,
  gap = 32,
  brow = false,
  cheeks = true,
  mood,
}: {
  c: Colours;
  x: number;
  y: number;
  gap?: number;
  brow?: boolean;
  cheeks?: boolean;
  mood: RpsCharacterMood;
}) {
  const left = x - gap / 2;
  const right = x + gap / 2;
  const line = { stroke: c.ink, strokeWidth: 4.5, strokeLinecap: 'round' as const, fill: 'none' };
  const eyes = mood === 'dizzy' ? 'x' : mood === 'asleep' ? 'shut' : ('open' as const);
  const mouth = mood === 'dizzy' ? 'sad' : mood === 'happy' ? 'open' : ('smile' as const);
  return (
    <G>
      {brow ? (
        <>
          <Path d={`M${left - 9} ${y - 17} L${left + 7} ${y - 11}`} {...line} />
          <Path d={`M${right + 9} ${y - 17} L${right - 7} ${y - 11}`} {...line} />
        </>
      ) : null}
      {eyes === 'open' ? (
        <>
          <Ellipse cx={left} cy={y} rx={6} ry={8.5} fill={c.ink} />
          <Ellipse cx={right} cy={y} rx={6} ry={8.5} fill={c.ink} />
          <Circle cx={left + 2} cy={y - 3} r={2.2} fill={c.white} />
          <Circle cx={right + 2} cy={y - 3} r={2.2} fill={c.white} />
        </>
      ) : null}
      {eyes === 'shut' ? (
        <>
          <Path
            d={`M${left - 7} ${y + 1} Q${left} ${y + 6} ${left + 7} ${y + 1}`}
            {...line}
            strokeWidth={4}
          />
          <Path
            d={`M${right - 7} ${y + 1} Q${right} ${y + 6} ${right + 7} ${y + 1}`}
            {...line}
            strokeWidth={4}
          />
        </>
      ) : null}
      {eyes === 'x' ? (
        <>
          <Path
            d={`M${left - 6} ${y - 6} L${left + 6} ${y + 6} M${left + 6} ${y - 6} L${left - 6} ${y + 6}`}
            {...line}
            strokeWidth={4}
          />
          <Path
            d={`M${right - 6} ${y - 6} L${right + 6} ${y + 6} M${right + 6} ${y - 6} L${right - 6} ${y + 6}`}
            {...line}
            strokeWidth={4}
          />
        </>
      ) : null}
      {cheeks ? (
        <>
          <Ellipse cx={left - 10} cy={y + 13} rx={7} ry={4.5} fill={c.blush} opacity={0.6} />
          <Ellipse cx={right + 10} cy={y + 13} rx={7} ry={4.5} fill={c.blush} opacity={0.6} />
        </>
      ) : null}
      {mouth === 'smile' ? (
        <Path d={`M${x - 13} ${y + 15} Q${x} ${y + 27} ${x + 13} ${y + 15}`} {...line} />
      ) : null}
      {mouth === 'sad' ? (
        <Path
          d={`M${x - 12} ${y + 24} Q${x - 6} ${y + 17} ${x} ${y + 22} Q${x + 6} ${y + 27} ${x + 12} ${y + 20}`}
          {...line}
        />
      ) : null}
      {mouth === 'open' ? (
        <>
          <Path
            d={`M${x - 17} ${y + 13} Q${x} ${y + 15} ${x + 17} ${y + 13} Q${x + 15} ${y + 38} ${x} ${y + 38} Q${x - 15} ${y + 38} ${x - 17} ${y + 13} Z`}
            fill={c.ink}
          />
          <Ellipse cx={x} cy={y + 32} rx={9} ry={5.5} fill={c.blush} />
        </>
      ) : null}
    </G>
  );
}

function Shine({ c, x, y, rx, ry }: { c: Colours; x: number; y: number; rx: number; ry: number }) {
  return (
    <Ellipse
      cx={x}
      cy={y}
      rx={rx}
      ry={ry}
      fill={c.white}
      opacity={0.28}
      rotation={-25}
      origin={`${x}, ${y}`}
    />
  );
}

type FaceState = Omit<Parameters<typeof Face>[0], 'c' | 'x' | 'y'>;

function Rock({ c, face }: { c: Colours; face: FaceState }) {
  return (
    <G>
      <Rect x={76} y={168} width={48} height={22} rx={10} fill={c.deep} />
      <Rect x={38} y={66} width={124} height={112} rx={40} fill={c.body} />
      <Circle cx={60} cy={72} r={20} fill={c.body} />
      <Circle cx={88} cy={64} r={21} fill={c.body} />
      <Circle cx={117} cy={64} r={21} fill={c.body} />
      <Circle cx={143} cy={73} r={19} fill={c.body} />
      <Path
        d="M74 60 Q78 74 74 84 M103 56 Q107 70 103 82 M131 60 Q134 72 131 84"
        stroke={c.deep}
        strokeWidth={4}
        fill="none"
        strokeLinecap="round"
        opacity={0.55}
      />
      <Shine c={c} x={66} y={86} rx={14} ry={8} />
      <Rect x={46} y={140} width={88} height={34} rx={17} fill={c.lite} />
      <Face c={c} x={100} y={104} gap={36} brow cheeks={false} {...face} />
    </G>
  );
}

function Paper({ c, face }: { c: Colours; face: FaceState }) {
  return (
    <G>
      <Rect x={78} y={172} width={44} height={20} rx={10} fill={c.deep} />
      <Rect
        x={48}
        y={26}
        width={25}
        height={86}
        rx={12.5}
        fill={c.body}
        rotation={-10}
        origin="60, 110"
      />
      <Rect
        x={77}
        y={12}
        width={25}
        height={96}
        rx={12.5}
        fill={c.body}
        rotation={-3}
        origin="89, 108"
      />
      <Rect
        x={106}
        y={16}
        width={25}
        height={92}
        rx={12.5}
        fill={c.body}
        rotation={4}
        origin="118, 108"
      />
      <Rect
        x={133}
        y={36}
        width={23}
        height={76}
        rx={11.5}
        fill={c.body}
        rotation={12}
        origin="144, 112"
      />
      <Rect
        x={16}
        y={104}
        width={26}
        height={62}
        rx={13}
        fill={c.body}
        rotation={-42}
        origin="29, 135"
      />
      <Rect x={42} y={88} width={118} height={96} rx={42} fill={c.body} />
      <Path
        d="M64 100 L64 108 M92 94 L92 104 M120 96 L120 106 M144 104 L144 112"
        stroke={c.deep}
        strokeWidth={4}
        strokeLinecap="round"
      />
      <Shine c={c} x={70} y={118} rx={14} ry={8} />
      <Face c={c} x={101} y={134} gap={34} {...face} />
    </G>
  );
}

function Scissors({ c, face }: { c: Colours; face: FaceState }) {
  return (
    <G>
      <Rect x={78} y={170} width={44} height={22} rx={10} fill={c.deep} />
      <Rect
        x={64}
        y={12}
        width={27}
        height={104}
        rx={13.5}
        fill={c.body}
        rotation={-15}
        origin="78, 112"
      />
      <Rect
        x={104}
        y={10}
        width={27}
        height={106}
        rx={13.5}
        fill={c.body}
        rotation={15}
        origin="118, 112"
      />
      <Rect x={44} y={94} width={118} height={88} rx={38} fill={c.body} />
      <Circle cx={146} cy={104} r={17} fill={c.body} />
      <Circle cx={156} cy={128} r={15} fill={c.body} />
      <Rect
        x={30}
        y={122}
        width={44}
        height={26}
        rx={13}
        fill={c.lite}
        rotation={-12}
        origin="52, 135"
      />
      <Shine c={c} x={70} y={112} rx={13} ry={7} />
      <Face c={c} x={104} y={132} gap={34} {...face} />
    </G>
  );
}

const DRAW = { rock: Rock, paper: Paper, scissors: Scissors } as const;

/** One loop or one-shot per act, on the native driver. */
function useActMotion(act: RpsCharacterAct, enabled: boolean) {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    value.setValue(0);
    if (!enabled) return undefined;
    const ease = Easing.inOut(Easing.quad);
    let animation: Animated.CompositeAnimation;
    switch (act) {
      case 'rest':
        animation = Animated.loop(
          Animated.sequence([
            Animated.timing(value, {
              toValue: 1,
              duration: 1300,
              easing: ease,
              useNativeDriver: true,
            }),
            Animated.timing(value, {
              toValue: 0,
              duration: 1300,
              easing: ease,
              useNativeDriver: true,
            }),
          ]),
        );
        break;
      case 'pump':
        animation = Animated.loop(
          Animated.sequence([
            Animated.timing(value, {
              toValue: 1,
              duration: 180,
              easing: ease,
              useNativeDriver: true,
            }),
            Animated.timing(value, {
              toValue: 0,
              duration: 180,
              easing: ease,
              useNativeDriver: true,
            }),
          ]),
          { iterations: 4 },
        );
        break;
      default:
        animation = Animated.timing(value, {
          toValue: 1,
          duration: act === 'pop' ? 750 : act === 'hop' ? 700 : act === 'dizzy' ? 900 : 500,
          easing: Easing.out(Easing.back(1.4)),
          useNativeDriver: true,
        });
    }
    animation.start();
    return () => animation.stop();
  }, [act, enabled, value]);
  return value;
}

function transformFor(act: RpsCharacterAct, value: Animated.Value, size: number) {
  const unit = size / 100;
  switch (act) {
    case 'rest':
      return [
        { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, -2 * unit] }) },
        { scaleX: value.interpolate({ inputRange: [0, 1], outputRange: [1, 1.025] }) },
        { scaleY: value.interpolate({ inputRange: [0, 1], outputRange: [1, 0.975] }) },
      ];
    case 'hop':
      return [
        {
          translateY: value.interpolate({
            inputRange: [0, 0.28, 0.58, 0.8, 1],
            outputRange: [0, 2.5 * unit, -10 * unit, 0, 0],
          }),
        },
        {
          scaleX: value.interpolate({
            inputRange: [0, 0.28, 0.58, 0.8, 1],
            outputRange: [1, 1.12, 0.93, 1.05, 1],
          }),
        },
        {
          scaleY: value.interpolate({
            inputRange: [0, 0.28, 0.58, 0.8, 1],
            outputRange: [1, 0.86, 1.09, 0.95, 1],
          }),
        },
      ];
    case 'pop':
      return [
        {
          translateY: value.interpolate({
            inputRange: [0, 0.18, 0.44, 0.66, 1],
            outputRange: [0, 4 * unit, -17 * unit, 0, 0],
          }),
        },
        {
          scaleX: value.interpolate({
            inputRange: [0, 0.18, 0.44, 0.66, 1],
            outputRange: [1, 1.24, 0.86, 1.1, 1.08],
          }),
        },
        {
          scaleY: value.interpolate({
            inputRange: [0, 0.18, 0.44, 0.66, 1],
            outputRange: [1, 0.72, 1.24, 0.92, 1.08],
          }),
        },
      ];
    case 'doze':
      return [
        { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, 4 * unit] }) },
        { scale: value.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }) },
        { rotate: value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-3deg'] }) },
      ];
    case 'pump':
      return [
        { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, -13 * unit] }) },
        { rotate: value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-8deg'] }) },
      ];
    case 'dizzy':
      return [
        {
          rotate: value.interpolate({
            inputRange: [0, 0.3, 0.6, 1],
            outputRange: ['0deg', '-10deg', '8deg', '-4deg'],
          }),
        },
        { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [0, 6 * unit] }) },
        { scale: value.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }) },
      ];
  }
}

export function RpsCharacter({
  kind,
  mood = 'idle',
  act = 'rest',
  size = 120,
  still = false,
  mirrored = false,
  style,
  testID,
}: RpsCharacterProps) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const moving = !reduced && !(still && act === 'rest');
  const value = useActMotion(act, moving);

  const p = theme.palette;
  const colours = useMemo<Colours>(() => {
    const base = { ink: p.regolith0, white: p.bone, blush: p.ember300 };
    switch (kind) {
      case 'rock':
        return { ...base, body: p.ember500, lite: p.ember300, deep: p.ember700 };
      case 'paper':
        return { ...base, body: p.regolith800, lite: p.regolith900, deep: p.regolith600 };
      case 'scissors':
        return { ...base, body: p.uv500, lite: p.uv300, deep: p.uv700 };
    }
  }, [kind, p]);

  const Drawing = DRAW[kind];
  const dim = act === 'doze' || act === 'dizzy';

  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size }, style]}
    >
      <Animated.View
        // The state, for tests: `<testID>-<kind>-<mood>-<act>`.
        testID={testID === undefined ? undefined : `${testID}-${kind}-${mood}-${act}`}
        style={{
          width: size,
          height: size,
          opacity: dim ? 0.7 : 1,
          transform: [
            ...(mirrored ? [{ scaleX: -1 }] : []),
            ...(moving ? transformFor(act, value, size) : []),
          ],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 200 200">
          <Drawing c={colours} face={{ mood }} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const BITS = Array.from({ length: 14 }, (_, i) => {
  const angle = (i / 14) * Math.PI * 2 + (i % 2 ? 0.2 : -0.1);
  const distance = 0.75 + (i % 3) * 0.28;
  return {
    dx: Math.cos(angle) * distance,
    dy: Math.sin(angle) * distance - 0.15,
    size: [10, 14, 8][i % 3] ?? 10,
  };
});

const STAR = Array.from({ length: 24 }, (_, i) => {
  const angle = (i / 24) * Math.PI * 2;
  const radius = i % 2 ? 50 : 88;
  return `${(90 + Math.cos(angle) * radius).toFixed(1)},${(90 + Math.sin(angle) * radius).toFixed(1)}`;
}).join(' ');

/**
 * The burst out of a chosen or winning hand: a starburst and fourteen bits in
 * the arena's colours, played once on mount (remount it to play it again).
 * Nothing under reduced motion.
 */
export function RpsBurst({
  size = 120,
  color,
  testID,
}: {
  size?: number;
  color?: string;
  testID?: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return undefined;
    const animation = Animated.timing(value, {
      toValue: 1,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [reduced, value]);
  if (reduced) return null;

  const p = theme.palette;
  const colours = [p.ember500, p.ember300, p.uv500, p.uv300, p.regolith800];
  const reach = size * 0.9;
  return (
    <View
      testID={testID}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: size / 2, top: size * 0.45, width: 0, height: 0 }}
    >
      <Animated.View
        style={{
          position: 'absolute',
          left: -size * 0.75,
          top: -size * 0.75,
          width: size * 1.5,
          height: size * 1.5,
          opacity: value.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0.9, 0.3, 0] }),
          transform: [
            { scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1.35] }) },
          ],
        }}
      >
        <Svg width="100%" height="100%" viewBox="0 0 180 180">
          <Polygon points={STAR} fill={color ?? p.ember500} opacity={0.35} />
        </Svg>
      </Animated.View>
      {BITS.map((bit, i) => (
        <Animated.View
          key={`${bit.dx.toFixed(3)},${bit.dy.toFixed(3)}`}
          style={{
            position: 'absolute',
            left: -bit.size / 2,
            top: -bit.size / 2,
            width: bit.size,
            height: bit.size,
            borderRadius: i % 2 ? bit.size / 2 : 2,
            backgroundColor: colours[i % colours.length],
            opacity: value.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1, 0] }),
            transform: [
              {
                translateX: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, bit.dx * reach],
                }),
              },
              {
                translateY: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, bit.dy * reach],
                }),
              },
              { scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1] }) },
            ],
          }}
        />
      ))}
    </View>
  );
}
