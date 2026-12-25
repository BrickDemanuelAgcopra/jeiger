/**
 * The face-off's clock (TASK-154, q1345, q1502): a new cycle result pumps, the
 * signs clash with nobody named, then the winner is told, then the live pose is
 * back; reduced motion goes straight to the result; a result already on screen
 * when the arena opens is not replayed.
 */

import { act, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { SHOW_MS, type RpsCycleResult } from '@jeiger/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';
import { FaceOff, type FaceOffProps } from '@/components/play/face-off';
import {
  BURST_AT_MS,
  DRAWN_AT_MS,
  PUMP_UP_MS,
  SHOW_WINNER_MS,
} from '@/components/play/face-off-motion';
import type { ScenePose } from '@/lib/game/scene-pose';

const hidden = { kind: null, sealed: false, shown: false, lit: 'none' } as const;
const pose: ScenePose = {
  me: hidden,
  opponent: hidden,
  ring: null,
  urgent: false,
  mood: 'waiting',
  skin: { id: 'default', floor: '#111111', grid: '#222222', glow: '#ff6600', accent: '#aa88ff' },
  hands: { me: '#ff6600', opponent: '#aa88ff' },
};

const result = (cycleNo: number): RpsCycleResult => ({
  cycleNo,
  myPick: 'paper',
  opponentPick: 'rock',
  outcome: 'win',
  reason: 'played',
});

const arena = (props: Partial<FaceOffProps>) => (
  <NextIntlClientProvider locale="en" messages={messages}>
    <FaceOff pose={pose} result={undefined} reducedMotion={false} {...props} />
  </NextIntlClientProvider>
);

const stage = (container: HTMLElement) =>
  container.querySelector('[data-slot="rps-face-off"]')?.getAttribute('data-stage');
const seat = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-testid="${id}"]`);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('FaceOff', () => {
  it('pumps fists, clashes with nobody named, then tells the server’s result', () => {
    const { container, rerender } = render(arena({}));
    expect(stage(container)).toBe('live');

    rerender(arena({ result: result(1) }));
    expect(stage(container)).toBe('pump');
    for (const id of ['face-off-me', 'face-off-opponent']) {
      expect(seat(container, id)).toHaveAttribute('data-rps-act', 'pump');
      expect(seat(container, id)).toHaveAttribute('data-rps-kind', 'rock');
    }

    act(() => vi.advanceTimersByTime(PUMP_UP_MS));
    expect(stage(container)).toBe('clash');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-kind', 'paper');
    // The signs are out; the winner is not named before the explosion.
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'clash');
    expect(seat(container, 'face-off-opponent')).toHaveAttribute('data-rps-act', 'clash');

    act(() => vi.advanceTimersByTime(BURST_AT_MS - PUMP_UP_MS));
    expect(stage(container)).toBe('show');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'win');
    expect(seat(container, 'face-off-opponent')).toHaveAttribute('data-rps-act', 'lose');

    act(() => vi.advanceTimersByTime(SHOW_WINNER_MS));
    expect(stage(container)).toBe('live');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'idle');
    // The file's first render of the arena carries its cold start; under CI load
    // it passed in one run and hit the 5 s default in the next (TASK-237).
  }, 20_000);

  it('tells a draw sooner, since nothing bursts', () => {
    const { container, rerender } = render(arena({}));
    rerender(arena({ result: { ...result(1), opponentPick: 'paper', outcome: 'draw' } }));
    act(() => vi.advanceTimersByTime(DRAWN_AT_MS));
    expect(stage(container)).toBe('show');
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-act', 'draw');
    expect(seat(container, 'face-off-opponent')).toHaveAttribute('data-rps-act', 'draw');
  });

  it('goes straight to the result under reduced motion, in the drawing and in words', () => {
    const { container, rerender } = render(arena({ reducedMotion: true }));
    rerender(arena({ reducedMotion: true, result: result(1) }));
    act(() => vi.advanceTimersByTime(0));
    expect(stage(container)).toBe('show');
    const drawing = seat(container, 'face-off-me')?.querySelector('[data-slot="rps-character"]');
    expect(drawing).toHaveAttribute('data-kind', 'paper');
    expect(seat(container, 'face-off-call')).toHaveTextContent('You win');
    act(() => vi.advanceTimersByTime(SHOW_MS));
    expect(stage(container)).toBe('live');
    expect(seat(container, 'face-off-call')).toBeEmptyDOMElement();
  });

  it('draws this viewer’s unsent choice on their own seat only', () => {
    const { container } = render(arena({ reducedMotion: true, picked: 'scissors' }));
    expect(seat(container, 'face-off-me')).toHaveAttribute('data-rps-kind', 'scissors');
    expect(seat(container, 'face-off-opponent')).toHaveAttribute('data-rps-kind', 'rock');
  });

  it('says so when the browser gives no canvas', () => {
    const onUnavailable = vi.fn();
    render(arena({ onUnavailable }));
    expect(onUnavailable).toHaveBeenCalledOnce();
  });

  it('does not replay a result the arena opened on', () => {
    const { container } = render(arena({ result: result(2) }));
    act(() => vi.advanceTimersByTime(10));
    expect(stage(container)).toBe('live');
  });
});
