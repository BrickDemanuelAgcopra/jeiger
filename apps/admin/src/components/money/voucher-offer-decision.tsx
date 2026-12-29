'use client';

/**
 * Approve or reject a merchant voucher offer (TASK-338 · `PAY-4`).
 *
 * Two forms and two actions: approving needs nothing typed; rejecting needs
 * the reason the business will read.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { approveVoucherOfferAction, rejectVoucherOfferAction } from '@/actions/gifts.actions';
import { FormMessage } from '@/components/form-message';

type Result = ActionResult<{ id: string }> | undefined;

export function VoucherOfferDecision({
  offerId,
  title,
  csrfField,
}: {
  readonly offerId: string;
  readonly title: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [approved, approve, approving] = useActionState<Result, FormData>(
    approveVoucherOfferAction,
    undefined,
  );
  const [rejected, reject, rejecting] = useActionState<Result, FormData>(
    rejectVoucherOfferAction,
    undefined,
  );
  return (
    <div className="flex flex-col gap-2" data-testid={`voucher-offer-decision-${offerId}`}>
      <form action={approve} className="flex items-center gap-2">
        {csrfField}
        <input type="hidden" name="offerId" value={offerId} />
        <Button
          type="submit"
          size="sm"
          loading={approving}
          aria-label={`Approve for sale: ${title}`}
        >
          Approve for sale
        </Button>
        <FormMessage state={approved} success="Approved." />
      </form>
      <form action={reject} className="flex flex-wrap items-end gap-2">
        {csrfField}
        <input type="hidden" name="offerId" value={offerId} />
        <Input name="note" label={`Reason for rejecting ${title}`} maxLength={500} />
        <Button type="submit" size="sm" variant="ghost" loading={rejecting}>
          Reject
        </Button>
        <FormMessage state={rejected} success="Rejected." />
      </form>
    </div>
  );
}
