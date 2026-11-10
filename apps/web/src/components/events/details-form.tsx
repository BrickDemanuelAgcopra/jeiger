'use client';

/**
 * The details half of `EVT-3` (P52, feature map §11 "Create"): title, rich
 * description, photo, date, start, duration, time zone, topics (at most
 * `taxonomy.max_topics_per_event`), hosts and speakers, format and the online
 * bundle (`EVT-8`), address and "how to find us"; plus repeating (`EVT-8`) and
 * the AI description button, both drawn only where `can()` allows.
 *
 * ## The description is HTML, rendered through the one sanitiser
 *
 * What is typed is stored as written; the preview and the event page render it
 * through `RichText` (DOMPurify with the app's allow-list), which is the single
 * place user HTML reaches the DOM. So a `<script>` typed here previews as
 * nothing, exactly as it will publish.
 *
 * ## A refusal keeps what was typed
 *
 * The details, AI and repeating forms dispatch from `onSubmit`
 * ({@link useKeptForm}), so a refused save keeps every box as typed (TASK-130b)
 * instead of React 19's post-action reset putting back the stored values. The
 * AI prompt and the repeating rule empty on success, as they did before.
 */

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import type { CanvaStatus, EventFormRules, OrganizerEvent } from '@jeiger/contracts';

import {
  generateDescription,
  saveEventDetails,
  setEventCover,
  setRecurrence,
} from '@/actions/event.actions';
import { EVENT_ADDRESS_ID, EventFields, TEXTAREA_CLASS } from '@/components/events/event-fields';
import { CanvaCover } from '@/components/events/canva-cover';
import type { CanvaOutcome } from '@/lib/canva-outcome';
import { EventFormError } from '@/components/events/event-form-error';
import { CsrfField, errorFor, FormError, FormSuccess } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { RichText } from '@/components/rich-text';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_HEADER } from '@/lib/csrf-field';
import { isoToZonedLocal } from '@/lib/event-form';

export interface Person {
  readonly userId: string;
  readonly name: string;
}

export interface DetailsFormProps {
  readonly csrf: string;
  readonly event: OrganizerEvent;
  readonly rules: EventFormRules;
  readonly topics: readonly { readonly id: string; readonly name: string }[];
  /** Accounts the organizer may name as hosts: their friends. */
  readonly people: readonly Person[];
  readonly timeZones: readonly string[];
  /** The zone a new event starts in: the viewer's region's. */
  readonly defaultTimeZone: string;
  readonly allowOnline: boolean;
  readonly allowHybrid: boolean;
  /** A cost-share kind is negotiated, not repeated: its row decides. */
  readonly allowRecurring: boolean;
  readonly allowAi: boolean;
  /**
   * TASK-177 · `EVT-18`: Design with Canva for this host, or `null` where it is
   * not offered (`can('canva.design')` denies, Canva is unavailable, or the
   * event is not a Meetup).
   */
  readonly canva?: CanvaStatus | null;
  /** How the last Canva connection ended, from the callback's landing (TASK-234). */
  readonly canvaOutcome?: CanvaOutcome | null;
  /** The current cover, resolved for this viewer, or `null` (none, or covered). */
  readonly cover?: CoverPreview | null;
}

export function DetailsForm(props: DetailsFormProps): React.JSX.Element {
  const { csrf, event, rules, topics, people, timeZones, defaultTimeZone } = props;
  const t = useTranslations('events.details');
  const { result, pending, formProps } = useKeptForm(saveEventDetails);
  const descriptionId = useId();

  const zone = event.timezone ?? defaultTimeZone;
  // `Intl.supportedValuesOf` has no `UTC`, the app's own default: without it in
  // the list the select cannot show the zone it was given and shows the first.
  const zoneOptions = timeZones.includes(zone) ? timeZones : [zone, ...timeZones];
  const local = event.startsAt === null ? undefined : isoToZonedLocal(event.startsAt, zone);
  const [description, setDescription] = useState(event.description ?? '');
  const [format, setFormat] = useState<string>(event.format);
  // Each row carries a key of its own, so removing one does not shift the rest.
  const [speakers, setSpeakers] = useState<{ readonly key: string; readonly name: string }[]>(() =>
    event.hosts
      .filter((host) => host.role === 'speaker')
      .map((host) => ({ key: crypto.randomUUID(), name: host.name })),
  );
  const hostIds = new Set(
    event.hosts.filter((host) => host.role === 'host').map((host) => host.userId),
  );
  const [chosenTopics, setChosenTopics] = useState<Set<string>>(new Set(event.topicIds));

  const formats = [
    { value: 'in_person', label: t('format.in_person') },
    ...(props.allowOnline || event.format === 'online'
      ? [{ value: 'online', label: t('format.online') }]
      : []),
    ...(props.allowHybrid || event.format === 'hybrid'
      ? [{ value: 'hybrid', label: t('format.hybrid') }]
      : []),
  ];

  const descriptionError = errorFor(result, 'description');

  return (
    <div className="flex flex-col gap-6">
      <CoverUpload csrf={csrf} event={event} cover={props.cover ?? null} />
      {props.canva === undefined || props.canva === null ? null : (
        <CanvaCover
          csrf={csrf}
          eventId={event.id}
          status={props.canva}
          outcome={props.canvaOutcome ?? null}
        />
      )}

      <form {...formProps} aria-label={t('formLabel')} className="flex flex-col gap-4">
        <EventFields csrf={csrf} eventId={event.id} />
        <EventFormError result={result} />

        <Input
          label={t('titleLabel')}
          name="title"
          required
          maxLength={rules.titleMaxLength}
          defaultValue={event.title ?? ''}
          error={errorFor(result, 'title')}
        />

        <div className="flex flex-col gap-1.5">
          <label htmlFor={descriptionId} className="text-sm font-medium">
            {t('descriptionLabel')}
          </label>
          <textarea
            id={descriptionId}
            name="description"
            rows={6}
            maxLength={rules.descriptionMaxLength}
            value={description}
            onChange={(change) => setDescription(change.target.value)}
            aria-describedby={`${descriptionId}-hint`}
            aria-invalid={descriptionError === undefined ? undefined : true}
            className={TEXTAREA_CLASS}
          />
          <p id={`${descriptionId}-hint`} className="text-xs text-foreground-muted">
            {t('descriptionHint')}
          </p>
          {description.trim().length === 0 ? null : (
            <details className="text-sm">
              <summary className="cursor-pointer">{t('preview')}</summary>
              <RichText html={description} className="prose mt-2" />
            </details>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label={t('dateLabel')}
            name="date"
            type="date"
            defaultValue={local?.date ?? ''}
            error={errorFor(result, 'date')}
          />
          <Input label={t('timeLabel')} name="time" type="time" defaultValue={local?.time ?? ''} />
          <Input
            label={t('durationLabel')}
            name="durationMin"
            type="number"
            min={1}
            max={525_600}
            defaultValue={event.durationMin ?? ''}
            error={errorFor(result, 'durationMin')}
          />
          {/*
            Keyed on the stored zone (TASK-124). React used to reset this form
            once its action settled, and a mounted <select> does not take a new
            `defaultValue`: on a new event the reset fell back to the zone the
            select was first drawn with (the list's first entry), so the next
            save stored that zone and moved the start. The form no longer
            resets (TASK-130b); the key stays so a refresh that changes the
            stored zone still draws it.
          */}
          <Select
            key={zone}
            label={t('timezoneLabel')}
            name="timezone"
            defaultValue={zone}
            options={zoneOptions}
          />
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t('topicsLabel')}</legend>
          <p className="text-xs text-foreground-muted">
            {t('topicsHint', { max: rules.maxTopics })}
          </p>
          {topics.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noTopics')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {topics.map((topic) => {
                const checked = chosenTopics.has(topic.id);
                const full = !checked && chosenTopics.size >= rules.maxTopics;
                return (
                  <label
                    key={topic.id}
                    className="flex items-center gap-1.5 rounded-pill border border-border px-3 py-1 text-sm"
                  >
                    <input
                      type="checkbox"
                      name="topicIds"
                      value={topic.id}
                      checked={checked}
                      disabled={full}
                      onChange={(change) => {
                        const next = new Set(chosenTopics);
                        if (change.target.checked) next.add(topic.id);
                        else next.delete(topic.id);
                        setChosenTopics(next);
                      }}
                    />
                    {topic.name}
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t('hostsLabel')}</legend>
          <p className="text-xs text-foreground-muted">{t('hostsHint')}</p>
          {people.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noFriends')}</p>
          ) : (
            people.map((person) => (
              <label key={person.userId} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="hosts"
                  value={`${person.userId}|${person.name}`}
                  defaultChecked={hostIds.has(person.userId)}
                />
                {person.name}
              </label>
            ))
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t('speakersLabel')}</legend>
          {speakers.map((speaker, index) => (
            <div key={speaker.key} className="flex items-end gap-2">
              <Input
                label={t('speakerName', { n: index + 1 })}
                name="speakers"
                value={speaker.name}
                maxLength={120}
                onChange={(change) =>
                  setSpeakers(
                    speakers.map((row) =>
                      row.key === speaker.key ? { ...row, name: change.target.value } : row,
                    ),
                  )
                }
                containerClassName="flex-1"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setSpeakers(speakers.filter((row) => row.key !== speaker.key))}
                aria-label={t('speakerRemove', { name: speaker.name || String(index + 1) })}
              >
                {t('remove')}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="self-start"
            onClick={() => setSpeakers([...speakers, { key: crypto.randomUUID(), name: '' }])}
          >
            {t('speakerAdd')}
          </Button>
        </fieldset>

        <Select
          label={t('formatLabel')}
          name="format"
          value={format}
          onChange={setFormat}
          options={formats}
        />
        {format === 'in_person' ? null : (
          <div className="flex flex-col gap-3 rounded-md border border-border p-3">
            <Input
              label={t('onlineUrl')}
              name="onlineUrl"
              type="url"
              defaultValue={event.onlineUrl ?? ''}
              error={errorFor(result, 'onlineUrl')}
            />
            <Input
              label={t('onlinePassword')}
              name="onlinePassword"
              defaultValue={event.onlinePassword ?? ''}
              maxLength={64}
            />
            <Input
              label={t('onlineInstructions')}
              name="onlineInstructions"
              defaultValue={event.onlineInstructions ?? ''}
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="onlineLinkHidden"
                defaultChecked={event.onlineLinkHidden}
              />
              {t('onlineLinkHidden')}
            </label>
          </div>
        )}

        <Input
          id={EVENT_ADDRESS_ID}
          label={t('addressLabel')}
          name="address"
          maxLength={500}
          defaultValue={event.address ?? ''}
        />
        <Input
          label={t('directionsLabel')}
          name="directions"
          maxLength={4_000}
          defaultValue={event.directions ?? ''}
        />

        {result?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}
        <Button type="submit" loading={pending} className="self-start">
          {t('save')}
        </Button>
      </form>

      {props.allowAi ? <AiDescription csrf={csrf} onDraft={setDescription} /> : null}
      {props.allowRecurring && event.status === 'draft' ? (
        <RecurrenceForm csrf={csrf} eventId={event.id} />
      ) : null}
    </div>
  );
}

/** The cover photo (`EVT-3` "photo"): uploaded through `/api/media`, then set on the event. */
/** What the form needs to draw the current cover (TASK-234). */
export interface CoverPreview {
  readonly url: string;
  readonly srcSet: string;
  readonly width: number;
  readonly height: number;
}

function CoverUpload({
  csrf,
  event,
  cover,
}: {
  readonly csrf: string;
  readonly event: OrganizerEvent;
  readonly cover: CoverPreview | null;
}): React.JSX.Element {
  const t = useTranslations('events.details');
  const router = useRouter();
  const inputId = useId();
  const [state, setState] = useState<'idle' | 'uploading' | 'failed' | 'done'>('idle');
  const [result, formAction] = useActionState(setEventCover, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  const upload = async (file: File, form: HTMLFormElement): Promise<void> => {
    setState('uploading');
    const body = new FormData();
    body.set('ownerType', 'event');
    body.set('ownerId', event.id);
    body.set('file', file);
    try {
      const response = await fetch('/api/media', {
        method: 'POST',
        body,
        headers: { [CSRF_HEADER]: readCsrfCookie() },
      });
      if (!response.ok) {
        setState('failed');
        return;
      }
      const created = (await response.json()) as { id: string };
      const hidden = form.elements.namedItem('coverMediaId');
      if (hidden instanceof HTMLInputElement) hidden.value = created.id;
      form.requestSubmit();
      setState('done');
    } catch {
      setState('failed');
    }
  };

  return (
    <form action={formAction} className="flex flex-col gap-2" aria-label={t('coverLabel')}>
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={event.id} />
      <input type="hidden" name="coverMediaId" defaultValue={event.coverMediaId ?? ''} />
      <label htmlFor={inputId} className="text-sm font-medium">
        {t('coverLabel')}
      </label>
      {cover === null ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- the API's own variants, as the event page draws them
        <img
          src={cover.url}
          srcSet={cover.srcSet}
          sizes="16rem"
          alt={t('coverPreviewAlt')}
          width={cover.width}
          height={cover.height}
          className="h-auto w-64 max-w-full rounded-md object-cover"
          data-testid="cover-preview"
        />
      )}
      <p className="text-xs text-foreground-muted">
        {event.coverMediaId === null ? t('coverNone') : t('coverSet')}
      </p>
      <input
        id={inputId}
        type="file"
        accept="image/*"
        disabled={state === 'uploading'}
        onChange={(change) => {
          const file = change.target.files?.[0];
          if (file !== undefined && change.target.form !== null)
            void upload(file, change.target.form);
        }}
        className="text-sm"
      />
      {state === 'uploading' ? <p className="text-xs">{t('uploading')}</p> : null}
      {state === 'failed' ? (
        <p role="alert" className="text-xs text-danger">
          {t('uploadFailed')}
        </p>
      ) : null}
      <FormError result={result} />
    </form>
  );
}

/** `EVT-3`'s AI generation. Only drawn where `can('event.ai_generate')` allows. */
function AiDescription({
  csrf,
  onDraft,
}: {
  readonly csrf: string;
  readonly onDraft: (description: string) => void;
}): React.JSX.Element {
  const t = useTranslations('events.details.ai');
  const form = useRef<HTMLFormElement>(null);
  const { result, pending, formProps } = useKeptForm(generateDescription);

  useEffect(() => {
    if (result?.ok !== true) return;
    onDraft(result.data.description);
    form.current?.reset();
  }, [result, onDraft]);

  return (
    <form
      ref={form}
      {...formProps}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
    >
      <CsrfField token={csrf} />
      <Input label={t('prompt')} name="prompt" maxLength={2_000} required />
      <EventFormError result={result} />
      <Button type="submit" variant="secondary" loading={pending} className="self-start">
        {t('button')}
      </Button>
    </form>
  );
}

/** `EVT-8` repeating, for a draft. Only drawn where `can('event.recurring')` allows. */
function RecurrenceForm({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('events.details.recurrence');
  const form = useRef<HTMLFormElement>(null);
  const { result, pending, formProps } = useKeptForm(setRecurrence);

  useEffect(() => {
    if (result?.ok === true) form.current?.reset();
  }, [result]);

  return (
    <form
      ref={form}
      {...formProps}
      aria-label={t('heading')}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <h3 className="text-sm font-semibold">{t('heading')}</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          label={t('frequency')}
          name="frequency"
          defaultValue="none"
          options={[
            { value: 'none', label: t('none') },
            { value: 'daily', label: t('daily') },
            { value: 'weekly', label: t('weekly') },
            { value: 'monthly', label: t('monthly') },
          ]}
        />
        <Input
          label={t('interval')}
          name="interval"
          type="number"
          min={1}
          max={99}
          defaultValue={1}
        />
        <Input label={t('count')} name="count" type="number" min={1} />
      </div>
      <EventFormError result={result} />
      {result?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}
      <Button type="submit" variant="secondary" loading={pending} className="self-start">
        {t('save')}
      </Button>
    </form>
  );
}
