/**
 * The three signs as numbers: how far each finger is out, at what angle, and
 * where the thumb is (TASK-298, PRD §12 q1502).
 *
 * One table read by the drawing (`rps-character.tsx`), the motion
 * (`rps-rig.ts`) and the arena's little hand signals, so a fist opening into
 * paper is the same fingers moving rather than one picture replacing another.
 */

import type { RpsHandKind } from '@jeiger/contracts';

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
  return `translate(${mix(76, 64, out).toFixed(2)} ${mix(212, 182, out).toFixed(2)}) rotate(${angle.toFixed(2)}) scale(${mix(0.92, 1, out).toFixed(3)})`;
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

/** Each sign's colours, as custom properties the drawing's fills read. */
export const RPS_SKIN: Readonly<Record<RpsHandKind, Readonly<Record<`--c-${string}`, string>>>> = {
  rock: {
    '--c-hi': 'var(--color-ember-300)',
    '--c-mid': 'var(--color-ember-500)',
    '--c-lo': 'var(--color-ember-600)',
    '--c-deep': 'var(--color-ember-700)',
    '--c-shoe': 'var(--color-uv-500)',
    '--c-blush': 'var(--color-ember-700)',
  },
  paper: {
    '--c-hi': 'var(--color-bone)',
    '--c-mid': 'var(--color-regolith-800)',
    '--c-lo': 'var(--color-regolith-700)',
    '--c-deep': 'var(--color-regolith-600)',
    '--c-shoe': 'var(--color-ember-500)',
    '--c-blush': 'var(--color-ember-300)',
  },
  scissors: {
    '--c-hi': 'var(--color-uv-300)',
    '--c-mid': 'var(--color-uv-500)',
    '--c-lo': 'var(--color-uv-600)',
    '--c-deep': 'var(--color-uv-700)',
    '--c-shoe': 'var(--color-ember-500)',
    '--c-blush': 'var(--color-uv-700)',
  },
};
