import {
  fingerShape,
  palmPath,
  RPS_FINGER_ORDER,
  RPS_GLOVE,
  RPS_HAND_POSE,
  RPS_SKIN_STEPS,
  thumbTransform,
  type RpsHandKind,
} from '@jeiger/contracts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { useTheme } from '../ThemeProvider';
import { useReducedMotion } from '../lib/useReducedMotion';
import type { Theme } from '../theme';

/**
 * Rock, paper and scissors as cartoon gloves with a face, legs and trainers —
 * the phone's half of `packages/ui/src/game/rps-character.tsx` (TASK-297, PRD
 * §12 q1502): the same glove, posed by the same table and drawn from the same
 * outlines and palette steps in `@jeiger/contracts`, so a pick tile and the
 * fighter it becomes are one character.
 *
 * ## How it moves
 *
 * The caller passes the `act`; every part runs on the native driver. The
 * trainers stay planted while the glove breathes and sways over them, on
 * periods that do not line up, and blinks at uneven gaps. An act moves springs
 * from wherever they are, so none starts with a snap: pressed it crouches,
 * chosen it leaps and settles a little bigger, passed over it slumps. Faces
 * cross-fade. There are no timers (`rps-purity`). Under reduced motion only the
 * faces change.
 *
 * Decoration: hidden from accessibility, like `MechGlyph`. The signal and the
 * outcome are always in words beside it.
 */

/** `asleep` is a pick that was not chosen; `happy`, one that was, or won. */
export type RpsCharacterMood = 'idle' | 'happy' | 'asleep';
export type RpsCharacterAct = 'rest' | 'hop' | 'pop' | 'doze';

export interface RpsCharacterProps {
  kind: RpsHandKind;
  mood?: RpsCharacterMood;
  act?: RpsCharacterAct;
  size?: number;
  /** A small chip that never moves: the glove alone, without its legs. */
  still?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

type Skin = Readonly<Record<keyof (typeof RPS_SKIN_STEPS)['rock'], string>>;
interface Paint extends Skin {
  readonly ink: string;
  readonly bone: string;
  readonly tongue: string;
}

/** `'ember-500'` as the theme's palette spells it. */
function step(palette: Theme['palette'], name: string): string {
  return palette[name.replace('-', '') as keyof Theme['palette']];
}

function paintFor(kind: RpsHandKind, palette: Theme['palette']): Paint {
  const skin = RPS_SKIN_STEPS[kind];
  return {
    hi: step(palette, skin.hi),
    mid: step(palette, skin.mid),
    lo: step(palette, skin.lo),
    deep: step(palette, skin.deep),
    shoe: step(palette, skin.shoe),
    blush: step(palette, skin.blush),
    ink: palette.regolith0,
    bone: palette.bone,
    tongue: palette.ember500,
  };
}

/* ------------------------------------------------------------- the drawing */

/**
 * The box a standing glove is drawn in, and the crop a chip shows of it: wide
 * enough for paper's thumb, because a native `Svg` clips where the web's spills.
 */
const BOX = { width: 240, height: 290 } as const;
const STANDING = `0 0 ${BOX.width} ${BOX.height}`;
const CHIP = '-1 2 242 236';

/** Gradient ids are each `Svg`'s own, so every layer defines the two it may use. */
function Shades({ c }: { c: Paint }) {
  return (
    <Defs>
      <RadialGradient id="palm" cx="34%" cy="24%" fx="34%" fy="24%" r="90%">
        <Stop offset="0" stopColor={c.hi} />
        <Stop offset="0.42" stopColor={c.mid} />
        <Stop offset="1" stopColor={c.lo} />
      </RadialGradient>
      <LinearGradient id="finger" x1="0%" y1="0%" x2="100%" y2="0%">
        <Stop offset="0" stopColor={c.hi} />
        <Stop offset="0.5" stopColor={c.mid} />
        <Stop offset="1" stopColor={c.lo} />
      </LinearGradient>
    </Defs>
  );
}

/** The skinny legs and trainers, planted under the glove, toes to the player. */
function Legs({ c }: { c: Paint }) {
  const line = { fill: 'none', strokeLinecap: 'round' as const };
  return (
    <G>
      <Path d="M96 214 V252 M144 214 V252" stroke={c.lo} strokeWidth={15} {...line} />
      {[94, 146].map((x) => (
        <G key={x} transform={`translate(${String(x)} 270) scale(${x < 120 ? '-1' : '1'} 1)`}>
          <Rect x={-10} y={-33} width={19} height={14} rx={4.5} fill={c.bone} />
          <Path d={RPS_GLOVE.shoe} fill={c.shoe} />
          <Path d={RPS_GLOVE.shoeShade} fill={c.ink} opacity={0.2} />
          <Path d={RPS_GLOVE.tongue} fill={c.ink} opacity={0.24} />
          <Path d={RPS_GLOVE.laces} stroke={c.bone} strokeWidth={3} {...line} />
          <Path d={RPS_GLOVE.toeCap} fill={c.bone} />
          <Path
            d={RPS_GLOVE.toeShine}
            stroke={c.shoe}
            strokeWidth={2}
            strokeOpacity={0.35}
            {...line}
          />
          <Rect x={-21} y={-2} width={45} height={10} rx={5} fill={c.bone} />
          <Path d={RPS_GLOVE.sole} stroke={c.shoe} strokeWidth={2} strokeOpacity={0.75} {...line} />
        </G>
      ))}
    </G>
  );
}

/** Everything of the glove behind its face. */
function Glove({ kind, c }: { kind: RpsHandKind; c: Paint }) {
  return (
    <G>
      {RPS_FINGER_ORDER.map((i) => {
        const [extension, angle] = RPS_HAND_POSE[kind].fingers[i] ?? [0, 0];
        const shape = fingerShape(i, extension, angle);
        return (
          <G key={i} transform={shape.transform}>
            <Rect
              x={-16.5}
              y={shape.y}
              width={33}
              height={shape.height}
              rx={16.5}
              fill="url(#finger)"
            />
            <Rect
              x={-9}
              y={shape.shineY}
              width={6.5}
              height={shape.shineHeight}
              rx={3.2}
              fill={c.bone}
              opacity={0.5}
            />
          </G>
        );
      })}
      <Path d={palmPath(0)} fill="url(#palm)" />
      <Path
        d={RPS_GLOVE.rim}
        fill="none"
        stroke={c.hi}
        strokeWidth={5}
        strokeLinecap="round"
        strokeOpacity={0.5}
      />
      <Path
        d={RPS_GLOVE.creases}
        fill="none"
        stroke={c.deep}
        strokeWidth={4.5}
        strokeLinecap="round"
        strokeOpacity={kind === 'rock' ? 0.55 : 0.22}
      />
      <Ellipse
        cx={74}
        cy={121}
        rx={13}
        ry={6.5}
        transform="rotate(-34 74 121)"
        fill={c.bone}
        opacity={0.62}
      />
      <Ellipse cx={76} cy={166} rx={11} ry={7} fill={c.blush} opacity={0.5} />
      <Ellipse cx={164} cy={166} rx={11} ry={7} fill={c.blush} opacity={0.5} />
    </G>
  );
}

/** The thumb crosses in front of the face's chin, so it is drawn after it. */
function Thumb({ kind, c }: { kind: RpsHandKind; c: Paint }) {
  return (
    <G transform={thumbTransform(RPS_HAND_POSE[kind].thumb)}>
      <Rect x={-14} y={-67} width={34} height={84} rx={17} fill={c.deep} opacity={0.45} />
      <Rect x={-17} y={-70} width={34} height={84} rx={17} fill="url(#finger)" />
      <Rect x={-9} y={-61} width={6.5} height={22} rx={3.2} fill={c.bone} opacity={0.5} />
    </G>
  );
}

type FacePart = 'eyes-open' | 'eyes-happy' | 'eyes-shut' | 'mouth-smile' | 'mouth-open';

const FACE: Readonly<Record<RpsCharacterMood, readonly FacePart[]>> = {
  idle: ['eyes-open', 'mouth-smile'],
  happy: ['eyes-happy', 'mouth-open'],
  asleep: ['eyes-shut', 'mouth-smile'],
};
const FACE_PARTS: readonly FacePart[] = [
  'eyes-open',
  'eyes-happy',
  'eyes-shut',
  'mouth-smile',
  'mouth-open',
];

function FaceArt({ part, c }: { part: FacePart; c: Paint }) {
  const line = { fill: 'none', stroke: c.ink, strokeLinecap: 'round' as const };
  const art = () => {
    switch (part) {
      case 'eyes-open':
        return [99, 141].map((x) => (
          <G key={x} transform={`translate(${String(x)} 148)`}>
            <Ellipse rx={19} ry={22} fill={c.bone} />
            <Ellipse rx={12.5} ry={15} fill={c.ink} />
            <Circle cx={4.5} cy={-6} r={5} fill={c.bone} />
            <Circle cx={-4} cy={6} r={2.4} fill={c.bone} />
          </G>
        ));
      case 'eyes-happy':
        return <Path d={RPS_GLOVE.eyesHappy} strokeWidth={8} {...line} />;
      case 'eyes-shut':
        return <Path d={RPS_GLOVE.eyesShut} strokeWidth={7} {...line} />;
      case 'mouth-smile':
        return <Path d={RPS_GLOVE.mouthSmile} strokeWidth={7} {...line} />;
      case 'mouth-open':
        return (
          <>
            <Path d={RPS_GLOVE.mouthOpen} fill={c.ink} />
            <Path d={RPS_GLOVE.tongueOut} fill={c.tongue} />
            <Path d={RPS_GLOVE.teeth} fill={c.bone} />
          </>
        );
    }
  };
  return <G transform="translate(0 -10)">{art()}</G>;
}

/* -------------------------------------------------------------- the motion */

const FILL = StyleSheet.absoluteFill;
const at = (y: number): `${number}%` => `${(y / BOX.height) * 100}%`;
/** What each part turns and scales about: the soles, the glove's foot, the eyes. */
const SOLES = ['50%', at(278), 0];
const WRIST = ['50%', at(226), 0];
const EYES = ['50%', at(138), 0];

/** Where each act takes the springs; `lift` is in hundredths of the size. */
const ACT = {
  rest: { grow: 1, squash: 1, lean: 0, lift: 0 },
  hop: { grow: 1, squash: 0.86, lean: 0, lift: 0 },
  pop: { grow: 1.1, squash: 1, lean: 0, lift: 0 },
  doze: { grow: 0.95, squash: 0.93, lean: -6, lift: 0 },
} as const satisfies Readonly<Record<RpsCharacterAct, Readonly<Record<string, number>>>>;

/** Gaps between blinks, in ms: uneven, so it never reads as a clock. */
const BLINKS = [2600, 4100, 1700, 5200, 260, 3300] as const;

const wave = (value: Animated.Value, half: number) =>
  Animated.loop(
    Animated.sequence(
      [1, 0].map((toValue) =>
        Animated.timing(value, {
          toValue,
          duration: half,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ),
    ),
  );

function useGloveMotion(act: RpsCharacterAct, moving: boolean) {
  const [v] = useState(() => ({
    breath: new Animated.Value(0),
    sway: new Animated.Value(0.5),
    lids: new Animated.Value(1),
    grow: new Animated.Value(1),
    squash: new Animated.Value(1),
    lean: new Animated.Value(0),
    lift: new Animated.Value(0),
  }));

  useEffect(() => {
    if (!moving) return undefined;
    const lid = (toValue: number, duration: number) =>
      Animated.timing(v.lids, { toValue, duration, useNativeDriver: true });
    const life = Animated.parallel([
      wave(v.breath, 1430),
      wave(v.sway, 2170),
      Animated.loop(
        Animated.sequence(
          BLINKS.flatMap((gap) => [Animated.delay(gap), lid(0.08, 70), lid(1, 110)]),
        ),
      ),
    ]);
    life.start();
    return () => life.stop();
  }, [moving, v]);

  useEffect(() => {
    if (!moving) return undefined;
    const to = ACT[act];
    // Each spring starts from where the last act left it.
    const spring = (value: Animated.Value, toValue: number, stiffness = 190, damping = 11) =>
      Animated.spring(value, { toValue, stiffness, damping, mass: 1, useNativeDriver: true });
    const quick = (value: Animated.Value, toValue: number, duration: number) =>
      Animated.timing(value, {
        toValue,
        duration,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      });
    const settle = [spring(v.lean, to.lean, 120, 10)];
    const motion =
      act === 'pop'
        ? // Up off the crouch, over its size, and back down onto its feet.
          Animated.parallel([
            ...settle,
            Animated.sequence([quick(v.lift, -9, 170), spring(v.lift, 0, 260, 13)]),
            Animated.sequence([quick(v.grow, 1.2, 190), spring(v.grow, to.grow)]),
            Animated.sequence([quick(v.squash, 1.14, 150), spring(v.squash, to.squash, 240, 9)]),
          ])
        : Animated.parallel([
            ...settle,
            spring(v.lift, to.lift),
            spring(v.grow, to.grow),
            spring(v.squash, to.squash, act === 'hop' ? 420 : 190),
          ]);
    motion.start();
    return () => motion.stop();
  }, [act, moving, v]);
  return v;
}

/** One part of the face, fading in and out with the mood. */
function FaceLayer({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [opacity] = useState(() => new Animated.Value(shown ? 1 : 0));
  useEffect(() => {
    const fade = Animated.timing(opacity, {
      toValue: shown ? 1 : 0,
      duration: 130,
      useNativeDriver: true,
    });
    fade.start();
    return () => fade.stop();
  }, [opacity, shown]);
  return <Animated.View style={[FILL, { opacity }]}>{children}</Animated.View>;
}

export function RpsCharacter({
  kind,
  mood = 'idle',
  act = 'rest',
  size = 120,
  still = false,
  style,
  testID,
}: RpsCharacterProps) {
  const { palette } = useTheme();
  const c = useMemo(() => paintFor(kind, palette), [kind, palette]);
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size }, style]}
    >
      <View
        // The state, for tests: `<testID>-<kind>-<mood>-<act>`.
        testID={testID === undefined ? undefined : `${testID}-${kind}-${mood}-${act}`}
        style={[FILL, { opacity: act === 'doze' ? 0.7 : 1 }]}
      >
        {still ? (
          <Svg width={size} height={size} viewBox={CHIP}>
            <Shades c={c} />
            <Glove kind={kind} c={c} />
            {FACE[mood].map((part) => (
              <FaceArt key={part} part={part} c={c} />
            ))}
            <Thumb kind={kind} c={c} />
          </Svg>
        ) : (
          <Standing kind={kind} mood={mood} act={act} size={size} c={c} />
        )}
      </View>
    </View>
  );
}

/** A 0…1 value as a scale or an angle. */
const between = (value: Animated.Value, outputRange: number[] | string[]) =>
  value.interpolate({ inputRange: [0, 1], outputRange });
/** Degrees, as a rotation. */
const turn = (value: Animated.Value) =>
  value.interpolate({ inputRange: [-90, 90], outputRange: ['-90deg', '90deg'] });

/** The whole figure, in layers so that each part can move on the native driver. */
function Standing({
  kind,
  mood,
  act,
  size,
  c,
}: {
  kind: RpsHandKind;
  mood: RpsCharacterMood;
  act: RpsCharacterAct;
  size: number;
  c: Paint;
}) {
  const moving = !useReducedMotion();
  const v = useGloveMotion(act, moving);
  const layer = { width: size, height: size, viewBox: STANDING };

  return (
    <>
      <Svg {...layer} style={FILL}>
        <Ellipse cx={120} cy={278} rx={62} ry={9} fill={c.ink} opacity={0.38} />
      </Svg>
      <Animated.View
        style={[
          FILL,
          { transformOrigin: SOLES },
          moving
            ? {
                transform: [
                  { translateY: Animated.multiply(v.lift, size / 100) },
                  { scale: v.grow },
                ],
              }
            : null,
        ]}
      >
        <Svg {...layer} style={FILL}>
          <Legs c={c} />
        </Svg>
        <Animated.View
          style={[
            FILL,
            { transformOrigin: WRIST },
            moving
              ? {
                  transform: [
                    { rotate: turn(v.lean) },
                    { rotate: between(v.sway, ['-1.6deg', '1.6deg']) },
                    { scaleY: v.squash },
                    // What a squash takes from the height it gives to the width.
                    {
                      scaleX: v.squash.interpolate({
                        inputRange: [0.7, 1, 1.3],
                        outputRange: [1.24, 1, 0.8],
                      }),
                    },
                    { scaleY: between(v.breath, [1, 0.972]) },
                    { scaleX: between(v.breath, [1, 1.02]) },
                  ],
                }
              : null,
          ]}
        >
          <Svg {...layer} style={FILL}>
            <Shades c={c} />
            <Glove kind={kind} c={c} />
          </Svg>
          {FACE_PARTS.map((part) => (
            <FaceLayer key={part} shown={FACE[mood].includes(part)}>
              <Animated.View
                style={[
                  FILL,
                  { transformOrigin: EYES },
                  moving && part === 'eyes-open' ? { transform: [{ scaleY: v.lids }] } : null,
                ]}
              >
                <Svg {...layer}>
                  <FaceArt part={part} c={c} />
                </Svg>
              </Animated.View>
            </FaceLayer>
          ))}
          <Svg {...layer} style={FILL}>
            <Shades c={c} />
            <Thumb kind={kind} c={c} />
          </Svg>
        </Animated.View>
      </Animated.View>
    </>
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
