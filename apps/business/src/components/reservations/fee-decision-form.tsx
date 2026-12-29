'use client';

/**
 * Deciding a reservation's fee (TASK-330 · `RST-8`).
 *
 * One form, three answers: charge all of it, charge part of it, or waive it —
 * each with a reason, which is recorded with the name of whoever decided. The
 * amount box appears only for a charge and is optional: empty is the whole fee.
 * Dispatches from `onSubmit`, so a refusal keeps the reason that was typed.
 */

import { useActionState, useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { chargeReservationFee, waiveReservationFee } from '@/actions/reservation.actions';

export function FeeDecisionForm({
  businessId,
  reservationId,
  dueLabel,
  canCharge,
  csrfField,
}: {
  readonly businessId: string;
  readonly reservationId: string;
  /** The whole fee, already written in its currency. */
  readonly dueLabel: string;
  /** The guest held the table with a card. Without one, only a waiver is offered. */
  readonly canCharge: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.fee');
  const ids = useId();
  // Each answer is its own Server Action; the chooser only picks which one the
  // button sends, and is not a field either action reads.
  const [charged, charge, charging] = useActionState<ActionResult<never> | undefined, FormData>(
    chargeReservationFee,
    IDLE,
  );
  const [waived, waive, waiving] = useActionState<ActionResult<never> | undefined, FormData>(
    waiveReservationFee,
    IDLE,
  );
  const [, startTransition] = useTransition();
  const [decision, setDecision] = useState<string>(canCharge ? 'charge' : 'waive');
  const isWaiver = decision === 'waive';
  const state = isWaiver ? waived : charged;
  const dispatch = isWaiver ? waive : charge;
  const pending = charging || waiving;
  const errorAt = (path: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((entry) => entry.path === path)?.message;
  const refusal =
    state !== undefined && !state.ok && state.code?.startsWith('fee_') === true
      ? state.code.slice('fee_'.length)
      : undefined;

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="flex flex-col gap-4"
      data-testid="fee-decision-form"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="reservationId" value={reservationId} />

      <Select
        label={t('decision')}
        value={decision}
        onChange={setDecision}
        options={[
          ...(canCharge ? [{ value: 'charge', label: t('charge') }] : []),
          { value: 'waive', label: t('waive') },
        ]}
      />
      {canCharge ? null : <p className="text-sm text-foreground-muted">{t('noCard')}</p>}

      {decision === 'charge' ? (
        <Input
          name="amount"
          label={t('amount')}
          inputMode="decimal"
          hint={t('amountHint', { due: dueLabel })}
          {...(errorAt('amount') === undefined ? {} : { error: errorAt('amount') })}
        />
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-reason`} className="text-sm font-medium">
          {t('reason')}
        </label>
        <textarea
          id={`${ids}-reason`}
          name="reason"
          rows={3}
          maxLength={500}
          required
          aria-describedby={`${ids}-reason-hint`}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
        <p
          id={`${ids}-reason-hint`}
          className={`text-xs ${errorAt('reason') === undefined ? 'text-foreground-muted' : 'text-danger'}`}
        >
          {errorAt('reason') ?? t('reasonHint')}
        </p>
      </div>

      {state === undefined || state.ok || state.fieldErrors.length > 0 ? null : (
        <p role="alert" className="text-sm text-danger" data-testid="fee-refused">
          {refusal !== undefined && t.has(`refusals.${refusal}`)
            ? t(`refusals.${refusal}`)
            : state.message}
        </p>
      )}

      <div>
        <Button
          type="submit"
          loading={pending}
          variant={decision === 'waive' ? 'secondary' : 'primary'}
        >
          {decision === 'waive' ? t('waiveConfirm') : t('chargeConfirm')}
        </Button>
      </div>
    </form>
  );
}
