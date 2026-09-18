/**
 * When a drag of the top card is a swipe (P73 · `DATE-1`).
 *
 * A phone's gesture, not a product rule: the API decides what a like *does*
 * (`swipeDecision`, the quota, the match). This only decides whether the finger
 * meant "like" or "pass" — so the thresholds are constants of the gesture
 * rather than config rows, and the same buttons under the card send the same
 * two actions for anybody who cannot or does not want to drag.
 *
 * A worklet as well as a plain function: the pan handler's `onEnd` runs on the
 * UI thread and calls it there, and the unit test calls it in Node.
 */

import type { SwipeAction } from '@jeiger/contracts';

/** A drag past this share of the card's width commits, however slowly it moved. */
export const SWIPE_DISTANCE_RATIO = 0.3;

/** A flick this fast (points per second) commits even over a short distance… */
export const SWIPE_FLICK_VELOCITY = 800;

/** …provided it moved at least this far, so a tap's jitter never likes anybody. */
export const SWIPE_FLICK_MIN_DISTANCE = 24;

/**
 * `like` to the right, `pass` to the left, `null` to spring back.
 *
 * A flick against the drag (dragged right, flung left) is not a decision: the
 * finger changed its mind, and the card goes home.
 */
export function swipeIntent(dx: number, vx: number, width: number): SwipeAction | null {
  'worklet';
  if (!Number.isFinite(dx) || !Number.isFinite(vx) || !(width > 0)) return null;

  const distance = Math.abs(dx);
  const direction = Math.sign(dx);
  if (direction === 0) return null;

  const far = distance >= width * SWIPE_DISTANCE_RATIO;
  const flicked =
    distance >= SWIPE_FLICK_MIN_DISTANCE &&
    Math.abs(vx) >= SWIPE_FLICK_VELOCITY &&
    Math.sign(vx) === direction;
  const reversed = Math.abs(vx) >= SWIPE_FLICK_VELOCITY && Math.sign(vx) === -direction;

  if (reversed || !(far || flicked)) return null;
  return direction > 0 ? 'like' : 'pass';
}

/** The card's tilt for a drag: at most 12° at a full width, signed with the drag. */
export function swipeRotation(dx: number, width: number): number {
  'worklet';
  if (!(width > 0)) return 0;
  const ratio = Math.max(-1, Math.min(1, dx / width));
  return ratio * 12;
}
