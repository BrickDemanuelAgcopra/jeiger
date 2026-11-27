'use client';

/**
 * The organizer's circuit console (TASK-248a · `TRN-3`; PRD §12 q1400, q1401,
 * q1423): make a circuit, edit its points schedule and the venue league it is
 * played in, and link or unlink its stops — over the TASK-248 routes, nothing
 * decided here. The points boxes are read by `circuitFormOf` (the contracts
 * schema the API applies), each refused box worded beside itself; a refusal
 * keeps every box (`useKeptForm`).
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Checkbox, Input, Select } from '@jeiger/ui';
import { TOURNAMENT_CIRCUIT_POINTS_DEFAULT, type TournamentCircuitView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  addCircuitStop,
  createCircuit,
  removeCircuitStop,
  saveCircuit,
} from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TEXTAREA_CLASS } from '@/components/events/event-fields';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { CIRCUIT_FIELDS, placesText, type CircuitField } from '@/lib/tournament-circuits';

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
}

/** The circuit's stops, each with Unlink, and the form that links one more. */
export function CircuitStops({ csrf, circuit, choices }: CircuitStopsProps): React.JSX.Element {
  const t = useTranslations('tournaments.circuitConsole');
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
              <li key={stop.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>{name}</span>
                <Badge tone={stop.scored ? 'success' : 'neutral'}>
                  {stop.scored ? t('scored') : t('unscored')}
                </Badge>
                <UnlinkForm csrf={csrf} circuitId={circuit.id} stopId={stop.id} name={name} />
              </li>
            );
          })}
        </ol>
      )}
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
