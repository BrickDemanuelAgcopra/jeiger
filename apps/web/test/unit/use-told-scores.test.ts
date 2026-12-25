/** The drawn score waits for the winner to be seen (PRD §12 q1502). */

import { act, renderHook } from '@testing-library/react';
import type { RpsCycleResult } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { useToldScores } from '@/components/play/use-told-scores';

const cycle = (cycleNo: number, outcome: RpsCycleResult['outcome']): RpsCycleResult => ({
  cycleNo,
  myPick: 'paper',
  opponentPick: 'rock',
  outcome,
  reason: 'played',
});
const before = { scores: { me: 1, opponent: 0 }, cycles: [cycle(1, 'win')] };
const after = { scores: { me: 1, opponent: 1 }, cycles: [cycle(1, 'win'), cycle(2, 'loss')] };

describe('useToldScores', () => {
  it('holds the newest point back until the winner is out', () => {
    const { result, rerender } = renderHook(({ state }) => useToldScores(state, true), {
      initialProps: { state: before },
    });
    expect(result.current.scores).toEqual({ me: 1, opponent: 0 });

    rerender({ state: after });
    for (const stage of ['live', 'pump', 'clash'] as const) {
      act(() => result.current.onStage(stage));
      expect(result.current.scores).toEqual({ me: 1, opponent: 0 });
    }
    act(() => result.current.onStage('show'));
    expect(result.current.scores).toEqual({ me: 1, opponent: 1 });
  });

  it('holds nothing where no round is played out, now or on coming back', () => {
    const { result, rerender } = renderHook(({ state, holding }) => useToldScores(state, holding), {
      initialProps: { state: before, holding: false },
    });
    rerender({ state: after, holding: false });
    expect(result.current.scores).toEqual(after.scores);
    rerender({ state: after, holding: true });
    expect(result.current.scores).toEqual(after.scores);
  });
});
