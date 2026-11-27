/**
 * TASK-247b · `TRN-10` (q1408–q1411): golf match play and summed bowling teams
 * on the tournament page.
 *
 * - A golf match card form is read into the API's body: each side's players
 *   with the entered index, source and date, strokes per hole cut to the
 *   furthest hole anybody entered; a box that is not a number is named.
 * - The card is drawn with each player's strokes and each hole's winner, and
 *   the match's state is worded from the API's numbers (en and es).
 * - A summed bowling team's card form draws a box per member per game and
 *   submits every member's series in order.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TournamentGolfMatchCardView, TournamentScorecardsView } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { golfHoleBoxes, golfMatchCardInputOf, golfMatchStateOf } from '@/lib/tournament-golf-match';
import { scorecardInputOf } from '@/lib/tournament-scorecards';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { recordScorecard, recordGolfMatchCard } = vi.hoisted(() => ({
  recordScorecard: vi.fn(),
  recordGolfMatchCard: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => ({ recordScorecard, recordGolfMatchCard }));

const { GolfMatchCard } = await import('@/components/tournaments/golf-match-card');
const { ScorecardPanel } = await import('@/components/tournaments/scorecard-controls');

afterEach(() => {
  cleanup();
});

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000210';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000000220';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000230';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000241';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000242';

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

const PLAYER = { handicapIndex: 10, source: 'GHIN', date: '2027-03-01' };

/** A singles match decided 3&2 (holes 1–3 to Ana, the rest halved). */
const CARD: TournamentGolfMatchCardView = {
  matchId: MATCH,
  divisionId: DIVISION,
  competition: 'singles',
  allowancePercent: 100,
  halvedMatch: 'extra_holes',
  course: {
    name: 'Fixture Links',
    tee: 'Blue',
    courseRating: 72,
    slopeRating: 113,
    par: 72,
    holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
  },
  sides: {
    a: {
      entry: { id: ENTRY_A, displayName: 'Ana' },
      players: [{ ...PLAYER, strokes: 0, holes: Array.from({ length: 16 }, () => 4) }],
    },
    b: {
      entry: { id: ENTRY_B, displayName: 'Ben' },
      players: [
        { ...PLAYER, strokes: 0, holes: [5, 5, 5, ...Array.from({ length: 13 }, () => 4)] },
      ],
    },
  },
  holes: ['a', 'a', 'a', ...Array.from({ length: 13 }, () => 'halved' as const)],
  up: 3,
  thru: 16,
  extraHoles: 0,
  holesWon: { a: 3, b: 0 },
  winner: 'a',
  result: '3&2',
  decidedBy: 'holes',
  version: 2,
  recordedAt: '2027-03-06T15:00:00.000Z',
  canRecord: false,
};

describe('reading a golf match card form (q1408)', () => {
  it('reads each side’s player and cuts the holes to the furthest entered', () => {
    const read = golfMatchCardInputOf(
      formOf({
        players: '1',
        holes: '18',
        version: '1',
        'a-0-index': '12.4',
        'a-0-source': 'GHIN',
        'a-0-date': '2027-03-01',
        'a-0-hole-0': '4',
        'a-0-hole-1': '5',
        'b-0-index': '-1.5',
        'b-0-source': 'NGAP',
        'b-0-date': '2027-02-20',
        'b-0-hole-0': '4',
        'b-0-hole-1': '0',
        'b-0-hole-2': '6',
      }),
    );
    expect(read).toEqual({
      ok: true,
      input: {
        a: [{ handicapIndex: 12.4, source: 'GHIN', date: '2027-03-01', holes: [4, 5, null] }],
        b: [{ handicapIndex: -1.5, source: 'NGAP', date: '2027-02-20', holes: [4, 0, 6] }],
        version: 1,
      },
    });
  });

  it('names a hole box that is not a number, and a missing source', () => {
    const read = golfMatchCardInputOf(
      formOf({
        players: '1',
        holes: '18',
        'a-0-index': '10',
        'a-0-source': 'GHIN',
        'a-0-date': '2027-03-01',
        'a-0-hole-0': 'four',
        'b-0-index': '10',
        'b-0-date': '2027-03-01',
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.paths).toEqual(expect.arrayContaining(['a-0-hole-0', 'b-0-source']));
  });

  it('draws one extra hole box once a round ends all square under extra holes', () => {
    expect(golfHoleBoxes(CARD)).toBe(18);
    const square: TournamentGolfMatchCardView = {
      ...CARD,
      sides: {
        a: {
          ...CARD.sides.a,
          players: [{ ...PLAYER, strokes: 0, holes: Array.from({ length: 18 }, () => 4) }],
        },
        b: {
          ...CARD.sides.b,
          players: [{ ...PLAYER, strokes: 0, holes: Array.from({ length: 18 }, () => 4) }],
        },
      },
      up: 0,
      thru: 18,
      winner: null,
      result: 'AS',
      decidedBy: null,
    };
    expect(golfHoleBoxes(square)).toBe(19);
    expect(golfMatchStateOf(square).key).toBe('halved');
  });
});

describe('the golf match card (q1409)', () => {
  it('words a decided match and draws each hole’s winner, in English and Spanish', () => {
    render(withIntl(<GolfMatchCard csrf="t" tournamentId={TOURNAMENT} card={CARD} />));
    expect(screen.getByTestId('golf-match-state').textContent).toBe('Ana won 3&2.');
    expect(screen.getByText('Ana 1 (gets 0)')).toBeTruthy();
    expect(screen.queryByTestId('golf-match-form')).toBeNull();
    cleanup();
    render(withIntl(<GolfMatchCard csrf="t" tournamentId={TOURNAMENT} card={CARD} />, 'es'));
    expect(screen.getByTestId('golf-match-state').textContent).toBe('Ana ganó 3&2.');
  });

  it('words a match won on an extra hole, and one still going', () => {
    expect(golfMatchStateOf({ ...CARD, decidedBy: 'extra_holes', extraHoles: 2 })).toMatchObject({
      key: 'wonExtra',
      values: { hole: 20 },
    });
    expect(
      golfMatchStateOf({ ...CARD, winner: null, result: null, decidedBy: null, up: -2, thru: 9 }),
    ).toEqual({ key: 'up', side: 'b', values: { up: 2, thru: 9 } });
  });

  it('draws the form, a box per hole per player, while the viewer may record', () => {
    render(
      withIntl(
        <GolfMatchCard
          csrf="t"
          tournamentId={TOURNAMENT}
          card={{ ...CARD, canRecord: true, winner: null, result: null, decidedBy: null }}
        />,
      ),
    );
    const form = screen.getByTestId('golf-match-form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('players')).toBe('1');
    expect(data.get('holes')).toBe('18');
    expect(data.get('a-0-hole-15')).toBe('4');
    expect(data.get('b-0-hole-0')).toBe('5');
    expect(data.get('b-0-hole-16')).toBe('');
  });

  it('draws nothing for a match that keeps no card', () => {
    const { container } = render(
      withIntl(<GolfMatchCard csrf="t" tournamentId={TOURNAMENT} card={undefined} />),
    );
    expect(container.textContent).toBe('');
  });
});

describe('a summed bowling team’s card form (q1411)', () => {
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

  it('draws a box per member per game and reads every member’s series', () => {
    render(
      withIntl(<ScorecardPanel csrf="t" tournamentId={TOURNAMENT} cards={view} timezone="UTC" />),
    );
    expect(screen.getByLabelText('Member 2, game 3')).toBeTruthy();
    const form = screen.getByTestId('scorecard-form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('slots')).toBe('6');
    const fields: Record<string, string> = {};
    for (const [name, value] of data.entries()) fields[name] = String(value);
    const read = scorecardInputOf(
      formOf({
        ...fields,
        'score-0': '200',
        'score-1': '210',
        'score-2': '190',
        'score-3': '150',
        'score-4': '160',
        'score-5': '170',
        'average-0': '180',
        'averageGames-0': '30',
        'average-1': '150',
        'averageGames-1': '30',
      }),
    );
    expect(read).toMatchObject({
      ok: true,
      input: { sport: 'bowling', scores: [200, 210, 190, 150, 160, 170] },
    });
  });
});
