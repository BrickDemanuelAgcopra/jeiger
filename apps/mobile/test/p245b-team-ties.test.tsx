/**
 * Table tennis team ties on the phone, TASK-245b (`TRN-7`, `TRN-10`, PRD §12
 * q1440–q1443): a team division's own matches show their ties — each rubber in
 * the system's order with its winner and games, the next one, those a clinch
 * left unplayed — in English and Spanish; the next rubber's games are typed and
 * sent, the tie the API answers replaces the one drawn, and a refusal keeps the
 * boxes and says why.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  TABLE_TENNIS_ITTF_2026_PRESET,
  teamTieRubbersOf,
  type ErrorEnvelope,
  type TournamentTieView,
} from '@jeiger/contracts';

import { TeamTies } from '@/components/tournaments/TeamTies';
import { ApiError } from '@/lib/api/client';
import { TOURNAMENT_COPY } from '@/lib/tournament-copy';
import { tieGameBoxes, tieRubberInputOf, tieRubberLine, tieSentence } from '@/lib/tournament-tie';

const mockTournaments = {
  myMatches: jest.fn(),
  teamTie: jest.fn(),
  recordTieRubber: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  myMatches: (...a: unknown[]) => mockTournaments.myMatches(...a),
  teamTie: (...a: unknown[]) => mockTournaments.teamTie(...a),
  recordTieRubber: (...a: unknown[]) => mockTournaments.recordTieRubber(...a),
}));

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000245b10';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000245b20';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000245b30';
const GAMES = [
  { a: 11, b: 5 },
  { a: 11, b: 7 },
  { a: 11, b: 9 },
];

function tieAfter(
  winners: readonly ('a' | 'b')[],
  statuses: readonly TournamentTieView['rubbers'][number]['status'][],
  extra: Partial<TournamentTieView> = {},
): TournamentTieView {
  return {
    matchId: MATCH,
    divisionId: DIVISION,
    system: 'swaythling',
    stopOnClinch: true,
    sides: {
      a: { id: '0193a7c2-5d1e-4b3f-8a9c-000000245b41', displayName: 'Paddlers' },
      b: { id: '0193a7c2-5d1e-4b3f-8a9c-000000245b42', displayName: 'Spinners' },
    },
    rubbers: teamTieRubbersOf('swaythling').map((rubber, index) => ({
      index,
      kind: rubber.kind,
      a: rubber.a,
      b: rubber.b,
      status: statuses[index] ?? 'pending',
      outcome: winners[index] === undefined ? null : 'played',
      games: winners[index] === undefined ? [] : GAMES,
      winnerSide: winners[index] ?? null,
      recordedAt: null,
    })),
    won: {
      a: winners.filter((side) => side === 'a').length,
      b: winners.filter((side) => side === 'b').length,
    },
    needed: 3,
    winner: null,
    complete: false,
    canRecord: true,
    ...extra,
  };
}

const OPEN = tieAfter(['a', 'b'], ['played', 'played', 'next']);
const WON = tieAfter(['a', 'b', 'a', 'a'], ['played', 'played', 'played', 'played', 'not_played'], {
  winner: 'a',
  complete: true,
  canRecord: false,
});

beforeEach(() => {
  for (const mock of Object.values(mockTournaments)) mock.mockReset();
});

describe('a team tie’s words and boxes (q1442)', () => {
  it('says how the tie stands and each rubber, in both languages', () => {
    expect(tieSentence(OPEN, TOURNAMENT_COPY.en)).toBe('Paddlers 1 – 1 Spinners');
    expect(tieSentence(WON, TOURNAMENT_COPY.es)).toBe('Paddlers ganó la eliminatoria 3–1.');
    const first = OPEN.rubbers[0];
    const last = WON.rubbers[4];
    if (first === undefined || last === undefined) throw new Error('five rubbers');
    expect(tieRubberLine(OPEN, first, TOURNAMENT_COPY.en)).toBe(
      '1. A v X · Singles · Won by Paddlers (11–5, 11–7, 11–9)',
    );
    expect(tieRubberLine(WON, last, TOURNAMENT_COPY.en)).toBe(
      '5. B v X · Singles · Not played: the tie was already won',
    );
  });

  it('reads the typed games, skipping empty pairs and refusing a half-filled one', () => {
    expect(
      tieRubberInputOf(2, [
        { a: '11', b: '4' },
        { a: '', b: '' },
        { a: '12', b: '10' },
      ]),
    ).toEqual({
      rubber: 2,
      outcome: 'played',
      games: [
        { a: 11, b: 4 },
        { a: 12, b: 10 },
      ],
      winner: null,
    });
    expect(tieRubberInputOf(2, [{ a: '11', b: '' }])).toBeNull();
    expect(tieRubberInputOf(2, [{ a: '', b: '' }])).toBeNull();
    expect(tieRubberInputOf(2, [{ a: 'x', b: '3' }])).toBeNull();
  });

  it('draws as many game boxes as the frozen ruleset’s longest match', () => {
    expect(tieGameBoxes(TABLE_TENNIS_ITTF_2026_PRESET)).toBe(5);
    expect(tieGameBoxes(null)).toBe(5);
  });
});

describe('recording a rubber on the phone (q1441)', () => {
  async function drawn(tie: TournamentTieView): Promise<{ unmount: () => Promise<void> }> {
    mockTournaments.myMatches.mockResolvedValue([{ id: MATCH, divisionId: DIVISION }]);
    mockTournaments.teamTie.mockResolvedValue(tie);
    const view = await render(
      <ThemeProvider>
        <TeamTies
          tournamentId={TOURNAMENT}
          divisionId={DIVISION}
          gameBoxes={5}
          copy={TOURNAMENT_COPY.en}
        />
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId(`team-tie-${MATCH}`)).toBeTruthy();
    });
    return { unmount: async () => view.unmount() };
  }

  it('sends the next rubber and draws the tie the API answered', async () => {
    mockTournaments.recordTieRubber.mockResolvedValue(
      tieAfter(['a', 'b', 'a'], ['played', 'played', 'played', 'next']),
    );
    const { unmount } = await drawn(OPEN);
    const entry = `team-tie-entry-${MATCH}`;
    await fireEvent.changeText(screen.getByTestId(`${entry}-0-a`), '11');
    await fireEvent.changeText(screen.getByTestId(`${entry}-0-b`), '8');
    await fireEvent.press(screen.getByTestId(`${entry}-save`));
    await waitFor(() => {
      expect(mockTournaments.recordTieRubber).toHaveBeenCalledTimes(1);
    });
    expect(mockTournaments.recordTieRubber.mock.calls[0]).toEqual([
      TOURNAMENT,
      MATCH,
      { rubber: 2, outcome: 'played', games: [{ a: 11, b: 8 }], winner: null },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId(`team-tie-state-${MATCH}`)).toHaveTextContent(
        'Paddlers 2 – 1 Spinners',
      );
    });
    // The next form is rubber 4's, its boxes empty.
    expect(screen.getByTestId(`${entry}-save`)).toHaveTextContent('Save rubber 4');
    expect(screen.getByTestId(`${entry}-0-a`).props.value).toBe('');
    await unmount();
  });

  it('keeps the boxes on a refusal and words it', async () => {
    mockTournaments.recordTieRubber.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'The API’s own words.',
        fieldErrors: [],
        details: { reason: 'tie_rubber_refused', problem: 'rubber_after_clinch' },
      } as ErrorEnvelope),
    );
    const { unmount } = await drawn(OPEN);
    const entry = `team-tie-entry-${MATCH}`;
    await fireEvent.changeText(screen.getByTestId(`${entry}-0-a`), '11');
    await fireEvent.changeText(screen.getByTestId(`${entry}-0-b`), '8');
    await fireEvent.press(screen.getByTestId(`${entry}-save`));
    await waitFor(() => {
      expect(screen.getByTestId(`${entry}-problem`)).toHaveTextContent(
        TOURNAMENT_COPY.en.refusal.tie_rubber_refused,
      );
    });
    expect(screen.getByTestId(`${entry}-0-a`).props.value).toBe('11');
    await unmount();
  });

  it('offers no form once the tie is won', async () => {
    const { unmount } = await drawn(WON);
    expect(screen.queryByTestId(`team-tie-entry-${MATCH}`)).toBeNull();
    expect(screen.getByTestId(`team-tie-rubber-${MATCH}-4`)).toHaveTextContent(
      /Not played: the tie was already won$/u,
    );
    await unmount();
  });
});
