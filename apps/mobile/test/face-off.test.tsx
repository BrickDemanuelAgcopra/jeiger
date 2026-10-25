/**
 * The phone arena's face-off (TASK-155, PRD §12 q1251): a new cycle result
 * pumps two fists, then shows the server's signs — the winner bursting, the
 * loser dizzy — then hands back to the live pose; reduced motion skips the
 * pump; a result the arena opened on is not replayed.
 */
import { act, render, screen } from '@testing-library/react-native';
import { PUMP_MS, SHOW_MS, type RpsCycleResult, type ScenePose } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { FaceOff } from '@/components/play/FaceOff';
import type { ArenaPalette } from '@/lib/game/cosmetics';

const hidden = { kind: null, sealed: false, shown: false, lit: 'none' } as const;
const pose = { me: hidden, opponent: hidden } as unknown as ScenePose;
const palette = { hands: { me: '#f60', opponent: '#a8f' } } as unknown as ArenaPalette;
const HIDDEN = { includeHiddenElements: true };

const result = (cycleNo: number): RpsCycleResult => ({
  cycleNo,
  myPick: 'paper',
  opponentPick: 'rock',
  outcome: 'win',
  reason: 'played',
});

const draw = (cycle: RpsCycleResult | undefined, reducedMotion = false) => (
  <ThemeProvider>
    <FaceOff pose={pose} palette={palette} result={cycle} reducedMotion={reducedMotion} />
  </ThemeProvider>
);

/** A seat's act, from its `<id>-<seat>-<act>` test id. */
const seatAct = (seat: 'me' | 'opponent', a: string) =>
  screen.queryByTestId(`rps-face-off-${seat}-${a}`, HIDDEN);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('FaceOff (phone)', () => {
  it('pumps fists, shows the server’s signs, then follows the live pose again', async () => {
    const view = await render(draw(undefined));
    expect(seatAct('me', 'idle')).not.toBeNull();

    await view.rerender(draw(result(1)));
    expect(seatAct('me', 'pump')).not.toBeNull();
    expect(seatAct('opponent', 'pump')).not.toBeNull();
    expect(screen.queryByTestId('rps-face-off-me-rock-idle-pump', HIDDEN)).not.toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(PUMP_MS);
    });
    expect(seatAct('me', 'win')).not.toBeNull();
    expect(seatAct('opponent', 'lose')).not.toBeNull();
    expect(screen.queryByTestId('rps-face-off-me-paper-happy-pop', HIDDEN)).not.toBeNull();
    expect(screen.queryByTestId('rps-face-off-opponent-rock-dizzy-dizzy', HIDDEN)).not.toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(SHOW_MS);
    });
    expect(seatAct('me', 'idle')).not.toBeNull();
    await view.unmount();
  });

  it('skips the pump under reduced motion', async () => {
    const view = await render(draw(undefined, true));
    await view.rerender(draw(result(1), true));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    expect(seatAct('me', 'win')).not.toBeNull();
    await view.unmount();
  });

  it('does not replay a result the arena opened on', async () => {
    const view = await render(draw(result(2)));
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(seatAct('me', 'idle')).not.toBeNull();
    await view.unmount();
  });
});
