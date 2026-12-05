'use client';

/**
 * Create Meetup Event's own first screen — TASK-258 (`EVT-24`, `EVT-3`,
 * `RSVP-1`; PRD §12 q1486, owner 2026-12-04: each Create Event entry must be
 * distinct and recognisable).
 *
 * What it asks follows Meetup.com, Eventbrite and Luma: what and when (title,
 * date, start, length, description), topics to be found by, and who can come —
 * a cap, guests per answer, when RSVPs close, Maybe and approval. "Who can
 * come" is drawn only where Meetup RSVPs are open (`meetup_rsvp`), because the
 * settings it writes belong to that pipeline; elsewhere the Meetup is invited
 * person by person on the next step. A refusal keeps every box.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input, Select } from '@jeiger/ui';

import { createMeetupEvent } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { FormSection, TextArea, Toggle } from '@/components/events/form-pieces';
import { glassPanel } from '@/components/events/panels';
import { VisibilityChoice } from '@/components/events/visibility-choice';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

const DURATIONS = [60, 90, 120, 180, 240, 300, 360, 480] as const;

export interface MeetupCreateFormProps {
  readonly csrf: string;
  readonly draftId: string;
  readonly timezone: string;
  readonly venueName: string | null;
  readonly topics: readonly { readonly id: string; readonly name: string }[];
  readonly maxTopics: number;
  /** Meetup RSVPs are open here (`meetup_rsvp`): draw "who can come". */
  readonly rsvpOpen: boolean;
  /** TASK-258c: a paid Meetup is offered (`meetup_tickets`, and `event.ticketing` allows). */
  readonly ticketsOpen: boolean;
}

export function MeetupCreateForm(props: MeetupCreateFormProps): React.JSX.Element {
  const t = useTranslations('events.meetupCreate');
  const tOccasion = useTranslations('events.occasion');
  const tVisibility = useTranslations('events.visibility');
  const { result, pending, formProps } = useKeptForm(createMeetupEvent);
  const err = (path: string): string | undefined => errorFor(result, path);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  return (
    <form
      {...formProps}
      aria-label={t('formLabel')}
      className={glassPanel({ hero: true })}
      data-create-form="meetup"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="draftId" value={props.draftId} />
      <input type="hidden" name="timezone" value={props.timezone} />
      {props.rsvpOpen ? <input type="hidden" name="rsvp" value="on" /> : null}
      <EventFormError result={result} />

      <FormSection title={t('whatHeading')}>
        {props.venueName === null ? null : (
          <p className="text-sm" data-testid="meetup-venue">
            <span className="text-foreground-muted">{tOccasion('venue')}: </span>
            {props.venueName}
          </p>
        )}
        <Input
          label={t('titleLabel')}
          placeholder={t('titlePlaceholder')}
          name="title"
          required
          maxLength={500}
          error={err('title')}
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <Input label={tOccasion('date')} name="date" type="date" required error={err('date')} />
          <Input label={tOccasion('time')} name="time" type="time" required />
          <Select
            label={tOccasion('duration')}
            name="durationMin"
            defaultValue="120"
            options={DURATIONS.map((minutes) => ({
              value: String(minutes),
              label: tOccasion('hours', { hours: minutes / 60 }),
            }))}
          />
        </div>
        <p className="type-caption text-foreground-muted">
          {tOccasion('timezoneNote', { zone: props.timezone })}
        </p>
        <TextArea
          label={t('descriptionLabel')}
          hint={t('descriptionHint')}
          name="description"
          maxLength={4000}
          error={err('description')}
        />
      </FormSection>

      {props.topics.length === 0 ? null : (
        <FormSection title={t('topicsHeading')}>
          <p className="type-caption text-foreground-muted">
            {t('topicsHint', { max: props.maxTopics })}
          </p>
          <div className="flex flex-wrap gap-2">
            {props.topics.map((topic) => {
              const checked = chosen.has(topic.id);
              const full = !checked && chosen.size >= props.maxTopics;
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
                      const next = new Set(chosen);
                      if (change.target.checked) next.add(topic.id);
                      else next.delete(topic.id);
                      setChosen(next);
                    }}
                  />
                  {topic.name}
                </label>
              );
            })}
          </div>
        </FormSection>
      )}

      <FormSection title={tVisibility('heading')} testId="meetup-visibility">
        <VisibilityChoice initial="public" error={err('visibility')} />
      </FormSection>

      {props.rsvpOpen ? (
        <FormSection title={t('whoHeading')} testId="meetup-who">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label={t('capacity')}
              hint={t('capacityHint')}
              name="capacity"
              type="number"
              min={1}
              inputMode="numeric"
              error={err('capacity')}
            />
            <Input
              label={t('maxGuests')}
              hint={t('maxGuestsHint')}
              name="maxGuests"
              type="number"
              min={0}
              max={20}
              inputMode="numeric"
              error={err('maxGuests')}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label={t('closesDate')}
              hint={t('closesHint')}
              name="closesDate"
              type="date"
              error={err('closesDate')}
            />
            <Input label={t('closesTime')} name="closesTime" type="time" />
          </div>
          <Toggle name="allowMaybe" label={t('allowMaybe')} on />
          <Toggle name="approvalRequired" label={t('approvalRequired')} on={false} />
          {props.ticketsOpen ? (
            <>
              <Toggle name="paid" label={t('paid')} on={false} />
              <p className="type-caption -mt-2 text-foreground-muted">{t('paidHint')}</p>
            </>
          ) : null}
        </FormSection>
      ) : (
        <p className="type-caption text-foreground-muted" data-testid="meetup-who-later">
          {t('whoLater')}
        </p>
      )}

      <Button
        type="submit"
        loading={pending}
        className="self-start"
        iconRight={<Icon name="arrow-right" />}
      >
        {t('create')}
      </Button>
      <p className="type-caption text-foreground-muted">{t('nextStep')}</p>
    </form>
  );
}
