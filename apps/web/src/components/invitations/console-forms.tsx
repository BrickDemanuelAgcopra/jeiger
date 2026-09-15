'use client';

/**
 * The organizer's two writes on the response console (P53 · `CS-6`; q312):
 * approve or reject a pending counter-proposal, and re-send a participant's
 * link.
 *
 * - **Approve and Reject are one form** with two submit buttons carrying
 *   `decision`, so the round, the kind and the idempotency key are written
 *   once. A decision navigates back to the console from the Server Action,
 *   because the card it was pressed on is gone once the round is decided.
 * - **Re-send stays on its row** and says what happened: a new link went out
 *   and the old one no longer works — worth saying, because an organizer who
 *   re-sends "just in case" has disabled the link the person may be about to
 *   click.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { CostShareEventType } from '@jeiger/contracts';

import { decideProposal, resendInvitation } from '@/actions/invitation.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

interface DecisionFormProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly eventType: CostShareEventType;
  readonly roundId: string;
  readonly participantName: string;
  readonly idempotencyKey: string;
}

export function DecisionForm(props: DecisionFormProps): React.JSX.Element {
  const t = useTranslations('invitations.console');
  const [result, formAction, pending] = useActionState(decideProposal, undefined);

  return (
    <form
      action={formAction}
      aria-label={t('decideLabel', { name: props.participantName })}
      className="flex flex-col gap-2"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="eventId" value={props.eventId} />
      <input type="hidden" name="eventType" value={props.eventType} />
      <input type="hidden" name="roundId" value={props.roundId} />
      <input type="hidden" name="idempotencyKey" value={props.idempotencyKey} />
      <FormError result={result} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approve" loading={pending}>
          {t('approve')}
        </Button>
        <Button type="submit" name="decision" value="reject" variant="outline" disabled={pending}>
          {t('reject')}
        </Button>
      </div>
    </form>
  );
}

interface ResendFormProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly eventType: CostShareEventType;
  readonly participantId: string;
  readonly participantName: string;
  readonly idempotencyKey: string;
}

export function ResendForm(props: ResendFormProps): React.JSX.Element {
  const t = useTranslations('invitations.console');
  const [result, formAction, pending] = useActionState(resendInvitation, undefined);

  return (
    <form action={formAction} className="flex flex-col gap-1">
      <CsrfField token={props.csrf} />
      <input type="hidden" name="eventId" value={props.eventId} />
      <input type="hidden" name="eventType" value={props.eventType} />
      <input type="hidden" name="participantId" value={props.participantId} />
      <input type="hidden" name="idempotencyKey" value={props.idempotencyKey} />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={pending}
        aria-label={t('resendLabel', { name: props.participantName })}
        className="self-start"
      >
        {t('resend')}
      </Button>
      <FormError result={result} />
      {result?.ok === true ? (
        <output className="text-xs text-foreground-muted">{t('resent')}</output>
      ) : null}
    </form>
  );
}
