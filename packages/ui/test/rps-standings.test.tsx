/**
 * `RpsStatsGrid` and `RpsLeaderboardTable` (`RPS-7`; P64 · TASK-064).
 *
 * Both draw figures they are handed and compute nothing — the test hands a
 * rate that disagrees with wins/played and expects the handed one back —
 * and both name things for a screen reader: a `<dl>` pairs label and value,
 * the table has a caption, and the viewer's own row is `aria-current`.
 */

import type { RpsLeaderboardEntry } from '@jeiger/contracts';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RpsLeaderboardTable, RpsStatsGrid, RPS_STAT_KEYS } from '../src/game/rps-standings.js';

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

const ENTRIES: readonly RpsLeaderboardEntry[] = [
  { rank: 1, userId: 'u-ada', displayName: 'Ada', wins: 5, played: 7, winRatePct: 71 },
  // A rate the component must not "correct": it is the server's rounding.
  { rank: 2, userId: 'u-ravi', displayName: 'Ravi', wins: 2, played: 3, winRatePct: 66 },
];

describe('RpsStatsGrid', () => {
  it('renders every figure as a definition pair, in the catalogue order', () => {
    render(<RpsStatsGrid stats={STATS} labels={LABELS} />);
    const terms = screen.getAllByRole('term').map((node) => node.textContent);
    expect(terms).toEqual(RPS_STAT_KEYS.map((key) => LABELS[key]));
    const values = screen.getAllByRole('definition').map((node) => node.textContent);
    expect(values).toEqual(RPS_STAT_KEYS.map((key) => String(STATS[key])));
  });
});

describe('RpsLeaderboardTable', () => {
  it('draws the rank first and the rate as sent, and marks the viewer’s row', () => {
    render(
      <RpsLeaderboardTable
        entries={ENTRIES}
        viewerId="u-ravi"
        caption="This week · Everywhere"
        labels={{
          rank: '#',
          player: 'Player',
          wins: 'Wins',
          played: 'Played',
          winRate: 'Win rate',
          you: 'You',
        }}
      />,
    );
    expect(screen.getByRole('table', { name: 'This week · Everywhere' })).toBeInTheDocument();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(
      within(rows[0]!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['1', 'Ada', '5', '7', '71%']);
    expect(rows[1]).toHaveAttribute('aria-current', 'true');
    expect(within(rows[1]!).getByText('You')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('66%')).toBeInTheDocument();
    expect(rows[0]).not.toHaveAttribute('aria-current');
  });

  it('marks nobody when the viewer is not on the board', () => {
    render(
      <RpsLeaderboardTable
        entries={ENTRIES}
        viewerId="u-nobody"
        caption="All time"
        labels={{ rank: '#', player: 'Player', wins: 'W', played: 'P', winRate: '%', you: 'You' }}
      />,
    );
    expect(screen.queryByText('You')).not.toBeInTheDocument();
  });
});
