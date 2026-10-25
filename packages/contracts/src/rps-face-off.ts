/**
 * What each seat's character does in the 3D arena's face-off (TASK-154/155,
 * PRD §12 q1251).
 *
 * The characters stand over the scene (web `components/play/face-off.tsx`,
 * phone `components/play/FaceOff.tsx`); this module turns a seat's `HandPose`
 * — `poseFor(state)`, the server's truth — into an act, a signal and a mood.
 * Pure, and here rather than in either app for the reason `poseFor` is: two
 * clients drawing the same game must draw it the same way.
 *
 * ## It never shows a pick early
 *
 * A pick the room has not made public is drawn as a fist, the same as rock,
 * whatever this tab knows: a sealed pick and a rock look alike until the
 * reveal, which is the game. Only the viewer's own pick, before it is sealed,
 * is drawn as itself — it is on their screen already, in the tiles.
 *
 * ## "Rock, paper, scissors — shoot"
 *
 * The room resolves a cycle and opens the next window inside two seconds, so a
 * pose that shows both picks may be on screen for a frame. The shot is
 * therefore keyed to the newest decided cycle itself (`cycles.at(-1)`, the
 * server's projection — it keeps the match-ending one too): when a new one arrives both fists pump for
 * {@link PUMP_MS}, then {@link seatsForResult} shows the two signs for
 * {@link SHOW_MS} — the winner laughing, the loser dizzy — whatever the live
 * pose has moved on to. The result card waits {@link REVEAL_HOLD_MS}, so the
 * shot lands before it covers the arena.
 */
import type { HandPose } from './rps-projection.js';
import type { RpsCycleResult, RpsHandKind } from './rps-view-state.js';

/** Four beats of the pump at 360 ms (`--animate-char-pump`). */
export const PUMP_MS = 1_440;
/** How long the two signs stay up after the pump. */
export const SHOW_MS = 3_000;
/** The pump, then the signs long enough to be seen, then the result card. */
export const REVEAL_HOLD_MS = PUMP_MS + 1_400;

export type SeatAct = 'idle' | 'sealed' | 'pump' | 'win' | 'lose' | 'draw';
export type SeatMood = 'idle' | 'happy' | 'asleep' | 'dizzy';

export interface SeatView {
  readonly act: SeatAct;
  readonly kind: RpsHandKind;
  readonly mood: SeatMood;
}

/** The signal this seat may be drawn as: its own, or a fist. */
function visibleKind(pose: HandPose): RpsHandKind {
  const shown = pose.shown || (pose.kind !== null && !pose.sealed);
  return shown && pose.kind !== null ? pose.kind : 'rock';
}

/** One seat, from its pose and whether the arena is mid-pump. */
export function seatView(pose: HandPose, pumping: boolean): SeatView {
  if (pumping) return { act: 'pump', kind: 'rock', mood: 'idle' };
  if (pose.lit === 'win') return { act: 'win', kind: visibleKind(pose), mood: 'happy' };
  if (pose.lit === 'loss') return { act: 'lose', kind: visibleKind(pose), mood: 'dizzy' };
  if (pose.shown) return { act: 'draw', kind: visibleKind(pose), mood: 'happy' };
  if (pose.sealed) return { act: 'sealed', kind: 'rock', mood: 'asleep' };
  return { act: 'idle', kind: visibleKind(pose), mood: 'idle' };
}

/**
 * Both seats for a resolved cycle, from this viewer's side of it. A seat with
 * no pick (it forfeited) is a fist; who won is the server's `outcome`, never a
 * comparison of the two picks here.
 */
export function seatsForResult(result: RpsCycleResult): {
  readonly me: SeatView;
  readonly opponent: SeatView;
} {
  const mine = result.myPick ?? 'rock';
  const theirs = result.opponentPick ?? 'rock';
  switch (result.outcome) {
    case 'win':
      return {
        me: { act: 'win', kind: mine, mood: 'happy' },
        opponent: { act: 'lose', kind: theirs, mood: 'dizzy' },
      };
    case 'loss':
      return {
        me: { act: 'lose', kind: mine, mood: 'dizzy' },
        opponent: { act: 'win', kind: theirs, mood: 'happy' },
      };
    case 'draw':
      return {
        me: { act: 'draw', kind: mine, mood: 'happy' },
        opponent: { act: 'draw', kind: theirs, mood: 'happy' },
      };
  }
}
