'use client';

/**
 * Ask for a refund of a voucher's unspent paid value (TASK-338 · `PAY-4`,
 * PRD §12 q1522).
 *
 * The button says what is asked for and the sentence under it says what
 * asking does: nothing is refunded until the request is approved. Once sent,
 * the page reads the request back and draws it; until that render arrives the
 * form says so itself.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import type { VoucherStanding } from '@jeiger/contracts';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { requestVoucherRefund } from '@/actions/voucher.actions';
import { CsrfField } from '@/components/forms/form-parts';

export function VoucherRefundAsk({
  csrf,
  voucherId,
  amount,
}: {
  readonly csrf: string;
  readonly voucherId: string;
  /** The paid value not yet spent, already formatted. */
  readonly amount: string;
}): React.JSX.Element {
  const t = useTranslations('vouchers.mine.refund');
  const [state, action, pending] = useActionState<
    ActionResult<VoucherStanding> | undefined,
    FormData
  >(requestVoucherRefund, IDLE);

  if (state?.ok === true) {
    return (
      <output className="block text-sm text-foreground-muted" data-testid="voucher-refund-asked">
        {t('sent')}
      </output>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2" data-testid="voucher-refund-ask">
      <CsrfField token={csrf} />
      <input type="hidden" name="voucherId" value={voucherId} />
      {state !== undefined && !state.ok ? (
        <p role="alert" className="text-sm text-danger">
          {state.message}
        </p>
      ) : null}
      <Button type="submit" variant="ghost" loading={pending} className="self-start">
        {t('ask', { amount })}
      </Button>
      <p className="text-sm text-foreground-subtle">{t('askHint')}</p>
    </form>
  );
}
