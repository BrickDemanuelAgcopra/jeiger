import type { RpsHandKind } from '@jeiger/contracts';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

export interface MechGlyphProps {
  kind: RpsHandKind;
  size?: number;
  /**
   * Joints lit in the hand's colour.
   *
   * Used to mark the *winning* hand in a result — and the caller decides which
   * that is by reading `lastCycleResult.outcome`, never by comparing the two
   * picks. See `RpsResultSheet`.
   */
  lit?: boolean;
  testID?: string;
}

/**
 * The flat mech-hand signal — rock, paper, scissors as machined plate.
 *
 * A port of `react-native/game/MechGlyph.tsx` from the Claude Design project
 * (`ui_kits/rps-mobile`). Where `RpsHand` is an interactive *tile* the player
 * presses, this is the glyph itself: it appears in the result clash, in the
 * "how it works" list, in a history row's per-cycle chips and orbiting the
 * waiting-room avatar. None of those is pressable, so this is not a control and
 * carries no accessible role.
 *
 * **Decoration, and marked as such.** Every place it appears, the outcome is
 * also stated in words — "Scissors cut paper", "round to Ravi" — because a lit
 * joint is not a message (WCAG 1.4.1). The glyph is hidden from the
 * accessibility tree so a reader announces the sentence once, not twice.
 *
 * ## The three shell colours
 *
 * The imported file hard-coded `#F4F1EC`, `#8B857F` and `#B9B2AA`. They are
 * theme-independent by design — the shell is lit by the arena, not by the
 * surface behind it — but a literal hex in a component is exactly what
 * `scripts/check-tokens.mjs` exists to stop, so they are named from the
 * regolith ramp instead: the plate is `regolith-900`, the seams `regolith-500`
 * and the plate edge `regolith-700`.
 */
export function MechGlyph({ kind, size = 96, lit = true, testID }: MechGlyphProps) {
  const theme = useTheme();

  const joint = theme.colors[HAND_COLOR[kind]];
  const plate = theme.palette.regolith900;
  const seam = theme.palette.regolith500;
  const edge = theme.palette.regolith700;

  const frame = {
    width: size,
    height: size,
    viewBox: '0 0 100 100',
    testID,
    // Decorative: the outcome is always stated in words beside it.
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  } as const;

  if (kind === 'rock') {
    return (
      <Svg {...frame}>
        <Plate plate={plate} edge={edge} d="M30 92 L30 60 L38 52 L66 52 L74 60 L74 92 Z" />
        <Path d="M30 60 L74 60" stroke={seam} strokeWidth={1.5} />
        {KNUCKLES.rock.map(([x, y]) => (
          <Plate
            plate={plate}
            edge={edge}
            key={`${x}-${y}`}
            d={`M${x - 6} ${y + 8} L${x - 6} ${y - 8} L${x - 2} ${y - 14} L${x + 4} ${y - 14} L${x + 6} ${y - 8} L${x + 6} ${y + 8} Z`}
          />
        ))}
        <Plate plate={plate} edge={edge} d="M20 62 L28 56 L34 66 L34 84 L24 84 Z" />
        {JOINTS.rock.map(([x, y]) => (
          <Rivet key={`${x}-${y}`} x={x} y={y} color={joint} lit={lit} />
        ))}
        <Path d="M36 72 L68 72" stroke={joint} strokeWidth={1.6} />
      </Svg>
    );
  }

  if (kind === 'paper') {
    return (
      <Svg {...frame}>
        <Plate plate={plate} edge={edge} d="M32 94 L32 60 L38 52 L66 52 L72 60 L72 94 Z" />
        {FINGERS.paper.map(([x, y, h]) => (
          <Plate
            plate={plate}
            edge={edge}
            key={`${x}-${y}`}
            d={`M${x - 4} ${y} L${x - 4} ${y - h} L${x - 2} ${y - h - 4} L${x + 3} ${y - h - 4} L${x + 5} ${y - h} L${x + 5} ${y} Z`}
          />
        ))}
        <Plate plate={plate} edge={edge} d="M22 74 L30 58 L38 62 L34 80 L26 82 Z" />
        {JOINTS.paper.map(([x, y]) => (
          <Rivet key={`${x}-${y}`} x={x} y={y} r={2.2} color={joint} lit={lit} />
        ))}
        <Path d="M40 70 Q52 66 64 70" stroke={joint} strokeWidth={1.6} fill="none" />
      </Svg>
    );
  }

  return (
    <Svg {...frame}>
      <Plate plate={plate} edge={edge} d="M34 94 L34 62 L40 54 L64 54 L70 62 L70 94 Z" />
      <Plate plate={plate} edge={edge} d="M44 58 L22 22 L24 14 L32 12 L38 18 L54 56 Z" />
      <Plate plate={plate} edge={edge} d="M56 58 L72 18 L78 12 L86 14 L88 22 L66 58 Z" />
      <Plate plate={plate} edge={edge} d="M56 60 L56 44 L62 40 L68 44 L68 60 Z" />
      <Plate plate={plate} edge={edge} d="M46 62 L40 48 L46 42 L52 48 L52 62 Z" />
      <Plate plate={plate} edge={edge} d="M26 76 L32 60 L40 64 L36 82 L28 84 Z" />
      {JOINTS.scissors.map(([x, y]) => (
        <Rivet key={`${x}-${y}`} x={x} y={y} r={2.2} color={joint} lit={lit} />
      ))}
      <Path d="M28 20 L48 56 M82 20 L62 56" stroke={joint} strokeWidth={1.6} />
    </Svg>
  );
}

/**
 * One shell plate. Hoisted out of `MechGlyph` because a component defined
 * inside another is a new type on every render, which remounts its subtree.
 */
function Plate({ d, plate, edge }: { d: string; plate: string; edge: string }) {
  return <Path d={d} fill={plate} stroke={edge} strokeWidth={1.2} strokeLinejoin="round" />;
}

/** A lit joint. The halo is what `lit` turns on. */
function Rivet({
  x,
  y,
  r = 2.4,
  color,
  lit,
}: {
  x: number;
  y: number;
  r?: number;
  color: string;
  lit: boolean;
}) {
  return (
    <G>
      {lit ? <Circle cx={x} cy={y} r={r * 2.2} fill={color} opacity={0.28} /> : null}
      <Circle cx={x} cy={y} r={r} fill={color} />
    </G>
  );
}

/**
 * The semantic colour each hand is drawn in.
 *
 * `rps-rock` / `rps-paper` / `rps-scissors` in the shared token file, camelCased
 * the way every other colour name is. This is a hand → *colour* map, not a hand
 * → hand one: nothing here can express which hand beats which.
 */
const HAND_COLOR = {
  rock: 'rpsRock',
  paper: 'rpsPaper',
  scissors: 'rpsScissors',
} as const;

/* Geometry, lifted verbatim from the imported glyph. */
const KNUCKLES = {
  rock: [
    [34, 52],
    [46, 46],
    [58, 46],
    [70, 52],
  ],
} as const;

const FINGERS = {
  paper: [
    [38, 52, 30],
    [46, 48, 22],
    [55, 48, 18],
    [64, 52, 26],
  ],
} as const;

const JOINTS = {
  rock: [
    [34, 36],
    [46, 30],
    [58, 30],
    [70, 36],
    [26, 62],
  ],
  paper: [
    [38, 22],
    [46, 26],
    [55, 30],
    [64, 26],
    [30, 60],
  ],
  scissors: [
    [29, 17],
    [81, 17],
    [38, 38],
    [72, 38],
    [32, 62],
  ],
} as const;
