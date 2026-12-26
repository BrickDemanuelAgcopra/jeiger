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
import { newestCycle, toldScores, type RpsViewState, type ToldState } from '@jeiger/contracts';

import type { FaceOffStage } from '@/components/play/face-off';

export function useToldScores(
  state: ToldState,
  holding: boolean,
): { readonly scores: RpsViewState['scores']; readonly onStage: (stage: FaceOffStage) => void } {
  const cycleNo = newestCycle(state)?.cycleNo ?? 0;
  // A cycle already decided when the page opened is not replayed, so it is told.
  const [told, setTold] = useState(cycleNo);
  if (!holding && told !== cycleNo) setTold(cycleNo);

  const onStage = useCallback(
    (stage: FaceOffStage): void => {
      if (stage === 'show') setTold(cycleNo);
    },
    [cycleNo],
  );

  return { scores: holding ? toldScores(state, told) : state.scores, onStage };
}
