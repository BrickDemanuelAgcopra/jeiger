/**
 * TASK-248a (`TRN-3`, `TRN-6`; PRD §12 q1420, q1423): the phone's division card
 * draws a rotating-partner division's games of four and individual standings,
 * and a Swiss division's standings, as the API answered them, in English and
 * Spanish; "Your scores" on a division card offers only that division's
 * matches, a game of four named by both partners of each side.
 */

import { render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  TournamentMatchDetailView,
  TournamentRotatingView,
  TournamentSwissView,
} from '@jeiger/contracts';

import { OfflineScores } from '@/components/tournaments/OfflineScores';
import { PairedRoundsView } from '@/components/tournaments/PairedRoundsView';
import { TOURNAMENT_COPY } from '@/lib/tournament-copy';

jest.mock('expo-crypto', () => ({
  randomUUID: () => '0193a7c2-5d1e-4b3f-8a9c-0000000004ff',
}));

const mockStore = { value: null as string | null };
jest.mock('@/lib/session/secure-store', () => ({
  loadOfflineScores: async () => mockStore.value,
  saveOfflineScores: async (_id: string, value: string | null) => {
    mockStore.value = value;
  },
}));

const mockTournaments = {
  myMatches: jest.fn(),
  replayOfflineScores: jest.fn(),
  divisionSwiss: jest.fn(),
  divisionRotating: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  myMatches: (...a: unknown[]) => mockTournaments.myMatches(...a),
  replayOfflineScores: (...a: unknown[]) => mockTournaments.replayOfflineScores(...a),
  divisionSwiss: (...a: unknown[]) => mockTournaments.divisionSwiss(...a),
  divisionRotating: (...a: unknown[]) => mockTournaments.divisionRotating(...a),
}));

const id = (n: number): string => `0193a7c2-5d1e-4b3f-8a9c-${String(n).padStart(12, '0')}`;
const TOURNAMENT = id(410);
const DIVISION = id(420);
const OTHER_DIVISION = id(421);
const ref = (n: number, displayName: string) => ({ entryId: id(n), displayName });

const ROTATING: TournamentRotatingView = {
  divisionId: DIVISION,
  rounds: 3,
  roundsPaired: 1,
  courts: null,
  nextRoundReady: false,
  complete: false,
  schedule: [
    {
      round: 1,
      games: [
        {
          matchId: id(501),
          slot: 0,
          teamA: [ref(1, 'Ana'), ref(2, 'Ben')],
          teamB: [ref(3, 'Cy'), ref(4, 'Dee')],
          status: 'final',
          winnerSide: 'b',
          pointsA: 9,
          pointsB: 22,
          courtLabel: null,
        },
      ],
      sitOut: [ref(5, 'Eve')],
    },
  ],
  rows: [
    {
      entryId: id(3),
      displayName: 'Cy',
      rank: 1,
      played: 1,
      won: 1,
      pointDifference: 13,
      sitOuts: 0,
      withdrawn: false,
    },
    {
      entryId: id(1),
      displayName: 'Ana',
      rank: 3,
      played: 1,
      won: 0,
      pointDifference: -13,
      sitOuts: 0,
      withdrawn: true,
    },
  ],
};

const SWISS: TournamentSwissView = {
  divisionId: DIVISION,
  rounds: 3,
  roundsPaired: 3,
  byeScore: 1,
  tiebreaks: ['buchholz'],
  nextRoundReady: false,
  complete: true,
  byes: [],
  rows: [
    {
      entryId: id(1),
      displayName: 'Ana',
      rank: 1,
      score: 3,
      played: 3,
      won: 3,
      lost: 0,
      byes: 0,
      buchholz: 4,
      medianBuchholz: 2,
      sonnebornBerger: 4,
      decidedBy: null,
      withdrawn: false,
    },
  ],
};

afterEach(() => {
  mockStore.value = null;
  for (const fn of Object.values(mockTournaments)) fn.mockReset();
});

describe('PairedRoundsView', () => {
  it('draws a rotating division’s games of four, who sat out, and the individual lines', async () => {
    mockTournaments.divisionRotating.mockResolvedValue(ROTATING);
    await render(
      <ThemeProvider>
        <PairedRoundsView
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          format="rotating_partners"
          copy={TOURNAMENT_COPY.en}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`rotating-${DIVISION}`)).toBeTruthy();
    });
    expect(screen.getByTestId(`rotating-game-${id(501)}`)).toHaveTextContent(
      'Ana and Ben v Cy and Dee · 9–22',
    );
    expect(screen.getByText('Sitting out: Eve')).toBeTruthy();
    expect(screen.getByTestId(`rotating-row-${id(3)}`)).toHaveTextContent(
      '1. Cy · won 1 of 1 · +13',
    );
    expect(screen.getByTestId(`rotating-row-${id(1)}`)).toHaveTextContent(
      '3. Ana · won 0 of 1 · -13 (withdrawn)',
    );
    expect(mockTournaments.divisionRotating).toHaveBeenCalledWith(TOURNAMENT, DIVISION);
  });

  it('speaks Spanish', async () => {
    mockTournaments.divisionRotating.mockResolvedValue(ROTATING);
    await render(
      <ThemeProvider>
        <PairedRoundsView
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          format="rotating_partners"
          copy={TOURNAMENT_COPY.es}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Descansan: Eve')).toBeTruthy();
    });
    expect(screen.getByTestId(`rotating-game-${id(501)}`)).toHaveTextContent(
      /^Ana y Ben contra Cy y Dee/u,
    );
  });

  it('draws Swiss standings, and says when they could not be read', async () => {
    mockTournaments.divisionSwiss.mockResolvedValueOnce(SWISS);
    const view = await render(
      <ThemeProvider>
        <PairedRoundsView
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          format="swiss"
          copy={TOURNAMENT_COPY.en}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`swiss-row-${id(1)}`)).toHaveTextContent(
        '1. Ana · 3 points · Buchholz 4',
      );
    });
    expect(screen.getByText(TOURNAMENT_COPY.en.roundsComplete)).toBeTruthy();
    await view.unmount();

    mockTournaments.divisionSwiss.mockRejectedValueOnce(new Error('down'));
    await render(
      <ThemeProvider>
        <PairedRoundsView
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          format="swiss"
          copy={TOURNAMENT_COPY.en}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`paired-failed-${DIVISION}`)).toBeTruthy();
    });
  });
});

/* ---------------------------------------------------------- "Your scores" */

const matchIn = (
  matchId: string,
  divisionId: string,
  extra: Partial<TournamentMatchDetailView> = {},
): TournamentMatchDetailView => ({
  id: matchId,
  tournamentId: TOURNAMENT,
  divisionId,
  divisionName: 'Mixer',
  stageId: id(430),
  stageKind: 'rotating_partners',
  pool: null,
  round: 1,
  slot: 0,
  thirdPlace: false,
  entryA: { id: id(1), displayName: 'Ana' },
  entryB: { id: id(3), displayName: 'Cy' },
  status: 'scheduled',
  winnerEntry: null,
  outcome: null,
  games: [],
  courtLabel: null,
  scheduledAt: null,
  scheduleVersion: 0,
  confirmDueAt: null,
  reportedBySide: null,
  rulingRequired: false,
  latestResult: null,
  viewer: {
    side: 'a',
    staffRole: null,
    canReport: true,
    canConfirm: false,
    canDispute: false,
    canRule: false,
    canCorrect: false,
    canSchedule: false,
    canCall: false,
    canStart: false,
  },
  ...extra,
});

describe('Your scores on a division card', () => {
  it('offers only this division’s matches, naming both partners of a game of four', async () => {
    mockTournaments.myMatches.mockResolvedValue([
      matchIn(id(601), DIVISION, {
        partners: { a: { id: id(2), displayName: 'Ben' }, b: { id: id(4), displayName: 'Dee' } },
      }),
      matchIn(id(602), OTHER_DIVISION),
    ]);
    await render(
      <ThemeProvider>
        <OfflineScores
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          copy={TOURNAMENT_COPY.en}
          now={() => new Date('2027-02-06T12:30:00.000Z')}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`offline-${id(601)}`)).toBeTruthy();
    });
    expect(screen.queryByTestId(`offline-${id(602)}`)).toBeNull();
    expect(screen.getByText('Ana & Ben · Cy & Dee')).toBeTruthy();
    expect(screen.getByTestId(`offline-scores-${DIVISION}`)).toBeTruthy();
  });
});
