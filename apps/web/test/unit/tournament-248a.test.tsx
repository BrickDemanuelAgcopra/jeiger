/**
 * TASK-248a · `TRN-3`, `TRN-6`, `TRN-7` (q1420, q1423): the rotating-partner
 * panel, the circuit console's readers and the offline-score conflicts.
 *
 * - A rotating division's rounds are drawn as the API answered them — two
 *   partners against two, who sat out, the individual table — in English and
 *   Spanish; the organizer's **Generate round N** submits the division it was
 *   drawn for, and only while the API says the next round may be generated.
 * - The circuit form's boxes are read with the contracts schema the API
 *   applies; a venue league is named by one of its events (an address or id).
 * - A conflict is applied with a reason or dismissed; the pressed button is the
 *   decision sent.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TournamentOfflineScoreView, TournamentRotatingView } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { circuitFormOf, leagueEventIdOf, placesText } from '@/lib/tournament-circuits';
import { sideName } from '@/lib/tournament-scoring';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { generateRotatingRound, resolveOfflineScore } = vi.hoisted(() => ({
  generateRotatingRound: vi.fn(),
  resolveOfflineScore: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => ({ generateRotatingRound, resolveOfflineScore }));

const { RotatingStandings } = await import('@/components/tournaments/rotating-standings');
const { OfflineConflicts } = await import('@/components/tournaments/offline-conflicts');

afterEach(() => {
  cleanup();
  generateRotatingRound.mockReset();
  resolveOfflineScore.mockReset();
});

const id = (n: number): string => `0193a7c2-5d1e-4b3f-8a9c-${String(n).padStart(12, '0')}`;
const TOURNAMENT = id(248);
const DIVISION = id(249);
const ref = (n: number, name: string) => ({ entryId: id(n), displayName: name });

const VIEW: TournamentRotatingView = {
  divisionId: DIVISION,
  rounds: 3,
  roundsPaired: 1,
  courts: null,
  nextRoundReady: true,
  complete: false,
  schedule: [
    {
      round: 1,
      games: [
        {
          matchId: id(301),
          slot: 0,
          teamA: [ref(1, 'Ana'), ref(2, 'Ben')],
          teamB: [ref(3, 'Cy'), ref(4, 'Dee')],
          status: 'final',
          winnerSide: 'a',
          pointsA: 22,
          pointsB: 10,
          courtLabel: null,
        },
      ],
      sitOut: [ref(5, 'Eve')],
    },
  ],
  rows: [
    { ...rowOf(1, 'Ana'), rank: 1, won: 1, pointDifference: 12 },
    { ...rowOf(2, 'Ben'), rank: 2, won: 1, pointDifference: 12 },
    { ...rowOf(3, 'Cy'), rank: 3, pointDifference: -12 },
    { ...rowOf(4, 'Dee'), rank: 4, pointDifference: -12 },
    { ...rowOf(5, 'Eve'), rank: 5, played: 0, sitOuts: 1 },
  ],
};

function rowOf(n: number, name: string) {
  return {
    entryId: id(n),
    displayName: name,
    rank: 1,
    played: 1,
    won: 0,
    pointDifference: 0,
    sitOuts: 0,
    withdrawn: false,
  };
}

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const props = (rotating: TournamentRotatingView | null, canGenerate: boolean) => ({
  csrf: 'csrf-token',
  tournamentId: TOURNAMENT,
  divisionId: DIVISION,
  divisionName: 'Mixer',
  rotating,
  canGenerate,
});

describe('RotatingStandings', () => {
  it('draws each game of four, who sat out, and the individual table', () => {
    render(withIntl(<RotatingStandings {...props(VIEW, false)} />));
    const game = screen.getByTestId('rotating-game').textContent ?? '';
    expect(game).toContain('Ana and Ben v Cy and Dee');
    expect(game).toContain('22–10');
    expect(game).toContain('won by Ana and Ben');
    expect(screen.getByText('Sitting out: Eve')).toBeTruthy();
    expect(screen.getAllByTestId('rotating-row')).toHaveLength(5);
    expect(screen.getAllByText('+12')).toHaveLength(2);
    expect(screen.getAllByText('-12')).toHaveLength(2);
    expect(screen.getByTestId('rotating-rounds').textContent).toContain('Round 1 of 3 generated');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('speaks Spanish', () => {
    render(withIntl(<RotatingStandings {...props(VIEW, false)} />, 'es'));
    expect(screen.getByTestId('rotating-game').textContent).toContain('Ana y Ben contra Cy y Dee');
    expect(screen.getByText('Descansan: Eve')).toBeTruthy();
  });

  it('offers the organizer the next round and submits the division it was drawn for', async () => {
    generateRotatingRound.mockResolvedValue({ ok: true, data: null });
    render(withIntl(<RotatingStandings {...props(VIEW, true)} />));
    fireEvent.click(screen.getByRole('button', { name: 'Generate round 2' }));
    await waitFor(() => {
      expect(generateRotatingRound).toHaveBeenCalledTimes(1);
    });
    const sent = generateRotatingRound.mock.calls[0]?.[1] as FormData;
    expect(sent.get('tournamentId')).toBe(TOURNAMENT);
    expect(sent.get('divisionId')).toBe(DIVISION);
  });

  it('says why the next round waits, and draws nothing unreadable', () => {
    render(withIntl(<RotatingStandings {...props({ ...VIEW, nextRoundReady: false }, true)} />));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/once every game of this round is final/u)).toBeTruthy();
    cleanup();
    render(withIntl(<RotatingStandings {...props(null, true)} />));
    expect(screen.getByText(/could not be read/u)).toBeTruthy();
  });
});

describe('a game of four on the match panel', () => {
  it('names both partners of a side, and one entry on an ordinary match', () => {
    const match = {
      entryA: { id: id(1), displayName: 'Ana' },
      entryB: { id: id(3), displayName: 'Cy' },
      partners: {
        a: { id: id(2), displayName: 'Ben' },
        b: { id: id(4), displayName: 'Dee' },
      },
    } as unknown as Parameters<typeof sideName>[0];
    expect(sideName(match, 'a')).toBe('Ana & Ben');
    expect(sideName(match, 'b')).toBe('Cy & Dee');
    const plain = { ...match, partners: undefined } as unknown as Parameters<typeof sideName>[0];
    expect(sideName(plain, 'a')).toBe('Ana');
  });
});

/* ---------------------------------------------------------- circuit console */

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

describe('circuitFormOf', () => {
  it('reads the points schedule the API takes', () => {
    const read = circuitFormOf(
      formOf({
        name: ' Winter Ladder ',
        description: '',
        places: '100, 70 50;\n40',
        participation: '10',
        bestOf: '',
      }),
    );
    expect(read).toEqual({
      ok: true,
      name: 'Winter Ladder',
      description: null,
      points: { places: [100, 70, 50, 40], participation: 10, bestOf: null },
    });
    if (read.ok) expect(placesText(read.points)).toBe('100, 70, 50, 40');
  });

  it('names every box that is wrong', () => {
    const read = circuitFormOf(
      formOf({ name: '', places: '100, seventy', participation: '-1', bestOf: '53' }),
    );
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect([...read.fields].toSorted()).toEqual(['bestOf', 'name', 'participation', 'places']);
    }
    const empty = circuitFormOf(formOf({ name: 'Ladder', places: '', participation: '0' }));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.fields).toEqual(['places']);
  });
});

describe('leagueEventIdOf', () => {
  it('reads an event id or an address that holds one', () => {
    expect(leagueEventIdOf('')).toBeUndefined();
    expect(leagueEventIdOf(id(7))).toBe(id(7));
    expect(leagueEventIdOf(`https://jeiger.com/events/${id(7)}?tab=league`)).toBe(id(7));
    expect(leagueEventIdOf(`/events/${id(7).toUpperCase()}`)).toBe(id(7));
    expect(leagueEventIdOf('the Tuesday league')).toBeNull();
  });
});

/* ------------------------------------------------------- offline conflicts */

const CONFLICT: TournamentOfflineScoreView = {
  id: id(401),
  clientId: id(402),
  matchId: id(301),
  status: 'conflict',
  conflict: 'stale_version',
  seenResultId: null,
  report: {
    outcome: 'played',
    winner: 'a',
    games: [
      { a: 11, b: 7 },
      { a: 11, b: 9 },
    ],
  },
  recordedAt: '2027-02-06T14:05:00.000Z',
  submittedBy: 'Ana',
  createdAt: '2027-02-06T14:30:00.000Z',
  resolvedAt: null,
};

describe('OfflineConflicts', () => {
  const conflictProps = (conflicts: readonly TournamentOfflineScoreView[] | null) => ({
    csrf: 'csrf-token',
    tournamentId: TOURNAMENT,
    timezone: 'UTC',
    conflicts,
    matchNames: { [id(301)]: 'Round 1, match 1' },
  });

  it('says why each score waits, and sends the decision pressed', async () => {
    resolveOfflineScore.mockResolvedValue({ ok: true, data: null });
    render(withIntl(<OfflineConflicts {...conflictProps([CONFLICT])} />));
    expect(screen.getByText('Another result was reported for this match since.')).toBeTruthy();
    expect(screen.getByText('Games: 11–7, 11–9')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Why this score replaces the match’s result'), {
      target: { value: 'Scorer confirmed the paper sheet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply this score' }));
    await waitFor(() => {
      expect(resolveOfflineScore).toHaveBeenCalledTimes(1);
    });
    const sent = resolveOfflineScore.mock.calls[0]?.[1] as FormData;
    expect(sent.get('decision')).toBe('apply');
    expect(sent.get('scoreId')).toBe(CONFLICT.id);
    expect(sent.get('reason')).toBe('Scorer confirmed the paper sheet');
  });

  it('dismisses, and speaks Spanish', async () => {
    resolveOfflineScore.mockResolvedValue({ ok: true, data: null });
    render(withIntl(<OfflineConflicts {...conflictProps([CONFLICT])} />, 'es'));
    fireEvent.click(screen.getByRole('button', { name: 'Descartarlo' }));
    await waitFor(() => {
      expect(resolveOfflineScore).toHaveBeenCalledTimes(1);
    });
    const sent = resolveOfflineScore.mock.calls[0]?.[1] as FormData | undefined;
    expect(sent?.get('decision')).toBe('dismiss');
  });

  it('says when there is nothing, or nothing could be read', () => {
    render(withIntl(<OfflineConflicts {...conflictProps([])} />));
    expect(screen.getByText('No queued score is waiting for a decision.')).toBeTruthy();
    cleanup();
    render(withIntl(<OfflineConflicts {...conflictProps(null)} />));
    expect(screen.getByText(/could not be read/u)).toBeTruthy();
  });
});
