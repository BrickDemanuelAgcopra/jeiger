/**
 * The three signs as numbers: how far each finger is out, at what angle, and
 * where the thumb is (TASK-298, PRD §12 q1502).
 *
 * One table read by the web's drawing (`packages/ui` `rps-character.tsx`), its
 * motion (`rps-rig.ts`), the arena's little hand signals and the phone's
 * drawing (`packages/ui-native` `RpsCharacter.tsx`, TASK-297), so a fist
 * opening into paper is the same fingers moving, and a hand is the same hand on
 * both clients. The outlines and colours that the two drawings share are here
 * for the same reason.
 */

import type { RpsHandKind } from './rps-view-state.js';

export interface RpsHandPose {
  /** Four fingers, left to right: how far out (0 folded, 1 straight) and the angle in degrees. */
  readonly fingers: readonly (readonly [extension: number, angle: number])[];
  /** The thumb's angle: 82 lies across the palm, -62 sticks out. */
  readonly thumb: number;
}

export const RPS_HAND_POSE: Readonly<Record<RpsHandKind, RpsHandPose>> = {
  rock: {
    fingers: [
      [0, -7],
      [0, -2],
      [0, 2],
      [0, 7],
    ],
    thumb: 82,
  },
  paper: {
    fingers: [
      [0.86, -17],
      [1, -5],
      [0.96, 6],
      [0.76, 18],
    ],
    thumb: -62,
  },
  scissors: {
    fingers: [
      [0, -7],
      [1, -13],
      [1, 15],
      [0, 7],
    ],
    thumb: 82,
  },
};

/** Where each finger is rooted along the palm, in the drawing's units. */
const FINGER_X = [74, 105, 136, 166] as const;
const FOLDED = 48;
const STRAIGHT = 124;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** One finger's drawing for an extension and an angle. */
export function fingerShape(
  index: number,
  extension: number,
  angle: number,
): { transform: string; y: number; height: number; shineY: number; shineHeight: number } {
  const length = Math.max(40, mix(FOLDED, STRAIGHT, extension));
  return {
    transform: `translate(${FINGER_X[index] ?? 0} 134) rotate(${angle.toFixed(2)})`,
    y: -length,
    height: length + 18,
    shineY: 11 - length,
    shineHeight: mix(9, 30, clamp(extension, 0, 1)),
  };
}

/** The thumb slides out from under the palm as it opens. */
export function thumbTransform(angle: number): string {
  const out = clamp((82 - angle) / 144, 0, 1);
  return `translate(${mix(76, 64, out).toFixed(2)} ${mix(214, 182, out).toFixed(2)}) rotate(${angle.toFixed(2)}) scale(${mix(0.92, 1, out).toFixed(3)})`;
}

const n = (v: number): string => v.toFixed(2);

/** The palm's outline, `swell` units fatter all round (cheeks full of air). */
export function palmPath(swell: number): string {
  const left = 52 - swell;
  const right = 188 + swell;
  const top = 101 - swell * 0.12;
  const bottom = 226 + swell * 0.12;
  return (
    `M${n(left)} 156 C${n(left - 2)} 114 78 ${n(top)} 120 ${n(top)} ` +
    `C162 ${n(top)} ${n(right + 2)} 114 ${n(right)} 156 L${n(right)} 172 ` +
    `C${n(right - 2)} 212 160 ${n(bottom)} 120 ${n(bottom)} ` +
    `C80 ${n(bottom)} ${n(left + 2)} 212 ${n(left)} 172 Z`
  );
}

/** The outlines both drawings share, in the 240 × 290 box a glove stands in. */
export const RPS_GLOVE = {
  /** A trainer's upper from the front, narrow at the ankle and widest at the toe. */
  shoe: 'M-18.5 2 C-19.5 -12 -13 -27 -7 -28 H7 C14 -27 21.5 -12 21.5 2 Z',
  shoeShade: 'M8 -26 C16 -22 22 -11 21.5 2 L13 2 C15 -9 13 -19 8 -26Z',
  tongue: 'M-6.5 -28 Q0 -31 6.5 -28 L7.5 -13 H-6.5 Z',
  laces: 'M-7 -23 H7.5 M-7.5 -17.5 H8.5',
  toeCap: 'M-16 1 C-16 -9 -8 -13.5 2 -13.5 C12 -13.5 19.5 -9 19.5 1 Z',
  toeShine: 'M-10 -5 Q-6.5 -9.5 -0.5 -10',
  sole: 'M-17 1.2 H20',
  rim: 'M179 166 C178 200 156 216 124 217',
  creases: 'M89.5 104 v13 M120.5 102 v14 M151 104 v13',
  eyesHappy: 'M84 156 Q98 134 112 156 M128 156 Q142 134 156 156',
  eyesShut: 'M85 150 Q98 162 111 150 M129 150 Q142 162 155 150',
  mouthSmile: 'M107 178 Q120 191 133 178',
  mouthOpen: 'M98 173 Q120 178 142 173 Q142 204 120 204 Q98 204 98 173 Z',
  tongueOut: 'M107 197 Q120 184 133 197 Q127 204 120 204 Q113 204 107 197Z',
  teeth: 'M104 175.5 Q120 179 136 175.5 L135 181 Q120 184 105 181 Z',
} as const;

/** The outer fingers sit behind the middle two. */
export const RPS_FINGER_ORDER = [0, 3, 1, 2] as const;

/** Each sign's colours, as palette steps: light, middle, shade, crease, trainers, cheeks. */
export const RPS_SKIN_STEPS = {
  rock: {
    hi: 'ember-300',
    mid: 'ember-500',
    lo: 'ember-600',
    deep: 'ember-700',
    shoe: 'uv-500',
    blush: 'ember-700',
  },
  paper: {
    hi: 'bone',
    mid: 'regolith-800',
    lo: 'regolith-700',
    deep: 'regolith-600',
    shoe: 'ember-500',
    blush: 'ember-300',
  },
  scissors: {
    hi: 'uv-300',
    mid: 'uv-500',
    lo: 'uv-600',
    deep: 'uv-700',
    shoe: 'ember-500',
    blush: 'uv-700',
  },
} as const satisfies Readonly<Record<RpsHandKind, Readonly<Record<string, string>>>>;
