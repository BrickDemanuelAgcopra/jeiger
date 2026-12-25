'use client';

/**
 * The score as far as the arena has told it (PRD §12 q1502).
 *
 * The room's score changes the moment a cycle is decided, and the round then
 * plays for several seconds before anybody is seen to win: shown at once, the
 * number gives the ending away. While the hall is `holding` the newest cycle
 * back, its point is left off until the winner is out. Only what is drawn
 * waits; the state, and
 * the sentence a screen reader gets for the scene, are never delayed.
 */

import { useCallback, useState } from 'react';
import type { RpsViewState } from '@jeiger/contracts';

import type { FaceOffStage } from '@/components/play/face-off';

export function useToldScores(
  state: Pick<RpsViewState, 'scores' | 'cycles' | 'lastCycleResult'>,
  holding: boolean,
): { readonly scores: RpsViewState['scores']; readonly onStage: (stage: FaceOffStage) => void } {
  const newest = state.cycles?.at(-1) ?? state.lastCycleResult;
  const cycleNo = newest?.cycleNo ?? 0;
  // A cycle already decided when the page opened is not replayed, so it is told.
  const [told, setTold] = useState(cycleNo);
  if (!holding && told !== cycleNo) setTold(cycleNo);

  const onStage = useCallback(
    (stage: FaceOffStage): void => {
      if (stage === 'show') setTold(cycleNo);
    },
    [cycleNo],
  );

  const { me, opponent } = state.scores;
  if (!holding || cycleNo <= told) return { scores: state.scores, onStage };
  return {
    scores: {
      me: Math.max(0, me - (newest?.outcome === 'win' ? 1 : 0)),
      opponent: Math.max(0, opponent - (newest?.outcome === 'loss' ? 1 : 0)),
    },
    onStage,
  };
}
