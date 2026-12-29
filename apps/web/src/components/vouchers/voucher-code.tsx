'use client';

/**
 * Show a voucher's code for the counter (TASK-338 · `PAY-4`).
 *
 * The code is made when it is asked for and replaces the one before, so a
 * screenshot somebody else saw stops working the next time the buyer opens it.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { revealVoucherCode } from '@/actions/voucher.actions';
import { CsrfField } from '@/components/forms/form-parts';

export function VoucherCode({
  csrf,
  voucherId,
}: {
  readonly csrf: string;
  readonly voucherId: string;
}): React.JSX.Element {
  const t = useTranslations('vouchers.mine');
  const [state, action, pending] = useActionState<
    ActionResult<{ code: string }> | undefined,
    FormData
  >(revealVoucherCode, IDLE);

  return (
    <form action={action} className="flex flex-col gap-2">
      <CsrfField token={csrf} />
      <input type="hidden" name="voucherId" value={voucherId} />
      {state?.ok === true ? (
        <output className="block" data-testid="voucher-code">
          <span className="block text-sm text-foreground-muted">{t('codeIs')}</span>
          <span className="type-h2 font-mono tracking-widest">{state.data.code}</span>
        </output>
      ) : null}
      {state !== undefined && !state.ok ? (
        <p role="alert" className="text-sm text-danger">
          {state.message}
        </p>
      ) : null}
      <Button type="submit" variant="secondary" loading={pending} className="self-start">
        {state?.ok === true ? t('newCode') : t('showCode')}
      </Button>
    </form>
  );
}
