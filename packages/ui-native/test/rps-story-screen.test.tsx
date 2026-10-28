import { RPS_PHASES, type RpsPhase } from '@jeiger/contracts';
import { fireEvent, screen } from '@testing-library/react-native';

import { RPS_FIXTURES, RPS_FIXTURE_PHASES } from '../src/fixtures/rps';
import * as barrel from '../src/index';
import { IosFrame } from '../src/stories/IosFrame';
import { RpsStoryScreen, RPS_STORY_SECTIONS } from '../src/stories/RpsStoryScreen';
import { renderThemed } from './helpers';

/**
 * The RPS story surface, and the promise the acceptance criteria make of it:
 * **every state in the PDD §9.1 inventory has a story.**
 *
 * `packages/ui/test/rps-game.test.tsx` asserts the same of the web's fixture
 * set, so neither platform can quietly stop covering a phase.
 */

describe('the fixture set covers the state machine', () => {
  it('has at least one fixture for every phase', () => {
    const covered = new Set<RpsPhase>(RPS_FIXTURE_PHASES);
    const missing = RPS_PHASES.filter((phase) => !covered.has(phase));
    expect(missing).toStrictEqual([]);
  });

  it('has a fixture for each way a cycle can be decided', () => {
    // played, forfeit and double_no_pick say different things on the sheet.
    const reasons = new Set(
      Object.values(RPS_FIXTURES)
        .map((state) => state.lastCycleResult?.reason)
        .filter(Boolean),
    );
    expect([...reasons].toSorted()).toStrictEqual(['double_no_pick', 'forfeit', 'played']);
  });

  it('covers both sides of a decided match', () => {
    const outcomes = new Set(
      Object.values(RPS_FIXTURES)
        .map((state) => state.finalResult?.outcome)
        .filter(Boolean),
    );
    expect([...outcomes].toSorted()).toStrictEqual(['loss', 'win']);
  });

  it('covers the difference between a running grace clock and an applied fallback', () => {
    // `closesAt` is what separates "paused, will resume" from "settled without
    // the game" (PDD §9.2), so both have to be renderable.
    const fallbacks = Object.values(RPS_FIXTURES).filter((state) => state.phase === 'fallback');
    expect(fallbacks.some((state) => state.closesAt !== null)).toBe(true);
    expect(fallbacks.some((state) => state.closesAt === null)).toBe(true);
  });
});

describe('RpsStoryScreen', () => {
  it('renders every section', async () => {
    await renderThemed(<RpsStoryScreen />);
    for (const section of RPS_STORY_SECTIONS) {
      expect(screen.getByText(section)).toBeOnTheScreen();
    }
  });

  it('renders one section on its own for a focused dev route', async () => {
    await renderThemed(<RpsStoryScreen only="History" />);
    expect(screen.getByText('History')).toBeOnTheScreen();
    expect(screen.queryByText('Arena')).toBeNull();
  });

  it('opens a result sheet per state rather than stacking five modals', async () => {
    await renderThemed(<RpsStoryScreen only="Results" />);
    expect(screen.queryByTestId('rps-result-sheet')).toBeNull();

    await fireEvent.press(screen.getByTestId('rps-open-result-matchWon'));
    expect(screen.getByTestId('rps-result-sheet')).toBeOnTheScreen();
    expect(screen.getByText('Ravi Menon lost the match.')).toBeOnTheScreen();
  });

  it('collects what the components emitted, and nothing before a press', async () => {
    await renderThemed(<RpsStoryScreen only="Arena" />);
    expect(screen.getByText('nothing sent yet')).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('rps-arena-cycleOpen-tile-rock'));
    await fireEvent.press(screen.getByText('Commit rock'));
    expect(screen.getByText(/^commit 00000000…/u)).toBeOnTheScreen();
  });

  it('renders with motion reduced', async () => {
    await renderThemed(<RpsStoryScreen only="Arena" reducedMotion />);
    expect(screen.getByText('Ravi Menon accepted the challenge.')).toBeOnTheScreen();
  });
});

describe('IosFrame', () => {
  it('is story chrome and stays out of the package barrel', () => {
    // Shipping a fake iPhone inside a React Native design system would invite
    // somebody to render a real screen inside it.
    expect(Object.keys(barrel)).not.toContain('IosFrame');
    expect(Object.keys(barrel)).not.toContain('RpsStoryScreen');
  });

  it('renders its label and the screen inside it', async () => {
    await renderThemed(
      <IosFrame label="Cycle open" testID="frame">
        <RpsStoryScreen only="History" />
      </IosFrame>,
    );
    expect(screen.getByTestId('frame')).toBeOnTheScreen();
    expect(screen.getByText('Cycle open')).toBeOnTheScreen();
  });
});
