'use client';

/**
 * The money controls of a sold voucher on Money ▸ Gifts (TASK-338 · `PAY-4`).
 *
 * Each button says what pressing it does — a refund names the amount that
 * goes back — and each answer to a buyer's request is its own form and its own
 * action: approving needs nothing typed, declining needs the reason the buyer
 * will read.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  approveVoucherRefundRequestAction,
  declineVoucherRefundRequestAction,
  refundVoucherAction,
  retryVoucherPayoutsAction,
} from '@/actions/gifts.actions';
import { FormMessage } from '@/components/form-message';

type Result = ActionResult<{ id: string }> | undefined;

export function RefundVoucherButton({
  voucherId,
  title,
  amount,
  retry,
  csrfField,
}: {
  readonly voucherId: string;
  readonly title: string;
  /** What goes back, already formatted. */
  readonly amount: string;
  /** The voucher is closed and its refund did not go through: this sends it again. */
  readonly retry: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, submit, pending] = useActionState<Result, FormData>(refundVoucherAction, undefined);
  const label = retry ? `Retry the refund of ${amount}` : `Refund ${amount} and close`;
  return (
    <form action={submit} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="voucherId" value={voucherId} />
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        loading={pending}
        aria-label={`${label}: ${title}`}
      >
        {label}
      </Button>
      <FormMessage state={state} success="Refunded." />
    </form>
  );
}

export function RetryVoucherPayoutsButton({
  voucherId,
  title,
  csrfField,
}: {
  readonly voucherId: string;
  readonly title: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, submit, pending] = useActionState<Result, FormData>(
    retryVoucherPayoutsAction,
    undefined,
  );
  return (
    <form action={submit} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="voucherId" value={voucherId} />
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        loading={pending}
        aria-label={`Retry payouts: ${title}`}
      >
        Retry payouts
      </Button>
      <FormMessage
        state={state}
        success="Retried — the Owed column says what still has not gone out."
      />
    </form>
  );
}

export function VoucherRefundRequestDecision({
  requestId,
  title,
  amount,
  csrfField,
}: {
  readonly requestId: string;
  readonly title: string;
  /** What approving would give back now, already formatted. */
  readonly amount: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [approved, approve, approving] = useActionState<Result, FormData>(
    approveVoucherRefundRequestAction,
    undefined,
  );
  const [declined, decline, declining] = useActionState<Result, FormData>(
    declineVoucherRefundRequestAction,
    undefined,
  );
  return (
    <div className="flex flex-col gap-2" data-testid={`voucher-refund-request-${requestId}`}>
      <form action={approve} className="flex flex-wrap items-center gap-2">
        {csrfField}
        <input type="hidden" name="requestId" value={requestId} />
        <Button
          type="submit"
          size="sm"
          loading={approving}
          aria-label={`Approve and refund ${amount}: ${title}`}
        >
          {`Approve and refund ${amount}`}
        </Button>
        <FormMessage state={approved} success="Approved and refunded." />
      </form>
      <form action={decline} className="flex flex-wrap items-end gap-2">
        {csrfField}
        <input type="hidden" name="requestId" value={requestId} />
        <Input name="note" label={`Reason for declining ${title}`} maxLength={500} />
        <Button type="submit" size="sm" variant="ghost" loading={declining}>
          Decline
        </Button>
        <FormMessage state={declined} success="Declined." />
      </form>
    </div>
  );
}
