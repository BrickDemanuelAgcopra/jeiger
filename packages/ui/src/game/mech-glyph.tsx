import type { RpsHandKind } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';

export interface MechGlyphProps extends Omit<React.ComponentProps<'svg'>, 'children'> {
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
}

/**
 * The flat mech-hand signal — rock, paper, scissors as machined plate.
 *
 * The web half of `packages/ui-native/src/game/MechGlyph.tsx`: same geometry,
 * same name, same props. Where `RpsHand` is the tile a player clicks, this is
 * the glyph itself — the result clash, the per-cycle chips in a history row,
 * the "how it works" list.
 *
 * **Decoration, and marked as such.** Every place it appears, the outcome is
 * also stated in words, because a lit joint is not a message (WCAG 1.4.1). So
 * it is `aria-hidden`: a reader announces the sentence once, not twice.
 *
 * The shell is theme-independent — it is lit by the arena, not by the surface
 * behind it — so its three greys come from the regolith ramp rather than from a
 * semantic colour that flips with the theme.
 */
export function MechGlyph({ kind, size = 96, lit = true, className, ...props }: MechGlyphProps) {
  const joint = HAND_COLOR[kind];

  const rivet = (x: number, y: number, r = 2.4) => (
    <g key={`${x}-${y}`} className={joint}>
      {lit ? <circle cx={x} cy={y} r={r * 2.2} className="fill-current opacity-30" /> : null}
      <circle cx={x} cy={y} r={r} className="fill-current" />
    </g>
  );

  return (
    <svg
      data-slot="mech-glyph"
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden
      focusable={false}
      className={cn('shrink-0', className)}
      {...props}
    >
      {kind === 'rock' ? (
        <>
          {plate('M30 92 L30 60 L38 52 L66 52 L74 60 L74 92 Z')}
          <path d="M30 60 L74 60" className="stroke-regolith-500" strokeWidth={1.5} />
          {KNUCKLES.map(([x, y]) =>
            plate(
              `M${x - 6} ${y + 8} L${x - 6} ${y - 8} L${x - 2} ${y - 14} L${x + 4} ${y - 14} L${x + 6} ${y - 8} L${x + 6} ${y + 8} Z`,
              `k${x}`,
            ),
          )}
          {plate('M20 62 L28 56 L34 66 L34 84 L24 84 Z')}
          {JOINTS.rock.map(([x, y]) => rivet(x, y))}
          <path d="M36 72 L68 72" className={cn('stroke-current', joint)} strokeWidth={1.6} />
        </>
      ) : null}

      {kind === 'paper' ? (
        <>
          {plate('M32 94 L32 60 L38 52 L66 52 L72 60 L72 94 Z')}
          {FINGERS.map(([x, y, h]) =>
            plate(
              `M${x - 4} ${y} L${x - 4} ${y - h} L${x - 2} ${y - h - 4} L${x + 3} ${y - h - 4} L${x + 5} ${y - h} L${x + 5} ${y} Z`,
              `f${x}`,
            ),
          )}
          {plate('M22 74 L30 58 L38 62 L34 80 L26 82 Z')}
          {JOINTS.paper.map(([x, y]) => rivet(x, y, 2.2))}
          <path
            d="M40 70 Q52 66 64 70"
            className={cn('fill-none stroke-current', joint)}
            strokeWidth={1.6}
          />
        </>
      ) : null}

      {kind === 'scissors' ? (
        <>
          {plate('M34 94 L34 62 L40 54 L64 54 L70 62 L70 94 Z')}
          {plate('M44 58 L22 22 L24 14 L32 12 L38 18 L54 56 Z')}
          {plate('M56 58 L72 18 L78 12 L86 14 L88 22 L66 58 Z')}
          {plate('M56 60 L56 44 L62 40 L68 44 L68 60 Z')}
          {plate('M46 62 L40 48 L46 42 L52 48 L52 62 Z')}
          {plate('M26 76 L32 60 L40 64 L36 82 L28 84 Z')}
          {JOINTS.scissors.map(([x, y]) => rivet(x, y, 2.2))}
          <path
            d="M28 20 L48 56 M82 20 L62 56"
            className={cn('stroke-current', joint)}
            strokeWidth={1.6}
          />
        </>
      ) : null}
    </svg>
  );
}

/**
 * One shell plate. Outside the component because it captures nothing — and a
 * component redefined on every render remounts its subtree.
 */
function plate(d: string, key?: string) {
  return (
    <path
      key={key}
      d={d}
      className="fill-regolith-900 stroke-regolith-700"
      strokeWidth={1.2}
      strokeLinejoin="round"
    />
  );
}

/**
 * The semantic colour each hand is drawn in.
 *
 * A hand → *colour* map, not a hand → hand one: nothing here can express which
 * hand beats which.
 */
const HAND_COLOR: Readonly<Record<RpsHandKind, string>> = {
  rock: 'text-rps-rock',
  paper: 'text-rps-paper',
  scissors: 'text-rps-scissors',
};

/* Geometry, shared with the native glyph. */
const KNUCKLES = [
  [34, 52],
  [46, 46],
  [58, 46],
  [70, 52],
] as const;

const FINGERS = [
  [38, 52, 30],
  [46, 48, 22],
  [55, 48, 18],
  [64, 52, 26],
] as const;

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
