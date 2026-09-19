'use client';

/** The two per-gift controls on Money ▸ Gifts (P76). Offered only to holders of each permission. */

import { useActionState } from 'react';
import { Button } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { refundGiftAction, retryGiftPayoutAction } from '@/actions/gifts.actions';
import { FormMessage } from '@/components/form-message';

type Result = ActionResult<{ id: string }> | undefined;

function GiftControl({
  giftId,
  productName,
  csrfField,
  action,
  label,
  done,
}: {
  readonly giftId: string;
  readonly productName: string;
  readonly csrfField: React.ReactNode;
  readonly action: (previous: Result, form: FormData) => Promise<ActionResult<{ id: string }>>;
  readonly label: string;
  readonly done: string;
}): React.JSX.Element {
  const [state, submit, pending] = useActionState<Result, FormData>(action, undefined);
  return (
    <form action={submit} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="giftId" value={giftId} />
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        loading={pending}
        aria-label={`${label}: ${productName}`}
      >
        {label}
      </Button>
      <FormMessage state={state} success={done} />
    </form>
  );
}

export function RefundGiftButton(props: {
  readonly giftId: string;
  readonly productName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <GiftControl
      {...props}
      action={refundGiftAction}
      label="Refund"
      done="Done — the Refund column says whether the money went back."
    />
  );
}

export function RetryPayoutButton(props: {
  readonly giftId: string;
  readonly productName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <GiftControl
      {...props}
      action={retryGiftPayoutAction}
      label="Retry payout"
      done="Payout retried."
    />
  );
}
