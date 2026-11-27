/**
 * A circuit stop played in a venue-league week (`TRN-3`, `RST-6`; TASK-248b,
 * PRD §12 q1424, q1426): the wire of the week a stop names, and the pure check
 * the scheduler asks — a match of the stop is on a court the week booked and
 * inside its window, by the same court reading as every schedule check
 * (`courtKey`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX,
  TournamentCircuitLeagueWeekViewSchema,
  TournamentCircuitStopViewSchema,
  TournamentCircuitStopWeekInputSchema,
  leagueWeekProblems,
  type LeagueWeekBooking,
} from '../src/index.js';

const START = Date.parse('2027-03-03T18:00:00.000Z');
const WEEK: LeagueWeekBooking = {
  week: 3,
  courts: ['Court 1', 'Court 2'],
  startMs: START,
  endMs: START + 3 * 60 * 60_000,
};

describe('leagueWeekProblems (q1426)', () => {
  it('accepts a match on a booked court inside the window, reading courts as every check does', () => {
    expect(
      leagueWeekProblems(
        [
          { matchId: 'm1', startMs: START, minutes: 60, court: ' court 1 ' },
          // Ends exactly as the booking does: half-open, so it fits.
          { matchId: 'm2', startMs: START + 120 * 60_000, minutes: 60, court: 'COURT 2' },
        ],
        WEEK,
      ),
    ).toEqual([]);
  });

  it('names a court the week did not book and a match outside the window', () => {
    expect(
      leagueWeekProblems(
        [
          { matchId: 'court', startMs: START, minutes: 60, court: 'Court 3' },
          { matchId: 'early', startMs: START - 60_000, minutes: 30, court: 'Court 1' },
          { matchId: 'late', startMs: START + 150 * 60_000, minutes: 45, court: 'Court 2' },
          // No court yet: the time alone is checked.
          { matchId: 'open', startMs: START + 30 * 60_000, minutes: 30, court: null },
        ],
        WEEK,
      ),
    ).toEqual([
      { kind: 'league_week_court', matchId: 'court', week: 3 },
      { kind: 'league_week_window', matchId: 'early', week: 3 },
      { kind: 'league_week_window', matchId: 'late', week: 3 },
    ]);
  });

  it('refuses every court of a week that booked none', () => {
    expect(
      leagueWeekProblems([{ matchId: 'm', startMs: START, minutes: 30, court: 'Court 1' }], {
        ...WEEK,
        courts: [],
      }),
    ).toEqual([{ kind: 'league_week_court', matchId: 'm', week: 3 }]);
  });

  it('flags the window exactly when a match leaves it (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -400, max: 400 }),
        fc.integer({ min: 1, max: 240 }),
        (offsetMinutes, minutes) => {
          const startMs = START + offsetMinutes * 60_000;
          const problems = leagueWeekProblems(
            [{ matchId: 'm', startMs, minutes, court: 'Court 1' }],
            WEEK,
          );
          const inside = startMs >= WEEK.startMs && startMs + minutes * 60_000 <= WEEK.endMs;
          expect(problems.some((p) => p.kind === 'league_week_window')).toBe(!inside);
          expect(problems.some((p) => p.kind === 'league_week_court')).toBe(false);
        },
      ),
    );
  });
});

describe('the league-week wire (q1426)', () => {
  it('takes a week or null, and nothing else', () => {
    expect(TournamentCircuitStopWeekInputSchema.parse({ week: 2 })).toEqual({ week: 2 });
    expect(TournamentCircuitStopWeekInputSchema.parse({ week: null })).toEqual({ week: null });
    for (const bad of [
      { week: 0 },
      { week: 1.5 },
      { week: TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX + 1 },
      {},
      { week: 2, courts: [] },
    ]) {
      expect(TournamentCircuitStopWeekInputSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('keeps a stop without a week parseable as before, and carries one when named', () => {
    const stop = {
      id: '00000000-0000-4000-8000-000000000001',
      tournamentId: '00000000-0000-4000-8000-000000000002',
      divisionId: '00000000-0000-4000-8000-000000000003',
      tournamentTitle: 'Spring Open',
      divisionName: 'Open',
      format: 'round_robin',
      startsAt: '2027-03-03T18:00:00.000Z',
      tournamentStatus: 'published',
      scored: false,
    };
    expect(TournamentCircuitStopViewSchema.parse(stop)).toEqual(stop);
    expect(TournamentCircuitStopViewSchema.parse({ ...stop, leagueWeek: 3 }).leagueWeek).toBe(3);
    expect(TournamentCircuitStopViewSchema.safeParse({ ...stop, leagueWeek: null }).success).toBe(
      false,
    );
  });

  it('answers a week with or without its booking', () => {
    const base = {
      stopId: '00000000-0000-4000-8000-000000000001',
      venueLeagueId: '00000000-0000-4000-8000-000000000004',
      week: 3,
    };
    expect(
      TournamentCircuitLeagueWeekViewSchema.safeParse({ ...base, booking: null }).success,
    ).toBe(true);
    expect(
      TournamentCircuitLeagueWeekViewSchema.safeParse({
        ...base,
        booking: {
          courts: ['Court 1'],
          startsAt: '2027-03-03T18:00:00.000Z',
          endsAt: '2027-03-03T21:00:00.000Z',
        },
      }).success,
    ).toBe(true);
  });
});
