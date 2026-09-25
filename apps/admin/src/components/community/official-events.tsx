'use client';

/**
 * The official-events console's two forms (P88f · `SOC-4`; ADR-114).
 *
 * ## A refusal keeps what was typed
 *
 * React 19 resets a `<form action>` once its action settles — a refusal
 * included (P88e found it on Talk). The refusals here are expected ones: the
 * `community_events` switch off for the event's country, a format whose switch
 * is off, a cancellation inside the cut-off. So each form dispatches from
 * `onSubmit` inside a transition, which React does not reset after, and keeps
 * `action` for a browser with no JavaScript. Success always navigates (the
 * actions redirect), so there is no success message here to render to nobody.
 *
 * ## Only the fields an official event may have
 *
 * `rules.formats` is the option list — the formats whose switch is on, read
 * from the owner — and there is no price, venue, group or repeat control. See
 * `lib/official-events.ts` for why each is absent.
 */

import { startTransition, useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import type { EventFormat, OrganizerEvent } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createOfficialEventAction,
  transitionOfficialEventAction,
  updateOfficialEventAction,
  type OfficialEventWriteResult,
} from '@/actions/official-events.actions';
import { FormMessage } from '@/components/form-message';
import { OFFICIAL_EVENT_FIELDS as F, type OfficialEventTransition } from '@/lib/official-events';

type Result = ActionResult<OfficialEventWriteResult> | undefined;
type ServerAction = (previous: Result, form: FormData) => Promise<Result>;

const FORMAT_LABELS: Readonly<Record<EventFormat, string>> = {
  in_person: 'In person',
  online: 'Online',
  hybrid: 'Hybrid',
};

function useKeptForm(serverAction: ServerAction): {
  readonly result: Result;
  readonly pending: boolean;
  readonly formProps: {
    readonly action: (form: FormData) => void;
    readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
} {
  const [result, dispatch, pending] = useActionState<Result, FormData>(serverAction, undefined);
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}

function fieldError(result: Result, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}

export interface CityChoice {
  readonly id: string;
  readonly name: string;
}

/** The wall clock an event starts at, in its own zone, for the form's initial values. */
export interface LocalStart {
  readonly date: string;
  readonly time: string;
}

export function OfficialEventForm({
  mode,
  csrfField,
  formats,
  cities,
  titleMax,
  descriptionMax,
  event,
  start,
}: {
  readonly mode: 'create' | 'update';
  readonly csrfField: React.ReactNode;
  /** `rules.formats`: the formats whose switch is on. */
  readonly formats: readonly EventFormat[];
  readonly cities: readonly CityChoice[];
  readonly titleMax: number;
  readonly descriptionMax: number;
  readonly event?: OrganizerEvent;
  readonly start?: LocalStart | undefined;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(
    mode === 'create' ? createOfficialEventAction : updateOfficialEventAction,
  );
  // An event already in a format whose switch has since gone off keeps it
  // offered, so saving an unrelated field does not silently move it.
  const formatOptions =
    event === undefined || formats.includes(event.format) ? formats : [...formats, event.format];
  const cityKnown =
    event?.locationId == null || cities.some((city) => city.id === event.locationId);

  return (
    <form
      {...formProps}
      className="space-y-3"
      data-testid={mode === 'create' ? 'official-event-create' : 'official-event-edit'}
    >
      {csrfField}
      {event === undefined ? null : <input type="hidden" name="eventId" value={event.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name={F.title}
          label="Title"
          required={mode === 'create'}
          maxLength={titleMax}
          defaultValue={event?.title ?? ''}
          containerClassName="sm:col-span-2"
          error={fieldError(result, F.title)}
        />
        <Input
          name={F.date}
          label="Date"
          type="date"
          defaultValue={start?.date ?? ''}
          error={fieldError(result, F.date) ?? fieldError(result, 'startsAt')}
        />
        <Input name={F.time} label="Starts at" type="time" defaultValue={start?.time ?? ''} />
        <Input
          name={F.timezone}
          label="Time zone"
          mono
          defaultValue={event?.timezone ?? ''}
          hint="The IANA zone the date and time are in — Europe/London, America/New_York."
          error={fieldError(result, F.timezone)}
        />
        <Input
          name={F.durationMin}
          label="Length (minutes)"
          type="number"
          min={1}
          mono
          defaultValue={event?.durationMin == null ? '' : String(event.durationMin)}
          error={fieldError(result, F.durationMin)}
        />
        <Select
          name={F.format}
          label="Format"
          defaultValue={event?.format ?? 'in_person'}
          options={formatOptions.map((value) => ({ value, label: FORMAT_LABELS[value] }))}
          hint="Only the formats whose switch is on are offered."
        />
        <Select
          name={F.locationId}
          label="City"
          defaultValue={event?.locationId ?? ''}
          options={[
            { value: '', label: '— none —' },
            ...cities.map((city) => ({ value: city.id, label: city.name })),
            ...(cityKnown || event?.locationId == null
              ? []
              : [{ value: event.locationId, label: 'The city it is in now (not listed)' }]),
          ]}
          hint="Decides the event's country, which is what the community_events switch is asked for."
        />
        <Input
          name={F.address}
          label="Address"
          defaultValue={event?.address ?? ''}
          containerClassName="sm:col-span-2"
          error={fieldError(result, F.address)}
        />
        <Input
          name={F.directions}
          label="Directions"
          defaultValue={event?.directions ?? ''}
          containerClassName="sm:col-span-2"
        />
        <Input
          name={F.onlineUrl}
          label="Online link"
          type="url"
          defaultValue={event?.onlineUrl ?? ''}
          hint="For an online or hybrid event. Shown to people who answered, as for any event."
          containerClassName="sm:col-span-2"
          error={fieldError(result, F.onlineUrl)}
        />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Description</span>
        <textarea
          name={F.description}
          rows={5}
          maxLength={descriptionMax}
          defaultValue={event?.description ?? ''}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>
      {/* `Select` carries no error slot, so its two fields' errors are said here. */}
      {[F.format, F.locationId].map((path) => {
        const message = fieldError(result, path);
        return message === undefined ? null : (
          <p key={path} role="alert" className="text-sm text-danger">
            {message}
          </p>
        );
      })}
      <Button type="submit" loading={pending}>
        {mode === 'create' ? 'Create draft' : 'Save changes'}
      </Button>
      {/* Failures only: every success navigates. */}
      <FormMessage state={result} />
    </form>
  );
}

const TRANSITION_LABELS: Readonly<Record<OfficialEventTransition, string>> = {
  publish: 'Publish',
  cancel: 'Cancel event',
  archive: 'Archive',
  restore: 'Restore',
  delete: 'Delete draft',
};

/** One lifecycle control. The list of them is `officialEventActions`, decided on the server. */
export function OfficialEventTransitionForm({
  eventId,
  transition,
  csrfField,
}: {
  readonly eventId: string;
  readonly transition: OfficialEventTransition;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(transitionOfficialEventAction);
  return (
    <form
      {...formProps}
      className="flex flex-wrap items-end gap-2"
      data-testid={`official-event-${transition}`}
    >
      {csrfField}
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="transition" value={transition} />
      {transition === 'cancel' ? (
        <Input
          name="reason"
          label="Why it is off"
          className="min-w-72"
          required
          maxLength={2_000}
          hint="Attendees read this."
          error={fieldError(result, 'reason')}
        />
      ) : null}
      <Button
        type="submit"
        size="sm"
        variant={transition === 'publish' ? 'primary' : 'secondary'}
        loading={pending}
      >
        {TRANSITION_LABELS[transition]}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
