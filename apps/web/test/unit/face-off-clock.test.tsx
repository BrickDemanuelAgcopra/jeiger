/**
 * The face-off's clock (TASK-154): a new cycle result pumps, then shows the
 * two signs, then hands back to the live pose; reduced motion skips the pump;
 * a result already on screen when the arena opens is not replayed.
 */

import { act, render } from '@testing-library/react';
import type { RpsCycleResult } from '@jeiger/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FaceOff } from '@/components/play/face-off';
import { PUMP_MS, SHOW_MS } from '@/lib/game/face-off';
import type { ScenePose } from '@/lib/game/scene-pose';

const hidden = { kind: null, sealed: false, shown: false, lit: 'none' } as const;
const pose = {
  me: hidden,
  opponent: hidden,
  hands: { me: '#f60', opponent: '#a8f' },
} as unknown as ScenePose;

const result = (cycleNo: number): RpsCycleResult => ({
  cycleNo,
  myPick: 'paper',
  opponentPick: 'rock',
  outcome: 'win',
  reason: 'played',
});

const stage = (container: HTMLElement) =>
  container.querySelector('[data-slot="rps-face-off"]')?.getAttribute('data-stage');
const seat = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-testid="${id}"]`);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('FaceOff', () => {
  it('pumps fists, then shows the server’s signs, then follows the live pose again', () => {
    const { container, rerender } = render(
      <FaceOff pose={pose} result={undefined} reducedMotion={false} />,
    );
    expect(stage(container)).toBe('live');

    rerender(<FaceOff pose={pose} result={result(1)} reducedMotion={false} />);
    expect(stage(container)).toBe('pump');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'pump');
    expect(
      seat(container, 'face-off-me')?.querySelector('[data-slot="rps-character"]'),
    ).toHaveAttribute('data-kind', 'rock');

    act(() => vi.advanceTimersByTime(PUMP_MS));
    expect(stage(container)).toBe('show');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'win');
    expect(
      seat(container, 'face-off-me')?.querySelector('[data-slot="rps-character"]'),
    ).toHaveAttribute('data-kind', 'paper');
    expect(seat(container, 'face-off-opponent')).toHaveAttribute('data-rps-act', 'lose');
    expect(seat(container, 'face-off-me')?.querySelector('[data-slot="rps-burst"]')).not.toBeNull();

    act(() => vi.advanceTimersByTime(SHOW_MS));
    expect(stage(container)).toBe('live');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'idle');
  });

  it('skips the pump under reduced motion', () => {
    const { container, rerender } = render(
      <FaceOff pose={pose} result={undefined} reducedMotion />,
    );
    rerender(<FaceOff pose={pose} result={result(1)} reducedMotion />);
    act(() => vi.advanceTimersByTime(0));
    expect(stage(container)).toBe('show');
  });

  it('does not replay a result the arena opened on', () => {
    const { container } = render(<FaceOff pose={pose} result={result(2)} reducedMotion={false} />);
    act(() => vi.advanceTimersByTime(10));
    expect(stage(container)).toBe('live');
  });
});
