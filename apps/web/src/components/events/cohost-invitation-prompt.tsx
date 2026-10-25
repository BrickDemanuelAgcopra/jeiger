'use client';

/**
 * "Co-host this event?" on `/events/:eventId`, for the person asked
 * (TASK-171 · `EVT-14`). Drawn by the page only while the caller has an
 * unanswered invitation to this event (`GET /me/cohost-invitations`); the
 * answer goes to `POST …/cohosts/me/accept|decline`, and the page redraws —
 * an accepted co-host then sees the event's edit link, as every editor does.
 */

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { CohostInvitation } from '@jeiger/contracts';

import { answerCohostInvitation } from '@/actions/cohost.actions';
import { EventFields } from '@/components/events/event-fields';
import { glassPanel } from '@/components/events/panels';
import { FormError } from '@/components/forms/form-parts';

export function CohostInvitationPrompt({
  csrf,
  invitation,
}: {
  readonly csrf: string;
  readonly invitation: CohostInvitation;
}): React.JSX.Element {
  const t = useTranslations('events.cohosts');
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [answered, answer, answering] = useActionState(answerCohostInvitation, undefined);

  useEffect(() => {
    if (answered?.ok === true) router.refresh();
  }, [answered, router]);

  return (
    <section
      aria-labelledby="cohost-invitation-heading"
      className={glassPanel({ className: 'gap-3' })}
      data-testid="cohost-invitation"
    >
      <h2 id="cohost-invitation-heading" className="type-h3">
        {t('invitationHeading', { name: invitation.invitedByName })}
      </h2>
      <p className="text-sm text-foreground-muted">{t('invitationHint')}</p>
      <FormError result={answered} />
      <div className="flex flex-wrap gap-2">
        {(['accept', 'decline'] as const).map((choice) => (
          <form key={choice} action={answer}>
            <EventFields csrf={csrf} eventId={invitation.eventId} />
            <input type="hidden" name="answer" value={choice} />
            <input type="hidden" name="idempotencyKey" value={`${key}:${choice}`} />
            <Button
              type="submit"
              size="sm"
              variant={choice === 'accept' ? 'primary' : 'secondary'}
              loading={answering}
            >
              {t(choice)}
            </Button>
          </form>
        ))}
      </div>
    </section>
  );
}
