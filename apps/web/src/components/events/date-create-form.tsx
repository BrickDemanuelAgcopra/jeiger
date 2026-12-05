'use client';

/**
 * Set Up a Date's own first screen — TASK-259 (`EVT-24`, `EVT-2`, `DATE-6`;
 * PRD §12 q1486, owner 2026-12-04: each Create Event entry must be distinct).
 *
 * After Bumble's and Tinder's date plans: the person first (the match the
 * draft names, or a name and an email), then when and where, a note to them,
 * and who pays — split evenly, I'll pay, or let the Rock-Paper-Scissors game
 * decide (the loser pays). There is no capacity and no guest list: a Date is two
 * people, private, never listed. The safety notes say what Share Date does once
 * the date is confirmed. A refusal keeps every box.
 */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, Input, Select } from '@jeiger/ui';

import { createDateEvent } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { FormSection, TextArea } from '@/components/events/form-pieces';
import { glassPanel } from '@/components/events/panels';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

const DURATIONS = [60, 90, 120, 180, 240] as const;
const PAYERS = ['split', 'host', 'game', 'later'] as const;

export interface DateCreateFormProps {
  readonly csrf: string;
  readonly draftId: string;
  readonly timezone: string;
  readonly venueName: string | null;
  /** The match the draft was suggested for; `null` asks who it is with. */
  readonly matchName: string | null;
}

export function DateCreateForm(props: DateCreateFormProps): React.JSX.Element {
  const t = useTranslations('events.dateCreate');
  const tOccasion = useTranslations('events.occasion');
  const { result, pending, formProps } = useKeptForm(createDateEvent);
  const err = (path: string): string | undefined => errorFor(result, path);
  const idBase = useId();

  return (
    <form
      {...formProps}
      aria-label={t('formLabel')}
      className={glassPanel({ hero: true })}
      data-create-form="date"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="draftId" value={props.draftId} />
      <input type="hidden" name="timezone" value={props.timezone} />
      <EventFormError result={result} />

      <FormSection title={t('whoHeading')} testId="date-who">
        {props.matchName === null ? (
          <>
            <p className="type-caption text-foreground-muted">{t('whoHint')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label={t('inviteeName')}
                name="inviteeName"
                maxLength={120}
                autoComplete="off"
                error={err('inviteeName')}
              />
              <Input
                label={t('inviteeEmail')}
                name="inviteeEmail"
                type="email"
                maxLength={254}
                autoComplete="off"
                error={err('inviteeEmail')}
              />
            </div>
          </>
        ) : (
          <p className="text-sm" data-testid="draft-match">
            {t('with', { name: props.matchName })}
          </p>
        )}
      </FormSection>

      <FormSection title={t('whenHeading')}>
        {props.venueName === null ? null : (
          <p className="text-sm" data-testid="date-venue">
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
          label={t('noteLabel')}
          hint={t('noteHint')}
          name="description"
          maxLength={2000}
          error={err('description')}
        />
      </FormSection>

      <FormSection title={t('payHeading')} testId="date-pay">
        <div role="radiogroup" aria-label={t('payHeading')} className="flex flex-col gap-2">
          {PAYERS.map((payer) => (
            <div key={payer} className="flex items-start gap-3 text-sm">
              <input
                id={`${idBase}-${payer}`}
                type="radio"
                name="payer"
                value={payer}
                defaultChecked={payer === 'split'}
                aria-describedby={`${idBase}-${payer}-hint`}
                className="mt-1 size-4 accent-brand"
              />
              <div className="flex flex-col">
                <label htmlFor={`${idBase}-${payer}`} className="font-medium">
                  {t(`payer.${payer}`)}
                </label>
                <p id={`${idBase}-${payer}-hint`} className="type-caption text-foreground-muted">
                  {t(`payerHint.${payer}`)}
                </p>
              </div>
            </div>
          ))}
        </div>
      </FormSection>

      <FormSection title={t('safetyHeading')} testId="date-safety">
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>{t('safety.public')}</li>
          <li>{t('safety.share')}</li>
          <li>{t('safety.private')}</li>
        </ul>
      </FormSection>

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
