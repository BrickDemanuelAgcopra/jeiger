/**
 * TASK-247 · `TRN-3`, `TRN-10` (q1387–q1394): golf and bowling on the
 * tournament page.
 *
 * - A card form is read into the API's body: holes or games by position (empty
 *   = not entered), each player's entered Handicap Index with its source and
 *   date, or a bowling average; a box that is not a number is named.
 * - The leaderboard draws each golf competition (net with its allowance, to
 *   par, the countback that separated a tie) and the bowling handicap table and
 *   stepladder, in English and Spanish.
 * - The card form renders a box per hole and per player and submits the card
 *   it was drawn for.
 * - The ruleset rows say a golf and a bowling snapshot's own numbers.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOWLING_USBC_2026_PRESET,
  GOLF_WHS_2024_PRESET,
  type TournamentLeaderboardView,
  type TournamentScorecardsView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { scorecardInputOf, toParText } from '@/lib/tournament-scorecards';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { recordScorecard } = vi.hoisted(() => ({ recordScorecard: vi.fn() }));
vi.mock('@/actions/tournament.actions', () => ({ recordScorecard }));

const { AggregateLeaderboard } = await import('@/components/tournaments/aggregate-leaderboard');
const { ScorecardPanel } = await import('@/components/tournaments/scorecard-controls');
const { RulesetSummary } = await import('@/components/tournaments/ruleset-summary');

afterEach(() => {
  cleanup();
  recordScorecard.mockReset();
});

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000110';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000120';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000131';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000132';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

describe('reading a card form', () => {
  it('reads a golf card: holes by position, the entered index with its source and date', () => {
    const read = scorecardInputOf(
      formOf({
        sport: 'golf',
        slots: '3',
        players: '1',
        version: '2',
        'score-0': '5',
        'score-1': '',
        'score-2': '0',
        'index-0': '-1.5',
        'source-0': 'GHIN',
        'date-0': '2027-03-01',
      }),
    );
    expect(read).toEqual({
      ok: true,
      input: {
        sport: 'golf',
        scores: [5, null, 0],
        players: [{ handicapIndex: -1.5, source: 'GHIN', date: '2027-03-01' }],
        version: 2,
      },
    });
  });

  it('reads a bowling card and names the boxes that are wrong', () => {
    expect(
      scorecardInputOf(
        formOf({
          sport: 'bowling',
          slots: '3',
          players: '1',
          version: '0',
          'score-0': '200',
          'score-1': '190',
          'average-0': '',
          'averageGames-0': '0',
        }),
      ),
    ).toEqual({
      ok: true,
      input: {
        sport: 'bowling',
        scores: [200, 190, null],
        players: [{ average: null, averageGames: 0 }],
        version: 0,
      },
    });
    const wrong = scorecardInputOf(
      formOf({
        sport: 'bowling',
        slots: '2',
        players: '1',
        'score-0': 'two hundred',
        'score-1': '301',
        'average-0': '180',
        'averageGames-0': '30',
      }),
    );
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.paths).toEqual(expect.arrayContaining(['score-0', 'score-1']));
  });

  it('writes to par the way golfers do', () => {
    expect([toParText(0), toParText(3), toParText(-2), toParText(null)]).toEqual([
      'E',
      '+3',
      '−2',
      '–',
    ]);
  });
});

const GOLF_BOARD: TournamentLeaderboardView = {
  divisionId: DIVISION,
  sport: 'golf',
  golf: {
    course: {
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: 71.4,
      slopeRating: 128,
      par: 72,
      holes: [],
    },
    competitions: [
      {
        competition: 'stroke_net',
        lowerIsBetter: true,
        allowancePercent: 95,
        rows: [
          {
            entryId: ENTRY_A,
            displayName: 'Ana',
            position: 1,
            total: 72,
            toPar: 0,
            rounds: [{ round: 1, thru: 18, gross: 85, playingHandicap: 13, value: 72 }],
            countback: 6,
          },
          {
            entryId: ENTRY_B,
            displayName: 'Ben',
            position: null,
            total: null,
            toPar: null,
            rounds: [{ round: 1, thru: 9, gross: null, playingHandicap: 21, value: null }],
            countback: null,
          },
        ],
      },
    ],
  },
  bowling: null,
};

const BOWLING_BOARD: TournamentLeaderboardView = {
  divisionId: DIVISION,
  sport: 'bowling',
  golf: null,
  bowling: {
    scoring: 'handicap',
    rows: [
      {
        entryId: ENTRY_A,
        displayName: 'Ana',
        position: 1,
        scratch: 690,
        handicap: 54,
        total: 744,
        gamesBowled: 3,
        handicapPerGame: 18,
      },
    ],
    stepladder: {
      finalists: [
        { seed: 1, entryId: ENTRY_A, displayName: 'Ana', handicap: 18 },
        { seed: 2, entryId: ENTRY_B, displayName: 'Ben', handicap: 36 },
      ],
      games: [{ step: 1, a: 2, b: 1, aPins: 210, bPins: 220, winner: 'a' }],
      next: null,
      champion: 2,
      version: 1,
    },
  },
};

describe('the leaderboard', () => {
  it('draws the net board with its allowance, to par and the countback', () => {
    render(withIntl(<AggregateLeaderboard divisionName="Open" leaderboard={GOLF_BOARD} />));
    const board = screen.getByTestId('leaderboard-competition');
    expect(board.dataset['competition']).toBe('stroke_net');
    expect(within(board).getByText('Net · 95% allowance')).toBeDefined();
    const [first, second] = within(board).getAllByTestId('leaderboard-row');
    expect(first?.textContent).toContain('Ana');
    expect(first?.textContent).toContain('Ahead on the last 6 holes');
    expect(first?.textContent).toContain('E');
    expect(second?.textContent).toContain('–');
    expect(screen.getByTestId('leaderboard-course').textContent).toContain('par 72');
  });

  it('draws the bowling handicap and the stepladder, in Spanish too', () => {
    render(
      withIntl(<AggregateLeaderboard divisionName="Open" leaderboard={BOWLING_BOARD} />, 'es'),
    );
    expect(screen.getByText('18 por partida')).toBeDefined();
    expect(screen.getByTestId('stepladder-champion').textContent).toBe('Campeón: Ben');
  });
});

describe('entering a card', () => {
  const CARDS: TournamentScorecardsView = {
    divisionId: DIVISION,
    sport: 'golf',
    rounds: 1,
    slots: 18,
    players: 1,
    cards: [
      {
        id: null,
        entryId: ENTRY_A,
        displayName: 'Ana',
        round: 1,
        startsAt: '2027-03-06T13:00:00.000Z',
        startHole: 10,
        group: 1,
        squad: null,
        lane: null,
        scores: [],
        golfPlayers: [],
        bowlingPlayers: [],
        version: 0,
        recordedAt: null,
        canRecord: true,
      },
      {
        id: null,
        entryId: ENTRY_B,
        displayName: 'Ben',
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
        canRecord: false,
      },
    ],
  };

  it('offers only the cards the viewer may record, a box per hole, and submits that card', async () => {
    recordScorecard.mockResolvedValue({ ok: true, data: null });
    render(
      withIntl(<ScorecardPanel csrf="c" tournamentId={TOURNAMENT} cards={CARDS} timezone="UTC" />),
    );
    const forms = screen.getAllByTestId('scorecard-form');
    expect(forms).toHaveLength(1);
    const form = forms[0] as HTMLFormElement;
    expect(within(form).getByText(/on hole 10/u)).toBeDefined();
    expect(within(form).getAllByLabelText(/^Hole \d+$/u)).toHaveLength(18);
    fireEvent.change(within(form).getByLabelText('Hole 1'), { target: { value: '4' } });
    fireEvent.change(within(form).getByLabelText('Handicap Index'), { target: { value: '12.4' } });
    fireEvent.submit(form);
    await waitFor(() => {
      expect(recordScorecard).toHaveBeenCalledTimes(1);
    });
    const sent = recordScorecard.mock.calls[0]?.[1] as FormData;
    expect(sent.get('entryId')).toBe(ENTRY_A);
    expect(sent.get('score-0')).toBe('4');
    expect(sent.get('index-0')).toBe('12.4');
    expect(sent.get('version')).toBe('0');
  });
});

describe('the rules a golf and a bowling snapshot say', () => {
  it('says the allowances and that the index is entered', () => {
    render(withIntl(<RulesetSummary rules={GOLF_WHS_2024_PRESET} />));
    expect(screen.getByText('Net 95% · Stableford 95%')).toBeDefined();
    expect(screen.getByText(/JEIGER never issues one/u)).toBeDefined();
    expect(screen.getByText('Countback on the last 9, 6, 3, 1 holes')).toBeDefined();
  });

  it('says the handicap formula and the stepladder', () => {
    render(withIntl(<RulesetSummary rules={BOWLING_USBC_2026_PRESET} />));
    expect(screen.getByText('Handicap: 90% of 220 minus the average')).toBeDefined();
    expect(screen.getByText('Stepladder of the top 5')).toBeDefined();
  });
});
