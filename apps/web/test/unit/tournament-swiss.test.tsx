/**
 * TASK-248 · `TRN-3` (q1396): a Swiss division on the tournament page.
 *
 * - The standings are drawn as the API answered them: score, then the
 *   division's tie-breaks in its own order, each row saying what decided it,
 *   in English and Spanish.
 * - The organizer sees **Pair round N** only while the next round may be
 *   paired, and the press submits the division it was drawn for; while a match
 *   is open a sentence says why it waits; a visitor never sees the press.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TournamentSwissView } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { pairSwissRound } = vi.hoisted(() => ({ pairSwissRound: vi.fn() }));
vi.mock('@/actions/tournament.actions', () => ({ pairSwissRound }));

const { SwissStandings } = await import('@/components/tournaments/swiss-standings');

afterEach(() => {
  cleanup();
  pairSwissRound.mockReset();
});

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000210';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000220';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000000231';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000000232';

const VIEW: TournamentSwissView = {
  divisionId: DIVISION,
  rounds: 3,
  roundsPaired: 1,
  byeScore: 1,
  tiebreaks: ['median_buchholz', 'sonneborn_berger'],
  nextRoundReady: true,
  complete: false,
  byes: [],
  rows: [
    {
      entryId: ENTRY_A,
      displayName: 'Ana',
      rank: 1,
      score: 1,
      played: 1,
      won: 1,
      lost: 0,
      byes: 0,
      buchholz: 0,
      medianBuchholz: 0,
      sonnebornBerger: 0,
      decidedBy: null,
      withdrawn: false,
    },
    {
      entryId: ENTRY_B,
      displayName: 'Ben',
      rank: 2,
      score: 0,
      played: 1,
      won: 0,
      lost: 1,
      byes: 0,
      buchholz: 1,
      medianBuchholz: 1,
      sonnebornBerger: 0,
      decidedBy: 'score',
      withdrawn: true,
    },
  ],
};

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const props = (swiss: TournamentSwissView | null, canPair: boolean) => ({
  csrf: 'csrf-token',
  tournamentId: TOURNAMENT,
  divisionId: DIVISION,
  divisionName: 'Open',
  swiss,
  canPair,
});

describe('SwissStandings', () => {
  it('draws the score and the division’s tie-breaks in its own order', () => {
    render(withIntl(<SwissStandings {...props(VIEW, false)} />));
    const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers).toEqual([
      'Rank',
      'Entry',
      'Score',
      'Played',
      'Median-Buchholz',
      'Sonneborn-Berger',
    ]);
    expect(screen.getAllByTestId('swiss-row')).toHaveLength(2);
    expect(screen.getByText('by score')).toBeTruthy();
    expect(screen.getByText(/withdrawn/u)).toBeTruthy();
    expect(screen.getByTestId('swiss-rounds').textContent).toContain('Round 1 of 3 paired');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('speaks Spanish', () => {
    render(withIntl(<SwissStandings {...props(VIEW, false)} />, 'es'));
    expect(screen.getByText('Buchholz mediano')).toBeTruthy();
    expect(screen.getByText('por puntos')).toBeTruthy();
  });

  it('offers the organizer the next round and submits the division it was drawn for', async () => {
    pairSwissRound.mockResolvedValue({ ok: true, data: null });
    render(withIntl(<SwissStandings {...props(VIEW, true)} />));
    fireEvent.click(screen.getByRole('button', { name: 'Pair round 2' }));
    await waitFor(() => {
      expect(pairSwissRound).toHaveBeenCalledTimes(1);
    });
    const sent = pairSwissRound.mock.calls[0]?.[1] as FormData;
    expect(sent.get('tournamentId')).toBe(TOURNAMENT);
    expect(sent.get('divisionId')).toBe(DIVISION);
  });

  it('says why the next round waits, and draws nothing unreadable', () => {
    render(withIntl(<SwissStandings {...props({ ...VIEW, nextRoundReady: false }, true)} />));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/once every match of this round is final/u)).toBeTruthy();
    cleanup();
    render(withIntl(<SwissStandings {...props(null, true)} />));
    expect(screen.getByText(/could not be read/u)).toBeTruthy();
  });
});
