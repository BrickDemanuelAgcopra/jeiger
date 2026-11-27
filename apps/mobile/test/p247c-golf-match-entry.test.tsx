/**
 * Entering a golf match card on the phone, TASK-247c (`TRN-10`, PRD §12
 * q1408–q1410, q1415, q1418): the boxes a card opens with and the body they
 * send (the contracts schema checks it first), a save that replaces the card
 * drawn with the API's answer, a stale card offered to be read again, a
 * four-ball side's stroke-play card with a box per partner per hole, and the
 * new competition's name in both languages.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  ErrorEnvelope,
  TournamentGolfMatchCardView,
  TournamentLeaderboardView,
  TournamentScorecardsView,
} from '@jeiger/contracts';

import { GolfMatchCards } from '@/components/tournaments/GolfMatchCards';
import { LeaderboardView } from '@/components/tournaments/LeaderboardView';
import { ApiError } from '@/lib/api/client';
import { TOURNAMENT_COPY } from '@/lib/tournament-copy';
import {
  golfMatchBoxesOf,
  golfMatchCardInputOf,
  type GolfMatchPlayerBoxes,
} from '@/lib/tournament-golf-match';

const mockTournaments = {
  divisionLeaderboard: jest.fn(),
  divisionScorecards: jest.fn(),
  recordScorecard: jest.fn(),
  myMatches: jest.fn(),
  golfMatchCard: jest.fn(),
  recordGolfMatchCard: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  divisionLeaderboard: (...a: unknown[]) => mockTournaments.divisionLeaderboard(...a),
  divisionScorecards: (...a: unknown[]) => mockTournaments.divisionScorecards(...a),
  recordScorecard: (...a: unknown[]) => mockTournaments.recordScorecard(...a),
  myMatches: (...a: unknown[]) => mockTournaments.myMatches(...a),
  golfMatchCard: (...a: unknown[]) => mockTournaments.golfMatchCard(...a),
  recordGolfMatchCard: (...a: unknown[]) => mockTournaments.recordGolfMatchCard(...a),
}));

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000410';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000420';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000000430';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000441';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000442';
const PLAYER = { handicapIndex: 10, source: 'GHIN', date: '2027-03-01' };
const fours = (count: number): number[] => Array.from({ length: count }, () => 4);

/** Ana 3 up through 7 (holes 1–3 hers, 4–7 halved); no course yet, so 18 boxes. */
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

/** The one player of a singles side's boxes (a test fixture always has one). */
function only(players: readonly GolfMatchPlayerBoxes[]): GolfMatchPlayerBoxes {
  const player = players[0];
  if (player === undefined) throw new Error('the side has no player');
  return player;
}

function refusal(reason: string): ApiError {
  return new ApiError(409, {
    code: 'conflict',
    message: 'The API’s own words.',
    fieldErrors: [],
    details: { reason },
  } as ErrorEnvelope);
}

beforeEach(() => {
  for (const mock of Object.values(mockTournaments)) mock.mockReset();
});

describe('a golf match card’s boxes (q1418)', () => {
  it('opens on what the card holds, a round of boxes for each player', () => {
    const boxes = golfMatchBoxesOf(CARD);
    expect(boxes.a).toHaveLength(1);
    expect(boxes.b).toHaveLength(1);
    expect(boxes.a[0]?.holes).toHaveLength(18);
    expect(boxes.b[0]?.holes.slice(0, 8)).toEqual(['5', '5', '5', '4', '4', '4', '4', '']);
    expect(boxes.a[0]).toMatchObject({ index: '10', source: 'GHIN', date: '2027-03-01' });
  });

  it('opens an empty four-ball card with two partners a side', () => {
    const empty: TournamentGolfMatchCardView = {
      ...CARD,
      competition: 'four_ball',
      sides: {
        a: { entry: CARD.sides.a.entry, players: [] },
        b: { entry: CARD.sides.b.entry, players: [] },
      },
      version: 0,
    };
    const boxes = golfMatchBoxesOf(empty);
    expect(boxes.a).toHaveLength(2);
    expect(boxes.b).toHaveLength(2);
    expect(boxes.a[1]).toMatchObject({ index: '', source: '', date: '' });
  });

  it('sends the card as long as the furthest hole anybody played, empty holes as null', () => {
    const boxes = golfMatchBoxesOf(CARD);
    const typed = {
      a: [{ ...only(boxes.a), holes: only(boxes.a).holes.map((h, i) => (i === 8 ? '3' : h)) }],
      b: boxes.b,
    };
    const input = golfMatchCardInputOf(typed, 1);
    expect(input?.version).toBe(1);
    expect(input?.a[0]?.holes).toEqual([4, 4, 4, 4, 4, 4, 4, null, 3]);
    expect(input?.b[0]?.holes).toEqual([5, 5, 5, 4, 4, 4, 4, null, null]);
    expect(input?.a[0]).toMatchObject({ handicapIndex: 10, source: 'GHIN', date: '2027-03-01' });
  });

  it('refuses a box that is not a whole number, and a player with no index', () => {
    const boxes = golfMatchBoxesOf(CARD);
    const letter = {
      a: [{ ...only(boxes.a), holes: only(boxes.a).holes.map((h, i) => (i === 0 ? 'x' : h)) }],
      b: boxes.b,
    };
    expect(golfMatchCardInputOf(letter, 1)).toBeNull();
    const noIndex = { a: [{ ...only(boxes.a), index: '' }], b: boxes.b };
    expect(golfMatchCardInputOf(noIndex, 1)).toBeNull();
  });
});

describe('entering a golf match card on the phone (q1418)', () => {
  async function drawn(): Promise<{ unmount: () => Promise<void> }> {
    mockTournaments.myMatches.mockResolvedValue([{ id: MATCH, divisionId: DIVISION }]);
    mockTournaments.golfMatchCard.mockResolvedValue(CARD);
    const view = await render(
      <ThemeProvider>
        <GolfMatchCards tournamentId={TOURNAMENT} divisionId={DIVISION} copy={TOURNAMENT_COPY.en} />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`golf-match-entry-${MATCH}`)).toBeTruthy();
    });
    return { unmount: async () => view.unmount() };
  }

  it('saves from the version read and draws the card the API answered', async () => {
    const saved: TournamentGolfMatchCardView = {
      ...CARD,
      sides: {
        a: { ...CARD.sides.a, players: [{ ...PLAYER, strokes: 0, holes: [...fours(7), 3] }] },
        b: CARD.sides.b,
      },
      up: 3,
      thru: 7,
      version: 2,
    };
    mockTournaments.recordGolfMatchCard.mockResolvedValue({ ...saved, up: 4 });
    const { unmount } = await drawn();
    const entry = `golf-match-entry-${MATCH}`;
    expect(screen.getByText('Ana, player 1')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId(`${entry}-a-0-hole-7`), '3');
    await fireEvent.press(screen.getByTestId(`${entry}-save`));
    await waitFor(() => {
      expect(mockTournaments.recordGolfMatchCard).toHaveBeenCalledTimes(1);
    });
    const [tournamentId, matchId, input] = mockTournaments.recordGolfMatchCard.mock.calls[0] as [
      string,
      string,
      { version: number; a: { holes: (number | null)[] }[]; b: { holes: (number | null)[] }[] },
    ];
    expect(tournamentId).toBe(TOURNAMENT);
    expect(matchId).toBe(MATCH);
    expect(input.version).toBe(1);
    expect(input.a[0]?.holes).toEqual([4, 4, 4, 4, 4, 4, 4, 3]);
    expect(input.b[0]?.holes).toEqual([5, 5, 5, 4, 4, 4, 4, null]);
    await waitFor(() => {
      expect(screen.getByTestId(`golf-match-state-${MATCH}`)).toHaveTextContent(
        'Ana is 4 up through 7.',
      );
    });
    await unmount();
  });

  it('keeps the boxes on a stale card and reads it again only when asked', async () => {
    mockTournaments.recordGolfMatchCard.mockRejectedValue(refusal('scorecard_stale'));
    const { unmount } = await drawn();
    const entry = `golf-match-entry-${MATCH}`;
    await fireEvent.changeText(screen.getByTestId(`${entry}-b-0-hole-7`), '6');
    await fireEvent.press(screen.getByTestId(`${entry}-save`));
    await waitFor(() => {
      expect(screen.getByTestId(`${entry}-problem`)).toHaveTextContent(
        TOURNAMENT_COPY.en.golfMatchStale,
      );
    });
    expect(screen.getByTestId(`${entry}-b-0-hole-7`).props.value).toBe('6');
    expect(mockTournaments.golfMatchCard).toHaveBeenCalledTimes(1);
    mockTournaments.golfMatchCard.mockResolvedValue({ ...CARD, version: 3 });
    await fireEvent.press(screen.getByTestId(`${entry}-reread`));
    await waitFor(() => {
      expect(mockTournaments.golfMatchCard).toHaveBeenCalledTimes(2);
    });
    // The re-read card is a new version: its boxes open on what was saved.
    await waitFor(() => {
      expect(screen.getByTestId(`${entry}-b-0-hole-7`).props.value).toBe('');
    });
    await unmount();
  });

  it('checks the boxes before sending anything', async () => {
    const { unmount } = await drawn();
    const entry = `golf-match-entry-${MATCH}`;
    await fireEvent.changeText(screen.getByTestId(`${entry}-a-0-date`), 'yesterday');
    await fireEvent.press(screen.getByTestId(`${entry}-save`));
    await waitFor(() => {
      expect(screen.getByTestId(`${entry}-problem`)).toHaveTextContent(
        TOURNAMENT_COPY.en.golfMatchInvalid,
      );
    });
    expect(mockTournaments.recordGolfMatchCard).not.toHaveBeenCalled();
    await unmount();
  });

  it('draws no boxes for a card the viewer may not write', async () => {
    mockTournaments.myMatches.mockResolvedValue([{ id: MATCH, divisionId: DIVISION }]);
    mockTournaments.golfMatchCard.mockResolvedValue({ ...CARD, canRecord: false });
    const view = await render(
      <ThemeProvider>
        <GolfMatchCards tournamentId={TOURNAMENT} divisionId={DIVISION} copy={TOURNAMENT_COPY.en} />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`golf-match-state-${MATCH}`)).toBeTruthy();
    });
    expect(screen.queryByTestId(`golf-match-entry-${MATCH}`)).toBeNull();
    await view.unmount();
  });
});

describe('a four-ball side’s stroke-play card (q1415)', () => {
  it('draws a box per partner per hole and sends both partners’ holes', async () => {
    const view: TournamentScorecardsView = {
      divisionId: DIVISION,
      sport: 'golf',
      rounds: 1,
      slots: 9,
      players: 2,
      fourBall: true,
      cards: [
        {
          id: null,
          entryId: ENTRY_A,
          displayName: 'Ana & Bea',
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
      sport: 'golf',
      golf: { course: null, competitions: [] },
      bowling: null,
    };
    mockTournaments.divisionLeaderboard.mockResolvedValue(board);
    mockTournaments.divisionScorecards.mockResolvedValue(view);
    const rendered = await render(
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
      expect(screen.getByTestId(`${card}-score-17`)).toBeTruthy();
    });
    expect(screen.queryByTestId(`${card}-score-18`)).toBeNull();
    expect(screen.getByText('Partner 1, hole 9')).toBeTruthy();
    expect(screen.getByText('Partner 2, hole 1')).toBeTruthy();
    await rendered.unmount();
  });

  it('names four-ball stroke play in both languages', () => {
    expect(TOURNAMENT_COPY.en.competition.four_ball_stroke).toBe('Four-ball stroke play');
    expect(TOURNAMENT_COPY.es.competition.four_ball_stroke).toBe('Fourball por golpes');
    expect(TOURNAMENT_COPY.es.cardPartnerHole).toBe('Compañero {partner}, hoyo {n}');
  });
});
