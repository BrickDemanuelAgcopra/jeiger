/**
 * The bout: how two signs fight before one of them wins (PRD §12 q1504).
 *
 * Data only, on one clock that starts when the throw has landed. `RpsRig` moves
 * each fighter by it and the arena stages the same blows (the star, the jolt,
 * the crowd), so what is seen to land is what the other one reacts to.
 *
 * **It never gives the result away.** Both land the same number of blows and
 * duck the same number, whoever the server says won; a draw is the same bout
 * without the clinch at the end. `rps-game.test.tsx` holds the count.
 */

export type Keys = readonly (readonly [at: number, value: number])[];

export type RpsBlowMove = 'jab' | 'hook' | 'kick' | 'uppercut' | 'clash' | 'flying-kick';

export interface RpsBlow {
  /** Seconds into the bout. */
  readonly at: number;
  readonly move: RpsBlowMove;
  /** Who throws it: the seat that leads, the other one, or both at once. */
  readonly by: 'first' | 'second' | 'both';
  /** The other one ducks under it. */
  readonly ducked?: boolean;
}

/** A move's targets over its own time, in the drawing's units, and what it does. */
export interface RpsMove {
  /** When it touches, and when it is over. */
  readonly lands: number;
  readonly lasts: number;
  readonly x: Keys;
  readonly lean: Keys;
  readonly y?: Keys;
  readonly squash?: Keys;
  /** How far the thumb shoots out. */
  readonly punch?: Keys;
  /** How far the leg is out, 0..1. */
  readonly kick?: Keys;
  readonly hit: {
    readonly x: number;
    readonly lean: number;
    readonly lift?: number;
    readonly squash: number;
    /** Hard enough to see crosses. */
    readonly stuns?: boolean;
    /** Where on the drawing it lands, 0 at the top. */
    readonly height: number;
  };
}

/** How big they fight, against the 2 they grow to: room between them to swing. */
export const BOUT_SIZE = 1.36;
/** They lock together and strain... */
export const BOUT_CLINCH_S = 6.5;
/** ...and burst. */
export const BOUT_S = 7.3;

export const RPS_MOVES: Readonly<Record<RpsBlowMove, RpsMove>> = {
  jab: {
    lands: 0.19,
    lasts: 0.44,
    x: [
      [0, 0],
      [0.09, -14],
      [0.19, 44],
      [0.27, 38],
      [0.44, 0],
    ],
    lean: [
      [0, 0],
      [0.09, -8],
      [0.19, 13],
      [0.44, 0],
    ],
    punch: [
      [0.06, 0],
      [0.1, -12],
      [0.19, 82],
      [0.28, 70],
      [0.42, 0],
    ],
    hit: { x: -20, lean: -13, squash: 0.12, height: 190 },
  },
  hook: {
    lands: 0.25,
    lasts: 0.56,
    x: [
      [0, 0],
      [0.13, -24],
      [0.25, 56],
      [0.34, 46],
      [0.56, 0],
    ],
    lean: [
      [0, 0],
      [0.13, -28],
      [0.25, 38],
      [0.35, 28],
      [0.56, 0],
    ],
    squash: [
      [0, 1],
      [0.13, 0.86],
      [0.25, 1.1],
      [0.5, 1],
    ],
    hit: { x: -34, lean: -27, squash: 0.16, stuns: true, height: 135 },
  },
  kick: {
    lands: 0.27,
    lasts: 0.62,
    x: [
      [0, 0],
      [0.14, -20],
      [0.27, 26],
      [0.38, 22],
      [0.62, 0],
    ],
    lean: [
      [0, 0],
      [0.14, 12],
      [0.27, -24],
      [0.4, -20],
      [0.62, 0],
    ],
    y: [
      [0, 0],
      [0.14, 0],
      [0.27, -12],
      [0.6, 0],
    ],
    kick: [
      [0.1, 0],
      [0.25, 1.08],
      [0.38, 1],
      [0.56, 0],
    ],
    hit: { x: -48, lean: -18, squash: 0.2, stuns: true, height: 180 },
  },
  uppercut: {
    lands: 0.28,
    lasts: 0.62,
    x: [
      [0, 0],
      [0.14, 14],
      [0.28, 54],
      [0.4, 40],
      [0.62, 0],
    ],
    lean: [
      [0, 0],
      [0.14, 16],
      [0.28, -14],
      [0.62, 0],
    ],
    y: [
      [0, 0],
      [0.14, 0],
      [0.3, -46],
      [0.52, 0],
    ],
    squash: [
      [0, 1],
      [0.14, 0.66],
      [0.26, 1.24],
      [0.5, 0.9],
      [0.6, 1],
    ],
    punch: [
      [0.14, 0],
      [0.27, 60],
      [0.4, 40],
      [0.55, 0],
    ],
    hit: { x: -26, lean: -30, lift: -64, squash: 0.2, stuns: true, height: 205 },
  },
  clash: {
    lands: 0.3,
    lasts: 0.6,
    x: [
      [0, 0],
      [0.15, -32],
      [0.3, 40],
      [0.42, 0],
      [0.6, 0],
    ],
    lean: [
      [0, 0],
      [0.15, -14],
      [0.3, 16],
      [0.6, 0],
    ],
    y: [
      [0, 0],
      [0.12, 0],
      [0.26, -30],
      [0.45, 0],
    ],
    hit: { x: -28, lean: -20, squash: 0.22, height: 150 },
  },
  'flying-kick': {
    lands: 0.36,
    lasts: 0.7,
    x: [
      [0, 0],
      [0.15, -30],
      [0.36, 14],
      [0.5, 0],
    ],
    lean: [
      [0, 0],
      [0.15, 14],
      [0.36, -26],
      [0.66, 0],
    ],
    y: [
      [0, 0],
      [0.15, 0],
      [0.34, -78],
      [0.62, 0],
    ],
    squash: [
      [0, 1],
      [0.13, 0.68],
      [0.26, 1.16],
      [0.62, 0.84],
      [0.7, 1],
    ],
    kick: [
      [0.16, 0],
      [0.32, 0.8],
      [0.42, 0.8],
      [0.6, 0],
    ],
    hit: { x: -24, lean: -16, squash: 0.2, height: 90 },
  },
};

export const RPS_BOUT: readonly RpsBlow[] = [
  { at: 0.4, move: 'jab', by: 'first' },
  { at: 0.85, move: 'jab', by: 'second' },
  { at: 1.3, move: 'jab', by: 'first', ducked: true },
  { at: 1.62, move: 'hook', by: 'first' },
  { at: 2.2, move: 'jab', by: 'second' },
  { at: 2.52, move: 'kick', by: 'second' },
  { at: 3.15, move: 'hook', by: 'second', ducked: true },
  { at: 3.55, move: 'kick', by: 'first' },
  { at: 4.2, move: 'clash', by: 'both' },
  { at: 4.85, move: 'uppercut', by: 'first' },
  { at: 5.45, move: 'hook', by: 'second' },
  { at: 5.95, move: 'flying-kick', by: 'both' },
];
