'use client';

/**
 * TASK-240 (PRD §12 q1347, ADR-179): "Venue type" and the details an event
 * held there needs — two courts, doubles, round robin; a banquet for eighty.
 *
 * The types offered are the API's `choices` (the venue's own offers, or every
 * active type when the event has only an address). Choosing another type
 * redraws its fields at once from the registry the page passed in; the saved
 * answers are the defaults only under the type they were answered against.
 *
 * The form is checked with the contracts' own `venueDetailsProblems` before
 * it is sent, and the Server Action and the API check again; each problem is
 * drawn beside its control. A refusal keeps what was typed (`useKeptForm`).
 */

import { useEffect, useId, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  gameVenueDefaults,
  type GameDetails,
  venueDetailsFromForm,
  venueDetailsProblems,
  type VenueDetailProblem,
  type VenueDetails,
  type VenueType,
  type VenueTypeKind,
} from '@jeiger/contracts';

import { setEventVenueSetup } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import {
  VenueDetailFields,
  VenueTypeSelect,
  venueProblemText,
} from '@/components/events/venue-type-fields';
import { errorFor, FormSuccess } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueSetupChoice {
  readonly id: string;
  readonly name: string;
  readonly kind: VenueTypeKind;
}

export interface VenueSetupFormProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly choices: readonly VenueSetupChoice[];
  /** The full registry entries for the choices: what each type's fields are. */
  readonly types: readonly VenueType[];
  readonly saved: { readonly venueTypeId: string | null; readonly details: VenueDetails };
  readonly locked: boolean;
  /** TASK-264 (`EVT-24`): a game's courts, lanes or players fill an unanswered form. */
  readonly game?: GameDetails;
}

const isString = (value: FormDataEntryValue): value is string => typeof value === 'string';

/** The type the form opens on: the saved one, or the only one there is. */
export function initialVenueType(
  choices: readonly { readonly id: string }[],
  savedId: string | null,
): string {
  if (savedId !== null && choices.some((choice) => choice.id === savedId)) return savedId;
  return choices.length === 1 ? (choices[0]?.id ?? '') : '';
}

export function VenueSetupForm(props: VenueSetupFormProps): React.JSX.Element {
  const { csrf, eventId, choices, types, saved, locked, game } = props;
  const t = useTranslations('events.venueSetup');
  const router = useRouter();
  const selectId = useId();
  const typeById = useMemo(() => new Map(types.map((type) => [type.id, type])), [types]);
  const [chosen, setChosen] = useState(() => initialVenueType(choices, saved.venueTypeId));
  // Problems found here before sending; `null` once a save is sent.
  const [local, setLocal] = useState<readonly VenueDetailProblem[] | null>(null);
  // The server's problems belong to the type they were answered against.
  const [answeredFor, setAnsweredFor] = useState(chosen);
  const { result, pending, formProps } = useKeptForm(setEventVenueSetup);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const type = typeById.get(chosen);
  const fields = type?.eventFields ?? [];
  const values =
    chosen === saved.venueTypeId
      ? saved.details
      : game === undefined
        ? {}
        : gameVenueDefaults(game, fields);
  const serverShown = local === null && answeredFor === chosen;

  const errorOf = (key: string): string | undefined => {
    const path = `details.${key}`;
    const field = fields.find((item) => item.key === key);
    const problem =
      local?.find((item) => item.path === path) ??
      (serverShown && result !== undefined && !result.ok
        ? result.fieldErrors.find((item) => item.path === path)
        : undefined);
    if (problem === undefined) return undefined;
    return venueProblemText(t, field, {
      code: problem.code as VenueDetailProblem['code'],
      message: problem.message,
    });
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    if (type !== undefined) {
      const data = new FormData(event.currentTarget);
      const problems = venueDetailsProblems(
        type.eventFields,
        venueDetailsFromForm(type.eventFields, (name) => data.getAll(name).filter(isString)),
      );
      if (problems.length > 0) {
        event.preventDefault();
        setLocal(problems);
        return;
      }
    }
    setLocal(null);
    setAnsweredFor(chosen);
    formProps.onSubmit(event);
  };

  return (
    <form
      action={formProps.action}
      onSubmit={onSubmit}
      aria-label={t('heading')}
      className="flex flex-col gap-4 border-t border-border pt-4"
      data-testid="venue-setup"
      noValidate
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <div className="flex flex-col gap-1">
        <h3 className="type-label">{t('heading')}</h3>
        <p className="text-sm text-foreground-muted">{t('description')}</p>
      </div>
      <VenueTypeSelect
        id={selectId}
        name="venueTypeId"
        label={t('typeLabel')}
        emptyLabel={t('noType')}
        types={choices}
        value={chosen}
        onChange={(value) => {
          setChosen(value);
          setLocal(null);
        }}
        disabled={locked}
        error={serverShown ? errorFor(result, 'venueTypeId') : undefined}
      />
      {/* Keyed on the type: another type is another set of controls and defaults. */}
      <div key={chosen}>
        <VenueDetailFields fields={fields} values={values} errorOf={errorOf} disabled={locked} />
      </div>
      {local !== null && local.length > 0 ? (
        <p role="alert" className="text-sm text-danger">
          {t('checkFields')}
        </p>
      ) : (
        <EventFormError result={result} />
      )}
      {result?.ok === true && local === null ? <FormSuccess>{t('saved')}</FormSuccess> : null}
      {locked ? null : (
        <Button type="submit" variant="secondary" loading={pending} className="self-start">
          {t('save')}
        </Button>
      )}
    </form>
  );
}
