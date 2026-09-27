'use client';

/**
 * Decline and mark won — the two moves on a lead besides quoting (P93b ·
 * feature map §21 row 3: "Update lead status, mark won").
 *
 * Drawn from `leadActionsFor`, the transition table the service asks under its
 * lock. Declining is never gated (a business may always say no); marking won
 * carries `@Requires('raq')` and is drawn anyway, the write answering with the
 * pipeline's step (see `lib/quotes-view.ts`). Marking won does not move the
 * customer's project — the API says so (PRD §12 q525), and so does the hint.
 *
 * One `useActionState` for both small forms (a `'use client'` file cannot
 * declare a Server Action inline, P81b); the decline form dispatches from
 * `onSubmit` so a refused decline keeps its reason (P88e).
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { moveLead } from '@/actions/quotes.actions';
import { errorAt, FieldAlert, QuotesRefusal, TEXTAREA } from '@/components/quotes/quotes-parts';
import type { LeadAction } from '@/lib/quotes-view';

export function LeadActions({
  businessId,
  leadId,
  offered,
  csrfField,
}: {
  readonly businessId: string;
  readonly leadId: string;
  /** `leadActionsFor(lead)`, computed by the page. */
  readonly offered: readonly LeadAction[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const t = useTranslations('quotes');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<never> | undefined, FormData>(
    moveLead,
    IDLE,
  );
  const [pending, start] = useTransition();

  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    start(() => dispatch(data));
  };

  if (!offered.includes('decline') && !offered.includes('won')) return null;

  return (
    <div className="flex flex-col gap-4">
      {offered.includes('won') ? (
        <form action={dispatch} onSubmit={submit} className="flex flex-col gap-1">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="leadId" value={leadId} />
          <input type="hidden" name="action" value="won" />
          <div>
            <Button
              type="submit"
              variant="secondary"
              loading={pending}
              data-testid={`lead-won-${leadId}`}
            >
              {t('lead.markWon')}
            </Button>
          </div>
          <p className="text-xs text-foreground-muted">{t('lead.markWonHint')}</p>
        </form>
      ) : null}

      {offered.includes('decline') ? (
        <form action={dispatch} onSubmit={submit} className="flex flex-col gap-2">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="leadId" value={leadId} />
          <input type="hidden" name="action" value="decline" />
          <label htmlFor={`${ids}-reason`} className="text-sm font-medium">
            {t('lead.declineReason')}
          </label>
          <textarea
            id={`${ids}-reason`}
            name="reason"
            rows={2}
            maxLength={500}
            aria-describedby={`${ids}-reason-hint`}
            className={TEXTAREA}
            data-testid={`lead-decline-reason-${leadId}`}
          />
          <p id={`${ids}-reason-hint`} className="text-xs text-foreground-muted">
            {t('lead.declineHint')}
          </p>
          <FieldAlert message={errorAt(state, 'reason')} />
          <div>
            <Button
              type="submit"
              variant="secondary"
              loading={pending}
              data-testid={`lead-decline-${leadId}`}
            >
              {t('lead.decline')}
            </Button>
          </div>
        </form>
      ) : null}

      <QuotesRefusal state={state} testId={`lead-refusal-${leadId}`} />
    </div>
  );
}
