/**
 * TASK-245b · `TRN-3`, `TRN-10` (q1440–q1443): table tennis team ties on the
 * tournament page.
 *
 * - The tie is drawn from the API's view: each rubber in the system's order
 *   with its winner and score, the one to play next, and the rubbers the clinch
 *   left unplayed (en and es).
 * - Only the next rubber gets a form, and only while the viewer may record it;
 *   the form carries the rubber's index and reads its games like a match's.
 * - Every refusal and box the tie adds is worded in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TEAM_RUBBER_STATUSES,
  TEAM_TIE_SYSTEM_KEYS,
  teamTieRubbersOf,
  type TournamentTieView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { scoreReportOf } from '@/lib/tournament-scoring';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { recordTieRubber } = vi.hoisted(() => ({ recordTieRubber: vi.fn() }));
vi.mock('@/actions/tournament.actions', () => ({ recordTieRubber }));

const { TeamTieCard } = await import('@/components/tournaments/team-tie-card');
const { TOURNAMENT_REFUSALS } = await import('@/components/tournaments/tournament-form-error');

afterEach(() => {
  cleanup();
});

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000245b10';
const MATCH = '0193a7c2-5d1e-4b3f-8a9c-000000245b20';
const ENTRY_A = '0193a7c2-5d1e-4b3f-8a9c-000000245b31';
const ENTRY_B = '0193a7c2-5d1e-4b3f-8a9c-000000245b32';

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const GAMES = [
  { a: 11, b: 5 },
  { a: 11, b: 7 },
  { a: 11, b: 9 },
];

/** A Swaythling tie after `winners`, the rest as the API would mark them. */
function tieAfter(
  winners: readonly ('a' | 'b')[],
  statuses: readonly TournamentTieView['rubbers'][number]['status'][],
  extra: Partial<TournamentTieView> = {},
): TournamentTieView {
  return {
    matchId: MATCH,
    divisionId: MATCH,
    system: 'swaythling',
    stopOnClinch: true,
    sides: {
      a: { id: ENTRY_A, displayName: 'Paddlers' },
      b: { id: ENTRY_B, displayName: 'Spinners' },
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

describe('the team tie card (q1442)', () => {
  it('draws each rubber, and a form for the next one only', () => {
    render(
      withIntl(
        <TeamTieCard
          csrf="token"
          tournamentId={TOURNAMENT}
          gameBoxes={5}
          tie={tieAfter(['a', 'b'], ['played', 'played', 'next'])}
        />,
      ),
    );
    const rows = screen.getAllByTestId('team-tie-rubber');
    expect(rows.map((row) => row.dataset['status'])).toEqual([
      'played',
      'played',
      'next',
      'pending',
      'pending',
    ]);
    expect(rows[0]?.textContent).toContain('Won by Paddlers (11–5, 11–7, 11–9)');
    expect(screen.getByTestId('team-tie-state').textContent).toBe('Paddlers 1 – 1 Spinners');
    const form = screen.getByRole('form', { name: 'Record rubber 3' });
    const data = new FormData(form as HTMLFormElement);
    expect(data.get('rubber')).toBe('2');
    expect(data.get('matchId')).toBe(MATCH);
    // The boxes are a match's: the same reader turns them into the rubber's report.
    data.set('games.0.a', '11');
    data.set('games.0.b', '3');
    expect(scoreReportOf(data)).toEqual({
      ok: true,
      report: { outcome: 'played', games: [{ a: 11, b: 3 }], winner: null },
    });
  });

  it('says who won once the tie is clinched and offers nothing more (es)', () => {
    render(
      withIntl(
        <TeamTieCard
          csrf="token"
          tournamentId={TOURNAMENT}
          gameBoxes={5}
          tie={tieAfter(
            ['a', 'b', 'a', 'a'],
            ['played', 'played', 'played', 'played', 'not_played'],
            { winner: 'a', complete: true, canRecord: false },
          )}
        />,
        'es',
      ),
    );
    expect(screen.getByTestId('team-tie-state').textContent).toBe(
      'Paddlers ganó la eliminatoria 3–1.',
    );
    expect(screen.getAllByTestId('team-tie-rubber')[4]?.textContent).toContain(
      'No se juega: la eliminatoria ya estaba ganada',
    );
    expect(screen.queryByTestId('team-tie-form')).toBeNull();
  });
});

describe('the copy the tie adds', () => {
  it('words every system, status, refusal and box in both languages', () => {
    expect(TOURNAMENT_REFUSALS).toEqual(
      expect.arrayContaining(['not_team_tie', 'tie_rubber_refused']),
    );
    for (const messages of [en, es]) {
      const tournaments = messages.tournaments as unknown as {
        teamTie: { system: Record<string, string>; status: Record<string, string> };
        division: { teamTieSystems: Record<string, string> };
        refusal: Record<string, string>;
        fieldErrors: Record<string, string>;
      };
      for (const system of TEAM_TIE_SYSTEM_KEYS) {
        expect(tournaments.teamTie.system[system], system).toMatch(/\S/u);
        expect(tournaments.division.teamTieSystems[system], system).toMatch(/\S/u);
      }
      for (const status of TEAM_RUBBER_STATUSES) {
        expect(tournaments.teamTie.status[status], status).toMatch(/\S/u);
      }
      expect(tournaments.refusal['not_team_tie']).toMatch(/\S/u);
      expect(tournaments.refusal['tie_rubber_refused']).toMatch(/\S/u);
      expect(tournaments.fieldErrors['teamTieSystem']).toMatch(/\S/u);
    }
  });
});
