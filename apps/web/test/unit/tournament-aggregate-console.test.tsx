/**
 * TASK-247a · `TRN-10` (q1388, q1389, q1393, q1394): the organizer console's golf
 * and bowling forms.
 *
 * - The readers turn the boxes into the TASK-247 routes' bodies with the
 *   contracts' schemas, and name the wrong box otherwise: a course card's two
 *   lists, a start list in the tournament's zone, a stepladder game.
 * - The forms post what the readers read (CSRF, the tournament and division),
 *   keep the text on a refusal and name the wrong box; the stepladder's presses
 *   carry an Idempotency-Key kept across a refused retry; both languages word them.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StepladderView, TournamentGolfCourseView } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  courseBoxesOf,
  courseFromForm,
  numberListOf,
  startListFromForm,
  startsFor,
  stepladderGameFromForm,
} from '@/lib/tournament-aggregate-console';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  saveGolfCourse: vi.fn(),
  saveStartList: vi.fn(),
  seedStepladder: vi.fn(),
  recordStepladderGame: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => actions);

const { GolfCourseForm, StartListForm, StepladderPanel } =
  await import('@/components/tournaments/aggregate-console');

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000020';
const ENTRY = (n: number): string =>
  `0193a7c2-5d1e-4b3f-8a9c-0000000001${String(n).padStart(2, '0')}`;

const PARS = '4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 4, 3, 5, 4, 4, 3, 5, 4';
const INDEXES = '1, 3, 5, 7, 9, 11, 13, 15, 17, 2, 4, 6, 8, 10, 12, 14, 16, 18';

afterEach(() => {
  cleanup();
  for (const action of Object.values(actions)) action.mockReset();
  router.refresh.mockReset();
});

function formOf(values: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return form;
}

function wrap(node: React.ReactNode, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

const SCOPE = {
  csrf: 'csrf-token',
  tournamentId: TOURNAMENT,
  divisionId: DIVISION,
  divisionName: 'Open',
} as const;

describe('reading the course card', () => {
  it('reads two lists into holes, paired by position', () => {
    expect(numberListOf('4, 4,3 5')).toEqual([4, 4, 3, 5]);
    const read = courseFromForm(
      formOf({
        name: 'Fixture Links',
        tee: 'Blue',
        courseRating: '71.4',
        slopeRating: '128',
        pars: PARS,
        strokeIndexes: INDEXES,
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.courseRating).toBe(71.4);
    expect(read.value.holes).toHaveLength(18);
    expect(read.value.holes[0]).toEqual({ par: 4, strokeIndex: 1 });
    expect(read.value.holes[9]).toEqual({ par: 4, strokeIndex: 2 });
  });

  it('names the wrong boxes: lists of different lengths, a stroke index twice, two decimals', () => {
    const base = {
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: '71.4',
      slopeRating: '128',
      pars: PARS,
      strokeIndexes: INDEXES,
    };
    const paths = (values: Record<string, string>): readonly string[] => {
      const read = courseFromForm(formOf({ ...base, ...values }));
      return read.ok ? [] : [...read.paths].toSorted();
    };
    expect(paths({ strokeIndexes: '1, 2, 3' })).toEqual(['pars', 'strokeIndexes']);
    expect(paths({ strokeIndexes: INDEXES.replace('18', '17') })).toEqual([
      'pars',
      'strokeIndexes',
    ]);
    expect(paths({ courseRating: '71.45' })).toEqual(['courseRating']);
    expect(paths({ slopeRating: 'steep', name: '' })).toEqual(['name', 'slopeRating']);
    expect(paths({ pars: PARS.replace('5', '9') })).toEqual(['pars']);
  });

  it('fills the boxes from a stored course, and leaves them empty without one', () => {
    const course: TournamentGolfCourseView = {
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: 72,
      slopeRating: 113,
      par: 12,
      holes: [
        { par: 4, strokeIndex: 2 },
        { par: 4, strokeIndex: 1 },
        { par: 4, strokeIndex: 3 },
      ],
    };
    expect(courseBoxesOf(course)).toEqual({
      name: 'Fixture Links',
      tee: 'Blue',
      courseRating: '72.0',
      slopeRating: '113',
      pars: '4, 4, 4',
      strokeIndexes: '2, 1, 3',
    });
    expect(courseBoxesOf(null).pars).toBe('');
  });
});

describe('reading a start list', () => {
  it('reads tee times off two tees in the tournament’s zone, the interval optional', () => {
    const read = startListFromForm(
      formOf({ start: 'tee_times', date: '2026-12-05', time: '08:00', tees: '1,10' }),
      'America/New_York',
    );
    expect(read).toEqual({
      ok: true,
      value: { start: 'tee_times', firstTeeAt: '2026-12-05T13:00:00.000Z', tees: [1, 10] },
    });
    const withInterval = startListFromForm(
      formOf({ start: 'tee_times', date: '2026-12-05', time: '08:00', tees: '1', interval: '9' }),
      'UTC',
    );
    expect(withInterval.ok && withInterval.value).toMatchObject({ intervalMinutes: 9, tees: [1] });
  });

  it('reads a shotgun and bowling squads, and names the wrong boxes', () => {
    expect(
      startListFromForm(
        formOf({ start: 'shotgun', date: '2026-12-05', time: '12:30', groupsPerHole: '2' }),
        'UTC',
      ),
    ).toEqual({
      ok: true,
      value: { start: 'shotgun', at: '2026-12-05T12:30:00.000Z', groupsPerHole: 2 },
    });
    expect(
      startListFromForm(
        formOf({
          start: 'lanes',
          date: '2026-12-05',
          time: '18:00',
          squadMinutes: '120',
          firstLane: '1',
          pairs: '3',
        }),
        'UTC',
      ),
    ).toEqual({
      ok: true,
      value: {
        start: 'lanes',
        firstSquadAt: '2026-12-05T18:00:00.000Z',
        squadMinutes: 120,
        firstLane: 1,
        pairs: 3,
      },
    });
    const wrong = startListFromForm(
      formOf({ start: 'lanes', date: '', time: '18:00', squadMinutes: '10', firstLane: '1' }),
      'UTC',
    );
    expect(wrong.ok ? [] : [...wrong.paths].toSorted()).toEqual([
      'date',
      'pairs',
      'squadMinutes',
      'time',
    ]);
    const interval = startListFromForm(
      formOf({ start: 'tee_times', date: '2026-12-05', time: '08:00', interval: '2' }),
      'UTC',
    );
    expect(interval.ok ? [] : interval.paths).toEqual(['interval']);
  });

  it('offers a bowling division lanes only, a golf division its ruleset’s starts', () => {
    expect(startsFor('bowling', [])).toEqual(['lanes']);
    expect(startsFor('golf', ['shotgun', 'tee_times'])).toEqual(['shotgun', 'tee_times']);
  });
});

describe('reading a stepladder game', () => {
  it('reads the pins, the roll-off winner and the version', () => {
    expect(
      stepladderGameFromForm(formOf({ a: '210', b: '198', winner: '', version: '2' })),
    ).toEqual({ ok: true, value: { a: 210, b: 198, winner: null, version: 2 } });
    expect(
      stepladderGameFromForm(formOf({ a: '200', b: '200', winner: 'b', version: '0' })),
    ).toEqual({ ok: true, value: { a: 200, b: 200, winner: 'b', version: 0 } });
    const wrong = stepladderGameFromForm(formOf({ a: '301', b: '', version: '0' }));
    expect(wrong.ok ? [] : [...wrong.paths].toSorted()).toEqual(['a', 'b']);
  });
});

describe('<GolfCourseForm>', () => {
  it('posts the boxes with the division, and says it saved', async () => {
    actions.saveGolfCourse.mockResolvedValue({ ok: true, data: null });
    wrap(<GolfCourseForm {...SCOPE} course={null} holes={18} />);
    const form = screen.getByRole('form', { name: 'Course card for Open' });
    fireEvent.change(within(form).getByLabelText('Course'), { target: { value: 'Fixture Links' } });
    fireEvent.change(within(form).getByLabelText('Par of each hole'), { target: { value: PARS } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save course' }));
    await waitFor(() => expect(actions.saveGolfCourse).toHaveBeenCalledTimes(1));
    const sent = actions.saveGolfCourse.mock.calls[0]?.[1] as FormData;
    expect(sent.get('name')).toBe('Fixture Links');
    expect(sent.get('pars')).toBe(PARS);
    expect(sent.get('divisionId')).toBe(DIVISION);
    expect(sent.get('tournamentId')).toBe(TOURNAMENT);
    expect(sent.get(CSRF_FIELD)).toBe('csrf-token');
    expect(await screen.findByText('Course saved.')).toBeTruthy();
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('keeps the text on a refusal and names the wrong box', async () => {
    actions.saveGolfCourse.mockResolvedValue({
      ok: false,
      message: 'Check the highlighted boxes.',
      fieldErrors: [{ path: 'strokeIndexes', code: 'invalid', message: 'Check' }],
      code: 'validation_failed',
    });
    wrap(<GolfCourseForm {...SCOPE} course={null} holes={18} />);
    const form = screen.getByRole('form', { name: 'Course card for Open' });
    const box = within(form).getByLabelText('Stroke index of each hole') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '1, 1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save course' }));
    await waitFor(() => expect(actions.saveGolfCourse).toHaveBeenCalledTimes(1));
    expect(
      await within(form).findByText('Check this box: it doesn’t fit the course card.'),
    ).toBeTruthy();
    expect(box.value).toBe('1, 1');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('words the form in Spanish', () => {
    wrap(<GolfCourseForm {...SCOPE} course={null} holes={9} />, 'es');
    const form = screen.getByRole('form', { name: 'Tarjeta del campo de Open' });
    expect(within(form).getByRole('button', { name: 'Guardar el campo' })).toBeTruthy();
  });
});

describe('<StartListForm>', () => {
  it('draws the boxes of the chosen start and posts them with the round', async () => {
    actions.saveStartList.mockResolvedValue({ ok: true, data: null });
    wrap(
      <StartListForm
        {...SCOPE}
        rounds={2}
        starts={['tee_times', 'shotgun']}
        teeIntervalMinutes={10}
        timezone="UTC"
      />,
    );
    const form = screen.getByRole('form', { name: 'Start list for Open' });
    expect(within(form).getByLabelText('Minutes between tee times')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Start'), { target: { value: 'shotgun' } });
    expect(within(form).queryByLabelText('Minutes between tee times')).toBeNull();
    fireEvent.change(within(form).getByLabelText('Round'), { target: { value: '2' } });
    fireEvent.change(within(form).getByLabelText('First start date'), {
      target: { value: '2026-12-05' },
    });
    fireEvent.change(within(form).getByLabelText('First start time'), {
      target: { value: '12:30' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Make start list' }));
    await waitFor(() => expect(actions.saveStartList).toHaveBeenCalledTimes(1));
    const sent = actions.saveStartList.mock.calls[0]?.[1] as FormData;
    expect(sent.get('start')).toBe('shotgun');
    expect(sent.get('round')).toBe('2');
    expect(sent.get('groupsPerHole')).toBe('1');
    expect(startListFromForm(sent, 'UTC')).toEqual({
      ok: true,
      value: { start: 'shotgun', at: '2026-12-05T12:30:00.000Z', groupsPerHole: 1 },
    });
    expect(await screen.findByText('Start list saved.')).toBeTruthy();
  });

  it('offers a bowling division its squads, worded in Spanish', () => {
    wrap(
      <StartListForm
        {...SCOPE}
        rounds={1}
        starts={['lanes']}
        teeIntervalMinutes={null}
        timezone="UTC"
      />,
      'es',
    );
    const form = screen.getByRole('form', { name: 'Orden de salida de Open' });
    expect(within(form).getByLabelText('Pares de pistas por turno')).toBeTruthy();
  });
});

const LADDER: StepladderView = {
  finalists: [1, 2, 3].map((seed) => ({
    seed,
    entryId: ENTRY(seed),
    displayName: `Bowler ${String(seed)}`,
    handicap: 0,
  })),
  games: [],
  next: { step: 1, a: 3, b: 2 },
  champion: null,
  version: 0,
};

describe('<StepladderPanel>', () => {
  it('seeds an unseeded stepladder with an Idempotency-Key kept across a refused retry', async () => {
    actions.seedStepladder
      .mockResolvedValueOnce({
        ok: false,
        message: 'Every qualifying game must be entered first.',
        fieldErrors: [],
        code: 'tournament:stepladder_not_ready',
      })
      .mockResolvedValueOnce({ ok: true, data: null });
    wrap(<StepladderPanel {...SCOPE} stepladder={null} />);
    const form = screen.getByRole('form', { name: 'Seed the stepladder of Open' });
    fireEvent.click(within(form).getByRole('button', { name: 'Seed the stepladder' }));
    await waitFor(() => expect(actions.seedStepladder).toHaveBeenCalledTimes(1));
    // The refusal settles before the button leaves its pending state ("Loading…"); click
    // only once it is named again, or the query races the transition (CI 45937788931).
    fireEvent.click(await within(form).findByRole('button', { name: 'Seed the stepladder' }));
    await waitFor(() => expect(actions.seedStepladder).toHaveBeenCalledTimes(2));
    const first = (actions.seedStepladder.mock.calls[0]?.[1] as FormData).get('idempotencyKey');
    const second = (actions.seedStepladder.mock.calls[1]?.[1] as FormData).get('idempotencyKey');
    expect(typeof first).toBe('string');
    expect(second).toBe(first);
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('records the next game with the version, naming both bowlers', async () => {
    actions.recordStepladderGame.mockResolvedValue({ ok: true, data: null });
    wrap(<StepladderPanel {...SCOPE} stepladder={{ ...LADDER, version: 3 }} />);
    const form = screen.getByRole('form', { name: 'Stepladder game 1' });
    expect(within(form).getByText('Game 1: No. 3 Bowler 3 against No. 2 Bowler 2')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Pins, Bowler 3'), { target: { value: '210' } });
    fireEvent.change(within(form).getByLabelText('Pins, Bowler 2'), { target: { value: '198' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save game' }));
    await waitFor(() => expect(actions.recordStepladderGame).toHaveBeenCalledTimes(1));
    const sent = actions.recordStepladderGame.mock.calls[0]?.[1] as FormData;
    expect(stepladderGameFromForm(sent)).toEqual({
      ok: true,
      value: { a: 210, b: 198, winner: null, version: 3 },
    });
    expect(sent.get('idempotencyKey')).toEqual(expect.any(String));
  });

  it('lists the games played and names the champion once decided', () => {
    wrap(
      <StepladderPanel
        {...SCOPE}
        stepladder={{
          ...LADDER,
          games: [
            { step: 1, a: 3, b: 2, aPins: 210, bPins: 198, winner: 'a' },
            { step: 2, a: 3, b: 1, aPins: 180, bPins: 220, winner: 'b' },
          ],
          next: null,
          champion: 1,
          version: 2,
        }}
      />,
    );
    expect(screen.getByTestId('stepladder-games').textContent).toContain(
      'Game 1: Bowler 3 210, Bowler 2 198 — Bowler 3 goes through',
    );
    expect(screen.getByTestId('stepladder-champion').textContent).toBe('Champion: Bowler 1');
    expect(screen.queryByRole('form')).toBeNull();
  });
});
