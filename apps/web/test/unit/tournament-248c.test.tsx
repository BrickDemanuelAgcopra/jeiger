/**
 * TASK-248c · `TRN-3`, `RST-6` (q1426, q1429): the circuit console's league-week
 * picker.
 *
 * - The week box is read with the contracts schema the API applies
 *   (`TournamentCircuitStopWeekInputSchema`); the "No league week" button
 *   clears it.
 * - Each stop of a circuit in a venue league draws the week it names, that
 *   week's booked courts and window (in the stop's tournament's time zone) as
 *   `GET …/league-week` answered them, or why they are not shown.
 * - Every `league_week_invalid` problem is worded by the form in English and
 *   Spanish, never in the API's English; a circuit with no league says so
 *   instead of drawing the form.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  TournamentCircuitLeagueWeekView,
  TournamentCircuitStopView,
  TournamentCircuitView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import {
  LEAGUE_WEEK_CODE_PREFIX,
  LEAGUE_WEEK_PROBLEMS,
  leagueWeekFormOf,
  leagueWeekProblemOf,
  leagueWeekProblemOfCode,
} from '@/lib/tournament-circuits';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { setCircuitStopWeek } = vi.hoisted(() => ({ setCircuitStopWeek: vi.fn() }));
vi.mock('@/actions/tournament.actions', () => ({
  addCircuitStop: vi.fn(),
  createCircuit: vi.fn(),
  removeCircuitStop: vi.fn(),
  saveCircuit: vi.fn(),
  setCircuitStopWeek,
}));

const { CircuitStops, LeagueWeekForm } = await import('@/components/tournaments/circuit-console');

afterEach(() => {
  cleanup();
  setCircuitStopWeek.mockReset();
  router.refresh.mockReset();
});

const id = (n: number): string => `0193a7c2-5d1e-4b3f-8a9c-${String(n).padStart(12, '0')}`;
const CIRCUIT = id(1);
const STOP = id(2);
const TOURNAMENT = id(3);
const LEAGUE = id(4);
const ZONE = 'America/New_York';

const STOP_VIEW: TournamentCircuitStopView = {
  id: STOP,
  tournamentId: TOURNAMENT,
  divisionId: id(5),
  tournamentTitle: 'Spring open',
  divisionName: 'Open',
  format: 'round_robin',
  startsAt: '2027-03-06T20:00:00.000Z',
  tournamentStatus: 'published',
  scored: false,
};

const BOOKED: TournamentCircuitLeagueWeekView = {
  stopId: STOP,
  venueLeagueId: LEAGUE,
  week: 2,
  booking: {
    courts: ['Court 1', 'Court 2'],
    startsAt: '2027-03-06T20:00:00.000Z',
    endsAt: '2027-03-06T23:00:00.000Z',
  },
};

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

function formProps(
  stop: TournamentCircuitStopView,
  week: TournamentCircuitLeagueWeekView | null,
): React.ComponentProps<typeof LeagueWeekForm> {
  return {
    csrf: 'csrf-token',
    circuitId: CIRCUIT,
    stop,
    name: 'Spring open · Open',
    week,
    timezone: ZONE,
  };
}

function formData(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

describe('leagueWeekFormOf', () => {
  it('reads a whole week number the API takes', () => {
    expect(leagueWeekFormOf(formData({ week: '3' }))).toEqual({ ok: true, week: 3 });
    expect(leagueWeekFormOf(formData({ week: ' 12 ' }))).toEqual({ ok: true, week: 12 });
  });

  it('refuses a box that names no week', () => {
    for (const typed of ['', '0', '-1', '2.5', 'two', '32768']) {
      expect(leagueWeekFormOf(formData({ week: typed }))).toEqual({ ok: false });
    }
  });

  it('clears the week when "No league week" is pressed, whatever the box holds', () => {
    expect(leagueWeekFormOf(formData({ week: '4', clear: '1' }))).toEqual({ ok: true, week: null });
    expect(leagueWeekFormOf(formData({ clear: '1' }))).toEqual({ ok: true, week: null });
  });
});

describe('leagueWeekProblemOf', () => {
  it('names each problem the API sends and nothing else', () => {
    for (const problem of LEAGUE_WEEK_PROBLEMS) {
      expect(leagueWeekProblemOf(problem)).toBe(problem);
      expect(leagueWeekProblemOfCode(`${LEAGUE_WEEK_CODE_PREFIX}${problem}`)).toBe(problem);
    }
    expect(leagueWeekProblemOf('something_new')).toBe('other');
    expect(leagueWeekProblemOf(undefined)).toBe('other');
    expect(leagueWeekProblemOfCode(`${LEAGUE_WEEK_CODE_PREFIX}other`)).toBe('other');
    expect(leagueWeekProblemOfCode('tournament:invalid_circuit')).toBeUndefined();
    expect(leagueWeekProblemOfCode(undefined)).toBeUndefined();
  });
});

describe('LeagueWeekForm', () => {
  it('names a week for a stop that has none, and offers no clear', async () => {
    setCircuitStopWeek.mockResolvedValue({ ok: true, data: null });
    render(
      withIntl(
        <LeagueWeekForm {...formProps(STOP_VIEW, { ...BOOKED, week: null, booking: null })} />,
      ),
    );
    expect(screen.getByText('Not played in a league week.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'No league week' })).toBeNull();
    fireEvent.change(screen.getByLabelText('League week'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Name the week' }));
    await waitFor(() => {
      expect(setCircuitStopWeek).toHaveBeenCalledTimes(1);
    });
    const sent = setCircuitStopWeek.mock.calls[0]?.[1] as FormData;
    expect(sent.get('circuitId')).toBe(CIRCUIT);
    expect(sent.get('stopId')).toBe(STOP);
    expect(sent.get('week')).toBe('2');
    expect(sent.get('clear')).toBeNull();
    await waitFor(() => {
      expect(router.refresh).toHaveBeenCalled();
    });
  });

  it('shows the week’s courts and window in the tournament’s zone, and clears it', async () => {
    setCircuitStopWeek.mockResolvedValue({ ok: true, data: null });
    render(withIntl(<LeagueWeekForm {...formProps({ ...STOP_VIEW, leagueWeek: 2 }, BOOKED)} />));
    const at = (iso: string, timeZone: string): string =>
      new Intl.DateTimeFormat('en', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone,
      }).format(new Date(iso));
    const line = screen.getByTestId('league-week-booking').textContent ?? '';
    expect(line).toBe(
      `Week 2: Court 1, Court 2 · ${at(BOOKED.booking?.startsAt ?? '', ZONE)} – ${at(
        BOOKED.booking?.endsAt ?? '',
        ZONE,
      )} (${ZONE})`,
    );
    // Not the UTC wall clock: 20:00Z is 15:00 in New York that day.
    expect(line).not.toContain(at(BOOKED.booking?.startsAt ?? '', 'UTC'));
    expect((screen.getByLabelText('League week') as HTMLInputElement).value).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'No league week' }));
    await waitFor(() => {
      expect(setCircuitStopWeek).toHaveBeenCalledTimes(1);
    });
    const sent = setCircuitStopWeek.mock.calls[0]?.[1] as FormData;
    expect(sent.get('clear')).toBe('1');
  });

  it('says when the named week is no longer booked, or could not be read', () => {
    render(
      withIntl(
        <LeagueWeekForm
          {...formProps({ ...STOP_VIEW, leagueWeek: 2 }, { ...BOOKED, booking: null })}
        />,
      ),
    );
    expect(screen.getByText(/Week 2 is not booked at the venue now/u)).toBeTruthy();
    cleanup();
    render(withIntl(<LeagueWeekForm {...formProps({ ...STOP_VIEW, leagueWeek: 2 }, null)} />));
    expect(screen.getByText('Week 2’s courts and times could not be read just now.')).toBeTruthy();
  });

  it.each([
    ['no_league', 'Name the circuit’s venue league before a week of it.'],
    ['unavailable', /Venue leagues cannot be read just now/u],
    ['league_invalid', /no longer yours, or it was cancelled/u],
    ['no_week', 'The league has no such week.'],
    ['not_booked', 'The venue has not booked that week, so its courts and times are unknown.'],
    ['no_courts', 'That week’s booking holds no court.'],
    ['not_a_week', 'Enter a week number, 1 or more.'],
    ['other', 'The league week could not be saved.'],
  ] as const)('words the %s refusal, keeping what was typed', async (problem, sentence) => {
    setCircuitStopWeek.mockResolvedValue({
      ok: false,
      message: 'The API’s own English.',
      fieldErrors: [],
      code: `${LEAGUE_WEEK_CODE_PREFIX}${problem}`,
    });
    render(withIntl(<LeagueWeekForm {...formProps(STOP_VIEW, null)} />));
    fireEvent.change(screen.getByLabelText('League week'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Name the week' }));
    const alert = await screen.findByTestId('league-week-refusal');
    expect(alert.getAttribute('data-problem')).toBe(problem);
    if (typeof sentence === 'string') expect(alert.textContent).toBe(sentence);
    else expect(alert.textContent).toMatch(sentence);
    expect(screen.queryByText('The API’s own English.')).toBeNull();
    expect((screen.getByLabelText('League week') as HTMLInputElement).value).toBe('9');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('words every problem in Spanish too', async () => {
    const words = es.tournaments.circuitConsole.leagueWeek.problem;
    for (const problem of [...LEAGUE_WEEK_PROBLEMS, 'other'] as const) {
      expect(words[problem]).toBeTruthy();
      expect(words[problem]).not.toBe(en.tournaments.circuitConsole.leagueWeek.problem[problem]);
    }
    setCircuitStopWeek.mockResolvedValue({
      ok: false,
      message: 'The API’s own English.',
      fieldErrors: [],
      code: `${LEAGUE_WEEK_CODE_PREFIX}not_booked`,
    });
    render(withIntl(<LeagueWeekForm {...formProps(STOP_VIEW, null)} />, 'es'));
    fireEvent.change(screen.getByLabelText('Semana de liga'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Indicar la semana' }));
    expect((await screen.findByTestId('league-week-refusal')).textContent).toBe(words.not_booked);
  });

  it('leaves another refusal to the tournament wording', async () => {
    setCircuitStopWeek.mockResolvedValue({
      ok: false,
      message: 'Please sign in to do that.',
      fieldErrors: [],
      code: 'unauthenticated',
    });
    render(withIntl(<LeagueWeekForm {...formProps(STOP_VIEW, null)} />));
    fireEvent.change(screen.getByLabelText('League week'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Name the week' }));
    expect(await screen.findByText('Please sign in to do that.')).toBeTruthy();
    expect(screen.queryByTestId('league-week-refusal')).toBeNull();
  });
});

describe('CircuitStops and the league week', () => {
  const circuitOf = (venueLeagueId: string | null): TournamentCircuitView => ({
    id: CIRCUIT,
    name: 'Summer circuit',
    description: null,
    points: { places: [100, 60], participation: 5, bestOf: null },
    venueLeagueId,
    stops: [STOP_VIEW],
    table: [],
    createdAt: '2027-01-01T00:00:00.000Z',
  });

  it('draws a week form per stop when the circuit names a league', () => {
    render(
      withIntl(
        <CircuitStops
          csrf="csrf-token"
          circuit={circuitOf(LEAGUE)}
          choices={[]}
          weeks={{ [STOP]: { ...BOOKED, week: null, booking: null } }}
          timezones={{ [TOURNAMENT]: ZONE }}
        />,
      ),
    );
    expect(screen.getByRole('form', { name: 'League week for Spring open · Open' })).toBeTruthy();
    expect(screen.queryByTestId('league-week-no-league')).toBeNull();
  });

  it('says why there is no week form when the circuit names no league', () => {
    render(withIntl(<CircuitStops csrf="csrf-token" circuit={circuitOf(null)} choices={[]} />));
    expect(screen.queryByTestId('league-week-form')).toBeNull();
    expect(screen.getByTestId('league-week-no-league').textContent).toBe(
      'Name the circuit’s venue league above to play a stop in one of its weeks.',
    );
  });
});
