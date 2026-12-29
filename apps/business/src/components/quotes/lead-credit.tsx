'use client';

/**
 * A sponsored lead, and the credit its business may ask for (TASK-323 ·
 * `SVC-2`, PRD §12 q1516).
 *
 * Drawn only for a lead that came through a sponsored place. What it shows is
 * the API's own answer (`GET …/leads/:id/sponsorship`): the request when one
 * exists, the form while one may still be made, and otherwise the rule that
 * refuses it in words — never a form whose every submit would be refused. A
 * credit is advertising given back, never cash, and an administrator decides.
 *
 * Dispatches from `onSubmit`, so a refusal keeps what was typed (P88e).
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { LEAD_CREDIT_REASONS, type LeadSponsorship } from '@jeiger/contracts';
import { Badge, Button, Select, formatMoney } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { requestLeadCredit } from '@/actions/quotes.actions';
import { errorAt, FieldAlert, TEXTAREA } from '@/components/quotes/quotes-parts';

export function LeadCredit({
  businessId,
  leadId,
  sponsorship,
  csrfField,
  locale,
}: {
  readonly businessId: string;
  readonly leadId: string;
  readonly sponsorship: LeadSponsorship;
  readonly csrfField: React.ReactNode;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('quotes.credit');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<never> | undefined, FormData>(
    requestLeadCredit,
    IDLE,
  );
  const [pending, start] = useTransition();
  const request = sponsorship.request;
  const refusedCode =
    state !== undefined && !state.ok && state.code?.startsWith('credit_') === true
      ? state.code.slice('credit_'.length)
      : undefined;

  if (request !== null) {
    return (
      <dl className="grid gap-3 text-sm sm:grid-cols-3" data-testid="lead-credit-request">
        <div>
          <dt className="text-foreground-muted">{t('status')}</dt>
          <dd>
            <Badge size="sm" data-status={request.status}>
              {t(`statuses.${request.status}`)}
            </Badge>
          </dd>
        </div>
        <div>
          <dt className="text-foreground-muted">{t('amount')}</dt>
          <dd className="tabular-nums">
            {formatMoney(request.amountMinor, request.currency, locale)}
          </dd>
        </div>
        <div>
          <dt className="text-foreground-muted">{t('reason')}</dt>
          <dd>{t(`reasons.${request.reason}`)}</dd>
        </div>
        {request.decisionNote === null ? null : (
          <div className="sm:col-span-3">
            <dt className="text-foreground-muted">{t('decisionNote')}</dt>
            <dd>{request.decisionNote}</dd>
          </div>
        )}
        <p className="text-xs text-foreground-muted sm:col-span-3">
          {t(`statusHints.${request.status}`)}
        </p>
      </dl>
    );
  }

  if (sponsorship.refusal !== null) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="lead-credit-refusal">
        {t(`refusals.${sponsorship.refusal}`)}
      </p>
    );
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        start(() => dispatch(data));
      }}
      className="flex flex-col gap-3"
      data-testid="lead-credit-form"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="leadId" value={leadId} />
      <p className="text-sm text-foreground-muted">
        {sponsorship.requestBy === null
          ? t('hint')
          : t('hintUntil', { day: sponsorship.requestBy.slice(0, 10) })}
      </p>
      <Select
        name="reason"
        label={t('reason')}
        defaultValue={LEAD_CREDIT_REASONS[0]}
        options={LEAD_CREDIT_REASONS.map((value) => ({ value, label: t(`reasons.${value}`) }))}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-note`} className="text-sm font-medium">
          {t('note')}
        </label>
        <textarea
          id={`${ids}-note`}
          name="note"
          rows={3}
          maxLength={500}
          aria-describedby={`${ids}-note-hint`}
          className={TEXTAREA}
        />
        <p id={`${ids}-note-hint`} className="text-xs text-foreground-muted">
          {errorAt(state, 'note') ?? t('noteHint')}
        </p>
      </div>
      <FieldAlert message={errorAt(state, 'reason')} />
      {refusedCode === undefined ? null : (
        <p role="alert" className="text-sm text-danger" data-testid="lead-credit-refused">
          {t.has(`refusals.${refusedCode}`) ? t(`refusals.${refusedCode}`) : t('refusals.other')}
        </p>
      )}
      <div>
        <Button type="submit" variant="secondary" loading={pending}>
          {t('ask')}
        </Button>
      </div>
    </form>
  );
}
