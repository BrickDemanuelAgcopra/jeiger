'use client';

/**
 * A voucher at the counter (TASK-338 · `PAY-4`).
 *
 * Two steps, because a voucher is spent in parts: check the code to see what
 * is left on it, then redeem an amount. Checking redeems nothing. The code
 * goes to the server in the form's body and is never put in an address.
 */

import { useActionState, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import type { VoucherAtCounter, VoucherRedemption } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { checkVoucherAction, redeemVoucherAction } from '@/actions/gift.actions';
import { FormMessage } from '@/components/form-message';

export function VoucherCounter({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('gifts.vouchers.counter');
  const locale = useLocale();
  const [code, setCode] = useState('');
  const [checked, check, checking] = useActionState<
    ActionResult<VoucherAtCounter> | undefined,
    FormData
  >(checkVoucherAction, IDLE);
  const [redeemed, redeem, redeeming] = useActionState<
    ActionResult<VoucherRedemption> | undefined,
    FormData
  >(redeemVoucherAction, IDLE);

  // What is on the voucher now: after a redemption, what that left; otherwise what the check found.
  const voucher =
    redeemed?.ok === true ? redeemed.data.voucher : checked?.ok === true ? checked.data : null;
  const money = (minor: number): string =>
    voucher === null ? '' : formatMoney(minor, voucher.currency, locale);

  return (
    <div className="flex flex-col gap-4" data-testid="voucher-counter">
      <form action={check} className="flex flex-col gap-3">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <Input
          name="code"
          label={t('code')}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          mono
          required
        />
        <FormMessage state={checked} />
        <div>
          <Button type="submit" variant="secondary" loading={checking}>
            {t('check')}
          </Button>
        </div>
      </form>

      {voucher === null ? null : (
        <div className="flex flex-col gap-3" data-testid="voucher-balance">
          <p className="font-medium">{voucher.title}</p>
          <p className="text-sm">
            {t('left', {
              total: money(voucher.balance.redeemableMinor),
              paid: money(voucher.balance.paidLeftMinor),
              promo: money(voucher.balance.promoLeftMinor),
            })}
            {voucher.balance.promoExpired ? ` ${t('promoEnded')}` : ''}
          </p>
          {voucher.finePrint.length === 0 ? null : (
            <p className="whitespace-pre-line text-sm text-foreground-muted">{voucher.finePrint}</p>
          )}
          {voucher.balance.redeemableMinor === 0 ? null : (
            <form action={redeem} className="flex flex-col gap-3">
              {csrfField}
              <input type="hidden" name="businessId" value={businessId} />
              <input type="hidden" name="code" value={code} />
              <input type="hidden" name="currency" value={voucher.currency} />
              <Input
                key={redeemed?.ok === true ? redeemed.data.redemptionId : 'amount'}
                name="amount"
                label={t('amount', { currency: voucher.currency })}
                inputMode="decimal"
                required
              />
              <div>
                <Button type="submit" loading={redeeming}>
                  {t('redeem')}
                </Button>
              </div>
            </form>
          )}
          {redeemed?.ok === true ? (
            <output className="block text-sm text-success" data-testid="voucher-redeemed">
              {t(redeemed.data.paidOut ? 'redeemedPaid' : 'redeemedPayoutPending', {
                amount: money(redeemed.data.amountMinor),
                payout: money(redeemed.data.payoutMinor),
              })}
            </output>
          ) : (
            <FormMessage state={redeemed} />
          )}
        </div>
      )}
    </div>
  );
}
