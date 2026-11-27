'use client';

/**
 * The organizer's circuit console (TASK-248a · `TRN-3`; PRD §12 q1400, q1401,
 * q1423): make a circuit, edit its points schedule and the venue league it is
 * played in, and link or unlink its stops — over the TASK-248 routes, nothing
 * decided here. The points boxes are read by `circuitFormOf` (the contracts
 * schema the API applies), each refused box worded beside itself; a refusal
 * keeps every box (`useKeptForm`).
 *
 * TASK-248c (q1426, q1429): each linked stop of a circuit played in a venue
 * league names the league week it is played in (`PUT …/league-week`) or none,
 * and shows that week's booked courts and window as the API read them
 * (`GET …/league-week`), in the stop's tournament's time zone; each
 * `league_week_invalid` problem is worded by the form.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX,
  TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
  type TournamentCircuitLeagueWeekView,
  type TournamentCircuitStopView,
  type TournamentCircuitView,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  addCircuitStop,
  createCircuit,
  removeCircuitStop,
  saveCircuit,
  setCircuitStopWeek,
} from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TEXTAREA_CLASS } from '@/components/events/event-fields';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import {
  CIRCUIT_FIELDS,
  LEAGUE_WEEK_FIELDS,
  leagueWeekProblemOfCode,
  placesText,
  type CircuitField,
  type LeagueWeekProblem,
} from '@/lib/tournament-circuits';

const WORDED: ReadonlySet<string> = new Set<CircuitField>([
  'name',
  'description',
  'places',
  'participation',
  'bestOf',
  'leagueEvent',
]);

/** The sentence beside one circuit box, or `undefined`. */
function useCircuitError(
  result: ActionResult<null> | undefined,
): (box: CircuitField) => string | undefined {
  const t = useTranslations('tournaments.circuitConsole.errors');
  return (box) => {
    if (result === undefined || result.ok) return undefined;
    const hit = result.fieldErrors.find((error) => error.path === box);
    if (hit === undefined) return undefined;
    return WORDED.has(box) ? t(box as Parameters<typeof t>[0]) : hit.message;
  };
}

export interface CircuitFormProps {
  readonly csrf: string;
  /** Absent: a new circuit. */
  readonly circuit?: TournamentCircuitView;
}

export function CircuitForm({ csrf, circuit }: CircuitFormProps): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole');
  const router = useRouter();
  const form = useKeptForm(circuit === undefined ? createCircuit : saveCircuit);
  const errorFor = useCircuitError(form.result);
  useEffect(() => {
    if (circuit !== undefined && form.result?.ok === true) router.refresh();
  }, [circuit, form.result, router]);
  const points = circuit?.points ?? TOURNAMENT_CIRCUIT_POINTS_DEFAULT;
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={circuit === undefined ? t('new') : t('save')}
      className="flex flex-col gap-3"
      data-testid="circuit-form"
    >
      <CsrfField token={csrf} />
      {circuit === undefined ? null : (
        <>
          <input type="hidden" name="circuitId" value={circuit.id} />
          <input
            type="hidden"
            name={CIRCUIT_FIELDS.venueLeagueId}
            value={circuit.venueLeagueId ?? ''}
          />
        </>
      )}
      <Input
        name={CIRCUIT_FIELDS.name}
        label={t('name')}
        maxLength={120}
        required
        defaultValue={circuit?.name ?? ''}
        error={errorFor('name')}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="circuit-description" className="text-sm font-medium">
          {t('description')}
        </label>
        <textarea
          id="circuit-description"
          name={CIRCUIT_FIELDS.description}
          maxLength={2000}
          rows={3}
          className={TEXTAREA_CLASS}
          defaultValue={circuit?.description ?? ''}
          aria-invalid={errorFor('description') === undefined ? undefined : true}
        />
        {errorFor('description') === undefined ? null : (
          <p className="text-sm text-danger">{errorFor('description')}</p>
        )}
      </div>
      <Input
        name={CIRCUIT_FIELDS.places}
        label={t('places')}
        hint={t('placesHint')}
        defaultValue={placesText(points)}
        error={errorFor('places')}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name={CIRCUIT_FIELDS.participation}
          type="number"
          inputMode="numeric"
          min={0}
          label={t('participation')}
          hint={t('participationHint')}
          defaultValue={String(points.participation)}
          error={errorFor('participation')}
        />
        <Input
          name={CIRCUIT_FIELDS.bestOf}
          type="number"
          inputMode="numeric"
          min={1}
          max={52}
          label={t('bestOf')}
          hint={t('bestOfHint')}
          defaultValue={points.bestOf === null ? '' : String(points.bestOf)}
          error={errorFor('bestOf')}
        />
      </div>
      {circuit?.venueLeagueId === null || circuit === undefined ? null : (
        <p className="text-sm text-foreground-muted">{t('leagueNow')}</p>
      )}
      <Input
        name={CIRCUIT_FIELDS.leagueEvent}
        label={t('leagueEvent')}
        hint={t('leagueEventHint')}
        defaultValue=""
        error={errorFor('leagueEvent')}
      />
      {circuit?.venueLeagueId === null || circuit === undefined ? null : (
        <Checkbox name={CIRCUIT_FIELDS.noLeague} label={t('noLeague')} />
      )}
      <TournamentFormError result={form.result} />
      {circuit !== undefined && form.result?.ok === true ? (
        <output className="text-sm text-foreground-muted">{t('saved')}</output>
      ) : null}
      <div>
        <Button type="submit" loading={form.pending}>
          {circuit === undefined ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}

export interface StopChoice {
  /** `tournamentId:divisionId`, as the action reads it. */
  readonly value: string;
  readonly label: string;
}

export interface CircuitStopsProps {
  readonly csrf: string;
  readonly circuit: TournamentCircuitView;
  readonly choices: readonly StopChoice[];
  /**
   * TASK-248c: each stop's league week as `GET …/league-week` answered it, by
   * stop id (`null`: it could not be read); asked only when the circuit names
   * a venue league.
   */
  readonly weeks?: Readonly<Record<string, TournamentCircuitLeagueWeekView | null>>;
  /** Each stop's tournament's IANA time zone, by tournament id (else UTC). */
  readonly timezones?: Readonly<Record<string, string>>;
}

const NO_WEEKS: Readonly<Record<string, TournamentCircuitLeagueWeekView | null>> = {};
const NO_TIMEZONES: Readonly<Record<string, string>> = {};

/** The circuit's stops, each with Unlink, and the form that links one more. */
export function CircuitStops({
  csrf,
  circuit,
  choices,
  weeks = NO_WEEKS,
  timezones = NO_TIMEZONES,
}: CircuitStopsProps): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole');
  const inLeague = circuit.venueLeagueId !== null;
  return (
    <div className="flex flex-col gap-3" data-testid="circuit-stops">
      {circuit.stops.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noStops')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {circuit.stops.map((stop) => {
            const name = t('stop', {
              tournament: stop.tournamentTitle,
              division: stop.divisionName,
            });
            return (
              <li key={stop.id} className="flex flex-col gap-2 text-sm" data-testid="circuit-stop">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{name}</span>
                  <Badge tone={stop.scored ? 'success' : 'neutral'}>
                    {stop.scored ? t('scored') : t('unscored')}
                  </Badge>
                  <UnlinkForm csrf={csrf} circuitId={circuit.id} stopId={stop.id} name={name} />
                </div>
                {inLeague ? (
                  <LeagueWeekForm
                    // A different saved week is a different form: a success remounts it
                    // with the saved value, while a refusal keeps what was typed.
                    key={`${stop.id}:${String(stop.leagueWeek ?? 'none')}`}
                    csrf={csrf}
                    circuitId={circuit.id}
                    stop={stop}
                    name={name}
                    week={weeks[stop.id] ?? null}
                    timezone={timezones[stop.tournamentId] ?? 'UTC'}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {circuit.stops.length > 0 && !inLeague ? (
        <p className="text-sm text-foreground-muted" data-testid="league-week-no-league">
          {t('leagueWeek.noLeague')}
        </p>
      ) : null}
      {choices.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('noChoices')}</p>
      ) : (
        <AddStopForm csrf={csrf} circuitId={circuit.id} choices={choices} />
      )}
    </div>
  );
}

function UnlinkForm({
  csrf,
  circuitId,
  stopId,
  name,
}: {
  readonly csrf: string;
  readonly circuitId: string;
  readonly stopId: string;
  readonly name: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole');
  const router = useRouter();
  const form = useKeptForm(removeCircuitStop);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  return (
    <form action={form.formProps.action} onSubmit={form.formProps.onSubmit}>
      <CsrfField token={csrf} />
      <input type="hidden" name="circuitId" value={circuitId} />
      <input type="hidden" name="stopId" value={stopId} />
      <Button type="submit" size="sm" variant="secondary" disabled={form.pending}>
        {t('remove', { stop: name })}
      </Button>
      <TournamentFormError result={form.result} />
    </form>
  );
}

function AddStopForm({
  csrf,
  circuitId,
  choices,
}: {
  readonly csrf: string;
  readonly circuitId: string;
  readonly choices: readonly StopChoice[];
}): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole');
  const router = useRouter();
  const form = useKeptForm(addCircuitStop);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('addStop')}
      className="flex flex-col gap-2"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="circuitId" value={circuitId} />
      <Select
        name="stop"
        label={t('chooseStop')}
        defaultValue={choices[0]?.value ?? ''}
        options={choices.map((choice) => ({ value: choice.value, label: choice.label }))}
      />
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('add')}
        </Button>
      </div>
    </form>
  );
}

const ALERT = 'rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground';

/** The refusals that are about the number typed, so the box is marked. */
const WEEK_BOX_PROBLEMS: ReadonlySet<LeagueWeekProblem> = new Set<LeagueWeekProblem>([
  'not_a_week',
  'no_week',
  'not_booked',
  'no_courts',
]);

/** A league-week refusal worded by its problem, else the tournament refusal wording. */
export function LeagueWeekError({
  result,
}: {
  readonly result: ActionResult<null> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('tournaments.circuitConsole.leagueWeek');
  if (result === undefined || result.ok) return null;
  const problem = leagueWeekProblemOfCode(result.code);
  if (problem === undefined) return <TournamentFormError result={result} />;
  return (
    <p role="alert" data-testid="league-week-refusal" data-problem={problem} className={ALERT}>
      {t(`problem.${problem}`)}
    </p>
  );
}

/** What the stop's week holds, as `GET …/league-week` answered it. */
function LeagueWeekFacts({
  stop,
  week,
  timezone,
}: {
  readonly stop: TournamentCircuitStopView;
  readonly week: TournamentCircuitLeagueWeekView | null;
  readonly timezone: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole.leagueWeek');
  const locale = useLocale();
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  if (stop.leagueWeek === undefined) {
    return <p className="text-foreground-muted">{t('none')}</p>;
  }
  if (week?.week !== stop.leagueWeek) {
    return <p className="text-foreground-muted">{t('unreadable', { week: stop.leagueWeek })}</p>;
  }
  if (week.booking === null) {
    return <p className="text-foreground-muted">{t('notBookedNow', { week: stop.leagueWeek })}</p>;
  }
  return (
    <p data-testid="league-week-booking">
      {t('booked', {
        week: stop.leagueWeek,
        courts: week.booking.courts.join(', '),
        start: when(week.booking.startsAt),
        end: when(week.booking.endsAt),
        zone: timezone,
      })}
    </p>
  );
}

export interface LeagueWeekFormProps {
  readonly csrf: string;
  readonly circuitId: string;
  readonly stop: TournamentCircuitStopView;
  /** The stop's name as the list draws it. */
  readonly name: string;
  /** `GET …/league-week`'s answer for the stop; `null` when it could not be read. */
  readonly week: TournamentCircuitLeagueWeekView | null;
  /** The stop's tournament's IANA time zone, the window is written in. */
  readonly timezone: string;
}

/** TASK-248c: name the stop's league week, or none ("No league week"). */
export function LeagueWeekForm({
  csrf,
  circuitId,
  stop,
  name,
  week,
  timezone,
}: LeagueWeekFormProps): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole.leagueWeek');
  const router = useRouter();
  const form = useKeptForm(setCircuitStopWeek);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const problem =
    form.result === undefined || form.result.ok
      ? undefined
      : leagueWeekProblemOfCode(form.result.code);
  const boxWrong = problem !== undefined && WEEK_BOX_PROBLEMS.has(problem);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('form', { stop: name })}
      className="flex flex-col gap-2 pl-3"
      data-testid="league-week-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="circuitId" value={circuitId} />
      <input type="hidden" name="stopId" value={stop.id} />
      <LeagueWeekFacts stop={stop} week={week} timezone={timezone} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-32">
          <Input
            name={LEAGUE_WEEK_FIELDS.week}
            type="number"
            inputMode="numeric"
            min={1}
            max={TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX}
            label={t('week')}
            defaultValue={stop.leagueWeek === undefined ? '' : String(stop.leagueWeek)}
            aria-invalid={boxWrong ? true : undefined}
          />
        </div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('name')}
        </Button>
        {stop.leagueWeek === undefined ? null : (
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            name={LEAGUE_WEEK_FIELDS.clear}
            value="1"
            disabled={form.pending}
          >
            {t('clear')}
          </Button>
        )}
      </div>
      <LeagueWeekError result={form.result} />
    </form>
  );
}
