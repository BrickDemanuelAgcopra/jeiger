/**
 * `RpsStatsGrid` and `RpsLeaderboardRow` (`RPS-7`; P64 · TASK-064) — the
 * native twins of `packages/ui/test/rps-standings.test.tsx`: figures drawn as
 * handed, and each tile and row one accessible element with a name.
 */

import type { RpsLeaderboardEntry } from '@jeiger/contracts';
import { screen } from '@testing-library/react-native';

import { RpsLeaderboardRow, RpsStatsGrid, RPS_STAT_KEYS } from '../src/game/RpsStandings';
import { THEMES, renderThemed } from './helpers';

const LABELS = {
  played: 'Played',
  wins: 'Wins',
  losses: 'Losses',
  forfeitsGiven: 'Forfeits given',
  forfeitsTaken: 'Forfeits taken',
  fallbacks: 'Split by fallback',
  currentStreak: 'Current streak',
  bestStreak: 'Best streak',
};

const STATS = {
  played: 7,
  wins: 5,
  losses: 2,
  forfeitsGiven: 0,
  forfeitsTaken: 1,
  fallbacks: 1,
  currentStreak: 3,
  bestStreak: 4,
};

const ENTRY: RpsLeaderboardEntry = {
  rank: 2,
  userId: 'u-ravi',
  displayName: 'Ravi',
  wins: 2,
  played: 3,
  winRatePct: 66,
};

describe('RpsStatsGrid', () => {
  it.each(THEMES)('renders every figure as a named tile (%s)', async (theme) => {
    await renderThemed(<RpsStatsGrid stats={STATS} labels={LABELS} testID="stats" />, { theme });
    for (const key of RPS_STAT_KEYS) {
      const tile = screen.getByTestId(`stats-${key}`);
      expect(tile.props.accessibilityLabel).toBe(`${LABELS[key]}, ${String(STATS[key])}`);
    }
    expect(screen.getByText('4')).toBeTruthy();
  });
});

describe('RpsLeaderboardRow', () => {
  it('names rank, player, figures and the rate as sent, and says "You" only on the viewer’s row', async () => {
    await renderThemed(
      <RpsLeaderboardRow
        entry={ENTRY}
        mine
        youLabel="You"
        labels={{ wins: 'wins', played: 'played' }}
        testID="row"
      />,
    );
    expect(screen.getByTestId('row').props.accessibilityLabel).toBe(
      '2. Ravi (You). 2 wins, 3 played, 66%.',
    );
    expect(screen.getByText('You')).toBeTruthy();
    expect(screen.getByText('66%')).toBeTruthy();
  });

  it('draws no chip for somebody else’s row', async () => {
    await renderThemed(
      <RpsLeaderboardRow
        entry={ENTRY}
        youLabel="You"
        labels={{ wins: 'wins', played: 'played' }}
      />,
    );
    expect(screen.queryByText('You')).toBeNull();
  });
});
