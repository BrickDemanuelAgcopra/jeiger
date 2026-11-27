/**
 * Golf match play and summed bowling teams on the phone, TASK-247b (`TRN-10`,
 * PRD §12 q1408–q1411): a golf knockout's own matches show their cards — each
 * player's strokes received and holes, and how the match stands in English
 * and Spanish, worded from the contracts' reading the web words too — and a
 * summed team's card has a box per member per game and sends every series.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  BOWLING_USBC_2026_PRESET,
  type TournamentGolfMatchCardView,
  type TournamentLeaderboardView,
  type TournamentScorecardsView,
} from '@jeiger/contracts';

import { GolfMatchCards, golfMatchSentence } from '@/components/tournaments/GolfMatchCards';
import { LeaderboardView } from '@/components/tournaments/LeaderboardView';
import { TOURNAMENT_COPY } from '@/lib/tournament-copy';

const mockTournaments = {
  divisionLeaderboard: jest.fn(),
  divisionScorecards: jest.fn(),
  recordScorecard: jest.fn(),
  myMatches: jest.fn(),
  golfMatchCard: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  divisionLeaderboard: (...a: unknown[]) => mockTournaments.divisionLeaderboard(...a),
  divisionScorecards: (...a: unknown[]) => mockTournaments.divisionScorecards(...a),
  recordScorecard: (...a: unknown[]) => mockTournaments.recordScorecard(...a),
  myMatches: (...a: unknown[]) => mockTournaments.myMatches(...a),
  golfMatchCard: (...a: unknown[]) => mockTournaments.golfMatchCard(...a),
}));

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000310';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000320';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000000330';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000341';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000342';
const PLAYER = { handicapIndex: 10, source: 'GHIN', date: '2027-03-01' };
const fours = (count: number): number[] => Array.from({ length: count }, () => 4);

/** Ana 3 up through 7 (holes 1–3 hers, 4–7 halved); Ben receives no stroke. */
const CARD: TournamentGolfMatchCardView = {
  matchId: MATCH,
  divisionId: DIVISION,
  competition: 'singles',
  allowancePercent: 100,
  halvedMatch: 'extra_holes',
  course: null,
  sides: {
    a: {
      entry: { id: ENTRY_A, displayName: 'Ana' },
      players: [{ ...PLAYER, strokes: 0, holes: fours(7) }],
    },
    b: {
      entry: { id: ENTRY_B, displayName: 'Ben' },
      players: [{ ...PLAYER, strokes: 0, holes: [5, 5, 5, 4, 4, 4, 4] }],
    },
  },
  holes: ['a', 'a', 'a', 'halved', 'halved', 'halved', 'halved'],
  up: 3,
  thru: 7,
  extraHoles: 0,
  holesWon: { a: 3, b: 0 },
  winner: null,
  result: null,
  decidedBy: null,
  version: 1,
  recordedAt: '2027-03-06T15:00:00.000Z',
  canRecord: true,
};

beforeEach(() => {
  for (const mock of Object.values(mockTournaments)) mock.mockReset();
});

describe('a golf match card on the phone (q1408, q1409)', () => {
  it('says how the match stands in both languages', () => {
    expect(golfMatchSentence(CARD, TOURNAMENT_COPY.en)).toBe('Ana is 3 up through 7.');
    expect(golfMatchSentence(CARD, TOURNAMENT_COPY.es)).toBe('Ana va 3 arriba tras 7.');
    const won = {
      ...CARD,
      winner: 'a' as const,
      result: '3&2',
      decidedBy: 'holes' as const,
      thru: 16,
    };
    expect(golfMatchSentence(won, TOURNAMENT_COPY.en)).toBe('Ana won 3&2.');
    const extra = {
      ...CARD,
      up: 0,
      thru: 18,
      winner: 'b' as const,
      result: 'AS',
      decidedBy: 'extra_holes' as const,
      extraHoles: 1,
    };
    // With no course on the view, the round is the holes played: 18 + 1.
    expect(golfMatchSentence(extra, TOURNAMENT_COPY.en)).toBe('Ben won at the 19th hole.');
  });

  it('reads the player’s own matches in the division and draws each card', async () => {
    mockTournaments.myMatches.mockResolvedValue([
      { id: MATCH, divisionId: DIVISION },
      { id: 'other', divisionId: 'another-division' },
    ]);
    mockTournaments.golfMatchCard.mockResolvedValue(CARD);
    await render(
      <ThemeProvider>
        <GolfMatchCards tournamentId={TOURNAMENT} divisionId={DIVISION} copy={TOURNAMENT_COPY.en} />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`golf-match-state-${MATCH}`)).toHaveTextContent(
        'Ana is 3 up through 7.',
      );
    });
    expect(mockTournaments.golfMatchCard).toHaveBeenCalledTimes(1);
    expect(mockTournaments.golfMatchCard).toHaveBeenCalledWith(TOURNAMENT, MATCH);
    expect(screen.getByText(/Ben 1 \(gets 0\) · Holes: 5 5 5 4 4 4 4/u)).toBeTruthy();
  });
});

describe('a summed bowling team’s card on the phone (q1411)', () => {
  it('draws a box per member per game and sends every series', async () => {
    const view: TournamentScorecardsView = {
      divisionId: DIVISION,
      sport: 'bowling',
      rounds: 1,
      slots: 3,
      players: 2,
      teamFormat: 'summed',
      cards: [
        {
          id: null,
          entryId: ENTRY_A,
          displayName: 'Pin Pals',
          round: 1,
          startsAt: null,
          startHole: null,
          group: null,
          squad: null,
          lane: null,
          scores: [],
          golfPlayers: [],
          bowlingPlayers: [],
          version: 0,
          recordedAt: null,
          canRecord: true,
        },
      ],
    };
    const board: TournamentLeaderboardView = {
      divisionId: DIVISION,
      sport: 'bowling',
      golf: null,
      bowling: {
        scoring: BOWLING_USBC_2026_PRESET.scoring,
        rows: [],
        stepladder: null,
        teamFormat: 'summed',
      },
    };
    mockTournaments.divisionLeaderboard.mockResolvedValue(board);
    mockTournaments.divisionScorecards.mockResolvedValue(view);
    mockTournaments.recordScorecard.mockResolvedValue(view.cards[0]);
    await render(
      <ThemeProvider>
        <LeaderboardView
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          signedIn
          copy={TOURNAMENT_COPY.en}
        />
      </ThemeProvider>,
    );
    const card = `card-${ENTRY_A}-1`;
    await waitFor(() => {
      expect(screen.getByTestId(`${card}-score-5`)).toBeTruthy();
    });
    expect(screen.getByText('Member 2, game 3')).toBeTruthy();
    const games = ['200', '210', '190', '150', '160', '170'];
    for (const [index, value] of games.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one box after another
      await fireEvent.changeText(screen.getByTestId(`${card}-score-${String(index)}`), value);
    }
    await fireEvent.press(screen.getByTestId(`${card}-save`));
    await waitFor(() => {
      expect(mockTournaments.recordScorecard).toHaveBeenCalledTimes(1);
    });
    expect(mockTournaments.recordScorecard.mock.calls[0]?.[4]).toMatchObject({
      sport: 'bowling',
      scores: [200, 210, 190, 150, 160, 170],
    });
  });
});
