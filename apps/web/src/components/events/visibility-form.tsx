'use client';

/**
 * The edit page's "Who can find it" — TASK-258b (`EVT-24`, PRD §12 q1486). A
 * Meetup, a party or a game is made public, unlisted or private; the API keeps
 * an unlisted or private event out of every list, and a private one closed to
 * anybody not invited.
 */

import { useTranslations } from 'next-intl';
import { Button, Icon } from '@jeiger/ui';
import type { EventVisibility } from '@jeiger/contracts';

import { saveEventVisibility } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { VisibilityChoice } from '@/components/events/visibility-choice';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function VisibilityForm({
  csrf,
  eventId,
  visibility,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly visibility: EventVisibility;
}): React.JSX.Element {
  const t = useTranslations('events.visibility');
  const { result, pending, formProps } = useKeptForm(saveEventVisibility);
  return (
    <form {...formProps} aria-label={t('heading')} className="flex flex-col gap-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <EventFormError result={result} />
      <VisibilityChoice initial={visibility} error={errorFor(result, 'visibility')} />
      <Button
        type="submit"
        size="sm"
        loading={pending}
        className="self-start"
        iconRight={<Icon name="check" />}
      >
        {t('save')}
      </Button>
      {result?.ok === true ? (
        <output className="type-caption text-foreground-muted">{t('saved')}</output>
      ) : null}
    </form>
  );
}
