/**
 * Golf and bowling on the phone, TASK-247 (`TRN-3`, `TRN-10`, PRD §12
 * q1387–q1394): a card typed box by box is read into the API's body (empty =
 * not entered, the Handicap Index as entered with its source and date, a
 * bowling average that may be empty) and refused before sending when a box is
 * not a number or a game is over 300; the leaderboard lines say strokes against
 * par, the countback and the bowling handicap; a player saves their own card
 * from the version read; and the golf and bowling rules lines in both
 * languages.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  BOWLING_USBC_2026_PRESET,
  GOLF_WHS_2024_PRESET,
  type TournamentLeaderboardView,
  type TournamentScorecardView,
  type TournamentScorecardsView,
} from '@jeiger/contracts';

import { LeaderboardView } from '@/components/tournaments/LeaderboardView';
import { boxesOf, cardInputOf } from '@/lib/tournament-cards';
import { TOURNAMENT_COPY, rulesSummary } from '@/lib/tournament-copy';

const mockTournaments = {
  divisionLeaderboard: jest.fn(),
  divisionScorecards: jest.fn(),
  recordScorecard: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  divisionLeaderboard: (...a: unknown[]) => mockTournaments.divisionLeaderboard(...a),
  divisionScorecards: (...a: unknown[]) => mockTournaments.divisionScorecards(...a),
  recordScorecard: (...a: unknown[]) => mockTournaments.recordScorecard(...a),
}));

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000210';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000220';
const ENTRY = '0193a7c2-5d1e-4b3f-8a9c-000000000231';
const copy = TOURNAMENT_COPY.en;

const CARD: TournamentScorecardView = {
  id: null,
  entryId: ENTRY,
  displayName: 'Ana',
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
};

const BOARD: TournamentLeaderboardView = {
  divisionId: DIVISION,
  sport: 'golf',
  golf: {
    course: null,
    competitions: [
      {
        competition: 'stroke_net',
        lowerIsBetter: true,
        allowancePercent: 95,
        rows: [
          {
            entryId: ENTRY,
            displayName: 'Ana',
            position: 1,
            total: 72,
            toPar: 0,
            rounds: [{ round: 1, thru: 18, gross: 85, playingHandicap: 13, value: 72 }],
            countback: 6,
          },
        ],
      },
    ],
  },
  bowling: null,
};

const CARDS: TournamentScorecardsView = {
  divisionId: DIVISION,
  sport: 'golf',
  rounds: 1,
  slots: 2,
  players: 1,
  cards: [CARD],
};

afterEach(() => {
  mockTournaments.divisionLeaderboard.mockReset();
  mockTournaments.divisionScorecards.mockReset();
  mockTournaments.recordScorecard.mockReset();
});

describe('a card typed on the phone', () => {
  it('reads a golf card: empty holes not entered, the index as entered', () => {
    const boxes = boxesOf(CARD, 3, 1);
    expect(boxes.scores).toEqual(['', '', '']);
    expect(
      cardInputOf(
        'golf',
        {
          scores: ['5', '', '0'],
          players: [
            { index: '-1.5', source: 'NGAP', date: '2027-03-01', average: '', averageGames: '' },
          ],
        },
        3,
      ),
    ).toEqual({
      sport: 'golf',
      scores: [5, null, 0],
      players: [{ handicapIndex: -1.5, source: 'NGAP', date: '2027-03-01' }],
      version: 3,
    });
  });

  it('reads a bowling card and refuses a game over 300 or a word', () => {
    const player = { index: '', source: '', date: '', average: '', averageGames: '0' };
    expect(cardInputOf('bowling', { scores: ['200', '', '300'], players: [player] }, 0)).toEqual({
      sport: 'bowling',
      scores: [200, null, 300],
      players: [{ average: null, averageGames: 0 }],
      version: 0,
    });
    expect(cardInputOf('bowling', { scores: ['301'], players: [player] }, 0)).toBeNull();
    expect(cardInputOf('bowling', { scores: ['two'], players: [player] }, 0)).toBeNull();
  });
});

describe('the leaderboard and a card on the phone', () => {
  it('says strokes against par and the countback, and saves my card', async () => {
    mockTournaments.divisionLeaderboard.mockResolvedValue(BOARD);
    mockTournaments.divisionScorecards.mockResolvedValue(CARDS);
    mockTournaments.recordScorecard.mockResolvedValue({ ...CARD, version: 1 });
    await render(
      <ThemeProvider>
        <LeaderboardView tournamentId={TOURNAMENT} divisionId={DIVISION} signedIn copy={copy} />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText(/72 strokes \(E\)/u)).toBeTruthy();
    });
    expect(screen.getByText(/ahead on the last 6 holes/u)).toBeTruthy();
    const card = `card-${ENTRY}-1`;
    await fireEvent.changeText(screen.getByTestId(`${card}-score-0`), '4');
    await fireEvent.changeText(screen.getByTestId(`${card}-score-1`), '5');
    await fireEvent.changeText(screen.getByTestId(`${card}-index-0`), '12.4');
    await fireEvent.changeText(screen.getByTestId(`${card}-source-0`), 'GHIN');
    await fireEvent.changeText(screen.getByTestId(`${card}-date-0`), '2027-03-01');
    await fireEvent.press(screen.getByTestId(`${card}-save`));
    await waitFor(() => {
      expect(mockTournaments.recordScorecard).toHaveBeenCalledWith(TOURNAMENT, DIVISION, ENTRY, 1, {
        sport: 'golf',
        scores: [4, 5],
        players: [{ handicapIndex: 12.4, source: 'GHIN', date: '2027-03-01' }],
        version: 0,
      });
    });
  });

  it('refuses a card with an unreadable box before sending it', async () => {
    mockTournaments.divisionLeaderboard.mockResolvedValue(BOARD);
    mockTournaments.divisionScorecards.mockResolvedValue(CARDS);
    await render(
      <ThemeProvider>
        <LeaderboardView tournamentId={TOURNAMENT} divisionId={DIVISION} signedIn copy={copy} />
      </ThemeProvider>,
    );
    const card = `card-${ENTRY}-1`;
    await waitFor(() => {
      expect(screen.getByTestId(`${card}-save`)).toBeTruthy();
    });
    await fireEvent.changeText(screen.getByTestId(`${card}-score-0`), 'four');
    await fireEvent.press(screen.getByTestId(`${card}-save`));
    expect(screen.getByTestId(`${card}-problem`)).toHaveTextContent(copy.cardInvalid);
    expect(mockTournaments.recordScorecard).not.toHaveBeenCalled();
  });
});

describe('golf and bowling rules lines', () => {
  it('says the allowances and that the index is entered, in both languages', () => {
    const en = rulesSummary(GOLF_WHS_2024_PRESET, TOURNAMENT_COPY.en);
    expect(en).toContain('Allowances: net 95% · Stableford 95%');
    expect(en).toContain(TOURNAMENT_COPY.en.golfIndexEntered);
    const es = rulesSummary(GOLF_WHS_2024_PRESET, TOURNAMENT_COPY.es);
    expect(es).toContain('Porcentajes: neto 95% · Stableford 95%');
  });

  it('says the bowling handicap and the stepladder', () => {
    expect(rulesSummary(BOWLING_USBC_2026_PRESET, TOURNAMENT_COPY.en)).toEqual([
      '3 games · 1 block(s)',
      'Handicap: 90% of 220 minus the average',
      'Stepladder of the top 5',
      'About 90 minutes a match',
    ]);
  });
});
