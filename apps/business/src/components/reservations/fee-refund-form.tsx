'use client';

/**
 * Refunding a charged reservation fee (TASK-330 · `RST-8`).
 *
 * A reason and one button. There is no amount box: a refund is always the
 * whole charge. The panel draws this only for a decision the contracts rule
 * says can be refunded, and the API judges again under its lock. Dispatches
 * from `onSubmit`, so a refusal keeps the reason that was typed.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { refundReservationFee } from '@/actions/reservation.actions';

const REFUSAL_PREFIX = 'fee_refund_';

export function FeeRefundForm({
  businessId,
  reservationId,
  amountLabel,
  csrfField,
}: {
  readonly businessId: string;
  readonly reservationId: string;
  /** What was charged, already written in its currency: all of it goes back. */
  readonly amountLabel: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.fee.refund');
  const ids = useId();
  const [state, dispatch, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    refundReservationFee,
    IDLE,
  );
  const [, startTransition] = useTransition();
  const reasonError =
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((entry) => entry.path === 'reason')?.message;
  const refusal =
    state !== undefined && !state.ok && state.code?.startsWith(REFUSAL_PREFIX) === true
      ? state.code.slice(REFUSAL_PREFIX.length)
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
      className="flex flex-col gap-3"
      aria-labelledby={`${ids}-title`}
      data-testid="fee-refund-form"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="reservationId" value={reservationId} />

      <p id={`${ids}-title`} className="text-sm font-medium">
        {t('title')}
      </p>
      <p className="text-xs text-foreground-muted">{t('hint', { amount: amountLabel })}</p>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-reason`} className="text-sm font-medium">
          {t('reason')}
        </label>
        <textarea
          id={`${ids}-reason`}
          name="reason"
          rows={2}
          maxLength={500}
          required
          aria-describedby={`${ids}-reason-hint`}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
        <p
          id={`${ids}-reason-hint`}
          className={`text-xs ${reasonError === undefined ? 'text-foreground-muted' : 'text-danger'}`}
        >
          {reasonError ?? t('reasonHint')}
        </p>
      </div>

      {state === undefined || state.ok || state.fieldErrors.length > 0 ? null : (
        <p role="alert" className="text-sm text-danger" data-testid="fee-refund-refused">
          {refusal !== undefined && t.has(`refusals.${refusal}`)
            ? t(`refusals.${refusal}`)
            : state.message}
        </p>
      )}

      <div>
        <Button type="submit" loading={pending} variant="secondary">
          {t('confirm')}
        </Button>
      </div>
    </form>
  );
}
