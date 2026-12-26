/**
 * The score as far as the arena has told it, on the phone (TASK-302, PRD §12
 * q1502, q1505). The rule is `toldScores` in `@jeiger/contracts`, which the
 * website's hook of the same name applies too; this only remembers which cycle
 * has been seen through to its winner.
 */
import { newestCycle, toldScores, type RpsViewState, type ToldState } from '@jeiger/contracts';
import { useCallback, useState } from 'react';

import type { FaceOffStage } from '@/components/play/FaceOff';

export interface Told {
  readonly scores: RpsViewState['scores'];
  /** A decided cycle is still being fought out: nothing may name its winner. */
  readonly telling: boolean;
  readonly onStage: (stage: FaceOffStage) => void;
}

export function useToldScores(state: ToldState, holding: boolean): Told {
  const cycleNo = newestCycle(state)?.cycleNo ?? 0;
  // A cycle already decided when the screen opened is not replayed, so it is told.
  const [told, setTold] = useState(cycleNo);
  if (!holding && told !== cycleNo) setTold(cycleNo);

  const onStage = useCallback(
    (stage: FaceOffStage): void => {
      if (stage === 'show') setTold(cycleNo);
    },
    [cycleNo],
  );
  return {
    scores: holding ? toldScores(state, told) : state.scores,
    telling: holding && cycleNo > told,
    onStage,
  };
}
