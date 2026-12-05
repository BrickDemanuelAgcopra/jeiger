'use client';

/**
 * "Invite a friend" for a guest who is going — TASK-260 (`EVT-24`, PRD §12
 * q1486, Partiful's "guests can invite mutuals"). Drawn only when the party
 * allows it; the API holds the cap per guest and refuses anything over it.
 */

import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { inviteFriendAsGuest } from '@/actions/meetup-invitations.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { glassPanel } from '@/components/events/panels';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function GuestInviteFriend({
  csrf,
  eventId,
  cap,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly cap: number;
}): React.JSX.Element {
  const t = useTranslations('events.guestInvite');
  const { result, pending, formProps } = useKeptForm(inviteFriendAsGuest, {
    resetOnSuccess: true,
  });
  const sent = result?.ok === true ? result.data.sent : 0;
  const problem = result?.ok === true ? result.data.problems[0]?.message : undefined;
  return (
    <section
      aria-labelledby="guest-invite-heading"
      className={glassPanel()}
      data-testid="guest-invite"
    >
      <h2 id="guest-invite-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-caption text-foreground-muted">{t('hint', { cap })}</p>
      <form
        {...formProps}
        aria-label={t('heading')}
        className="flex flex-col gap-3"
        onSubmitCapture={(event) => {
          // One press, one invitation, one key.
          const key = event.currentTarget.elements.namedItem('idempotencyKey');
          if (key instanceof HTMLInputElement) key.value = crypto.randomUUID();
        }}
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="eventId" value={eventId} />
        <input type="hidden" name="idempotencyKey" defaultValue="" />
        <EventFormError result={result} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t('name')} name="name" maxLength={120} required />
          <Input label={t('email')} name="email" type="email" maxLength={254} required />
        </div>
        <Button type="submit" size="sm" loading={pending} className="self-start">
          {t('send')}
        </Button>
        {sent > 0 ? <output className="type-caption">{t('sent')}</output> : null}
        {problem === undefined ? null : (
          <p role="alert" className="type-caption text-danger">
            {problem}
          </p>
        )}
      </form>
    </section>
  );
}
